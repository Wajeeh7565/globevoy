'use strict';
// Offline: the 15-minute Ignav price memory (GV-IGNAV-CACHE-001). No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const cache = require('../../backend/services/domain/live-fares/ignav-fare-cache');

const ENV = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'test-key-not-real' };
const payload = () => ({ observed_at: new Date().toISOString(), itineraries: [
  { ignav_id: 'cache-test-0001', price: { amount: 300, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'TAP', duration_minutes: 420, segments: [{ marketing_carrier_code: 'TP', flight_number: '260', departure: { airport: 'YYZ', local_time: '2027-03-12T10:00:00' }, arrival: { airport: 'LIS', local_time: '2027-03-12T22:00:00' } }] } }] });
const fetchCounter = (status = 200) => { const f = async () => { f.calls++; return { ok: status === 200, status, text: async () => JSON.stringify(payload()) }; }; f.calls = 0; return f; };
const input = { origin: 'YYZ', destination: 'LIS', departureDate: '2027-03-12', adults: 1, children: 0, currency: 'CAD' };
function fakeDynamo() {
  const items = new Map();
  return { items, send: async c => { const i = c.input; const k = i.Key ? i.Key.sk.S : i.Item.sk.S;
    if (i.Item) { items.set(k, i.Item); return {}; } return { Item: items.get(k) }; } };
}
const fresh = () => cache._internal.memory.clear();

test('same flight within 15 minutes: one Ignav call, reuse is labelled and its booking proof is valid', async () => {
  fresh();
  const fetchFn = fetchCounter(), counter = {};
  const opts = { env: ENV, fetchFn, requestGuard: ignav._internal.createGuard(), sharedCache: false, counter };
  const a = await cache.searchOneWayCached(input, opts), b = await cache.searchOneWayCached(input, opts);
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  assert.equal(fetchFn.calls, 1); assert.equal(b.fromCache, true);
  assert.deepEqual(counter, { calls: 1, cacheHits: 1 });
  assert.equal(b.cheapest.ignavId, 'cache-test-0001');
  assert.ok(ignav._internal.validProof(b.cheapest.ignavId, b.cheapest.bookingProof, ENV), 'booking proof re-signed');
  // Different party or date is a different flight search.
  await cache.searchOneWayCached({ ...input, adults: 2 }, opts);
  assert.equal(fetchFn.calls, 2);
});

test('after 15 minutes, and after a failure, Ignav is asked again', async () => {
  fresh();
  let now = Date.now();
  const fetchFn = fetchCounter();
  const opts = { env: ENV, fetchFn, requestGuard: ignav._internal.createGuard(), sharedCache: false, clock: () => now };
  await cache.searchOneWayCached(input, opts);
  now += cache.TTL_MS + 1000;
  await cache.searchOneWayCached(input, opts);
  assert.equal(fetchFn.calls, 2);
  fresh();
  const failing = fetchCounter(500), o2 = { ...opts, fetchFn: failing, clock: Date.now };
  const x = await cache.searchOneWayCached(input, o2), y = await cache.searchOneWayCached(input, o2);
  assert.equal(x.ok, false); assert.equal(y.ok, false); assert.equal(failing.calls, 2, 'failures are never remembered');
});

test('shared store: another Lambda instance reuses the stored price; store errors fall back to Ignav', async () => {
  fresh();
  const dynamo = fakeDynamo(), env = { ...ENV, FARE_MAP_TABLE: 'globevoy-fare-map' }, fetchFn = fetchCounter();
  const opts = { env, fetchFn, requestGuard: ignav._internal.createGuard(), dynamo };
  await cache.searchOneWayCached(input, opts);
  assert.equal(dynamo.items.size, 1);
  const stored = [...dynamo.items.values()][0];
  assert.equal(stored.pk.S, 'LIVE#ignav'); assert.ok(!stored.result.S.includes('bookingProof'), 'proofs are not stored');
  fresh(); // a different instance: empty memory
  const r = await cache.searchOneWayCached(input, opts);
  assert.equal(fetchFn.calls, 1); assert.equal(r.fromCache, true);
  fresh();
  const broken = { send: async () => { throw new Error('dynamo down'); } };
  const z = await cache.searchOneWayCached(input, { ...opts, dynamo: broken });
  assert.equal(z.ok, true); assert.equal(fetchFn.calls, 2);
});

test('live-fare step reports real calls and reuses remembered flights', async () => {
  fresh();
  const { applyIgnavLiveFares } = require('../../backend/services/domain/live-fares/ignav-live-fares');
  const fetchFn = fetchCounter();
  const tour = { legs: [{ mode: 'flight', from: { code: 'YYZ' }, to: { code: 'LIS' }, departureDate: '2027-03-12', estimatedTransportUsd: 400 }], stops: [] };
  const q = { currency: 'CAD', adults: '1' };
  const one = await applyIgnavLiveFares(tour, q, { env: ENV, fetchFn, fareCache: true, requestGuard: ignav._internal.createGuard() });
  const two = await applyIgnavLiveFares(tour, q, { env: ENV, fetchFn, fareCache: true, requestGuard: ignav._internal.createGuard() });
  assert.equal(one.summary.providerRequests, 1); assert.equal(two.summary.providerRequests, 0); assert.equal(two.summary.cacheHits, 1);
  assert.equal(fetchFn.calls, 1);
});

test('RC2 shared verification: exact key identity separates party, currency, airports, dates, and stops', () => {
  const kBase = cache._internal.keyFor(input, ENV);
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, adults: 2 }, ENV), 'party adults');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, children: 1 }, ENV), 'party children');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, currency: 'USD' }, ENV), 'currency');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, origin: 'YUL' }, ENV), 'origin airport');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, destination: 'MAD' }, ENV), 'destination airport');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, departureDate: '2027-03-13' }, ENV), 'departure date');
  assert.notEqual(kBase, cache._internal.keyFor({ ...input, maxStops: 0 }, ENV), 'maxStops');
});

test('RC2 shared verification: initiator abort does not poison a joined waiter, and failures are never cached', async () => {
  fresh();
  let resolveFetch, calls = 0;
  const slowFetch = async () => {
    calls++;
    return new Promise(resolve => {
      resolveFetch = () => resolve({ ok: true, status: 200, text: async () => JSON.stringify(payload()) });
    });
  };
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const baseOpts = { env: ENV, fetchFn: slowFetch, requestGuard: ignav._internal.createGuard(), sharedCache: false };
  const p1 = cache.searchOneWayCached(input, { ...baseOpts, signal: ac1.signal });
  const p2 = cache.searchOneWayCached(input, { ...baseOpts, signal: ac2.signal });
  // Caller 1 cancels before upstream finishes.
  ac1.abort();
  const r1 = await p1;
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'ignav-caller-aborted');
  // Upstream resolves cleanly for Caller 2 (joined) and warms cache!
  resolveFetch();
  const r2 = await p2;
  assert.equal(r2.ok, true, 'joined waiter succeeds despite initiator cancellation');
  assert.equal(r2.fromCoalesced, true);
  assert.equal(calls, 1, 'exactly one upstream request sent');
  // Subsequent warm call hits memory cache (0 new calls).
  const r3 = await cache.searchOneWayCached(input, baseOpts);
  assert.equal(r3.ok, true);
  assert.equal(r3.fromCache, true);
  assert.equal(calls, 1);

  // Joined failure is never cached: subsequent retry calls upstream fresh.
  fresh();
  let failCalls = 0;
  const failFetch = async () => { failCalls++; return { ok: false, status: 503, text: async () => '{}' }; };
  const failOpts = { env: ENV, fetchFn: failFetch, requestGuard: ignav._internal.createGuard(), sharedCache: false };
  const [f1, f2] = await Promise.all([
    cache.searchOneWayCached(input, failOpts),
    cache.searchOneWayCached(input, failOpts)
  ]);
  assert.equal(f1.ok, false);
  assert.equal(f2.ok, false);
  assert.equal(failCalls, 1, 'concurrent failures still coalesce');
  await cache.searchOneWayCached(input, failOpts);
  assert.equal(failCalls, 2, 'failed lookup is not cached and retries cleanly');
});
