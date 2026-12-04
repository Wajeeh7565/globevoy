'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { catalogue: cityCatalogue, wantedThemes } = require('../../../backend/services/domain/planner-v2/city-catalogue');
const { createFareBook } = require('../../../backend/services/domain/planner-v2/fare-book');
const { buildInstance } = require('../../../backend/services/domain/planner-v2/planner-instance');
const { plannerQuery } = require('../../../backend/services/domain/planner-v2/v2-optimizer');
const { search } = require('../../../backend/services/domain/planner-v2/planner-search');
const { createRanker } = require('../../../backend/services/domain/planner-v2/ranking');
const { plan } = require('../../../backend/services/domain/planner-v2/verification-planner');
const { createFeasibility } = require('../../../backend/services/domain/planner-v2/feasibility');
const { evaluateTour, diagnose } = require('../../../backend/services/domain/routing/route-feasibility');
const { createHotelPrior } = require('../../../backend/services/domain/pricing/hotel-prior');
const { planStay } = require('../../../backend/services/domain/pricing/accommodation-plan');
const { fromSetting } = require('../../../backend/services/domain/planner-v2/flight-calibration');
const { _internal: graph } = require('../../../backend/services/domain/routing/global-route-graph');
const { _internal: v1 } = require('../../../backend/services/domain/fare-map/fare-map-optimizer');
const { staticAdmission, connectedAdmission } = require('./admission.cjs');
const { id, ordered, unordered, interestEvidence, concentration, diversifiedPlan } = require('./diversity.cjs');
const HOME = 'YTO', DAY = 86400000, SLOTS = 24, DATES = 4;
const SENDER_CAP = { maxChecks: 8, maxSends: 20, hotelPrefetch: true };
const ROUND = n => Math.round(n * 100) / 100;
const day = ms => new Date(ms).toISOString().slice(0, 10);

function cohort(bytes) {
  const snapshot = JSON.parse(bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes);
  const all = Array.isArray(snapshot) ? [...snapshot[0].root, ...snapshot[0].partitions, ...snapshot[0].calendar]
    : Object.values(snapshot.partitions).flat();
  const clock = Array.isArray(snapshot) ? snapshot[0].now : Date.parse(snapshot.takenAt);
  assert.ok(Number.isFinite(clock));
  const home = new Set([HOME, 'YYZ', 'YTZ']);
  const rows = all.filter(r => {
    const observed = Date.parse(r.observedAt);
    return observed <= clock && observed >= clock - 3 * DAY && r.origin !== r.destination &&
      /^[A-Z]{3}$/.test(r.origin) && /^[A-Z]{3}$/.test(r.destination) &&
      (r.expiresAt == null || Date.parse(r.expiresAt) > clock) && !r.mirrored && !r.dateEstimated &&
      !r.stale && r.freshness !== 'stale' && r.observedAtKnown !== false &&
      ['travelpayouts-cached', 'ignav-calendar'].includes(r.source) && v1.date(r.departureDate) === r.departureDate &&
      r.departureDate >= day(clock) && r.month === r.departureDate.slice(0, 7) && r.priceUsd > 0;
  }).map(r => ({ ...r, origin: home.has(r.origin) ? HOME : r.origin, destination: home.has(r.destination) ? HOME : r.destination,
    ...(r.source === 'ignav-calendar' ? { stops: null } : {}) }));
  return { clock, rows, sha256: createHash('sha256').update(bytes).digest('hex'), totalRows: all.length };
}

function intake(rows, clock, dates, maxDays, wanted) {
  const last = day(Date.parse(dates.at(-1)) + maxDays * DAY);
  const months = new Set();
  for (let ms = Date.parse(dates[0]); ms <= Date.parse(last); ms += DAY) months.add(day(ms).slice(0, 7));
  const data = rows.filter(r => months.has(r.month));
  const root = data.filter(r => r.origin === HOME);
  const bookFor = entries => createFareBook({ nowMs: clock, home: HOME }).addRows(entries);
  const origins = new Set(data.map(r => r.origin));
  const reached = bookFor(root).coverage(HOME).map(r => r.to);
  const incumbents = reached.slice(0, SLOTS);
  const incumbentSet = new Set(incumbents);
  const outward = bookFor(data.filter(r => incumbentSet.has(r.origin) && r.destination !== HOME));
  const frontier = [...new Set([...reached, ...incumbents.flatMap(o => outward.coverage(o).map(r => r.to))])];
  const { reviewed, expand, decisions } = staticAdmission(frontier, wanted, HOME);
  const collectorSlots = frontier.filter(c => expand.has(c) && !incumbentSet.has(c) && origins.has(c)).slice(0, SLOTS);
  const read = new Set([HOME, ...incumbents, ...collectorSlots]);
  const sharedRows = data.filter(r => read.has(r.origin));
  const dynamic = connectedAdmission(expand, sharedRows, HOME, decisions);
  for (const code of expand.keys()) {
    if (!read.has(code) && origins.has(code)) decisions.set(code, 'collector-partition-outside-shared-envelope');
  }
  const rootCodes = new Set(reached);
  for (const city of dynamic) city.evidence.discoveryRole = rootCodes.has(city.code) ? 'gateway-candidate' : 'onward-destination-candidate';
  return { reviewed, dynamic, decisions, book: bookFor(sharedRows), incumbents, collectorSlots, frontier: new Set(frontier),
    months: [...months], requestedPartitions: read.size * months.size,
    populatedPartitions: new Set(sharedRows.map(r => r.origin + '|' + r.month)).size };
}

function tripAtMostOneDynamic(trip, dynamicCodes) {
  return trip.cities.filter(c => dynamicCodes.has(c)).length <= 1 &&
    trip.legs.every(l => !l.mirrored || (!dynamicCodes.has(l.from) && !dynamicCodes.has(l.to)));
}

function restrictUnsafeFares(book, dynamicCodes) {
  return { ...book, lookup(from, to, date) {
    const cell = book.lookup(from, to, date);
    return cell?.mirrored && (dynamicCodes.has(from) || dynamicCodes.has(to)) ? null : cell;
  }};
}

function addHybrid(core, registryTrips) {
  const pool = new Map(registryTrips.map(t => [id(t), t]));
  const dates = new Map();
  function seen(t) {
    const key = t.cities[0] + '|' + t.start.slice(0, 7);
    if (!dates.has(key)) dates.set(key, new Set());
    return dates.get(key);
  }
  for (const t of registryTrips) seen(t).add(t.start);
  for (const t of core) {
    const d = seen(t);
    if (!d.has(t.start) && d.size >= DATES) continue;
    d.add(t.start);
    const previous = pool.get(id(t));
    if (!previous || t.planningUsd < previous.planningUsd) pool.set(id(t), t);
  }
  return [...pool.values()];
}

function distinct(ranked) {
  const seen = new Set();
  return ranked.filter(t => {
    const key = unordered(t);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function runSearch(catalogue, evidence, query, pq, dynamicCodes) {
  const start = performance.now();
  const cities = new Map(catalogue.map(c => [c.code, c]));
  const home = cityCatalogue({ codes: [HOME] })[0];
  assert.ok(home);
  const hotelPrior = createHotelPrior({ baseNightly: city => graph.nightlyUsd(city.row) * (city.evidence ? 1.15 : 1) });
  const feasibility = createFeasibility({ originCode: HOME, originRow: home.row, cities });
  const instance = buildInstance({ origin: HOME, dates: pq.dates, catalogue, query, nowMs: evidence.clock,
    fareBook: restrictUnsafeFares(evidence.book, dynamicCodes), hotelPrior, stayRule: feasibility.stayRule, minTier: 'standard',
    calibration: fromSetting('travelpayouts-cached:1.89:0.35') });
  const result = search(instance, { budgetUsd: pq.budgetUsd }, { ...pq.opts, datesPerMonth: DATES,
    deadlineMs: 2300, maxLabels: 400000, neighbourCount: 10 });
  const pool = result.all.filter(t => t.planningUsd <= result.limitUsd && tripAtMostOneDynamic(t, dynamicCodes) && feasibility.check(t).ok);
  const ctx = { limitUsd: result.limitUsd, cities, party: instance.party, originPos: home, originCountry: home.countryCode };
  return { pool, ctx, feasibility, hotelPrior, scope: result.scope, searchMs: performance.now() - start };
}

function priceFloor(list) {
  return list.reduce((a, b) => !a || b.planningUsd < a.planningUsd ? b : a, null);
}

function describe(t, run, wanted) {
  const shape = run.feasibility.liveShape(t);
  const judged = diagnose(evaluateTour(shape));
  const lodging = t.stays.map(s => planStay({
    hotelPrior: run.hotelPrior, city: run.ctx.cities.get(s.city), month: s.checkIn.slice(0, 7), nights: s.nights,
    party: run.ctx.party, minTier: s.tier,
  }).options.filter(o => o.meetsTier).map(o => ({ tier: o.tier, estimatedStayUsd: o.totalUsd })));
  return { route: ordered(t), departureDate: t.start, modeledEndDate: t.end, estimateUsd: t.planningUsd,
    checkins: t.stays.map(s => s.checkIn), modeledLocalNights: judged.stops.map(s => s.nights),
    usableHours: judged.stops.map(s => s.usableHours),
    evidence: t.cities.map(c => run.ctx.cities.get(c).evidence || { identity: 'reviewed-registry' }),
    estimatedDateLegs: t.legs.filter(l => l.dateEstimated).length, mirroredLegs: t.legs.filter(l => l.mirrored).length,
    measuredFlightDurationLegs: t.legs.filter(l => l.durationMinutes > 0).length, totalLegs: t.legs.length,
    interest: interestEvidence(t, run.ctx.cities, wanted), lodging };
}

function measure(run, pool, verification, wanted, rankMs, elapsedMs) {
  const shapes = [1, 2, 3].map(n => {
    const batch = pool.filter(t => t.cities.length === n);
    const minimum = priceFloor(batch);
    return { count: batch.length, cheapestUsd: minimum?.planningUsd ?? null,
      verificationCount: verification.order.filter(t => t.cities.length === n).length };
  });
  const datesByGateway = new Map();
  for (const t of pool) {
    const k = t.cities[0] + '|' + t.start.slice(0, 7);
    if (!datesByGateway.has(k)) datesByGateway.set(k, new Set());
    datesByGateway.get(k).add(t.start);
  }
  assert.ok([...datesByGateway.values()].every(d => d.size <= DATES));
  assert.ok(verification.sends <= SENDER_CAP.maxSends && verification.order.length <= SENDER_CAP.maxChecks);
  const chosen = verification.order.map(t => describe(t, run, wanted));
  const interestKnown = chosen.reduce((sum, t) => sum + t.interest.known, 0);
  const allHours = chosen.flatMap(t => t.usableHours);
  const unique = {
    eligible: [...run.ctx.cities.keys()].sort(), discovered: [...new Set(pool.flatMap(t => t.cities))].sort(),
    ordered: [...new Set(pool.map(ordered))].sort(), unordered: [...new Set(pool.map(unordered))].sort(),
  };
  return { eligibleDestinations: unique.eligible.length, discoveredDestinations: unique.discovered.length,
    orderedCombinations: unique.ordered.length, unorderedCombinations: unique.unordered.length, unique,
    feasibleCandidates: pool.length, shapes, cheapestUsd: priceFloor(pool)?.planningUsd ?? null,
    eligibilityScope: run.scope, searchMs: ROUND(run.searchMs), rankMs: ROUND(rankMs), elapsedMs: ROUND(elapsedMs),
    verification: { ...concentration(verification.order), checks: verification.order.length, sends: verification.sends,
      expectedPasses: verification.expectedPasses, swaps: verification.swaps ?? [], interestKnown,
      interestPossible: chosen.reduce((sum, t) => sum + t.interest.possible, 0),
      interestMeanKnown: interestKnown ? ROUND(chosen.reduce((sum, t) => sum + (t.interest.score ?? 0) * t.interest.known, 0) / interestKnown) : null,
      usableHoursPerStop: allHours.length ? ROUND(allHours.reduce((a, b) => a + b, 0) / allHours.length) : null,
      measuredFlightDurationLegs: chosen.reduce((sum, t) => sum + t.measuredFlightDurationLegs, 0),
      totalLegs: chosen.reduce((sum, t) => sum + t.totalLegs, 0), chosen } };
}

function scenario(snapshot, query, rotation = 0) {
  const pq = plannerQuery(query, { nowMs: snapshot.clock, env: {} });
  const wanted = [...new Set(wantedThemes(query))];
  const intakeStart = performance.now();
  const e = { ...intake(snapshot.rows, snapshot.clock, pq.dates, pq.opts.maxDays, wanted), clock: snapshot.clock };
  const intakeMs = ROUND(performance.now() - intakeStart);
  assert.equal(e.incumbents.length, SLOTS);
  const dynamic = new Set(e.dynamic.map(c => c.code));
  const union = [...e.reviewed, ...e.dynamic];
  const views = [e.reviewed, union.filter(c => e.frontier.has(c.code)), union];
  const runs = [];
  for (let i = 0; i < views.length; i++) {
    const j = (i + rotation) % views.length;
    runs[j] = runSearch(views[j], e, query, pq, j === 0 ? new Set() : dynamic);
  }
  const [a, b, c] = runs;
  const shared = addHybrid(c.pool, a.pool);
  const retained = new Map(shared.map(t => [id(t), t.planningUsd]));
  assert.ok(a.pool.every(t => retained.get(id(t)) <= t.planningUsd));
  const ranker = createRanker();
  const result = {};
  for (const [name, run, pool] of [['A', a, a.pool], ['B', b, b.pool], ['C', c, shared]]) {
    const start = performance.now();
    const rank = distinct(ranker.rank(pool, run.ctx, { topN: 12 }));
    const rankMs = performance.now() - start;
    const initial = plan(rank, { ...SENDER_CAP, ctx: run.ctx, similarity: ranker.similarity });
    result[name] = measure(run, pool, initial, wanted, rankMs, run.searchMs + performance.now() - start);
    if (name === 'C') {
      const time = performance.now();
      // Price and trip-shape alternatives come from the same feasible pool. One product per city set.
      const alternatives = distinct(pool.map(t => ({ ...t, ranking: ranker.score(t, run.ctx) }))
        .sort((x, y) => y.ranking.score - x.ranking.score || id(x).localeCompare(id(y)))).slice(0, 12);
      const improved = diversifiedPlan(initial, alternatives, { cities: run.ctx.cities, wanted });
      result.D = measure(run, pool, improved, wanted, rankMs, result.C.elapsedMs + performance.now() - time);
    }
  }
  const reasons = {};
  for (const v of e.decisions.values()) reasons[v] = (reasons[v] || 0) + 1;
  const oldRoutes = new Set(a.pool.map(ordered));
  const added = shared.filter(t => !oldRoutes.has(ordered(t)));
  const routeExamples = [...new Set(added.map(ordered))].map(route =>
    describe(priceFloor(added.filter(t => ordered(t) === route)), c, wanted));
  const baseCities = new Set(a.pool.flatMap(t => t.cities));
  return { query, wanted, minDays: pq.opts.minDays, maxDays: pq.opts.maxDays, budgetUsd: pq.budgetUsd,
    incumbentSlots: e.incumbents, collectorSlots: e.collectorSlots, months: e.months, requestedPartitions: e.requestedPartitions,
    populatedPartitions: e.populatedPartitions, exclusionCounts: reasons, exclusions: Object.fromEntries(e.decisions),
    dynamic: e.dynamic.map(c => ({ code: c.code, city: c.name, ...c.evidence })), arms: result,
    addedDestinations: [...new Set(shared.flatMap(t => t.cities))].filter(code => !baseCities.has(code)),
    newCombinationExamples: routeExamples, intakeMs, incumbentFeasiblePoolPreserved: true };
}

function main() {
  const [path, mode] = process.argv.slice(2);
  if (!path) throw new Error('Usage: node replay.cjs <authorized fare snapshot> [--preflight]');
  globalThis.fetch = () => { throw new Error('Offline destination coverage replay'); };
  const data = cohort(readFileSync(path));
  const months = ['2027-01', '2027-02'];
  const cases = months.flatMap(month => [1500, 2500, 4000].map((budget, i) => ({
    origin: HOME, month, budget, currency: 'CAD', adults: 1, themes: ['nature,food', 'history,culture', 'culture,beach'][i],
  })));
  const report = { cutoff: new Date(data.clock).toISOString(), sha256: data.sha256, rows: data.rows.length, totalRows: data.totalRows,
    limits: { ...SENDER_CAP, datesPerGatewayPerMonth: DATES, affordabilitySlots: SLOTS },
    evidence: 'planning estimates from an authorized cached snapshot; no observed schedule, offer-level prices or customer display' };
  if (mode === '--preflight') {
    report.preflight = months.map(month => {
      const dates = [month + '-01', month + '-28'];
      const x = intake(data.rows, data.clock, dates, 14, []);
      return { month, incumbentSlots: x.incumbents.length, staticOrConnected: [...x.decisions.values()].filter(v =>
        ['collector-admitted', 'outbound-partition-not-observed', 'direct-return-market-not-observed', 'route-depth-below-threshold-in-sample',
          'collector-partition-outside-shared-envelope'].includes(v)).length, admitted: x.dynamic.length };
    });
  } else {
    report.scenarios = cases.map(q => {
      const passes = [0, 1, 2].map(i => scenario(data, q, i));
      const median = samples => [...samples].sort((a, b) => a - b)[1];
      const output = passes[1];
      output.intakeMs = median(passes.map(r => r.intakeMs));
      for (const [name, arm] of Object.entries(output.arms)) {
        const runs = passes.map(r => r.arms[name]);
        for (const metric of ['searchMs', 'rankMs', 'elapsedMs']) arm[metric] = median(runs.map(r => r[metric]));
        arm.stableCandidateCounts = runs.every(r => r.feasibleCandidates === arm.feasibleCandidates && !r.eligibilityScope.truncated);
      }
      return output;
    });
    report.aggregate = Object.fromEntries(Object.keys(report.scenarios[0].arms).map(name => {
      const arms = report.scenarios.map(s => s.arms[name]);
      const sizes = Object.fromEntries(['eligible', 'discovered', 'ordered', 'unordered'].map(key =>
        [key, new Set(arms.flatMap(a => a.unique[key])).size]));
      const selected = arms.flatMap(a => a.verification.chosen.map(t => ({ cities: t.route.split('>') })));
      return [name, { ...sizes, selection: concentration(selected),
        checks: arms.reduce((sum, a) => sum + a.verification.checks, 0), sends: arms.reduce((sum, a) => sum + a.verification.sends, 0) }];
    }));
  }
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) main();
module.exports = { cohort, intake, scenario, addHybrid, tripAtMostOneDynamic, restrictUnsafeFares };
