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
const flightCalibration = require('./flight-calibration');
const feasibility = require('./feasibility');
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

// GV-SERPAPI-V2: SerpApi rows (options.plannerV2Rows.serpapi, a team hybrid search with SerpApi on) get their own bounded
// wait, PLANNER_V2_SERPAPI_WAIT_MS (default 5,000 ms from the start of V2, 0-8,000), instead of a longer global
// PLANNER_V2_DEADLINE_MS. The wait runs after the origin's partitions are read (in parallel with the request) and only
// the time actually spent waiting is added to the load and planning windows, so a search without SerpApi is unchanged
// and a search with it is at most that much slower. Rows that arrive after the wait are dropped (counted as late).
async function loadBook({ query, options, env, originCode, homeCodes, dates, maxDays, nowMs, deadlineAt, serpapiWaitAt = 0, familyOf = () => null }) {
  const book = createFareBook({ nowMs, home: originCode, alias: c => (homeCodes.has(c) ? originCode : c) });
  const read = options.readRoutes || ((o, m) => store.readRoutesFrom(o, m, { env, dynamo: options.dynamo, maxPages: 2, limit: 1000, nowMs, includeDated: true }));
  const last = iso(Date.parse(dates.at(-1)) + maxDays * DAY), months = [];
  for (let d = dates[0].slice(0, 7); d <= last.slice(0, 7); d = iso(Date.parse(d + '-01') + 32 * DAY).slice(0, 7)) months.push(d);
  let until = deadlineAt;
  const reads = { partitions: 0, failed: 0 }, timed = p => Promise.race([p, new Promise(r => setTimeout(() => r(null), Math.max(0, until - Date.now())).unref?.())]);
  const readAll = async codes => { const jobs = codes.flatMap(c => months.map(m => timed(Promise.resolve(read(c, m)).catch(() => { reads.failed++; return []; })).then(rows => { reads.partitions++; book.addRows(rows || []); })));
    await Promise.all(jobs); };
  // Discovery rows / calendar already given to this search (never fetched here). With plannerV2Rows, calendar rows and
  // SerpApi rows arrive separately, so calendar rows never wait for SerpApi.
  const split = options.plannerV2Rows || null;
  const calendarRows = split ? split.calendar : options.discoveryRows;
  let serpState = null;
  if (split?.serpapi) {
    serpState = { waitMs: Math.max(0, serpapiWaitAt - Date.now()), arrived: false, late: false, rows: 0, waitedMs: 0 };
    Promise.resolve(split.serpapi).then(() => { if (serpState.timedOut) serpState.late = true; }, () => {});
  }
  const serpWait = serpState ? Promise.race([Promise.resolve(split.serpapi).catch(() => null).then(v => ({ v })),
    new Promise(r => setTimeout(() => r(null), serpState.waitMs).unref?.())]) : null;
  const disc = calendarRows ? await timed(Promise.resolve(calendarRows).catch(() => null)) : null;
  if (disc && typeof disc.forEach === 'function') disc.forEach(rows => book.addRows(rows));
  if (options.calendarMatrix) book.addCalendar(options.calendarMatrix);
  await readAll([originCode]);
  if (serpWait) {
    const tw = Date.now(), got = await serpWait;
    serpState.waitedMs = Date.now() - tw; until += serpState.waitedMs;
    if (got) { serpState.arrived = true; const before = book.stats.serpapi; if (got.v && typeof got.v.forEach === 'function') got.v.forEach(rows => book.addRows(rows)); serpState.rows = book.stats.serpapi - before; }
    else serpState.timedOut = true;
  }
  // Onward and return legs: the cheapest-reached cities' own partitions (bounded: PLANNER_V2_CITY_READS, default 24).
  const next = book.coverage(originCode).slice(0, num(env.PLANNER_V2_CITY_READS, 24, 0, 120)).map(x => x.to);
  if (Date.now() < until) await readAll(next);
  // GV-REC-V2-DATEPASS (PLANNER_V2_DATE_PASS=on; default off): the fare collector's free date pass (Travelpayouts
  // month-matrix rows, D# partitions) gives daily, directional prices with stops and duration for each city's cheapest
  // routes. The 24 fare-map city reads above are unchanged; they go to the cheapest-reached cities, which from Toronto
  // are all North American, so V2 had no European intercity legs. The date pass is read, in its own small budget, for
  // the European cities the origin reaches (cheapest first: their intercity legs are the multi-city gap), then the
  // origin itself (more departure dates), then the other cities already read. Bounded by PLANNER_V2_DATE_PASS_READS
  // partition reads (default 24, one Query of at most 250 items each) and
  // the same deadline. Rows keep their own source, freshness and direction (fare-book, travelpayouts-date-pass).
  const datePass = { on: String(env.PLANNER_V2_DATE_PASS || '').trim().toLowerCase() === 'on' || !!options.readDatePass, partitions: 0, failed: 0, rows: 0, cities: 0, european: 0 };
  if (datePass.on && Date.now() < until) {
    const readDp = options.readDatePass || ((o, m) => require('../fare-map/fare-map-dates').readDatePassFrom(o, m, { env, dynamo: options.dynamo, nowMs, diagnostics: datePass }));
    // European cities with an observed flight home first (a multi-city trip needs one; these are the cities V2 can
    // close a trip from), each group cheapest first.
    const reached = book.coverage(originCode).map(x => x.to).filter(c => c !== originCode && familyOf(c) === 'europe');
    const homeBound = c => book.coverage(c).some(x => x.to === originCode);
    const eu = [...reached.filter(homeBound), ...reached.filter(c => !homeBound(c))];
    const codes = [...new Set([...eu, originCode, ...next])], cap = num(env.PLANNER_V2_DATE_PASS_READS, 24, 0, 60);
    const jobs = [];
    for (const c of codes) { if (jobs.length + months.length > cap) break; datePass.cities++; if (familyOf(c) === 'europe') datePass.european++; for (const m of months) jobs.push([c, m]); }
    await Promise.all(jobs.map(([c, m]) => timed(Promise.resolve(readDp(c, m)).catch(() => { datePass.failed++; return []; }))
      .then(rows => { datePass.partitions++; datePass.rows += (rows || []).length; book.addRows(rows || []); })));
  }
  reads.datePass = datePass;
  const serpapi = serpState ? { waitMs: serpState.waitMs, waitedMs: serpState.waitedMs, arrived: serpState.arrived, rows: serpState.rows, get late() { return serpState.late; } } : null;
  return { book, reads, months, serpapi };
}

async function runV2(query, options = {}) {
  const t0 = Date.now(), env = options.env || process.env, nowMs = options.now || Date.now();
  let deadlineAt = t0 + num(env.PLANNER_V2_DEADLINE_MS, 2500, 300, 10000);
  const origin = graph.resolveAnyOrigin(query.origin || query.originCode);
  if (!origin) return { ok: false, reason: 'origin-not-resolved' };
  const originRow = opt._originRegistryRow(I.rows(), origin);
  const originCode = I.code(originRow) || origin.airportCode;
  const homeCodes = new Set([originCode, origin.airportCode, ...(originRow?.unifiedRegistry?.origin?.airportCodes || [])].filter(Boolean));
  const pq = plannerQuery(query, { nowMs, env });
  const cat = catalogue({ exclude: [...homeCodes], wanted: wantedThemes(query) });
  const cities = new Map(cat.map(c => [c.code, c]));
  const { book, reads, serpapi } = await loadBook({ query, options, env, originCode, homeCodes, dates: pq.dates, maxDays: pq.opts.maxDays, nowMs, deadlineAt: t0 + (deadlineAt - t0) * 0.5,
    serpapiWaitAt: t0 + num(env.PLANNER_V2_SERPAPI_WAIT_MS, 5000, 0, 8000), familyOf: c => cities.get(c)?.family || null });
  if (serpapi) deadlineAt += serpapi.waitedMs; // the planning window keeps its full length after a SerpApi wait
  const tLoad = Date.now() - t0;
  const hotelPrior = options.hotelPrior || createHotelPrior({ baseNightly: c => graph._internal.nightlyUsd(c.row) });
  const minTier = query.hotelMinStars >= 4 ? 'comfort' : query.hotelMinStars >= 3 ? 'standard' : (env.PLANNER_V2_MIN_TIER || 'standard');
  const baseCalibration = options.calibration || flightCalibration.fromSetting(env.PLANNER_V2_FLIGHT_CALIBRATION);
  // SerpApi rows are never planned uncalibrated (provisional priors); a search without them is unchanged.
  const calibration = book.stats.serpapi > 0 ? flightCalibration.withProvisional(baseCalibration) : baseCalibration;
  // GV-REC-V2-FIX-4: the final itinerary guard's rules, applied in the search (stay lengths) and to complete trips.
  // PLANNER_V2_GUARD_FEASIBILITY=off restores the V46 behaviour (benchmarks only).
  const feas = feasibility.createFeasibility({ originCode, originRow, cities, enabled: options.guardFeasibility ?? feasibility.enabledFor(env),
    assumedLongHaulStops: feasibility.assumedStopsFor(env), ...(options.feasibilityOptions || {}) });
  const make = (over = {}) => buildInstance({ origin: over.origin || originCode, dates: pq.dates, fareBook: book, catalogue: cat, hotelPrior, calibration,
    query, nowMs, minTier: over.minTier || minTier, allowDorm: !!over.allowDorm, stayRule: over.origin && over.origin !== originCode ? null : feas.stayRule });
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
  // Within the limit, then the guard as the live check will apply it (FIX-4): a trip it would reject is never offered.
  const within = [...result.all.filter(t => t.planningUsd <= result.limitUsd), ...fb.automatic];
  const fits = within.filter(t => { const c = feas.check(t); if (c.skipped) return true; t.feasibility = { nights: c.nights, offsets: c.offsets }; if (!c.ok) t.guardReasons = c.reasons; return c.ok; });
  const ranker = createRanker();
  const ctx = { limitUsd: result.limitUsd, originCountry: String(originRow?.unifiedRegistry?.countryCode || '').toUpperCase() || null,
    originPos: originRow ? { latitude: originRow.unifiedRegistry.latitude, longitude: originRow.unifiedRegistry.longitude } : null, cities, party: make().party };
  const ranked = ranker.rank(fits, ctx, { topN: 12 });
  // One date per destination set in the live-check order (hands-on test, 3 Dec 2026: Winnipeg on four dates took four
  // of five places). The best-ranked date of each set is kept; the other dates stay in `ranked`.
  const distinct = []; { const seen = new Set(); for (const t of ranked) { const k = [...t.cities].sort().join(','); if (!seen.has(k)) { seen.add(k); distinct.push(t); } } }
  // Hotel prefetch (PLANNER_V2_HOTEL_PREFETCH=on) starts every stay's hotel request with the check, so extra stays cost
  // little time; the order is planned with that model (GV-REC-V2-HANDS-ON-FIX-3). Caps are unchanged.
  const hotelPrefetch = String(env.PLANNER_V2_HOTEL_PREFETCH || '').trim().toLowerCase() === 'on';
  const vplan = verificationPlanner.plan(distinct, { maxChecks: 8, maxSends: num(env.PLANNER_V2_MAX_SENDS, 20, 4, 60), similarity: ranker.similarity, ctx, hotelPrefetch });
  const order = vplan.order;
  // Trip shapes the search found within the limit at the planner's confidence: count, best utility and cheapest planned
  // price per number of cities (GV-REC-V2: why V2 proposes mostly single-city trips), and how many cities had an onward leg.
  const shapes = {}; for (const t of result.all) { const k = String(t.cities.length), s = shapes[k] || (shapes[k] = { found: 0, fits: 0, bestUtility: null, cheapestUsd: null });
    s.found++; if (t.planningUsd <= result.limitUsd) { s.fits++; if (feas.enabled && !t.guardReasons) s.guardOk = (s.guardOk || 0) + 1; } if (s.bestUtility == null || t.utility > s.bestUtility) s.bestUtility = t.utility;
    if (s.cheapestUsd == null || t.planningUsd < s.cheapestUsd) s.cheapestUsd = Math.round(t.planningUsd); }
  const onward = cat.filter(c => book.coverage(c.code).some(x => x.to !== originCode && cities.has(x.to))).length;
  return { ok: true, ms: Date.now() - t0, timings: { loadMs: tLoad, searchMs: tSearch, fallbackMs: tFallback, ...(serpapi ? { serpapiWaitedMs: serpapi.waitedMs } : {}) }, serpapi, ranked, order, verification: { model: vplan.model, sends: vplan.sends }, feasibility: feas.enabled ? { ...feas.stats } : { enabled: false }, scope: result.scope, shapes, onwardCities: onward, limitUsd: result.limitUsd, fallback: fb, reads, coverage, fareBook: book.stats, cities, originCode,
    calibration: calibration ? { ...(calibration.kind === 'setting' ? { kind: 'setting', sources: calibration.sources } : { kind: 'fitted' }), ...(calibration.provisional ? { provisional: calibration.provisional } : {}) } : null };
}

function summary(v2) {
  if (!v2?.ok) return { ok: false, reason: v2?.reason || v2?.error || 'no-result' };
  return { ok: true, ms: v2.ms, timings: v2.timings, optimality: v2.scope.optimality, truncated: v2.scope.truncated, destinations: v2.scope.destinations, admissible: v2.scope.admissible,
    searchedCities: v2.scope.searchedCities, ranked: v2.ranked.length, toVerify: v2.order.length, cause: v2.fallback.diagnosis.cause, guidance: v2.fallback.guidance,
    calibration: v2.calibration || null, fareBook: v2.fareBook || null, ...(v2.serpapi ? { serpapi: { waitedMs: v2.serpapi.waitedMs, arrived: v2.serpapi.arrived, rows: v2.serpapi.rows } } : {}), shapes: v2.shapes || null, onwardCities: v2.onwardCities ?? null,
    verification: v2.verification || null, feasibility: v2.feasibility || null,
    planned: v2.order.slice(0, 8).map(t => ({ route: t.cities.join('>'), start: t.start, days: t.days, nights: t.stays.map(x => x.nights), p50Usd: t.p50Usd, planningUsd: t.planningUsd, pWithinLimit: t.pWithinLimit, rankingScore: t.ranking?.score ?? null,
      // GV-SERPAPI-V2: the price source of each planned leg (cached, calendar, SerpApi), so the validation report can tie
      // live outcomes to the source that priced the plan.
      sources: (t.legs || []).map(l => l.source || null) })),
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
  // What happened to V2's trips is decided first and logged with the summary (hands-on test, 3 Dec 2026: a search
  // where V2 ranked 12 trips but none was attempted could not be explained from the logs).
  const served = decide(m, v2, base, query, options);
  // pooled: whose trips lead the pool sent to the live check (not what is finally shown: see planner-v2-live in
  // generated-tour, which logs the verified and displayed trips).
  try { log({ component: 'planner-v2', mode: m, team: options.plannerV2Team || null, ...info, pooled: served.served, fallbackReason: served.reason || null, mapping: served.mapping || null }); }
  catch (_) { /* logging is best effort */ }
  return served.result;
}

// -> { served: 'v2' | 'current' | 'none', reason, mapping, result }. Never offers a V2 tour over the protected budget.
function decide(m, v2, base, query, options) {
  if (!base || typeof base !== 'object') return { served: 'none', reason: 'no-current-result', result: base };
  const info = summary(v2);
  const withInfo = (r, extra = {}) => ({ ...r, diagnostics: { ...(r.diagnostics || {}), ...extra, plannerV2: { mode: m, ...(options.plannerV2Team ? { team: true } : {}), ...info } } });
  if (m === 'shadow') return { served: 'current', reason: 'shadow', result: withInfo(base) };
  if (!v2?.ok) return { served: 'current', reason: 'v2-failed', result: withInfo(base) };
  if (!base.supported) return { served: 'current', reason: 'current-unsupported', result: withInfo(base) };
  const provider = options.accommodationProvider || null, usable = budgetUsdOf(query);
  const dropped = {}, over = [];
  const tours = [];
  for (const t of v2.order) {
    const r = toTour(t, { cities: v2.cities, query, accommodationProvider: provider, now: options.now || Date.now() });
    const reason = r.tour ? (r.tour.affordabilityStatus === 'within-protected-budget' ? null : 'over-protected-budget') : (r.reason || 'unmapped');
    // V2's own live-check order (1 = check first), kept as the tour's pool rank so every later step can sort on it.
    if (!reason) { r.tour.poolRank = tours.length + 1; r.tour.plannerV2.v2Rank = tours.length + 1; tours.push(r.tour); continue; }
    const k = String(reason).split(':')[0]; dropped[k] = (dropped[k] || 0) + 1;
    if (r.tour && over.length < 3) over.push({ route: t.cities.join('>'), v2PlanningUsd: t.planningUsd, tourTotalUsd: Math.round(Number(r.tour.estimatedTotalUsd) || 0),
      flightsUsd: Math.round(Number(r.tour.totalFlightEstimateUsd) || 0), hotelsUsd: Math.round(Number(r.tour.totalHotelEstimateUsd) || 0), usableUsd: Math.round(Number(r.tour.usableTripBudgetUsd) || usable * 0.9) });
  }
  const mapping = { order: v2.order.length, tours: tours.length, dropped, ...(over.length ? { overExamples: over } : {}) };
  if (!tours.length) {
    const result = withGuidance(withInfo(base, { plannerV2Fallback: 'no-v2-tour' }), v2);
    return { served: 'current', reason: v2.order.length ? 'no-v2-tour' : 'v2-empty', mapping, result };
  }
  const key = t => (t?.stops || []).map(s => String(s.cityId || s.city || '').toLowerCase()).join('>') + '@' + (t?.legs?.[0]?.departureDate || '');
  const seen = new Set(tours.map(key));
  const pool = [...tours, ...(base.pool || base.tours || []).filter(t => !seen.has(key(t)))];
  return { served: 'v2', reason: null, mapping, result: withInfo({ ...base, tours: tours.slice(0, 3), pool, roleCandidates: undefined, reason: null, plannerV2Served: true }) };
}

function budgetUsdOf(query) { try { return legacy._internal.normalizeBudgetUsd(query) || 0; } catch (_) { return 0; } }

// When neither engine has a trip, V2's budget guidance fills the page's existing "trips start at about ..." message
// (noTripMessage reads requested.suggestedMinimumBudgetUsd). It is an estimate, it never replaces a figure the current
// engine already gave, and nothing is offered from it.
function withGuidance(result, v2) {
  const g = v2?.fallback?.guidance;
  const empty = !(result.tours || []).length && !(result.pool || []).length;
  if (!g || !empty || !(g.minimumBudgetUsd > 0) || Number(result?.requested?.suggestedMinimumBudgetUsd) > 0) return result;
  return { ...result, requested: { ...(result.requested || {}), suggestedMinimumBudgetUsd: g.minimumBudgetUsd, suggestedMinimumBudgetSource: 'planner-v2-estimate' } };
}

module.exports = { search, runV2, plannerQuery, summary, decide };
