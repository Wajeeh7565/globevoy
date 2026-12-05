'use strict';
// GV-IGNAV-CALENDAR: offline tests with synthetic cells and a fake fetch only. No Ignav request is made: the
// adapter follows the contract of Ignav's public OpenAPI (/api/fares/cheapest-dates) and is tested against it.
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

test('collector: off by default; needs operator approval; a dry run of the real source sends nothing', async () => {
  const m = createCalendarMatrix();
  const fake = fakeSource();
  const c = createCollector({ source: fake, matrix: m, clock: () => NOW });
  assert.equal((await c.runScheduled({ origin: 'YYZ', destinations: ['LIS'], env: {} })).reason, 'calendar-collection-off');
  assert.equal((await c.runScheduled({ origin: 'YYZ', destinations: ['LIS'], env: { IGNAV_CALENDAR_COLLECT: 'on' } })).reason, 'calendar-collection-not-approved');
  assert.equal(fake.calls.length, 0);
  let sent = 0;
  const real = createCollector({ source: createIgnavCalendarSource({ searchCheapestDates: async () => { sent++; return { ok: true, cells: [] }; } }), matrix: m, clock: () => NOW });
  const dry = await real.runScheduled({ origin: 'YYZ', destinations: ['LIS', 'CUN'], env: { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_MAX_REQUESTS: '5' }, approved: true, dryRun: true });
  assert.equal(dry.selected.length, 5, 'a dry run shows the plan without any request');
  assert.equal(sent, 0);
  assert.equal(createIgnavCalendarSource().integrated, true);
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

// ---- Ignav cheapest-dates adapter (contract from https://ignav.com/api/openapi.json) ----
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const IGNAV_ENV = Object.freeze({ ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline-private-key', IGNAV_TENANT_SCOPE: 'offline-tenant' });
const reply = payload => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });
const priced = (date, amount, extra = {}) => ({ departure_date: date, return_date: null, price: { amount, currency: 'USD', status: 'verified', ...extra }, status: 'priced' });

test('cheapest-dates: request body follows the published contract; priced dates become cells, the rest are counted', async () => {
  const sent = [], events = [];
  const fetchFn = async (url, req) => { sent.push({ url, body: JSON.parse(req.body) });
    return reply({ origin: 'YYZ', destination: 'LIS', observed_at: '2026-12-03T08:00:00Z', dates: [
      priced('2027-01-10', 412.5), priced('2027-01-11', 398, { status: 'unverified' }),
      { departure_date: '2027-01-12', return_date: null, price: null, status: 'no_price' },
      priced('2027-01-13', 380, { currency: 'EUR' }), priced('2027-02-01', 300), priced('2027-01-14', 0)] }); };
  const r = await ignav.searchCheapestDates({ origin: 'yyz', destination: 'LIS', start: '2027-01-10', end: '2027-01-31' },
    { env: IGNAV_ENV, fetchFn, logIgnavUsage: e => events.push(e) });
  assert.equal(r.ok, true);
  assert.match(sent[0].url, /\/fares\/cheapest-dates$/);
  assert.deepEqual(sent[0].body, { origin: 'YYZ', destination: 'LIS', departure_date_range: { start: '2027-01-10', end: '2027-01-31' }, adults: 1, max_stops: 1, market: 'US' });
  assert.ok(!('stay_days' in sent[0].body), 'one-way: stay_days omitted');
  assert.deepEqual(r.cells.map(c => [c.date, c.priceUsd, c.priceStatus]), [['2027-01-10', 412.5, 'verified'], ['2027-01-11', 398, 'unverified']]);
  assert.deepEqual(r.skipped, { noPrice: 1, outOfRange: 1, currency: 1, invalid: 1 });
  assert.ok(r.cells.every(c => c.stops === null && c.maxStops === 1 && c.durationMinutes === null && c.observedAt === '2026-12-03T08:00:00.000Z' && c.observedAtKnown === true));
  assert.ok(events.some(e => e.action === 'fare-sent' && e.endpoint === 'fare'), 'charged as a fare request');
});

test('cheapest-dates: invalid ranges never call Ignav; identity mismatch and missing observed_at handled', async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return reply({ origin: 'YYZ', destination: 'MAD', observed_at: null, dates: [] }); };
  const o = { env: IGNAV_ENV, fetchFn };
  for (const bad of [{ origin: 'YYZ', destination: 'YYZ', start: '2027-01-01', end: '2027-01-02' }, { origin: 'YYZ', destination: 'LIS', start: '2027-01-01', end: '2027-02-05' },
    { origin: 'YYZ', destination: 'LIS', start: '2027-01-05', end: '2027-01-01' }, { origin: 'YZ', destination: 'LIS', start: '2027-01-01', end: '2027-01-02' }])
    assert.equal((await ignav.searchCheapestDates(bad, o)).reason, 'ignav-calendar-invalid-request');
  assert.equal(calls, 0);
  assert.equal((await ignav.searchCheapestDates({ origin: 'YYZ', destination: 'LIS', start: '2027-01-01', end: '2027-01-31' }, o)).reason, 'ignav-calendar-response-mismatch');
  const noTime = await ignav.searchCheapestDates({ origin: 'YYZ', destination: 'LIS', start: '2027-01-01', end: '2027-01-31' },
    { env: IGNAV_ENV, fetchFn: async () => reply({ origin: 'YYZ', destination: 'LIS', observed_at: null, dates: [priced('2027-01-02', 250)] }) });
  assert.equal(noTime.cells[0].observedAtKnown, false, 'without observed_at the fetch time is used and flagged');
  assert.equal((await ignav.searchCheapestDates({ origin: 'YYZ', destination: 'LIS', start: '2027-01-01', end: '2027-01-31' }, { env: {}, fetchFn })).reason, 'ignav-not-configured');
});

test('cheapest-dates: the spending guard is consulted with purpose calendar and a refusal sends nothing', async () => {
  const { createSearchSpend } = require('../../backend/services/providers/shared/provider-quota');
  let calls = 0;
  const fetchFn = async () => { calls++; return reply({ origin: 'YYZ', destination: 'LIS', observed_at: null, dates: [] }); };
  const spend = createSearchSpend({ ignav: 1 });
  const q = { origin: 'YYZ', destination: 'LIS', start: '2027-01-01', end: '2027-01-31' };
  assert.equal((await ignav.searchCheapestDates(q, { env: IGNAV_ENV, fetchFn, searchSpend: spend })).ok, true);
  assert.equal((await ignav.searchCheapestDates(q, { env: IGNAV_ENV, fetchFn, searchSpend: spend })).reason, 'ignav-quota-search-cap');
  assert.equal(calls, 1);
});

test('source: month windows start today, past months are skipped without a request', async () => {
  const { monthRange } = require('../../backend/services/providers/flights/ignav/ignav-calendar-source');
  assert.deepEqual(monthRange('2027-02', '2026-12-03'), { start: '2027-02-01', end: '2027-02-28' });
  assert.deepEqual(monthRange('2026-12', '2026-12-03'), { start: '2026-12-03', end: '2026-12-31' });
  assert.equal(monthRange('2026-11', '2026-12-03'), null);
  const seen = [];
  const src = createIgnavCalendarSource({ clock: () => NOW, searchCheapestDates: async (input, options) => { seen.push({ input, purpose: options.quotaPurpose }); return { ok: true, cells: [cell('YYZ', 'LIS', '2026-12-20', 300)] }; } });
  assert.equal((await src.fetchMonth({ from: 'YYZ', to: 'LIS', month: '2026-11' })).reason, 'ignav-calendar-month-past');
  const r = await src.fetchMonth({ from: 'YYZ', to: 'LIS', month: '2026-12' }, { quotaPurpose: 'calendar' });
  assert.equal(r.cells.length, 1);
  assert.deepEqual(seen[0].input, { origin: 'YYZ', destination: 'LIS', start: '2026-12-03', end: '2026-12-31', maxStops: 1 });
});

test('freshness review: stale rows carry a 10% planning margin and keep the observed price; unknown observation time is stale', () => {
  const m = createCalendarMatrix();
  m.put(cell('YYZ', 'LIS', '2027-01-10', 400, NOW - DAY));
  m.put(cell('YYZ', 'LIS', '2027-01-11', 400, NOW - 10 * DAY));
  m.put(cell('YYZ', 'LIS', '2027-01-12', 400, NOW - DAY, { observedAtKnown: false, stops: null, maxStops: 1 }));
  const rows = Object.fromEntries(m.rowsFor('YYZ', '2027-01', NOW).map(r => [r.departureDate, r]));
  assert.deepEqual([rows['2027-01-10'].freshness, rows['2027-01-10'].priceUsd], ['fresh', 400]);
  assert.deepEqual([rows['2027-01-11'].freshness, rows['2027-01-11'].priceUsd, rows['2027-01-11'].observedPriceUsd], ['stale', 440, 400]);
  assert.deepEqual([rows['2027-01-12'].freshness, rows['2027-01-12'].stops], ['stale', 1], 'stops fall back to the requested maximum');
  const copy = matrixFromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  assert.equal(copy.lookup('YYZ', 'LIS', '2027-01-12').observedAtKnown, false, 'flags survive persistence');
});

test('store: gzipped per origin; a concurrent write is merged, not lost', async () => {
  const { calendarStore, memoryBackend, keyFor } = require('../../backend/services/domain/calendar/calendar-store');
  const backend = memoryBackend(), store = calendarStore(backend);
  const a = await store.load('YYZ'), b = await store.load('YYZ');
  a.matrix.put(cell('YYZ', 'LIS', '2027-01-10', 400));
  b.matrix.put(cell('YYZ', 'CUN', '2027-01-10', 250));
  assert.equal((await store.save('YYZ', a.matrix, a.etag)).attempts, 1);
  const second = await store.save('YYZ', b.matrix, b.etag);
  assert.deepEqual([second.saved, second.attempts], [true, 2]);
  const after = (await store.load('YYZ')).matrix;
  assert.ok(after.lookup('YYZ', 'LIS', '2027-01-10') && after.lookup('YYZ', 'CUN', '2027-01-10'));
  assert.equal(require('node:zlib').gunzipSync(backend.objects.get(keyFor('fare-calendar', 'YYZ')).body)[0], '{'.charCodeAt(0));
});

test('job: refuses without origin, store, destinations or approval; an approved run saves what it collected', async () => {
  const { handler } = require('../../backend/services/domain/calendar/calendar-job');
  const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  const store = calendarStore(memoryBackend()), source = fakeSource();
  const on = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_MAX_REQUESTS: '2' };
  assert.equal((await handler({}, { env: on, store, source })).reason, 'calendar-job-origin-required');
  assert.equal((await handler({ origin: 'YYZ' }, { env: on, source })).reason, 'calendar-store-not-configured');
  assert.equal((await handler({ origin: 'YYZ' }, { env: on, store, source })).reason, 'calendar-job-no-destinations');
  assert.equal((await handler({ origin: 'YYZ', destinations: ['LIS'] }, { env: on, store, source, clock: () => NOW })).reason, 'calendar-collection-not-approved');
  assert.equal(source.calls.length, 0);
  const run = await handler({ origin: 'YYZ', months: 2 }, { env: { ...on, IGNAV_CALENDAR_APPROVED: 'true' }, store, source, clock: () => NOW, shortlist: async () => [{ code: 'LIS', demand: 9 }] });
  assert.equal(run.succeeded, 2);
  assert.equal(run.saved.saved, true);
  assert.ok((await store.load('YYZ')).matrix.size() >= 31);
});

test('search-time loader: cached per origin for the TTL; a read error keeps the last good matrix', async () => {
  const { calendarStore, cachedLoader, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  const backend = memoryBackend(), store = calendarStore(backend);
  const m = createCalendarMatrix(); m.put(cell('YYZ', 'LIS', '2027-01-10', 400));
  await store.save('YYZ', m, null);
  let now = 0, reads = 0;
  const get = backend.get; backend.get = async k => { reads++; if (now >= 2000) throw new Error('s3 down'); return get(k); };
  const load = cachedLoader(store, { ttlMs: 1000, clock: () => now });
  assert.equal((await load('YYZ')).size(), 1);
  now = 500; await load('YYZ');
  assert.equal(reads, 1, 'one read per origin per TTL');
  now = 2500; assert.equal((await load('YYZ')).size(), 1, 'stale matrix kept on error');
  assert.equal(await load('LHR'), null, 'no matrix and an error: the search runs without calendar rows');
});

test('job: intercity pairs and a separate store origin (YYZ asked, stored under YTO); operator events only', async () => {
  const { handler, isCalendarJobEvent, _internal } = require('../../backend/services/domain/calendar/calendar-job');
  const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  assert.deepEqual(_internal.intercityOf(['LIS-MAD', 'lis-mad', 'LISMAD', 'LIS-LIS', { from: 'MAD', to: 'AGP' }, 7]), [{ from: 'LIS', to: 'MAD', demand: undefined }, { from: 'MAD', to: 'AGP', demand: undefined }]);
  assert.equal(isCalendarJobEvent({ globevoyJob: 'ignav-calendar' }), true);
  assert.equal(isCalendarJobEvent({ globevoyJob: 'ignav-calendar', rawPath: '/api', requestContext: {} }), false, 'never from an HTTP request');
  assert.equal(isCalendarJobEvent({ globevoyJob: 'fare-map' }), false);
  const store = calendarStore(memoryBackend()), source = fakeSource();
  const env = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true', IGNAV_CALENDAR_MAX_REQUESTS: '20' };
  const dry = await handler({ origin: 'YYZ', storeOrigin: 'YTO', destinations: ['LIS'], intercity: ['LIS-MAD'], months: 1, dryRun: true }, { env, store, source, clock: () => NOW });
  assert.deepEqual(dry.selected.map(j => j.kind).sort(), ['intercity', 'outbound', 'return']);
  assert.equal(source.calls.length, 0, 'a dry run sends nothing');
  const run = await handler({ origin: 'YYZ', storeOrigin: 'YTO', destinations: ['LIS'], months: 1 }, { env, store, source, clock: () => NOW });
  assert.equal(run.storeOrigin, 'YTO');
  assert.ok((await store.load('YTO')).matrix.size() > 0); assert.equal((await store.load('YYZ')).matrix.size(), 0);
  assert.equal((await handler({ origin: 'YYZ', storeOrigin: 'toronto' }, { env, store, source })).reason, 'calendar-job-store-origin-invalid');
});

test('job (V49): exact manifest jobs run only those pair-months, skip fresh ones, stay bounded, and invalid lists are refused', async () => {
  const { handler, _internal } = require('../../backend/services/domain/calendar/calendar-job');
  const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  assert.equal(_internal.jobsOf(undefined), null);
  for (const bad of [[], 'YYZ', [{ from: 'YYZ', to: 'YYZ', month: '2027-01' }], [{ from: 'YYZ', to: 'LIS', month: '2027-13' }], [{ from: 'YYZ', to: 'LIS', month: '2027-01', kind: 'mirror' }], Array(1001).fill({ from: 'YYZ', to: 'LIS', month: '2027-01' })])
    assert.equal(_internal.jobsOf(bad), false);
  const store = calendarStore(memoryBackend()), source = fakeSource();
  const env = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true', IGNAV_CALENDAR_MAX_REQUESTS: '50' };
  assert.equal((await handler({ origin: 'YYZ', jobs: [{ from: 'YYZ', to: 'lis', month: '2027-1' }] }, { env, store, source, clock: () => NOW })).reason, 'calendar-job-jobs-invalid');
  assert.equal(source.calls.length, 0);
  // Pre-existing fresh coverage for one job: it is skipped, not re-bought.
  const m = createCalendarMatrix(); for (const c of fullMonth('YYZ', 'CUN', '2027-02', 300, NOW - DAY)) m.put(c);
  await store.save('YTO', m, null);
  const jobs = [{ from: 'YYZ', to: 'LIS', month: '2027-01' }, { from: 'LIS', to: 'YYZ', month: '2027-03', kind: 'return' }, { from: 'YYZ', to: 'CUN', month: '2027-02' }];
  const dry = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs, dryRun: true }, { env, store, source, clock: () => NOW });
  assert.deepEqual(dry.selected.map(j => j.from + '>' + j.to + '|' + j.month).sort(), ['LIS>YYZ|2027-03', 'YYZ>LIS|2027-01']);
  const run = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs, maxRequests: 1 }, { env, store, source, clock: () => NOW });
  assert.deepEqual([run.attempted, source.calls.length], [1, 1], 'maxRequests bounds the run');
  const rest = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs }, { env, store, source, clock: () => NOW });
  assert.equal(rest.attempted, 1, 'the next invocation resumes: only the job still missing is sent');
  const sent = source.calls.map(c => c.from + '>' + c.to + '|' + c.month).sort();
  assert.deepEqual(sent, ['LIS>YYZ|2027-03', 'YYZ>LIS|2027-01'], 'no month outside the jobs, no mirrored return, no fresh pair re-bought');
});
