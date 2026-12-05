'use strict';
// GV-REC-V2 hands-on fixes (3 December 2026): flight calibration setting, budget guidance on low budgets, served/dropped
// detail in the planner-v2 log line, quicker trips checked first, and the quota refusal's error kind.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const cal = require('../../backend/services/domain/planner-v2/flight-calibration');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const fb = require('../../backend/services/domain/planner-v2/fallback-explorer');
const quota = require('../../backend/services/providers/shared/provider-quota');
const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;

const rows = I.rows().filter(I.eligible), pos = new Map(rows.map(r => [I.code(r), r.unifiedRegistry]));
const near = ['CHI', 'NYC', 'BOS', 'WAS', 'MIA', 'YVR', 'YUL', 'PHL'].filter(c => pos.has(c));
const home = { latitude: 43.65, longitude: -79.38 };
const km = (a, b) => { const t = x => x * Math.PI / 180, dl = t(b.latitude - a.latitude), dn = t(b.longitude - a.longitude);
  return 12742 * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(t(a.latitude)) * Math.cos(t(b.latitude)) * Math.sin(dn / 2) ** 2)); };
const readRoutes = async (o, m) => { const a = o === 'YTO' ? home : pos.get(o); if (!a) return []; const out = [];
  for (const c of [...near, 'YTO']) { if (c === o) continue; const b = c === 'YTO' ? home : pos.get(c);
    for (const d of ['05', '12', '19', '26']) out.push({ origin: o, destination: c, departureDate: `${m}-${d}`, priceUsd: Math.round(45 + km(a, b) * 0.075), stops: 0, durationMinutes: 90, observedAt: new Date().toISOString() }); }
  return out; };
const query = { origin: 'Toronto (YTO)', budget: 2500, currency: 'CAD', adults: 1 };
const engine = async () => ({ ok: true, supported: true, tours: [{ stops: [{ cityId: 'v1' }], legs: [] }], pool: [{ stops: [{ cityId: 'v1' }], legs: [] }], diagnostics: {} });
const emptyEngine = async () => ({ ok: true, supported: true, tours: [], pool: [], requested: { budgetUsd: 100 }, diagnostics: {} });

// --- flight calibration -------------------------------------------------------------------------------------------
test('calibration setting: parsed, predicts plan x ratio, unset means none', () => {
  assert.equal(cal.fromSetting(''), null); assert.equal(cal.fromSetting(undefined), null);
  const c = cal.fromSetting('travelpayouts-cached:1.89:0.35, ignav-calendar:1.2');
  assert.equal(c.kind, 'setting');
  assert.deepEqual(c.sources, { 'travelpayouts-cached': { ratio: 1.89, sd: 0.35 }, 'ignav-calendar': { ratio: 1.2, sd: 0.35 } });
  const p = c.predict({ source: 'travelpayouts-cached', planUsd: 100 });
  assert.ok(Math.abs(Math.exp(p.mu) - 189) < 1e-9); assert.equal(p.sd, 0.35);
  assert.equal(c.predict({ source: 'serpapi-deals', planUsd: 100 }), null, 'sources not listed stay uncalibrated');
  assert.equal(c.predict({ source: 'travelpayouts-cached', planUsd: 0 }), null);
  assert.equal(c.minRatio(), 1.2);
});

test('calibration setting: out-of-range, malformed and restricted sources are refused whole', () => {
  for (const bad of ['travelpayouts-cached:0.4', 'travelpayouts-cached:4.5', 'travelpayouts-cached:1.5:2', 'travelpayouts-cached', 'x:1.5;rm',
    'nuitee:1.2', 'liteapi-hotels:1.1', 'price-index:1.3', 'priceindex:1.3', 'travelpayouts-cached:1.8,nuitee:1.1'])
    assert.equal(cal.parse(bad), null, bad);
});

test('calibration setting: V2 plans flights at the calibrated price and reports it', async () => {
  const plain = await v2.runV2(query, { readRoutes, env: {} });
  const calibrated = await v2.runV2(query, { readRoutes, env: { PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89' } });
  assert.equal(plain.calibration, null); assert.equal(v2.summary(plain).calibration, null);
  assert.deepEqual(v2.summary(calibrated).calibration, { kind: 'setting', sources: { 'travelpayouts-cached': { ratio: 1.89, sd: 0.35 } } });
  const flights = r => r.ranked.flatMap(t => t.legs).filter(l => l.source === 'travelpayouts-cached');
  assert.ok(flights(calibrated).length > 0); for (const l of flights(calibrated)) assert.equal(l.calibrated, true);
  assert.ok(plain.ranked.length > 0 && calibrated.ranked.length > 0);
  // Calibration only raises expected flight cost: every calibrated leg is planned at exactly its planning price x 1.89,
  // and every uncalibrated leg at exactly its planning price. (V49: this replaces a comparison of the cheapest trip in each run's
  // top 12. Those are different trip sets chosen by utility, so their minimums are not ordered; correct Agoda hotel
  // supply for Montreal changed which trips the uncalibrated run ranks, while no trip got cheaper.)
  for (const l of flights(calibrated)) assert.ok(Math.abs(l.medianUsd - l.perPassengerUsd * 1.89) < 0.01 && l.medianUsd > l.perPassengerUsd, `${l.from}-${l.to} ${l.medianUsd}`);
  for (const l of flights(plain)) assert.ok(l.calibrated === false && Math.abs(l.medianUsd - l.perPassengerUsd) < 0.01, `${l.from}-${l.to} ${l.medianUsd}`);
});

// --- budget guidance on low budgets -------------------------------------------------------------------------------
test('fallback: budget guidance is computed before the optional alternatives', () => {
  const calls = [];
  const trip = p => ({ key: 'A', start: '2027-01-10', cities: ['A'], days: 5, planningUsd: p, utility: 1, legs: [{ medianUsd: p * 0.6 }], stays: [{ medianUsd: p * 0.4 }] });
  const run = (q, o = {}, over = {}) => { calls.push(over.budgetUsd ? 'guidance' : over.minTier || over.origin || Object.keys(o)[0] || 'base');
    return over.budgetUsd ? { all: [trip(400)], limitUsd: 270 } : { all: [], limitUsd: 90 }; };
  // A deadline that allows exactly one more planner run after the near-budget retry.
  let n = 0; const realNow = Date.now; Date.now = () => realNow() + (n++ > 3 ? 1e7 : 0);
  try {
    const out = fb.explore({ query: {}, result: { all: [], limitUsd: 90 }, run, opts: { budgetUsd: 100, limitShare: 0.9 }, coverage: 10, deadlineAt: realNow() + 60000 });
    assert.equal(calls[0], 'alpha'); assert.equal(calls[1], 'guidance');
    assert.equal(out.diagnosis.cause, 'infeasible');
    assert.deepEqual({ min: out.guidance.minimumBudgetUsd, est: out.guidance.estimateOnly, appr: out.guidance.approvalRequired }, { min: 450, est: true, appr: true });
  } finally { Date.now = realNow; }
});

test('impossible budget end to end: V2 guidance fills the page message only when both engines are empty', async () => {
  const low = { ...query, budget: 150 };
  const logs = [];
  const r = await v2.search(low, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: emptyEngine, plannerV2Log: x => logs.push(x) });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].cause, 'infeasible');
  assert.ok(logs[0].guidance && logs[0].guidance.minimumBudgetUsd > 0, 'guidance is computed on a low budget');
  assert.equal(r.requested.suggestedMinimumBudgetUsd, logs[0].guidance.minimumBudgetUsd);
  assert.equal(r.requested.suggestedMinimumBudgetSource, 'planner-v2-estimate');
  assert.equal(r.tours.length, 0, 'nothing is offered from the guidance');
  // A figure the current engine already gave is never replaced.
  const own = async () => ({ ...(await emptyEngine()), requested: { suggestedMinimumBudgetUsd: 777 } });
  const r2 = await v2.search(low, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: own, plannerV2Log: () => {} });
  assert.equal(r2.requested.suggestedMinimumBudgetUsd, 777); assert.equal(r2.requested.suggestedMinimumBudgetSource, undefined);
  // The current engine has a trip: no guidance added.
  const r3 = await v2.search(low, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: engine, plannerV2Log: () => {} });
  assert.equal(r3.requested?.suggestedMinimumBudgetUsd, undefined);
});

// --- served / dropped detail ------------------------------------------------------------------------------------
test('log line says whose trips lead the pool and why, in every mode', async () => {
  const logs = []; const log = x => logs.push(x);
  await v2.search(query, { readRoutes, env: { PLANNER_V2: 'shadow' }, currentEngine: engine, plannerV2Log: log });
  await v2.search({ ...query, origin: 'Nowhere (ZZZ)' }, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: engine, plannerV2Log: log });
  await v2.search(query, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: async () => ({ ok: true, supported: false, tours: [] }), plannerV2Log: log });
  await v2.search(query, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: engine, plannerV2Log: log });
  assert.deepEqual(logs.map(l => [l.pooled, l.fallbackReason]), [['current', 'shadow'], ['current', 'v2-failed'], ['current', 'current-unsupported'], ['v2', null]]);
  const m = logs[3].mapping; assert.ok(m.order >= m.tours && m.tours >= 1); assert.equal(typeof m.dropped, 'object');
  for (const l of logs) assert.equal(l.component, 'planner-v2');
});

test('decide: V2 trips over the protected budget are dropped, counted and explained, never served', async () => {
  const run = await v2.runV2(query, { readRoutes, env: {} });
  assert.ok(run.order.length >= 1);
  // A tiny customer budget for the mapping step: every V2 trip rebuilds over the protected budget.
  const d = v2.decide('on', run, await engine(), { ...query, budget: 50 }, {});
  assert.equal(d.served, 'current'); assert.equal(d.reason, 'no-v2-tour');
  assert.equal(d.mapping.order, run.order.length); assert.equal(d.mapping.tours, 0);
  const droppedTotal = Object.values(d.mapping.dropped).reduce((s, n) => s + n, 0);
  assert.equal(droppedTotal, run.order.length);
  assert.equal(d.result.diagnostics.plannerV2Fallback, 'no-v2-tour');
  assert.equal(d.result.tours[0].stops[0].cityId, 'v1', 'the current engine is served unchanged');
  for (const x of d.mapping.overExamples || []) { assert.ok(x.route && x.tourTotalUsd > 0); assert.equal(Object.keys(x).length, 6); }
  // No V2 trip at all -> v2-empty.
  const e = v2.decide('on', { ...run, order: [] }, await engine(), query, {});
  assert.equal(e.reason, 'v2-empty'); assert.equal(e.mapping.order, 0);
});

// --- quicker trips first ------------------------------------------------------------------------------------------
test('verification order: one-stay trips checked before otherwise equal multi-stay trips, none removed', () => {
  const trip = (cities, score) => ({ cities, key: cities.join('>'), start: '2027-01-10', pWithinLimit: 0.8, ranking: { score },
    legs: cities.map((c, i) => ({ from: i ? cities[i - 1] : 'O', to: c, date: `2027-01-1${i}`, stops: 0 })).concat([{ from: cities.at(-1), to: 'O', date: '2027-01-19', stops: 0 }]),
    stays: cities.map((c, i) => ({ city: c, checkIn: `2027-01-1${i}`, nights: 3 })) });
  assert.equal(vp.quickness(trip(['A'], 1)), 1); assert.equal(vp.quickness(trip(['A', 'B'], 1)), 0.5); assert.equal(vp.quickness(trip(['A', 'B', 'C'], 1)), 0.25);
  const ranked = [trip(['A', 'B', 'C'], 1), trip(['D', 'E'], 1), trip(['F'], 0.9)];
  const order = vp.plan(ranked, { maxChecks: 8 }).order.map(t => t.key);
  assert.deepEqual(order, ['F', 'D>E', 'A>B>C']);
  // A much better multi-city trip still comes first.
  const order2 = vp.plan([trip(['A', 'B'], 1), trip(['F'], 0.3)], { maxChecks: 8 }).order.map(t => t.key);
  assert.equal(order2[0], 'A>B');
});

// --- quota refusal detail -----------------------------------------------------------------------------------------
test('quota: error kind is a short kebab-case name, never the message', () => {
  const k = quota._internal.errorKind;
  assert.equal(k(Object.assign(new Error('secret table arn:aws:dynamodb:...'), { name: 'TransactionCanceledException' })), 'transaction-canceled-exception');
  assert.equal(k(Object.assign(new Error('x'), { name: 'TimeoutError' })), 'timeout-error');
  assert.equal(k(null), 'error');
  assert.ok(k(Object.assign(new Error('x'), { name: 'A'.repeat(200) })).length <= 63);
  assert.ok(!/secret|arn/.test(k(Object.assign(new Error('secret arn'), { name: 'ValidationException' }))));
});
