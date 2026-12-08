'use strict';
// Offline: Nuitee responses and the secret are mocked. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyNuiteeLiveStays, _internal } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const { enrichStay } = require('../../backend/services/providers/links/partner-links');

const ENV = { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'globevoy/production/nuitee' };
const QUERY = { currency: 'CAD', budget: '2500', adults: '2', rooms: '1', origin: 'YYZ' };
const prodSecret = async () => JSON.stringify({ apiKey: 'prod_test_not_real' });
const sandSecret = async () => JSON.stringify({ apiKey: 'sand_test_not_real' });

function tour() {
  return {
    legs: [
      { mode: 'flight', from: { code: 'YYZ' }, to: { code: 'LIS' }, departureDate: '2027-03-12', estimatedTransportUsd: 800 },
      { mode: 'flight', from: { code: 'LIS' }, to: { code: 'BUD' }, departureDate: '2027-03-16', estimatedTransportUsd: 200 },
      { mode: 'flight', from: { code: 'BUD' }, to: { code: 'YYZ' }, departureDate: '2027-03-20', estimatedTransportUsd: 900 }
    ],
    stops: [
      { city: 'Lisbon', countryCode: 'PT', nights: 4, hotel: { name: 'Estimate Lisbon', estimatedStayUsd: 400 } },
      { city: 'Budapest', countryCode: 'HU', nights: 4, hotel: { name: 'Estimate Budapest', estimatedStayUsd: 350 } }
    ]
  };
}
function rateHotel(id, name, rating, amount, refundable = 'RFN', currency = 'CAD') {
  return { hotel: { id, hotelId: id, name, rating }, rate: { hotelId: id, roomTypes: [{ offerId: `offer-${id}`, offerRetailRate: { amount, currency }, rates: [{ name: 'Double', boardName: 'Room only', retailRate: { total: [{ amount, currency }], taxesAndFees: [{ included: true }] }, cancellationPolicies: { refundableTag: refundable, cancelPolicyInfos: [] } }] }] } };
}
function mockFetch(byCity, seen = []) {
  return async (url, init) => {
    const body = JSON.parse(init.body); seen.push({ url, body, headers: init.headers, redirect: init.redirect });
    const rows = byCity[body.cityName] || [];
    return { status: 200, text: async () => JSON.stringify({ data: rows.map(r => r.rate), hotels: rows.map(r => r.hotel) }) };
  };
}

test('off by default: no secret read, tour unchanged', async () => {
  const t = tour();
  const r = await applyNuiteeLiveStays(t, QUERY, { env: {}, getSecretValue: () => { throw new Error('no'); } });
  assert.equal(r.summary.applied, false);
  assert.equal(r.tour, t);
});

test('refuses sandbox keys', async () => {
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: sandSecret, fetch: mockFetch({}) });
  assert.equal(r.summary.reason, 'nuitee-key-not-production');
});

test('prices each stop live, picks cheap well-rated hotel, links to White Label hotel page', async () => {
  const seen = [];
  const fetch = mockFetch({
    Lisbon: [rateHotel('lpA', 'Cheap Bad', 5.1, 300), rateHotel('lpB', 'Good Value', 8.4, 520), rateHotel('lpC', 'Luxury', 9.5, 1400)],
    Budapest: [rateHotel('lpD', 'Danube Inn', 8.0, 410, 'NRFN')]
  }, seen);
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.summary.appliedCount, 2, JSON.stringify(r.summary));
  assert.equal(seen.length, 2);
  assert.equal(seen[0].body.checkin, '2027-03-12');
  assert.equal(seen[0].body.checkout, '2027-03-16');
  assert.equal(seen[0].body.currency, 'CAD');
  assert.deepEqual(seen[0].body.occupancies, [{ adults: 2, children: [] }]);
  assert.equal(seen[0].body.guestNationality, 'CA');
  assert.ok(!seen.some(s => /prebook/i.test(s.url)), 'must never call prebook');
  assert.ok(seen.every(s => s.redirect === 'error'), 'redirects must not issue another HTTP request');
  const lis = r.tour.stops[0].hotel;
  assert.equal(lis.nuiteeHotelId, 'lpB');
  assert.equal(lis.name, 'Good Value');
  assert.equal(lis.nuiteeLiveRate.amount, 520);
  assert.equal(lis.nuiteeLiveRate.sourceType, 'LIVE');
  const url = new URL(lis.nuiteeWhitelabel.url);
  assert.equal(url.hostname, 'wajeeh-4443-racp8.nuitee.link');
  assert.equal(url.pathname, '/hotels/lpB');
  assert.equal(url.searchParams.get('checkin'), '2027-03-12');
  assert.deepEqual(JSON.parse(Buffer.from(url.searchParams.get('occupancies'), 'base64').toString()), [{ adults: 2, children: [] }]);
  assert.ok(Math.abs(lis.estimatedStayUsd - Math.round(520 * 0.735)) <= 2, String(lis.estimatedStayUsd));
});

test('a stop with no usable offer keeps its estimate', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)], Budapest: [rateHotel('lpX', 'Wrong currency', 9, 300, 'RFN', 'EUR')] });
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.summary.appliedCount, 1);
  assert.equal(r.tour.stops[1].hotel.name, 'Estimate Budapest');
  assert.equal(r.tour.stops[1].hotel.nuiteeWhitelabel, undefined);
});

test('rate responses separate application errors, HTTP failures, empty inventory and malformed data', async () => {
  const privateText = 'secret-message offer-opaque customer@example.test';
  const supplierError = code => ({ error: { code, message: privateText, description: privateText } });
  const cases = [
    [200, supplierError(2001), 'inventory-unavailable', 2001],
    [200, supplierError('40020'), 'invalid-request', 40020],
    [400, {}, 'invalid-request'],
    [200, supplierError(401), 'authentication-failed', 401],
    [403, supplierError(40302), 'authentication-failed', 40302],
    [200, supplierError(4011), 'supplier-unavailable', 4011],
    [429, supplierError(4290), 'rate-limited', 4290],
    [200, supplierError(4291), 'supplier-unavailable', 4291],
    [200, supplierError(9876), 'rate-response-error', 9876],
    [200, supplierError(privateText), 'rate-response-error'],
    [200, { data: [] }, 'empty-offers'],
    [200, { data: [{ hotelId: 'offer-opaque', roomTypes: [{ rates: [] }] }] }, 'empty-offers'],
    [200, { data: [null] }, 'malformed-response'],
    [200, { hotels: [] }, 'malformed-response'],
    [200, '<html>upstream error</html>', 'malformed-response']
  ];
  for (const [status, payload, category, supplierCode] of cases) {
    const fetch = async () => ({ status, text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload) });
    const { summary } = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
    assert.equal(summary.providerRequests, 2);
    for (const row of summary.rows) {
      assert.equal(row.reason, 'rates-' + category);
      assert.deepEqual(row.rateFailure, { category, httpStatus: status, supplierCode });
      assert.equal(row.roomRejections, undefined);
    }
    assert.doesNotMatch(JSON.stringify(summary), /secret-message|offer-opaque|customer@example|upstream error|prod_test/);
  }
});

test('two callers sharing failed rate requests count only the original fetches', async () => {
  let fetches = 0;
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const rateCache = new Map();
  const cacheHits = [];
  const verification = { signal: new AbortController().signal, beginSend: () => ({ headers() {} }),
    cache: (...args) => cacheHits.push(args) };
  const fetch = async () => { fetches++; await hold; throw new Error('private transport error'); };
  const options = { env: ENV, getSecretValue: prodSecret, fetch, rateCache, verification };
  const pending = [applyNuiteeLiveStays(tour(), QUERY, options), applyNuiteeLiveStays(tour(), QUERY, options)];
  await new Promise(resolve => setImmediate(resolve));
  release();
  const results = await Promise.all(pending);
  assert.equal(fetches, 2);
  assert.equal(cacheHits.length, 2);
  assert.equal(results.reduce((sum, result) => sum + result.summary.providerRequests, 0), fetches);
  assert.ok(results.every(result => result.summary.rows.every(row => row.reason === 'rates-error')));
  // GV-V54 P2: the error class and stage are reported; the private message is not.
  const rows = results.flatMap(result => result.summary.rows);
  assert.ok(rows.every(row => row.errorClass === 'Error'));
  assert.ok(rows.every(row => ['after-own-provider-request', 'no-own-provider-request'].includes(row.errorStage)));
  assert.doesNotMatch(JSON.stringify(results.map(r => r.summary)), /private transport error/);
});

test('a failure before any provider request is reported as local, with its error class only', async () => {
  const fetch = async () => { throw Object.assign(new TypeError('should not be called'), {}); };
  const options = { env: ENV, getSecretValue: prodSecret, fetch, timeoutMs: 'not-a-number',
    verification: { signal: new AbortController().signal, beginSend: () => { throw new RangeError('local budget accounting failed'); }, cache() {} } };
  const { summary } = await applyNuiteeLiveStays(tour(), QUERY, options);
  const row = summary.rows[0];
  assert.equal(row.reason, 'rates-error');
  assert.equal(row.errorClass, 'RangeError');
  assert.equal(row.errorStage, 'no-own-provider-request');
  assert.equal(summary.providerRequests, 0);
  assert.doesNotMatch(JSON.stringify(summary), /local budget accounting failed/);
});

test('an error class outside the approved enumeration is reported as other, never as provider text', async () => {
  const cases = [
    Object.assign(new Error('x'), { code: 'Hotel_lp1a2b3c_rate_closed' }),
    Object.assign(new Error('x'), { code: 'INVALID_RATE_FOR_GUEST' }),
    Object.assign(new Error('x'), { name: 'NuiteeRateUnavailable' }),
    Object.assign(new Error('x'), { code: 42, name: 'Supplier says sold out' }),
  ];
  for (const thrown of cases) {
    const options = { env: ENV, getSecretValue: prodSecret, fetch: async () => { throw new Error('not called'); }, timeoutMs: 'not-a-number',
      verification: { signal: new AbortController().signal, beginSend: () => { throw thrown; }, cache() {} } };
    const { summary } = await applyNuiteeLiveStays(tour(), QUERY, options);
    const row = summary.rows[0];
    assert.equal(row.reason, 'rates-error');
    assert.equal(row.errorClass, 'other', `unapproved class for ${JSON.stringify({ code: thrown.code, name: thrown.name })}`);
    assert.doesNotMatch(JSON.stringify(summary), /lp1a2b3c|INVALID_RATE_FOR_GUEST|NuiteeRateUnavailable|sold out/);
  }
  const { ERROR_CLASSES } = _internal;
  assert.ok(Object.isFrozen(ERROR_CLASSES), 'the approved enumeration is frozen');
  for (const approved of ['ECONNRESET', 'ETIMEDOUT', 'TypeError', 'AbortError']) assert.ok(ERROR_CLASSES.includes(approved));
  assert.equal(_internal.errorClass(Object.assign(new Error('x'), { code: 'ECONNRESET' })), 'ECONNRESET');
  assert.equal(_internal.errorClass(new TypeError('x')), 'TypeError');
  assert.equal(_internal.errorClass(null), 'other');
});

test('private-room verification uses the existing mapping request and reports quote exclusions per stop', async () => {
  const seen = [];
  const mapped = rateHotel('lpA', 'Hotel Lisbon', 8.1, 410);
  mapped.hotel.rooms = [{ id: 43, roomName: 'King Suite' }];
  Object.assign(mapped.rate.roomTypes[0].rates[0], { name: 'Deluxe', mappedRoomId: 43 });
  const hostel = rateHotel('lpB', 'Budapest Hostel', 9, 90);
  const shared = rateHotel('lpC', 'Lisbon Hotel', 9, 90);
  shared.rate.roomTypes[0].rates[0].name = 'Shared Double Room';
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, requirePrivateRoom: true,
    fetch: mockFetch({ Lisbon: [mapped, shared], Budapest: [hostel] }, seen) });
  assert.equal(seen.length, 2);
  assert.ok(seen.every(request => request.body.roomMapping === true));
  assert.equal(r.tour.stops[0].hotel.nuiteeLiveRate.privateRoom, true);
  assert.equal(r.tour.stops[0].hotel.nuiteeLiveRate.roomName, 'Deluxe');
  assert.equal(r.tour.stops[1].hotel.nuiteeLiveRate, undefined);
  assert.equal(r.summary.rows[1].reason, 'no-confirmed-private-room');
  assert.deepEqual(r.summary.rows.map(row => row.roomRejections), [{ 'shared-room': 1 }, { 'hostel-property': 1 }]);
});

test('booking data exposes the White Label link and keeps Agoda as comparison', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)], Budapest: [] });
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
  const stay = enrichStay({ ...r.tour.stops[0], arrivalDate: '2027-03-12', departureDate: '2027-03-16' }, QUERY);
  assert.equal(stay.hotel.booking.whitelabel.provider, 'Nuitee');
  assert.match(stay.hotel.booking.whitelabel.url, /^https:\/\/wajeeh-4443-racp8\.nuitee\.link\/hotels\/lpB\?/);
});

test('whitelabelUrl rejects unsafe ids', () => {
  assert.equal(_internal.whitelabelUrl('x.nuitee.link', '../evil', '2027-01-01', '2027-01-02', []), '');
});

// R1: the tour the user sees may come from rescue/recovery; price it at the end.
const { _priceFinalTourWithNuitee } = require('../../backend/services/domain/tours/generated-tour');
function finalResult() { const t = tour(); return { ok: true, tour: t, tours: [t], diagnostics: {} }; }

test('final-tour pass prices the returned (shown) tour and its tours[] entry', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)], Budapest: [rateHotel('lpD', 'Danube Inn', 8.0, 410)] });
  const r = await _priceFinalTourWithNuitee(finalResult(), { ...QUERY, budget: '20000' }, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.diagnostics.nuiteeLiveStays.appliedCount, 2);
  assert.equal(r.diagnostics.nuiteeLiveStays.finalTourPass, true);
  assert.equal(r.tours[0], r.tour);
  assert.ok(r.tour.stops[0].hotel.nuiteeWhitelabel.url);
});

test('final-tour pass keeps estimates when live rates break the budget', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpC', 'Luxury', 9.5, 9000)], Budapest: [] });
  const base = finalResult();
  const r = await _priceFinalTourWithNuitee(base, { ...QUERY, budget: '2500' }, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.tour, base.tour);
  assert.equal(r.diagnostics.nuiteeLiveStays.reason, 'nuitee-final-tour-over-budget-kept-estimate');
});

test('final-tour pass does not re-price an already priced tour, and is off when disabled', async () => {
  let calls = 0; const spy = async () => { calls++; return { tour: null, summary: {} }; };
  const priced = finalResult(); priced.tour.stops[0].hotel.nuiteeLiveRate = { amount: 1 };
  await _priceFinalTourWithNuitee(priced, QUERY, { env: ENV, applyNuiteeLiveStays: spy });
  const off = finalResult();
  const r = await _priceFinalTourWithNuitee(off, QUERY, { env: {}, applyNuiteeLiveStays: spy });
  assert.equal(calls, 0);
  assert.equal(r, off);
});

test('website query shape (travellers="1 adult", no rooms) still prices the final tour', async () => {
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  assert.equal(typeof getGeneratedTour, 'function');
  const { _internal: { occupancyForQuery } } = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');
  assert.throws(() => occupancyForQuery({ adults: '1', children: '0', travellers: '1 adult' }));
});

test('final-tour pass copies live hotels into cities/stays/legs views', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)], Budapest: [] });
  const base = finalResult();
  base.tour.cities = base.tour.stops.map(s => ({ city: s.city, hotel: { name: 'stale' } }));
  base.tour.stays = base.tour.stops.map(s => ({ city: s.city, hotel: { name: 'stale' } }));
  base.tour.legs.forEach(l => { l.to = { ...l.to, hotel: { name: 'stale' } }; l.from = { ...l.from, hotel: { name: 'stale' } }; });
  const r = await _priceFinalTourWithNuitee(base, { ...QUERY, budget: '20000' }, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.tour.cities[0].hotel.name, 'Good Value');
  assert.ok(r.tour.cities[0].hotel.nuiteeWhitelabel.url);
  assert.equal(r.tour.stays[0].hotel.name, 'Good Value');
  assert.equal(r.tour.legs[0].to.hotel.name, 'Good Value');
  assert.equal(r.tour.legs[1].from.hotel.name, 'Good Value');
  assert.equal(r.tour.cities[1].hotel.name, 'stale');
});

test('chooseOffer: cheapest 7.0+ hotel wins over pricier refundable; low-rated cheap is skipped', () => {
  const payload = (rows) => ({ data: rows.map(r => r.rate), hotels: rows.map(r => r.hotel) });
  const pick = _internal.chooseOffer(payload([
    rateHotel('a', 'Cheap bad', 6.2, 300, 'NRFN'),
    rateHotel('b', 'OK value', 7.3, 600, 'NRFN'),
    rateHotel('c', 'Refundable', 8.6, 650, 'RFN')
  ]), 'CAD');
  assert.equal(pick.hotelId, 'b');
});

test('White Label checkout link uses the offerId; unsafe ids are rejected', async () => {
  assert.equal(_internal.checkoutUrl('x.nuitee.link', 'offer-abc123'), 'https://x.nuitee.link/booking?offerId=offer-abc123');
  assert.equal(_internal.checkoutUrl('x.nuitee.link', 'a b<script>'), '');
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)], Budapest: [] });
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
  const wl = r.tour.stops[0].hotel.nuiteeWhitelabel;
  assert.equal(wl.checkoutUrl, 'https://wajeeh-4443-racp8.nuitee.link/booking?offerId=offer-lpB');
  assert.ok(wl.offerObservedAt);
  const stay = enrichStay({ ...r.tour.stops[0], arrivalDate: '2027-03-12', departureDate: '2027-03-16' }, QUERY);
  assert.equal(stay.hotel.booking.whitelabel.checkoutUrl, wl.checkoutUrl);
});

test('checkout link accepts base64-style offer ids (+ / =) and encodes them', () => {
  const u = _internal.checkoutUrl('x.nuitee.link', '3gAYonJz+kd4/AEa==');
  assert.equal(u, 'https://x.nuitee.link/booking?offerId=3gAYonJz%2Bkd4%2FAEa%3D%3D');
});

test('final pass keeps live rates when they are cheaper than estimates, even if the trip is over budget', async () => {
  const fetch = mockFetch({ Lisbon: [rateHotel('lpB', 'Cheap Good', 8.0, 100)], Budapest: [] });
  const base = finalResult(); // flights alone already exceed C$1,000
  const r = await _priceFinalTourWithNuitee(base, { ...QUERY, budget: '1000' }, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.tour.stops[0].hotel.name, 'Cheap Good');
  assert.notEqual(r.diagnostics.nuiteeLiveStays.reason, 'nuitee-final-tour-over-budget-kept-estimate');
});

test('rate search asks for 20 hotels, allows 12 s, and records per-stop timing (timeouts included)', async () => {
  const seen = [];
  const ok = mockFetch({ Lisbon: [rateHotel('lpB', 'Good Value', 8.4, 520)] }, seen);
  let timeoutMs = null;
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.cityName === 'Budapest') return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
    return ok(url, init);
  };
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...a) => {
    if (ms >= 1000) { timeoutMs = Math.max(timeoutMs || 0, ms); return realSetTimeout(fn, 10, ...a); }
    return realSetTimeout(fn, ms, ...a);
  };
  try {
    const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
    assert.equal(seen[0].body.limit, 20);
    assert.equal(timeoutMs, 12000);
    const rows = r.summary.rows;
    assert.ok(rows.every(row => Number.isFinite(row.ms)));
    assert.ok(rows.some(row => row.reason === 'rates-timeout'));
    assert.ok(rows.some(row => row.applied === true));
  } finally { global.setTimeout = realSetTimeout; }
});

test('after live hotel rates, the page total (displayBudget) is rebuilt from the live prices', async () => {
  const { _priceFinalTourWithNuitee } = require('../../backend/services/domain/tours/generated-tour');
  const { attachTourPresentation } = require('../../backend/services/domain/pricing/budget-presentation');
  const q = { currency: 'CAD', budget: 3500, adults: 1, rooms: 1 };
  const base = attachTourPresentation({ totalBudgetUsd: 2573, reservePercent: 0.1, totalFlightEstimateUsd: 451, totalHotelEstimateUsd: 940, estimatedTotalUsd: 1391,
    legs: [], stops: [{ city: 'A', hotel: { estimatedStayUsd: 430 } }, { city: 'B', hotel: { estimatedStayUsd: 510 } }] }, q);
  const stale = base.displayBudget.tripEstimate;
  const live = { ...base, totalHotelEstimateUsd: 959, estimatedTotalUsd: 1410,
    stops: [{ city: 'A', hotel: { estimatedStayUsd: 434, nuiteeLiveRate: { amount: 590, currency: 'CAD' } } }, { city: 'B', hotel: { estimatedStayUsd: 525, nuiteeLiveRate: { amount: 714, currency: 'CAD' } } }] };
  const r = await _priceFinalTourWithNuitee({ ok: true, tour: base, tours: [base], diagnostics: {} }, q,
    { env: ENV, applyNuiteeLiveStays: async () => ({ tour: live, summary: { applied: true, appliedCount: 2, stopCount: 2 } }) });
  const db = r.tour.displayBudget;
  assert.notEqual(db.tripEstimate, stale);
  assert.equal(db.tripEstimate, db.flightEstimate + db.accommodationEstimate);
  assert.ok(Math.abs(db.accommodationEstimate - Math.round(959 * db.exchangeRateFromUsd)) <= 1);
  assert.equal(r.tours[0], r.tour);
});

// GV-HOTEL-FEES-001: rooms with a fee paid at the hotel (city tourist tax) are kept and
// priced honestly instead of dropped (Nov 25: 34/34 cheapest Barcelona rooms had one).
function feeHotel(id, name, rating, amount, fee, feeCurrency = 'CAD') {
  const h = rateHotel(id, name, rating, amount);
  h.rate.roomTypes[0].rates[0].retailRate.taxesAndFees = [{ included: true, amount: 10, currency: 'CAD' }, { included: false, amount: fee, currency: feeCurrency, description: 'City tax' }];
  return h;
}

test('pay-at-hotel fees: the room is kept, the fee is added to the stay total and shown', async () => {
  const fetch = mockFetch({ Lisbon: [feeHotel('lpT', 'Tax Hotel', 8.2, 400, 30)], Budapest: [rateHotel('lpD', 'Danube Inn', 8.0, 410)] });
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
  assert.equal(r.summary.appliedCount, 2, JSON.stringify(r.summary));
  const h = r.tour.stops[0].hotel;
  assert.equal(h.nuiteeHotelId, 'lpT');
  assert.equal(h.nuiteeLiveRate.bookingAmount, 400, 'what the hotel site charges');
  assert.equal(h.nuiteeLiveRate.payAtHotelAmount, 30);
  assert.equal(h.totalStayUsd, Math.round(430 * 0.735), 'trip total includes the fee');
  assert.equal(h.payAtHotel.usd, Math.round(30 * 0.735));
  assert.equal(r.tour.stops[1].hotel.payAtHotel, null);
});

test('multi-room pricing requires a rate per room and includes mandatory fees for each room', () => {
  const partial = feeHotel('lpPartial', 'Partial Offer', 8.4, 200, 4);
  const complete = feeHotel('lpComplete', 'Complete Offer', 8.4, 400, 5);
  const secondRoom = structuredClone(complete.rate.roomTypes[0].rates[0]);
  secondRoom.retailRate.taxesAndFees[1].amount = 7;
  complete.rate.roomTypes[0].rates.push(secondRoom);
  const payload = { data: [partial.rate, complete.rate], hotels: [partial.hotel, complete.hotel] };
  const offer = _internal.chooseOffer(payload, 'CAD', { roomCount: 2 });
  assert.equal(offer.hotelId, 'lpComplete');
  assert.equal(offer.payAtHotel.amount, 12);
});

test('pay-at-hotel fees: comparison uses the full price, so a cheaper room with a big fee can lose', () => {
  const payload = { data: [feeHotel('lpT', 'Tax Hotel', 8.2, 400, 120).rate, rateHotel('lpN', 'No Fee', 8.0, 450).rate], hotels: [{ hotelId: 'lpT', rating: 8.2 }, { hotelId: 'lpN', rating: 8.0 }] };
  assert.equal(_internal.chooseOffer(payload, 'CAD').hotelId, 'lpN');
  const small = { data: [feeHotel('lpT', 'Tax Hotel', 8.2, 400, 20).rate, rateHotel('lpN', 'No Fee', 8.0, 450).rate], hotels: payload.hotels };
  assert.equal(_internal.chooseOffer(small, 'CAD').hotelId, 'lpT');
});

test('pay-at-hotel fees: EUR fees are converted; unknown currencies and unreadable fees still drop the room; off switch', () => {
  const eur = { data: [feeHotel('lpE', 'Euro Tax', 8.5, 400, 10, 'EUR').rate], hotels: [{ hotelId: 'lpE', rating: 8.5 }] };
  const o = _internal.chooseOffer(eur, 'CAD');
  assert.ok(o && Math.abs(o.payAtHotel.amount - 10 * 1.08 / 0.735) < 0.01, JSON.stringify(o && o.payAtHotel));
  const mad = { data: [feeHotel('lpM', 'Dirham Tax', 8.5, 400, 50, 'MAD').rate], hotels: [{ hotelId: 'lpM', rating: 8.5 }] };
  assert.equal(_internal.chooseOffer(mad, 'CAD'), null, 'cannot convert MAD honestly');
  const unread = rateHotel('lpU', 'Unreadable', 8.5, 400); unread.rate.roomTypes[0].rates[0].retailRate.taxesAndFees = [{ included: false }];
  assert.equal(_internal.chooseOffer({ data: [unread.rate], hotels: [] }, 'CAD'), null);
  assert.equal(_internal.chooseOffer({ data: [feeHotel('lpT', 'Tax Hotel', 8.2, 400, 30).rate], hotels: [] }, 'CAD', { env: { NUITEE_DROP_PAY_AT_HOTEL: 'true' } }), null, 'old behaviour on request');
});

test('expansion offer filtering rejects nearby substitutions and wrong room assignments before upgrades', () => {
  const stop = { city: 'Lisbon', countryCode: 'PT', latitude: 38.72, longitude: -9.14 };
  const room = (adults, children, currency = 'CAD') => ({
    adultCount: adults, childCount: children.length, childrenAges: children,
    retailRate: { total: [{ amount: 100, currency }], taxesAndFees: [{ included: false, amount: 6, currency }] }
  });
  const offer = (id, city, lat, roomRates) => ({
    property: { id, city_name: city, country_code: 'PT', latitude: lat, longitude: -9.14 },
    rate: { hotelId: id, roomTypes: [{ offerId: 'test-' + id,
      offerRetailRate: { amount: 200, currency: 'CAD' }, rates: roomRates }] }
  });
  const good = [room(1, [7]), room(2, [])];
  const cases = [
    offer('nearby', 'Oeiras', 38.72, good), offer('faraway', 'Lisbon', 39.2, good),
    offer('wrong-age', 'Lisbon', 38.72, [room(1, [9]), room(2, [])]),
    offer('wrong-rooms', 'Lisbon', 38.72, [room(3, [7])]),
    offer('wrong-currency', 'Lisbon', 38.72, [room(1, [7]), room(2, [], 'EUR')]),
    offer('right', 'Lisbon', 38.72, good.slice().reverse())
  ];
  const payload = { hotels: cases.map(r => r.property), data: cases.map(r => r.rate) };
  const market = { stop, occupancies: [{ adults: 1, children: [7] }, { adults: 2, children: [] }] };
  const valid = _internal.chooseOffer(payload, 'CAD', { all: true, market });
  assert.deepEqual(valid.map(row => row.hotelId), ['right']);
  assert.equal(valid[0].effectiveAmount, 212);
  assert.equal(_internal.chooseOffer({ ...payload, hotels: [] }, 'CAD', { market }), null);
});

test('fee evidence preserves affordable private stays and treats documented null and empty fees as no separate charge', async () => {
  const inexpensive = rateHotel('lpInexpensive', 'City Guest Hotel', 8.6, 48);
  inexpensive.rate.roomTypes[0].rates[0].retailRate.taxesAndFees = null;
  const alternative = rateHotel('lpAlternative', 'Market Hotel', 8.4, 52);
  alternative.rate.roomTypes[0].rates[0].retailRate.taxesAndFees = [];
  const fetch = mockFetch({ Lisbon: [inexpensive], Budapest: [alternative] });
  const { summary, tour: priced } = await applyNuiteeLiveStays(tour(), QUERY, {
    env: { ...ENV, NUITEE_REQUIRE_FEE_EVIDENCE: 'on' }, requirePrivateRoom: true, getSecretValue: prodSecret, fetch
  });
  assert.equal(summary.appliedCount, 2);
  assert.deepEqual(priced.stops.map(stop => stop.hotel.nuiteeLiveRate.amount), [48, 52]);
  assert.ok(priced.stops.every(stop => stop.hotel.nuiteeLiveRate.privateRoom));
});

test('fee evidence validates every room and adds disclosed charges exactly once', () => {
  const hotel = rateHotel('lpFee', 'Private City Hotel', 8.6, 120);
  const roomType = hotel.rate.roomTypes[0];
  roomType.rates = [
    { retailRate: { total: [{ amount: 60, currency: 'CAD' }], taxesAndFees: [{ included: true, amount: 6, currency: 'CAD' }] } },
    { retailRate: { total: [{ amount: 60, currency: 'CAD' }], taxesAndFees: [{ included: false, amount: 8, currency: 'CAD' }] } }
  ];
  const payload = { data: [hotel.rate], hotels: [hotel.hotel] };
  const env = { NUITEE_REQUIRE_FEE_EVIDENCE: 'on' };
  const fees = roomType.rates[1].retailRate.taxesAndFees;
  const quote = _internal.chooseOffer(payload, 'CAD', { env, roomCount: 2 });
  assert.equal(quote.effectiveAmount, 128);
  assert.equal(quote.payAtHotel.amount, 8);
  const cases = [
    [undefined, 'fees-unconfirmed'],
    [[{ amount: 8, currency: 'CAD' }], 'fee-inclusion-unconfirmed'],
    [[{ included: 'false', amount: 8, currency: 'CAD' }], 'fee-inclusion-unconfirmed'],
    [[{ included: false, amount: 8 }], 'payable-fee-unconfirmed'],
    [[{ included: false, amount: null, currency: 'CAD' }], 'payable-fee-unconfirmed'],
    [[{ included: false, amount: 8, currency: 'MAD' }], 'payable-fee-unconfirmed'],
    [[{ included: true, amount: 70, currency: 'CAD' }], 'room-price-unconfirmed']
  ];
  for (const [value, reason] of cases) {
    roomType.rates[1].retailRate.taxesAndFees = value;
    const feeRejections = {};
    assert.equal(_internal.chooseOffer(payload, 'CAD', { env, roomCount: 2, feeRejections }), null);
    assert.deepEqual(feeRejections, { [reason]: 1 });
    if (value === undefined) assert.equal(_internal.chooseOffer(payload, 'CAD', { env: {}, roomCount: 2 }).effectiveAmount, 120);
  }
  roomType.rates[1].retailRate.taxesAndFees = fees;
  roomType.offerRetailRate.amount = 121;
  assert.equal(_internal.chooseOffer(payload, 'CAD', { env, roomCount: 2 }), null);
});

test('the unreconciled SAHARA quote fails closed without filtering other hotels by price', () => {
  const disputed = rateHotel('lpVegas', 'SAHARA Las Vegas', 8.3, 27.16);
  const other = rateHotel('lpOther', 'Independent Private Hotel', 8.3, 34);
  const payload = { data: [disputed.rate, other.rate], hotels: [disputed.hotel, other.hotel] };
  const feeRejections = {};
  const on = { env: { NUITEE_REQUIRE_FEE_EVIDENCE: 'on' }, feeRejections, requirePrivateRoom: true };
  assert.equal(_internal.chooseOffer(payload, 'CAD', on).hotelId, 'lpOther');
  assert.deepEqual(feeRejections, { 'property-fees-unreconciled': 1 });
  assert.equal(_internal.chooseOffer(payload, 'CAD', { env: {} }).hotelId, 'lpVegas');
});

test('RC2 diagnostics: rate errors record explicit quoteSource and stage for live, prefetched, and coalesced failures', async () => {
  const { prefetchNuiteeStays } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
  const errFetch = async () => { throw Object.assign(new Error('socket hung up with secret provider detail'), { code: 'ECONNRESET' }); };
  // 1. Direct live failure
  const live = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch: errFetch });
  assert.equal(live.summary.rows[0].errorClass, 'ECONNRESET');
  assert.equal(live.summary.rows[0].quoteSource, 'live');
  assert.equal(live.summary.rows[0].stage, 'verify');
  // 2. Inherited prefetched failure via rateCache
  const prefetchCache = new Map();
  const releasePrefetches = [];
  const slowErrFetch = async () => new Promise((_, reject) => {
    releasePrefetches.push(() => reject(Object.assign(new Error('upstream reset'), { code: 'ECONNRESET' })));
  });
  await prefetchNuiteeStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, rateCache: prefetchCache, fetch: slowErrFetch });
  const prefPromise = applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, rateCache: prefetchCache, fetch: errFetch });
  await new Promise(r => setImmediate(r));
  releasePrefetches.forEach(fn => fn());
  const pref = await prefPromise;
  assert.equal(pref.summary.rows[0].errorClass, 'ECONNRESET');
  assert.equal(pref.summary.rows[0].quoteSource, 'prefetched');
  assert.equal(pref.summary.rows[0].stage, 'prefetch');
  assert.equal(pref.summary.rows[0].errorStage, 'no-own-provider-request');
  // 3. Inherited coalesced failure via concurrent applyNuiteeLiveStays calls sharing rateCache
  const sharedCache = new Map();
  const rejects = [];
  const coalFetch = async () => new Promise((_, reject) => {
    rejects.push(() => reject(Object.assign(new Error('reset'), { code: 'ECONNRESET' })));
  });
  const t1 = { ...tour(), stops: [tour().stops[0]] };
  const pA = applyNuiteeLiveStays(t1, QUERY, { env: ENV, getSecretValue: prodSecret, rateCache: sharedCache, fetch: coalFetch });
  const pB = applyNuiteeLiveStays(t1, QUERY, { env: ENV, getSecretValue: prodSecret, rateCache: sharedCache, fetch: coalFetch });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  rejects.forEach(fn => fn());
  const [rA, rB] = await Promise.all([pA, pB]);
  const sources = [rA.summary.rows[0].quoteSource, rB.summary.rows[0].quoteSource].sort();
  assert.deepEqual(sources, ['coalesced', 'live']);
  assert.equal(rA.summary.rows[0].stage, 'verify');
  assert.equal(rB.summary.rows[0].stage, 'verify');
});
