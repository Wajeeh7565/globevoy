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
// V2 reads the fare map, calendar, hotel prior and calibration. Optional SerpApi discovery starts in parallel
// with return and onward reads; the decision uses the independent quota-admission controls. Its deadline is PLANNER_V2_DEADLINE_MS (default 2,500 ms).
const opt = require('../fare-map/fare-map-optimizer');
const graph = require('../routing/global-route-graph');
const legacy = require('../routing/multicity-routes');
const store = require('../fare-map/fare-map-store');
const { createHotelPrior, priorProvider, flightSeasonality } = require('../pricing/hotel-prior');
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
const archiveRollout = require('./archive-rollout');
const fareCityCodes = require('../fare-map/fare-city-codes');
const { createRouteRetention, compactFeasible } = require('./route-retention');
const scheduleIntel = require('../schedules/schedule-intelligence');
const gatewayConnectivity = require('../schedules/gateway-connectivity-interface');
const I = opt._internal, DAY = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const flagOn = (env, name) => String(env?.[name] || '').trim().toLowerCase() === 'on';

// GV-V54 Phase 2: region-diversified onward city selection for DynamoDB fare reads.
// Prevents the 24 cheapest-reached reads from all going to domestic/origin-region cities on international budgets.
function selectOnwardCities(coverageList, { limit, originFamily, internationalBudget, familyOf, scheduleIndex, originCode, travelMonths = [], catalogueAdapter, now }) {
  if (limit <= 0) return [];
  const all = coverageList.map(x => x.to);
  if (!internationalBudget || !originFamily) return all.slice(0, limit);
  const domesticCap = Math.max(4, Math.floor(limit * 0.4));
  const byFamily = new Map();
  for (const code of all) {
    const fam = familyOf(code) || 'other';
    if (!byFamily.has(fam)) byFamily.set(fam, []);
    byFamily.get(fam).push(code);
  }
  // Within each non-origin family, gently prefer cities with covered schedule connectivity while preserving price order.
  if (scheduleIndex?.coverage?.size) {
    const strength = new Map();
    for (const month of travelMonths) {
      const coverage = gatewayConnectivity.classifyGroup1Gateways({ originCode, travelMonth: month,
        scheduleIndex, catalogueAdapter, now, maxResults: 100 });
      for (const row of coverage.gateways) strength.set(row.gatewayCode, Math.max(strength.get(row.gatewayCode) || 0, row.gatewayScore));
    }
    for (const [fam, list] of byFamily) {
      if (fam === originFamily) continue;
      list.sort((a, b) => travelMonths.length ? (strength.get(b) || 0) - (strength.get(a) || 0)
        : Number(scheduleIndex.coverage.has(b)) - Number(scheduleIndex.coverage.has(a)));
    }
  }
  const picked = [], pickedSet = new Set();
  let domesticCount = 0;
  // Round-robin across non-origin families first so Europe, Asia, LatAm etc. all get onward reads.
  const abroadFamilies = [...byFamily.keys()].filter(f => f !== originFamily);
  let progressed = true;
  while (picked.length < limit && progressed) {
    progressed = false;
    for (const fam of abroadFamilies) {
      if (picked.length >= limit) break;
      const next = byFamily.get(fam).shift();
      if (next && !pickedSet.has(next)) { picked.push(next); pickedSet.add(next); progressed = true; }
    }
    const domList = byFamily.get(originFamily);
    if (picked.length < limit && domList?.length && domesticCount < domesticCap) {
      const next = domList.shift();
      if (next && !pickedSet.has(next)) { picked.push(next); pickedSet.add(next); domesticCount++; progressed = true; }
    }
  }
  // Fill any remaining slots with untouched cheapest cities.
  for (const code of all) {
    if (picked.length >= limit) break;
    if (!pickedSet.has(code)) { picked.push(code); pickedSet.add(code); }
  }
  return picked;
}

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

function settledRows(source) {
  let ready = source instanceof Map ? source : null;
  if (source && !ready) Promise.resolve(source).then(result => { ready = result; }, () => {});
  return () => {
    const rows = ready;
    ready = null;
    return rows instanceof Map ? rows : null;
  };
}

function exactAirOwners(cities) {
  const owners = new Map();
  for (const city of cities.values()) {
    const registry = city.row.unifiedRegistry;
    if (registry?.destination?.requiresGatewayTransfer ||
        registry?.destination?.eligible !== true) continue;
    for (const code of new Set(registry.origin?.airportCodes || [])) {
      owners.set(code, owners.has(code) ? null : city.code);
    }
  }
  return owners;
}

function discoveryRegion(family) {
  if (family === 'canada' || family === 'united-states' || family === 'mexico' || family === 'central-america') return 'north-america';
  if (family === 'middle-east' || family?.endsWith('-asia')) return 'asia';
  if (family === 'south-pacific') return 'oceania';
  return family;
}

async function loadBook({ query, options, env, originCode, originFamily = null, budgetUsd = 0, homeCodes, dates, minDays, maxDays, nowMs, deadlineAt, plannerDeadlineAt = deadlineAt, familyOf = () => null, fareIds = null, scheduleIndex = null, physicalOrigin = null, cities = new Map(), catalogueAdapter }) {
  // GV-REC-V2-V50 (FARE_MAP_METRO_FARE_IDENTITY=on): city-code fares (YMQ) count for the market (YUL); fare-city-codes.js.
  const book = createFareBook({ nowMs, home: originCode, alias: c => (homeCodes.has(c) ? originCode : fareIds ? fareIds.market(c) : c) });
  const read = options.readRoutes || ((o, m) => store.readRoutesFrom(o, m, { env, dynamo: options.dynamo, maxPages: 2, limit: 1000, nowMs, includeDated: true }));
  const last = iso(Date.parse(dates.at(-1)) + maxDays * DAY), months = [];
  for (let d = dates[0].slice(0, 7); d <= last.slice(0, 7); d = iso(Date.parse(d + '-01') + 32 * DAY).slice(0, 7)) months.push(d);
  const reads = { partitions: 0, failed: 0 }, timed = p => Promise.race([p, new Promise(r => setTimeout(() => r(null), Math.max(0, deadlineAt - Date.now())).unref?.())]);
  const fareIdentity = fareIds ? { markets: fareIds.toMarket.size } : null; if (fareIdentity) reads.fareIdentity = fareIdentity;
  const expand = codes => fareIds ? [...new Set(codes.flatMap(c => [c, ...fareIds.aliases(c)]))] : codes;
  const readAll = async codes => { const jobs = expand(codes).flatMap(c => months.map(m => timed(Promise.resolve(read(c, m)).catch(() => { reads.failed++; return []; })).then(rows => { reads.partitions++; book.addRows(fareIds ? fareCityCodes.normalizeRows(rows || [], fareIds, fareIdentity) : rows || []); })));
    await Promise.all(jobs); };
  const takeIncumbentRows = settledRows(options.calendarDiscoveryRows || options.discoveryRows);
  const addIncumbentRows = () => takeIncumbentRows()?.forEach(rows => book.addRows(rows));
  addIncumbentRows();
  if (options.calendarMatrix) book.addCalendar(options.calendarMatrix);
  await readAll([originCode]);
  addIncumbentRows();
  const controller = new AbortController();
  const owners = options.startSerpDiscovery ? exactAirOwners(cities) : new Map();
  const stillUseful = Math.max(0, plannerDeadlineAt - Date.now() - 200);
  const coverage = {};
  for (const row of book.coverage(originCode)) {
    const region = discoveryRegion(familyOf(row.to));
    if (region && dates.some(date => book.lookup(originCode, row.to, date)?.kind === 'cached-exact')) {
      coverage[region] = (coverage[region] || 0) + 1;
    }
  }
  let partialSerpRows;
  const takeSerpRows = settledRows(options.startSerpDiscovery && physicalOrigin && stillUseful > 0 &&
    options.startSerpDiscovery({
      originCode, physicalOrigin, budgetUsd, remainingMs: stillUseful, signal: controller.signal,
      departureDates: dates, minDays, maxDays, onRows: rows => { partialSerpRows = rows; },
      eligibleAirport: code => Boolean(owners.get(code)),
      state: { minRemainingMs: 600, ...options.serpapiState, coverage },
      verification: { remainingMs: () => Math.max(0, plannerDeadlineAt - Date.now() - 200), deadlineAt: plannerDeadlineAt - 200 }
    }));
  const addSerpRows = () => {
    const rows = takeSerpRows() || partialSerpRows;
    if (!rows) return;
    for (const partition of rows.values()) book.addRows(partition.map(row => ({
      ...row, origin: row.origin === originCode ? originCode : owners.get(row.origin),
      destination: row.destination === originCode ? originCode : owners.get(row.destination)
    })).filter(row => months.includes(row.month)));
  };
  // Onward and return legs: bounded by PLANNER_V2_CITY_READS (default 24).
  // With PLANNER_V2_DIVERSE_READS=on or PLANNER_V2_QUALITY_V54=on, stratify across region families on international budgets.
  const cityReadLimit = num(env.PLANNER_V2_CITY_READS, 24, 0, 120);
  const diverseReads = flagOn(env, 'PLANNER_V2_DIVERSE_READS') || flagOn(env, 'PLANNER_V2_QUALITY_V54') || !!options.diverseReads;
  const next = diverseReads
    ? selectOnwardCities(book.coverage(originCode), { limit: cityReadLimit, originFamily, internationalBudget: budgetUsd >= 1400, familyOf, scheduleIndex, originCode: physicalOrigin || originCode, travelMonths: months, catalogueAdapter, now: nowMs })
    : book.coverage(originCode).slice(0, cityReadLimit).map(x => x.to);
  if (diverseReads) reads.diverseOnwardCities = next.length;
  if (Date.now() < deadlineAt) await readAll(next);
  // GV-REC-V2-DATEPASS (PLANNER_V2_DATE_PASS=on; default off): the fare collector's free date pass (Travelpayouts
  // month-matrix rows, D# partitions) gives daily, directional prices with stops and duration for each city's cheapest
  // routes. The 24 fare-map city reads above are unchanged; they go to the cheapest-reached cities, which from Toronto
  // are all North American, so V2 had no European intercity legs. The date pass is read, in its own small budget, for
  // the European cities the origin reaches (cheapest first: their intercity legs are the multi-city gap), then the
  // origin itself (more departure dates), then the other cities already read. Bounded by PLANNER_V2_DATE_PASS_READS
  // partition reads (default 24, one Query of at most 250 items each) and
  // the same deadline. Rows keep their own source, freshness and direction (fare-book, travelpayouts-date-pass).
  const datePass = { on: String(env.PLANNER_V2_DATE_PASS || '').trim().toLowerCase() === 'on' || !!options.readDatePass, partitions: 0, failed: 0, rows: 0, cities: 0, european: 0 };
  if (datePass.on && Date.now() < deadlineAt) {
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
  addIncumbentRows();
  // Only settled rows enter this search. Pending discovery never holds the incumbent plan open.
  addSerpRows();
  controller.abort();
  reads.datePass = datePass;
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
  const { budgetHardeningOn, torontoPolicy } = require('../live-fares/verification-session');
  const boundedThird = budgetHardeningOn(env, options.plannerV2Team || (options.publicV2 && !options.nuiteeV1Cohort)) &&
    torontoPolicy(query, origin, env, true);
  if (boundedThird) pq.opts.thirdCityWidth = 4;
  const cat = catalogue({ exclude: [...homeCodes], wanted: wantedThemes(query), env, includePromoted: options.includePromoted, promotedRows: options.promotedRows });
  const promotedDestinations = cat.filter(c => c.row?.expansionCandidate === true).length;
  const cities = new Map(cat.map(c => [c.code, c]));
  const fareIds = fareCityCodes.resolver(cat.map(c => c.row), I.code, env, [...homeCodes], 'v2');
  const schedEligible = !!options.plannerV2Team || options.scheduleAllowOfflineTest === true ||
    flagOn(env, 'SCHEDULE_WORLDWIDE_ADVISORY_V56');
  const scheduleMode = schedEligible ? scheduleIntel.prescreenMode(env) : 'off';
  const publicIntelligence = options.publicV2 && !options.nuiteeV1Cohort;
  const gatewayOn = publicIntelligence && gatewayConnectivity.gatewayDiscoveryMode(env) === 'on';
  const c2On = publicIntelligence && require('../schedules/c2-catalogue-translator').c2CatalogueOverlayMode(env) === 'on';
  const received = (scheduleMode !== 'off' || gatewayOn || c2On || options.destinationCatalogueAdapter)
    ? gatewayConnectivity.receiveRecommendationEvidence({
      env, now: nowMs, scheduleDataset: options.scheduleDataset, scheduleIndex: options.scheduleIndex,
      catalogueAdapter: options.destinationCatalogueAdapter, c2Overlay: options.c2Overlay,
      includeSchedule: scheduleMode !== 'off' || gatewayOn, allowExpansionPreview: Boolean(options.plannerV2Team)
    }) : null;
  const scheduleIndex = scheduleMode !== 'off' ? received?.scheduleIndex : null;
  const catalogueAdapter = received?.catalogueAdapter;
  const v55Quality = flagOn(env, 'PLANNER_V2_QUALITY_V55') || !!options.v55Quality;
  const v54Quality = v55Quality || flagOn(env, 'PLANNER_V2_QUALITY_V54') || !!options.v54Quality;
  const v55HotelCal = v55Quality || flagOn(env, 'PLANNER_V2_HOTEL_CALIBRATION_V55') || !!options.v55HotelCalibration;
  const originFamily = originRow ? I.regionFamily?.(originRow) || null : null;
  const { book, reads } = await loadBook({ query, options, env, originCode, originFamily, budgetUsd: pq.budgetUsd, homeCodes, dates: pq.dates, minDays: pq.opts.minDays, maxDays: pq.opts.maxDays, nowMs, plannerDeadlineAt: deadlineAt, deadlineAt: t0 + (deadlineAt - t0) * 0.5,
    familyOf: c => cities.get(c)?.family || null, fareIds, cities,
    physicalOrigin: homeCodes.has(origin.airportCode) && (originRow?.unifiedRegistry?.origin?.airportCodes || []).includes(origin.airportCode) ? origin.airportCode : null,
    scheduleIndex: scheduleMode === 'on' ? scheduleIndex : null, catalogueAdapter });
  const tLoad = Date.now() - t0;
  const seasonCache = new Map();
  const calSeasonality = v55HotelCal && options.calendarMatrix
    ? (code, mm) => {
        if (!seasonCache.has(code)) seasonCache.set(code, flightSeasonality(options.calendarMatrix, code, [...homeCodes]));
        return seasonCache.get(code)?.get(mm) ?? null;
      }
    : undefined;
  const hotelPrior = options.hotelPrior || createHotelPrior({
    baseNightly: c => graph._internal.nightlyUsd(c.row),
    ...(v55HotelCal ? { v55Calibration: true, ...(calSeasonality ? { seasonality: calSeasonality } : {}), ...(options.hotelCalibrationRatios ? { calibrationRatios: options.hotelCalibrationRatios } : {}) } : {})
  });
  const minTier = query.hotelMinStars >= 4 ? 'comfort' : query.hotelMinStars >= 3 ? 'standard' : (env.PLANNER_V2_MIN_TIER || 'standard');
  const calibration = options.calibration || flightCalibration.fromSetting(env.PLANNER_V2_FLIGHT_CALIBRATION);
  // GV-REC-V2-FIX-4: the final itinerary guard's rules, applied in the search (stay lengths) and to complete trips.
  // PLANNER_V2_GUARD_FEASIBILITY=off restores the V46 behaviour (benchmarks only).
  const feas = feasibility.createFeasibility({ originCode, originRow, cities, enabled: options.guardFeasibility ?? feasibility.enabledFor(env),
    assumedLongHaulStops: feasibility.assumedStopsFor(env), ...(options.feasibilityOptions || {}) });
  const make = (over = {}) => buildInstance({ origin: over.origin || originCode, dates: pq.dates, fareBook: book, catalogue: cat, hotelPrior, calibration,
    query, nowMs, minTier: over.minTier || minTier, allowDorm: !!over.allowDorm, stayRule: over.origin && over.origin !== originCode ? null : feas.stayRule });
  // Windows longer than two weeks: the first departure is limited to the 4 cheapest dates per city and month.
  const run = (q, o = {}, over = {}) => plannerSearch(make(over), { budgetUsd: over.budgetUsd || pq.budgetUsd }, { ...pq.opts, ...o, deadlineMs: Math.max(100, deadlineAt - Date.now() - 200),
    datesPerMonth: pq.dates.length > 14 ? 4 : 0 });
  const rollout = archiveRollout.archiveMode(env, options.plannerV2Team, mode(env));
  const retained = rollout ? createRouteRetention({ exactCities: pq.exactCities }) : null;
  const tS = Date.now(), result = run(query, retained ? { retainComplete: retained.add } : {}); const tSearch = Date.now() - tS;
  if (pq.exactCities) result.all = result.all.filter(t => t.cities.length === pq.exactCities);
  const coverage = book.coverage(originCode).length;
  // options.fallback === false: no alternatives explored (benchmark engines without the intelligent fallback); the cause
  // of a shortfall is still diagnosed.
  const fb = options.fallback === false ? { diagnosis: fallback.diagnose(result, { coverage, providerFailure: !!options.providerFailure, quotaExhausted: !!options.quotaExhausted }), automatic: [], approval: [], limiting: [], guidance: null } : fallback.explore({ query, result, run, opts: { ...pq.opts, minTier, limitShare: 0.9, budgetUsd: pq.budgetUsd }, coverage, providerFailure: !!options.providerFailure,
    quotaExhausted: !!options.quotaExhausted, deadlineAt: deadlineAt - 100 });
  const tFallback = Date.now() - tS - tSearch;
  // Within the limit, then the guard as the live check will apply it (FIX-4): a trip it would reject is never offered.
  const within = [...result.all.filter(t => t.planningUsd <= result.limitUsd), ...fb.automatic];
  const fitsGuard = (t, track = true) => {
    const c = feas.check(t, track);
    if (c.skipped) return true;
    t.feasibility = { nights: c.nights, offsets: c.offsets };
    if (!c.ok) t.guardReasons = c.reasons;
    return c.ok;
  };
  const baseline = within.filter(t => fitsGuard(t));
  const intelligence = gatewayOn || c2On ? gatewayConnectivity.recommendationIntelligence({
    env, originCode: origin.airportCode || originCode, interests: wantedThemes(query), now: nowMs, evidence: received
  }) : null;
  const ranker = createRanker();
  const ctx = { limitUsd: result.limitUsd, originCountry: String(originRow?.unifiedRegistry?.countryCode || '').toUpperCase() || null,
    originPos: originRow ? { latitude: originRow.unifiedRegistry.latitude, longitude: originRow.unifiedRegistry.longitude } : null, cities, party: make().party,
    targetBand: v54Quality ? (env.FARE_MAP_TARGET_BAND || null) : null, v54Quality, v55Quality, scheduleIndex, scheduleMode,
    now: nowMs, intelligence };
  const hotelPrefetch = String(env.PLANNER_V2_HOTEL_PREFETCH || '').trim().toLowerCase() === 'on';
  const maxSends = num(env.PLANNER_V2_MAX_SENDS, 20, 4, 60);
  function planPool(fits) {
    const ranked = ranker.rank(fits, ctx, { topN: 12 });
    // Keep one date per destination set in the live-check order. The other dates stay in ranked.
    const seen = new Set();
    const distinct = ranked.filter(t => {
      const key = [...t.cities].sort().join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const { order, model, sends, flightSends } = verificationPlanner.plan(distinct, { maxChecks: 8, maxSends,
      similarity: ranker.similarity, ctx, hotelPrefetch, ignavEfficient: v54Quality, multiCityEvidence: v55Quality });
    return { ranked, order, verification: { model, sends, flightSends } };
  }
  const incumbent = planPool(baseline);
  const archive = rollout && archiveRollout.trial({ mode: rollout, baseline, baselinePlan: incumbent, limitUsd: result.limitUsd, baselineSends: incumbent.verification.sends,
    baselineTruncated: result.scope.truncated,
    remainingMs: deadlineAt - Date.now() - 200, run() {
      const found = retained.trips().filter(t => t.planningUsd <= result.limitUsd && fitsGuard(t, false));
      const all = compactFeasible(baseline, found, cities, wantedThemes(query));
      return { scope: result.scope, all, plan: planPool(all) };
    } });
  const { ranked, order, verification } = archive?.candidate?.plan || incumbent;
  // GV-V54 Phase 3: advisory schedule prescreen summary (shadow and on; absent when off).
  let schedulePrescreen = null;
  if (scheduleMode !== 'off') {
    const counts = { mode: scheduleMode, loaded: !!scheduleIndex, screened: order.length, practical: 0, caution: 0, impractical: 0, unknown: 0, multiCarrierLegs: 0, overnightLegs: 0 };
    if (scheduleIndex) {
      for (const t of order) {
        const s = scheduleIntel.screenItinerary((t.legs || []).map(l => ({ from: l.from, to: l.to, date: l.date, shortTrip: (t.days || 0) <= 5 })), scheduleIndex, { now: nowMs });
        counts[s.status] = (counts[s.status] || 0) + 1;
        counts.multiCarrierLegs += s.multiCarrierLegs;
        counts.overnightLegs += s.overnightLegs;
      }
    }
    schedulePrescreen = counts;
  }
  // Offline comparison receives the guarded pool and loaded priors before presentation truncation.
  options.observePlan?.({ fits: baseline, selectedFits: archive?.candidate?.all ?? baseline,
    ctx, feasibility: feas, instance: make(), query: pq });
  // Trip shapes the search found within the limit at the planner's confidence: count, best utility and cheapest planned
  // price per number of cities (GV-REC-V2: why V2 proposes mostly single-city trips), and how many cities had an onward leg.
  const shapes = {}; for (const t of archive?.candidate?.all || result.all) { const k = String(t.cities.length), s = shapes[k] || (shapes[k] = { found: 0, fits: 0, bestUtility: null, cheapestUsd: null });
    s.found++; if (t.planningUsd <= result.limitUsd) { s.fits++; if (feas.enabled && !t.guardReasons) s.guardOk = (s.guardOk || 0) + 1; } if (s.bestUtility == null || t.utility > s.bestUtility) s.bestUtility = t.utility;
    if (s.cheapestUsd == null || t.planningUsd < s.cheapestUsd) s.cheapestUsd = Math.round(t.planningUsd); }
  const onward = cat.filter(c => book.coverage(c.code).some(x => x.to !== originCode && cities.has(x.to))).length;
  return { ok: true, ms: Date.now() - t0, timings: { loadMs: tLoad, searchMs: tSearch, fallbackMs: tFallback }, ranked, order, verification, feasibility: feas.enabled ? { ...feas.stats } : { enabled: false }, scope: archive?.candidate?.scope || result.scope, shapes, onwardCities: onward, limitUsd: result.limitUsd, fallback: fb, reads, coverage, fareBook: book.stats, cities, originCode,
    ...(promotedDestinations ? { promotedDestinations } : {}),
    ...(archive ? { archive: archive.diagnostics } : {}),
    ...(intelligence ? { destinationIntelligence: { c2: intelligence.c2Applied, gatewaySchedule: intelligence.scheduleLoaded,
      scheduleRoutes: received?.scheduleIndex?.routes?.size || 0, usage: { ...intelligence.stats } } } : {}),
    ...(schedulePrescreen ? { schedulePrescreen } : {}),
    ...(typeof hotelPrior?.stats === 'function' ? { hotelEvidence: hotelPrior.stats() } : {}),
    calibration: calibration ? (calibration.kind === 'setting' ? { kind: 'setting', sources: calibration.sources } : { kind: 'fitted' }) : null };
}

function summary(v2) {
  if (!v2?.ok) return { ok: false, reason: v2?.reason || v2?.error || 'no-result' };
  return { ok: true, ms: v2.ms, timings: v2.timings, optimality: v2.scope.optimality, truncated: v2.scope.truncated, destinations: v2.scope.destinations, admissible: v2.scope.admissible,
    searchedCities: v2.scope.searchedCities, ranked: v2.ranked.length, toVerify: v2.order.length, cause: v2.fallback.diagnosis.cause, guidance: v2.fallback.guidance,
    calibration: v2.calibration || null, fareBook: v2.fareBook || null, shapes: v2.shapes || null, onwardCities: v2.onwardCities ?? null,
    verification: v2.verification || null, feasibility: v2.feasibility || null,
    ...(v2.promotedDestinations ? { promotedDestinations: v2.promotedDestinations } : {}),
    ...(v2.archive ? { archive: v2.archive } : {}),
    ...(v2.destinationIntelligence ? { destinationIntelligence: v2.destinationIntelligence } : {}),
    ...(v2.schedulePrescreen ? { schedulePrescreen: v2.schedulePrescreen } : {}),
    ...(v2.hotelEvidence ? { hotelEvidence: v2.hotelEvidence } : {}),
    planned: v2.order.slice(0, 8).map(t => ({ route: t.cities.join('>'), start: t.start, days: t.days, nights: t.stays.map(x => x.nights), p50Usd: t.p50Usd, planningUsd: t.planningUsd, pWithinLimit: t.pWithinLimit, rankingScore: t.ranking?.score ?? null })),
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

module.exports = { search, runV2, plannerQuery, summary, decide, _internal: { selectOnwardCities } };
