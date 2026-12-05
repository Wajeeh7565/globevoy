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

function trial({ mode, baseline, baselineSends, baselineTruncated, remainingMs, run, elapsed = () => Date.now() }) {
  if (!mode) return null;
  const before = metrics(baseline);
  const started = elapsed();
  const budgetMs = Math.min(maximumTrialMs, remainingMs);
  let status, candidate = null, observed = null;
  if (baselineTruncated) status = 'baseline-truncated';
  else if (budgetMs < 100) status = 'insufficient-headroom';
  else {
    try {
      const after = run(budgetMs);
      observed = metrics(after.all);
      if (after.plan) observed.sends = after.plan.verification.sends;
      if (after.scope.truncated || elapsed() - started > budgetMs) status = 'trial-truncated';
      else if (before.minimumUsd != null && (observed.minimumUsd == null || observed.minimumUsd > before.minimumUsd)) status = 'price-floor-regression';
      else if (Object.keys(before.shapes).some(k => !observed.shapes[k])) status = 'trip-shape-regression';
      else if (Object.keys(before.shapes).some(k => observed.shapeFloors[k] > before.shapeFloors[k])) status = 'shape-price-floor-regression';
      else if (observed.sends > baselineSends) status = 'request-envelope-regression';
      else { status = 'pass'; candidate = mode === 'team' ? after : null; }
    } catch {
      status = 'trial-error';
    }
  }
  return { candidate, diagnostics: { mode, status, selected: !!candidate, budgetMs: Math.max(0, budgetMs),
    elapsedMs: elapsed() - started, baseline: { ...before, sends: baselineSends }, ...(observed ? { trial: observed } : {}) } };
}

module.exports = { archiveMode, trial };
