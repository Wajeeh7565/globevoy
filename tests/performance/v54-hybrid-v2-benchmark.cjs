'use strict';
// GV-V54 Phase 6: Reproducible, cache-order-controlled matched V1 vs Hybrid V2 benchmark.
// Covers Toronto (YYZ), London (LHR), Dubai (DXB), and New York (JFK) across Dec 8 budget bands,
// solo/couple/family parties, flexible & fixed dates, and single-city & multi-city opportunities.
//
// STRICT SEPARATION OF EVIDENCE:
//   This harness runs OFFLINE SYNTHETIC REPLAY over deterministic v2-world.cjs markets + derived
//   AeroDataBox-format schedule fixtures. Zero paid API calls are made. Live production Dec 8 figures
//   are reported separately and never conflated with offline replay results.
//
// Usage: node tests/performance/v54-hybrid-v2-benchmark.cjs [--save]
const fs = require('node:fs');
const path = require('node:path');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const legacy = require('../../backend/services/domain/routing/multicity-routes');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { fitCalibration } = require('../../backend/services/domain/calibration/price-calibration');
const { normalizeParty } = require('../../backend/services/domain/pricing/traveller-pricing');
const sched = require('../../backend/services/domain/schedules/schedule-intelligence');
const W = require('./v2-world.cjs');
const O = require('./v2-oracle.cjs');

const NOW = W.NOW;
const MONTH = '2027-01';
const SAVE = process.argv.includes('--save');

function buildCases() {
  const list = [];
  const add = (id, origin, query, tags = [], spec = {}) => list.push({
    id, origin, tags,
    query: { origin, currency: 'CAD', adults: 1, month: MONTH, ...query },
    spec: { id, origin, month: MONTH, ...spec }
  });

  // 1. Recoverable Dec 8 configurations (6 matched cases)
  add('dec8|YYZ|2500|CAD|solo', 'Toronto (YYZ)', { budget: 2500, currency: 'CAD', adults: 1 }, ['dec8', 'solo', 'flexible', 'guest-want1']);
  add('dec8|YYZ|8000|CAD|solo', 'Toronto (YYZ)', { budget: 8000, currency: 'CAD', adults: 1 }, ['dec8', 'solo', 'flexible', 'high-budget']);
  add('dec8|DXB|8000|CAD|solo', 'Dubai (DXB)', { budget: 8000, currency: 'CAD', adults: 1 }, ['dec8', 'solo', 'flexible', 'high-budget']);
  add('dec8|LHR|1800|GBP|solo', 'London (LHR)', { budget: 1800, currency: 'GBP', adults: 1 }, ['dec8', 'solo', 'flexible']);
  add('dec8|JFK|1200|USD|solo', 'New York (JFK)', { budget: 1200, currency: 'USD', adults: 1 }, ['dec8', 'solo', 'flexible', 'low-budget']);
  add('dec8|JFK|2500|USD|solo', 'New York (JFK)', { budget: 2500, currency: 'USD', adults: 1 }, ['dec8', 'solo', 'flexible']);

  // 2. High-budget solo ambition cases (problem A: C$5,000+ shouldn't collapse to C$1,200)
  add('ambition|YYZ|5000|CAD|solo', 'Toronto (YYZ)', { budget: 5000, currency: 'CAD', adults: 1 }, ['solo', 'flexible', 'high-budget']);
  add('ambition|LHR|3500|GBP|solo', 'London (LHR)', { budget: 3500, currency: 'GBP', adults: 1 }, ['solo', 'flexible', 'high-budget']);
  add('ambition|DXB|4500|USD|solo', 'Dubai (DXB)', { budget: 4500, currency: 'USD', adults: 1 }, ['solo', 'flexible', 'high-budget']);
  add('ambition|JFK|4500|USD|solo', 'New York (JFK)', { budget: 4500, currency: 'USD', adults: 1 }, ['solo', 'flexible', 'high-budget']);

  // 3. Couples across all 4 origins
  add('couple|YYZ|5000|CAD', 'Toronto (YYZ)', { budget: 5000, currency: 'CAD', adults: 2 }, ['couple', 'flexible', 'high-budget']);
  add('couple|LHR|3200|GBP', 'London (LHR)', { budget: 3200, currency: 'GBP', adults: 2 }, ['couple', 'flexible']);
  add('couple|DXB|4500|USD', 'Dubai (DXB)', { budget: 4500, currency: 'USD', adults: 2 }, ['couple', 'flexible']);
  add('couple|JFK|4500|USD', 'New York (JFK)', { budget: 4500, currency: 'USD', adults: 2 }, ['couple', 'flexible']);

  // 4. Families (2 adults + 2 children) across all 4 origins
  add('family|YYZ|7500|CAD', 'Toronto (YYZ)', { budget: 7500, currency: 'CAD', adults: 2, children: 2 }, ['family', 'flexible', 'high-budget']);
  add('family|LHR|5000|GBP', 'London (LHR)', { budget: 5000, currency: 'GBP', adults: 2, children: 2 }, ['family', 'flexible', 'high-budget']);
  add('family|DXB|7500|USD', 'Dubai (DXB)', { budget: 7500, currency: 'USD', adults: 2, children: 2 }, ['family', 'flexible', 'high-budget']);
  add('family|JFK|7000|USD', 'New York (JFK)', { budget: 7000, currency: 'USD', adults: 2, children: 2 }, ['family', 'flexible', 'high-budget']);

  // 5. Fixed / restricted dates across all 4 origins
  add('fixed|YYZ|3000|CAD', 'Toronto (YYZ)', { budget: 3000, currency: 'CAD', adults: 1, departureDate: `${MONTH}-10`, nights: 7, month: undefined }, ['solo', 'fixed']);
  add('fixed|LHR|2200|GBP', 'London (LHR)', { budget: 2200, currency: 'GBP', adults: 1, departureDate: `${MONTH}-12`, nights: 7, month: undefined }, ['solo', 'fixed']);
  add('fixed|DXB|3500|USD', 'Dubai (DXB)', { budget: 3500, currency: 'USD', adults: 1, departureDate: `${MONTH}-14`, nights: 7, month: undefined }, ['solo', 'fixed']);
  add('fixed|JFK|3000|USD', 'New York (JFK)', { budget: 3000, currency: 'USD', adults: 1, departureDate: `${MONTH}-16`, nights: 7, month: undefined }, ['solo', 'fixed']);

  // 6. Explicit multi-city cases
  add('multi2|YYZ|4000|CAD', 'Toronto (YYZ)', { budget: 4000, currency: 'CAD', adults: 1, destinationCount: 2 }, ['solo', 'multi-target', 'high-budget']);
  add('multi3|LHR|3500|GBP', 'London (LHR)', { budget: 3500, currency: 'GBP', adults: 1, destinationCount: 3 }, ['solo', 'multi-target', 'high-budget']);
  return list;
}

const clean = q => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined));

function constraints(world, query) {
  const budgetUsd = legacy._internal.normalizeBudgetUsd(query);
  const limitUsd = budgetUsd * 0.9;
  if (query.departureDate) return { dates: [query.departureDate], minDays: query.nights, maxDays: query.nights, maxCities: 3, exactCities: query.destinationCount || null, budgetUsd, limitUsd };
  return { dates: world.days(MONTH), minDays: 4, maxDays: 10, maxCities: 3, exactCities: query.destinationCount || null, budgetUsd, limitUsd };
}
const satisfies = (trip, c) => {
  const days = Math.round((Date.parse(trip.legs.at(-1).date) - Date.parse(trip.start)) / 86400e3);
  return c.dates.includes(trip.start) && (c.minDays !== c.maxDays || days === c.minDays) && (!c.exactCities || trip.cities.length === c.exactCities);
};

// Build permitted derived AeroDataBox-format schedule stats from the synthetic world's connectivity (deterministic, offline).
function buildWorldScheduleDataset(world) {
  const days = world.days(MONTH).slice(0, 7);
  const airports = [world.origin.code, ...world.cities.slice(0, 12).map(c => c.code)];
  const windows = [];
  for (const airport of airports) for (const localDate of days) windows.push({ airport, localDate, status: 'ok' });
  const operations = [];
  const cityPos = new Map([[world.origin.code, world.origin.pos], ...world.cities.map(c => [c.code, { latitude: c.latitude, longitude: c.longitude }])]);
  const km = (a, b) => {
    const p1 = cityPos.get(a), p2 = cityPos.get(b);
    if (!p1 || !p2) return 1500;
    const toR = x => x * Math.PI / 180, dLat = toR(p2.latitude - p1.latitude), dLon = toR(p2.longitude - p1.longitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(p1.latitude)) * Math.cos(toR(p2.latitude)) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h));
  };
  for (const from of airports) {
    for (const to of airports) {
      if (from === to) continue;
      const dKm = km(from, to);
      const dur = Math.round(60 + dKm / 12.5);
      // Long eastbound flights arrive next day (+1); medium/short daytime daily with 2 carriers; some thin pairs infrequent late-night
      const p1 = cityPos.get(from), p2 = cityPos.get(to);
      const eastboundLong = p1 && p2 && dKm > 4500 && (p2.longitude - p1.longitude) > 40;
      const hash = [...(from + to)].reduce((s, ch) => s + ch.charCodeAt(0), 0);
      const thin = dKm > 1500 && dKm < 4500 && (hash % 5 === 0);
      const activeDays = thin ? [days[1], days[4]] : days;
      for (const d of activeDays) {
        if (eastboundLong) {
          const next = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
          operations.push({ from, to, departureLocal: `${d}T21:15`, arrivalLocal: `${next}T09:10`, durationMin: dur, operator: 'A1', operatorResolved: true });
          operations.push({ from, to, departureLocal: `${d}T22:00`, arrivalLocal: `${next}T09:55`, durationMin: dur, operator: 'A2', operatorResolved: true });
        } else if (thin) {
          operations.push({ from, to, departureLocal: `${d}T21:30`, arrivalLocal: `${d}T23:50`, durationMin: dur, operator: 'A3', operatorResolved: true });
        } else {
          operations.push({ from, to, departureLocal: `${d}T10:00`, arrivalLocal: `${d}T12:30`, durationMin: dur, operator: 'A1', operatorResolved: true });
          operations.push({ from, to, departureLocal: `${d}T15:30`, arrivalLocal: `${d}T18:00`, durationMin: dur, operator: 'A2', operatorResolved: true });
        }
      }
    }
  }
  return sched.deriveRouteStats({
    operations, windows,
    provenance: { provider: 'aerodatabox-synthetic', collectedFrom: days[0], collectedTo: days[6], observedAt: new Date(NOW).toISOString() },
    derivedAt: new Date(NOW).toISOString(), expiryDays: 90
  });
}

function v1Trip(t) {
  const legs = t.legs.map(l => ({ from: l.providerDateEvidence?.origin, to: l.providerDateEvidence?.destination, date: l.departureDate, stops: l.stops, durationMinutes: l.durationMinutes }));
  const stays = t.stops.map((s, i) => ({ city: W.CODE_OF_CITYID.get(s.cityId) || s.cityId, checkIn: legs[i].date, nights: Math.round((Date.parse(legs[i + 1].date) - Date.parse(legs[i].date)) / 86400e3), tier: 'standard' }));
  return { cities: stays.map(s => s.city), legs, stays, start: legs[0].date, estimateUsd: Number(t.estimatedTotalUsd) || 0, key: stays.map(s => `${s.city}:${s.checkIn}:${s.nights}`).join('|') };
}

async function verifyList(list, world, query, c, { planner = false, ignavEfficient = false, want = 3, ctx = null, ranker = null } = {}) {
  const verify = t => {
    const live = O.trueCost(world, query, t);
    const totalNights = t.stays.reduce((s, st) => s + st.nights, 0);
    // Reject trips with < 2 nights per stop or exceeding protected budget or violating date/city constraints
    const minNightsOk = t.stays.every(st => st.nights >= 2);
    return { pass: live <= c.limitUsd && satisfies(t, c) && minNightsOk && totalNights >= 2, liveUsd: live };
  };
  let r;
  if (planner) {
    r = await vp.execute(list, verify, { want, spare: want > 1 ? 2 : 1, maxChecks: 8, maxSends: 20, similarity: ranker.similarity, ctx, hotelPrefetch: true, ignavEfficient });
  } else {
    const shown = [], failures = [];
    let checks = 0, rounds = 0, i = 0;
    const roundExtra = want === 1 ? 2 : 2; // V1 guest round 1 checks 3 (1+2), member checks 5 (3+2)
    while (shown.length < want && i < list.length && checks < 8) {
      const n = Math.min(want - shown.length + roundExtra, 8 - checks, list.length - i);
      rounds++;
      for (const t of list.slice(i, i + n)) {
        checks++;
        const v = verify(t);
        if (!v.pass) failures.push(t.key);
        else if (shown.length < want) shown.push({ trip: t, liveUsd: v.liveUsd });
      }
      i += n;
    }
    r = { shown, checks, rounds, failures, order: list.slice(0, checks) };
  }
  const f = new Set(), h = new Set();
  for (const t of r.order) for (const k of vp.sendsOf(t)) (k[0] === 'F' ? f : h).add(k);
  return { ...r, ignav: f.size, nuitee: h.size };
}

async function runArm(armName, world, query, c, ctx, ranker, scheduleDataset) {
  const want = 1; // guest primary action (1 displayed trip) + we also track member (want=3) separately below
  const rss0 = process.memoryUsage().rss;
  const t0 = performance.now();
  let candidates = [], extra = {};

  if (armName === 'v1') {
    const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark', FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_MAX_STOPS: '2' };
    const r = await opt.search(clean(query), { env, now: NOW, readRoutes: world.readRoutes });
    candidates = (r.pool || r.tours || []).map(v1Trip);
    extra = { reason: r.reason || null };
  } else {
    const isV54 = armName !== 'v2-baseline';
    const schedMode = armName === 'v2-hybrid-v54-on' ? 'on' : armName === 'v2-hybrid-v54-shadow' ? 'shadow' : 'off';
    const cal = world.calendar();
    const env = {
      PLANNER_V2_DEADLINE_MS: '3000',
      PLANNER_V2_MIN_TIER: 'budget',
      PLANNER_V2_HOTEL_PREFETCH: 'on',
      ...(isV54 ? { PLANNER_V2_QUALITY_V54: 'on', PLANNER_V2_DIVERSE_READS: 'on', FARE_MAP_TARGET_BAND: '80-88' } : {}),
      ...(schedMode !== 'off' ? { SCHEDULE_PRESCREEN: schedMode } : {})
    };
    const r = await v2.runV2(clean(query), {
      env, now: NOW, readRoutes: world.readRoutes,
      calendarMatrix: cal.matrix,
      calibration: fitCalibration(world.pastObservations(), { nowMs: NOW }),
      fallback: true,
      ...(schedMode !== 'off' ? { scheduleDataset } : {})
    });
    if (!r.ok) extra = { error: r.reason };
    else {
      candidates = r.order.map(t => ({ ...t, estimateUsd: t.p50Usd }));
      extra = { schedulePrescreen: r.schedulePrescreen || null, feasibility: r.feasibility || null };
    }
  }

  const computeMs = performance.now() - t0;
  const rssMb = process.memoryUsage().rss / 1048576;
  const rssDeltaMb = Math.max(0, (process.memoryUsage().rss - rss0) / 1048576);
  const ignavEfficient = armName !== 'v1' && armName !== 'v2-baseline';
  const verGuest = await verifyList(candidates, world, query, c, { planner: armName !== 'v1', ignavEfficient, want: 1, ctx, ranker });
  const verMember = await verifyList(candidates, world, query, c, { planner: armName !== 'v1', ignavEfficient, want: 3, ctx, ranker });

  const summarize = ver => {
    const shown = ver.shown.map(s => s.trip);
    const live = ver.shown.map(s => s.liveUsd);
    const truthScores = shown.map((t, i) => ranker.score({ ...t, p50Usd: live[i], pWithinLimit: 1 }, ctx).score);
    const legs = shown.flatMap(t => t.legs || []);
    const stops = shown.flatMap(t => t.stays || []);
    const totalNights = shown.length ? shown.reduce((s, t) => s + t.stays.reduce((a, b) => a + b.nights, 0), 0) / shown.length : 0;
    const meanDur = legs.length ? legs.reduce((s, l) => s + (Number(l.durationMinutes) || 0), 0) / legs.length : 0;
    const meanStops = legs.length ? legs.reduce((s, l) => s + (Number(l.stops) || 0), 0) / legs.length : 0;
    return {
      success: shown.length > 0,
      shownCount: shown.length,
      multiCityCount: shown.filter(t => t.cities.length >= 2).length,
      routes: shown.map(t => t.cities.join('>')),
      cities: shown.flatMap(t => t.cities),
      liveUsd: live.map(Math.round),
      budgetUtil: shown.length ? live[0] / c.budgetUsd : null,
      violations: shown.filter((t, i) => live[i] > c.limitUsd || !satisfies(t, c)).length,
      experienceScore: truthScores.length ? truthScores.reduce((a, b) => a + b, 0) / truthScores.length : null,
      meanNights: totalNights,
      meanLegDurationMin: meanDur,
      meanLegStops: meanStops,
      checks: ver.checks,
      failures: ver.failures.length,
      rounds: ver.rounds,
      ignav: ver.ignav,
      nuitee: ver.nuitee
    };
  };

  return { armName, computeMs, rssMb, rssDeltaMb, guest: summarize(verGuest), member: summarize(verMember), extra };
}

function pct(arr, p) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
}

function aggregate(results, armName, mode = 'guest') {
  const rows = results.map(r => ({ ...r.arms[armName][mode], computeMs: r.arms[armName].computeMs, rssMb: r.arms[armName].rssMb, tags: r.tags }));
  const ok = rows.filter(r => r.success);
  const hi = ok.filter(r => r.tags.includes('high-budget'));
  const cityCounts = new Map();
  for (const r of ok) for (const c of r.cities) cityCounts.set(c, (cityCounts.get(c) || 0) + 1);
  const totalCitySlots = [...cityCounts.values()].reduce((a, b) => a + b, 0);
  const topCityShare = totalCitySlots ? Math.max(...cityCounts.values()) / totalCitySlots : 0;
  const totalIgnav = rows.reduce((s, r) => s + r.ignav, 0);
  const totalShown = rows.reduce((s, r) => s + r.shownCount, 0);
  const totalChecks = rows.reduce((s, r) => s + r.checks, 0);
  const totalFailures = rows.reduce((s, r) => s + r.failures, 0);
  const avg = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  return {
    cases: rows.length,
    successRatePct: Number((ok.length / rows.length * 100).toFixed(1)),
    multiCityRatePct: Number((ok.filter(r => r.multiCityCount > 0).length / Math.max(1, ok.length) * 100).toFixed(1)),
    uniqueDestinations: cityCounts.size,
    topDestinationSharePct: Number((topCityShare * 100).toFixed(1)),
    meanExperienceScore: Number(avg(ok.map(r => r.experienceScore)).toFixed(3)),
    budgetViolations: rows.reduce((s, r) => s + r.violations, 0),
    meanBudgetUtilPct: Number((avg(ok.map(r => r.budgetUtil)) * 100).toFixed(1)),
    highBudgetUtilPct: Number((avg(hi.map(r => r.budgetUtil)) * 100).toFixed(1)),
    meanNights: Number(avg(ok.map(r => r.meanNights)).toFixed(2)),
    meanLegDurationMin: Number(avg(ok.map(r => r.meanLegDurationMin)).toFixed(0)),
    meanLegStops: Number(avg(ok.map(r => r.meanLegStops)).toFixed(2)),
    verificationFailRatePct: Number((totalFailures / Math.max(1, totalChecks) * 100).toFixed(1)),
    ignavPerSearch: Number((totalIgnav / rows.length).toFixed(2)),
    ignavPerVerifiedTrip: Number((totalIgnav / Math.max(1, totalShown)).toFixed(2)),
    ignavP95: pct(rows.map(r => r.ignav), 0.95),
    computeMedianMs: Number(pct(rows.map(r => r.computeMs), 0.5).toFixed(1)),
    computeP95Ms: Number(pct(rows.map(r => r.computeMs), 0.95).toFixed(1)),
    peakRssMb: Number(Math.max(...rows.map(r => r.rssMb)).toFixed(1))
  };
}

async function main() {
  const ranker = createRanker();
  const cases = buildCases();
  const ARMS = ['v1', 'v2-baseline', 'v2-hybrid-v54-shadow', 'v2-hybrid-v54-on'];
  const results = [];

  for (let i = 0; i < cases.length; i++) {
    const k = cases[i];
    // Alternating arm order per case to eliminate cache/JIT order bias
    const order = i % 2 === 0 ? ARMS : ARMS.slice().reverse();
    const arms = {};
    let originCode = '';
    for (const arm of order) {
      // Fresh isolated world instance per arm so no shared mutable cache leaks across arms
      const world = W.createWorld(k.spec);
      originCode = world.origin.code;
      const c = constraints(world, k.query);
      const party = normalizeParty(k.query);
      const cities = new Map(world.cities.map(x => [x.code, x]));
      const ctx = { limitUsd: c.limitUsd, originCountry: world.origin.country, originPos: world.origin.pos, cities, party };
      const scheduleDataset = buildWorldScheduleDataset(world);
      arms[arm] = await runArm(arm, world, k.query, c, ctx, ranker, scheduleDataset);
    }
    results.push({ id: k.id, origin: k.origin, originCode, tags: k.tags, query: clean(k.query), arms });
  }

  const summary = {
    meta: {
      kind: 'offline-synthetic-replay',
      cases: cases.length,
      origins: ['YYZ', 'LHR', 'DXB', 'JFK'],
      cacheOrderControlled: true,
      generatedAt: new Date().toISOString()
    },
    guest: Object.fromEntries(ARMS.map(a => [a, aggregate(results, a, 'guest')])),
    member: Object.fromEntries(ARMS.map(a => [a, aggregate(results, a, 'member')])),
    examples: results.filter(r => ['dec8|YYZ|2500|CAD|solo', 'ambition|YYZ|5000|CAD|solo', 'dec8|LHR|1800|GBP|solo', 'dec8|DXB|8000|CAD|solo', 'dec8|JFK|2500|USD|solo', 'family|YYZ|7500|CAD'].includes(r.id)).map(r => ({
      id: r.id,
      v1: { routes: r.arms.v1.guest.routes, liveUsd: r.arms.v1.guest.liveUsd, ignav: r.arms.v1.guest.ignav, exp: r.arms.v1.guest.experienceScore },
      v2Baseline: { routes: r.arms['v2-baseline'].guest.routes, liveUsd: r.arms['v2-baseline'].guest.liveUsd, ignav: r.arms['v2-baseline'].guest.ignav, exp: r.arms['v2-baseline'].guest.experienceScore },
      v2HybridV54: { routes: r.arms['v2-hybrid-v54-on'].guest.routes, liveUsd: r.arms['v2-hybrid-v54-on'].guest.liveUsd, ignav: r.arms['v2-hybrid-v54-on'].guest.ignav, exp: r.arms['v2-hybrid-v54-on'].guest.experienceScore }
    }))
  };

  console.log('=== GUEST (want=1) SUMMARY ===');
  console.table(summary.guest);
  console.log('=== MEMBER (want=3) SUMMARY ===');
  console.table(summary.member);
  console.log('=== BEFORE / AFTER EXAMPLES (Guest) ===');
  for (const ex of summary.examples) {
    console.log(`${ex.id}\n  V1:          ${JSON.stringify(ex.v1)}\n  V2-base:     ${JSON.stringify(ex.v2Baseline)}\n  V2-V54-on:   ${JSON.stringify(ex.v2HybridV54)}`);
  }

  if (SAVE) {
    const dir = path.join(process.cwd(), '.cache', 'v54-benchmark');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'v54-hybrid-v2-report.json'), JSON.stringify({ summary, results }, null, 2));
    console.log('Saved report to .cache/v54-benchmark/v54-hybrid-v2-report.json');
  }
}

main().catch(err => { console.error(err); process.exit(1); });
