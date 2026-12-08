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
//   Transient failures (429, 5xx, quota stops) are not recorded and are retried on resume.
// - Claims (GV-V54 Phase 2): before a round is sent, each of its jobs is claimed in the same run record (claims[key] with
//   the time and a fingerprint of the job's stored cells). A claim is cleared once the job's outcome is recorded, or when
//   the outcome is known and retryable. A claim left without an outcome (a killed or timed-out invocation, a lost record
//   write) is reported as ambiguous and never re-sent automatically. If the claim cannot be written, nothing is sent
//   (stopped: calendar-claim-failed). Runs without a runId get one (auto-...), so every paid request is claimed.
// - Reconciliation ({ reconcile: true, runId, apply?: true }): an operator lists the ambiguous jobs of a run (claims
//   without an outcome and ambiguous outcomes) and, with apply, marks resolved only those whose cells reached the stored
//   matrix after the claim. It never sends a request. The Ignav usage log has no route or month, so it cannot resolve a
//   job; an operator who wants an unresolved job bought again includes it deliberately in a new run.
// - Storage: MAX_SAVE_FAILURES consecutive failed saves stop the run (calendar-store-failing): no further request is
//   bought while results cannot be kept.
// - Quota: every request is still reserved in the Ignav ledger (purpose 'calendar') before it is sent, so caps hold
//   across retries and interrupted invocations; a reservation made by a killed invocation stays counted.
const LEASE_NAME = 'lock.json';
const UNRESOLVED_NAME = 'unresolved-claims.json';
const LEASE_DEFAULT_MS = 120000;
const LEASE_MARGIN_MS = 10000;
const MAX_SAVE_FAILURES = 2;
const RUN_ID = /^[A-Za-z0-9._-]{1,64}$/;
// Recorded as finished, so a resumed or retried run does not send them again:
// - DEFINITIVE: refusals that will not change (past month, invalid request, a 4xx client error other than 429).
// - AMBIGUOUS: the provider may have completed and charged the request: a timeout, a network error after sending, an
//   invalid body or a mismatched response after HTTP 200. Never re-sent automatically; an operator can reconcile it or
//   include the job again in a new run deliberately. A 429 (ignav-rate-limited) and 5xx stay retryable.
const DEFINITIVE = /month-past|invalid-request|ignav-http-error:4(?!29)\d\d/;
const AMBIGUOUS = /timeout|ignav-network-error|ignav-invalid-json|ignav-calendar-response-mismatch/;
const AMBIGUOUS_OUTCOME = /^ambiguous-/;
const JOB_KEY = /^([A-Z]{3})>([A-Z]{3})\|(\d{4}-(?:0[1-9]|1[0-2]))$/;
const jobKey = j => `${j.from}>${j.to}|${j.month}`;
function runIdOf(event, jobs) {
  if (event.runId != null) return RUN_ID.test(String(event.runId)) ? String(event.runId) : false;
  if (!jobs) return null;
  return 'jobs-' + crypto.createHash('sha256').update(JSON.stringify(jobs.map(jobKey))).digest('hex').slice(0, 16);
}
// What the matrix holds for one job (its pair and month): a claim keeps it, so reconciliation can tell whether cells
// arrived after the claim.
function fingerprint(matrix, j) {
  const rows = matrix.datesFor(j.from, j.to, { start: j.month + '-01', end: j.month + '-31' });
  const digest = crypto.createHash('sha256').update(JSON.stringify(rows.map(c => [c.date, c.priceUsd, c.observedAt]))).digest('hex').slice(0, 16);
  return { cells: rows.length, digest, latestObservedAt: rows.reduce((m, c) => (c.observedAt > m ? c.observedAt : m), '') || null };
}
function evidenceFor(matrix, key, baseline) {
  const m = JOB_KEY.exec(key);
  if (!m || !baseline) return null;
  const now = fingerprint(matrix, { from: m[1], to: m[2], month: m[3] });
  return now.cells > 0 && now.digest !== baseline.digest ? { source: 'stored-matrix', cells: now.cells, latestObservedAt: now.latestObservedAt } : null;
}
function ambiguousOf(done, claims) {
  const out = [];
  for (const [key, c] of Object.entries(claims || {})) if (!done[key]) out.push({
    key, state: c.state || 'claimed-no-outcome', claimedAt: c.at || null, baseline: c.baseline || null,
    ...(Array.isArray(c.recoveredCells) && c.recoveredCells.length ? { recoveredCells: c.recoveredCells } : {})
  });
  for (const [key, d] of Object.entries(done || {})) if (AMBIGUOUS_OUTCOME.test(d?.outcome || '')) out.push({ key, state: d.outcome, claimedAt: d.claimedAt || null, baseline: d.baseline || null });
  return out.sort((a, b) => a.key.localeCompare(b.key));
}
// Operator reconciliation (under the lease): never sends a request.
async function reconcile(store, storeOrigin, runId, apply, clock) {
  const rec = await store.readJson(storeOrigin, `runs/${runId}.json`);
  if (!rec) return { ok: false, reason: 'calendar-run-record-not-found', runId };
  const done = { ...(rec.value?.done || {}) }, claims = { ...(rec.value?.claims || {}) };
  const { matrix, etag: matrixEtag } = await store.load(storeOrigin);
  const items = ambiguousOf(done, claims).map(a => {
    const stored = evidenceFor(matrix, a.key, a.baseline);
    if (stored) return { ...a, evidence: stored };
    if (Array.isArray(a.recoveredCells) && a.recoveredCells.length) {
      const latestObservedAt = a.recoveredCells.reduce((m, c) => (c.observedAt > m ? c.observedAt : m), '') || null;
      return { ...a, evidence: { source: 'claim-recovered-cells', cells: a.recoveredCells.length, latestObservedAt } };
    }
    return { ...a, evidence: null };
  });
  const resolved = items.filter(a => a.evidence).map(a => a.key), unresolved = items.filter(a => !a.evidence).map(a => a.key);
  const report = items.map(({ key, state, claimedAt, evidence }) => ({ key, state, claimedAt, evidence }));
  const at = new Date(clock()).toISOString();
  // Helper: resumable, visible cleanup of unresolved-claims.json for keys belonging to `runId` that are
  // now cleanly finished in `done` (not ambiguous and not in `claims`). Never swallows write failures.
  async function cleanupUnresolvedMirror(keysToCheck) {
    const uRec = await store.readJson(storeOrigin, UNRESOLVED_NAME);
    if (!uRec?.value?.entries) return { ok: true, cleaned: [] };
    const nextEntries = { ...uRec.value.entries };
    const cleaned = [];
    for (const [k, entry] of Object.entries(nextEntries)) {
      if (!entry || (entry.runId && entry.runId !== runId)) continue;
      const cleanlyDone = done[k] && !AMBIGUOUS_OUTCOME.test(done[k].outcome || '') && !claims[k];
      if (keysToCheck.has(k) || cleanlyDone) {
        delete nextEntries[k];
        cleaned.push(k);
      }
    }
    if (!cleaned.length) return { ok: true, cleaned: [] };
    try {
      await store.writeJson(storeOrigin, UNRESOLVED_NAME,
        { ...uRec.value, updatedAt: at, entries: nextEntries },
        { ifMatch: uRec.etag });
      return { ok: true, cleaned };
    } catch (e) {
      return { ok: false, error: String(e?.code || e?.name || 'error'), cleanedPending: cleaned };
    }
  }
  if (!apply) return { ok: true, reconcile: true, runId, storeOrigin, applied: false, sent: 0, ambiguous: report, resolved, unresolved };
  if (!resolved.length) {
    // Even if runs/<runId>.json was already reconciled on an earlier interrupted attempt, resume mirror cleanup!
    const mirror = await cleanupUnresolvedMirror(new Set());
    if (!mirror.ok) {
      return { ok: false, reason: 'calendar-reconcile-mirror-cleanup-failed', mirrorCleanupError: mirror.error,
        pendingMirrorCleanup: mirror.cleanedPending, reconcile: true, runId, storeOrigin, applied: true, sent: 0, ambiguous: report, resolved: [], unresolved };
    }
    return { ok: true, reconcile: true, runId, storeOrigin, applied: true, sent: 0, ambiguous: report, resolved: [], unresolved,
      ...(mirror.cleaned.length ? { mirrorCleaned: mirror.cleaned } : {}) };
  }
  // Persist recovered cells into the stored matrix BEFORE clearing claims so nothing is ever lost.
  const toRecover = items.filter(a => a.evidence?.source === 'claim-recovered-cells');
  if (toRecover.length) {
    for (const a of toRecover) for (const cell of a.recoveredCells || []) matrix.put(cell);
    try {
      const saved = await store.save(storeOrigin, matrix, matrixEtag);
      if (!saved?.saved) return { ok: false, reason: 'calendar-reconcile-matrix-save-failed', error: String(saved?.reason || 'calendar-store-conflict'), runId, ambiguous: report };
    } catch (e) {
      return { ok: false, reason: 'calendar-reconcile-matrix-save-failed', error: String(e?.code || e?.name || 'error'), runId, ambiguous: report };
    }
  }
  for (const a of items) if (a.evidence) {
    done[a.key] = { at, outcome: 'cells', reconciled: { from: a.state, claimedAt: a.claimedAt, evidence: a.evidence } };
    delete claims[a.key];
  }
  try {
    await store.writeJson(storeOrigin, `runs/${runId}.json`, { ...rec.value, updatedAt: at, done, claims }, { ifMatch: rec.etag });
  } catch (e) { return { ok: false, reason: 'calendar-reconcile-write-failed', error: String(e?.code || e?.name || 'error'), runId, ambiguous: report }; }
  const mirror = await cleanupUnresolvedMirror(new Set(resolved));
  if (!mirror.ok) {
    return { ok: false, reason: 'calendar-reconcile-mirror-cleanup-failed', mirrorCleanupError: mirror.error,
      pendingMirrorCleanup: mirror.cleanedPending, reconcile: true, runId, storeOrigin, applied: true, sent: 0, ambiguous: report, resolved, unresolved };
  }
  return { ok: true, reconcile: true, runId, storeOrigin, applied: true, sent: 0, ambiguous: report, resolved, unresolved,
    ...(mirror.cleaned.length ? { mirrorCleaned: mirror.cleaned } : {}) };
}

// Backfill unresolved claims from legacy V54 runs/<runId>.json files into unresolved-claims.json. Never sends requests.
async function backfillLegacyClaims(store, storeOrigin, origin, { legacyRunIds = null, clock = Date.now } = {}) {
  const listed = Array.isArray(legacyRunIds) ? [...new Set(legacyRunIds.map(String).filter(Boolean))]
    : (typeof store.listRunIds === 'function' ? await store.listRunIds(storeOrigin) : null);
  if (listed === null) return { ok: false, reason: 'calendar-legacy-claims-backfill-required', scannedRuns: 0, imported: [] };
  const uRec = await store.readJson(storeOrigin, UNRESOLVED_NAME);
  const entries = { ...(uRec?.value?.entries || {}) };
  const imported = [];
  for (const rid of listed) {
    const r = await store.readJson(storeOrigin, `runs/${rid}.json`);
    if (!r?.value) continue;
    for (const a of ambiguousOf(r.value.done || {}, r.value.claims || {})) {
      if (!entries[a.key]) {
        entries[a.key] = { runId: rid, state: a.state, claimedAt: a.claimedAt, baseline: a.baseline, legacyBackfilled: true };
        imported.push({ key: a.key, runId: rid, state: a.state });
      }
    }
  }
  const at = new Date(clock()).toISOString();
  const payload = { origin, storeOrigin, updatedAt: at, legacyBackfilled: true, entries };
  const w = await store.writeJson(storeOrigin, UNRESOLVED_NAME, payload, uRec ? { ifMatch: uRec.etag } : { ifNoneMatch: '*' });
  return { ok: true, scannedRuns: listed.length, imported, entries, etag: w.etag, payload };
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
  const clock = deps.clock || Date.now;
  if (event.reconcile === true) { // operator reconciliation: lists and resolves ambiguous claims from evidence; sends nothing
    const rjobs = jobsOf(event.jobs);
    const rid = rjobs === false ? false : runIdOf(event, rjobs);
    if (!rid) return { ok: false, reason: 'calendar-reconcile-run-id-required' };
    const left = typeof deps.getRemainingTimeInMillis === 'function' ? Number(deps.getRemainingTimeInMillis()) : NaN;
    const l = await acquireLease(store, storeOrigin, rid, clock(), Number.isFinite(left) ? left + LEASE_MARGIN_MS : LEASE_DEFAULT_MS);
    if (!l.ok) return { ok: false, reason: 'calendar-job-already-running', heldBy: l.heldBy, expiresAt: l.expiresAt || null };
    try { return await reconcile(store, storeOrigin, rid, event.apply === true, clock); }
    finally { await releaseLease(store, storeOrigin, l, clock()); }
  }
  if (event.backfillLegacy === true) { // operator backfill of legacy V54 runs/<id>.json into unresolved-claims.json; sends nothing
    const left = typeof deps.getRemainingTimeInMillis === 'function' ? Number(deps.getRemainingTimeInMillis()) : NaN;
    const l = await acquireLease(store, storeOrigin, 'legacy-backfill', clock(), Number.isFinite(left) ? left + LEASE_MARGIN_MS : LEASE_DEFAULT_MS);
    if (!l.ok) return { ok: false, reason: 'calendar-job-already-running', heldBy: l.heldBy, expiresAt: l.expiresAt || null };
    try {
      const bf = await backfillLegacyClaims(store, storeOrigin, origin, { legacyRunIds: event.legacyRunIds || null, clock });
      return { ...bf, backfillLegacy: true, storeOrigin, sent: 0 };
    } finally { await releaseLease(store, storeOrigin, l, clock()); }
  }
  const approved = String(env.IGNAV_CALENDAR_APPROVED || '') === 'true';
  const jobs = jobsOf(event.jobs);
  if (jobs === false) return { ok: false, reason: 'calendar-job-jobs-invalid' };
  const destinations = jobs ? [] : event.destinations || (deps.shortlist ? await deps.shortlist(origin) : []);
  if (!jobs && !destinations.length) return { ok: false, reason: 'calendar-job-no-destinations' };
  const dryRun = !!event.dryRun;
  let runId = runIdOf(event, jobs);
  if (runId === false) return { ok: false, reason: 'calendar-job-run-id-invalid' };
  // Every paid request is claimed in a run record, so a run without a runId gets its own.
  if (!runId && !dryRun) runId = 'auto-' + new Date(clock()).toISOString().replace(/[-:]/g, '').slice(0, 15) + '-' + crypto.randomBytes(3).toString('hex');
  const collectOn = String(env.IGNAV_CALENDAR_COLLECT || '').trim().toLowerCase() === 'on';
  // Refusals that send nothing come before the lease (the collector checks them again).
  if (!collectOn) return { ok: false, reason: 'calendar-collection-off' };
  if (!approved) return { ok: false, reason: 'calendar-collection-not-approved' };
  let lease = null, done = {}, claims = {}, record = null;
  if (!dryRun) {
    const left = typeof deps.getRemainingTimeInMillis === 'function' ? Number(deps.getRemainingTimeInMillis()) : NaN;
    lease = await acquireLease(store, storeOrigin, runId || 'unnamed', clock(), Number.isFinite(left) ? left + LEASE_MARGIN_MS : LEASE_DEFAULT_MS);
    if (!lease.ok) return { ok: false, reason: 'calendar-job-already-running', heldBy: lease.heldBy, expiresAt: lease.expiresAt || null };
  }
  try {
    let unresolvedRec = null, unresolvedEntries = {}, unresolvedEtag = null, legacyImported = [];
    let { matrix, etag } = await store.load(storeOrigin);
    if (runId && !dryRun) {
      record = await store.readJson(storeOrigin, `runs/${runId}.json`);
      done = record?.value?.done || {};
      claims = { ...(record?.value?.claims || {}) };
      unresolvedRec = await store.readJson(storeOrigin, UNRESOLVED_NAME);
      if (!unresolvedRec || unresolvedRec.value?.legacyBackfilled !== true) {
        // GV-QUALITY-V55-R2: before allowing paid collection on a store without a backfilled unresolved-claims.json,
        // automatically backfill legacy V54 runs/<id>.json when listing is available (or explicit legacyRunIds given),
        // or fail closed if prior matrix data exists and legacy runs cannot be enumerated.
        const bf = await backfillLegacyClaims(store, storeOrigin, origin, { legacyRunIds: event.legacyRunIds || null, clock });
        if (bf.ok) {
          unresolvedEntries = { ...bf.entries };
          unresolvedEtag = bf.etag;
          legacyImported = bf.imported;
        } else if (matrix.size() > 0 && event.confirmNoLegacyClaims !== true) {
          return { ok: false, reason: 'calendar-legacy-claims-backfill-required', runId, storeOrigin, sent: 0,
            hint: 'Run { backfillLegacy: true, legacyRunIds: [...] } or confirmNoLegacyClaims: true after verifying legacy V54 runs.' };
        } else {
          unresolvedEntries = { ...(unresolvedRec?.value?.entries || {}) };
          unresolvedEtag = unresolvedRec?.etag || null;
        }
      } else {
        unresolvedEntries = { ...(unresolvedRec?.value?.entries || {}) };
        unresolvedEtag = unresolvedRec?.etag || null;
      }
    }
    const allowRebuyUnresolved = event.allowRebuyUnresolved === true;
    // GV-V55 (cross-runId duplicate-purchase prevention): an unresolved claim or ambiguous outcome left by a prior
    // runId stays protected across runId changes unless the operator explicitly sets allowRebuyUnresolved: true.
    const crossRunKeys = allowRebuyUnresolved
      ? new Set()
      : new Set(Object.entries(unresolvedEntries).filter(([, v]) => v && v.runId !== runId).map(([k]) => k));
    const sameRunAmbiguous = ambiguousOf(done, claims).map(a => a.key);
    const crossRunAmbiguous = jobs
      ? [...new Set(jobs.map(jobKey).filter(k => crossRunKeys.has(k)))].sort()
      : [...crossRunKeys].sort();
    // A job claimed without an outcome may already have been charged: it is reported, never re-sent automatically.
    const ambiguous = [...new Set([...sameRunAmbiguous, ...crossRunAmbiguous])].sort();
    const pending = jobs ? jobs.filter(j => { const k = jobKey(j); return !done[k] && !claims[k] && !crossRunKeys.has(k); }) : null;
    const alreadyDone = jobs ? jobs.filter(j => done[jobKey(j)]).length : 0;
    if (jobs && !pending.length) {
      return { ok: true, runId, attempted: 0, succeeded: 0, alreadyDone, ambiguous,
        ...(crossRunAmbiguous.length ? { crossRunAmbiguous } : {}),
        ...(legacyImported.length ? { legacyBackfilledClaims: legacyImported.length } : {}),
        deferred: 0, deferredJobs: [], storeOrigin };
    }
    const collector = createCollector({ source: deps.source || createIgnavCalendarSource(), matrix, clock: deps.clock });
    // Progress is saved after every round (matrix conditional on the ETag, merged on a conflict; then the run record),
    // so a Lambda timeout loses at most the round in flight.
    let saved = null, saves = 0, dirty = false, saveError = null, failures = 0, recordEtag = record?.etag || null, claimError = null;
    const awaiting = [], unsent = new Set();
    async function persistMatrix() {
      try {
        saved = await store.save(storeOrigin, matrix, etag); saves++;
        if (saved.saved) { etag = saved.etag || etag; dirty = false; return true; }
        saveError = saved.reason || 'calendar-store-conflict'; return false;
      } catch (e) { saveError = String(e?.code || e?.name || 'calendar-store-error'); saved = { saved: false, reason: saveError }; return false; }
    }
    async function persistUnresolved() {
      if (!runId) return true;
      try {
        const w = await store.writeJson(storeOrigin, UNRESOLVED_NAME,
          { origin, storeOrigin, updatedAt: new Date(clock()).toISOString(), legacyBackfilled: true, entries: unresolvedEntries },
          unresolvedEtag ? { ifMatch: unresolvedEtag } : { ifNoneMatch: '*' });
        unresolvedEtag = w.etag; return true;
      } catch (e) { saveError = String(e?.code || e?.name || 'calendar-unresolved-claims-error'); return false; }
    }
    function syncUnresolvedKeys(keys) {
      for (const k of keys) {
        if (claims[k]) {
          unresolvedEntries[k] = {
            runId,
            state: claims[k].state || 'claimed-no-outcome',
            claimedAt: claims[k].at || null,
            baseline: claims[k].baseline || null
          };
        } else if (done[k] && AMBIGUOUS_OUTCOME.test(done[k].outcome || '')) {
          unresolvedEntries[k] = {
            runId,
            state: done[k].outcome,
            claimedAt: done[k].claimedAt || null,
            baseline: done[k].baseline || null
          };
        } else if (unresolvedEntries[k] && (!unresolvedEntries[k].runId || unresolvedEntries[k].runId === runId || allowRebuyUnresolved)) {
          delete unresolvedEntries[k];
        }
      }
    }
    async function persistRecord() {
      if (!runId) return true;
      try {
        const w = await store.writeJson(storeOrigin, `runs/${runId}.json`, { runId, origin, storeOrigin, updatedAt: new Date(clock()).toISOString(), done, claims },
          recordEtag ? { ifMatch: recordEtag } : { ifNoneMatch: '*' });
        recordEtag = w.etag; return true;
      } catch (e) { saveError = String(e?.code || e?.name || 'calendar-run-record-error'); return false; }
    }
    const run = await collector.runScheduled({ origin, destinations, jobs: pending, intercity: intercityOf(event.intercity), months: event.months || 6, approved, dryRun,
      env: { ...env, ...(event.maxRequests ? { IGNAV_CALENDAR_MAX_REQUESTS: String(event.maxRequests) } : {}) },
      remainingMs: deps.getRemainingTimeInMillis, reserveMs: deps.reserveMs ?? reserveFor(env), skip: new Set([...Object.keys(done), ...Object.keys(claims), ...crossRunKeys]),
      // Claim the round durably before sending it; if the claim cannot be written, nothing is sent.
      beforeRound: async round => {
        const at = new Date(clock()).toISOString();
        const keys = round.map(jobKey);
        const prevUnresolved = new Map(keys.map(k => [k, unresolvedEntries[k]]));
        for (const j of round) claims[jobKey(j)] = { at, baseline: fingerprint(matrix, j) };
        syncUnresolvedKeys(keys);
        if (await persistRecord() && await persistUnresolved()) return true;
        claimError = saveError;
        for (const k of keys) {
          unsent.add(k);
          const prev = prevUnresolved.get(k);
          if (prev === undefined) delete unresolvedEntries[k]; else unresolvedEntries[k] = prev;
        }
        return false;
      },
      onRound: async (round, results) => {
        if (results.some(r => r.ok && r.added > 0)) dirty = true;
        const roundKeys = [];
        round.forEach((j, i) => { const r = results[i], k = jobKey(j);
          roundKeys.push(k);
          if (r?.ok || DEFINITIVE.test(r?.reason || '') || AMBIGUOUS.test(r?.reason || '')) {
            const amb = !r.ok && AMBIGUOUS.test(r.reason);
            const hasCells = r?.ok && r.added > 0;
            const cells = hasCells ? matrix.datesFor(j.from, j.to, { start: j.month + '-01', end: j.month + '-31' }).slice(0, 64) : null;
            awaiting.push([k, { at: new Date(clock()).toISOString(), outcome: r.ok ? (hasCells ? 'cells' : 'empty') : amb ? 'ambiguous-' + r.reason : r.reason,
              ...(cells?.length ? { cells } : {}),
              ...(amb ? { claimedAt: claims[k]?.at || null, baseline: claims[k]?.baseline || null } : {}) }]);
          } else delete claims[k]; // a known, retryable outcome (429, 5xx, quota): the claim is released
        });
        // The matrix first: a job is recorded as finished only once its cells are stored (a round whose save failed
        // is recorded by the next successful save, which stores its cells too). Its claim stays until then.
        const matrixOk = dirty ? await persistMatrix() : true;
        if (matrixOk) { for (const [k, v] of awaiting) { const { cells: _c, ...entry } = v; done[k] = entry; delete claims[k]; roundKeys.push(k); } awaiting.length = 0; }
        syncUnresolvedKeys(roundKeys);
        const recordOk = await persistRecord();
        const unresolvedOk = recordOk ? await persistUnresolved() : false;
        failures = matrixOk && recordOk && unresolvedOk ? 0 : failures + 1;
        return failures < MAX_SAVE_FAILURES;
      } });
    if (!run.ok || run.dryRun) return { ...run, ...(runId ? { runId } : {}) };
    let changed = unsent.size > 0 || awaiting.length > 0;
    const touchedKeys = new Set([...unsent]);
    if (dirty && await persistMatrix()) { // the last round's save failed: try once more before returning
      for (const [k, v] of awaiting) { const { cells: _c, ...entry } = v; done[k] = entry; delete claims[k]; touchedKeys.add(k); } awaiting.length = 0; changed = true;
    }
    // GV-V54-RC2: a successful provider response whose matrix write failed MUST NOT release its claim, because the
    // provider may already have billed the request. Retain the claim in 'matrix-save-failed' state with bounded
    // recoveredCells so an identical resume sends 0 for that identity and reconcile({ apply: true }) recovers the
    // matrix without re-buying. Only non-sent (unsent) or safe retryable failures release their claims.
    for (const [k, v] of awaiting) {
      touchedKeys.add(k);
      if (v.outcome === 'cells') {
        claims[k] = {
          ...(claims[k] || { at: v.at }),
          state: 'matrix-save-failed',
          fetchedAt: v.at,
          saveError: saveError || 'calendar-store-error',
          ...(Array.isArray(v.cells) && v.cells.length ? { recoveredCells: v.cells } : {})
        };
      } else {
        const { cells: _c, ...entry } = v;
        done[k] = entry;
        delete claims[k];
      }
    }
    awaiting.length = 0;
    for (const k of unsent) delete claims[k];
    if (changed) {
      syncUnresolvedKeys(touchedKeys);
      await persistRecord(); // even if this fails, the pre-send claims stay and resume reports them as ambiguous
      await persistUnresolved();
    }
    const finalAmbiguous = [...new Set([...ambiguousOf(done, claims).map(a => a.key), ...crossRunAmbiguous])].sort();
    return { ...run, runId, alreadyDone, storeOrigin, saved, saves, ambiguous: finalAmbiguous,
      ...(crossRunAmbiguous.length ? { crossRunAmbiguous } : {}),
      ...(claimError ? { claimError } : {}), ...(saveError && (dirty || !saved?.saved) ? { saveError } : {}) };
  } finally {
    if (lease?.ok) await releaseLease(store, storeOrigin, lease, clock());
  }
}

module.exports = { handler, isCalendarJobEvent, RESERVE_MS, SAVE_ALLOWANCE_MS, MAX_SAVE_FAILURES, reserveFor, _internal: { intercityOf, jobsOf, runIdOf, jobKey, acquireLease, fingerprint, ambiguousOf, AMBIGUOUS, DEFINITIVE } };
