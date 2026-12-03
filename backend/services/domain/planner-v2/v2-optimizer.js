'use strict';
// GV-REC-V2-023: the V2 planner behind the current engine's interface. search(query, options) answers exactly like
// fare-map-optimizer.search, so generated-tour.js verifies its tours with the same live checks (Ignav, Nuitee),
// for guest and signed-in customers alike (nothing here depends on the account).
//   PLANNER_V2=off (default)  the current engine only; V2 is not run.
//   PLANNER_V2=shadow         both run; the current engine's result is served unchanged, V2's summary is attached
//                             to diagnostics.plannerV2 and logged for comparison.
//   PLANNER_V2=on             (owner approval required) V2's tours lead the verification pool, ordered by the
//                             verification planner, and the current engine's pool follows them as the fallback;
//                             any V2 error, timeout or empty result serves the current engine's result.
// V2 makes no paid provider request: it reads the fare map's cached rows (DynamoDB, same reader and limits as the
// current engine), the Ignav calendar matrix and SerpApi discovery rows when those are already supplied to the
// search, the hotel prior and calibration. Its deadline is PLANNER_V2_DEADLINE_MS (default 2,500 ms).
const opt = require('../fare-map/fare-map-optimizer');
const graph = require('../routing/global-route-graph');
const legacy = require('../routing/multicity-routes');
const store = require('../fare-map/fare-map-store');
const { createHotelPrior, priorProvider } = require('../pricing/hotel-prior');
const { createFareBook } = require('./fare-book');
const { catalogue, wantedThemes } = require('./city-catalogue');
const { buildInstance } = require('./planner-instance');
const { search: plannerSearch } = require('./planner-search');
const { createRanker } = require('./ranking');
const verificationPlanner = require('./verification-planner');
const fallback = require('./fallback-explorer');
const { toTour } = require('./tour-mapper');
const { mode } = require('./planner');
const I = opt._internal, DAY = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

// What the customer asked, in planner terms. Fixed dates are mandatory; nights and destination count are exact.
function plannerQuery(query, { nowMs, env }) {
  const budgetUsd = legacy._internal.normalizeBudgetUsd(query);
  const nights = Number(query.nights ?? query.totalNights) || null;
  const exact = Number(query.destinationCount) || null, maxStops = Number(query.maxStops ?? query.stops) || null;
  const maxCities = exact || Math.min(3, maxStops || 3);
  let dates, minDays = nights || 4, maxDays = nights || 14;
  if (query.departureDate) {
    dates = [String(query.departureDate).slice(0, 10)];
    if (query.returnDate) minDays = maxDays = Math.round((Date.parse(query.returnDate) - Date.parse(query.departureDate)) / DAY);
  } else if (/^\d{4}-\d{2}$/.test(String(query.month || ''))) { // a chosen month: every day of it from the lead time on
    const lead = iso(nowMs + num(env.PLANNER_V2_LEAD_DAYS, 14, 1, 60) * DAY), first = query.month + '-01';
    dates = []; for (let d = first > lead ? first : lead; d.slice(0, 7) === query.month; d = iso(Date.parse(d) + DAY)) dates.push(d);
    if (!dates.length) dates = [first];
  } else {
    const from = nowMs + num(env.PLANNER_V2_LEAD_DAYS, 14, 1, 60) * DAY, n = num(env.PLANNER_V2_WINDOW_DAYS, 60, 7, 180);
    dates = Array.from({ length: n }, (_, i) => iso(from + i * DAY));
  }
  return { budgetUsd, dates, opts: { maxCities, minDays, maxDays }, exactCities: exact, fixedDates: !!query.departureDate };
}

async function loadBook({ query, options, env, originCode, homeCodes, dates, maxDays, nowMs, deadlineAt }) {
  const book = createFareBook({ nowMs, home: originCode, alias: c => (homeCodes.has(c) ? originCode : c) });
  const read = options.readRoutes || ((o, m) => store.readRoutesFrom(o, m, { env, dynamo: options.dynamo, maxPages: 2, limit: 1000, nowMs, includeDated: true }));
  const last = iso(Date.parse(dates.at(-1)) + maxDays * DAY), months = [];
  for (let d = dates[0].slice(0, 7); d <= last.slice(0, 7); d = iso(Date.parse(d + '-01') + 32 * DAY).slice(0, 7)) months.push(d);
  const reads = { partitions: 0, failed: 0 }, timed = p => Promise.race([p, new Promise(r => setTimeout(() => r(null), Math.max(0, deadlineAt - Date.now())).unref?.())]);
  const readAll = async codes => { const jobs = codes.flatMap(c => months.map(m => timed(Promise.resolve(read(c, m)).catch(() => { reads.failed++; return []; })).then(rows => { reads.partitions++; book.addRows(rows || []); })));
    await Promise.all(jobs); };
  // Discovery rows / calendar already given to this search (never fetched here).
  const disc = options.discoveryRows ? await timed(Promise.resolve(options.discoveryRows).catch(() => null)) : null;
  if (disc && typeof disc.forEach === 'function') disc.forEach(rows => book.addRows(rows));
  if (options.calendarMatrix) book.addCalendar(options.calendarMatrix);
  await readAll([originCode]);
  // Onward and return legs: the cheapest-reached cities' own partitions (bounded: PLANNER_V2_CITY_READS, default 24).
  const next = book.coverage(originCode).slice(0, num(env.PLANNER_V2_CITY_READS, 24, 0, 120)).map(x => x.to);
  if (Date.now() < deadlineAt) await readAll(next);
  return { book, reads, months };
}

async function runV2(query, options = {}) {
  const t0 = Date.now(), env = options.env || process.env, nowMs = options.now || Date.now();
  const deadlineAt = t0 + num(env.PLANNER_V2_DEADLINE_MS, 2500, 300, 10000);
  const origin = graph.resolveAnyOrigin(query.origin || query.originCode);
  if (!origin) return { ok: false, reason: 'origin-not-resolved' };
  const originRow = opt._originRegistryRow(I.rows(), origin);
  const originCode = I.code(originRow) || origin.airportCode;
  const homeCodes = new Set([originCode, origin.airportCode, ...(originRow?.unifiedRegistry?.origin?.airportCodes || [])].filter(Boolean));
  const pq = plannerQuery(query, { nowMs, env });
  const { book, reads } = await loadBook({ query, options, env, originCode, homeCodes, dates: pq.dates, maxDays: pq.opts.maxDays, nowMs, deadlineAt: t0 + (deadlineAt - t0) * 0.5 });
  const tLoad = Date.now() - t0;
  const cat = catalogue({ exclude: [...homeCodes], wanted: wantedThemes(query) });
  const cities = new Map(cat.map(c => [c.code, c]));
  const hotelPrior = options.hotelPrior || createHotelPrior({ baseNightly: c => graph._internal.nightlyUsd(c.row) });
  const minTier = query.hotelMinStars >= 4 ? 'comfort' : query.hotelMinStars >= 3 ? 'standard' : (env.PLANNER_V2_MIN_TIER || 'standard');
  const make = (over = {}) => buildInstance({ origin: over.origin || originCode, dates: pq.dates, fareBook: book, catalogue: cat, hotelPrior, calibration: options.calibration || null,
    query, nowMs, minTier: over.minTier || minTier, allowDorm: !!over.allowDorm });
  // Windows longer than two weeks: the first departure is limited to the 4 cheapest dates per city and month.
  const run = (q, o = {}, over = {}) => plannerSearch(make(over), { budgetUsd: over.budgetUsd || pq.budgetUsd }, { ...pq.opts, ...o, deadlineMs: Math.max(100, deadlineAt - Date.now() - 200),
    datesPerMonth: pq.dates.length > 14 ? 4 : 0 });
  const tS = Date.now(), result = run(query); const tSearch = Date.now() - tS;
  if (pq.exactCities) result.all = result.all.filter(t => t.cities.length === pq.exactCities);
  const coverage = book.coverage(originCode).length;
  // options.fallback === false: no alternatives explored (benchmark engines without the intelligent fallback); the cause
  // of a shortfall is still diagnosed.
  const fb = options.fallback === false ? { diagnosis: fallback.diagnose(result, { coverage, providerFailure: !!options.providerFailure, quotaExhausted: !!options.quotaExhausted }), automatic: [], approval: [], limiting: [], guidance: null } : fallback.explore({ query, result, run, opts: { ...pq.opts, minTier, limitShare: 0.9, budgetUsd: pq.budgetUsd }, coverage, providerFailure: !!options.providerFailure,
    quotaExhausted: !!options.quotaExhausted, deadlineAt: deadlineAt - 100 });
  const tFallback = Date.now() - tS - tSearch;
  const fits = [...result.all.filter(t => t.planningUsd <= result.limitUsd), ...fb.automatic];
  const ranker = createRanker();
  const ctx = { limitUsd: result.limitUsd, originCountry: String(originRow?.unifiedRegistry?.countryCode || '').toUpperCase() || null,
    originPos: originRow ? { latitude: originRow.unifiedRegistry.latitude, longitude: originRow.unifiedRegistry.longitude } : null, cities, party: make().party };
  const ranked = ranker.rank(fits, ctx, { topN: 12 });
  const order = verificationPlanner.plan(ranked, { maxChecks: 8, maxSends: num(env.PLANNER_V2_MAX_SENDS, 20, 4, 60), similarity: ranker.similarity, ctx }).order;
  return { ok: true, ms: Date.now() - t0, timings: { loadMs: tLoad, searchMs: tSearch, fallbackMs: tFallback }, ranked, order, scope: result.scope, limitUsd: result.limitUsd, fallback: fb, reads, coverage, fareBook: book.stats, cities, originCode };
}

function summary(v2) {
  if (!v2?.ok) return { ok: false, reason: v2?.reason || v2?.error || 'no-result' };
  return { ok: true, ms: v2.ms, timings: v2.timings, optimality: v2.scope.optimality, truncated: v2.scope.truncated, destinations: v2.scope.destinations, admissible: v2.scope.admissible,
    searchedCities: v2.scope.searchedCities, ranked: v2.ranked.length, toVerify: v2.order.length, cause: v2.fallback.diagnosis.cause, guidance: v2.fallback.guidance,
    approvalSuggestions: v2.fallback.approval.map(a => ({ change: a.change, detail: a.detail, trips: a.trips.length })), coverage: v2.coverage, reads: v2.reads,
    top: v2.ranked.slice(0, 3).map(t => ({ route: t.cities.join('>'), start: t.start, days: t.days, p50Usd: t.p50Usd, pWithinLimit: t.pWithinLimit })) };
}

async function search(query = {}, options = {}) {
  const env = options.env || process.env, m = mode(env), log = options.plannerV2Log || (x => console.log(JSON.stringify(x)));
  const current = (options.currentEngine || opt.search)(query, options);
  if (m === 'off') return current;
  const v2 = await runV2(query, options).catch(e => ({ ok: false, error: e?.message || String(e) }));
  const base = await current;
  const info = summary(v2);
  try { log({ component: 'planner-v2', mode: m, team: options.plannerV2Team || null, ...info }); } catch (_) { /* logging is best effort */ }
  if (!base || typeof base !== 'object') return base;
  const withInfo = r => ({ ...r, diagnostics: { ...(r.diagnostics || {}), plannerV2: { mode: m, ...(options.plannerV2Team ? { team: true } : {}), ...info } } });
  if (m === 'shadow' || !v2?.ok || !base.supported) return withInfo(base);
  const provider = options.accommodationProvider || null;
  const tours = v2.order.map(t => toTour(t, { cities: v2.cities, query, accommodationProvider: provider, now: options.now || Date.now() }).tour).filter(Boolean)
    .filter(t => t.affordabilityStatus === 'within-protected-budget'); // never offer a tour over the protected budget
  if (!tours.length) return withInfo({ ...base, diagnostics: { ...(base.diagnostics || {}), plannerV2Fallback: 'no-v2-tour' } });
  const key = t => (t?.stops || []).map(s => String(s.cityId || s.city || '').toLowerCase()).join('>') + '@' + (t?.legs?.[0]?.departureDate || '');
  const seen = new Set(tours.map(key));
  const pool = [...tours, ...(base.pool || base.tours || []).filter(t => !seen.has(key(t)))];
  return withInfo({ ...base, tours: tours.slice(0, 3), pool, roleCandidates: undefined, reason: null, plannerV2Served: true });
}

module.exports = { search, runV2, plannerQuery, summary };
