'use strict';
// GV-FLIGHT-MEM-001: flight price memory (learned live/planned ratios) and calibrated planning.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const mem = require('../../backend/services/domain/live-fares/flight-price-memory');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { fixture } = require('./fare-map-fixtures.cjs');

const leg = (from, to, km, estimated = false) => ({ distanceKm: km, estimatedTransportUsd: 100, providerDateEvidence: { origin: from, destination: to, ...(estimated ? { dateEstimated: true } : {}) } });
function fakeDynamo() { let item; return { get item() { return item; }, send: async c => { if (c.input.Item) { item = c.input.Item; return {}; } if (c.input.Key) return { Item: item }; return {}; } }; }

test('off unless FARE_MAP_FLIGHT_CALIBRATION is learn or on: no reads, no writes', async () => {
  mem._internal.reset();
  const db = fakeDynamo(), env = { FARE_MAP_TABLE: 'tbl' };
  assert.equal((await mem.load({ env, dynamo: db })).size, 0);
  assert.equal(await mem.record([{ leg: leg('YTO', 'MEX', 3300), index: 0, count: 3, plannedUsd: 100, liveUsd: 190 }], { env, dynamo: db }), 0);
  assert.equal(db.item, undefined);
  assert.equal(mem.mode({ FARE_MAP_FLIGHT_CALIBRATION: 'learn' }), 'learn');
  assert.equal(mem.mode({ FARE_MAP_FLIGHT_CALIBRATION: 'yes' }), null);
  const src = fs.readFileSync(require.resolve('../../backend/services/domain/fare-map/fare-map-optimizer'), 'utf8');
  assert.match(src, /const flightSafe=flightCalibration==='on'\?/);
});

test('learns per route and per bucket; a route with few checks borrows from its bucket and the prior', async () => {
  mem._internal.reset();
  const db = fakeDynamo(), env = { FARE_MAP_TABLE: 'tbl', FARE_MAP_FLIGHT_CALIBRATION: 'learn' };
  const a = leg('YTO', 'MEX', 3300), b = leg('YTO', 'GUA', 4000);
  assert.equal(await mem.record([{ leg: a, index: 0, count: 3, plannedUsd: 100, liveUsd: 200 }, { leg: a, index: 0, count: 3, plannedUsd: 100, liveUsd: 180 }], { env, dynamo: db }), 2);
  mem._internal.reset();
  const map = await mem.load({ env, dynamo: db });
  assert.equal(map.get('r_YTO_MEX_c').ratio, 1.9); assert.equal(map.get('r_YTO_MEX_c').n, 2);
  assert.equal(map.get('b_first_c_medium').ratio, 1.9);
  // Same route: blends its own 1.9 (2 checks) with the bucket (1.9 blended with the 1.6 prior).
  const own = mem.levelFor(map, a, 0, 3, {}), other = mem.levelFor(map, b, 0, 3, {}), none = mem.levelFor(new Map(), b, 0, 3, {});
  assert.ok(own > other && other > none && Math.abs(none - 1.6) < 1e-9, [own, other, none].join(' '));
  // Estimated dates and other leg types are separate buckets.
  assert.equal(mem.levelFor(map, leg('YTO', 'MEX', 3300, true), 0, 3, {}), 1.6);
  assert.equal(mem.levelFor(map, a, 2, 3, {}), mem.levelFor(map, leg('YTO', 'MEX', 3300), 2, 3, {}));
  assert.equal(mem.levelFor(new Map(), a, 0, 3, { FARE_MAP_FLIGHT_PRIOR: '1.2' }), 1.2);
});

test('calibrated planning: with the switch on, flights count at their learned level, so trips cost more and fewer fit', async () => {
  const f = fixture(), q = { ...f.query }; delete q.destinationCount; delete q.nights;
  const run = env => optimizer.search(q, { ...f.options, rows: f.rows, env: { ...f.options.env, ...env } });
  const base = await run({}), learn = await run({ FARE_MAP_FLIGHT_CALIBRATION: 'learn' }), on = await run({ FARE_MAP_FLIGHT_CALIBRATION: 'on' });
  const key = r => r.pool.map(t => t.stops.map(s => s.cityId).join('>') + '@' + t.budgetUse);
  assert.deepEqual(key(learn), key(base), 'learn changes nothing in the search');
  assert.ok(on.diagnostics.calibratedFlightTrips > 0 && !base.diagnostics.calibratedFlightTrips);
  const minUse = r => Math.min(...r.pool.map(t => t.budgetUse));
  assert.ok(minUse(on) > minUse(base), minUse(on) + ' vs ' + minUse(base));
});
