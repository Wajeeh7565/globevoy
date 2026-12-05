'use strict';
// GV-REC-V2-V49: Nuitée rate requests share the client's time with the provider's own search limit
// (NUITEE_RATE_DEADLINE=on, off by default). Offline: the secret and every provider reply are mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planRateAttempt, HEADROOM_MS } = require('../../backend/services/providers/stays/nuitee/nuitee-rate-deadline');
const nuitee = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');
const { applyNuiteeLiveStays } = require('../../backend/services/domain/live-fares/nuitee-live-stays');

const ENV = { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'globevoy/production/nuitee' };
const QUERY = { currency: 'CAD', budget: '2500', adults: '2', rooms: '1', origin: 'YYZ' };
const prodSecret = async () => JSON.stringify({ apiKey: 'prod_test_not_real' });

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
const lisbonReply = JSON.stringify({
  data: [{ hotelId: 'lpB', roomTypes: [{ offerId: 'offer-lpB', offerRetailRate: { amount: 520, currency: 'CAD' }, rates: [{ name: 'Double', boardName: 'Room only', retailRate: { total: [{ amount: 520, currency: 'CAD' }], taxesAndFees: [{ included: true }] }, cancellationPolicies: { refundableTag: 'RFN', cancelPolicyInfos: [] } }] }] }],
  hotels: [{ id: 'lpB', hotelId: 'lpB', name: 'Good Value', rating: 8.4 }]
});

// Captures the client timer (ms >= 1000) and runs it after 10 ms so a hanging request times out quickly.
async function withFastTimers(work) {
  const real = global.setTimeout; const timers = [];
  global.setTimeout = (fn, ms, ...a) => (ms >= 1000 ? (timers.push(ms), real(fn, 10, ...a)) : real(fn, ms, ...a));
  try { return await work(timers); } finally { global.setTimeout = real; }
}

test('plan: a 12 s client limit asks the provider to stop at 8 s; neither limit is ever raised', () => {
  assert.deepEqual(planRateAttempt({ clientTimeoutMs: 12000 }), { send: true, reason: null, clientMs: 12000, providerS: 8 });
  // A longer client limit does not raise the provider above the request's own 10 s, and the client limit is kept as given.
  assert.equal(planRateAttempt({ clientTimeoutMs: 30000 }).providerS, 10);
  assert.equal(planRateAttempt({ clientTimeoutMs: 30000 }).clientMs, 30000);
  assert.equal(planRateAttempt({ clientTimeoutMs: 12000, requestedProviderS: 6 }).providerS, 6);
});

test('plan: the remaining live-check time shortens both limits; too little time sends nothing', () => {
  assert.deepEqual(planRateAttempt({ clientTimeoutMs: 12000, remainingMs: 9000 }), { send: true, reason: null, clientMs: 9000, providerS: 5 });
  const tooLate = planRateAttempt({ clientTimeoutMs: 12000, remainingMs: 7000 });
  assert.equal(tooLate.send, false);
  assert.equal(tooLate.reason, 'rates-insufficient-time');
  assert.equal(planRateAttempt({ clientTimeoutMs: 12000, remainingMs: 4000 + HEADROOM_MS }).providerS, 4);
  assert.equal(planRateAttempt({ clientTimeoutMs: NaN }).send, false);
});

test('switch off (default): the request body and the 12 s client limit are unchanged', async () => {
  const bodies = [];
  const fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return { status: 200, text: async () => lisbonReply }; };
  await withFastTimers(async timers => {
    const r = await applyNuiteeLiveStays(tour(), QUERY, { env: ENV, getSecretValue: prodSecret, fetch });
    assert.ok(bodies.length >= 1 && bodies.every(b => b.timeout === 10));
    assert.ok(timers.length >= 1 && timers.every(ms => ms === 12000));
    assert.ok(r.summary.rows.every(row => row.providerTimeoutS === undefined));
    assert.ok(r.summary.rows.every(row => row.responseBytes === Buffer.byteLength(lisbonReply)));
    // V49 experiment counts: hotels and offers in the reply, usable offers after the planner's checks (counts only).
    assert.ok(r.summary.rows.every(row => row.hotelsReturned === 1 && row.offersReturned === 1 && Number.isInteger(row.usableOffers)));
    assert.ok(r.summary.rows.every(row => !('hotelName' in row) && !('amount' in row)));
  });
});

test('switch on: the provider limit is 8 s inside the unchanged 12 s client limit, and the cache key is unchanged', async () => {
  const bodies = [];
  const fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return { status: 200, text: async () => lisbonReply }; };
  const rateCache = new Map();
  await withFastTimers(async timers => {
    const r = await applyNuiteeLiveStays(tour(), QUERY, { env: { ...ENV, NUITEE_RATE_DEADLINE: 'on' }, getSecretValue: prodSecret, fetch, rateCache });
    assert.ok(bodies.every(b => b.timeout === 8));
    assert.ok(timers.every(ms => ms === 12000));
    assert.ok(r.summary.rows.every(row => row.providerTimeoutS === 8));
    // The search's request cache is keyed by the request as built (timeout 10), so a prefetched reply is still reused.
    assert.ok([...rateCache.keys()].every(k => JSON.parse(k).timeout === 10));
  });
});

test('switch on: with too little live-check time left, no request is sent or counted', async () => {
  let fetched = 0, begun = 0;
  const verification = { signal: new AbortController().signal, remainingMs: () => 6000, beginSend() { begun++; return { headers() {}, finish() {} }; } };
  const accounting = { count: 0 };
  await assert.rejects(
    nuitee.postJson(nuitee.RATE_URL, { timeout: 10, cityName: 'Lisbon' }, 'prod_test_not_real',
      { env: { NUITEE_RATE_DEADLINE: 'on' }, fetch: async () => { fetched++; }, verification, requestAccounting: accounting }),
    error => error.code === 'rates-insufficient-time');
  assert.equal(fetched, 0);
  assert.equal(begun, 0);
  assert.equal(accounting.count, 0);
});

test('switch on: a stop that still times out keeps its estimate and is not labelled live; the other stop is live', async () => {
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.cityName === 'Budapest') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    return { status: 200, text: async () => lisbonReply };
  };
  await withFastTimers(async () => {
    const r = await applyNuiteeLiveStays(tour(), QUERY, { env: { ...ENV, NUITEE_RATE_DEADLINE: 'on' }, getSecretValue: prodSecret, fetch });
    assert.equal(r.summary.reason, 'partial-hotel-coverage');
    const [lisbon, budapest] = r.tour.stops;
    assert.equal(lisbon.hotel.livePriceVerified, true);
    assert.equal(budapest.hotel.name, 'Estimate Budapest');
    assert.notEqual(budapest.hotel.livePriceVerified, true);
    assert.equal(budapest.hotel.nuiteeLiveRate, undefined);
    const row = r.summary.rows.find(x => x.index === 1);
    assert.equal(row.applied, false);
    assert.equal(row.reason, 'rates-timeout');
  });
});

test('switch on: a stop skipped for lack of time reports its own reason, not a generic error', async () => {
  const verification = { signal: new AbortController().signal, remainingMs: () => 5000, beginSend() { return { headers() {}, finish() {} }; }, cache() {} };
  const r = await applyNuiteeLiveStays(tour(), QUERY, { env: { ...ENV, NUITEE_RATE_DEADLINE: 'on' }, getSecretValue: prodSecret, fetch: async () => { throw new Error('must not send'); }, verification });
  assert.ok(r.summary.rows.every(row => row.reason === 'rates-insufficient-time' && row.applied === false));
  assert.equal(r.summary.providerRequests, 0);
  assert.equal(r.summary.applied, false);
});
