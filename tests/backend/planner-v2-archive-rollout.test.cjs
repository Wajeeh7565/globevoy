'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runV2 } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { archiveMode, trial } = require('../../backend/services/domain/planner-v2/archive-rollout');
const { createRouteRetention } = require('../../backend/services/domain/planner-v2/route-retention');
const { utcOffsetHours } = require('../../backend/services/domain/routing/stay-burden');

const shadow = { PLANNER_V2_BALANCED_ARCHIVE_SHADOW: 'on' };
const team = { PLANNER_V2_BALANCED_ARCHIVE_TEAM: 'on' };
const city = (codes, price) => ({ cities: codes, planningUsd: price });
const cheap = city(['YUL'], 450), multi = city(['YUL', 'YOW'], 670);

test('reused zone formatters keep date-specific offsets, fractional offsets and unknown zones', () => {
  assert.equal(utcOffsetHours('America/Toronto', '2027-01-12'), -5);
  assert.equal(utcOffsetHours('America/Toronto', '2027-07-12'), -4);
  assert.equal(utcOffsetHours('America/St_Johns', '2027-01-12'), -3.5);
  assert.equal(utcOffsetHours('unknown/zone', '2027-01-12'), null);
});

test('route retention bounds materialization per shape and picks one label per ordered route', () => {
  const archive = createRouteRetention({ routesPerShape: 2 });
  const materialized = [];
  const add = (visited, u, cost) => archive.add({ visited, u, cost }, cost, label => {
    materialized.push(label.visited.join('>'));
    return label;
  });
  for (const market of ['A', 'B', 'C', 'D', 'E']) add([market], market.charCodeAt(0), 100);
  add(['E'], 69, 50);
  add(['D', 'E'], 2, 100);
  add(['E', 'D'], 3, 100);
  add(['D', 'E'], 1, 10);
  add(['A', 'B', 'C'], 1, 100);
  assert.deepEqual(materialized, []);
  const result = archive.trips();
  assert.deepEqual(materialized, ['E', 'D', 'E>D', 'D>E', 'A>B>C']);
  assert.deepEqual(result.slice(0, 2).map(x => x.cost), [50, 100]);
});

test('shadow and team activation are independent and require server-verified team scope', () => {
  assert.equal(archiveMode({}, 'team-hash', 'on'), null);
  assert.equal(archiveMode({ ...shadow, ...team }, null, 'on'), null);
  assert.equal(archiveMode(team, 'team-hash', 'shadow'), null);
  assert.equal(archiveMode(shadow, 'team-hash', 'on'), 'shadow');
  assert.equal(archiveMode({ ...shadow, ...team }, 'team-hash', 'shadow'), 'shadow');
  assert.equal(archiveMode(team, 'team-hash', 'on'), 'team');
});

test('trial falls back on deadline, budget-floor, shape and send regressions', () => {
  const baseline = [cheap, multi];
  const check = (opts = {}, all = baseline, sends = 6, truncated = false) => trial({ mode: 'team', baseline,
    baselineSends: 6, remainingMs: 1000, elapsed: () => 0,
    run: () => ({ all, scope: { truncated }, plan: { verification: { sends } } }), ...opts });
  assert.equal(check().diagnostics.budgetMs, 650);
  assert.equal(check().diagnostics.selected, true);
  assert.equal(check({ mode: 'shadow' }).candidate, null);
  assert.equal(check({ remainingMs: 99, run: assert.fail }).diagnostics.status, 'insufficient-headroom');
  assert.equal(check({ baselineTruncated: true, run: assert.fail }).diagnostics.status, 'baseline-truncated');
  assert.equal(check({}, baseline, 6, true).diagnostics.status, 'trial-truncated');
  assert.equal(check({}, [city(['YUL'], 455), multi]).diagnostics.status, 'price-floor-regression');
  assert.equal(check({}, [cheap]).diagnostics.status, 'trip-shape-regression');
  assert.equal(check({}, [cheap, city(['YUL', 'YOW'], 680)]).diagnostics.status, 'shape-price-floor-regression');
  assert.equal(check({}, baseline, 7).diagnostics.status, 'request-envelope-regression');
  assert.equal(check({ run: assert.fail }).diagnostics.status, 'trial-error');
});

test('shadow uses the same planned routes and reads as V48 and guest traffic cannot invoke the archive', async () => {
  const now = Date.parse('2026-12-04T12:00Z');
  const env = { PLANNER_V2: 'on', PLANNER_V2_DEADLINE_MS: '3000' };
  const q = { origin: 'Toronto (YTO)', departureDate: '2027-01-12', returnDate: '2027-01-17', budget: 2500, currency: 'CAD' };
  const readRoutes = (from, month) => ['YTO', 'YUL', 'YOW', 'BOS'].filter(to => to !== from).flatMap(destination =>
    ['12', '14', '17'].map(day => ({ origin: from, destination, departureDate: month + '-' + day, priceUsd: 95,
      stops: 0, durationMinutes: 90, observedAt: new Date(now).toISOString() })));
  const review = (flags, plannerV2Team) => runV2(q, { now, readRoutes, fallback: false, plannerV2Team, env: { ...env, ...flags } });
  const incumbent = await review({});
  const guest = await review({ ...shadow, ...team });
  const observed = await review(shadow, 'team-hash');
  const active = await review(team, 'team-hash');
  assert.ok(incumbent.order.length);
  assert.equal(incumbent.archive, undefined);
  assert.equal(guest.archive, undefined);
  assert.equal(observed.archive.selected, false);
  assert.deepEqual(observed.order, incumbent.order);
  assert.deepEqual(guest.order, incumbent.order);
  assert.deepEqual(observed.reads, incumbent.reads);
  assert.deepEqual(active.reads, incumbent.reads);
  assert.ok(active.order.length <= 8 && active.verification.sends <= incumbent.verification.sends);
});

test('archive preserves the actual protected verification floor for every useful shape', () => {
  const { trial } = require('../../backend/services/domain/planner-v2/archive-rollout');
  const single = { cities: ['A'], planningUsd: 900, pWithinLimit: 0.9 };
  const three = { cities: ['A','B','C'], planningUsd: 2284, pWithinLimit: 0.9 };
  const higher = { ...three, planningUsd: 2400 };
  const fallback = { ...three, planningUsd: 1500, pWithinLimit: 0.7 };
  const baseline = [single, three, higher, fallback];
  const run = order => ({ all: baseline, scope: {}, plan: { ranked: baseline, order, verification: { sends: 11 } } });
  const options = { mode:'team', baseline, limitUsd:2500, baselinePlan:run([single,three]).plan,
    baselineSends:11, remainingMs:1000, elapsed:()=>0 };
  const bad = trial({ ...options, run:()=>run([single,higher,fallback]) });
  assert.equal(bad.candidate,null);
  assert.equal(bad.diagnostics.status,'shape-price-floor-regression');
  assert.equal(bad.diagnostics.outputRegression.surface,'order');
  assert.ok(trial({ ...options, run:()=>run([single,three]) }).candidate);
  const changedRanking=run([single,three]);
  changedRanking.plan.ranked=[single,higher,fallback];
  assert.equal(trial({ ...options, run:()=>changedRanking }).diagnostics.outputRegression.surface,'ranked');
});
