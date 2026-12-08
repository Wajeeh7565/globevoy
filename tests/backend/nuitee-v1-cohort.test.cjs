'use strict';
// GV-V54 task E: isolated V1 hotel-verification cohort (NUITEE_V1_COHORT_SUBS, default empty). Offline, no provider call.
const test = require('node:test');
const assert = require('node:assert/strict');
const { teamModeFor, hashSub } = require('../../backend/services/domain/planner-v2/team-access');
const { nuiteeReliabilityScoped } = require('../../backend/services/domain/tours/generated-tour');
const { invocation } = require('../../backend/services/analytics/verification-analytics');

const TEAM = 'team-sub', COHORT = 'cohort-sub', OTHER = 'customer-sub';
const event = token => ({ headers: token ? { authorization: 'Bearer ' + token } : {} });
const verify = async e => ({ sub: { t: TEAM, c: COHORT, o: OTHER }[e.headers.authorization.split(' ')[1]] });
const team = { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_SUBS: hashSub(TEAM) };

test('a verified cohort account stays on V1 and is marked for the hotel controls', async () => {
  const env = { ...team, NUITEE_V1_COHORT_SUBS: hashSub(COHORT) };
  const c = await teamModeFor(event('c'), { env, verify });
  assert.equal(c.mode, null, 'cohort accounts never get V2');
  assert.equal(c.nuiteeV1Cohort, true);
  assert.equal((await teamModeFor(event('t'), { env, verify })).mode, 'on', 'team accounts unchanged');
  assert.equal((await teamModeFor(event('t'), { env, verify })).nuiteeV1Cohort, undefined);
  const o = await teamModeFor(event('o'), { env, verify });
  assert.equal(o.nuiteeV1Cohort, undefined); assert.equal(o.reason, 'not-team');
  assert.equal((await teamModeFor(event(null), { env, verify })).nuiteeV1Cohort, undefined, 'guests never');
});

test('the cohort works without team mode, and an account on both lists is treated as team', async () => {
  const only = { NUITEE_V1_COHORT_SUBS: hashSub(COHORT) };
  assert.equal((await teamModeFor(event('c'), { env: only, verify })).nuiteeV1Cohort, true);
  const both = { ...team, NUITEE_V1_COHORT_SUBS: hashSub(TEAM) };
  const r = await teamModeFor(event('t'), { env: both, verify });
  assert.equal(r.mode, 'on'); assert.equal(r.nuiteeV1Cohort, undefined);
});

test('the cohort list takes hashes only; unset changes nothing', async () => {
  assert.equal((await teamModeFor(event('c'), { env: { NUITEE_V1_COHORT_SUBS: COHORT }, verify })).nuiteeV1Cohort, undefined);
  assert.equal((await teamModeFor(event('c'), { env: {}, verify })).reason, 'team-mode-off');
});

test('scope: the controls reach the cohort; guests and other customers stay unchanged', () => {
  assert.equal(nuiteeReliabilityScoped({}, false, true), true);
  assert.equal(nuiteeReliabilityScoped({}, false, false), false);
  assert.equal(nuiteeReliabilityScoped({}, false), false);
  assert.equal(nuiteeReliabilityScoped({}, true, false), true);
});

test('analytics: cohort and arm fields appear only when set; ordinary records are unchanged', () => {
  const base = { policy: 'p', deadlineMs: 1, maxSends: 1, elapsedMs: 1, estimatedPoolSize: 1, verifiedShownCount: 0, stopReason: null, usage: {}, flightMemory: {}, attempts: [] };
  const args = telemetry => ({ query: {}, telemetry, env: {}, status: 200, latencyMs: 1, algorithmVersion: 'v', context: {}, event: {} });
  const plain = invocation(args(base)).verification;
  for (const k of ['cohort', 'staysGraceMs', 'graceUsedMs', 'earlyStays', 'earlyStaysUsed']) assert.equal(k in plain, false, k);
  const arm = invocation(args({ ...base, cohort: 'nuitee-v1', staysGraceMs: 3000, graceUsedMs: 1200, earlyStays: 2, earlyStaysUsed: 1 })).verification;
  assert.equal(arm.cohort, 'nuitee-v1');
  assert.equal(arm.staysGraceMs, 3000); assert.equal(arm.graceUsedMs, 1200);
  assert.equal(arm.earlyStays, 2); assert.equal(arm.earlyStaysUsed, 1);
  assert.equal(invocation(args({ ...base, cohort: 'other' })).verification.cohort, undefined, 'only the known label');
});
