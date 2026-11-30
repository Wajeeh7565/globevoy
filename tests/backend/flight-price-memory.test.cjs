'use strict';
// GV-FLIGHT-MEM-002: flight price memory (append-only, deduplicated observations) and evidence-only planning.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const mem = require('../../backend/services/domain/live-fares/flight-price-memory');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { fixture } = require('./fare-map-fixtures.cjs');

const ENV = { FARE_MAP_TABLE: 'tbl', FARE_MAP_FLIGHT_CALIBRATION: 'learn' };
// A planned leg as the planner builds it (fare-map codes, USD party total, estimated-date buffer).
const planned = (from, to, date, usd, est = null) => ({ departureDate: date, distanceKm: 3300, estimatedTransportUsd: usd,
  providerDateEvidence: { origin: from, destination: to, ...(est ? { dateEstimated: true, amountUsd: est.amountUsd, monthCheapestUsd: est.monthCheapestUsd } : {}) } });
// The same leg after the live check (airport code, live evidence).
const live = (leg, usd, airport = 'YYZ', currency = 'CAD') => ({ ...leg, from: { airportCode: airport }, estimatedTransportUsd: usd, liveFareVerified: true, providerDateEvidence: { sourceType: 'LIVE', currency, origin: airport } });
const tour = legs => ({ legs });
function table({ delayMs = 0, fail = false } = {}) {
  const items = new Map();
  return { items, send: async c => {
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    if (fail) throw Object.assign(new Error('nope'), { name: 'AccessDeniedException' });
    const i = c.input;
    if (i.RequestItems) { for (const w of Object.values(i.RequestItems)[0]) { const it = w.PutRequest.Item; items.set(it.pk.S + '|' + it.sk.S, it); } return {}; }
    if (i.KeyConditionExpression) return { Items: [...items.values()].filter(it => it.pk.S === i.ExpressionAttributeValues[':pk'].S) };
    return {};
  } };
}
const p1 = planned('YTO', 'MEX', '2027-01-20', 125), p2 = planned('MEX', 'GUA', '2027-01-25', 119), p3 = planned('GUA', 'YTO', '2027-01-31', 187.2, { amountUsd: 187.2, monthCheapestUsd: 144 });
const before = tour([p1, p2, p3]), after = tour([live(p1, 243), live(p2, 140, 'MEX'), live(p3, 335, 'GUA')]);

test('off: no writes; learn and off leave the search exactly as before (no memory read)', async () => {
  const db = table(), off = mem.createRecorder({ env: { FARE_MAP_TABLE: 'tbl' }, dynamo: db });
  assert.equal(off.observe(before, after, { adults: 1 }), 0); assert.equal(db.items.size, 0);
  assert.equal((await mem.load({ env: ENV, dynamo: db })).size, 0, 'learn never reads');
  const f = fixture(), q = { ...f.query }; delete q.destinationCount; delete q.nights;
  const run = env => optimizer.search(q, { ...f.options, rows: f.rows, env: { ...f.options.env, ...env } });
  const key = r => r.pool.map(t => t.stops.map(s => s.cityId).join('>') + '@' + t.budgetUse);
  const base = await run({});
  assert.deepEqual(key(await run({ FARE_MAP_FLIGHT_CALIBRATION: 'learn' })), key(base));
  assert.deepEqual(key(await run({ FARE_MAP_FLIGHT_CALIBRATION: 'on' })), key(base), 'on without evidence = exactly as before');
});

test('denominator is the original cached fare: estimated-date buffer removed, never a calibrated price', () => {
  const obs = mem.observations(before, after, { adults: 1 });
  assert.equal(obs.length, 3);
  assert.equal(obs[2].cachedUsd, 144, 'GUA>YTO: the cached seed, not the planned 187.20 (x1.3 buffer)');
  assert.equal(obs[2].ratio, Number((335 / 144).toFixed(4)));
  assert.equal(obs[0].route, 'r_YTO_MEX_c', 'planner codes (YTO), not the live airport (YYZ)');
  assert.equal(obs[2].route, 'r_GUA_YTO_e');
  // Calibration lives only in the optimizer's safe cost; planned legs keep the cached fare.
  const src = fs.readFileSync(require.resolve('../../backend/services/domain/fare-map/fare-map-optimizer'), 'utf8');
  assert.match(src, /const flightSafe=flightCalibration==='on'\?/);
  assert.doesNotMatch(src, /estimatedTransportUsd\s*=\s*flightMemory/);
});

test('only live legs for the same date and position are observed', () => {
  const wrongDate = tour([live(p1, 243), { ...live(p2, 140), departureDate: '2027-01-26' }, { ...p3 }]);
  assert.deepEqual(mem.observations(before, wrongDate, { adults: 1 }).map(o => o.route), ['r_YTO_MEX_c']);
  assert.equal(mem.observations(before, tour([live(p1, 243)]), {}).length, 0, 'different leg count: nothing');
});

test('repeated cached replies count once; different travellers or currency are separate observations', async () => {
  const db = table(), rec = () => mem.createRecorder({ env: ENV, dynamo: db, clock: () => Date.parse('2026-12-01T10:00:00Z') });
  const a = rec(), b = rec();
  a.observe(before, after, { adults: 1 }); b.observe(before, after, { adults: 1 });
  await a.flush(); await b.flush();
  assert.equal(db.items.size, 3, 'same 3 legs from a cached reply: 3 items, not 6');
  const c = rec(); c.observe(before, after, { adults: 2 }); await c.flush();
  assert.equal(db.items.size, 6);
  const d = rec(); d.observe(before, tour([live(p1, 243, 'YYZ', 'USD'), live(p2, 140, 'MEX', 'USD'), live(p3, 335, 'GUA', 'USD')]), { adults: 1 }); await d.flush();
  assert.equal(db.items.size, 9);
});

test('concurrent searches never lose observations (append-only, no read-modify-write)', async () => {
  const db = table({ delayMs: 5 }), clock = () => Date.parse('2026-12-01T10:00:00Z');
  const recs = Array.from({ length: 10 }, () => mem.createRecorder({ env: ENV, dynamo: db, clock }));
  recs.forEach((r, i) => { const leg = planned('YTO', 'LIS', '2027-02-0' + (i % 9 + 1), 300 + i); r.observe(tour([leg]), tour([live(leg, 500 + i)]), { adults: 1 }); });
  await Promise.all(recs.map(r => r.flush(1000)));
  assert.equal(db.items.size, 10);
  assert.ok([...db.items.values()].every(it => Number(it.ttl.N) > Date.parse('2026-12-01') / 1000 + 40 * 86400), '45-day expiry');
});

test('writes never hold up the page: flush waits at most its limit; failures are counted and logged once', async () => {
  const slow = mem.createRecorder({ env: ENV, dynamo: table({ delayMs: 2000 }) });
  slow.observe(before, after, { adults: 1 });
  const t0 = Date.now(), s = await slow.flush(300);
  assert.ok(Date.now() - t0 < 600, 'bounded'); assert.equal(s.timedOut, 1); assert.equal(s.written, 0);
  const lines = [], bad = mem.createRecorder({ env: ENV, dynamo: table({ fail: true }), log: x => lines.push(x) });
  bad.observe(before, after, { adults: 1 }); bad.observe(before, after, { adults: 1 });
  const st = await bad.flush();
  assert.equal(st.failed, 6); assert.equal(lines.length, 1); assert.equal(lines[0].reason, 'AccessDeniedException');
});

test('on mode: evidence (>= 5 observations, geometric mean) calibrates the leg; less evidence leaves it alone', async () => {
  mem._internal.reset();
  const db = table(), now = Date.parse('2026-12-01T10:00:00Z'), on = { ...ENV, FARE_MAP_FLIGHT_CALIBRATION: 'on' };
  const add = (date, liveUsd) => { const r = mem.createRecorder({ env: ENV, dynamo: db, clock: () => now }); const leg = planned('YTO', 'MEX', date, 100); r.observe(tour([leg]), tour([live(leg, liveUsd)]), { adults: 1 }); return r.flush(); };
  for (let i = 0; i < 4; i++) await add('2027-01-2' + i, 200);
  const map4 = await mem.load({ env: on, dynamo: db, clock: () => now, fresh: true });
  assert.equal(map4.get('r_YTO_MEX_c').n, 4);
  assert.equal(mem.plannedUsd(map4, planned('YTO', 'MEX', '2027-02-01', 120), 0, 3), null, '4 observations: not enough');
  await add('2027-01-29', 200);
  const map5 = await mem.load({ env: on, dynamo: db, clock: () => now, fresh: true });
  assert.equal(map5.get('r_YTO_MEX_c').ratio, 2);
  assert.equal(mem.plannedUsd(map5, planned('YTO', 'MEX', '2027-02-01', 120), 0, 3), 240);
  assert.equal(mem.plannedUsd(map5, planned('YTO', 'MEX', '2027-02-01', 130, { amountUsd: 130, monthCheapestUsd: 100 }), 0, 3), null, 'estimated-date legs are learned separately');
});
