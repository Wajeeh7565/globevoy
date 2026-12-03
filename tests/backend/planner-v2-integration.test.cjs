'use strict';
// GV-REC-V2 integration: V2 runtime pipeline (fare book, catalogue, search, ranking, verification planner,
// fallback, tour mapping) on synthetic cached reads. No network, no paid requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const fb = require('../../backend/services/domain/planner-v2/fallback-explorer');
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

test('off: only the current engine runs', async () => {
  let ran = 0; const r = await v2.search(query, { readRoutes, env: {}, currentEngine: async () => { ran++; return { ok: true, tours: [] }; } });
  assert.equal(ran, 1); assert.equal(r.diagnostics, undefined);
});

test('shadow: current result served unchanged, V2 summary attached', async () => {
  const r = await v2.search(query, { readRoutes, env: { PLANNER_V2: 'shadow' }, currentEngine: engine, plannerV2Log: () => {} });
  assert.equal(r.plannerV2Served, undefined); assert.equal(r.tours[0].stops[0].cityId, 'v1');
  assert.equal(r.diagnostics.plannerV2.mode, 'shadow'); assert.equal(r.diagnostics.plannerV2.ok, true);
  assert.ok(['exact', 'exact-within-candidates', 'truncated'].includes(r.diagnostics.plannerV2.optimality));
});

test('on: V2 tours lead the pool, in current-engine shape and within the protected budget; current pool follows', async () => {
  const r = await v2.search(query, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: engine, plannerV2Log: () => {} });
  assert.equal(r.plannerV2Served, true);
  assert.ok(r.tours.length >= 1);
  for (const t of r.tours) { assert.equal(t.selectionSource, 'planner-v2'); assert.equal(t.affordabilityStatus, 'within-protected-budget'); assert.ok(t.legs.length >= 2); assert.ok(t.plannerV2.estimateOnly); }
  assert.equal(r.pool.at(-1).stops[0].cityId, 'v1');
});

test('on: a V2 failure serves the current engine', async () => {
  const r = await v2.search({ ...query, origin: 'Nowhere (ZZZ)' }, { readRoutes, env: { PLANNER_V2: 'on' }, currentEngine: engine, plannerV2Log: () => {} });
  assert.equal(r.tours[0].stops[0].cityId, 'v1'); assert.equal(r.diagnostics.plannerV2.ok, false);
});

test('impossible budget: no trip, explained, budget guidance, nothing over budget offered automatically', async () => {
  const r = await v2.runV2({ ...query, budget: 150 }, { readRoutes, env: {} });
  assert.equal(r.ranked.length, 0);
  assert.equal(r.fallback.diagnosis.cause, 'infeasible');
  for (const a of r.fallback.approval) assert.equal(a.approvalRequired, true);
});

test('ranking is deterministic and not lowest-price-only; verification plan shares sends', () => {
  const cities = new Map([['A', { countryCode: 'X', attractiveness: 0.9, minNights: 2, maxNights: 7 }], ['B', { countryCode: 'Y', attractiveness: 0.3, minNights: 2, maxNights: 7 }]]);
  const trip = (c, p) => ({ cities: [c], key: c, start: '2027-01-10', p50Usd: p, pWithinLimit: 0.9, legs: [{ from: 'O', to: c, date: '2027-01-10', stops: 0 }, { from: c, to: 'O', date: '2027-01-15', stops: 0 }], stays: [{ city: c, checkIn: '2027-01-10', nights: 5 }] });
  const ctx = { limitUsd: 1000, originCountry: 'Z', cities };
  const rk = createRanker(); const a = rk.rank([trip('B', 500), trip('A', 900)], ctx), b = rk.rank([trip('A', 900), trip('B', 500)], ctx);
  assert.deepEqual(a.map(t => t.key), b.map(t => t.key)); assert.equal(a[0].key, 'A');
  const p = vp.plan([trip('A', 900), trip('A', 900)], { maxSends: 3 }); assert.equal(p.sends, 3);
  assert.equal(fb.diagnose({ all: [], limitUsd: 1 }, { coverage: 0 }).cause, 'insufficient-data');
});

test('generated-tour: off unchanged, shadow serves the current engine, on serves a live-verified V2 tour', async () => {
  const { fixture } = require('./fare-map-fixtures.cjs');
  const { plus } = I, f = fixture(), old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const live = async t => { const tour = structuredClone(t); tour.legs.forEach(l => { l.liveFareVerified = true; l.providerDateEvidence = { ...l.providerDateEvidence, provider: 'ignav', sourceType: 'LIVE', productionEligible: true, segments: [{ arriveLocal: plus(l.departureDate, 0) + 'T15:00:00' }] }; }); return { tour, summary: { applied: true, providerRequests: tour.legs.length } }; };
  const gt = require('../../backend/services/domain/tours/generated-tour');
  const run = mode => { const env = { ...f.options.env, ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ...(mode ? { PLANNER_V2: mode } : {}) };
    return gt.getGeneratedTour({ ...f.query }, { env, fareMap: { ...f.options, env, rows: f.rows, plannerV2Log: () => {} }, applyIgnavLiveFares: live, applyNuiteeLiveStays: async t => ({ tour: t, summary: { applied: false } }) }); };
  try {
    const off = await run(null), shadow = await run('shadow'), on = await run('on');
    assert.ok(off.tour); assert.equal(off.diagnostics?.plannerV2, undefined);
    assert.ok(shadow.tour); assert.notEqual(shadow.tour.selectionSource, 'planner-v2'); assert.equal(shadow.diagnostics.plannerV2.mode, 'shadow');
    assert.ok(on.tour); assert.equal(on.tour.selectionSource, 'planner-v2'); assert.equal(on.tour.cities.length, 2, 'destinationCount 2 is exact');
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
});
