'use strict';
// GV-REC-RELIABILITY-008: found by 25 searches on the production website and 50 paired staging searches (22 December 2026).
const test = require('node:test'), assert = require('node:assert/strict');
const { invocation } = require('../../backend/services/analytics/verification-analytics');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { gate, describe, recorded } = require('../../ops/live/paired-staging/engine.cjs');

const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_GENERATED_TOUR_651A: 'true', FARE_MAP_TABLE: 'test', FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_REQUIRE_LIVE: 'true' };
const nothing = { env, dynamo: { async send() { return {}; } }, fareMap: { env, now: Date.now(), readRoutes: async () => [], dynamo: { async send() { return {}; } }, hotelRatios: new Map(), priceIndex: new Map() } };
const query = { mode: 'generated-tour', recommendationScope: 'generated-multicity-tour', origin: 'Toronto (YYZ)', budget: '500', currency: 'CAD', adults: '1', passengers: '1', tripLength: 'auto', dateMode: 'flexible', flexible: 'true', month: '2027-02' };

test('a pool search with no route still answers in pool mode, so the website does not send two more searches', async () => {
  process.env.ENABLE_FARE_MAP_OPTIMIZER = process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const r = await getGeneratedTour({ ...query, pool: '1', poolShow: '3' }, nothing);
  assert.equal(r.tour, null);
  assert.equal(r.poolMode, true);
  assert.deepEqual([r.poolSize, r.poolRemaining, r.poolShownRoutes], [0, 0, []]);
  assert.ok(r.noTrip?.title, 'the customer still gets the explanation');
  const old = await getGeneratedTour(query, nothing);
  assert.equal(old.poolMode, undefined, 'a request without a pool is unchanged');
});

const telemetry = { policy: 'p', deadlineMs: 1, maxSends: 1, elapsedMs: 1, estimatedPoolSize: 1, verifiedShownCount: 0, stopReason: 'x', usage: {}, flightMemory: {}, attempts: [] };
const inputs = q => invocation({ event: { requestContext: {} }, context: { awsRequestId: 'test' }, query: q, telemetry, status: 200, latencyMs: 1, env: {}, algorithmVersion: 'test', searchId: 's', tripBudgetBand: 'b' }).inputs;

test('the verification record names the real origin airport and never the typed text', () => {
  assert.deepEqual((({ origin, market, currency }) => ({ origin, market, currency }))(inputs({ origin: 'Toronto (YYZ)', currency: 'CAD' })), { origin: 'Toronto', market: 'CA', currency: 'CAD' });
  assert.equal(inputs({ origin: 'Vancouver (YVR)', currency: 'CAD' }).origin, 'YVR');
  const us = inputs({ origin: 'New York (JFK)', currency: 'USD' });
  assert.deepEqual([us.origin, us.market, us.currency], ['JFK', null, 'USD']);
  assert.ok(!JSON.stringify(inputs({ origin: 'my home at 12 Example Street' })).includes('Example'));
  assert.equal(inputs({ origin: 'my home at 12 Example Street' }).origin, 'other');
});

test('the paired staging engine reaches only the two price addresses and stops at its cap', async () => {
  const sends = [], calls = [], realFetch = async u => { calls.push(u); return { ok: true, status: 200, text: async () => '{"itineraries":[]}' }; };
  const fetch = gate({ mode: 'live', cap: 2, sends, phase: { now: 'search', price: () => 1 }, realFetch });
  const fare = 'https://ignav.com/api/fares/one-way', init = { method: 'POST', body: '{"origin":"YYZ"}' };
  for (const url of ['https://ignav.com/api/fares/booking-links', 'https://api.liteapi.travel/v3.0/rates/book', 'https://api.liteapi.travel/v3.0/rates/prebook', 'https://example.com/'])
    await assert.rejects(fetch(url, init), /address not allowed/);
  await assert.rejects(fetch(fare, { method: 'GET' }), /address not allowed/);
  await fetch(fare, init); await fetch(fare, init);
  await assert.rejects(fetch(fare, init), /request cap/);
  assert.equal(calls.length, 2);
  assert.ok(!JSON.stringify(describe('ignav', {}, '{"itineraries":[{"ignav_id":"secret-offer","price":{"amount":10,"currency":"CAD"}}]}')).includes('secret-offer'));
});

test('the paired staging engine gives the planner the learned hotel prices and the price index', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), now = Date.now();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gv008-')), 'map.json.gz');
  fs.writeFileSync(file, require('node:zlib').gzipSync(JSON.stringify({ takenAt: new Date(now).toISOString(), partitions: {}, memory: [['porto_pt', { ratio: 1.4, n: 9, at: now }]],
    priceIndex: [{ cityId: 'porto-pt', levelRatio: 1.2, collectedAt: new Date(now - 1000).toISOString(), ttlMs: now + 864e5 }] })));
  const { options } = recorded(file), table = { dynamo: options.dynamo, fresh: true, env: { FARE_MAP_TABLE: 'recorded', PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on' } };
  // The trip builder calls these loaders itself; an empty answer would silently replace the maps passed in.
  const memory = await require('../../backend/services/domain/live-fares/hotel-price-memory').load(table);
  const index = await require('../../backend/services/domain/pricing/hotel-price-index/store').loadAll(table);
  assert.equal(memory.get('porto_pt')?.ratio, 1.4);
  assert.equal(index.get('porto-pt')?.levelRatio, 1.2);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('the hotel-only test changes nothing but the Nuitée search limit and cannot exceed one request per stay', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { run } = require('../../ops/live/paired-staging/hotel-limit.cjs');
  const settings = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gv008-')), 's.json'); fs.writeFileSync(settings, '{"NUITEE_GUEST_NATIONALITY":"CA"}');
  const bodies = [], fetch = async (url, init) => { bodies.push([url, JSON.parse(init.body)]); return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{"data":[]}' }; };
  const stay = limit => ({ pair: 1, limit, city: 'Cancun', country: 'MX', checkin: '2099-02-02', checkout: '2099-02-07', nights: 5, adults: 2 });
  const r = await run({ live: false, stays: [stay(10), stay(6)], settings, fetch });
  assert.deepEqual([r.ok, r.sent, bodies.length], [true, 2, 2]);
  assert.ok(bodies.every(([url]) => url === 'https://api.liteapi.travel/v3.0/hotels/rates'));
  const [a, b] = bodies.map(x => x[1]).sort((x, y) => y.timeout - x.timeout);
  assert.deepEqual([a.timeout, b.timeout, a.limit], [10, 6, 20]);
  assert.deepEqual({ ...a, timeout: 0 }, { ...b, timeout: 0 });
  await assert.rejects(run({ live: false, stays: [stay(10), stay(6), stay(6)], settings, fetch }), /stays/);
  await assert.rejects(run({ live: false, stays: [stay(3)], settings, fetch }), /stays/);
  await assert.rejects(run({ live: true, stays: [stay(6)], settings, fetch }), /keys/);
  assert.equal(bodies.length, 2, 'refused calls send nothing');
});

test('NUITEE_SEARCH_SECONDS shortens city hotel searches only, and changes nothing when unset or invalid', () => {
  const { _internal: { stopRequest } } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
  const { _internal: { searchBody } } = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');
  const stop = { city: 'Cancun', countryCode: 'MX', nights: 5, checkin: '2099-02-02', checkout: '2099-02-07' }, tour = { stops: [stop], legs: [] }, q = { adults: 2, passengers: 2 };
  const body = v => stopRequest(stop, 0, tour, q, { NUITEE_GUEST_NATIONALITY: 'CA', ...(v === undefined ? {} : { NUITEE_SEARCH_SECONDS: v }) }, 'CAD').body;
  for (const v of [undefined, '', '0', '3', '11', '6.5', 'fast', '10']) assert.deepEqual(body(v), body(undefined), String(v));
  assert.equal(body(undefined).timeout, 10);
  assert.deepEqual(body('6'), { ...body(undefined), timeout: 6 });
  const chosen = searchBody({ ...stop, hotel: { nuiteeHotelId: 'lp1' }, nuiteeHotelId: 'lp1' }, q, { checkin: stop.checkin, checkout: stop.checkout }, 'MX', { NUITEE_GUEST_NATIONALITY: 'CA', NUITEE_SEARCH_SECONDS: '6' });
  assert.deepEqual([chosen.hotelIds, chosen.timeout], [['lp1'], 10], 'the check of a selected hotel keeps its full time');
});
