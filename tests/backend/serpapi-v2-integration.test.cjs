'use strict';
// GV-SERPAPI-V2: SerpApi in Hybrid V2, offline. Fare-book precedence (SerpApi below observed fares), provisional
// calibration for SerpApi rows, the separate bounded SerpApi wait (calendar rows never wait for it, late rows are
// dropped), per-leg sources in the planner-v2 summary, and the team marker set by the hybrid gate.
// All prices are SYNTHETIC. No network, no provider requests.
const test = require('node:test');
const assert = require('node:assert/strict');
const v2 = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createFareBook, RANK } = require('../../backend/services/domain/planner-v2/fare-book');
const cal = require('../../backend/services/domain/planner-v2/flight-calibration');
const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;

const DAY = 86400000, NOW = Date.now();
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const D = iso(NOW + 30 * DAY), M = D.slice(0, 7);
const row = (source, priceUsd, extra = {}) => ({ origin: 'YTO', destination: 'LIS', departureDate: D, month: M, priceUsd, source, observedAt: new Date(NOW - DAY).toISOString(), ...extra });

test('fare book: a SerpApi row ranks below every directional observation, above a moved month-cheapest', () => {
  assert.ok(RANK['cached-exact'] < RANK.serpapi && RANK['calendar-stale'] < RANK.serpapi && RANK.serpapi < RANK['cached-month']);
  const serp = row('serpapi-explore', 150, { estimateOnly: true });
  const withCached = createFareBook({ nowMs: NOW }).addRows([serp, row('travelpayouts-cached', 260)]);
  assert.equal(withCached.lookup('YTO', 'LIS', D).source, 'travelpayouts-cached', 'an observed one-way fare wins over a cheaper split round trip');
  const stale = createFareBook({ nowMs: NOW }).addRows([serp, row('ignav-calendar', 280, { freshness: 'stale' })]);
  assert.equal(stale.lookup('YTO', 'LIS', D).kind, 'calendar-stale');
  const alone = createFareBook({ nowMs: NOW }).addRows([serp]).lookup('YTO', 'LIS', D);
  assert.deepEqual([alone.kind, alone.source, alone.estimateKind, alone.priceUsd], ['serpapi', 'serpapi-explore', 'split-round-trip', 150]);
  const other = iso(NOW + 33 * DAY);
  const moved = createFareBook({ nowMs: NOW }).addRows([row('travelpayouts-cached', 100, { departureDate: other }), { ...serp }]);
  assert.equal(moved.lookup('YTO', 'LIS', D).kind, 'serpapi', 'a SerpApi row on the date beats a month-cheapest moved from another date');
});

test('calibration: SerpApi rows get a provisional prior; a configured source wins; other sources are unchanged', () => {
  const base = cal.fromSetting('travelpayouts-cached:1.89:0.35');
  const c = cal.withProvisional(base);
  const p = c.predict({ source: 'serpapi-explore', planUsd: 100 });
  assert.ok(Math.abs(Math.exp(p.mu) - 130) < 1e-9); assert.equal(p.sd, 0.4);
  assert.deepEqual(c.predict({ source: 'travelpayouts-cached', planUsd: 100 }), base.predict({ source: 'travelpayouts-cached', planUsd: 100 }));
  assert.equal(c.predict({ source: 'ignav-calendar', planUsd: 100 }), null, 'calendar prices stay uncalibrated');
  assert.deepEqual(Object.keys(c.provisional), ['serpapi-explore', 'serpapi-deals']);
  const own = cal.withProvisional(cal.fromSetting('serpapi-explore:1.6:0.3'));
  assert.ok(Math.abs(Math.exp(own.predict({ source: 'serpapi-explore', planUsd: 100 }).mu) - 160) < 1e-9, 'the setting wins over the prior');
  assert.equal(Math.exp(own.predict({ source: 'serpapi-deals', planUsd: 100 }).mu).toFixed(6), '130.000000');
  const none = cal.withProvisional(null);
  assert.equal(none.predict({ source: 'travelpayouts-cached', planUsd: 100 }), null, 'no setting: cached fares stay uncalibrated');
  assert.equal(Math.min(1, none.minRatio()), 1, 'the admissible floor is never raised above the raw price');
  // In the instance: a SerpApi leg is planned at 1.3x with the wider spread, flagged calibrated.
  const book = createFareBook({ nowMs: NOW }).addRows([row('serpapi-explore', 200, { estimateOnly: true })]);
  const inst = buildInstance({ origin: 'YTO', dates: [D], fareBook: book, catalogue: [], hotelPrior: { estimate: () => null }, calibration: c, nowMs: NOW });
  const f = inst.fare('YTO', 'LIS', D);
  assert.deepEqual([f.source, f.calibrated, Math.round(f.medianUsd)], ['serpapi-explore', true, 260]);
});

// A small synthetic world (the same shape as planner-v2-integration).
const rows = I.rows().filter(I.eligible), pos = new Map(rows.map(r => [I.code(r), r.unifiedRegistry]));
const near = ['CHI', 'NYC', 'BOS', 'WAS', 'MIA', 'YVR', 'YUL', 'PHL'].filter(c => pos.has(c));
const home = { latitude: 43.65, longitude: -79.38 };
const km = (a, b) => { const t = x => x * Math.PI / 180, dl = t(b.latitude - a.latitude), dn = t(b.longitude - a.longitude);
  return 12742 * Math.asin(Math.sqrt(Math.sin(dl / 2) ** 2 + Math.cos(t(a.latitude)) * Math.cos(t(b.latitude)) * Math.sin(dn / 2) ** 2)); };
const readRoutes = async (o, m) => { const a = o === 'YTO' ? home : pos.get(o); if (!a) return []; const out = [];
  for (const c of [...near, 'YTO']) { if (c === o) continue; const b = c === 'YTO' ? home : pos.get(c);
    for (const d of ['05', '12', '19', '26']) out.push({ origin: o, destination: c, departureDate: `${m}-${d}`, priceUsd: Math.round(45 + km(a, b) * 0.075), stops: 0, durationMinutes: 90, observedAt: new Date().toISOString(), source: 'travelpayouts-cached' }); }
  return out; };
const query = { origin: 'Toronto (YTO)', budget: 2500, currency: 'CAD', adults: 1 };
const start = iso(NOW + 20 * DAY);
const serpMap = () => new Map([[`YTO#${start.slice(0, 7)}`, near.slice(0, 4).map(c => ({ origin: 'YTO', destination: c, departureDate: start, month: start.slice(0, 7), priceUsd: 40,
  source: 'serpapi-explore', estimateOnly: true, observedAt: new Date().toISOString() }))]]);
const calMap = () => new Map([[`YTO#${start.slice(0, 7)}`, [{ origin: 'YTO', destination: near[0], departureDate: start, month: start.slice(0, 7), priceUsd: 70, observedPriceUsd: 70,
  source: 'ignav-calendar', freshness: 'fresh', observedAt: new Date().toISOString() }]]]);
const later = (ms, v) => new Promise(r => setTimeout(() => r(v), ms));
const ENV = { PLANNER_V2_DEADLINE_MS: '2000', PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35' };

test('runV2: calendar, cached and SerpApi rows together; SerpApi calibrated provisionally; sources per planned leg', async () => {
  const run = await v2.runV2(query, { readRoutes, env: ENV, plannerV2Rows: { calendar: Promise.resolve(calMap()), serpapi: later(30, serpMap()) } });
  assert.ok(run.ok);
  assert.equal(run.fareBook.calendar, 1); assert.equal(run.fareBook.serpapi, 4); assert.ok(run.fareBook.cached > 0);
  assert.deepEqual([run.serpapi.arrived, run.serpapi.rows], [true, 4]);
  assert.deepEqual(run.calibration.sources, { 'travelpayouts-cached': { ratio: 1.89, sd: 0.35 } });
  assert.deepEqual(Object.keys(run.calibration.provisional), ['serpapi-explore', 'serpapi-deals']);
  for (const t of run.ranked) for (const l of t.legs) {
    if (l.source === 'ignav-calendar') assert.equal(l.calibrated, false, 'calendar legs stay uncalibrated');
    else assert.equal(l.calibrated, true, l.source + ' legs are calibrated');
  }
  const s = v2.summary(run);
  assert.ok(s.planned.length > 0 && s.planned.every(p => Array.isArray(p.sources) && p.sources.length >= 2 && p.sources.every(x => typeof x === 'string')));
  assert.deepEqual(s.serpapi, { waitedMs: run.serpapi.waitedMs, arrived: true, rows: 4 }, 'the logged summary has no premature late flag');
});

test('runV2: SerpApi has its own bounded wait; late rows are dropped; calendar rows never wait for SerpApi', async () => {
  const t0 = Date.now();
  const run = await v2.runV2(query, { readRoutes, env: { ...ENV, PLANNER_V2_SERPAPI_WAIT_MS: '150' }, plannerV2Rows: { calendar: Promise.resolve(calMap()), serpapi: later(1500, serpMap()) } });
  assert.ok(run.ok);
  assert.equal(run.fareBook.calendar, 1, 'calendar rows arrived without waiting for SerpApi');
  assert.deepEqual([run.serpapi.arrived, run.fareBook.serpapi, run.calibration.provisional], [false, 0, undefined]);
  assert.ok(run.serpapi.waitedMs <= 400, 'the wait is bounded by PLANNER_V2_SERPAPI_WAIT_MS');
  assert.ok(Date.now() - t0 < 1500, 'the search does not wait for the late response');
  await later(1400);
  assert.equal(run.serpapi.late, true, 'the late response is recorded, never used');
});

test('runV2 without SerpApi rows is unchanged: no wait, no provisional prior, no serpapi block', async () => {
  const run = await v2.runV2(query, { readRoutes, env: ENV });
  assert.equal(run.serpapi, null); assert.equal(run.timings.serpapiWaitedMs, undefined);
  assert.equal(run.calibration.provisional, undefined);
  assert.equal(v2.summary(run).serpapi, undefined);
  const legacy = await v2.runV2(query, { readRoutes, env: ENV, discoveryRows: Promise.resolve(calMap()) });
  assert.equal(legacy.fareBook.calendar, 1, 'discoveryRows still feed V2 when no split rows are given');
});

test('hybrid team gate marks the search as a team search for the SerpApi client; nobody else is marked', () => {
  const { _hybridInputEnv: gate } = require('../../backend/services/domain/tours/generated-tour');
  const env = { PLANNER_V2_TEAM_HYBRID: 'on', SERPAPI_EXPLORE: 'on' };
  assert.equal(gate(env, { plannerV2Mode: 'on', plannerV2Team: 'hash' }).SERPAPI_TEAM_SEARCH, 'on');
  for (const o of [{}, { plannerV2Mode: 'on' }, { plannerV2Mode: 'shadow', plannerV2Team: 'hash' }]) assert.equal(gate(env, o).SERPAPI_TEAM_SEARCH, undefined);
  assert.equal(gate({ SERPAPI_EXPLORE: 'on' }, { plannerV2Mode: 'on', plannerV2Team: 'hash' }).SERPAPI_TEAM_SEARCH, undefined, 'hybrid off: not marked');
  const misconfigured = { ...env, SERPAPI_TEAM_SEARCH: 'on' };
  for (const o of [{}, { plannerV2Mode: 'on' }]) assert.equal(gate(misconfigured, o).SERPAPI_TEAM_SEARCH, '', 'a marker in the configuration is cleared for public searches');
  assert.equal(misconfigured.SERPAPI_TEAM_SEARCH, 'on', 'the shared environment is not changed');
});

test('activation helper: guard status, fingerprint and a closed stop row; misconfiguration is listed; no secret printed', () => {
  const { check } = require('../../ops/serpapi/guard-fingerprint.cjs');
  const quota = require('../../backend/services/providers/flights/serpapi/serpapi-quota');
  const env = { SERPAPI_QUOTA_ENABLED: 'on', SERPAPI_QUOTA_APPROVED: 'true', SERPAPI_CONTROL_TABLE: 'control-table', SERPAPI_QUOTA_ACCOUNT: 'globevoy-serpapi-production',
    SERPAPI_QUOTA_PERIOD: 'monthly', SERPAPI_QUOTA_PERIOD_START: '2026-12-01T00:00:00Z', SERPAPI_QUOTA_DAILY: '20', SERPAPI_QUOTA_HOURLY: '10', SERPAPI_QUOTA_BILLING: '250',
    SERPAPI_QUOTA_EXPLORE_UNITS: '1', SERPAPI_QUOTA_DEALS_UNITS: '1', SERPAPI_QUOTA_WARN_PERCENT: '50,80,95', SERPAPI_SECRET_ID: 'globevoy/serpapi' };
  const r = check(env);
  assert.deepEqual([r.ok, r.problems], [true, []]);
  assert.equal(r.fingerprint, quota._internal.config(env).fingerprint);
  assert.deepEqual(r.stopRowClosed.Item, { pk: { S: 'SERPAPISTOP#globevoy-serpapi-production' }, sk: { S: 'control' }, configuration: { S: r.fingerprint }, enabled: { BOOL: false } });
  const bad = check({ ...env, SERPAPI_QUOTA_HOURLY: '', SERPAPI_API_KEY: 'plain-secret-value', SERPAPI_TEAM_SEARCH: 'on', SERPAPI_DISCOVERY: 'on' });
  assert.equal(bad.ok, false); assert.equal(bad.problems.length, 4);
  assert.ok(!JSON.stringify(bad).includes('plain-secret-value'), 'secret values are never printed');
});
