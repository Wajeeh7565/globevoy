'use strict';
// GV-IGNAV-CALENDAR: offline tests with synthetic cells only. No Ignav request is possible: the real source is
// a refusing stub until Ignav's flexible-search fields are confirmed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCalendarMatrix, matrixFromJSON, maxAgeMs } = require('../../backend/services/domain/calendar/calendar-matrix');
const { prioritise, pairsForOrigin } = require('../../backend/services/domain/calendar/calendar-priorities');
const { createCollector, calendarRows, mergeRowMaps } = require('../../backend/services/domain/calendar/calendar-collector');
const { createIgnavCalendarSource } = require('../../backend/services/providers/flights/ignav/ignav-calendar-source');
const ignavQuota = require('../../backend/services/providers/flights/ignav/ignav-quota');

const NOW = Date.parse('2026-12-03T12:00:00Z'), DAY = 86400000;
const at = ms => new Date(ms).toISOString();
const cell = (from, to, date, priceUsd, observedMs = NOW - DAY, extra = {}) => ({ from, to, date, priceUsd, stops: 0, durationMinutes: 400, observedAt: at(observedMs), ...extra });
const fullMonth = (from, to, month, price, observedMs = NOW - DAY) => {
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => cell(from, to, month + '-' + String(i + 1).padStart(2, '0'), price + i, observedMs));
};
// Synthetic source: answers one pair-month with a full month of cells; records every request.
function fakeSource({ fail = () => null, delayMs = 0 } = {}) {
  const calls = [];
  return { integrated: true, calls, async fetchMonth(job, options) {
    calls.push({ ...job, purpose: options.quotaPurpose });
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    const reason = fail(job, options);
    if (reason) return { ok: false, reason, cells: [] };
    return { ok: true, cells: [...fullMonth(job.from, job.to, job.month, 200, NOW - 60000), cell('AAA', 'BBB', job.month + '-01', 1, NOW - 60000)] };
  } };
}

test('matrix: one cell per pair and date; newer observation wins, same moment cheaper wins; bad cells rejected', () => {
  const m = createCalendarMatrix();
  assert.equal(m.put(cell('YYZ', 'LIS', '2027-01-10', 400, NOW - 3 * DAY)), true);
  assert.equal(m.put(cell('YYZ', 'LIS', '2027-01-10', 450, NOW - DAY)), true, 'newer replaces even if dearer');
  assert.equal(m.put(cell('YYZ', 'LIS', '2027-01-10', 300, NOW - 2 * DAY)), false, 'older never replaces');
  assert.equal(m.put(cell('YYZ', 'LIS', '2027-01-10', 440, NOW - DAY)), true, 'same moment, cheaper');
  assert.equal(m.lookup('YYZ', 'LIS', '2027-01-10').priceUsd, 440);
  for (const bad of [cell('YYZ', 'YYZ', '2027-01-10', 1), cell('YYZ', 'LIS', '2027-1-10', 1), cell('YYZ', 'LIS', '2027-01-10', 0), { ...cell('YY', 'LIS', '2027-01-10', 5) }, { ...cell('YYZ', 'LIS', '2027-01-10', 5), observedAt: 'not-a-date' }])
    assert.equal(m.put(bad), false);
  assert.equal(m.stats.rejected, 5);
  assert.equal(m.size(), 1);
  const copy = matrixFromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  assert.deepEqual(copy.lookup('YYZ', 'LIS', '2027-01-10'), m.lookup('YYZ', 'LIS', '2027-01-10'));
});

test('freshness: weekly for months 0-2, two-weekly for 3-6, three days for hot pairs; stale rows flagged, very old dropped', () => {
  assert.equal(maxAgeMs('2027-01-15', NOW), 7 * DAY);
  assert.equal(maxAgeMs('2027-05-15', NOW), 14 * DAY);
  assert.equal(maxAgeMs('2027-05-15', NOW, { hot: true }), 3 * DAY);
  const m = createCalendarMatrix();
  m.put(cell('YYZ', 'LIS', '2027-01-10', 400, NOW - DAY));
  m.put(cell('YYZ', 'LIS', '2027-01-11', 410, NOW - 10 * DAY));
  m.put(cell('YYZ', 'LIS', '2027-01-12', 420, NOW - 20 * DAY));
  m.put(cell('YYZ', 'LIS', '2026-12-01', 380, NOW - DAY));
  const rows = m.rowsFor('YYZ', '2027-01', NOW);
  assert.deepEqual(rows.map(r => [r.departureDate, r.stale]), [['2027-01-10', false], ['2027-01-11', true]]);
  assert.ok(rows.every(r => r.source === 'ignav-calendar' && r.estimateOnly === true));
  assert.deepEqual(m.rowsFor('YYZ', '2026-12', NOW), [], 'past dates are never offered');
  const cov = m.coverage('YYZ', 'LIS', '2027-01', NOW);
  assert.deepEqual([cov.future, cov.any, cov.fresh], [31, 3, 1]);
});

test('outbound, return and intercity calendars share one matrix; the V2 planner reads date ranges', () => {
  const m = createCalendarMatrix();
  for (const c of [...fullMonth('YYZ', 'LIS', '2027-02', 400), ...fullMonth('LIS', 'YYZ', '2027-02', 420), ...fullMonth('LIS', 'MAD', '2027-02', 60)]) m.put(c);
  assert.equal(m.datesFor('LIS', 'MAD', { start: '2027-02-10', end: '2027-02-12' }).length, 3);
  const rows = calendarRows(m, ['YYZ'], ['2027-02'], NOW);
  assert.deepEqual([...rows.keys()].sort(), ['LIS#2027-02', 'YYZ#2027-02']);
  assert.deepEqual([...new Set(rows.get('LIS#2027-02').map(r => r.destination))].sort(), ['MAD', 'YYZ']);
});

test('prioritisation: needed, near, frequent outbound/return pairs first; fresh months skipped; budget respected', () => {
  const m = createCalendarMatrix();
  for (const c of fullMonth('YYZ', 'LIS', '2027-01', 400)) m.put(c);
  const candidates = pairsForOrigin('YYZ', [{ code: 'LIS', demand: 50 }, { code: 'CUN', demand: 5 }], { intercity: [{ from: 'LIS', to: 'MAD', demand: 50 }] });
  const { selected, deferred } = prioritise({ candidates, matrix: m, nowMs: NOW, budget: 4, months: ['2027-01', '2027-02', '2027-03', '2027-04'] });
  assert.equal(selected.length, 4);
  assert.ok(!selected.concat(deferred).some(j => j.from === 'YYZ' && j.to === 'LIS' && j.month === '2027-01'), 'a fresh month is never requested');
  assert.ok(selected.every(j => j.kind !== 'intercity'), 'with equal demand, legs from and to home come first');
  assert.ok(selected.every(j => j.to === 'LIS' || j.from === 'LIS'), 'high-demand destination first');
  const later = prioritise({ candidates, matrix: m, nowMs: NOW, budget: 100, months: ['2027-01', '2027-02', '2027-03', '2027-04'] }).selected;
  const idx = (from, to, month) => later.findIndex(j => j.from === from && j.to === to && j.month === month);
  assert.ok(idx('YYZ', 'CUN', '2027-02') < idx('YYZ', 'CUN', '2027-04'), 'nearer months first');
});

test('collector: off by default; needs operator approval; the real Ignav source refuses (not integrated)', async () => {
  const m = createCalendarMatrix();
  const fake = fakeSource();
  const c = createCollector({ source: fake, matrix: m, clock: () => NOW });
  assert.equal((await c.runScheduled({ origin: 'YYZ', destinations: ['LIS'], env: {} })).reason, 'calendar-collection-off');
  assert.equal((await c.runScheduled({ origin: 'YYZ', destinations: ['LIS'], env: { IGNAV_CALENDAR_COLLECT: 'on' } })).reason, 'calendar-collection-not-approved');
  assert.equal(fake.calls.length, 0);
  const real = createCollector({ source: createIgnavCalendarSource(), matrix: m, clock: () => NOW });
  assert.equal((await real.runScheduled({ origin: 'YYZ', destinations: ['LIS'], env: { IGNAV_CALENDAR_COLLECT: 'on' }, approved: true })).reason, 'calendar-source-not-integrated');
  const dry = await real.runScheduled({ origin: 'YYZ', destinations: ['LIS', 'CUN'], env: { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_MAX_REQUESTS: '5' }, approved: true, dryRun: true });
  assert.equal(dry.selected.length, 5, 'a dry run shows the plan without any request');
  assert.deepEqual(await createIgnavCalendarSource().fetchMonth({}), { ok: false, reason: 'ignav-calendar-not-integrated', cells: [] });
});

test('collector: scheduled run within budget, calendar purpose, foreign cells ignored, shared coverage on the next run', async () => {
  const m = createCalendarMatrix(), fake = fakeSource();
  const c = createCollector({ source: fake, matrix: m, clock: () => NOW });
  const env = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_MAX_REQUESTS: '6' };
  const first = await c.runScheduled({ origin: 'YYZ', destinations: ['LIS', 'CUN'], months: 2, env, approved: true });
  assert.deepEqual([first.attempted, first.succeeded], [6, 6]);
  assert.ok(fake.calls.every(x => x.purpose === 'calendar'), 'every request is charged to the calendar purpose');
  assert.equal(m.lookup('AAA', 'BBB', '2026-12-01'), null, 'cells for another pair are ignored');
  const second = await c.runScheduled({ origin: 'YYZ', destinations: ['LIS', 'CUN'], months: 2, env, approved: true });
  const requested = new Set(fake.calls.map(x => x.from + x.to + x.month));
  assert.equal(requested.size, fake.calls.length, 'no pair-month requested twice: fresh coverage is shared');
  assert.ok(second.attempted <= 2);
});

test('collector: stops when the spending guard refuses (Ignav calendar purpose cap)', async () => {
  const m = createCalendarMatrix();
  // Source that charges the real Ignav guard (disabled ledger + per-search cap of 3 stands in for the purpose cap).
  const { createSearchSpend } = require('../../backend/services/providers/shared/provider-quota');
  const spend = createSearchSpend({ ignav: 3 }), calls = [];
  const source = { integrated: true, async fetchMonth(job, options) {
    const r = await ignavQuota.reserve('fare', { env: {}, searchSpend: spend, quotaPurpose: options.quotaPurpose });
    calls.push(r.reason || 'ok');
    return r.ok ? { ok: true, cells: fullMonth(job.from, job.to, job.month, 200, NOW - 60000) } : { ok: false, reason: r.reason, cells: [] };
  } };
  const c = createCollector({ source, matrix: m, clock: () => NOW });
  const run = await c.runScheduled({ origin: 'YYZ', destinations: ['LIS', 'CUN', 'MEX'], months: 3, env: { IGNAV_CALENDAR_COLLECT: 'on' }, approved: true, concurrency: 2 });
  assert.equal(run.succeeded, 3);
  assert.ok(run.attempted <= 4, 'the run stops at the first refusal batch');
  assert.ok(calls.includes('ignav-quota-search-cap'));
});

test('on demand: off by default, at most 2 pair-months, coalesced, needs time', async () => {
  const m = createCalendarMatrix(), fake = fakeSource({ delayMs: 5 });
  const c = createCollector({ source: fake, matrix: m, clock: () => NOW });
  const pairs = [{ from: 'YYZ', to: 'LIS', month: '2027-01', demand: 3 }, { from: 'YYZ', to: 'CUN', month: '2027-01' }, { from: 'CUN', to: 'YYZ', month: '2027-01' }];
  assert.equal((await c.onDemand(pairs, { env: {} })).reason, 'calendar-on-demand-off');
  const env = { IGNAV_CALENDAR_ON_DEMAND: 'on' };
  assert.equal((await c.onDemand(pairs, { env, remainingMs: 3000 })).reason, 'calendar-too-little-time');
  const [a, b] = await Promise.all([c.onDemand(pairs, { env }), c.onDemand(pairs, { env })]);
  assert.equal(a.requested, 2);
  assert.equal(fake.calls.length, 2, 'two concurrent searches needing the same pairs share the requests');
  assert.equal(b.refreshed, 2);
});

test('candidate generation: calendar rows reach the optimizer as estimates and merge with other discovery rows', async () => {
  const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
  const B = require('../performance/recommendation-benchmark.cjs');
  B.setOriginCodes(['YTO']);
  const m = createCalendarMatrix(), t = B.NOW - 3600e3;
  for (const c of [...fullMonth('YYZ', 'CUN', '2027-01', 60, t), ...fullMonth('CUN', 'YYZ', '2027-01', 60, t)]) m.put(c);
  const rows = mergeRowMaps(calendarRows(m, ['YYZ'], ['2027-01'], B.NOW), new Map([['YYZ#2027-01', []]]));
  const r = await optimizer.search({ origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1 },
    { env: { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark' }, now: B.NOW, readRoutes: B.fareReader(), hotelRatios: B.simulatedMemory(), discoveryRows: rows });
  assert.ok(r.diagnostics.discoveryRows > 0);
  const legs = r.tours.flatMap(x => x.legs || []).filter(l => l.providerDateEvidence?.source === 'ignav-calendar');
  assert.ok(legs.length >= 1);
  assert.ok(legs.every(l => l.providerDateEvidence.sourceType === 'ESTIMATED' && l.providerVerificationRequired === true && l.liveFareVerified === false));
});

test('calendar cells a week old (the weekly refresh) are still accepted by the optimizer; cached fares keep their 3-day limit', () => {
  const { fareValid } = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  const row = (source, ageDays, extra = {}) => ({ origin: 'YTO', destination: 'LIS', month: '2027-01', departureDate: '2027-01-12', priceUsd: 300, observedAt: at(NOW - ageDays * DAY), source, ...extra });
  const maxAge = 3 * DAY;
  assert.equal(fareValid(row('ignav-calendar', 7, { estimateOnly: true }), 'YTO', '2027-01', NOW, maxAge), true);
  assert.equal(fareValid(row('ignav-calendar', 29, { estimateOnly: true }), 'YTO', '2027-01', NOW, maxAge), false);
  assert.equal(fareValid(row('ignav-calendar', 1), 'YTO', '2027-01', NOW, maxAge), false, 'never without estimateOnly');
  assert.equal(fareValid(row('travelpayouts-cached', 7), 'YTO', '2027-01', NOW, maxAge), false);
  assert.equal(fareValid(row('serpapi-explore', 7, { estimateOnly: true }), 'YTO', '2027-01', NOW, maxAge), false, 'SerpApi rows are fresh per search');
});
