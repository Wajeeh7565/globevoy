'use strict';
// GV-REC-RELIABILITY-008: found by 25 searches on the production website and 50 paired staging searches (22 December 2026).
const test = require('node:test'), assert = require('node:assert/strict');
const { invocation } = require('../../backend/services/analytics/verification-analytics');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { gate, describe } = require('../../ops/live/paired-staging/engine.cjs');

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
