'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { loadCohort, scenario } = require('./v50-offline.cjs');
const { createNetwork, distanceKm } = require('../../backend/services/domain/flight-intelligence/network');
const { LONG } = require('../../backend/services/domain/routing/stay-burden');
const { addBriefEvidence, contextMetrics, recommend, selectPortfolio } = require('../../backend/services/domain/flight-intelligence/brief-options');
const { _internal: { cityAccommodation } } = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const facts = require('./flight-intelligence/v51-interest.cjs');
const winter = require('./flight-intelligence/winter-schedule.cjs');

const cases = [
  { budget: 1000, month: '2027-02', interests: ['food', 'culture'], adults: 1, nights: 4 },
  { budget: 1500, month: '2027-01', interests: ['food', 'culture'], adults: 1 },
  { budget: 2000, month: '2027-02', interests: ['nature', 'culture'], adults: 2, nights: 5 },
  { budget: 2500, month: '2027-01', interests: ['history', 'culture'], regions: ['Europe'], adults: 1 },
  { budget: 3000, month: '2027-02', interests: ['nature', 'adventure'], adults: 1, nights: 7 },
  { budget: 4000, month: '2027-01', interests: ['history', 'culture'], regions: ['Europe'], minCountries: 2, adults: 1, nights: 10 },
];

function tour(t, fx) {
  if (!t) return null;
  const a = t.assessment;
  return { cities: t.cities, start: t.start, end: t.end, nights: a.travel.nights,
    modeledCad: Math.round(t.planningUsd * fx), pWithinProtectedLimit: t.pWithinLimit, usefulHours: a.travel.usefulHours,
    scheduledMinutes: a.travel.scheduledMinutes, otherDocumentedMinutes: a.travel.observedOrScheduledMinutes,
    changes: a.travel.hotelChanges, connections: a.travel.connections, tiers: a.travel.modeledLodgingTiers,
    reviewedPropertyQuality: a.travel.reviewedPropertyQuality, connectionProtection: a.travel.return?.connectionProtection ?? null,
    interestScore: a.interests.score, basis: a.travel.usefulTimeBasis, fit: t.briefFit, factList: a.interests.matches.flatMap(m => m.hits.flatMap(h => h.facts)),
    lanes: t.lanes ?? ['price'], verified: false };
}

function summary(p, order, plan, toCad) {
  const c = contextMetrics(order);
  return { ...c, marketsReached: new Set(p.flatMap(t => t.cities)).size,
    orderedRoutes: new Set(p.map(t => t.cities.join('>'))).size,
    singleRoutes: new Set(p.filter(t => t.cities.length === 1).map(t => t.cities.join('>'))).size,
    multiRoutes: new Set(p.filter(t => t.cities.length > 1).map(t => t.cities.join('>'))).size,
    coherentRoutes: new Set(p.filter(t => t.briefFit.coherent).map(t => t.cities.join('>'))).size,
    coherentShortlist: order.filter(t => t.briefFit.coherent).length,
    briefEligiblePool: p.filter(t => t.briefFit.geographyOk && t.briefFit.coherent && t.briefFit.documentedThemes.length).length,
    knownHotelSupportMarkets: new Set(p.flatMap(t => t.cities.filter((c, i) => t.briefFit.qualifiedProperties[i] >= 5))).size,
    knownTiming: order.filter(t => t.briefFit.documentedTravel != null).length,
    modeledMeanUsefulHours: order.length ? order.reduce((n, t) => n + t.briefFit.usefulHours, 0) / order.length : null,
    floorCad: p.length ? Math.round(Math.min(...p.map(t => t.planningUsd)) * toCad) : null,
    marketsOnShortlist: [...new Set(order.flatMap(t => t.cities))].sort(), shortage: !p.length,
    reads: plan.reads, runtimeMs: plan.timing.baselineAndAssessmentMs, processPeakRssMiB: plan.timing.processPeakRssMiB };
}

async function replay(data, graph, request, archive, config, runtime) {
  let observed;
  const previous = Object.fromEntries(Object.keys(config).map(k => [k, process.env[k]]));
  Object.assign(process.env, config);
  try {
    const result = await scenario(data, graph, null, [request.budget, request.month, request.interests, request.nights], archive,
      { query: { adults: request.adults }, env: config, runtime, skipAgodaAblation: true, staticInterestEvidence: facts,
        regionalJourney(j, cities) {
          const km = distanceKm(cities.get(j.from) ?? {}, cities.get(j.to) ?? {});
          return km != null && km < LONG.km && j.minutes <= 240;
        }, observe: x => { observed = x; } });
    const cityData = new Map([...observed.cities].map(([c, city]) => [c, { ...city, hotelSupply: cityAccommodation(city.row) }]));
    const grade = t => addBriefEvidence(t, cityData, request);
    return { observed, result, base: observed.price.map(grade), combined: observed.hybrid.map(grade), incumbent: observed.incumbentOrder.map(grade),
      hybrid: observed.hybridOrder.map(grade) };
  } finally {
    for (const [k, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
  }
}

async function main() {
  const [snapshot, archiveCheckout, manifest, deployedCheckout] = process.argv.slice(2);
  if (!snapshot) throw new Error('Usage: node ops/planner-v2/v51-experience-replay.cjs <authorized fare snapshot> [combined checkout or -] [admission manifest or -] [instrumented deployed checkout or -]');
  globalThis.fetch = () => { throw new Error('Offline replay cannot make provider requests'); };
  const data = loadCohort(snapshot), graph = createNetwork(Date.parse(winter.asOf) <= data.cutoff ? winter : { ...winter, evidence: [] });
  const runtime = p => p && p !== '-' ? require(resolve(p, 'backend/services/domain/planner-v2/v2-optimizer')) : null;
  const archive = runtime(archiveCheckout), deployed = runtime(deployedCheckout);
  const admission = manifest && manifest !== '-' ? JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, '')) : null;
  const identityOff = { FARE_MAP_AGODA_CITY_KEYS: 'off', ROUTE_AIRPORT_CORRECTIONS: 'off', FARE_MAP_METRO_FARE_IDENTITY: 'off' };
  const identityOn = { FARE_MAP_AGODA_CITY_KEYS: 'on', ROUTE_AIRPORT_CORRECTIONS: 'on', FARE_MAP_METRO_FARE_IDENTITY: 'v2' };
  const baselineFlags = deployed ? { ...identityOff, FARE_MAP_AGODA_CITY_KEYS: 'on' } : identityOff;
  const out = [];
  for (const request of cases) {
    // Three isolated price runs keep the two identity conditions independent of the archive.
    const baseline = await replay(data, graph, request, null, baselineFlags, deployed);
    const identity = await replay(data, graph, request, null, identityOn);
    const optimized = await replay(data, graph, request, archive, identityOn);
    const cap = Math.round(request.budget * 1.15);
    const flexible = await replay(data, graph, { ...request, budget: cap }, archive, identityOn);
    const fx = optimized.result.fxCadPerUsd;
    const opts = { limitUsd: optimized.observed.ctx.limitUsd, submittedUsd: optimized.observed.parsed.budgetUsd,
      flexiblePool: flexible.combined, flexibleLimitUsd: flexible.observed.ctx.limitUsd };
    const choices = recommend(optimized.combined, opts);
    const sensitivity = recommend(optimized.combined, { ...opts, mode: 'travel-first' });
    const selector = selectPortfolio(optimized.hybrid, optimized.combined, opts.limitUsd);
    const withoutArchive = identity.result;
    out.push({ brief: request, cutoff: new Date(data.cutoff).toISOString(), flexCapCad: cap, comparison: {
      baseline: summary(baseline.base, baseline.incumbent, baseline.result, fx),
      identity: summary(identity.base, identity.incumbent, identity.result, fx),
      archive: optimized.result.optimizedArchive,
      expanded: { manifested: admission?.rows.length ?? null, ready: admission?.rows.filter(r => r.status === 'ready for controlled admission').length ?? null,
        effect: 'no additional eligible fare and stay inputs applied' },
      experience: { priorCandidates: withoutArchive.experienceFirst.size, timedLeads: withoutArchive.scheduleDiscovery.closedTimedPaths,
        missing: withoutArchive.experienceFirst.missingCompatibleDirections },
      combined: summary(optimized.combined, optimized.hybrid, optimized.result, fx),
      selector: summary(optimized.combined, selector, optimized.result, fx),
    }, options: { savings: tour(choices.savings, fx), comparisonOnly: choices.savingsComparisonOnly,
      balancedAlreadySavings: choices.balancedAlreadySavings,
      balanced: tour(choices.balanced, fx), comfort: tour(choices.comfort, fx), adventure: tour(choices.adventure, fx),
      flexible: { comfort: tour(choices.flexible.comfort, fx), adventure: tour(choices.flexible.adventure, fx) } },
    previousSelector: optimized.result.experimentalPortfolio,
    verifier: { v48: optimized.result.verifier.incumbent.flatMap(x => x.markets), v50Selector: optimized.result.verifier.experimental.flatMap(x => x.markets),
      incumbent: optimized.hybrid.flatMap(x => x.cities), v51Selector: selector.flatMap(x => x.cities) },
    sensitivity: { balanced: sensitivity.balanced?.cities ?? null } });
  }
  console.log(JSON.stringify({ status: 'offline-modeled', comparisonBaseline: deployed ? 'instrumented-deployed-checkout' : 'main-identity-off-ablation',
    fareSha256: data.sha256, requestsMade: 0, cases: out }, null, 2));
}

if (require.main === module) main().catch(e => { console.error(e.stack); process.exitCode = 1; });
module.exports = { cases, replay };
