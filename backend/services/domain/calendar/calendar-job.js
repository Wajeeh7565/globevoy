'use strict';
// GV-IGNAV-CALENDAR: scheduled collection job (EventBridge -> Lambda). DISABLED: it refuses unless
// IGNAV_CALENDAR_COLLECT=on AND IGNAV_CALENDAR_APPROVED=true AND a store is configured. Nothing schedules it yet
// (ops/ignav/calendar-schedule-template.yml is a disabled template, not deployed).
// Event: { origin: 'YYZ', storeOrigin?: 'YTO', destinations?: [...], intercity?: ['LIS-MAD', ...], months?: 6, maxRequests?: n, dryRun?: bool,
//          jobs?: [{ from: 'YYZ', to: 'LIS', month: '2027-01', kind?: 'outbound' }, ...] }
// jobs (V49): exact directed pair-months from an approved manifest. When present, only those are planned (fresh months are
// still skipped, and maxRequests / IGNAV_CALENDAR_MAX_REQUESTS still bound the run); destinations and months are not used.
// An invalid jobs list is refused whole. Keep each invocation within the Ignav per-instance guard (60 a minute).
// Also invokable directly by an operator through the recommendations Lambda ({"globevoyJob":"ignav-calendar", ...}).
// Route coverage: destinations come from the event, else from the fare map's shortlist for the origin
// (deps.shortlist(origin) -> [{ code, demand }]), cheapest and most frequent first.
const { createCollector } = require('./calendar-collector');
const { storeFromEnv } = require('./calendar-store');
const { createIgnavCalendarSource } = require('../../providers/flights/ignav/ignav-calendar-source');

const crypto = require('node:crypto');

// Direct invocation by an operator (aws lambda invoke with {"globevoyJob":"ignav-calendar", ...}); never an HTTP request.
// Time left (Lambda context) below which no new round of requests starts: one round of requests at IGNAV_TIMEOUT_MS
// (default 15 s, at most 30 s; the same bounds as ignav.js) plus the matrix and run-record saves (SAVE_ALLOWANCE_MS)
// must finish inside the function timeout. Never below RESERVE_MS.
const RESERVE_MS = 20000;
const SAVE_ALLOWANCE_MS = 5000;
function reserveFor(env = process.env) {
  const n = Math.round(Number(env.IGNAV_TIMEOUT_MS));
  const timeout = Number.isFinite(n) ? Math.min(30000, Math.max(1000, n)) : 15000;
  return Math.max(RESERVE_MS, timeout + SAVE_ALLOWANCE_MS);
}

// GV-REC-V2-V52 (paid-request safety):
// - Lease: one paid run per store origin at a time (<prefix>/<origin>/lock.json, conditional writes). A second
//   invocation, including an AWS CLI retry of a run that is still going, is refused before it sends anything.
//   The lease lasts the invocation's remaining time plus LEASE_MARGIN_MS, so a killed run's lease simply expires.
// - Run record: <prefix>/<origin>/runs/<runId>.json lists the jobs already finished (with or without cells, or refused
//   for good). A resumed or retried run with the same runId skips them, so nothing is bought twice. runId is the
//   event's runId or, for an exact jobs list, a hash of it (an identical retried event resumes the same run).
//   Transient failures (timeouts, network, provider errors, quota stops) are not recorded and are retried on resume.
// - Storage: MAX_SAVE_FAILURES consecutive failed saves stop the run (calendar-store-failing): no further request is
//   bought while results cannot be kept.
// - Quota: every request is still reserved in the Ignav ledger (purpose 'calendar') before it is sent, so caps hold
//   across retries and interrupted invocations; a reservation made by a killed invocation stays counted.
const LEASE_NAME = 'lock.json';
const LEASE_DEFAULT_MS = 120000;
const LEASE_MARGIN_MS = 10000;
const MAX_SAVE_FAILURES = 2;
const RUN_ID = /^[A-Za-z0-9._-]{1,64}$/;
// Recorded as finished, so a resumed or retried run does not send them again:
// - DEFINITIVE: refusals that will not change (past month, invalid request, a 4xx client error other than 429).
// - AMBIGUOUS: timeouts. The provider may have completed and charged the request after we stopped waiting, so it is
//   never re-sent automatically; an operator can include the job again in a new run deliberately.
const DEFINITIVE = /month-past|invalid-request|ignav-http-error:4(?!29)\d\d/;
const AMBIGUOUS = /timeout/;
const jobKey = j => `${j.from}>${j.to}|${j.month}`;
function runIdOf(event, jobs) {
  if (event.runId != null) return RUN_ID.test(String(event.runId)) ? String(event.runId) : false;
  if (!jobs) return null;
  return 'jobs-' + crypto.createHash('sha256').update(JSON.stringify(jobs.map(jobKey))).digest('hex').slice(0, 16);
}
async function acquireLease(store, origin, runId, nowMs, leaseMs) {
  const cur = await store.readJson(origin, LEASE_NAME);
  if (cur && !cur.value?.released && Date.parse(cur.value?.expiresAt) > nowMs)
    return { ok: false, heldBy: cur.value.runId || null, expiresAt: cur.value.expiresAt };
  const value = { runId, acquiredAt: new Date(nowMs).toISOString(), expiresAt: new Date(nowMs + leaseMs).toISOString() };
  try {
    const w = await store.writeJson(origin, LEASE_NAME, value, cur ? { ifMatch: cur.etag } : { ifNoneMatch: '*' });
    return { ok: true, etag: w.etag, value };
  } catch (e) {
    if (e?.code === 'PreconditionFailed') return { ok: false, heldBy: 'concurrent-invocation' };
    throw e;
  }
}
async function releaseLease(store, origin, lease, nowMs) {
  try { await store.writeJson(origin, LEASE_NAME, { ...lease.value, released: true, releasedAt: new Date(nowMs).toISOString() }, { ifMatch: lease.etag }); return true; }
  catch (_) { return false; } // it expires on its own
}

function isCalendarJobEvent(event) { return !!event && event.globevoyJob === 'ignav-calendar' && !event.rawPath && !event.requestContext; }

const IATA = /^[A-Z]{3}$/;
// Intercity pairs ("LIS-MAD" or {from, to}) for multi-city trips; invalid entries are ignored.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const KINDS = new Set(['outbound', 'return', 'intercity']);
function jobsOf(list) {
  if (list == null) return null;
  if (!Array.isArray(list) || !list.length || list.length > 1000) return false;
  const out = [];
  for (const j of list) {
    const from = String(j?.from || '').toUpperCase(), to = String(j?.to || '').toUpperCase(), month = String(j?.month || ''), kind = j?.kind || 'outbound';
    if (!IATA.test(from) || !IATA.test(to) || from === to || !MONTH.test(month) || !KINDS.has(kind)) return false;
    out.push({ from, to, month, kind });
  }
  return out;
}

function intercityOf(list) {
  return (Array.isArray(list) ? list : []).map(p => typeof p === 'string' ? { from: p.slice(0, 3), to: p.slice(4, 7), ok: /^[A-Z]{3}-[A-Z]{3}$/.test(p) } : { ...p, ok: true })
    .filter(p => p.ok && IATA.test(p.from) && IATA.test(p.to) && p.from !== p.to).map(({ from, to, demand }) => ({ from, to, demand }));
}

async function handler(event = {}, deps = {}) {
  const env = deps.env || process.env;
  const origin = String(event.origin || '').toUpperCase();
  if (!IATA.test(origin)) return { ok: false, reason: 'calendar-job-origin-required' };
  // storeOrigin: the code searches load the matrix under (the fare map's city code, e.g. YTO for Toronto), when the
  // airport code Ignav is asked for (YYZ) differs. Default: the origin.
  const storeOrigin = String(event.storeOrigin || origin).toUpperCase();
  if (!IATA.test(storeOrigin)) return { ok: false, reason: 'calendar-job-store-origin-invalid' };
  const store = deps.store || storeFromEnv(env);
  if (!store) return { ok: false, reason: 'calendar-store-not-configured' };
  const approved = String(env.IGNAV_CALENDAR_APPROVED || '') === 'true';
  const jobs = jobsOf(event.jobs);
  if (jobs === false) return { ok: false, reason: 'calendar-job-jobs-invalid' };
  const destinations = jobs ? [] : event.destinations || (deps.shortlist ? await deps.shortlist(origin) : []);
  if (!jobs && !destinations.length) return { ok: false, reason: 'calendar-job-no-destinations' };
  const dryRun = !!event.dryRun;
  const runId = runIdOf(event, jobs);
  if (runId === false) return { ok: false, reason: 'calendar-job-run-id-invalid' };
  const clock = deps.clock || Date.now;
  const collectOn = String(env.IGNAV_CALENDAR_COLLECT || '').trim().toLowerCase() === 'on';
  // Refusals that send nothing come before the lease (the collector checks them again).
  if (!collectOn) return { ok: false, reason: 'calendar-collection-off' };
  if (!approved) return { ok: false, reason: 'calendar-collection-not-approved' };
  let lease = null, done = {}, record = null;
  if (!dryRun) {
    const left = typeof deps.getRemainingTimeInMillis === 'function' ? Number(deps.getRemainingTimeInMillis()) : NaN;
    lease = await acquireLease(store, storeOrigin, runId || 'unnamed', clock(), Number.isFinite(left) ? left + LEASE_MARGIN_MS : LEASE_DEFAULT_MS);
    if (!lease.ok) return { ok: false, reason: 'calendar-job-already-running', heldBy: lease.heldBy, expiresAt: lease.expiresAt || null };
  }
  try {
    if (runId && !dryRun) {
      record = await store.readJson(storeOrigin, `runs/${runId}.json`);
      done = record?.value?.done || {};
    }
    const pending = jobs ? jobs.filter(j => !done[jobKey(j)]) : null;
    const alreadyDone = jobs ? jobs.length - pending.length : 0;
    if (jobs && !pending.length) return { ok: true, runId, attempted: 0, succeeded: 0, alreadyDone, deferred: 0, deferredJobs: [], storeOrigin };
    let { matrix, etag } = await store.load(storeOrigin);
    const collector = createCollector({ source: deps.source || createIgnavCalendarSource(), matrix, clock: deps.clock });
    // Progress is saved after every round (matrix conditional on the ETag, merged on a conflict; then the run record),
    // so a Lambda timeout loses at most the round in flight.
    let saved = null, saves = 0, dirty = false, saveError = null, failures = 0, recordEtag = record?.etag || null;
    const awaiting = [];
    async function persistMatrix() {
      try {
        saved = await store.save(storeOrigin, matrix, etag); saves++;
        if (saved.saved) { etag = saved.etag || etag; dirty = false; return true; }
        saveError = saved.reason || 'calendar-store-conflict'; return false;
      } catch (e) { saveError = String(e?.code || e?.name || 'calendar-store-error'); saved = { saved: false, reason: saveError }; return false; }
    }
    async function persistRecord() {
      if (!runId) return true;
      try {
        const w = await store.writeJson(storeOrigin, `runs/${runId}.json`, { runId, origin, storeOrigin, updatedAt: new Date(clock()).toISOString(), done },
          recordEtag ? { ifMatch: recordEtag } : { ifNoneMatch: '*' });
        recordEtag = w.etag; return true;
      } catch (e) { saveError = String(e?.code || e?.name || 'calendar-run-record-error'); return false; }
    }
    const run = await collector.runScheduled({ origin, destinations, jobs: pending, intercity: intercityOf(event.intercity), months: event.months || 6, approved, dryRun,
      env: { ...env, ...(event.maxRequests ? { IGNAV_CALENDAR_MAX_REQUESTS: String(event.maxRequests) } : {}) },
      remainingMs: deps.getRemainingTimeInMillis, reserveMs: deps.reserveMs ?? reserveFor(env),
      onRound: async (round, results) => {
        if (results.some(r => r.ok && r.added > 0)) dirty = true;
        round.forEach((j, i) => { const r = results[i];
          if (r?.ok || DEFINITIVE.test(r?.reason || '') || AMBIGUOUS.test(r?.reason || ''))
            awaiting.push([jobKey(j), { at: new Date(clock()).toISOString(), outcome: r.ok ? (r.added > 0 ? 'cells' : 'empty') : AMBIGUOUS.test(r.reason) ? 'ambiguous-' + r.reason : r.reason }]); });
        // The matrix first: a job is recorded as finished only once its cells are stored (a round whose save failed
        // is recorded by the next successful save, which stores its cells too).
        const matrixOk = dirty ? await persistMatrix() : true;
        if (matrixOk) { for (const [k, v] of awaiting) done[k] = v; awaiting.length = 0; }
        const ok = matrixOk && await persistRecord();
        failures = ok ? 0 : failures + 1;
        return failures < MAX_SAVE_FAILURES;
      } });
    if (!run.ok || run.dryRun) return { ...run, ...(runId ? { runId } : {}) };
    if (dirty && await persistMatrix()) { // the last round's save failed: try once more before returning
      for (const [k, v] of awaiting) done[k] = v; awaiting.length = 0; await persistRecord();
    }
    return { ...run, runId, alreadyDone, storeOrigin, saved, saves, ...(saveError && (dirty || !saved?.saved) ? { saveError } : {}) };
  } finally {
    if (lease?.ok) await releaseLease(store, storeOrigin, lease, clock());
  }
}

module.exports = { handler, isCalendarJobEvent, RESERVE_MS, SAVE_ALLOWANCE_MS, MAX_SAVE_FAILURES, reserveFor, _internal: { intercityOf, jobsOf, runIdOf, jobKey, acquireLease } };
