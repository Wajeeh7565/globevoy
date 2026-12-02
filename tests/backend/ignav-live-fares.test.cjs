'use strict';

// Offline: Ignav is mocked; any real network call fails the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyIgnavLiveFares: applyRaw } = require('../../backend/services/domain/live-fares/ignav-live-fares');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const applyIgnavLiveFares = (tour, query, options) => applyRaw(tour, query, { ...options, requestGuard: ignav._internal.createGuard() });
const { enrichFlightLeg } = require('../../backend/services/providers/links/partner-links');

const ENV = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'test-not-real' };
const node = (code, city) => ({ airportCode: code, code, city });
function tour() {
  return {
    estimatedTotalUsd: 1500,
    legs: [
      { mode: 'flight', transportType: 'flight', from: node('YYZ', 'Toronto'), to: node('LIS', 'Lisbon'), departureDate: '2027-02-02', estimatedTransportUsd: 400, estimatedFlightUsd: 400 },
      { mode: 'flight', transportType: 'flight', from: node('LIS', 'Lisbon'), to: node('BUD', 'Budapest'), departureDate: '2027-02-06', estimatedTransportUsd: 120, estimatedFlightUsd: 120 },
      { mode: 'flight', transportType: 'flight', from: node('BUD', 'Budapest'), to: node('YYZ', 'Toronto'), departureDate: '2027-02-10', estimatedTransportUsd: 500, estimatedFlightUsd: 500 }
    ],
    stops: [{ city: 'Lisbon', hotel: { estimatedStayUsd: 240 } }, { city: 'Budapest', hotel: { estimatedStayUsd: 240 } }]
  };
}
const FARES = { 'YYZ-LIS': 502, 'LIS-BUD': 136, 'BUD-YYZ': 725 };
function fareFetch({ failRoute, currency = 'CAD' } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    const key = `${body.origin}-${body.destination}`;
    if (key === failRoute) return { ok: true, status: 200, text: async () => JSON.stringify({ itineraries: [] }) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
      { ignav_id: `id${key.replace('-', '')}00`, price: { amount: FARES[key], currency, status: 'verified' }, outbound: { carrier: 'X', duration_minutes: 300, segments: [{ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: body.origin, local_time: body.departure_date + 'T10:00:00' }, arrival: { airport: body.destination } }] } }
    ] }) };
  };
  fn.calls = calls;
  return fn;
}
const QUERY = { currency: 'CAD', budget: '2500', adults: '1', origin: 'YYZ' };

test('disabled: no calls, tour unchanged', async () => {
  const t = tour();
  const r = await applyIgnavLiveFares(t, QUERY, { env: {}, fetchFn: () => { throw new Error('network'); } });
  assert.equal(r.summary.applied, false);
  assert.equal(r.summary.reason, 'ignav-disabled');
  assert.equal(r.tour, t);
});

test('all legs priced atomically in CAD, evidence is LIVE decision-grade with ignavId', async () => {
  const f = fareFetch();
  const r = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn: f });
  assert.equal(r.summary.applied, true, JSON.stringify(r.summary));
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls.map(c => c.market), ['CA', 'CA', 'CA']);
  const ev = r.tour.legs[0].providerDateEvidence;
  assert.equal(ev.source, 'ignav-live-one-way');
  assert.equal(ev.providerPartyTotalAmount, 502);
  assert.equal(ev.currency, 'CAD');
  assert.equal(ev.ignavId, 'idYYZLIS00');
  assert.equal(ev.priceEvidence.sourceType, 'LIVE');
  assert.equal(ev.priceEvidence.isExactDate, true);
  assert.equal(r.tour.legs[0].liveFareVerified, true);
  assert.ok(r.summary.afterTotalUsd > 0);
  assert.equal(typeof r.summary.overBudget, 'boolean');
});

test('one missing leg: the other legs get live prices, the missing leg keeps its estimate', async () => {
  const t = tour();
  const r = await applyIgnavLiveFares(t, QUERY, { env: ENV, fetchFn: fareFetch({ failRoute: 'LIS-BUD' }) });
  assert.equal(r.summary.applied, true);
  assert.equal(r.summary.partial, true);
  assert.equal(r.summary.reason, 'ignav-partial-live-coverage');
  assert.equal(r.summary.failedLegs.length, 1);
  assert.equal(r.summary.failedLegs[0].destination, 'BUD');
  const flights = t.legs.map((l, i) => ({ l, i })).filter(({ l }) => /flight/.test(l.mode || l.transportType || ''));
  assert.equal(r.summary.liveFlightLegCount, flights.length - 1);
  for (const { l, i } of flights) {
    const out = r.tour.legs[i], missing = `${l.from.airportCode || l.from.code}-${l.to.airportCode || l.to.code}` === 'LIS-BUD';
    assert.equal(out.liveFareVerified === true, !missing);
    if (missing) { assert.equal(out.estimatedTransportUsd, l.estimatedTransportUsd); assert.notEqual(out.providerDateEvidence?.sourceType, 'LIVE'); } else assert.equal(out.providerDateEvidence.sourceType, 'LIVE');
  }
  assert.equal(typeof r.summary.overBudget, 'boolean');
});

test('no live leg at all leaves the tour unchanged', async () => {
  const t = tour();
  const r = await applyIgnavLiveFares(t, QUERY, { env: ENV, fetchFn: fareFetch({ currency: 'USD' }) });
  assert.equal(r.summary.applied, false);
  assert.equal(r.summary.reason, 'ignav-no-live-coverage');
  assert.equal(r.tour, t);
});

test('currency mismatch fails closed', async () => {
  const r = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn: fareFetch({ currency: 'USD' }) });
  assert.equal(r.summary.applied, false);
  assert.equal(r.summary.failedLegs[0].reason, 'currency-mismatch');
});

test('infants are not sent to Ignav', async () => {
  const r = await applyIgnavLiveFares(tour(), { ...QUERY, infants: '1' }, { env: ENV, fetchFn: fareFetch() });
  assert.equal(r.summary.reason, 'ignav-infants-not-supported');
});

test('booking button carries the Ignav lookup and no commission claim', async () => {
  const r = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn: fareFetch() });
  const leg = enrichFlightLeg(r.tour.legs[0], QUERY);
  assert.equal(leg.booking.liveBookingLinks.ignavId, 'idYYZLIS00');
  assert.equal(leg.booking.liveBookingLinks.endpoint, '/api/flight-booking-links');
  assert.equal(leg.booking.liveBookingLinks.commissionEarned, false);
  assert.equal(leg.priceProvenance.provider, 'Ignav');
  assert.equal(leg.booking.referralPriceGuaranteed, false);
});

test('667A live verification preserves Ignav evidence without re-querying flights', async () => {
  const r = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn: fareFetch() });
  const saved = { flag: process.env.ENABLE_LIVE_PROVIDER_VERIFICATION_667A, fetch: global.fetch };
  process.env.ENABLE_LIVE_PROVIDER_VERIFICATION_667A = 'true';
  const hits = [];
  global.fetch = async (url) => { hits.push(String(url)); throw new Error('offline'); };
  try {
    delete require.cache[require.resolve('../../backend/services/domain/live-fares/live-provider-verification')];
    const { verifyTourWithLiveProviders } = require('../../backend/services/domain/live-fares/live-provider-verification');
    const v = await verifyTourWithLiveProviders(r.tour, QUERY);
    for (const leg of v.tour.legs) {
      assert.equal((leg.providerDateEvidence || {}).source, 'ignav-live-one-way');
      assert.equal(leg.liveFareVerified, true);
    }
    assert.equal(hits.some(u => /travelpayouts|aviasales|duffel/i.test(u)), false, hits.join(','));
  } finally {
    if (saved.flag === undefined) delete process.env.ENABLE_LIVE_PROVIDER_VERIFICATION_667A; else process.env.ENABLE_LIVE_PROVIDER_VERIFICATION_667A = saved.flag;
    global.fetch = saved.fetch;
  }
});

test('city codes are searched at the main airport, and untyped long legs count as flights', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    seen.push(JSON.stringify(body) + ' ' + url);
    return { ok: true, status: 200, text: async () => JSON.stringify({ itineraries: [] }) };
  };
  const n = (code, lat, lng) => ({ code, airportCode: code, city: code, latitude: lat, longitude: lng });
  const t = { estimatedTotalUsd: 1000, stops: [{ city: 'London' }, { city: 'Amsterdam' }], legs: [
    { mode: 'flight', from: n('YYZ', 43.7, -79.6), to: n('LON', 51.5, -0.1), departureDate: '2027-02-02', estimatedTransportUsd: 400 },
    { from: n('LON', 51.5, -0.1), to: n('AMS', 52.4, 4.9), departureDate: '2027-02-06', estimatedTransportUsd: 100 },
    { mode: 'train', from: n('AMS', 52.4, 4.9), to: n('BRU', 50.8, 4.4), departureDate: '2027-02-09', estimatedTransportUsd: 60 },
    { from: n('AMS', 52.4, 4.9), to: n('RTM', 51.9, 4.4), departureDate: '2027-02-09', estimatedTransportUsd: 20 }
  ] };
  const r = await applyIgnavLiveFares(t, QUERY, { env: ENV, fetchFn });
  assert.equal(r.summary.requiredFlightLegCount, 2, 'flight + untyped 360 km leg; train and short untyped leg excluded');
  const all = seen.join('\n');
  assert.match(all, /LHR/); assert.doesNotMatch(all, /"LON"|origin=LON|destination=LON/);
});


test('five flight legs are checked only for an opted-in four-city fare-map loop', async () => {
  const t = tour();
  const chain = ['YYZ', 'LIS', 'BUD', 'VIE', 'PRG', 'YYZ'];
  t.selectionSource = 'fare-map-beam';
  t.stops = chain.slice(1, -1).map(code => ({ city: code, hotel: { estimatedStayUsd: 150 } }));
  t.legs = chain.slice(1).map((to, i) => ({ ...t.legs[0], from: node(chain[i]), to: node(to),
    departureDate: '2027-02-' + String(2 + 4 * i).padStart(2, '0') }));
  const calls = [];
  const fetchFn = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(),
      itineraries: [{ price: { amount: 100, currency: 'CAD', status: 'verified' }, outbound: {
        segments: [{ departure: { airport: body.origin, local_time: body.departure_date + 'T09:00:00' },
          arrival: { airport: body.destination, local_time: body.departure_date + 'T14:00:00' } }]
      } }] }) };
  };
  const attempt = (candidate, enabled) => applyIgnavLiveFares(candidate, QUERY, {
    env: { ...ENV, FARE_MAP_FOUR_CITY_LIVE: enabled }, fetchFn
  });
  assert.equal((await attempt(t)).summary.reason, 'too-many-flight-legs');
  assert.equal((await attempt({ ...t, selectionSource: 'other' }, 'on')).summary.reason, 'too-many-flight-legs');
  assert.equal(calls.length, 0);
  const priced = await attempt(t, 'on');
  assert.equal(priced.summary.providerRequests, 5);
  assert.ok(priced.tour.legs.every(l => l.liveFareVerified));
  assert.deepEqual(calls.map(c => c.destination), chain.slice(1));
});

test('layover rule (GV-REC-WEEK1): a cheaper 11-hour-layover fare is skipped for a dearer one-stop fare with a short connection, at no extra request', async () => {
  const calls = [];
  const it = (id, amount, segs) => ({ ignav_id: id, price: { amount, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'X', segments: segs } });
  const s = (from, to, date, dep, arr) => ({ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: from, local_time: `${date}T${dep}:00` }, arrival: { airport: to, local_time: `${date}T${arr}:00` } });
  const fetchFn = async (url, init) => {
    const b = JSON.parse(init.body); calls.push(b);
    const d = b.departure_date, o = b.origin, t = b.destination;
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
      it(`long${o}${t}`, 300, [s(o, 'HUB', d, '06:00', '08:00'), s('HUB', t, d, '19:00', '23:00')]),
      it(`short${o}${t}`, 360, [s(o, 'HUB', d, '06:00', '08:00'), s('HUB', t, d, '09:30', '13:00')])
    ] }) };
  };
  const off = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn });
  assert.equal(off.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 300);
  calls.length = 0;
  const on = await applyIgnavLiveFares(tour(), QUERY, { env: { ...ENV, FARE_MAP_LAYOVER_RULE: 'on' }, fetchFn });
  assert.equal(on.summary.applied, true, JSON.stringify(on.summary));
  assert.equal(calls.length, 3, 'one request per leg, as before');
  assert.equal(on.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 360);
  const nonstop = await applyIgnavLiveFares(tour(), QUERY, { env: { ...ENV, FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_MAX_STOPS: '0' }, fetchFn });
  assert.equal(nonstop.summary.applied, false);
  assert.ok(nonstop.summary.failedLegs.every(l => l.reason === 'no-fare-within-layover-rule'), JSON.stringify(nonstop.summary.failedLegs));
});

test('layover rule (GV-REC-WEEK1): a 24-hour-plus connection is reported as a stopover opportunity, never used as the flight', async () => {
  const it = (id, amount, segs) => ({ ignav_id: id, price: { amount, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'X', segments: segs } });
  const s = (from, to, dep, arr) => ({ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: from, local_time: `${dep}:00` }, arrival: { airport: to, local_time: `${arr}:00` } });
  const fetchFn = async (url, init) => {
    const b = JSON.parse(init.body), d = b.departure_date, o = b.origin, t = b.destination;
    const next = new Date(Date.parse(d) + 2 * 86400000).toISOString().slice(0, 10);
    return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
      it(`stop${o}${t}`, 250, [s(o, 'KEF', `${d}T06:00`, `${d}T12:00`), s('KEF', t, `${next}T09:00`, `${next}T13:00`)]),
      it(`direct${o}${t}`, 400, [s(o, t, `${d}T10:00`, `${d}T20:00`)])
    ] }) };
  };
  const r = await applyIgnavLiveFares(tour(), QUERY, { env: { ...ENV, FARE_MAP_LAYOVER_RULE: 'on' }, fetchFn });
  assert.equal(r.summary.applied, true, JSON.stringify(r.summary));
  assert.equal(r.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 400, 'the direct flight is used');
  assert.equal(r.summary.stopoverOpportunities.length, 3);
  assert.deepEqual({ ...r.summary.stopoverOpportunities[0], departureDate: undefined }, { airport: 'KEF', hours: 45, price: 250, currency: 'CAD', sameTicket: true, origin: 'YYZ', destination: 'LIS', departureDate: undefined });
});
