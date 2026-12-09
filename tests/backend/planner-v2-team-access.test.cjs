'use strict';
// GV-REC-V2 team-only activation: only a backend-verified token whose account hash is on the allowlist turns V2 on.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamModeFor, hashSub } = require('../../backend/services/domain/planner-v2/team-access');

const TEAM = 'team-member-sub', OTHER = 'customer-sub';
const env = { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_SUBS: hashSub(TEAM) };
const event = token => ({ headers: token ? { authorization: 'Bearer ' + token } : {} });
const verify = async e => { const t = e.headers.authorization.split(' ')[1]; if (t === 'good-team') return { sub: TEAM }; if (t === 'good-other') return { sub: OTHER }; throw Object.assign(new Error('invalid-token-signature'), { code: 'invalid-token-signature' }); };

test('off unless both team settings are present', async () => {
  assert.equal((await teamModeFor(event('good-team'), { env: {}, verify })).mode, null);
  assert.equal((await teamModeFor(event('good-team'), { env: { PLANNER_V2_TEAM_MODE: 'on' }, verify })).mode, null);
  assert.equal((await teamModeFor(event('good-team'), { env: { PLANNER_V2_TEAM_SUBS: hashSub(TEAM) }, verify })).mode, null);
  assert.equal((await teamModeFor(event('good-team'), { env: { ...env, PLANNER_V2_TEAM_MODE: 'everyone' }, verify })).mode, null);
});

test('a verified team account gets the team mode; guests, customers and bad tokens do not', async () => {
  assert.deepEqual((await teamModeFor(event('good-team'), { env, verify })).mode, 'on');
  assert.equal((await teamModeFor(event('good-team'), { env: { ...env, PLANNER_V2_TEAM_MODE: 'shadow' }, verify })).mode, 'shadow');
  assert.equal((await teamModeFor(event(null), { env, verify })).reason, 'no-token');
  assert.equal((await teamModeFor(event('good-other'), { env, verify })).reason, 'not-team');
  const forged = await teamModeFor(event('forged'), { env, verify });
  assert.equal(forged.mode, null); assert.match(forged.reason, /^token-rejected:/);
});

test('the allowlist takes hashes only; a plain sub in the setting matches nothing', async () => {
  assert.equal((await teamModeFor(event('good-team'), { env: { ...env, PLANNER_V2_TEAM_SUBS: TEAM }, verify })).reason, 'no-allowlist');
});

test('a slow verification never holds the search', async () => {
  const t0 = Date.now();
  const r = await teamModeFor(event('good-team'), { env: { ...env, PLANNER_V2_TEAM_VERIFY_MS: '200' }, verify: () => new Promise(() => {}) });
  assert.equal(r.mode, null); assert.match(r.reason, /team-verify-timeout/); assert.ok(Date.now() - t0 < 1000);
});

test('generated-tour: the team mode applies to that request only; the global flag stays off', async () => {
  const { fixture } = require('./fare-map-fixtures.cjs');
  const { plus } = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  const f = fixture(), old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const live = async t => { const tour = structuredClone(t); tour.legs.forEach(l => { l.liveFareVerified = true; l.providerDateEvidence = { ...l.providerDateEvidence, provider: 'ignav', sourceType: 'LIVE', productionEligible: true, segments: [{ arriveLocal: plus(l.departureDate, 0) + 'T15:00:00' }] }; }); return { tour, summary: { applied: true, providerRequests: tour.legs.length } }; };
  const gt = require('../../backend/services/domain/tours/generated-tour');
  const envX = { ...f.options.env, ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline' };
  const run = extra => gt.getGeneratedTour({ ...f.query }, { env: envX, fareMap: { ...f.options, env: envX, rows: f.rows, plannerV2Log: () => {} }, applyIgnavLiveFares: live, applyNuiteeLiveStays: async t => ({ tour: t, summary: { applied: false } }), ...extra });
  try {
    const guest = await run({}), team = await run({ plannerV2Mode: 'on', plannerV2Team: 'abc' }), after = await run({});
    assert.notEqual(guest.tour.selectionSource, 'planner-v2'); assert.equal(guest.diagnostics?.plannerV2, undefined);
    assert.equal(team.tour.selectionSource, 'planner-v2'); assert.equal(team.diagnostics.plannerV2.team, true);
    assert.notEqual(after.tour.selectionSource, 'planner-v2', 'nothing carries over to the next request');
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
});

test('browser: team opt-in accepts the legacy session and public members need a current versioned session', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const src = fs.readFileSync(require('node:path').join(__dirname, '../../frontend/runtime/api-client.js'), 'utf8');
  const run = async (search, session) => {
    const store = new Map(), sess = new Map(session ? [['globevoy.auth.session.705b-r3', JSON.stringify(session)]] : []), sent = [];
    const mk = m => ({ getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) });
    const window = { GLOBEVOY_CONFIG: { enableLiveApi: true, apiBaseUrl: 'https://api.example.invalid' }, location: { search }, localStorage: mk(store), sessionStorage: mk(sess),
      setTimeout, clearTimeout, addEventListener() {} };
    const fetch = async (url, init) => { sent.push(init.headers); return { ok: true, status: 200, text: async () => '{}', headers: { get: () => null } }; };
    vm.runInNewContext(src, { window, fetch, URL, URLSearchParams, AbortController, JSON, Date, Number, String, Object, Promise, Error, Map, Set, Array, Boolean, Math, console, sessionStorage: window.sessionStorage, localStorage: window.localStorage });
    await window.GlobevoyApi.getGeneratedTour({ origin: 'Toronto (YYZ)' }).catch(() => {});
    return sent[0] || {};
  };
  const live = { accessToken: 'tok', expiresAt: Date.now() + 3600e3 };
  assert.equal((await run('', live)).Authorization, undefined, 'signed in, no opt-in');
  assert.equal((await run('?gvteam=v2', null)).Authorization, undefined, 'opt-in, signed out');
  assert.equal((await run('?gvteam=v2', { ...live, expiresAt: Date.now() + 1000 })).Authorization, undefined, 'expiring token');
  assert.equal((await run('?gvteam=v2', live)).Authorization, 'Bearer tok');
  assert.equal((await run('', { ...live, version: 'GV-ACCOUNT-705B-R3', user: { sub: 'offline-member' } })).Authorization, 'Bearer tok');
});
