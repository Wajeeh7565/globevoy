'use strict';
// GV-REC-V2 benchmark: V1 (current engine) against four V2 configurations, scored against an exhaustive oracle.
// SYNTHETIC SIMULATION ONLY: the market, every source and the "live" check are generated (v2-world.cjs). Nothing
// here is recorded evidence or a live measurement; no network, no provider request. Compute latency is measured on
// this machine; live-check time is MODELLED (ROUND_MS per verification round).
// Engines: v1 | v2-cached (existing data) | v2+calendar | v2+serpapi | v2-hybrid (calendar + SerpApi + calibration +
// accommodation tier choice + intelligent fallback).
// Usage: node tests/performance/v2-benchmark.cjs [--quick] [--scale] [--save name]
const fs = require('node:fs');
const path = require('node:path');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const legacy = require('../../backend/services/domain/routing/multicity-routes');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { fitCalibration } = require('../../backend/services/domain/calibration/price-calibration');
const { normalizeParty } = require('../../backend/services/domain/pricing/traveller-pricing');
const W = require('./v2-world.cjs');
const O = require('./v2-oracle.cjs');
const NOW = W.NOW, MONTH = '2027-01', ROUND_MS = 12000;
const COST = { ignav: 0.002, serpapi: 0.015 };
const args = process.argv.slice(2), QUICK = args.includes('--quick');

const ORIGINS = ['Toronto (YYZ)', 'Vancouver (YVR)', 'New York (JFK)', 'London (LHR)', 'Lahore (LHE)', 'Dubai (DXB)', 'Sydney (SYD)', 'Sao Paulo (GRU)'];
function cases() {
  const out = [], add = (id, origin, query, spec = {}, tags = []) => out.push({ id, origin, query: { origin, currency: 'CAD', adults: 1, month: MONTH, ...query }, spec: { id, origin, month: MONTH, ...spec }, tags });
  const budgets = QUICK ? [2500] : [1200, 2500, 5000];
  for (const o of QUICK ? ORIGINS.slice(0, 4) : ORIGINS) for (const b of budgets) for (const p of QUICK ? ['solo'] : ['solo', 'couple'])
    add(`grid|${o}|${b}|${p}`, o, { budget: b, ...(p === 'couple' ? { adults: 2 } : {}) }, {}, ['normal', 'flexible', p]);
  const hard = (tag, list) => list.forEach(([o, q, s], i) => add(`${tag}|${i}|${o}`, o, q, s, [tag]));
  hard('fixed-dates', ORIGINS.slice(0, QUICK ? 2 : 6).map((o, i) => [o, { budget: 3000, departureDate: `${MONTH}-${String(8 + i).padStart(2, '0')}`, nights: 7, month: undefined }, {}]));
  hard('family', ORIGINS.slice(0, QUICK ? 1 : 3).map(o => [o, { budget: 6000, adults: 2, children: 2 }, {}]));
  hard('group', ORIGINS.slice(2, QUICK ? 3 : 5).map(o => [o, { budget: 9000, adults: 6 }, {}]));
  hard('very-low-budget', ORIGINS.slice(0, QUICK ? 2 : 4).map(o => [o, { budget: 500 }, {}]));
  hard('expensive-airport', ORIGINS.slice(3, QUICK ? 4 : 6).map(o => [o, { budget: 2500 }, { originFactor: 1.6 }]));
  hard('limited-availability', ORIGINS.slice(0, QUICK ? 1 : 4).map(o => [o, { budget: 2500 }, { coverage: 0.12 }]));
  hard('stale-pricing', ORIGINS.slice(1, QUICK ? 2 : 5).map(o => [o, { budget: 2500 }, { stale: true }]));
  hard('provider-failure', ORIGINS.slice(0, QUICK ? 1 : 3).map(o => [o, { budget: 2500 }, { providerFailure: true }]));
  hard('deadline', ORIGINS.slice(0, QUICK ? 1 : 3).map(o => [o, { budget: 4000 }, { cities: 12, deadlineMs: 300 }]));
  hard('thin-calendar', ORIGINS.slice(2, QUICK ? 3 : 5).map(o => [o, { budget: 2500 }, { calendarCities: 2 }]));
  hard('three-cities', ORIGINS.slice(0, QUICK ? 1 : 4).map(o => [o, { budget: 5000, destinationCount: 3 }, {}]));
  return out;
}
const clean = q => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined));

// Customer constraints in oracle terms (the product's: month window or a fixed date and nights; up to 3 cities).
function constraints(world, query) {
  const limitUsd = legacy._internal.normalizeBudgetUsd(query) * 0.9;
  if (query.departureDate) return { dates: [query.departureDate], minDays: query.nights, maxDays: query.nights, maxCities: 3, exactCities: query.destinationCount || null, limitUsd };
  return { dates: world.days(MONTH), minDays: 4, maxDays: 10, maxCities: 3, exactCities: query.destinationCount || null, limitUsd };
}
const satisfies = (trip, c) => { const days = Math.round((Date.parse(trip.legs.at(-1).date) - Date.parse(trip.start)) / 86400e3);
  return c.dates.includes(trip.start) && (c.minDays !== c.maxDays || days === c.minDays) && (!c.exactCities || trip.cities.length === c.exactCities); };

// V1 tour -> trip in oracle terms.
function v1Trip(t) {
  const legs = t.legs.map(l => ({ from: l.providerDateEvidence?.origin, to: l.providerDateEvidence?.destination, date: l.departureDate, stops: l.stops, durationMinutes: l.durationMinutes }));
  const stays = t.stops.map((s, i) => ({ city: W.CODE_OF_CITYID.get(s.cityId) || s.cityId, checkIn: legs[i].date, nights: Math.round((Date.parse(legs[i + 1].date) - Date.parse(legs[i].date)) / 86400e3), tier: 'standard' }));
  return { cities: stays.map(s => s.city), legs, stays, start: legs[0].date, estimateUsd: Number(t.estimatedTotalUsd) || 0, key: stays.map(s => `${s.city}:${s.checkIn}:${s.nights}`).join('|') };
}

// V2: the verification planner (re-planned each round, 20 provider requests at most, as in production).
// V1: its pool in order, rounds of (missing + 2), as generated-tour pool mode; at most 8 checks for both.
async function verifyList(list, world, query, c, { planner = false, ctx = null, ranker = null } = {}) {
  const verify = t => { const live = O.trueCost(world, query, t); return { pass: live <= c.limitUsd && satisfies(t, c), liveUsd: live }; };
  let r;
  if (planner) r = await vp.execute(list, verify, { want: 3, spare: 2, maxChecks: 8, maxSends: 20, similarity: ranker.similarity, ctx });
  else { const shown = [], failures = []; let checks = 0, rounds = 0, i = 0;
    while (shown.length < 3 && i < list.length && checks < 8) { const n = Math.min(3 - shown.length + 2, 8 - checks, list.length - i); rounds++;
      for (const t of list.slice(i, i + n)) { checks++; const v = verify(t); if (!v.pass) failures.push(t.key); else if (shown.length < 3) shown.push({ trip: t, liveUsd: v.liveUsd }); } i += n; }
    r = { shown, checks, rounds, failures, order: list.slice(0, checks) }; }
  const f = new Set(), h = new Set();
  for (const t of r.order) for (const k of vp.sendsOf(t)) (k[0] === 'F' ? f : h).add(k);
  return { ...r, ignav: f.size, nuitee: h.size };
}

async function runEngine(name, world, query, c, ctx, ranker) {
  const spec = world.spec, heap0 = process.memoryUsage().heapUsed, t0 = Date.now();
  const failed = !!spec.providerFailure;
  let candidates = [], ranked = [], extra = {}, serpUnits = 0, calRequests = 0;
  if (name === 'v1') {
    const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark' };
    const r = await opt.search(clean(query), { env, now: NOW, readRoutes: world.readRoutes, ...(spec.deadlineMs ? { timeBudgetMs: spec.deadlineMs } : {}) });
    candidates = (r.pool || r.tours || []).map(v1Trip);
    ranked = candidates; extra = { reason: r.reason || null };
  } else {
    const useCal = ['v2+calendar', 'v2-hybrid'].includes(name) && !failed, useSerp = ['v2+serpapi', 'v2-hybrid'].includes(name) && !failed;
    const cal = useCal ? world.calendar() : null, serp = useSerp ? world.serp() : null;
    calRequests = cal?.requests || 0; serpUnits = serp?.units || 0;
    const hybrid = name === 'v2-hybrid';
    const env = { PLANNER_V2_DEADLINE_MS: String(spec.deadlineMs || 2500), PLANNER_V2_MIN_TIER: hybrid ? 'budget' : 'standard' };
    const r = await v2.runV2(clean(query), { env, now: NOW, readRoutes: world.readRoutes, ...(cal ? { calendarMatrix: cal.matrix } : {}), ...(serp ? { discoveryRows: serp.rows } : {}),
      ...(hybrid ? { calibration: fitCalibration(world.pastObservations(), { nowMs: NOW }) } : {}), fallback: hybrid, providerFailure: failed });
    if (!r.ok) extra = { error: r.reason }; else {
      candidates = r.ranked.map(t => ({ ...t, estimateUsd: t.p50Usd })); ranked = candidates;
      extra = { optimality: r.scope.optimality, truncated: r.scope.truncated, cause: r.fallback.diagnosis.cause, guidance: !!r.fallback.guidance, approval: r.fallback.approval.length, timings: r.timings,
        automatic: r.fallback.automatic.length };
    }
  }
  const computeMs = Date.now() - t0, heapMb = Math.max(0, process.memoryUsage().heapUsed - heap0) / 1048576;
  const ver = await verifyList(ranked, world, query, c, { planner: name !== 'v1', ctx, ranker });
  return { name, computeMs, heapMb, candidates, ver, serpUnits, calRequests, extra };
}

async function runCase(k, ranker) {
  const world = W.createWorld(k.spec), c = constraints(world, k.query);
  const oracle = O.solve(world, k.query, { ...c, tiers: ['budget', 'standard'] });
  const party = normalizeParty(k.query), cities = new Map(world.cities.map(x => [x.code, x]));
  const ctx = { limitUsd: c.limitUsd, originCountry: world.origin.country, originPos: world.origin.pos, cities, party };
  const out = { id: k.id, tags: k.tags, oracle: { feasible: oracle.feasible, multiCity: oracle.multiCity, bestScore: oracle.best?.score ?? null, cheapestUsd: oracle.cheapestUsd, ms: oracle.ms }, engines: {} };
  for (const name of ['v1', 'v2-cached', 'v2+calendar', 'v2+serpapi', 'v2-hybrid']) {
    const e = await runEngine(name, world, k.query, c, ctx, ranker);
    const shown = e.ver.shown.map(s => s.trip), live = e.ver.shown.map(s => s.liveUsd);
    const feasibleCands = e.candidates.filter(t => satisfies(t, c) && O.trueCost(world, k.query, t) <= c.limitUsd);
    const truthScore = t => ranker.score({ ...t, p50Usd: O.trueCost(world, k.query, t), pWithinLimit: 1 }, ctx).score;
    out.engines[name] = {
      shown: shown.length, multiShown: shown.filter(t => t.cities.length > 1).length, candidates: e.candidates.length, feasibleCandidates: feasibleCands.length,
      checks: e.ver.checks, passes: e.ver.checks - e.ver.failures.length, rounds: e.ver.rounds, ignav: e.ver.ignav, nuitee: e.ver.nuitee, serpUnits: e.serpUnits, calRequests: e.calRequests,
      violations: shown.filter((t, i) => live[i] > c.limitUsd || !satisfies(t, c)).length,
      priceErrors: shown.map((t, i) => Math.abs(t.estimateUsd - live[i]) / live[i]),
      cities: new Set(shown.flatMap(t => t.cities)).size, countries: new Set(shown.flatMap(t => t.cities.map(x => W.BY_CODE.get(x)?.countryCode))).size,
      routes: shown.map(t => t.cities.join('>')), quality: oracle.best && shown.length ? Math.max(...shown.map(truthScore)) / oracle.best.score : null,
      computeMs: e.computeMs, heapMb: e.heapMb, ...e.extra
    };
  }
  return out;
}

const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const q = (a, p) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
const pct = x => x == null ? null : Math.round(x * 1000) / 10;
function summarise(results, consistency) {
  const out = {};
  for (const name of Object.keys(results[0].engines)) {
    const rows = results.map(r => ({ o: r.oracle, e: r.engines[name], tags: r.tags }));
    const feas = rows.filter(r => r.o.feasible > 0), multi = rows.filter(r => r.o.multiCity > 0 && !r.tags.includes('three-cities'));
    const errs = rows.flatMap(r => r.e.priceErrors), checks = rows.reduce((s, r) => s + r.e.checks, 0), passes = rows.reduce((s, r) => s + r.e.passes, 0);
    const ms = rows.map(r => r.e.computeMs), firstMs = rows.filter(r => r.e.shown).map(r => r.e.computeMs + ROUND_MS);
    const ign = rows.map(r => r.e.ignav), nui = rows.map(r => r.e.nuitee), serp = rows.map(r => r.e.serpUnits), cal = rows.map(r => r.e.calRequests / 1000);
    out[name] = {
      cases: rows.length, marketFeasibleCases: feas.length,
      availabilityPct: pct(feas.filter(r => r.e.shown > 0).length / feas.length),
      feasibilityRecallPct: pct(feas.filter(r => r.e.feasibleCandidates > 0).length / feas.length),
      usefulResponsePct: pct(rows.filter(r => r.e.shown > 0 || r.o.feasible === 0).length / rows.length),
      falseNoTrip: feas.filter(r => r.e.shown === 0).length,
      budgetViolations: rows.reduce((s, r) => s + r.e.violations, 0),
      meanCitiesShown: mean(rows.filter(r => r.e.shown).map(r => r.e.cities)), meanCountriesShown: mean(rows.filter(r => r.e.shown).map(r => r.e.countries)),
      consistencyPct: consistency?.[name] ?? null,
      medianPriceErrorPct: pct(q(errs, 0.5)), p90PriceErrorPct: pct(q(errs, 0.9)),
      liveVerificationSuccessPct: pct(checks ? passes / checks : null), checksPerSearch: Math.round(checks / rows.length * 10) / 10,
      multiCityAvailabilityPct: pct(multi.length ? multi.filter(r => r.e.multiShown > 0).length / multi.length : null),
      threeCityAvailabilityPct: pct((() => { const t = rows.filter(r => r.tags.includes('three-cities') && r.o.feasible); return t.length ? t.filter(r => r.e.shown).length / t.length : null; })()),
      meanQualityVsOraclePct: pct(mean(rows.map(r => r.e.quality).filter(x => x != null))),
      computeMs: { median: q(ms, 0.5), p95: q(ms, 0.95), max: Math.max(...ms) },
      modelledFirstResultMs: { median: q(firstMs, 0.5), p95: q(firstMs, 0.95) },
      heapMbMax: Math.round(Math.max(...rows.map(r => r.e.heapMb)) * 10) / 10,
      requestsPerSearch: { ignav: mean(ign), nuitee: mean(nui), serpapi: mean(serp), calendarAmortised: mean(cal) },
      estimatedSpendPerSearchUsd: Math.round((mean(ign) * COST.ignav + mean(serp) * COST.serpapi + mean(cal) * COST.ignav) * 10000) / 10000,
      truncatedCases: rows.filter(r => r.e.optimality === 'truncated').length
    };
  }
  return out;
}

// Same-day consistency: the source data drifts (as an hour later), the market does not; share of cases whose top
// shown route is among the rerun's shown routes.
async function consistency(list, ranker) {
  const out = {}, base = list.filter(k => k.tags.includes('normal')).slice(0, QUICK ? 4 : 16);
  const a = [], b = [];
  for (const k of base) { a.push(await runCase(k, ranker)); b.push(await runCase({ ...k, spec: { ...k.spec, drift: 'h1' } }, ranker)); }
  for (const name of Object.keys(a[0].engines)) { const pairs = a.map((r, i) => [r.engines[name].routes, b[i].engines[name].routes]).filter(([x]) => x.length);
    out[name] = pct(pairs.length ? pairs.filter(([x, y]) => y.includes(x[0])).length / pairs.length : null); }
  return out;
}

// Worldwide scale: every eligible destination, windows of 30 / 60 / 180 days, V2 hybrid data (cached + calendar).
async function scale() {
  const rows = [];
  for (const origin of ['Toronto (YYZ)', 'London (LHR)']) {
    const world = W.createWorld({ id: 'scale|' + origin, origin, month: '2026-12', monthsCount: 8, cities: 440 });
    const cal = world.calendar();
    for (const windowDays of [30, 60, 180]) for (const deadline of [2500, 10000]) {
      global.gc?.(); const h0 = process.memoryUsage().heapUsed;
      const r = await v2.runV2({ origin, budget: 4000, currency: 'CAD', adults: 1 }, { env: { PLANNER_V2_WINDOW_DAYS: String(windowDays), PLANNER_V2_DEADLINE_MS: String(deadline), PLANNER_V2_CITY_READS: '60' },
        now: NOW, readRoutes: world.readRoutes, calendarMatrix: cal.matrix, fallback: false });
      rows.push({ origin, windowDays, deadlineMs: deadline, ms: r.ms, timings: r.timings, destinations: r.scope.destinations, admissible: r.scope.admissible, searchedCities: r.scope.searchedCities,
        optimality: r.scope.optimality, truncated: r.scope.truncated, stages: r.scope.stages.map(s => `${s.cities}:${s.ms}ms:${s.labels}${s.truncated ? ':' + s.truncated : ''}`).join(' '),
        heapMb: Math.round((process.memoryUsage().heapUsed - h0) / 1048576), trips: r.ranked.length });
    }
  }
  return rows;
}

async function main() {
  const save = args.includes('--save') ? args[args.indexOf('--save') + 1] : null;
  const ranker = createRanker(), list = cases(), t0 = Date.now(), results = [];
  if (args.includes('--scale')) { const s = await scale(); console.table(s); if (save) write(save, { kind: 'scale', rows: s }); return; }
  for (const k of list) { results.push(await runCase(k, ranker)); process.stderr.write('.'); }
  const cons = await consistency(list, ranker);
  const summary = summarise(results, cons);
  const byTag = {}; for (const tag of [...new Set(results.flatMap(r => r.tags))]) byTag[tag] = summarise(results.filter(r => r.tags.includes(tag)));
  const report = { label: 'SYNTHETIC SIMULATION (no recorded or live prices)', generatedAt: new Date().toISOString(), cases: results.length, ms: Date.now() - t0, summary, byTag, results };
  console.log('\n' + JSON.stringify(summary, null, 1));
  if (save) write(save, report);
}
function write(name, obj) { const dir = path.join(__dirname, '../../.cache/v2-benchmark'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(obj, null, 1)); console.log('saved .cache/v2-benchmark/' + name + '.json'); }
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { cases, runCase, summarise, constraints, satisfies };
