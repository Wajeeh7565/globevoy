'use strict';
// PR #300 review: the V54 Shuffle features in generated-tour (all default off). Offline: no provider calls.
//   A  FARE_MAP_EARLY_TRAVEL_BURDEN=shadow counts each candidate once.
//   B  FARE_MAP_EXACT_FAILURE_SCOPE / FARE_MAP_VERIFIED_ALTERNATIVES: the same exclusions on every Shuffle path, counted once.
//   C  FARE_MAP_VERIFIED_ALTERNATIVES: a reused spare is a finished page trip, reuse respects the kill switch, the
//      flag is read like the other flags.
//   Default off: with every flag unset the generated-tour output is unchanged.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const h = require('./v54-shuffle-harness.cjs');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const early = require('../../backend/services/domain/routing/early-travel-burden');
const { candidateKey } = require('../../backend/services/domain/opportunities/verification-failure-scope');

const ALT = { FARE_MAP_VERIFIED_ALTERNATIVES: 'on', FARE_MAP_FALLBACK_TIERS: 'on' };
const dated = t => JSON.stringify([h.routeOf(t), (t.legs || []).map(l => l.departureDate)]);
const shuffleOf = (first, extra = {}) => ({ shuffle: '1', seenRoutes: JSON.stringify(first.poolShownRoutes), ...extra });
async function withSearch(wrap, fn) {
  const real = optimizer.search;
  optimizer.search = async (q, o) => wrap(await real(q, o));
  try { return await fn(); } finally { optimizer.search = real; }
}
async function spareRoutes(env = ALT) {
  // Which spares a first page keeps, in order: consume them one by one with fresh tokens.
  const first = await h.page({}, { env, session: h.SESSION });
  assert.ok(first.result.verifiedAlternativeToken, 'fixture keeps verified spares');
  const a = await h.page(shuffleOf(first.result), { env, session: h.SESSION, token: first.result.verifiedAlternativeToken });
  assert.equal(a.result.diagnostics.verifiedAlternativeReused, true);
  return { first: first.result, reused: a.result.tour };
}

test('A: shadow mode counts a candidate once even when the pool holds it twice', async () => {
  const realBurden = early.earlyBurden;
  const seen = [];
  early.earlyBurden = t => { seen.push(dated(t)); return ['insufficient-nights-for-travel-burden']; };
  try {
    const { result } = await withSearch(r => ({ ...r, pool: [r.pool[0], structuredClone(r.pool[0]), ...r.pool.slice(1)] }),
      () => h.page({}, { env: { FARE_MAP_EARLY_TRAVEL_BURDEN: 'shadow' } }));
    const stats = result.diagnostics.earlyTravelBurden;
    const distinct = new Set(seen).size;
    assert.ok(distinct > 1);
    assert.equal(stats.flagged, distinct, 'each candidate counted once');
    assert.equal(stats.reasons['insufficient-nights-for-travel-burden'], distinct);
    assert.ok(result.tours.length >= 1, 'shadow mode never removes a candidate');
  } finally { early.earlyBurden = realBurden; }
});

test('B: a spare whose exact dated check failed is not reused (same rule as the pool), counted once', async () => {
  const env = { ...ALT, FARE_MAP_EXACT_FAILURE_SCOPE: 'on' };
  const { reused } = await spareRoutes(env);
  const failedCheck = candidateKey(reused, h.QUERY);
  const first = await h.page({}, { env, session: h.SESSION });
  const checked = [];
  const flights = (tour, query) => { checked.push(candidateKey(tour, h.QUERY)); return h.quoteFlights(tour, query); };
  const next = await h.page(shuffleOf(first.result, { failedChecks: JSON.stringify([failedCheck]) }),
    { env, session: h.SESSION, token: first.result.verifiedAlternativeToken, flights });
  assert.notEqual(h.routeOf(next.result.tour), h.routeOf(reused), 'the failed spare is not shown again');
  assert.ok(!checked.includes(failedCheck), 'nor checked again through the pool');
  assert.equal(next.result.diagnostics.shuffleExclusions?.failed, 1, 'one candidate excluded, counted once');
});

test('B: route-scoped failures and diversity exclusions apply to spares exactly as to the pool', async () => {
  const { reused } = await spareRoutes();
  for (const extra of [{ failedRoutes: JSON.stringify([h.routeOf(reused)]) }, { diversityExcludedRoutes: JSON.stringify([h.routeOf(reused)]) }]) {
    const first = await h.page({}, { env: ALT, session: h.SESSION });
    const next = await h.page(shuffleOf(first.result, extra), { env: ALT, session: h.SESSION, token: first.result.verifiedAlternativeToken });
    assert.notEqual(h.routeOf(next.result.tour), h.routeOf(reused), JSON.stringify(Object.keys(extra)));
    const counts = next.result.diagnostics.shuffleExclusions || {};
    assert.equal((counts.failed || 0) + (counts.seen || 0) >= 1, true, 'the exclusion is counted');
  }
});

test('B: member pages exclude the same exact failures on the member-fill path', async () => {
  const env = { FARE_MAP_EXACT_FAILURE_SCOPE: 'on', FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_MEMBER_FILL: 'on' };
  const first = await h.page({ poolShow: '3' }, { env });
  const target = first.result.tours[0];
  const failedCheck = candidateKey(target, h.QUERY);
  const checked = [];
  const flights = (tour, query) => { checked.push(candidateKey(tour, h.QUERY)); return h.quoteFlights(tour, query); };
  const next = await h.page({ poolShow: '3', shuffle: '1', failedChecks: JSON.stringify([failedCheck]) }, { env, flights });
  assert.ok(!checked.includes(failedCheck));
  assert.equal(next.result.diagnostics.shuffleExclusions?.failed, 1);
});

test('C1: a reused spare is a finished page trip and leaves a verification record', async () => {
  const first = await h.page({}, { env: ALT, session: h.SESSION });
  const shown = first.result.tour;
  const next = await h.page(shuffleOf(first.result), { env: ALT, session: h.SESSION, token: first.result.verifiedAlternativeToken });
  const tour = next.result.tour;
  assert.equal(next.result.diagnostics.verifiedAlternativeReused, true);
  for (const key of ['tourRole', 'tourRoleLabel', 'fareMapRole', 'budgetUse', 'poolRank', 'poolScore', 'plannedTotals', 'selectionEngine', 'fallbackTier'])
    assert.notEqual(tour[key], undefined, key);
  assert.equal(tour.tourRole, shown.tourRole);
  assert.equal(tour.tourRoleLabel, shown.tourRoleLabel);
  assert.deepEqual(Object.keys(tour).filter(k => !(k in shown)), [], 'no field a shown trip lacks');
  assert.deepEqual(Object.keys(shown).filter(k => !(k in tour)), [], 'every field a shown trip has');
  assert.equal(next.result.requested?.origin?.city, first.result.requested?.origin?.city, 'public search fields kept');
  assert.equal(next.telemetry.length, 1, 'one verification record');
  assert.equal(next.telemetry[0].verifiedAlternativeReused, true);
  assert.equal(next.telemetry[0].usage.ignav.sends, 0);
  assert.equal(next.telemetry[0].verifiedShownCount, 1);
});

test('C2: the generated-tour kill switch also stops spare reuse', async () => {
  const first = await h.page({}, { env: ALT, session: h.SESSION });
  const next = await h.page(shuffleOf(first.result), { env: ALT, session: h.SESSION, token: first.result.verifiedAlternativeToken, killSwitch: true });
  assert.equal(next.result.supported, false);
  assert.equal(next.result.reason, 'feature-disabled');
  assert.equal(next.result.tour, null);
});

test('C3: FARE_MAP_VERIFIED_ALTERNATIVES is read like the other flags (trimmed, any case)', async () => {
  for (const value of [' ON ', 'On']) {
    const first = await h.page({}, { env: { ...ALT, FARE_MAP_VERIFIED_ALTERNATIVES: value }, session: h.SESSION });
    assert.ok(first.result.verifiedAlternativeToken, JSON.stringify(value));
  }
  const off = await h.page({}, { env: { ...ALT, FARE_MAP_VERIFIED_ALTERNATIVES: 'off' }, session: h.SESSION });
  assert.equal(off.result.verifiedAlternativeToken, undefined);
});

test('C4: sessionless requests never receive or redeem tokens, and concurrent redemption falls back cleanly', async () => {
  const noSession = await h.page({}, { env: ALT });
  assert.equal(noSession.result.verifiedAlternativeToken, undefined, 'no token issued without anonymous session');
  const first = await h.page({}, { env: ALT, session: h.SESSION });
  assert.ok(first.result.verifiedAlternativeToken);
  const tok = first.result.verifiedAlternativeToken;
  // Sessionless redemption falls back cleanly to normal verification
  const fallback = await h.page(shuffleOf(first.result), { env: ALT, token: tok });
  assert.notEqual(fallback.result.diagnostics?.verifiedAlternativeReused, true);
  assert.ok(fallback.result.tours.length >= 1, 'normal verification still succeeds');
  // Concurrent redemption with valid session: at most one reuses, the other falls back to normal verification
  const [r1, r2] = await Promise.all([
    h.page(shuffleOf(first.result), { env: ALT, session: h.SESSION, token: tok }),
    h.page(shuffleOf(first.result), { env: ALT, session: h.SESSION, token: tok })
  ]);
  const reusedCount = [r1, r2].filter(r => r.result.diagnostics?.verifiedAlternativeReused === true).length;
  assert.equal(reusedCount, 1, 'exactly one concurrent Shuffle reuses the single-use token');
  const other = r1.result.diagnostics?.verifiedAlternativeReused ? r2 : r1;
  assert.ok(other.result.tours.length >= 1, 'loser falls back to normal verification');
});

// Default off: the projection below was recorded on the PR #300 head (03d3d19) before these corrections.
function projection({ result, telemetry }) {
  const d = result.diagnostics || {};
  return JSON.stringify({ ok: result.ok, supported: result.supported, reason: result.reason ?? null, poolSize: result.poolSize,
    poolRemaining: result.poolRemaining, shown: result.poolShownRoutes, failed: result.poolFailedRoutes, checks: result.poolFailedChecks ?? null,
    token: result.verifiedAlternativeToken ?? null,
    tours: (result.tours || []).map(t => [h.routeOf(t), t.tourRole, t.tourRoleLabel, t.budgetUse, t.poolRank, Math.round(t.estimatedTotalUsd)]),
    attempts: d.fareMapLiveAttempts, poolChecks: d.poolChecks, keys: Object.keys(d).filter(k => !/latency/i.test(k)).sort(),
    telemetry: telemetry.map(t => [t.estimatedPoolSize, t.verifiedShownCount, t.stopReason ?? null, t.usage?.ignav?.sends, (t.attempts || []).length]) });
}
test('default off: with the flags unset, generated-tour output is unchanged (session/token/failedChecks ignored)', async () => {
  const pages = [];
  const tiers = { FARE_MAP_FALLBACK_TIERS: 'on' };
  const guest = await h.page({}, { env: tiers, session: h.SESSION });
  pages.push(guest);
  pages.push(await h.page(shuffleOf(guest.result, { failedChecks: JSON.stringify(['0'.repeat(64)]), failedRoutes: JSON.stringify(['athens-gr']) }),
    { env: tiers, session: h.SESSION, token: 'A'.repeat(32) }));
  pages.push(await h.page({ poolShow: '3' }, { env: { ...tiers, FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_MEMBER_FILL: 'on' } }));
  pages.push(await h.page({}, {}));
  for (const p of pages) {
    const d = p.result.diagnostics || {};
    for (const key of ['earlyTravelBurden', 'shuffleExclusions', 'verifiedAlternativeReused']) assert.equal(d[key], undefined, key);
    assert.equal(p.result.verifiedAlternativeToken, undefined);
  }
  const digest = createHash('sha256').update(pages.map(projection).join('\n')).digest('hex');
  assert.equal(digest, DEFAULT_OFF_DIGEST, pages.map(projection).join('\n'));
});
const DEFAULT_OFF_DIGEST = '03767a47fa53a0e14da35992ab11416fe469b557605a1270907da110b1bfed7c';
