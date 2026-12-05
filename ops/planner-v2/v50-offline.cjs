'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { resolve } = require('node:path');
const { runV2 } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { plan } = require('../../backend/services/domain/planner-v2/verification-planner');
const { _internal: { moments, invNorm, quantile, probWithin, daysBetween } } = require('../../backend/services/domain/planner-v2/planner-core');
const { createNetwork, distanceKm } = require('../../backend/services/domain/flight-intelligence/network');
const { interestProfile, mergeCandidates } = require('../../backend/services/domain/flight-intelligence/experience');
const { assess, optionsFromPool, portfolioMetrics, rebalance, key } = require('../../backend/services/domain/flight-intelligence/experience-options');
const { inCohort, matchesJourney, equivalentSource } = require('./flight-intelligence/matched-evidence.cjs');
const { discover } = require('./flight-intelligence/experience-leads.cjs');
const { readOwnerSample } = require('./flight-intelligence/yyz-owner-audit.cjs');
const winter = require('./flight-intelligence/winter-schedule.cjs');
const regional = require('./flight-intelligence/regional-pilot.cjs');
const home = 'YTO', DAY = 86400000, alpha = 0.8;
const aliases = c => ['YYZ', 'YTZ'].includes(c) ? home : c;
const rowsIn = (map, key) => { if (!map.has(key)) map.set(key, []); return map.get(key); };
const routeKey = (from, to, date) => [from, to, date].join('|');
const usd = x => Math.round(x * 100) / 100;
const sourceFacts = [...regional.evidence, { cityId: 'lisbon-pt', theme: 'history', fact: 'Alfama is a historic Lisbon district',
  confidence: 'primary-published', sourceUrl: 'https://www.visitlisboa.com/en/places/alfama' }];

function loadCohort(path) {
  const bytes = readFileSync(path);
  const data = JSON.parse((bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes).toString('utf8').replace(/^\uFEFF/, ''));
  const cache = Array.isArray(data) ? data[0] : data;
  const cutoff = cache.now ?? Date.parse(cache.takenAt);
  assert.ok(Number.isFinite(cutoff));
  const cacheRows = Array.isArray(data) ? [...cache.root, ...cache.calendar, ...cache.partitions] : Object.values(cache.partitions).flat();
  const expires = r => r.expiresAt == null || Date.parse(r.expiresAt) > cutoff;
  const admitted = r => Date.parse(r.observedAt) >= cutoff - 3 * DAY && Date.parse(r.observedAt) <= cutoff && expires(r) &&
    r.observedAtKnown !== false && r.priceUsd > 0 && !r.stale && r.freshness !== 'stale' && !r.mirrored && !r.dateEstimated;
  const monthly = new Map(), dated = new Map();
  function normalize(r) {
    return { ...r, origin: aliases(r.origin), destination: aliases(r.destination),
      // Ignav calendar's stops describes a search cap rather than a flight instance.
      ...(r.source === 'ignav-calendar' ? { stops: null } : {}) };
  }
  for (const raw of cacheRows.filter(admitted)) {
    const r = normalize(raw);
    rowsIn(monthly, r.origin + '|' + r.month).push(r);
  }
  for (const raw of Object.values(cache.dates || {}).flat().filter(admitted)) {
    const r = normalize(raw);
    rowsIn(dated, r.origin + '|' + r.month).push(r);
  }
  return { cutoff, monthly, dated, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function gatewayInventory(graph, dates, cities, origin, { minKm = 3000, minConnect = 120 } = {}) {
  const out = new Map();
  for (const d of dates) for (const j of graph.journeys(origin.code, d, { minConnect, maxConnect: 239, includeUnconfirmed: true })) {
    const place = cities.get(j.to);
    if (!place) continue;
    const km = distanceKm(origin, place);
    if (km == null || km < minKm) continue;
    const byMarket = rowsIn(out, j.to);
    byMarket.push(j);
  }
  return [...out].map(([market, options]) => {
    const direct = options.filter(j => !j.stops);
    const days = new Set(options.map(j => j.departureDate));
    const known = direct.filter(j => j.legs[0].operator);
    return { market, datedDays: [...days].sort(), minimumMinutes: Math.min(...options.map(j => j.minutes)),
      direct: direct.length, relayedJourneyOptions: options.length - direct.length, knownOperatingInstances: known.length,
      unknownOperatorDirect: direct.length - known.length, confirmedOperators: [...new Set(known.map(j => j.legs[0].operator))].sort(),
      weeklyFrequency: null, seasonalService: null,
      scheduleFlexibility: days.size + ' observed viable outbound date(s); directional window completeness unknown' };
  }).sort((a, b) => b.datedDays.length - a.datedDays.length || b.direct - a.direct || a.minimumMinutes - b.minimumMinutes);
}

function priceTimed(lead, { instance, feasibility, ctx }, fareRows, cutoff) {
  const legs = [], missing = [], cutoffDay = new Date(cutoff).toISOString().slice(0, 10);
  for (const j of lead.journeys) {
    const prior = instance.fare(j.from, j.to, j.departureDate);
    const rows = fareRows.get(routeKey(j.from, j.to, j.departureDate)) ?? [];
    const observedByCutoff = j.legs.every(f => f.provenance.some(s => s.observedOn && s.observedOn <= cutoffDay && !s.observationUnknown));
    const matched = observedByCutoff && prior && !prior.mirrored && !prior.dateEstimated && rows.some(row =>
      row.scope === 'airport' && row.fareBasisCompatible === true && Number.isInteger(row.actualStops) &&
      inCohort(row, cutoff) && matchesJourney(row, j) &&
      equivalentSource(row.source, prior.source) && prior.perPassengerUsd === row.priceUsd && prior.observedAt === row.observedAt);
    if (!matched) missing.push(routeKey(j.from, j.to, j.departureDate));
    else legs.push({ ...prior, from: j.from, to: j.to, date: j.departureDate, durationMinutes: j.minutes, stops: j.stops,
      schedule: j, connectionProtection: j.stops ? 'matched-protected-product' : null });
  }
  if (missing.length) return { status: 'missing-compatible-directional-fare', missing };
  const stays = [];
  for (const s of lead.stays) {
    const cost = instance.stay(s.city, s.checkIn, s.nights);
    if (!cost) return { status: 'missing-lodging-prior', direction: s.city };
    stays.push({ ...s, ...cost });
  }
  const costs = [...legs, ...stays].map(moments), m = costs.reduce((n, x) => n + x.mean, 0), v = costs.reduce((n, x) => n + x.variance, 0);
  const start = lead.journeys[0].departureDate, end = lead.journeys.at(-1).arrivalDate;
  const planningUsd = usd(quantile(m, v, invNorm(alpha))), pWithinLimit = probWithin(m, v, ctx.limitUsd);
  if (planningUsd > ctx.limitUsd || pWithinLimit < alpha) return { status: 'budget' };
  const trip = { cities: stays.map(s => s.city), stays, legs, start, end, days: daysBetween(start, end),
    stops: legs.reduce((n, l) => n + l.stops, 0), planningUsd, pWithinLimit, p50Usd: usd(quantile(m, v, 0)),
    key: stays.map(s => [s.city, s.checkIn, s.nights].join(':')).join('|') };
  if (!feasibility.check(trip).ok) return { status: 'shared-feasibility' };
  return { trip };
}

const budgetNames = [
  [700, '2027-01', ['food', 'culture']], [1000, '2027-02', ['food', 'culture']],
  [1500, '2027-01', ['food', 'culture']], [2000, '2027-02', ['nature', 'culture']],
  [2500, '2027-01', ['history', 'culture']], [3000, '2027-02', ['nature', 'adventure']],
  [4000, '2027-01', ['history', 'culture'], 10],
];

function brief(t, cutoff) {
  const e = t.assessment;
  const pick = t.experimentRank ?? null;
  return { markets: t.cities, departure: t.start, return: t.end, nights: e.travel.nights,
    modeledP80Usd: t.planningUsd, modeledConfidence: t.pWithinLimit, cutoff: new Date(cutoff).toISOString(),
    planningLane: t.lanes ?? ['price'], observedFlightLegs: t.legs.filter(l => Number.isFinite(l.durationMinutes) && l.durationMinutes > 0).length,
    usableTime: e.travel.usefulHours, timingBasis: e.travel.usefulTimeBasis, scheduledMinutes: e.travel.scheduledMinutes,
    observedOrScheduledMinutes: e.travel.observedOrScheduledMinutes, connections: e.travel.connections, layoversMinutes: e.travel.layoversMinutes,
    overnightArrivalLegs: e.travel.overnightArrivalLegs, airportChanges: e.travel.airportChanges, clocks: e.travel.clocks, returnEvidence: e.travel.return,
    flexibleDepartureDays: e.travel.flexibleDepartureDays, hotelChanges: e.travel.hotelChanges, lodging: e.travel.modeledLodgingTiers,
    reviewedPropertyQuality: e.travel.reviewedPropertyQuality, regionalGroundLeads: e.travel.regionalGroundLeads,
    interest: { score: e.interests.score, known: e.interests.known, possible: e.interests.possible, sourced: e.interests.themes,
      facts: e.interests.matches.flatMap(m => m.hits.flatMap(h => h.facts.map(f => ({ theme: h.interest, fact: f.fact, source: f.sourceUrl })))) },
    experimentRank: pick, bookingStatus: 'unverified prices and availability' };
}

function summarize(pool, order, limitUsd) {
  const mean = xs => { const known = xs.filter(Number.isFinite); return known.length ? usd(known.reduce((a, b) => a + b, 0) / known.length) : null; };
  const plans = portfolioMetrics(order);
  return { ...plans, size: pool.length, availableMarkets: new Set(pool.flatMap(t => t.cities)).size,
    singleRoutes: new Set(pool.filter(t => t.cities.length === 1).map(t => t.cities.join('>'))).size,
    multiRoutes: new Set(pool.filter(t => t.cities.length > 1).map(t => t.cities.join('>'))).size,
    modeledFloorUsd: pool.length ? Math.min(...pool.map(t => t.planningUsd)) : null,
    plannedInterest: mean(order.map(t => t.assessment?.interests.score)),
    averageUsefulHours: mean(order.flatMap(t => t.assessment?.travel.usefulHours ?? [])),
    expectedBudgetConfidence: mean(order.map(t => t.pWithinLimit)),
    completeFlightTiming: order.filter(t => t.assessment?.travel.scheduledMinutes != null).length,
    documentedLayover: order.filter(t => t.assessment?.travel.layoversMinutes?.length).length,
    hotelQualityVerified: 0, hardBudgetViolations: pool.filter(t => t.planningUsd > limitUsd || t.pWithinLimit < alpha).length };
}

async function scenario(data, graph, observed, [budget, month, interests, nights], archive = null, replay = {}) {
  const began = performance.now(), memory = process.memoryUsage().heapUsed;
  const readFares = new Map();
  function capture(map, origin, month) {
    const rows = map.get(origin + '|' + month) ?? [];
    for (const row of rows) rowsIn(readFares, routeKey(row.origin, row.destination, row.departureDate)).push(row);
    return rows;
  }
  const env = { PLANNER_V2: 'on', PLANNER_V2_HOTEL_PREFETCH: 'on', PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35',
    ...replay.env };
  const query = { origin: 'Toronto (YYZ)', budget, month, adults: 1, currency: 'CAD', themes: interests.join(','), ...(nights ? { nights } : {}),
    ...replay.query };
  let inputs;
  const controls = { now: data.cutoff, env, readRoutes: (o, m) => capture(data.monthly, o, m),
    ...(data.dated.size ? { readDatePass: (o, m) => capture(data.dated, o, m) } : {}) };
  const baseline = await (replay.runtime?.runV2 ?? runV2)(query, { ...controls, observePlan: x => { inputs = x; } });
  assert.ok(baseline.ok && inputs);
  const { fits, ctx, feasibility, query: parsed } = inputs;
  const cities = ctx.cities, origin = catalogue({ codes: [home] })[0];
  const facts = [...sourceFacts, ...(replay.staticInterestEvidence ?? [])];
  const profiles = new Map([...cities].map(([code, c]) => [code, interestProfile(c, facts)]));
  const ranker = createRanker();
  const grade = (t, more = {}) => ({ ...assess(t, { feasibility, cities, interests, profiles, ...more }),
    experimentRank: ranker.score(t, ctx).score });
  const protectedTrip = t => t.planningUsd <= ctx.limitUsd && t.pWithinLimit >= alpha;
  const price = fits.filter(protectedTrip).map(t => grade(t));
  const pp = new Map(price.map(t => [key(t), t]));
  const incumbentOrder = baseline.order.filter(protectedTrip).map(t => pp.get(key(t)) ?? grade(t));
  const baseMs = performance.now() - began, started = performance.now(), priced = [], gaps = new Map();
  const departures = parsed.dates.filter(d => d >= graph.from && d <= graph.to);
  const longHaul = gatewayInventory(graph, departures, cities, origin);
  const gatewayDates = new Map(longHaul.map(r => [r.market, new Set(r.datedDays.slice(0, parsed.dates.length > 14 ? 4 : undefined))]));
  const leads = discover({ graph, dates: departures, cities, home: origin, interests, ground: regional.ground, evidence: facts,
    ...parsed.opts, maxConnect: 239, includeUnconfirmed: false,
    firstLeg: j => j.legs[0].from === 'YYZ' && gatewayDates.get(j.to)?.has(j.departureDate),
    returnLeg: j => j.legs.at(-1).to === 'YYZ',
    onward: j => replay.regionalJourney ? replay.regionalJourney(j, cities) :
      (cities.get(j.from)?.family && cities.get(j.from).family === cities.get(j.to)?.family) || j.minutes <= 240,
    onCandidate(lead) {
      const result = priceTimed(lead, inputs, readFares, data.cutoff);
      if (result.trip) priced.push(grade(result.trip, { excursions: lead.candidate.stays.flatMap(s => s.excursionLeads),
        flexibility: longHaul.find(x => x.market === result.trip.cities[0])?.datedDays.length ?? null }));
      else for (const direction of result.missing ?? (result.direction ? [result.direction] : [])) gaps.set(direction, result.status);
    } });
  const roles = new Map();
  for (const lead of leads.shared) if (lead.cities.length > 1) {
    if (!roles.has(lead.cities[0])) roles.set(lead.cities[0], new Set());
    lead.cities.slice(1).forEach(c => roles.get(lead.cities[0]).add(c));
  }
  const experience = mergeCandidates([], priced);
  const pool = mergeCandidates(price, experience);
  assert.equal(pool.filter(t => t.lanes.includes('price')).length, new Set(price.map(t => [t.start, t.end, t.key, ...t.legs.map(l => l.date)].join('|'))).size);
  const candidatePlan = candidates => {
    const rank = ranker.rank(candidates, ctx, { topN: 12 });
    const first = new Map();
    for (const t of rank) {
      const route = [...t.cities].sort().join('>');
      if (!first.has(route)) first.set(route, t);
    }
    return plan([...first.values()], { maxChecks: 8, maxSends: 20, hotelPrefetch: true, similarity: ranker.similarity, ctx }).order;
  };
  const ordinary = experience.length ? candidatePlan(pool) : incumbentOrder;
  const short = rows => rows.slice(0, 4);
  const occupied = new Set(incumbentOrder.flatMap(t => t.cities));
  const byNetwork = longHaul.filter(x => !occupied.has(x.market));
  const discoveryMs = performance.now() - started;
  const experimental = async (runtime, options) => {
    let model;
    const result = await runtime.runV2(query, { ...controls, ...options, observePlan: x => { model = x; } });
    const assessed = model?.selectedFits.filter(protectedTrip).map(t => grade(t));
    const order = (result.order ?? []).filter(protectedTrip).map(t => grade(t));
    return { assessed, order, report: { status: result.ok ? (result.archive?.status ?? 'modeled') : result.reason,
      reads: result.reads, runtimeMs: result.ms,
      shapes: result.shapes, pool: result.archive?.trial ?? null, verification: portfolioMetrics(result.order?.filter(protectedTrip) ?? []),
      protectedCoverage: assessed ? summarize(assessed, order, ctx.limitUsd) : null,
      truncated: result.scope?.truncated ?? null,
      hardBudgetViolations: (result.order ?? []).filter(t => t.planningUsd > parsed.budgetUsd).length } };
  };
  const archiveArm = archive ? await experimental(archive, {
    env: { ...env, PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'on' }, plannerV2Team: 'offline-review',
  }) : null;
  const metroOff = replay.skipAgodaAblation ? null : await experimental({ runV2 }, { env: { ...env, FARE_MAP_AGODA_CITY_KEYS: 'off' } });
  const hybrid = archiveArm?.assessed ? mergeCandidates([...price, ...archiveArm.assessed], experience) : pool;
  const hybridOrder = archiveArm?.assessed ? (experience.length ? candidatePlan(hybrid) : archiveArm.order) : ordinary;
  replay.observe?.({ price, hybrid, incumbentOrder, hybridOrder, portfolioCandidates: pool, cities, ctx, parsed, inputs, leads });
  const portfolio = rebalance(hybridOrder, hybrid, ctx.limitUsd);
  const choices = optionsFromPool(hybrid, ctx.limitUsd), sensitivity = optionsFromPool(hybrid, ctx.limitUsd, 'travel-first');
  const selected = Object.fromEntries(Object.entries(choices).map(([role, value]) => [role,
    value && { ...value, trip: brief(value.trip, data.cutoff) }]));
  return { query, protectedLimitUsd: ctx.limitUsd, fxCadPerUsd: budget / parsed.budgetUsd, status: 'offline-modeled',
    reads: baseline.reads, plannerScope: baseline.scope, baseline: { ...summarize(price, incumbentOrder, ctx.limitUsd),
      excludedRelaxedFallbackCandidates: fits.length - price.length, excludedRelaxedFallbackChecks: baseline.order.length - incumbentOrder.length,
      submittedBudgetViolationsBeforeProtection: fits.filter(t => t.planningUsd > parsed.budgetUsd).length },
    optimizedArchive: archiveArm?.report ?? null, accommodationMetroOff: metroOff?.report ?? null,
    improvedAdmission: { status: 'awaits-authorized-row-level-export' },
    scheduleDiscovery: { status: Date.parse(graph.asOf) > data.cutoff ? 'published-evidence-after-fare-cutoff' :
      departures.length ? 'published-window-partial' : 'outside-held-public-window',
      longHaulGateways: longHaul.length, gatewaysOutsideIncumbentVerification: short(byNetwork), independentOwnerSample: observed,
      multiCityClosedLeads: leads.shared.filter(x => x.cities.length > 1).length, closedTimedPaths: leads.completeTimedLeads },
    experienceFirst: { ...summarize(experience, candidatePlan(experience), ctx.limitUsd), timed: short(leads.interest),
      dynamicRoles: [...roles].map(([gateway, satellites]) => ({ gateway, satellites: [...satellites] })),
      missingCompatibleDirections: [...gaps.keys()].sort() },
    combined: summarize(hybrid, hybridOrder, ctx.limitUsd),
    priceAndExperience: summarize(pool, ordinary, ctx.limitUsd), experimentalPortfolio: summarize(hybrid, portfolio, ctx.limitUsd),
    verifier: { incumbent: incumbentOrder.map(t => brief(t, data.cutoff)), combined: hybridOrder.map(t => brief(t, data.cutoff)),
      experimental: portfolio.map(t => brief(t, data.cutoff)) },
    choices: selected, sensitivity: Object.fromEntries(Object.entries(sensitivity).map(([role, pick]) =>
      [role, pick ? { route: pick.trip.cities.join('>'), departure: pick.trip.start } : null])),
    timing: { baselineAndAssessmentMs: usd(baseMs), discoveryAndOptionsMs: usd(discoveryMs),
      heapChangeMiB: usd((process.memoryUsage().heapUsed - memory) / 1048576), processPeakRssMiB: usd(process.resourceUsage().maxRSS / 1024) } };
}

async function main() {
  const [snapshot, ownerFolder, archiveCheckout] = process.argv.slice(2);
  if (!snapshot) throw new Error('Usage: node ops/planner-v2/v50-offline.cjs <authorized fare snapshot> [original owner sample folder or -] [combined archive and experience checkout or -]');
  globalThis.fetch = () => { throw new Error('Offline replay, provider I/O prohibited'); };
  const data = loadCohort(snapshot);
  const scheduleAtCutoff = Date.parse(winter.asOf) <= data.cutoff;
  const graph = createNetwork(scheduleAtCutoff ? winter : { ...winter, evidence: [] });
  let observed = null;
  if (ownerFolder && ownerFolder !== '-') {
    const owner = readOwnerSample(ownerFolder, new Date(data.cutoff).toISOString());
    const cities = new Map(catalogue({}).map(c => [c.code, c]));
    const leads = gatewayInventory(owner.result.graph, [owner.result.graph.from], cities, cities.get(home));
    observed = { capturedAt: null, pricedComparisonAllowed: false, sampledDate: owner.result.graph.from,
      scheduledDepartureRows: owner.result.graph.flights.length, longHaulGateways: leads.length, examples: leads.slice(0, 8) };
  }
  const runtime = p => p && p !== '-' ? require(resolve(p, 'backend/services/domain/planner-v2/v2-optimizer')) : null;
  const runs = [];
  for (const query of budgetNames) runs.push(await scenario(data, graph, observed, query, runtime(archiveCheckout)));
  console.log(JSON.stringify({ cohort: new Date(data.cutoff).toISOString(), snapshotSha256: data.sha256, observed,
    publishedScheduleWindow: { from: graph.from, to: graph.to, coverage: scheduleAtCutoff ? 'partial' : 'unavailable-at-fare-cutoff',
      cutoff: graph.asOf }, runs }, null, 2));
}
if (require.main === module) main().catch(err => { console.error(err); process.exitCode = 1; });
module.exports = { gatewayInventory, loadCohort, priceTimed, scenario };
