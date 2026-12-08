'use strict';
// GV-REC-V2-V52: the operator calendar job never buys the same pair-month twice and never runs two paid runs at once.
// Offline only: a synthetic source, an in-memory store and a synthetic quota ledger; no Ignav request is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const job = require('../../backend/services/domain/calendar/calendar-job');
const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');

const NOW = Date.parse('2026-12-07T12:00:00Z');
const ENV = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true' };
const DESTS = ['LIS', 'MAD', 'CUN', 'LHR', 'CDG', 'FCO', 'ATH', 'BCN', 'DUB', 'AMS', 'BER', 'PRG'];
const JOBS = DESTS.map(to => ({ from: 'YYZ', to, month: '2027-03' }));
const EVENT = { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS, maxRequests: JOBS.length };
const key = j => `${j.from}>${j.to}|${j.month}`;

const cells = (j, n = 31) => Array.from({ length: n }, (_, i) => ({ from: j.from, to: j.to, date: `${j.month}-${String(i + 1).padStart(2, '0')}`,
  priceUsd: 300 + i, stops: 0, durationMinutes: 420, observedAt: new Date(NOW - 60000).toISOString() }));

// A synthetic paid source: every call is "bought" (counted per pair-month), after reserving from a shared ledger.
function paidSource({ ledger, behave = () => null } = {}) {
  const bought = new Map();
  return { integrated: true, bought, calls: () => [...bought.values()].reduce((a, b) => a + b, 0),
    async fetchMonth(j) {
      if (ledger) { if (ledger.used >= ledger.cap) return { ok: false, reason: 'ignav-quota-exhausted', cells: [] }; ledger.used++; }
      bought.set(key(j), (bought.get(key(j)) || 0) + 1);
      const b = await behave(j);
      return b || { ok: true, cells: cells(j) };
    } };
}
const never = () => new Promise(() => {});
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const ctx = (left = 85000) => ({ getRemainingTimeInMillis: () => left });

test('a second invocation while a run holds the lease is refused before sending anything (CLI retry or overlap)', async () => {
  const store = calendarStore(memoryBackend());
  let release;
  const gate = new Promise(r => { release = r; });
  const first = paidSource({ behave: async () => { await gate; return null; } });
  const p1 = job.handler(EVENT, { env: ENV, store, source: first, clock: () => NOW, ...ctx() });
  await settle();
  const second = paidSource();
  const r2 = await job.handler(EVENT, { env: ENV, store, source: second, clock: () => NOW, ...ctx() });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'calendar-job-already-running');
  assert.equal(second.calls(), 0, 'the overlapping invocation bought nothing');
  release();
  const r1 = await p1;
  assert.equal(r1.ok, true); assert.equal(r1.succeeded, JOBS.length);
  // The lease is released at the end: an identical retried event finds every job done and buys nothing.
  const third = paidSource();
  const r3 = await job.handler(EVENT, { env: ENV, store, source: third, clock: () => NOW + 1000, ...ctx() });
  assert.equal(r3.ok, true); assert.equal(r3.alreadyDone, JOBS.length); assert.equal(r3.attempted, 0);
  assert.equal(third.calls(), 0);
  assert.equal(r3.runId, r1.runId, 'the same jobs list resumes the same run');
});

// GV-V54 Phase 2: the round in flight was claimed before it was sent, so the retry reports it as ambiguous and buys
// nothing twice (before V54 it bought that round again).
test('a killed invocation: its lease expires, the retry resumes, and the round in flight is ambiguous, not bought again', async () => {
  const store = calendarStore(memoryBackend());
  let n = 0;
  // Run 1 completes two rounds (8 jobs at concurrency 4) and hangs in the third, like a Lambda killed at 90 s.
  const s1 = paidSource({ behave: async () => (++n > 8 ? never() : null) });
  job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  await settle();
  assert.equal(s1.calls(), 12);
  // Within the lease (85 s remaining + 10 s margin) a retry is refused.
  const early = await job.handler(EVENT, { env: ENV, store, source: paidSource(), clock: () => NOW + 60000, ...ctx() });
  assert.equal(early.reason, 'calendar-job-already-running');
  // After it expires the retry takes over and buys only what had not finished.
  const s2 = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 96000, ...ctx() });
  assert.equal(r.ok, true);
  assert.equal(r.alreadyDone, 8);
  assert.equal(s2.calls(), 0, 'nothing is bought twice: the claimed round in flight is not re-sent');
  assert.equal(r.ambiguous.length, 4);
  assert.equal((await store.load('YTO')).matrix.pairs().length, JOBS.length - 4);
});

test('empty months are recorded as finished and never bought again; server errors are retried on resume', async () => {
  const store = calendarStore(memoryBackend());
  const s1 = paidSource({ behave: async j => j.to === 'LIS' ? { ok: true, cells: [] } : j.to === 'MAD' ? { ok: false, reason: 'ignav-http-error', status: 503, cells: [] } : null });
  const r1 = await job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  assert.equal(r1.succeeded, JOBS.length - 1);
  const s2 = paidSource();
  const r2 = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.deepEqual([...s2.bought.keys()], ['YYZ>MAD|2027-03'], 'only the job that failed with a server error is retried; the empty one is not re-bought');
  assert.equal(r2.alreadyDone, JOBS.length - 1);
  const rec = await store.readJson('YTO', `runs/${r1.runId}.json`);
  assert.equal(rec.value.done['YYZ>LIS|2027-03'].outcome, 'empty');
  assert.equal(rec.value.done['YYZ>MAD|2027-03'].outcome, 'cells');
});

// GV-V54 Phase 2: a timed-out request may already have been charged by the provider, so it is never re-sent on resume;
// a 4xx refusal (other than 429) will not change and is not re-sent either. Both are reported by reason and status.
test('timeouts are recorded as ambiguous and 4xx refusals as definitive: neither is re-sent on resume', async () => {
  const store = calendarStore(memoryBackend());
  const s1 = paidSource({ behave: async j => j.to === 'MAD' ? { ok: false, reason: 'ignav-timeout', cells: [] }
    : j.to === 'CUN' ? { ok: false, reason: 'ignav-http-error', status: 400, cells: [] }
    : j.to === 'LHR' ? { ok: false, reason: 'ignav-rate-limited', status: 429, cells: [] } : null }); // ignav.js reason for HTTP 429
  const r1 = await job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  assert.deepEqual(r1.totals.failedByReason, { 'ignav-timeout': 1, 'ignav-http-error:400': 1, 'ignav-rate-limited:429': 1 });
  const out = await store.readJson('YTO', `runs/${r1.runId}.json`);
  assert.equal(out.value.done['YYZ>MAD|2027-03'].outcome, 'ambiguous-ignav-timeout');
  assert.equal(out.value.done['YYZ>CUN|2027-03'].outcome, 'ignav-http-error:400');
  assert.equal(out.value.done['YYZ>LHR|2027-03'], undefined, '429 is transient and retried');
  const s2 = paidSource();
  await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.deepEqual([...s2.bought.keys()], ['YYZ>LHR|2027-03']);
});

test('storage failing twice in a row stops the run and preserves durable claims so resume never re-buys successful responses', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let failing = true;
  backend.put = async (k, ...rest) => { if (failing && k.endsWith('matrix.json.gz')) throw Object.assign(new Error('slow down'), { name: 'SlowDown' }); return put(k, ...rest); };
  const s = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(r.ok, true);
  assert.equal(r.stopped, 'calendar-store-failing');
  assert.equal(s.calls(), 8, 'two rounds, then stop');
  assert.equal(r.deferredJobs.length, 4);
  assert.equal(r.saveError, 'SlowDown');
  assert.equal(r.ambiguous.length, 8, 'all 8 succeeded-but-unpersisted jobs remain durably claimed');
  // Resuming once storage recovers must NOT re-buy the 8 claimed jobs: only the 4 unsent deferred jobs are bought.
  failing = false;
  const s2 = paidSource();
  const r2 = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.equal(r2.alreadyDone, 0);
  assert.equal(s2.calls(), 4, 'only the 4 never-sent deferred jobs are bought; 0 duplicate purchases');
  assert.equal(r2.ambiguous.length, 8, 'the 8 claimed jobs remain ambiguous until reconciled');
  // Reconciling recovers the 8 jobs from their durable claim cells with 0 paid calls.
  const noSend = paidSource();
  const rec = await job.handler({ ...EVENT, runId: r.runId, reconcile: true, apply: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 2000, ...ctx() });
  assert.equal(rec.ok, true);
  assert.equal(rec.applied, true);
  assert.equal(rec.resolved.length, 8);
  assert.deepEqual(rec.unresolved, []);
  assert.equal(noSend.calls(), 0, 'recovery sends zero paid requests');
  assert.equal((await store.load('YTO')).matrix.pairs().length, JOBS.length, 'all 12 pairs recovered into stored matrix');
});

test('a single failed save does not stop the run; the next round saves everything', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let matrixPuts = 0;
  backend.put = async (k, ...rest) => { if (k.endsWith('matrix.json.gz') && ++matrixPuts === 1) throw Object.assign(new Error('x'), { name: 'InternalError' }); return put(k, ...rest); };
  const s = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(r.stopped, undefined); assert.equal(s.calls(), JOBS.length);
  assert.equal((await store.load('YTO')).matrix.pairs().length, JOBS.length);
  assert.equal(r.saveError, undefined, 'no error is reported once a later save stored everything');
  const rec = await store.readJson('YTO', `runs/${r.runId}.json`);
  assert.equal(Object.keys(rec.value.done).length, JOBS.length, 'the first round is recorded once its cells are stored');
});

test('quota: the shared ledger caps purchases across a killed run and its retry', async () => {
  const store = calendarStore(memoryBackend());
  const ledger = { used: 0, cap: 10 };
  let n = 0;
  const s1 = paidSource({ ledger, behave: async () => (++n > 8 ? never() : null) });
  job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  await settle();
  assert.equal(ledger.used, 10, 'the killed run reserved two rounds plus two of the third before the cap');
  // The retry of the same run sends nothing (its in-flight round is claimed); an operator who deliberately re-includes
  // the unfinished jobs in a new run is still held by the cap.
  const same = paidSource({ ledger });
  const again = await job.handler(EVENT, { env: ENV, store, source: same, clock: () => NOW + 96000, ...ctx() });
  assert.equal(same.calls(), 0); assert.equal(again.ambiguous.length, 4);
  const s2 = paidSource({ ledger });
  const r = await job.handler({ ...EVENT, runId: 'quota-new-run', allowRebuyUnresolved: true }, { env: ENV, store, source: s2, clock: () => NOW + 200000, ...ctx() });
  assert.equal(r.stopped, 'calendar-spending-guard');
  assert.equal(ledger.used, 10, 'the retry cannot exceed the cap');
  assert.equal(s2.calls(), 0);
});

test('partial completion: deferredJobs form a valid resume event that finishes the run', async () => {
  const store = calendarStore(memoryBackend());
  let left = 85000;
  const s1 = paidSource({ behave: async () => { left -= 10000; return null; } });
  const r1 = await job.handler({ ...EVENT, runId: 'v52-test' }, { env: ENV, store, source: s1, clock: () => NOW, getRemainingTimeInMillis: () => left });
  assert.equal(r1.stopped, 'calendar-time-budget');
  assert.ok(r1.deferredJobs.length > 0 && r1.deferredJobs.length < JOBS.length);
  const s2 = paidSource();
  const r2 = await job.handler({ ...EVENT, runId: 'v52-test', jobs: r1.deferredJobs, maxRequests: r1.deferredJobs.length },
    { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.equal(r2.ok, true); assert.equal(r2.succeeded, r1.deferredJobs.length);
  assert.equal(s1.calls() + s2.calls(), JOBS.length, 'every job bought exactly once');
});

test('reserve covers one round at the configured Ignav timeout plus the saves', () => {
  assert.equal(job.reserveFor({}), 20000, 'default 15 s timeout + 5 s saves');
  assert.equal(job.reserveFor({ IGNAV_TIMEOUT_MS: '8000' }), 20000, 'never below 20 s');
  assert.equal(job.reserveFor({ IGNAV_TIMEOUT_MS: '25000' }), 30000);
  assert.equal(job.reserveFor({ IGNAV_TIMEOUT_MS: '90000' }), 35000, 'ignav.js caps its timeout at 30 s');
});

test('refusals happen before the lease and send nothing; a dry run takes no lease', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  assert.equal((await job.handler(EVENT, { env: {}, store, source: paidSource() })).reason, 'calendar-collection-off');
  assert.equal((await job.handler(EVENT, { env: { IGNAV_CALENDAR_COLLECT: 'on' }, store, source: paidSource() })).reason, 'calendar-collection-not-approved');
  assert.equal((await job.handler({ ...EVENT, runId: 'bad id!' }, { env: ENV, store, source: paidSource() })).reason, 'calendar-job-run-id-invalid');
  const dry = await job.handler({ ...EVENT, dryRun: true }, { env: ENV, store, source: paidSource() });
  assert.equal(dry.dryRun, true);
  assert.equal(backend.objects.size, 0, 'no lease, record or matrix written');
});
