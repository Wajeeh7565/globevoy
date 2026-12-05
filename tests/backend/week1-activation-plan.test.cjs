'use strict';
// GV-REC-CHECKPOINT-1: the week 1 activation tool changes only the named step's keys and never
// switches short trips on. Pure planning only; no AWS call.
const test = require('node:test');
const assert = require('node:assert/strict');
const { STEPS, plan, settingsHash } = require('../../ops/release/activate-week1.cjs');

const PROD = { CORS_ORIGIN: 'x', IGNAV_QUOTA_ENABLED: 'on', PRICE_INDEX_PLANNING: 'on', FARE_MAP_HOTEL_PLAN: 'on' };

test('dedupe-stable adds exactly two keys and keeps every other setting', () => {
  const p = plan(PROD, 'dedupe-stable', 'activate');
  assert.deepEqual(p.changed, ['FARE_MAP_DEDUPE_ROUTES', 'FARE_MAP_STABLE_RESULTS']);
  assert.deepEqual(p.next, { ...PROD, FARE_MAP_DEDUPE_ROUTES: 'on', FARE_MAP_STABLE_RESULTS: 'on' });
  assert.notEqual(p.before, p.after);
});

test('deactivate is the exact rollback: settings hash returns to the original', () => {
  const on = plan(PROD, 'dedupe-stable', 'activate').next;
  const off = plan(on, 'dedupe-stable', 'deactivate');
  assert.deepEqual(off.next, PROD);
  assert.equal(off.after, settingsHash(PROD));
});

test('repeating an activation changes nothing', () => {
  const on = plan(PROD, 'dedupe-stable', 'activate').next;
  assert.deepEqual(plan(on, 'dedupe-stable', 'activate').changed, []);
});

test('short trips are never part of a step and block any write while on', () => {
  assert.ok(Object.values(STEPS).every(keys => !('FARE_MAP_SHORT_TRIPS' in keys)));
  assert.throws(() => plan({ ...PROD, FARE_MAP_SHORT_TRIPS: 'on' }, 'dedupe-stable', 'activate'), /must stay off/);
  assert.doesNotThrow(() => plan({ ...PROD, FARE_MAP_SHORT_TRIPS: 'off' }, 'dedupe-stable', 'activate'));
});

test('unknown steps and modes are refused', () => {
  assert.throws(() => plan(PROD, 'short-trips', 'activate'), /Unknown step/);
  assert.throws(() => plan(PROD, 'dedupe-stable', 'enable'), /Mode/);
});

test('checkpoint 2 steps are separate, one key each', () => {
  assert.deepEqual(plan(PROD, 'member-fill', 'activate').changed, ['FARE_MAP_MEMBER_FILL']);
  assert.deepEqual(plan(PROD, 'layover-rule', 'activate').changed, ['FARE_MAP_LAYOVER_RULE']);
});

test('GV-REC-V2-V48: the date-pass step changes one key and rolls back exactly', () => {
  const on = plan(PROD, 'v2-date-pass', 'activate');
  assert.deepEqual(on.changed, ['PLANNER_V2_DATE_PASS']);
  assert.equal(on.next.PLANNER_V2_DATE_PASS, 'on');
  assert.deepEqual(plan(on.next, 'v2-date-pass', 'deactivate').next, PROD);
  assert.ok(!('PLANNER_V2_DATE_PASS_READS' in STEPS['v2-date-pass']), 'the read allowance keeps its default (24)');
});
