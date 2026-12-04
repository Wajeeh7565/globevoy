'use strict';
// GV-REC-V2-DATEPASS: Planner V2 reads the fare collector's Travelpayouts date-pass rows (D# partitions) for European
// intercity legs, behind PLANNER_V2_DATE_PASS (default off), without changing the 24 fare-map city reads.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dates = require('../../backend/services/domain/fare-map/fare-map-dates');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const flightCalibration = require('../../backend/services/domain/planner-v2/flight-calibration');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows, mergeRowMaps, _internal: cal } = require('../../backend/services/domain/calendar/calendar-collector');

const NOW = Date.parse('2026-12-04T07:00:00Z'), DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const item = (origin, m, dest, packed, observedAt, ttlS) => ({ pk: { S: `D#${origin}#${m}` }, sk: { S: dest }, d: { S: packed }, n: { N: '1' }, observedAt: { S: observedAt }, ttl: { N: String(ttlS) } });

// --- store reader ---------------------------------------------------------------------------------------------------------
test('readDatePassFrom: one bounded Query; keeps direction, stops and duration; drops expired, too old, future and past rows', async () => {
  const sent = [];
  const okTtl = Math.floor(NOW / 1000) + 3 * 86400, obs = new Date(NOW - 2 * DAY).toISOString();
  const dynamo = { send: async c => { sent.push(c); return { Items: [
    item('LIS', '2027-01', 'MAD', '2026-12-01,40,0,75;2027-01-12,55,0,80;2027-01-13,61,,', obs, okTtl),
    item('LIS', '2027-01', 'OPO', '2027-01-12,30,0,60', obs, Math.floor(NOW / 1000) - 10),            // expired TTL
    item('LIS', '2027-01', 'BCN', '2027-01-12,70,0,120', new Date(NOW - 8 * DAY).toISOString(), okTtl), // observed > 7 days ago
    item('LIS', '2027-01', 'AGP', '2027-01-12,50,0,90', new Date(NOW + DAY).toISOString(), okTtl),      // observed in the future
    item('LIS', '2027-01', 'LIS', '2027-01-12,1,0,1', obs, okTtl)                                       // self route
  ], LastEvaluatedKey: { pk: { S: 'x' } } }; } };
  const diagnostics = {};
  const rows = await dates.readDatePassFrom('LIS', '2027-01', { env: { FARE_MAP_TABLE: 'globevoy-fare-map' }, dynamo, nowMs: NOW, diagnostics });
  assert.equal(sent.length, 1);
  const q = sent[0].input;
  assert.equal(q.KeyConditionExpression, 'pk = :pk');
  assert.equal(q.ExpressionAttributeValues[':pk'].S, 'D#LIS#2027-01');
  assert.equal(q.Limit, 250);
  assert.equal(diagnostics.truncated, 1, 'a partition cut by the limit is counted');
  assert.deepEqual(rows.map(r => [r.origin, r.destination, r.departureDate, r.priceUsd, r.stops, r.durationMinutes]),
    [['LIS', 'MAD', '2027-01-12', 55, 0, 80], ['LIS', 'MAD', '2027-01-13', 61, null, null]]);
  assert.ok(rows.every(r => r.source === 'travelpayouts-month-matrix' && r.observedAt === obs));
  assert.deepEqual(await dates.readDatePassFrom('LIS', 'bad', { env: { FARE_MAP_TABLE: 't' }, dynamo, nowMs: NOW }), []);
});

// --- fare book ----------------------------------------------------------------------------------------------------------
test('fare book: date-pass rows are date-exact, directional, and keep their own source and stops', () => {
  const book = createFareBook({ nowMs: NOW, home: 'YTO' });
  book.addRows([{ origin: 'LIS', destination: 'MAD', month: '2027-01', departureDate: '2027-01-12', priceUsd: 55, stops: 0, durationMinutes: 80,
    source: 'travelpayouts-month-matrix', observedAt: new Date(NOW - DAY).toISOString() }]);
  const hit = book.lookup('LIS', 'MAD', '2027-01-12');
  assert.equal(hit.source, 'travelpayouts-date-pass');
  assert.equal(hit.kind, 'cached-exact');
  assert.equal(hit.stops, 0);
  assert.equal(hit.durationMinutes, 80);
  assert.equal(hit.dateEstimated, false);
  assert.equal(book.lookup('MAD', 'LIS', '2027-01-12'), null, 'never mirrored between two non-home cities');
  assert.equal(book.stats.datePass, 1);
  // A fresh calendar cell on the same date still wins (precedence unchanged).
  const m = createCalendarMatrix();
  m.put({ from: 'LIS', to: 'MAD', date: '2027-01-12', priceUsd: 90, stops: null, maxStops: 1, durationMinutes: null, observedAt: new Date(NOW - 3600000).toISOString() });
  book.addCalendar(m);
  assert.equal(book.lookup('LIS', 'MAD', '2027-01-12').source, 'ignav-calendar');
});

// --- calibration --------------------------------------------------------------------------------------------------------
test('calibration: date-pass rows inherit the travelpayouts-cached ratio unless listed on their own', () => {
  const c = flightCalibration.fromSetting('travelpayouts-cached:1.89:0.35');
  const p = c.predict({ source: 'travelpayouts-date-pass', planUsd: 100 });
  assert.ok(Math.abs(Math.exp(p.mu) - 189) < 1e-6);
  assert.equal(p.sd, 0.35);
  assert.equal(c.predict({ source: 'ignav-calendar', planUsd: 100 }), null, 'other sources stay uncalibrated');
  const own = flightCalibration.fromSetting('travelpayouts-cached:1.89:0.35,travelpayouts-date-pass:1.4:0.3');
  assert.ok(Math.abs(Math.exp(own.predict({ source: 'travelpayouts-date-pass', planUsd: 100 }).mu) - 140) < 1e-6);
});

// --- runV2 ----------------------------------------------------------------------------------------------------------------
function fixture() {
  const m = createCalendarMatrix();
  const pairs = [['YTO', 'OPO', 380], ['OPO', 'YTO', 420], ['YTO', 'MAD', 400], ['MAD', 'YTO', 430], ['YTO', 'LIS', 390], ['LIS', 'YTO', 410], ['YTO', 'MEX', 300], ['MEX', 'YTO', 320]];
  for (let i = 14; i < 70; i++) for (const [from, to, p] of pairs) m.put({ from, to, date: iso(NOW + i * DAY), priceUsd: p, stops: null, maxStops: 1, durationMinutes: null, observedAt: new Date(NOW - 3600000).toISOString() });
  return mergeRowMaps(null, calendarRows(m, [], cal.monthsFrom(NOW, 7), NOW));
}
const query = { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1 };
const env = { PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35', PLANNER_V2_HOTEL_PREFETCH: 'on', PLANNER_V2_DEADLINE_MS: '8000' };

test('runV2: date pass off by default; fare-map city reads are the same with it on', async () => {
  const fm = [];
  const readRoutes = async (o, m) => { fm.push(o + '#' + m); return []; };
  const off = await v2.runV2(query, { readRoutes, now: NOW, discoveryRows: fixture(), env });
  assert.equal(off.reads.datePass.on, false);
  assert.equal(off.reads.datePass.partitions, 0);
  const offReads = [...fm].sort(); fm.length = 0;
  const dp = [];
  const on = await v2.runV2(query, { readRoutes, readDatePass: async (o, m) => { dp.push(o + '#' + m); return []; }, now: NOW, discoveryRows: fixture(), env: { ...env, PLANNER_V2_DATE_PASS: 'on' } });
  assert.deepEqual([...fm].sort(), offReads, 'the 24 fare-map city slots and their reads are unchanged');
  assert.equal(on.reads.datePass.on, true);
  assert.ok(dp.length > 0 && dp.length <= 24, 'bounded by PLANNER_V2_DATE_PASS_READS (default 24)');
});

test('runV2: European cities with a flight home are read first; the cap is whole cities of months', async () => {
  const dp = [];
  const r = await v2.runV2(query, { readRoutes: async () => [], readDatePass: async (o, m) => { dp.push([o, m]); return []; }, now: NOW, discoveryRows: fixture(),
    env: { ...env, PLANNER_V2_DATE_PASS: 'on', PLANNER_V2_DATE_PASS_READS: '8' } });
  const months = new Set(dp.map(x => x[1])).size, cities = [...new Set(dp.map(x => x[0]))];
  assert.equal(dp.length, cities.length * months, 'every month of a chosen city');
  assert.ok(dp.length <= 8);
  assert.ok(cities.length >= 1 && cities.every(c => ['OPO', 'MAD', 'LIS'].includes(c)), 'Iberian cities with a return to Toronto, not Mexico City: ' + cities);
  assert.equal(r.reads.datePass.european, cities.length);
});

test('runV2: date-pass intercity rows price the onward leg with their own source and stops', async () => {
  const obs = new Date(NOW - DAY).toISOString();
  const readDatePass = async (o, m) => {
    const out = [];
    for (let i = 14; i < 70; i++) { const d = iso(NOW + i * DAY); if (!d.startsWith(m)) continue;
      for (const [a, b, p] of [['OPO', 'MAD', 35], ['MAD', 'OPO', 35], ['LIS', 'MAD', 30], ['MAD', 'LIS', 30], ['OPO', 'LIS', 25], ['LIS', 'OPO', 25]])
        if (a === o) out.push({ origin: a, destination: b, month: m, departureDate: d, priceUsd: p, stops: 0, durationMinutes: 75, source: 'travelpayouts-month-matrix', observedAt: obs }); }
    return out;
  };
  const r = await v2.runV2(query, { readRoutes: async () => [], readDatePass, now: NOW, discoveryRows: fixture(), env: { ...env, PLANNER_V2_DATE_PASS: 'on' } });
  assert.ok(r.reads.datePass.rows > 0);
  const multi = r.ranked.filter(t => t.cities.length > 1);
  assert.ok(multi.length > 0, 'multi-city trips from date-pass intercity legs');
  const inner = multi.flatMap(t => t.legs.slice(1, -1));
  assert.ok(inner.length > 0 && inner.every(l => l.source === 'travelpayouts-date-pass' && l.stops === 0 && !l.mirrored));
  assert.ok(r.fareBook.datePass > 0);
});
