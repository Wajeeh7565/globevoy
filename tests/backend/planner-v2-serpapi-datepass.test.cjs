'use strict';
// GV-REC-V2-V48: SerpApi (GV-SERPAPI-V2) and the date pass (GV-REC-V2-DATEPASS) together in one V2 search, offline.
// Both stay off by default; with both supplied, the SerpApi wait and the date-pass reads share the load window, each
// keeps its own source and calibration, and neither changes the other's diagnostics. SYNTHETIC prices; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const cal = require('../../backend/services/domain/planner-v2/flight-calibration');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows, mergeRowMaps, _internal: calInt } = require('../../backend/services/domain/calendar/calendar-collector');

const NOW = Date.now(), DAY = 86400000, iso = t => new Date(t).toISOString().slice(0, 10);
const ENV = { PLANNER_V2_DEADLINE_MS: '4000', PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35', PLANNER_V2_HOTEL_PREFETCH: 'on' };
const query = { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1 };

function calendar() {
  const m = createCalendarMatrix();
  const pairs = [['YTO', 'OPO', 380], ['OPO', 'YTO', 420], ['YTO', 'MAD', 400], ['MAD', 'YTO', 430], ['YTO', 'LIS', 390], ['LIS', 'YTO', 410]];
  for (let i = 14; i < 70; i++) for (const [from, to, p] of pairs) m.put({ from, to, date: iso(NOW + i * DAY), priceUsd: p, stops: null, maxStops: 1, durationMinutes: null, observedAt: new Date(NOW - 3600000).toISOString() });
  return mergeRowMaps(null, calendarRows(m, [], calInt.monthsFrom(NOW, 7), NOW));
}
const start = iso(NOW + 20 * DAY);
const serpMap = () => new Map([[`YTO#${start.slice(0, 7)}`, ['MEX', 'CUN'].map(c => ({ origin: 'YTO', destination: c, departureDate: start, month: start.slice(0, 7), priceUsd: 150,
  source: 'serpapi-explore', estimateOnly: true, observedAt: new Date().toISOString() }))]]);
const readDatePass = async (o, m) => {
  const out = [], obs = new Date(NOW - DAY).toISOString();
  for (let i = 14; i < 70; i++) { const d = iso(NOW + i * DAY); if (!d.startsWith(m)) continue;
    for (const [a, b, p] of [['OPO', 'MAD', 35], ['MAD', 'OPO', 35], ['LIS', 'MAD', 30], ['MAD', 'LIS', 30], ['OPO', 'LIS', 25], ['LIS', 'OPO', 25]])
      if (a === o) out.push({ origin: a, destination: b, month: m, departureDate: d, priceUsd: p, stops: 0, durationMinutes: 75, source: 'travelpayouts-month-matrix', observedAt: obs }); }
  return out;
};
const later = (ms, v) => new Promise(r => setTimeout(() => r(v), ms));

test('calibration: with SerpApi rows present, date-pass rows still inherit travelpayouts-cached and SerpApi keeps its prior', () => {
  const c = cal.withProvisional(cal.fromSetting('travelpayouts-cached:1.89:0.35'));
  assert.ok(Math.abs(Math.exp(c.predict({ source: 'travelpayouts-date-pass', planUsd: 100 }).mu) - 189) < 1e-6);
  assert.ok(Math.abs(Math.exp(c.predict({ source: 'serpapi-explore', planUsd: 100 }).mu) - 130) < 1e-6);
});

test('runV2: SerpApi and the date pass in one search; both report, date-pass legs keep their source, the wait is bounded', async () => {
  const r = await v2.runV2(query, { readRoutes: async () => [], readDatePass, now: NOW, env: { ...ENV, PLANNER_V2_DATE_PASS: 'on' },
    plannerV2Rows: { calendar: Promise.resolve(calendar()), serpapi: later(40, serpMap()) } });
  assert.equal(r.ok, true);
  assert.equal(r.serpapi.arrived, true);
  assert.ok(r.serpapi.rows > 0);
  assert.equal(r.reads.datePass.on, true);
  assert.ok(r.reads.datePass.partitions > 0 && r.reads.datePass.partitions <= 24);
  assert.ok(r.fareBook.datePass > 0 && r.fareBook.serpapi > 0);
  const inner = r.ranked.filter(t => t.cities.length > 1).flatMap(t => t.legs.slice(1, -1));
  assert.ok(inner.length > 0 && inner.every(l => l.source === 'travelpayouts-date-pass' && l.stops === 0));
  assert.ok(r.ms < 4000 + 1000, 'within the deadline plus the bounded SerpApi wait');
});

test('runV2: both off by default; a late SerpApi answer is dropped without affecting the date pass', async () => {
  const off = await v2.runV2(query, { readRoutes: async () => [], now: NOW, env: ENV, discoveryRows: calendar() });
  assert.equal(off.reads.datePass.on, false);
  assert.equal(off.serpapi ?? null, null, 'no SerpApi summary without SerpApi rows');
  const late = await v2.runV2(query, { readRoutes: async () => [], readDatePass, now: NOW, env: { ...ENV, PLANNER_V2_DATE_PASS: 'on', PLANNER_V2_SERPAPI_WAIT_MS: '100' },
    plannerV2Rows: { calendar: Promise.resolve(calendar()), serpapi: later(1500, serpMap()) } });
  assert.equal(late.serpapi.arrived, false);
  assert.equal(late.fareBook.serpapi, 0);
  assert.ok(late.reads.datePass.partitions > 0 && late.fareBook.datePass > 0);
});
