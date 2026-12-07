'use strict';

const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');

// Load the repo's non-secret eligibility settings before the city modules snapshot them.
const { settings } = require('../../backend/config/lambda-settings.json');
for (const [key, value] of Object.entries(settings)) if (key.startsWith('ENABLE_')) process.env[key] = value;

const { runV2, plannerQuery } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { plan } = require('../../backend/services/domain/planner-v2/verification-planner');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { preferredAirport } = require('../../backend/services/domain/routing/global-route-graph')._internal;
const { cityAccommodation } = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
const { matrixFromJSON } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows } = require('../../backend/services/domain/calendar/calendar-collector');
const { interestProfile } = require('../../backend/services/domain/flight-intelligence/experience');
const { assess, key } = require('../../backend/services/domain/flight-intelligence/experience-options');
const { addBriefEvidence, contextMetrics, recommend, selectPortfolio } = require('../../backend/services/domain/flight-intelligence/brief-options');
const { _internal: { addDays, daysBetween } } = require('../../backend/services/domain/planner-v2/planner-core');
const { loadCohort } = require('./v50-offline.cjs');
const facts = require('./flight-intelligence/v51-interest.cjs');
const trialHistory = require('./flight-intelligence/v52-historical-outcomes.cjs');

const cases = [
  { budget: 700, month: '2027-01', nights: 4, adults: 1, interests: ['food', 'culture'] },
  { budget: 1000, month: '2027-02', nights: 4, adults: 1, interests: ['food', 'culture'] },
  { budget: 1500, month: '2027-01', adults: 1, interests: ['food', 'culture'] },
  { budget: 2000, month: '2027-02', nights: 5, adults: 2, interests: ['nature', 'culture'] },
  { budget: 2500, month: '2027-01', adults: 1, interests: ['history', 'culture'], regions: ['Europe'] },
  { budget: 3000, month: '2027-02', nights: 7, adults: 1, interests: ['nature', 'adventure'] },
  { budget: 4000, month: '2027-01', nights: 10, adults: 1, interests: ['history', 'culture'], regions: ['Europe'], minCountries: 2 },
  { budget: 5000, month: '2027-01', adults: 1, interests: ['food', 'history'], regions: ['Europe'] },
  { budget: 2500, departureDate: '2027-01-12', returnDate: '2027-01-19', adults: 1, interests: ['food', 'culture'] },
  { budget: 5000, adults: 2, nights: 9, interests: ['nature', 'adventure'], regions: ['North America'] },
];
const env = { PLANNER_V2: 'on', PLANNER_V2_HOTEL_PREFETCH: 'on', PLANNER_V2_DEADLINE_MS: '4000',
  PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35', PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'on',
  FARE_MAP_METRO_FARE_IDENTITY: 'v2', FARE_MAP_AGODA_CITY_KEYS: 'on', ROUTE_AIRPORT_CORRECTIONS: 'on' };
const home = 'YTO', cap = 20, maxChecks = 8, minimumProbability = 0.8;
const ranker = createRanker();
const setOf = t => [...t.cities].sort().join('|');
const marketsOf = ts => new Set(ts.flatMap(t => t.cities));
const counts = (items, by) => items.reduce((t, row) => {
  const k = by(row);
  t[k] = (t[k] ?? 0) + 1;
  return t;
}, {});
const hash = data => createHash('sha256').update(data).digest('hex');
const parse = data => JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
const dateRange = (first, end) => Array.from({ length: Math.max(0, daysBetween(first, end) + 1) }, (_, i) => addDays(first, i));

function calendarCohort(path, cutoff) {
  const bytes = readFileSync(path);
  const raw = parse(bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes);
  const matrix = matrixFromJSON({ cells: raw.cells.filter(c => Date.parse(c.observedAt) <= cutoff && c.observedAtKnown !== false) });
  return { cutoff, matrix, sha256: hash(bytes), source: 'ignav-calendar', dateCells: matrix.size(), maps: new Map() };
}

function discovery(cohort, query) {
  if (!cohort.matrix) return null;
  const pq = plannerQuery(query, { nowMs: cohort.cutoff, env });
  const last = addDays(pq.dates.at(-1), pq.opts.maxDays);
  const months = [...new Set(dateRange(pq.dates[0], last).map(d => d.slice(0, 7)))];
  const id = months.join();
  if (!cohort.maps.has(id)) {
    const rows = calendarRows(cohort.matrix, [], months, cohort.cutoff);
    // A calendar request's connection cap never attests the actual number of stops.
    for (const [code, input] of rows) rows.set(code, input.filter(r => !r.stale).map(row => ({
      ...row, stops: cohort.matrix.lookup(row.origin, row.destination, row.departureDate)?.stops ?? null,
    })));
    cohort.maps.set(id, rows);
  }
  return cohort.maps.get(id);
}

const protectedTrip = (t, limit) => t.planningUsd <= limit && t.pWithinLimit >= minimumProbability;

function formatTour(t, fx) {
  if (!t) return null;
  return { cities: t.cities, start: t.start, end: t.end, modeledCad: Math.round(t.planningUsd * fx),
    pWithinProtectedLimit: t.pWithinLimit, stays: t.stays.map(s => ({ city: s.city, nights: s.nights, tier: s.tier })),
    sources: t.legs.map(l => ({ source: l.source, dateEstimated: l.dateEstimated, mirrored: l.mirrored, dated: l.date })),
    regions: t.briefFit.regions, coherent: t.briefFit.coherent, usefulHours: t.assessment.travel.usefulHours,
    usefulHoursBasis: t.assessment.travel.usefulTimeBasis, knownMinutes: t.briefFit.documentedTravel,
    connections: t.briefFit.connections, propertyQualityVerified: false,
    facts: t.assessment.interests.matches.flatMap(m => m.hits.flatMap(h => h.facts)), historicalVerification: null,
  };
}

function portfolio(ranked, order, pool, ctx) {
  const distinct = new Set(ranked.map(setOf));
  return { ...contextMetrics(order), rankedRows: ranked.length, distinctRankedSets: distinct.size,
    topRanked: ranked[0]?.cities ?? null, shortlist: order.map(t => t.cities),
    shortlistMarkets: [...marketsOf(order)].sort(), modeledMeanUsableHours: order.length ?
      order.reduce((n, t) => n + t.briefFit.usefulHours, 0) / order.length : null,
    marketExposures: counts(order.flatMap(t => t.cities), x => x),
    retainedMarkets: [...marketsOf(pool)].sort(), retainedTrips: pool.length,
    coherentRoutes: new Set(pool.filter(t => t.briefFit.coherent).map(t => t.cities.join('>'))).size,
    singleRoutes: new Set(pool.filter(t => t.cities.length === 1).map(t => t.cities.join('>'))).size,
    multiRoutes: new Set(pool.filter(t => t.cities.length > 1).map(t => t.cities.join('>'))).size,
    budgetViolations: [...pool, ...order].filter(t => !protectedTrip(t, ctx.limitUsd)).length };
}

function sampledDates(model, code) {
  const { instance, query, searchScope } = model;
  const last = addDays(query.dates.at(-1), query.opts.maxDays);
  const out = query.dates.filter(d => instance.book.lookup(home, code, d)?.dateEstimated === false);
  const back = dateRange(query.dates[0], last).filter(d => instance.book.lookup(code, home, d)?.dateEstimated === false);
  const city = instance.cities.get(code);
  let pairs = 0, guardPairs = 0, startsInSearch = 0, staySupported = 0;
  const selected = new Set(searchScope.startDates?.(code) ?? out);
  for (const d of out) for (const r of back) {
    const n = daysBetween(d, r);
    if (n < query.opts.minDays || n > query.opts.maxDays || n < city.minNights || n > city.maxNights) continue;
    pairs++;
    const stay = instance.stay(code, d, n);
    if (stay) staySupported++;
    if (selected.has(d)) startsInSearch++;
    if (!model.feasibility.stayRule || n >= model.feasibility.stayRule.minNights(
      home, code, home, instance.fare(home, code, d), instance.fare(code, home, r), d, r)) guardPairs++;
  }
  return { outboundDates: out.length, returnDates: back.length, compatibleModeledDirectPairs: pairs,
    compatiblePairsOnSelectedDepartures: startsInSearch, compatibleDirectPairsPassingStayRule: guardPairs, pairsWithModeledStay: staySupported };
}

function stages(model, protectedCompletions, pool, ranked, shortlist, corrected, regionRanked, calendarOnly) {
  const { instance, searchScope, ctx, beforeGuard } = model;
  const rankedCities = new Map(searchScope.orderedCities.map((c, i) => [c, i + 1]));
  const retained = marketsOf(pool), preGuard = marketsOf(beforeGuard), rankedMarkets = marketsOf(ranked);
  const briefMarkets = marketsOf(pool.filter(t => t.briefFit.coherent && t.briefFit.geographyOk && t.briefFit.documentedThemes.length));
  const originalShortlist = marketsOf(shortlist), distinctRanked = marketsOf(regionRanked), correctedShortlist = marketsOf(corrected);
  const outCoverage = new Set(instance.book.coverage(home).map(r => r.to));
  const diagnostics = {};
  for (const [code, c] of instance.cities) {
    const bound = searchScope.bounds.get(code);
    const position = rankedCities.get(code) ?? null;
    const returnLoaded = instance.book.coverage(code).some(r => r.to === home);
    const dates = calendarOnly ? sampledDates(model, code) : null;
    const attempted = position !== null && position <= searchScope.stagedThrough;
    const first = !outCoverage.has(code) && !retained.has(code) && !protectedCompletions.has(code) ? 'outbound-fare-not-loaded' :
      !returnLoaded && !retained.has(code) && !protectedCompletions.has(code) ? 'return-fare-not-loaded' :
      dates && !dates.compatibleModeledDirectPairs && !retained.has(code) && !protectedCompletions.has(code) ? 'compatible-direct-dates-not-observed' :
      !Number.isFinite(bound.stayMin) ? 'accommodation-model-unavailable' :
      !Number.isFinite(bound.lb) ? 'candidate-directional-bound-incomplete' :
      position === null ? 'budget-lower-bound' :
      !attempted ? 'candidate-outside-expanded-stages' :
      !protectedCompletions.has(code) && !retained.has(code) ? 'protected-completion-not-observed' :
      !retained.has(code) && !preGuard.has(code) ? 'tour-retention' :
      !retained.has(code) ? 'protected-pool-or-final-stay-guard' :
      !rankedMarkets.has(code) ? 'ranking-top-twelve' :
      !originalShortlist.has(code) ? 'verification-selection' : 'verification-outcome-unobserved';
    diagnostics[code] = { firstObservedStop: first, outboundLoaded: outCoverage.has(code), returnLoaded,
      dates, modeledStay: Number.isFinite(bound.stayMin), qualifiedProperties: cityAccommodation(c.row)?.good3to4Stars ?? null,
      candidateOrdinal: position, candidateAttempted: attempted, rawLowerBoundUsd: Number.isFinite(bound.lb) ? +bound.lb.toFixed(2) : null,
      protectedCompletionObserved: protectedCompletions.has(code), retainedBeforeGuard: preGuard.has(code),
      retained: retained.has(code), documentedBriefFit: briefMarkets.has(code), ranked: rankedMarkets.has(code),
      rankedDistinct: distinctRanked.has(code), shortlisted: originalShortlist.has(code), shortlistedV52: correctedShortlist.has(code),
      historicVerification: null, finalDisplay: 'unknown-without-request-level-verification' };
  }
  return diagnostics;
}

async function run(cohort, brief, trace = false) {
  const { interests, regions, minCountries, ...request } = brief;
  const query = { origin: 'Toronto (YYZ)', currency: 'CAD', themes: interests.join(','), ...request };
  const discoveryRows = discovery(cohort, query), completed = new Set();
  const start = performance.now();
  let model;
  const dataOptions = cohort.matrix ? { discoveryRows } : {
    readRoutes: (o, m) => cohort.monthly.get(o + '|' + m) ?? [],
    ...(cohort.dated.size ? { readDatePass: (o, m) => cohort.dated.get(o + '|' + m) ?? [] } : {}),
  };
  const result = await runV2(query, { now: cohort.cutoff, env, plannerV2Team: 'offline-team-replay',
    readRoutes: () => [], ...dataOptions, observePlan: x => { model = x; },
    ...(trace ? { observeStages: codes => codes.forEach(c => completed.add(c)) } : {}) });
  assert.ok(model && result.ok);
  const runtimeMs = +(performance.now() - start).toFixed(1);
  const { ctx, feasibility } = model;
  const cities = new Map([...ctx.cities].map(([code, c]) => [code, { ...c, hotelSupply: cityAccommodation(c.row) }]));
  const profiles = new Map([...cities].map(([code, c]) => [code, interestProfile(c, facts)]));
  const grade = t => addBriefEvidence(assess(t, { feasibility, cities, interests, profiles }), cities, brief);
  const protectedOnly = ts => ts.filter(t => protectedTrip(t, ctx.limitUsd));
  const pool = protectedOnly(model.selectedFits).map(grade);
  const before = protectedOnly(result.ranked).map(grade), prior = protectedOnly(result.order).map(grade);
  const distinct = ranker.rank(pool, ctx, { topN: 12, groupOf: setOf });
  const proposed = plan(distinct, { maxChecks, maxSends: cap, similarity: ranker.similarity, ctx, hotelPrefetch: true }).order;
  const originalMetrics = portfolio(before, prior, pool, ctx);
  const proposalMetrics = portfolio(distinct, proposed, pool, ctx);
  const anchor = [...prior].sort((a, b) => a.planningUsd - b.planningUsd)[0];
  // Treat coverage and operating safeguards as an offline promotion gate for a revised verification list.
  const checks = {
    broadenedMarkets: proposalMetrics.markets > originalMetrics.markets,
    sendsDoNotIncrease: proposalMetrics.sends <= originalMetrics.sends,
    checkCountPreserved: proposed.length >= prior.length,
    existingAffordableAnchorPreserved: !anchor || proposed.some(t => key(t) === key(anchor)),
    protectedShapesPreserved: prior.every(t => proposed.some(p => p.cities.length === t.cities.length)),
    concentrationDoesNotIncrease: proposalMetrics.gatewayHHI <= originalMetrics.gatewayHHI &&
      proposalMetrics.destinationHHI <= originalMetrics.destinationHHI + 1e-12,
    documentedRelevancePreserved: proposalMetrics.documentedTrips >= originalMetrics.documentedTrips &&
      proposalMetrics.documentedThemes >= originalMetrics.documentedThemes,
    expectedPassesPreserved: proposalMetrics.expectedPasses + 0.03 >= originalMetrics.expectedPasses,
  };
  const selected = Object.values(checks).every(Boolean) ? proposed : selectPortfolio(prior, distinct, ctx.limitUsd, cap);
  assert.ok(selected.length <= maxChecks && selected.every(t => protectedTrip(t, ctx.limitUsd)));
  const metrics = portfolio(distinct, selected, pool, ctx);
  assert.ok(metrics.sends <= originalMetrics.sends && metrics.budgetViolations === 0);
  const legacyBriefPool = brief.regions?.length ?
    pool.map(t => addBriefEvidence(t, cities, brief, { includeRegionFamily: false })) : pool;
  return { pool, legacyBriefPool, model, portfolio: { original: originalMetrics, proposal: proposalMetrics, corrected: metrics, promotionChecks: checks },
    markets: trace ? stages(model, completed, pool, before, prior, selected, distinct, !!cohort.matrix) : undefined,
    runtime: { searchAndLoadMs: runtimeMs, phases: result.timings, processPeakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
      archive: result.archive?.status ?? null, scope: result.scope, reads: result.reads, fareBook: result.fareBook,
      strictBudgetRejected: model.selectedFits.length - pool.length, actualProviderRequests: 0 } };
}

function identityAudit(handoff) {
  const cities = new Map(catalogue({ exclude: [home, 'YYZ', 'YTZ'] }).map(c => [c.code, c]));
  assert.equal(cities.size, handoff.markets.length, 'Eligibility differs from the post-collection handoff');
  assert.equal(new Set(handoff.markets.map(r => r.market)).size, cities.size, 'Duplicate handoff market');
  const codes = new Map();
  for (const [code, c] of cities) {
    for (const airport of c.row.unifiedRegistry.origin.airportCodes ?? []) {
      if (!codes.has(airport)) codes.set(airport, []);
      codes.get(airport).push(code);
    }
  }
  return handoff.markets.map(r => {
    const c = cities.get(r.market), reg = c?.row.unifiedRegistry;
    assert.equal(c?.cityId, r.cityId, 'Stable identity mismatch for ' + r.market);
    const airport = preferredAirport(c.row);
    const members = reg.origin.airportCodes ?? [];
    const added = r.torontoStatusV51 === 'twoWay' && r.torontoStatusCityCodes !== 'twoWay';
    const hotel = cityAccommodation(c.row);
    return { market: r.market, cityId: c.cityId, name: c.name, registryEligible: true,
      identity: { airport, fromHandoff: r.requestAirport, requestAirportMatches: airport === r.requestAirport,
        registryAirports: members, registryIncludesRequestAirport: members.includes(r.requestAirport),
        sharedRegistryAirportOwners: (codes.get(r.requestAirport) ?? []).filter(x => x !== r.market),
        providerCityCode: r.fareCityCode ?? null },
      coverage: { priorWithCityCodes: r.torontoStatusCityCodes, postCollection: r.torontoStatusV51, newlyBidirectional: added,
        calendar: r.calendarEvidenceV51, emptyPilotSearches: r.calendarEmptyInPilot, deferredSearches: r.calendarDeferred },
      accommodation: { qualifiedProperties: hotel?.good3to4Stars ?? null, modeledEvidenceOnly: true, liveRates: null,
        mapping: r.agodaSummary },
      geography: { latitude: c.latitude, longitude: c.longitude, timeZone: reg.timeZone ?? null },
      relevance: { region: reg.worldRegion ?? null, cluster: c.region, group: reg.group ?? null, modeledThemeScores: c.themes },
      verificationHistory: null, finalDisplay: null };
  });
}

function attachDiagnostics(row, runs) {
  const traced = runs.map(r => r.markets[row.market]);
  const any = key => traced.some(m => m[key]);
  const count = key => traced.filter(m => m[key]).length;
  const blockers = [];
  if (!row.identity.requestAirportMatches || !row.identity.registryIncludesRequestAirport) blockers.push('request-airport-identity-review');
  if (!any('outboundLoaded')) blockers.push('dated-outbound-not-loaded-in-tested-window');
  if (!any('returnLoaded')) blockers.push('dated-return-not-loaded-in-tested-window');
  if (!traced.some(m => m.dates.compatibleModeledDirectPairs)) blockers.push('no-modeled-direct-date-pair-observed');
  if (row.accommodation.qualifiedProperties == null) blockers.push('qualified-accommodation-evidence-missing');
  else if (row.accommodation.qualifiedProperties < 5) blockers.push('qualified-accommodation-supply-below-review-threshold');
  if (traced.some(m => m.firstObservedStop === 'budget-lower-bound')) blockers.push('budget-lower-bound-in-one-or-more-workloads');
  if (traced.some(m => m.dates.compatibleModeledDirectPairs > 0 && m.dates.compatiblePairsOnSelectedDepartures === 0)) blockers.push('compatible-direct-pairs-outside-date-cap');
  if (traced.some(m => m.protectedCompletionObserved && !m.retained)) blockers.push('protected-completion-lost-before-retained-pool');
  if (any('retained') && !any('documentedBriefFit')) blockers.push('no-retained-route-with-documented-brief-fit');
  if (any('retained') && !any('ranked')) blockers.push('retained-market-below-ranking-cut');
  if (any('ranked') && !any('shortlisted')) blockers.push('ranked-market-never-selected-for-verification');
  blockers.push('exact-product-and-live-verification-outcome-unobserved');
  return { ...row, blockers, workloadStageCounts: counts(traced, m => m.firstObservedStop),
    utilization: { expandedIn: count('candidateAttempted'), protectedCompletionIn: count('protectedCompletionObserved'),
      retainedIn: count('retained'), rankedIn: count('ranked'), shortlistedV51In: count('shortlisted'), shortlistedV52In: count('shortlistedV52') } };
}

async function main() {
  const [prefix, handoffPath, beforePath, afterPath, historyPath, ...historical] = process.argv.slice(2);
  assert.ok(afterPath, 'Usage: v52-pipeline.cjs <output prefix> <post-collection handoff> <before matrix> <after matrix> <v49 historical market metadata or -> [independent fare snapshots...]');
  globalThis.fetch = () => { throw new Error('Provider requests are prohibited in this offline replay'); };
  const handoffBytes = readFileSync(handoffPath), handoff = parse(handoffBytes), cutoff = Date.parse(handoff.builtAt);
  const historic = historyPath && historyPath !== '-' ? parse(readFileSync(historyPath)) : null;
  const historyMarkets = new Map((historic?.markets ?? []).filter(r => r.eligible).map(r => [r.cityId, r]));
  const identity = identityAudit(handoff).map(row => {
    const history = historyMarkets.get(row.cityId);
    return {
      ...row,
      earlierVerificationTrials: trialHistory.filter(t => t.cities.includes(row.market)),
      verificationHistory: history?.fares?.verified ?
        { source: historic.id, cutoff: historic.cutoff, fareEvidence: history.fares.verified.label } : null,
    };
  });
  const coverage = counts(identity, r => r.coverage.postCollection);
  const newRows = identity.filter(r => r.coverage.newlyBidirectional);
  assert.deepEqual(coverage, { twoWay: 293, outboundOnly: 21, none: 97, returnOnly: 1 });
  assert.equal(newRows.length, 90);
  const sources = [['pre-collection-calendar-only', calendarCohort(beforePath, cutoff)],
    ['post-collection-calendar-only', calendarCohort(afterPath, cutoff)],
    ...historical.map((path, i) => ['independent-historical-' + (i + 1), loadCohort(path)])];
  const benchmarks = [], beforeRuns = [], runs = [];
  for (const [name, cohort] of sources) {
    const tests = [];
    for (const brief of cases) {
      const trace = Boolean(cohort.matrix);
      const trial = await run(cohort, brief, trace);
      const flexibleCap = Math.round(brief.budget * 1.15);
      const flex = await run(cohort, { ...brief, budget: flexibleCap });
      const options = { limitUsd: trial.model.ctx.limitUsd, submittedUsd: trial.model.query.budgetUsd,
        flexiblePool: flex.pool, flexibleLimitUsd: flex.model.ctx.limitUsd };
      const original = recommend(trial.legacyBriefPool, { ...options, flexiblePool: flex.legacyBriefPool });
      const updated = recommend(trial.pool, { ...options, documentedUpgrades: true });
      const fx = brief.budget / options.submittedUsd;
      const pack = o => ({ ...Object.fromEntries(['savings', 'balanced', 'comfort', 'adventure'].map(k => [k, formatTour(o[k], fx)])),
        balancedAlreadySavings: o.balancedAlreadySavings, savingsComparisonOnly: o.savingsComparisonOnly,
        flexible: { comfort: formatTour(o.flexible.comfort, fx), adventure: formatTour(o.flexible.adventure, fx) },
        upgradeDiagnostics: o.diagnostics });
      tests.push({ brief, flexCapCad: flexibleCap, portfolio: trial.portfolio, runtime: trial.runtime,
        choices: { v51: pack(original), v52: pack(updated) } });
      if (trace) (name === 'post-collection-calendar-only' ? runs : beforeRuns).push({ brief, markets: trial.markets });
    }
    benchmarks.push({ name, asOf: new Date(cohort.cutoff).toISOString(), sha256: cohort.sha256, dateCells: cohort.dateCells ?? null, tests });
  }
  const rows = identity.map(row => attachDiagnostics(row, runs));
  const utilization = r => Object.fromEntries(Object.keys(r[0].utilization).map(k => [k, r.filter(x => x.utilization[k] > 0).length]));
  const aggregate = r => ({ markets: r.length, coverage: counts(r, row => row.coverage.postCollection),
    ever: utilization(r), blockers: counts(r.flatMap(row => row.blockers), x => x),
    firstObservedStages: counts(r.flatMap(row => Object.entries(row.workloadStageCounts).flatMap(([stage, n]) => Array(n).fill(stage))), x => x) });
  const evidence = { handoff: handoff.id, handoffSha256: hash(handoffBytes), monthlyCoverageAsOf: handoff.evidenceAsOf,
    postCollectionAsOf: handoff.builtAt, collection: handoff.v51.calendar, coverage, baseline: 'city-code-normalized V50 market statuses',
    replayScope: 'Same-cutoff calendar before and after for causal attribution. Counts-only monthly statuses are independent of priced feasibility. No dates or prices are borrowed between exports.',
    providerRequests: 0, historicalVerificationStatus: 'V46 and V47 trial outcomes are historical context. No request-level outcomes match these workload and fare-cohort keys.' };
  writeFileSync(prefix + '-Benchmarks.json', JSON.stringify({ evidence, benchmarks }, null, 2));
  writeFileSync(prefix + '-Pipeline.json', JSON.stringify({ evidence, aggregate: aggregate(rows), rows, workloads: runs }, null, 2));
  const newly = rows.filter(r => r.coverage.newlyBidirectional);
  const beforeNew = identity.filter(r => r.coverage.newlyBidirectional).map(row => attachDiagnostics(row, beforeRuns));
  const beforeByMarket = new Map(beforeNew.map(row => [row.market, row.utilization]));
  for (const row of newly) row.preCollectionUtilization = beforeByMarket.get(row.market);
  writeFileSync(prefix + '-New-90.json', JSON.stringify({ evidence, aggregate: aggregate(newly), preCollectionAggregate: aggregate(beforeNew), rows: newly }, null, 2));
}

if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
module.exports = { calendarCohort, discovery, identityAudit, run, cases };
