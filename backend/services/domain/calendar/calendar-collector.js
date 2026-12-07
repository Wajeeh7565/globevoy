'use strict';
// GV-IGNAV-CALENDAR: scheduled and on-demand collection into the calendar matrix.
//
// Flags (all off by default; production collection and paid refresh stay disabled):
//   IGNAV_CALENDAR_COLLECT=on    scheduled collection may run (also needs { approved: true } from the operator)
//   IGNAV_CALENDAR_ON_DEMAND=on  a search may refresh a few missing pairs (IGNAV_CALENDAR_ON_DEMAND_MAX, default 2)
//   IGNAV_CALENDAR_READ=on       the optimizer reads calendar cells as estimated fares
//   IGNAV_CALENDAR_MAX_REQUESTS  scheduled run budget (default 100, at most 1000)
// Spending: every request goes through the source, which reserves with quotaPurpose 'calendar' (Ignav purpose
// cap, so calendars can never starve live checks). Requests for the same pair-month are coalesced, and a
// pair-month already fresh is never requested (shared cached coverage across searches and runs).
const { prioritise, pairsForOrigin } = require('./calendar-priorities');

const on = (env, k) => String(env[k] || '').trim().toLowerCase() === 'on';
const bounded = (raw, def, lo, hi) => { const n = Number(raw); return Number.isInteger(n) && n >= lo && n <= hi ? n : def; };
const monthsFrom = (nowMs, n) => Array.from({ length: n }, (_, i) => { const d = new Date(nowMs); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + i); return d.toISOString().slice(0, 7); });

function createCollector({ source, matrix, clock = Date.now }) {
  const inFlight = new Map();
  const totals = { requests: 0, ok: 0, failed: 0, cells: 0, coalesced: 0, failedByReason: {} };

  async function fetchPairMonth(job, options) {
    const key = job.from + '>' + job.to + '|' + job.month;
    if (inFlight.has(key)) { totals.coalesced++; return inFlight.get(key); }
    const work = (async () => {
      totals.requests++;
      let r;
      try { r = await source.fetchMonth(job, { ...options, quotaPurpose: 'calendar' }); }
      catch (_) { r = { ok: false, reason: 'calendar-source-error', cells: [] }; }
      // The provider's reason and HTTP status are kept (e.g. ignav-http-error:400, ignav-timeout) so a run reports why jobs
      // failed and the job runner can tell definitive refusals from requests that may already have been charged.
      if (!r?.ok) { const reason = (r?.reason || 'calendar-source-error') + (r?.status ? ':' + r.status : ''); totals.failed++; totals.failedByReason[reason] = (totals.failedByReason[reason] || 0) + 1; return { ok: false, reason, added: 0 }; }
      totals.ok++;
      let added = 0;
      for (const cell of r.cells || []) if (cell.from === job.from && cell.to === job.to && String(cell.date).startsWith(job.month) && matrix.put(cell)) added++;
      totals.cells += added;
      return { ok: true, added };
    })();
    inFlight.set(key, work);
    try { return await work; } finally { inFlight.delete(key); }
  }

  // Scheduled run (EventBridge in production; disabled). Returns what it did and what it deferred.
  // jobs (optional): exact directed pair-months from an approved manifest ({ from, to, month, kind }). When given, only
  // those are planned (still skipping fresh coverage, within IGNAV_CALENDAR_MAX_REQUESTS); destinations are ignored.
  // remainingMs (optional): the Lambda context's getRemainingTimeInMillis. No new round starts with less than reserveMs
  // left (one round of requests at IGNAV_TIMEOUT_MS plus a save must finish before the platform timeout); the
  // unstarted jobs come back as deferredJobs. onRound(round, results) (optional) runs after every round, so the caller
  // can persist progress (cells and which jobs finished) and a timeout loses at most one round.
  // beforeRound(round) (optional) runs before a round is sent; it returns false when the round's paid requests could not
  // be claimed durably, and then nothing more is sent (stopped: calendar-claim-failed; the round comes back deferred).
  // skip (optional): job keys (from>to|month) never planned, e.g. already finished or claimed in this run.
  async function runScheduled({ origin, destinations, intercity = [], hot = new Set(), months = 6, env = process.env, approved = false, dryRun = false, deadlineMs = 600000, concurrency = 4, jobs = null,
    remainingMs = null, reserveMs = 20000, onRound = null, beforeRound = null, skip = null } = {}) {
    if (!on(env, 'IGNAV_CALENDAR_COLLECT')) return { ok: false, reason: 'calendar-collection-off' };
    if (!approved) return { ok: false, reason: 'calendar-collection-not-approved' };
    if (!source.integrated && !dryRun) return { ok: false, reason: 'calendar-source-not-integrated' };
    const now = clock(), stop = now + deadlineMs;
    const candidates = Array.isArray(jobs) ? jobs.map(j => ({ from: j.from, to: j.to, month: j.month, kind: j.kind || 'outbound', demand: 1 })) : pairsForOrigin(origin, destinations, { intercity, hot });
    const plan = prioritise({ candidates: skip && Array.isArray(jobs) ? candidates.filter(c => !skip.has(c.from + '>' + c.to + '|' + c.month)) : candidates, matrix, nowMs: now,
      budget: bounded(env.IGNAV_CALENDAR_MAX_REQUESTS, 100, 0, 1000), months: monthsFrom(now, months) });
    if (skip && !Array.isArray(jobs)) plan.selected = plan.selected.filter(j => !skip.has(j.from + '>' + j.to + '|' + j.month));
    if (dryRun) return { ok: true, dryRun: true, selected: plan.selected, deferred: plan.deferred.length };
    const results = [];
    let stopped = null;
    for (let i = 0; i < plan.selected.length; i += concurrency) {
      if (clock() >= stop) { stopped = 'calendar-deadline'; break; }
      const left = typeof remainingMs === 'function' ? Number(remainingMs()) : Infinity;
      if (left < reserveMs) { stopped = 'calendar-time-budget'; break; }
      const round = plan.selected.slice(i, i + concurrency);
      if (beforeRound && (await beforeRound(round)) === false) { stopped = 'calendar-claim-failed'; break; }
      const batch = await Promise.all(round.map(job => fetchPairMonth(job, { env })));
      results.push(...batch);
      // onRound(round, batch) persists progress; it returns false when storage keeps failing (stop sending).
      if (onRound && (await onRound(round, batch)) === false) { stopped = 'calendar-store-failing'; break; }
      if (batch.some(b => /quota|killed|stopped/.test(b.reason || ''))) { stopped = 'calendar-spending-guard'; break; } // spending guard said stop
    }
    const deferredJobs = plan.selected.slice(results.length).map(({ from, to, month, kind }) => ({ from, to, month, kind: kind || 'outbound' }));
    return { ok: true, attempted: results.length, succeeded: results.filter(r => r.ok).length, deferred: plan.deferred.length + deferredJobs.length,
      ...(stopped ? { stopped } : {}), deferredJobs, totals: { ...totals, failedByReason: { ...totals.failedByReason } } };
  }

  // On-demand: a search found pairs with no fresh calendar data. Refresh at most a few, within the deadline.
  async function onDemand(pairs, { env = process.env, remainingMs = Infinity, searchSpend, spendLedger, verification } = {}) {
    if (!on(env, 'IGNAV_CALENDAR_ON_DEMAND') || !source.integrated) return { ok: false, reason: 'calendar-on-demand-off', refreshed: 0 };
    if (remainingMs < 4000) return { ok: false, reason: 'calendar-too-little-time', refreshed: 0 };
    const now = clock();
    const plan = prioritise({ candidates: pairs, matrix, nowMs: now, budget: bounded(env.IGNAV_CALENDAR_ON_DEMAND_MAX, 2, 0, 6), months: [...new Set(pairs.map(p => p.month).filter(Boolean))].length ? [...new Set(pairs.map(p => p.month).filter(Boolean))] : monthsFrom(now, 1) });
    const results = await Promise.all(plan.selected.map(job => fetchPairMonth(job, { env, searchSpend, spendLedger, verification })));
    return { ok: true, refreshed: results.filter(r => r.ok).length, requested: results.length };
  }

  return { runScheduled, onDemand, totals };
}

// Candidate generation: calendar rows for the optimizer's reads (same channel as SerpApi discovery rows).
function calendarRows(matrix, origins, months, nowMs) {
  const out = new Map();
  const froms = new Set(origins);
  for (const key of matrix.pairs()) froms.add(key.split('>')[0]); // return and intercity legs start elsewhere
  for (const from of froms) for (const month of months) {
    const rows = matrix.rowsFor(from, month, nowMs);
    if (rows.length) out.set(from + '#' + month, rows);
  }
  return out;
}

// Merge several discovery row maps (SerpApi, calendar) into one for options.discoveryRows.
function mergeRowMaps(...maps) {
  const out = new Map();
  for (const m of maps) if (m && typeof m.forEach === 'function') m.forEach((rows, key) => { out.set(key, [...(out.get(key) || []), ...rows]); });
  return out;
}

module.exports = { createCollector, calendarRows, mergeRowMaps, enabledRead: (env = process.env) => on(env, 'IGNAV_CALENDAR_READ'), _internal: { monthsFrom } };
