'use strict';
// GV-REC-V2-012 entry point. PLANNER_V2 is off by default; the current engine stays the planner and the fallback.
//   PLANNER_V2=off (default)  never runs.
//   PLANNER_V2=shadow         runs beside the current engine for comparison logs; its trips are never served.
//   PLANNER_V2=on             (not to be set without owner approval) its trips are offered first; any error, no instance,
//                             or no trip falls back to the current engine's result.
// PLANNER_V2_ALGORITHM = pareto-dp (default) | beam. Every price it produces is an estimate: trips still go through
// live verification before a confirmed price is shown.
const core = require('./planner-core');

const mode = env => { const v = String(env?.PLANNER_V2 || '').trim().toLowerCase(); return v === 'on' || v === 'shadow' ? v : 'off'; };

async function planWithFallback(query, { env = process.env, instance, fallback, log = () => {}, options = {} } = {}) {
  const m = mode(env);
  if (m === 'off' || !instance) return { source: 'current-engine', result: await fallback(), v2: null };
  let v2 = null, error = null;
  try {
    const algorithm = String(env.PLANNER_V2_ALGORITHM || 'pareto-dp').toLowerCase() === 'beam' ? 'beam' : 'pareto-dp';
    v2 = (algorithm === 'beam' ? core.beamSearch : core.paretoDp)(instance, query, options);
  } catch (e) { error = e?.message || String(e); }
  log({ component: 'planner-v2', mode: m, ok: !!v2?.best, error, ms: v2?.ms, trips: v2?.stats?.trips, capped: v2?.stats?.capped });
  if (m === 'on' && v2?.recommended?.length) return { source: 'planner-v2', result: v2, v2 };
  return { source: 'current-engine', result: await fallback(), v2 };
}

module.exports = { mode, planWithFallback, paretoDp: core.paretoDp, beamSearch: core.beamSearch };
