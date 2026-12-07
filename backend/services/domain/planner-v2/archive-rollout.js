'use strict';

const enabled = value => String(value || '').trim().toLowerCase() === 'on';
const maximumTrialMs = 650;

function archiveMode(env, verifiedTeam, v2Mode) {
  if (!verifiedTeam || !['on', 'shadow'].includes(v2Mode)) return null;
  if (v2Mode === 'on' && enabled(env.PLANNER_V2_BALANCED_ARCHIVE_TEAM)) return 'team';
  return enabled(env.PLANNER_V2_BALANCED_ARCHIVE_SHADOW) ? 'shadow' : null;
}

function metrics(trips) {
  const shapes = {};
  const shapeFloors = {};
  const routes = {};
  let minimum = Infinity;
  for (const t of trips) {
    minimum = Math.min(minimum, t.planningUsd);
    const k = t.cities.length;
    shapes[k] = (shapes[k] || 0) + 1;
    (routes[k] ??= new Set()).add(t.cities.join('>'));
    shapeFloors[k] = Math.min(shapeFloors[k] ?? Infinity, t.planningUsd);
  }
  return { count: trips.length, minimumUsd: Number.isFinite(minimum) ? minimum : null, shapes, shapeFloors,
    orderedRoutes: Object.fromEntries(Object.entries(routes).map(([k, values]) => [k, values.size])) };
}

function protectedTrips(trips, limitUsd) {
  return trips.filter(t => Number.isFinite(t.planningUsd) && t.planningUsd <= limitUsd && t.pWithinLimit >= 0.8);
}

function floorRegression(before, after) {
  if (before.minimumUsd != null && (after.minimumUsd == null || after.minimumUsd > before.minimumUsd)) return 'price-floor-regression';
  if (Object.keys(before.shapes).some(k => !after.shapes[k])) return 'trip-shape-regression';
  if (Object.keys(before.shapes).some(k => after.shapeFloors[k] > before.shapeFloors[k])) return 'shape-price-floor-regression';
  return null;
}

function comparePlans(before, after, limitUsd) {
  if (!before) return null;
  for (const surface of ['ranked', 'order']) {
    const regression = floorRegression(metrics(protectedTrips(before[surface], limitUsd)), metrics(protectedTrips(after[surface], limitUsd)));
    if (regression) return { surface, regression };
  }
  return null;
}

function trial({ mode, baseline, baselinePlan, limitUsd, baselineSends, baselineTruncated, remainingMs, run, elapsed = () => Date.now() }) {
  if (!mode) return null;
  const before = metrics(baseline);
  const started = elapsed();
  const budgetMs = Math.min(maximumTrialMs, remainingMs);
  let status, candidate = null, observed = null, outputRegression = null;
  if (baselineTruncated) status = 'baseline-truncated';
  else if (budgetMs < 100) status = 'insufficient-headroom';
  else {
    try {
      const after = run(budgetMs);
      observed = metrics(after.all);
      if (after.plan) observed.sends = after.plan.verification.sends;
      if (after.scope.truncated || elapsed() - started > budgetMs) status = 'trial-truncated';
      else if (floorRegression(before, observed)) status = floorRegression(before, observed);
      else if ((outputRegression = comparePlans(baselinePlan, after.plan, limitUsd))) status = outputRegression.regression;
      else if (observed.sends > baselineSends) status = 'request-envelope-regression';
      else { status = 'pass'; candidate = mode === 'team' ? after : null; }
    } catch {
      status = 'trial-error';
    }
  }
  return { candidate, diagnostics: { mode, status, selected: !!candidate, budgetMs: Math.max(0, budgetMs),
    elapsedMs: elapsed() - started, baseline: { ...before, sends: baselineSends }, ...(observed ? { trial: observed } : {}), ...(outputRegression ? { outputRegression } : {}) } };
}

module.exports = { archiveMode, trial };
