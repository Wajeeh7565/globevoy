'use strict';
// GV-REC-V2-012: the V2 joint planner on synthetic and hand-built instances. Exhaustive enumeration (a beam of
// unlimited width) is the oracle the Pareto DP is checked against.
const test = require('node:test');
const assert = require('node:assert/strict');
const { paretoDp, beamSearch, _internal } = require('../../backend/services/domain/planner-v2/planner-core');
const planner = require('../../backend/services/domain/planner-v2/planner');
const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
const { synthetic, addDays } = require('../performance/planner-v2-synthetic.cjs');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { createHotelPrior } = require('../../backend/services/domain/pricing/hotel-prior');
const { fitCalibration } = require('../../backend/services/domain/calibration/price-calibration');

const sig = t => t && `${t.key}|${t.legs.map(l => l.date).join(',')}`;
const EXHAUSTIVE = { beamWidth: Infinity };

test('Pareto DP finds exactly the optimum and the full Pareto front of exhaustive search (6 seeded instances)', () => {
  let dominated = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { instance } = synthetic(seed, { cities: 7, days: 6, neighbours: 4 });
    const q = { budgetUsd: 1800 + seed * 150 }, o = { maxCities: 3, minDays: 3, maxDays: 9 };
    const dp = paretoDp(instance, q, o), all = beamSearch(instance, q, { ...o, ...EXHAUSTIVE });
    assert.ok(all.best, 'instance has feasible trips (seed ' + seed + ')');
    assert.equal(dp.best.utility, all.best.utility, 'seed ' + seed);
    assert.deepEqual(dp.pareto.map(t => [t.planningUsd, t.utility]), all.pareto.map(t => [t.planningUsd, t.utility]), 'Pareto front, seed ' + seed);
    assert.ok(dp.stats.labels <= all.stats.labels);
    assert.equal(dp.stats.capped, false);
    dominated += dp.stats.dominated;
  }
  assert.ok(dominated > 1000, 'dominance pruned labels without losing the optimum or the front: ' + dominated);
});

test('every trip returned meets the chance constraint, the day window and the stay limits', () => {
  const { instance } = synthetic(9, { cities: 8, days: 7 });
  const r = paretoDp(instance, { budgetUsd: 2500 }, { maxCities: 3, minDays: 4, maxDays: 10, alpha: 0.85 });
  assert.ok(r.all.length > 10);
  for (const t of r.all) {
    assert.ok(t.planningUsd <= r.limitUsd + 0.01 && t.pWithinLimit >= 0.85 - 1e-6, t.key);
    assert.ok(t.days >= 4 && t.days <= 10);
    for (const s of t.stays) { const c = instance.cities.get(s.city); assert.ok(s.nights >= c.minNights && s.nights <= c.maxNights); }
    assert.equal(t.legs[0].from, 'ORG'); assert.equal(t.legs.at(-1).to, 'ORG');
    t.legs.slice(1).forEach((l, i) => assert.equal(l.date, addDays(t.stays[i].checkIn, t.stays[i].nights), 'each leg departs the day the stay ends'));
    assert.ok(t.legs.every(l => l.estimateOnly && l.verificationRequired) && t.stays.every(s => s.estimateOnly && s.verificationRequired));
  }
  const strict = paretoDp(instance, { budgetUsd: 2500 }, { maxCities: 3, minDays: 4, maxDays: 10, alpha: 0.98 });
  assert.ok(strict.all.length < r.all.length, 'a stricter alpha leaves fewer trips');
});

// Hand-built: home H; A is cheap to reach but dull, B is dearer but valuable, C is reachable from both.
function trap({ valueB = 3 } = {}) {
  const dates = ['2027-05-01', '2027-05-02'];
  const price = { 'H>A': 100, 'H>B': 400, 'A>C': 100, 'B>C': 100, 'C>H': 150, 'A>H': 150, 'B>H': 300, 'A>B': 100, 'B>A': 100 };
  const cities = new Map([['A', 0.3], ['B', valueB], ['C', 1]].map(([code, v]) => [code, { code, countryCode: code, value: () => v, minNights: 2, maxNights: 2, depth: 0.8 }]));
  return { origin: 'H', dates, cities, neighbours: c => c === 'H' ? ['A', 'B'] : ['A', 'B', 'C', 'H'].filter(x => x !== c),
    fare: (a, b) => price[a + '>' + b] ? { mu: Math.log(price[a + '>' + b]), sd: 0.05, medianUsd: price[a + '>' + b], stops: 0 } : null,
    stay: (c, d, n) => ({ mu: Math.log(50 * n), sd: 0.05, medianUsd: 50 * n }) };
}

test('the state is not "cheapest route per city and date": a dearer arrival with more value survives and wins', () => {
  const inst = trap(), q = { budgetUsd: 2000 }, o = { maxCities: 2, minDays: 4, maxDays: 4 };
  const dp = paretoDp(inst, q, o);
  // Cheapest way to arrive in C on day 3 is via A (H>A 100 + A>C 100); via B costs more but B is worth far more.
  assert.deepEqual(dp.best.cities, ['B', 'C']);
  assert.ok(dp.pareto.some(t => t.cities.join() === 'A,C'), 'the cheaper trip stays on the Pareto front too');
  const narrow = beamSearch(inst, q, { ...o, beamWidth: 1, beamCostWeight: 5 });
  assert.notDeepEqual(narrow.best?.cities, ['B', 'C'], 'a width-1 beam that weighs cost drops the B branch at the first city');
});

test('departure, intercity dates and nights are chosen jointly: the cheap date wins even if it changes the split', () => {
  const dates = ['2027-06-01', '2027-06-02', '2027-06-03'];
  const cities = new Map(['X', 'Y'].map(code => [code, { code, countryCode: code, value: () => 1, minNights: 1, maxNights: 4, depth: 0.8 }]));
  const fareOn = { 'H>X@2027-06-02': 120, 'X>Y@2027-06-05': 60, 'Y>H@2027-06-08': 130 };
  const inst = { origin: 'H', dates, cities, neighbours: c => c === 'H' ? ['X', 'Y'] : ['X', 'Y', 'H'].filter(x => x !== c),
    fare: (a, b, d) => { const p = fareOn[`${a}>${b}@${d}`] || 600; return { mu: Math.log(p), sd: 0.05, medianUsd: p, stops: 0 }; },
    stay: (c, d, n) => ({ mu: Math.log(60 * n), sd: 0.05, medianUsd: 60 * n }) };
  const r = paretoDp(inst, { budgetUsd: 1500 }, { maxCities: 2, minDays: 6, maxDays: 6 });
  assert.deepEqual(r.best.legs.map(l => l.date), ['2027-06-02', '2027-06-05', '2027-06-08']);
  assert.deepEqual(r.best.stays.map(s => s.nights), [3, 3]);
});

test('stays have diminishing returns: two cities beat one long stay of equal value', () => {
  assert.ok(_internal.concaveNights(6, 0.8) < 2 * _internal.concaveNights(3, 0.8));
  const { instance } = synthetic(21, { cities: 6, days: 5, sd: 0.05 });
  for (const c of instance.cities.values()) { c.minNights = 1; c.maxNights = 8; c.depth = 0.6; }
  const r = paretoDp(instance, { budgetUsd: 6000 }, { maxCities: 3, minDays: 6, maxDays: 6 });
  assert.ok(r.best.cities.length >= 2);
});

test('recommendations are deterministic and diverse; per-shape bests are reported', () => {
  const { instance } = synthetic(5, { cities: 9, days: 6 });
  const q = { budgetUsd: 2600 }, o = { maxCities: 3, minDays: 3, maxDays: 9, topN: 4 };
  const a = paretoDp(instance, q, o), b = paretoDp(instance, q, o);
  assert.deepEqual(a.recommended.map(sig), b.recommended.map(sig));
  assert.equal(a.recommended[0].key, a.best.key, 'the best trip leads');
  const firsts = new Set(a.recommended.map(t => t.cities.join()));
  assert.equal(firsts.size, a.recommended.length, 'no two recommendations share the same route');
  assert.ok(Object.keys(a.byShape).length >= 2);
});

test('the label cap is reported, never silent', () => {
  const { instance } = synthetic(3, { cities: 8, days: 6 });
  const r = paretoDp(instance, { budgetUsd: 3000 }, { maxCities: 3, maxDays: 9, minDays: 3, maxLabels: 50 });
  assert.equal(r.stats.capped, true);
});

test('flag: off never runs V2; shadow runs it but serves the current engine; on serves V2; errors fall back', async () => {
  const { instance } = synthetic(2, { cities: 6, days: 5 });
  let calls = 0; const fallback = async () => { calls++; return { from: 'current' }; };
  const q = { budgetUsd: 2500 }, options = { maxCities: 2, minDays: 3, maxDays: 8 };
  const off = await planner.planWithFallback(q, { env: {}, instance, fallback, options });
  assert.deepEqual([off.source, off.v2], ['current-engine', null]);
  const shadow = await planner.planWithFallback(q, { env: { PLANNER_V2: 'shadow' }, instance, fallback, options });
  assert.equal(shadow.source, 'current-engine'); assert.ok(shadow.v2.best);
  const on = await planner.planWithFallback(q, { env: { PLANNER_V2: 'on' }, instance, fallback, options });
  assert.equal(on.source, 'planner-v2');
  const broken = await planner.planWithFallback(q, { env: { PLANNER_V2: 'on' }, instance: { ...instance, fare: () => { throw new Error('boom'); } }, fallback, options });
  assert.equal(broken.source, 'current-engine');
  const none = await planner.planWithFallback({ budgetUsd: 10 }, { env: { PLANNER_V2: 'on' }, instance, fallback, options });
  assert.equal(none.source, 'current-engine', 'no feasible trip: current engine');
  assert.equal(calls, 4);
  assert.equal(planner.mode({ PLANNER_V2: 'yes' }), 'off');
});

test('instance from GlobeVoy data: calendar x party fare units, calibration, stale spread, hotel prior stays', () => {
  const NOW = Date.parse('2027-02-01T00:00:00Z'), fresh = new Date(NOW - 86400000).toISOString(), old = new Date(NOW - 10 * 86400000).toISOString();
  const m = createCalendarMatrix();
  const days = Array.from({ length: 20 }, (_, i) => addDays('2027-03-01', i));
  for (const d of days) {
    m.put({ from: 'YYZ', to: 'LIS', date: d, priceUsd: 400, stops: null, maxStops: 1, observedAt: fresh });
    m.put({ from: 'LIS', to: 'MAD', date: d, priceUsd: 60, stops: 0, observedAt: fresh });
    m.put({ from: 'MAD', to: 'YYZ', date: d, priceUsd: 450, stops: 1, observedAt: old });
    m.put({ from: 'LIS', to: 'YYZ', date: d, priceUsd: 420, stops: 0, observedAt: fresh });
  }
  const catalogue = [{ code: 'LIS', countryCode: 'PT', region: 'southern-europe', value: 1.2, minNights: 2, maxNights: 5, depth: 0.85 },
    { code: 'MAD', countryCode: 'ES', region: 'southern-europe', value: 1.1, minNights: 2, maxNights: 5, depth: 0.85 }];
  const hotelPrior = createHotelPrior({ baseNightly: c => ({ LIS: 84, MAD: 90 })[c.code] });
  const obs = Array.from({ length: 30 }, (_, i) => ({ source: 'ignav-calendar', route: 'r_LIS_MAD_c', planUsd: 120, liveUsd: 120 * (1.2 + (i % 3) * 0.01), at: NOW }));
  const inst = buildInstance({ origin: 'YYZ', dates: days.slice(0, 7), matrix: m, catalogue, hotelPrior, calibration: fitCalibration(obs, { nowMs: NOW }), query: { adults: 2 }, nowMs: NOW });
  const out = inst.fare('YYZ', 'LIS', '2027-03-02');
  assert.deepEqual([out.stops, out.freshness, out.calibrated, out.observedPriceUsd], [1, 'fresh', true, 400], 'stops from max_stops');
  assert.ok(Math.abs(out.medianUsd - 800 * 1.21) < 15, 'two adults (800) x the calendar source ratio (route never observed): ' + out.medianUsd);
  const cal = inst.fare('LIS', 'MAD', '2027-03-04');
  assert.ok(Math.abs(cal.medianUsd - 120 * 1.21) < 3 && cal.calibrated, String(cal.medianUsd));
  const stale = inst.fare('MAD', 'YYZ', '2027-03-08');
  assert.equal(stale.freshness, 'stale');
  assert.ok(Math.abs(stale.medianUsd - 990 * 1.21) < 20, 'stale margin 10% then calibrated: ' + stale.medianUsd);
  assert.ok(stale.sd > out.sd);
  assert.deepEqual(inst.neighbours('LIS'), ['MAD', 'YYZ']);
  const s = inst.stay('LIS', '2027-03-02', 3);
  assert.equal(s.rooms, 1); assert.equal(s.tier, 'budget');
  const r = paretoDp(inst, { budgetUsd: 4000 }, { maxCities: 2, minDays: 4, maxDays: 10 });
  assert.ok(r.best && r.byShape[1] && r.byShape[2], 'one- and two-city trips planned');
  assert.ok(r.best.legs.every(l => l.source === 'ignav-calendar' && l.verificationRequired));
});
