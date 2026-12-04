'use strict';
// GV-REC-V2 hands-on fix 2 (3 December 2026): hotel prefetch while flights are checked, V2 ordering with calibrated
// flights, one date per destination set, budget guidance that ignores approval suggestions, the search's trip shapes and
// planned order in the planner-v2 summary, and engine, planned prices and ranking in analytics. Offline; no provider calls.
// (The V2 live-check lane and the team-only deadline are tested in recommendation-pool.test.cjs.)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const stays = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const session = require('../../backend/services/domain/live-fares/verification-session');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const fb = require('../../backend/services/domain/planner-v2/fallback-explorer');
const A = require('../../backend/services/analytics/analytics-v1')._internal;
const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows } = require('../../backend/services/domain/calendar/calendar-collector');

// --- hotel prefetch -------------------------------------------------------------------------------------------------
const ENV = { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'globevoy/production/nuitee' };
const QUERY = { currency: 'CAD', budget: '2500', adults: '2', rooms: '1', origin: 'YYZ' };
const prodSecret = async () => JSON.stringify({ apiKey: 'prod_test_not_real' });
const tour = (back = '2027-03-20') => ({
  legs: [{ mode: 'flight', from: { code: 'YYZ' }, to: { code: 'LIS' }, departureDate: '2027-03-12', estimatedTransportUsd: 800 },
    { mode: 'flight', from: { code: 'LIS' }, to: { code: 'BUD' }, departureDate: '2027-03-16', estimatedTransportUsd: 200 },
    { mode: 'flight', from: { code: 'BUD' }, to: { code: 'YYZ' }, departureDate: back, estimatedTransportUsd: 900 }],
  stops: [{ city: 'Lisbon', countryCode: 'PT', nights: 4, hotel: { name: 'Estimate Lisbon', estimatedStayUsd: 400 } },
    { city: 'Budapest', countryCode: 'HU', nights: 4, hotel: { name: 'Estimate Budapest', estimatedStayUsd: 350 } }] });
const rate = (id, amount) => ({ hotel: { id, hotelId: id, name: 'H' + id, rating: 8.5 }, rate: { hotelId: id, roomTypes: [{ offerId: 'offer-' + id, offerRetailRate: { amount, currency: 'CAD' },
  rates: [{ name: 'Double', boardName: 'Room only', retailRate: { total: [{ amount, currency: 'CAD' }], taxesAndFees: [{ included: true }] }, cancellationPolicies: { refundableTag: 'RFN', cancelPolicyInfos: [] } }] }] } });
function harness() {
  const seen = [], sends = [];
  const fetch = async (url, init) => { const body = JSON.parse(init.body); seen.push(body);
    const row = body.cityName === 'Lisbon' ? rate('l1', 500) : rate('b1', 420);
    return { status: 200, text: async () => JSON.stringify({ data: [row.rate], hotels: [row.hotel] }) }; };
  const verification = { signal: new AbortController().signal, beginSend: () => { sends.push(1); return { headers() {} }; }, cache() {} };
  return { seen, sends, options: { env: ENV, getSecretValue: prodSecret, fetch, rateCache: new Map(), verification } };
}

test('hotel prefetch: requests start early, are metered, and the hotel check reuses them when the dates are unchanged', async () => {
  const h = harness();
  assert.equal(await stays.prefetchNuiteeStays(tour(), QUERY, h.options), 2);
  assert.equal(h.sends.length, 2, 'each prefetched request is counted against the search send cap');
  const r = await stays.applyNuiteeLiveStays(tour(), QUERY, h.options);
  assert.equal(h.seen.length, 2, 'no second request for the same stays');
  assert.equal(r.summary.appliedCount, 2);
  // Prefetching again for the same trip starts nothing new.
  assert.equal(await stays.prefetchNuiteeStays(tour(), QUERY, h.options), 0);
});

test('hotel prefetch: a stay whose dates moved after the flight check is quoted again; the unchanged one is reused', async () => {
  const h = harness();
  await stays.prefetchNuiteeStays(tour(), QUERY, h.options);
  await stays.applyNuiteeLiveStays(tour('2027-03-21'), QUERY, h.options);
  assert.deepEqual(h.seen.map(b => b.cityName), ['Lisbon', 'Budapest', 'Budapest']);
  assert.notEqual(h.seen[1].checkout, h.seen[2].checkout);
});

test('hotel prefetch: nothing starts without a shared cache, when Nuitee is off, or for an expansion trip', async () => {
  const h = harness();
  assert.equal(await stays.prefetchNuiteeStays(tour(), QUERY, { ...h.options, rateCache: null }), 0);
  assert.equal(await stays.prefetchNuiteeStays(tour(), QUERY, { ...h.options, env: {} }), 0);
  assert.equal(await stays.prefetchNuiteeStays({ ...tour(), fareMap: { expansionCandidate: true } }, QUERY, h.options), 0);
  assert.equal(await stays.prefetchNuiteeStays(tour(), QUERY, { ...h.options, getSecretValue: async () => JSON.stringify({ apiKey: 'sand_x' }) }), 0);
  assert.equal(h.seen.length, 0);
});

test('hotel prefetch: a failed prefetch is dropped from the cache so the hotel check asks again', async () => {
  const h = harness(); let fail = true; const ok = h.options.fetch;
  const options = { ...h.options, fetch: async (u, i) => { if (fail) { fail = false; h.seen.push('x'); throw new Error('net'); } return ok(u, i); } };
  await stays.prefetchNuiteeStays({ ...tour(), stops: [tour().stops[0]] }, QUERY, options);
  await new Promise(r => setImmediate(r));
  assert.equal(options.rateCache.size, 0);
});

// --- ordering with calibrated V2 flights ---------------------------------------------------------------------------
test('projectedLive: a V2 trip planned at calibrated flight prices is not marked up again; others unchanged', () => {
  const env = {}, k = session.rescueFactors(env);
  const t = { totalFlightEstimateUsd: 1000, totalHotelEstimateUsd: 500 };
  assert.equal(session.projectedLive(t, env), 1000 * k.flight + 500 * k.hotel);
  assert.equal(session.projectedLive({ ...t, plannerV2: { flightsCalibrated: true } }, env), 1000 + 500 * k.hotel);
  assert.equal(session.projectedLive({ ...t, plannerV2: { flightsCalibrated: false } }, env), 1000 * k.flight + 500 * k.hotel);
});

// --- V2 summary: one date per destination set, shapes, planned order ------------------------------------------------
const rows = I.rows().filter(I.eligible), pos = new Map(rows.map(r => [I.code(r), r.unifiedRegistry]));
const near = ['CHI', 'NYC', 'BOS', 'WAS', 'MIA', 'YVR', 'YUL', 'PHL'].filter(c => pos.has(c));
const home = { latitude: 43.65, longitude: -79.38 };
const km = (a, b) => { const t = x => x * Math.PI / 180, dl = t(b.latitude - a.latitude), dn = t(b.longitude - a.longitude);
  return 12742 * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(t(a.latitude)) * Math.cos(t(b.latitude)) * Math.sin(dn / 2) ** 2)); };
const readRoutes = async (o, m) => { const a = o === 'YTO' ? home : pos.get(o); if (!a) return []; const out = [];
  for (const c of [...near, 'YTO']) { if (c === o) continue; const b = c === 'YTO' ? home : pos.get(c);
    for (const d of ['05', '12', '19', '26']) out.push({ origin: o, destination: c, departureDate: `${m}-${d}`, priceUsd: Math.round(45 + km(a, b) * 0.075), stops: 0, durationMinutes: 90, observedAt: new Date().toISOString() }); }
  return out; };
const query = { origin: 'Toronto (YTO)', budget: 2500, currency: 'CAD', adults: 1 };

test('V2 live-check order: one date per destination set; other dates stay ranked', async () => {
  const run = await v2.runV2(query, { readRoutes, env: {} });
  const set = t => [...t.cities].sort().join(',');
  assert.ok(run.order.length >= 2);
  assert.equal(new Set(run.order.map(set)).size, run.order.length, 'no destination set twice in the order');
  assert.ok(run.ranked.length >= run.order.length);
});

test('V2 summary: trip shapes by city count, onward coverage, and the planned order with prices and scores', async () => {
  const run = await v2.runV2(query, { readRoutes, env: { PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89' } });
  const s = v2.summary(run);
  assert.ok(s.shapes && s.shapes['1'] && s.shapes['1'].found >= s.shapes['1'].fits);
  for (const v of Object.values(s.shapes)) { assert.ok(v.found >= 1); assert.ok(v.cheapestUsd > 0); }
  assert.equal(typeof s.onwardCities, 'number');
  assert.equal(s.planned.length, Math.min(8, run.order.length));
  for (const p of s.planned) { assert.ok(p.route && p.start && p.planningUsd > 0); assert.ok(p.pWithinLimit >= 0 && p.pWithinLimit <= 1); }
  assert.ok(!JSON.stringify(s).match(/sub|email|token/i));
});

// --- guidance ignores approval suggestions ---------------------------------------------------------------------------
test('guidance: an approval suggestion that fits (a hostel bed) does not stand in for the minimum budget', () => {
  const trip = (p, tier) => ({ key: 'A' + p, start: '2027-01-10', cities: ['A'], days: 5, planningUsd: p, utility: 1, tier, legs: [{ medianUsd: p * 0.6 }], stays: [{ medianUsd: p * 0.4 }] });
  // The customer's search finds nothing within the limit; a hostel bed would fit at US$500; the guidance run's
  // cheapest complete trip at the customer's own requirements is US$900.
  const run = (q, o = {}, over = {}) => over.budgetUsd ? { all: [trip(900)], limitUsd: 2000 }
    : over.minTier === 'hostel-bed' ? { all: [trip(500, 'hostel-bed')], limitUsd: 610 } : { all: [], limitUsd: 610 };
  const out = fb.explore({ query: {}, result: { all: [], limitUsd: 610 }, run, opts: { budgetUsd: 680, limitShare: 0.9 }, coverage: 10, deadlineAt: Date.now() + 60000 });
  assert.ok(out.approval.some(a => a.change === 'hostel-bed'), 'the hostel-bed suggestion is still offered for approval');
  assert.ok(out.guidance, 'guidance is given');
  assert.equal(out.guidance.minimumBudgetUsd, 1000, 'from the US$900 trip at the 0.9 limit share, not the hostel bed');
});

// --- analytics ---------------------------------------------------------------------------------------------------------
const V2TOUR = { tourId: 'v', tourRole: 'best-balance', estimatedTotalUsd: 1100, totalBudgetUsd: 1800, totalNights: 5, totalFlightEstimateUsd: 600, totalHotelEstimateUsd: 500,
  poolRank: 1, selectionEngine: 'planner-v2', plannerV2: { v2Rank: 1, rankingScore: 0.91, pWithinLimit: 0.84, planningUsd: 1230 },
  plannedTotals: { totalUsd: 1050, flightsUsd: 560, hotelsUsd: 490 }, cities: [{ cityId: 'winnipeg-ca', nights: 5, hotel: { name: 'H' } }], legs: [] };
const V1TOUR = { ...V2TOUR, tourId: 'c', tourRole: 'lowest-cost', selectionEngine: 'current', plannerV2: undefined, fareMap: { scoreEvidence: { costUsd: 980 } }, plannedTotals: { totalUsd: 1000, flightsUsd: 500, hotelsUsd: 500 } };

test('analytics: each returned trip records its engine, planned prices and ranking', () => {
  const a = A.recommendation(V2TOUR, 's', 1), b = A.recommendation(V1TOUR, 's', 2);
  assert.equal(a.engine, 'planner-v2'); assert.equal(b.engine, 'current');
  assert.deepEqual(a.planned, { totalUsd: 1050, flightsUsd: 560, hotelsUsd: 490, v2PlanningUsd: 1230 });
  assert.deepEqual(a.ranking, { poolRank: 1, poolScore: null, v2Rank: 1, v2RankingScore: 0.91, v2PWithinLimit: 0.84 });
  assert.equal(b.planned.totalUsd, 980, 'the current engine keeps its scored cost'); assert.equal(b.planned.flightsUsd, 500);
  assert.equal(b.ranking.v2Rank, null); assert.equal(b.planned.v2PlanningUsd, null);
});

test('analytics: candidates from both engines keep unique ids and their planned split', () => {
  const body = { ok: true, tours: [], diagnostics: { poolCandidates: [
    { poolRank: 1, route: 'winnipeg-ca', engine: 'planner-v2', plannedUsd: 1050, plannedFlightsUsd: 560, plannedHotelsUsd: 490, rankingScore: 0.91, pWithinLimit: 0.84, checked: 'ok' },
    { poolRank: 1, route: 'kingston-jm', engine: 'current', plannedUsd: 900, plannedFlightsUsd: 500, plannedHotelsUsd: 400 }] } };
  const c = A.candidates(body, 's');
  assert.deepEqual(c.map(x => x.candId), ['s-cv1', 's-c1']);
  assert.deepEqual(c.map(x => x.engine), ['planner-v2', 'current']);
  assert.deepEqual([c[0].plannedFlightsUsd, c[0].plannedHotelsUsd, c[0].rankingScore, c[0].pWithinLimit], [560, 490, 0.91, 0.84]);
  assert.deepEqual([c[1].rankingScore, c[1].pWithinLimit], [null, null]);
});

// --- hybrid inputs: calendar cells loaded from the bucket ------------------------------------------------------------
test('fare book: calendar cells that arrive as discovery rows stay Ignav calendar prices (not cached fares to calibrate)', () => {
  const nowMs = Date.parse('2027-01-02T00:00:00Z'), m = createCalendarMatrix();
  [{ from: 'YYZ', to: 'LIS', date: '2027-01-20', priceUsd: 300, stops: null, maxStops: 1, durationMinutes: null, observedAt: '2027-01-01T00:00:00Z' },
    { from: 'YYZ', to: 'LIS', date: '2027-01-21', priceUsd: 310, stops: null, maxStops: 1, durationMinutes: null, observedAt: '2026-12-20T00:00:00Z' }].forEach(c => m.put(c));
  const rows = calendarRows(m, ['YYZ'], ['2027-01'], nowMs);
  const book = createFareBook({ nowMs, home: 'YYZ' });
  rows.forEach(r => book.addRows(r));
  // The same cell as a cached Travelpayouts row on the same date loses to the fresh calendar cell.
  book.addRows([{ origin: 'YYZ', destination: 'LIS', departureDate: '2027-01-20', priceUsd: 250, source: 'travelpayouts-cached', observedAt: '2027-01-01T00:00:00Z' }]);
  const fresh = book.lookup('YYZ', 'LIS', '2027-01-20'), stale = book.lookup('YYZ', 'LIS', '2027-01-21');
  assert.deepEqual([fresh.source, fresh.kind, fresh.priceUsd], ['ignav-calendar', 'calendar-fresh', 300]);
  assert.deepEqual([stale.source, stale.kind, stale.freshness, stale.observedPriceUsd], ['ignav-calendar', 'calendar-stale', 'stale', 310]);
  assert.equal(stale.priceUsd, 341, 'stale cells keep their 10% planning margin');
  assert.equal(book.stats.calendar, 2);
});

test('hybrid team gate: SerpApi discovery and calendar reading switch on only for a verified team V2 search', () => {
  const { _hybridInputEnv: gate } = require('../../backend/services/domain/tours/generated-tour');
  const env = { PLANNER_V2_TEAM_HYBRID: 'on', SERPAPI_EXPLORE: 'on' };
  const team = gate(env, { plannerV2Mode: 'on', plannerV2Team: 'hash' });
  assert.equal(team.SERPAPI_DISCOVERY, 'on'); assert.equal(team.IGNAV_CALENDAR_READ, 'on'); assert.equal(team.SERPAPI_EXPLORE, 'on');
  assert.equal(env.SERPAPI_DISCOVERY, undefined, 'the shared environment is not changed');
  // Everyone else: the same environment object, unchanged.
  for (const o of [{}, { plannerV2Mode: 'on' }, { plannerV2Mode: 'shadow', plannerV2Team: 'hash' }]) assert.equal(gate(env, o), env);
  const off = { SERPAPI_EXPLORE: 'on' }; assert.equal(gate(off, { plannerV2Mode: 'on', plannerV2Team: 'hash' }), off);
  const discovery = require('../../backend/services/domain/discovery/serpapi-discovery');
  assert.equal(discovery.enabled(env), false); assert.equal(discovery.enabled(team), true);
});

test('lambda: an operator calendar-job event reaches the job, which refuses without a bucket (nothing sent)', async () => {
  const saved = process.env.IGNAV_CALENDAR_BUCKET; process.env.IGNAV_CALENDAR_BUCKET = '';
  try {
    const r = await require('../../backend/lambda').handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', destinations: ['LIS'], dryRun: true });
    assert.deepEqual(r, { ok: false, reason: 'calendar-store-not-configured' });
  } finally { if (saved === undefined) Reflect.deleteProperty(process.env, 'IGNAV_CALENDAR_BUCKET'); else process.env.IGNAV_CALENDAR_BUCKET = saved; }
});

// GV-CALENDAR-ORIGIN-KEY: the calendar job stores the matrix under the fare map's city code (storeOrigin YTO), so the
// search must read the same key. Before this fix "Toronto (YYZ)" (the search form's value) read YYZ and found nothing
// (V45 validation, 4 Dec 2026: 0 calendar cells in every team search).
test('calendar origin: the fare map city code, also for a bracketed airport; the bracketed code only when unresolved', () => {
  const { _calendarOriginCode: code } = require('../../backend/services/domain/tours/generated-tour');
  assert.equal(code({ origin: 'Toronto' }), 'YTO');
  assert.equal(code({ origin: 'Toronto (YYZ)' }), 'YTO', 'the search form value reads the stored YTO matrix');
  assert.equal(code({ origin: 'Toronto (YTZ)' }), 'YTO');
  assert.equal(code({ origin: 'New York (JFK)' }), 'NYC');
  assert.equal(code({ origin: 'Nowhere (ZZZ)' }), 'ZZZ', 'an unresolved origin keeps its bracketed code');
  assert.equal(code({ origin: 'Nowhere at all' }), '');
});

test('calendar origin: a matrix the job stored under storeOrigin YTO is the one a "Toronto (YYZ)" search loads', async () => {
  const { _calendarOriginCode: code } = require('../../backend/services/domain/tours/generated-tour');
  const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
  const store = calendarStore(memoryBackend(), { prefix: 'fare-calendar' });
  const m = createCalendarMatrix();
  m.put({ from: 'YYZ', to: 'LIS', date: '2027-01-10', priceUsd: 400, observedAt: '2026-12-04T05:14:06.196Z', source: 'ignav-calendar' });
  await store.save('YTO', m, null);
  const loaded = await store.load(code({ origin: 'Toronto (YYZ)' }));
  assert.equal(loaded.matrix.size(), 1, 'the search reads the key the job wrote');
});
