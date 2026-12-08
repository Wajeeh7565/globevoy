'use strict';
// GV-V54 Phase 2 (PR #302 independent review): durable per-request claims for paid Ignav calendar requests.
// - Before any request is sent, the job durably records a claim (runId + job key) in the run record it already keeps
//   next to the matrix (<prefix>/<origin>/runs/<runId>.json). A claim without a recorded outcome is never re-sent
//   automatically; it is reported as ambiguous.
// - If the claim cannot be written, nothing is sent (fail closed) and the run reports why.
// - An operator-invoked reconciliation lists ambiguous claims and resolves them only from evidence in the stored
//   matrix; it never sends a request.
// - Failures that may follow a charged request (network reset, invalid JSON after HTTP 200, response mismatch) are
//   ambiguous like timeouts; a 429 (ignav-rate-limited) stays retryable.
// Offline only: a synthetic source and an in-memory store; no Ignav or AWS request is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const job = require('../../backend/services/domain/calendar/calendar-job');
const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');

const NOW = Date.parse('2026-12-07T12:00:00Z');
const ENV = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true' };
const DESTS = ['LIS', 'MAD', 'CUN', 'LHR', 'CDG', 'FCO', 'ATH', 'BCN', 'DUB', 'AMS', 'BER', 'PRG'];
const JOBS = DESTS.map(to => ({ from: 'YYZ', to, month: '2027-03' }));
const EVENT = { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS, maxRequests: JOBS.length, runId: 'claims-test' };
const key = j => `${j.from}>${j.to}|${j.month}`;
const RECORD = 'runs/claims-test.json';
// Equal scores: the plan runs in from/to order, four jobs a round.
const PLAN = JOBS.map(key).sort();

const cells = (j, n = 31) => Array.from({ length: n }, (_, i) => ({ from: j.from, to: j.to, date: `${j.month}-${String(i + 1).padStart(2, '0')}`,
  priceUsd: 300 + i, stops: 0, durationMinutes: 420, observedAt: new Date(NOW - 60000).toISOString() }));

function paidSource({ behave = () => null, onSend = null } = {}) {
  const bought = new Map();
  return { integrated: true, bought, calls: () => [...bought.values()].reduce((a, b) => a + b, 0),
    async fetchMonth(j) {
      if (onSend) await onSend(j);
      bought.set(key(j), (bought.get(key(j)) || 0) + 1);
      const b = await behave(j);
      return b || { ok: true, cells: cells(j) };
    } };
}
const never = () => new Promise(() => {});
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
const ctx = (left = 85000) => ({ getRemainingTimeInMillis: () => left });

// Defect 1: no durable per-request claim.
test('every paid request has a durable claim in the run record before it is sent', async () => {
  const store = calendarStore(memoryBackend());
  const missing = [];
  const s = paidSource({ onSend: async j => {
    const rec = await store.readJson('YTO', RECORD);
    if (!rec?.value?.claims?.[key(j)]) missing.push(key(j));
  } });
  const r = await job.handler(EVENT, { env: ENV, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(r.ok, true);
  assert.equal(s.calls(), JOBS.length);
  assert.deepEqual(missing, [], 'no request is sent without a durable claim');
  const rec = await store.readJson('YTO', RECORD);
  assert.deepEqual(Object.keys(rec.value.claims || {}), [], 'claims are cleared once the outcome is recorded');
  assert.equal(Object.keys(rec.value.done).length, JOBS.length);
});

test('a run without a runId (shortlist destinations) still claims each request durably', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  let claimed = 0, sent = 0;
  const s = paidSource({ onSend: async j => {
    sent++;
    for (const [k, o] of backend.objects) if (k.includes('/runs/') && JSON.parse(o.body.toString('utf8')).claims?.[key(j)]) { claimed++; break; }
  } });
  const r = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', destinations: ['LIS'], months: 1 },
    { env: { ...ENV, IGNAV_CALENDAR_MAX_REQUESTS: '2' }, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(r.ok, true);
  assert.ok(sent > 0);
  assert.equal(claimed, sent);
  assert.match(r.runId, /^auto-/);
});

test('a killed invocation: requests in flight are reported ambiguous on resume and never re-sent automatically', async () => {
  const store = calendarStore(memoryBackend());
  let n = 0;
  const s1 = paidSource({ behave: async () => (++n > 8 ? never() : null) });
  job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  await settle();
  assert.equal(s1.calls(), 12);
  const rec = await store.readJson('YTO', RECORD);
  const inFlight = PLAN.slice(8);
  assert.deepEqual(Object.keys(rec.value.claims || {}).sort(), [...inFlight].sort(), 'the round in flight is claimed');
  const s2 = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 96000, ...ctx() });
  assert.equal(r.ok, true);
  assert.equal(s2.calls(), 0, 'a claim without an outcome is never re-sent');
  assert.equal(r.alreadyDone, 8);
  assert.deepEqual([...r.ambiguous].sort(), [...inFlight].sort());
});

// Defect 2: claim/checkpoint write failure must stop before sending.
test('a claim that cannot be written stops the run before anything is sent (fail closed)', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  backend.put = async (k, ...rest) => { if (k.includes('/runs/')) throw Object.assign(new Error('denied'), { name: 'AccessDenied' }); return put(k, ...rest); };
  const s = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(s.calls(), 0, 'nothing is bought without a durable claim');
  assert.equal(r.stopped, 'calendar-claim-failed');
  assert.equal(r.claimError, 'AccessDenied');
  assert.equal(r.deferredJobs.length, JOBS.length);
});

test('a claim failing mid-run stops before the next round; earlier rounds stay recorded', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let recordPuts = 0;
  // run-record writes: 1 claim round 1, 2 outcome round 1, 3 claim round 2 (fails)
  backend.put = async (k, ...rest) => { if (k.includes('/runs/') && ++recordPuts === 3) throw Object.assign(new Error('x'), { name: 'InternalError' }); return put(k, ...rest); };
  const s = paidSource();
  const r = await job.handler(EVENT, { env: ENV, store, source: s, clock: () => NOW, ...ctx() });
  assert.equal(s.calls(), 4, 'only the first round was sent');
  assert.equal(r.stopped, 'calendar-claim-failed');
  assert.equal(r.deferredJobs.length, 8);
  const rec = await store.readJson('YTO', RECORD);
  assert.equal(Object.keys(rec.value.done).length, 4);
});

// Defect 3: explicit, evidence-only reconciliation.
async function ambiguousWithEvidence() {
  // Round 1's cells are stored but its outcome cannot be recorded (the run-record write fails); round 2's claim then
  // fails too, so the run stops. Round 1's four jobs are left claimed without an outcome, with their cells in the matrix.
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let recordPuts = 0, failing = true;
  backend.put = async (k, ...rest) => { if (failing && k.includes('/runs/') && ++recordPuts >= 2) throw Object.assign(new Error('x'), { name: 'InternalError' }); return put(k, ...rest); };
  const s1 = paidSource();
  const r1 = await job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  assert.equal(s1.calls(), 4); assert.equal(r1.stopped, 'calendar-claim-failed');
  failing = false;
  return { backend, store };
}

test('resume after a lost outcome: the claimed jobs are ambiguous and not re-sent, the rest are bought once', async () => {
  const { store } = await ambiguousWithEvidence();
  const s2 = paidSource();
  const r2 = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.equal(s2.calls(), 8);
  assert.deepEqual([...r2.ambiguous].sort(), PLAN.slice(0, 4).sort());
});

test('reconcile lists ambiguous claims, resolves only those with matrix evidence when applied, and never sends', async () => {
  const { store } = await ambiguousWithEvidence();
  // The resume times out on CDG: ambiguous, with no evidence in the matrix.
  const s3 = paidSource({ behave: async j => j.to === 'CDG' ? { ok: false, reason: 'ignav-timeout', cells: [] } : null });
  const r3 = await job.handler(EVENT, { env: ENV, store, source: s3, clock: () => NOW + 2000, ...ctx() });
  assert.equal(r3.ok, true); assert.equal(s3.calls(), 8);
  const noSend = paidSource();
  const list = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'claims-test', reconcile: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 3000, ...ctx() });
  assert.equal(list.ok, true); assert.equal(list.reconcile, true); assert.equal(list.applied, false);
  assert.deepEqual(list.ambiguous.map(a => a.key).sort(), [...PLAN.slice(0, 4), 'YYZ>CDG|2027-03'].sort());
  assert.ok(list.ambiguous.filter(a => a.key !== 'YYZ>CDG|2027-03').every(a => a.evidence?.source === 'stored-matrix'), 'round 1 cells are in the stored matrix');
  assert.equal(list.ambiguous.find(a => a.key === 'YYZ>CDG|2027-03').evidence, null);
  let rec = await store.readJson('YTO', RECORD);
  assert.equal(Object.keys(rec.value.claims).length, 4, 'listing changes nothing');
  const applied = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'claims-test', reconcile: true, apply: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 4000, ...ctx() });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.resolved.sort(), PLAN.slice(0, 4).sort());
  assert.deepEqual(applied.unresolved, ['YYZ>CDG|2027-03']);
  rec = await store.readJson('YTO', RECORD);
  assert.equal(rec.value.done['YYZ>CDG|2027-03'].outcome, 'ambiguous-ignav-timeout', 'no evidence: still ambiguous');
  assert.deepEqual(rec.value.claims, {});
  assert.equal(rec.value.done[PLAN[0]].outcome, 'cells');
  assert.equal(rec.value.done[PLAN[0]].reconciled.evidence.source, 'stored-matrix');
  assert.equal(noSend.calls(), 0, 'reconciliation never sends a request');
});

test('reconcile leaves a claim without evidence ambiguous, even when applied', async () => {
  const store = calendarStore(memoryBackend());
  let n = 0;
  const s1 = paidSource({ behave: async () => (++n > 8 ? never() : null) });
  job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  await settle();
  const noSend = paidSource();
  const r = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'claims-test', reconcile: true, apply: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 96000, ...ctx() });
  assert.equal(r.ok, true);
  assert.deepEqual(r.resolved, []);
  assert.deepEqual(r.unresolved.sort(), PLAN.slice(8).sort());
  const rec = await store.readJson('YTO', RECORD);
  assert.equal(Object.keys(rec.value.claims).length, 4);
  assert.equal(noSend.calls(), 0);
  // reconcile is refused while another run holds the lease
  const busy = calendarStore(memoryBackend());
  const hold = paidSource({ behave: () => never() });
  job.handler(EVENT, { env: ENV, store: busy, source: hold, clock: () => NOW, ...ctx() });
  await settle();
  const refused = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'claims-test', reconcile: true },
    { env: ENV, store: busy, clock: () => NOW + 1000, ...ctx() });
  assert.equal(refused.reason, 'calendar-job-already-running');
});

// Second review: failures that may follow a charged request are ambiguous; 429 (ignav-rate-limited) is retryable.
test('network errors, invalid JSON and response mismatches are ambiguous and not re-sent; ignav-rate-limited is retried', async () => {
  const store = calendarStore(memoryBackend());
  const s1 = paidSource({ behave: async j => j.to === 'MAD' ? { ok: false, reason: 'ignav-network-error', cells: [] }
    : j.to === 'CUN' ? { ok: false, reason: 'ignav-invalid-json', cells: [] }
    : j.to === 'LHR' ? { ok: false, reason: 'ignav-calendar-response-mismatch', cells: [] }
    : j.to === 'CDG' ? { ok: false, reason: 'ignav-rate-limited', status: 429, cells: [] } : null });
  const r1 = await job.handler(EVENT, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  const rec = await store.readJson('YTO', RECORD);
  assert.equal(rec.value.done['YYZ>MAD|2027-03'].outcome, 'ambiguous-ignav-network-error');
  assert.equal(rec.value.done['YYZ>CUN|2027-03'].outcome, 'ambiguous-ignav-invalid-json');
  assert.equal(rec.value.done['YYZ>LHR|2027-03'].outcome, 'ambiguous-ignav-calendar-response-mismatch');
  assert.equal(rec.value.done['YYZ>CDG|2027-03'], undefined);
  assert.equal(r1.totals.failedByReason['ignav-rate-limited:429'], 1);
  const s2 = paidSource();
  const r2 = await job.handler(EVENT, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.deepEqual([...s2.bought.keys()], ['YYZ>CDG|2027-03']);
  assert.deepEqual([...r2.ambiguous].sort(), ['YYZ>CUN|2027-03', 'YYZ>LHR|2027-03', 'YYZ>MAD|2027-03']);
});

// GV-V54-RC2: Codex single-job persistent matrix-write failure probe + total storage failure + concurrent resume.
test('single-job provider success with persistent SlowDown on matrix.json.gz never re-buys on resume and recovers via reconcile', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let matrixFail = true;
  backend.put = async (k, ...rest) => {
    if (matrixFail && k.endsWith('matrix.json.gz')) throw Object.assign(new Error('slow down'), { name: 'SlowDown' });
    return put(k, ...rest);
  };
  const oneJob = [{ from: 'MAD', to: 'OPO', month: '2027-03', kind: 'intercity' }];
  const ev = { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rc2-single-slowdown', jobs: oneJob, maxRequests: 1 };
  const s1 = paidSource();
  const r1 = await job.handler(ev, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  assert.equal(r1.ok, true);
  assert.equal(s1.calls(), 1);
  assert.equal(r1.saveError, 'SlowDown');
  assert.deepEqual(r1.ambiguous, ['MAD>OPO|2027-03'], 'claim is preserved instead of deleted');
  const rec1 = await store.readJson('YTO', 'runs/rc2-single-slowdown.json');
  assert.equal(rec1.value.claims['MAD>OPO|2027-03'].state, 'matrix-save-failed');
  assert.equal(rec1.value.claims['MAD>OPO|2027-03'].recoveredCells.length, 31);

  // Identical resume while matrix still failing OR after matrix recovers MUST send 0 requests.
  const s2 = paidSource();
  const r2 = await job.handler(ev, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.equal(r2.ok, true);
  assert.equal(s2.calls(), 0, 'identical resume sends zero duplicate requests');
  assert.deepEqual(r2.ambiguous, ['MAD>OPO|2027-03']);

  // Reconcile apply while matrix still fails must fail closed and retain the claim.
  const noSend = paidSource();
  const badRec = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rc2-single-slowdown', reconcile: true, apply: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 2000, ...ctx() });
  assert.equal(badRec.ok, false);
  assert.equal(badRec.reason, 'calendar-reconcile-matrix-save-failed');
  assert.equal(noSend.calls(), 0);
  const recStill = await store.readJson('YTO', 'runs/rc2-single-slowdown.json');
  assert.ok(recStill.value.claims['MAD>OPO|2027-03'], 'claim stays intact when reconcile matrix save fails');

  // Once matrix storage recovers, reconcile apply restores the cells with zero provider calls.
  matrixFail = false;
  const okRec = await job.handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rc2-single-slowdown', reconcile: true, apply: true },
    { env: ENV, store, source: noSend, clock: () => NOW + 3000, ...ctx() });
  assert.equal(okRec.ok, true);
  assert.equal(okRec.applied, true);
  assert.deepEqual(okRec.resolved, ['MAD>OPO|2027-03']);
  assert.deepEqual(okRec.unresolved, []);
  assert.equal(noSend.calls(), 0);
  assert.equal((await store.load('YTO')).matrix.datesFor('MAD', 'OPO', { start: '2027-03-01', end: '2027-03-31' }).length, 31);
});

test('when both matrix write and terminal run-record write fail after provider success, pre-send claim still blocks re-buy on resume', async () => {
  const backend = memoryBackend(), store = calendarStore(backend);
  const put = backend.put.bind(backend);
  let runPuts = 0, failAll = false;
  backend.put = async (k, ...rest) => {
    if (k.includes('/runs/')) {
      runPuts++;
      if (runPuts >= 2 && failAll) throw Object.assign(new Error('denied'), { name: 'ServiceUnavailable' });
    }
    if (k.endsWith('matrix.json.gz') && failAll) throw Object.assign(new Error('slow down'), { name: 'SlowDown' });
    return put(k, ...rest);
  };
  const oneJob = [{ from: 'MAD', to: 'PRG', month: '2027-01', kind: 'intercity' }];
  const ev = { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rc2-total-fail', jobs: oneJob, maxRequests: 1 };
  const s1 = paidSource({ onSend: () => { failAll = true; } });
  const r1 = await job.handler(ev, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  assert.equal(s1.calls(), 1);
  assert.deepEqual(r1.ambiguous, ['MAD>PRG|2027-01']);

  failAll = false;
  const s2 = paidSource();
  const r2 = await job.handler(ev, { env: ENV, store, source: s2, clock: () => NOW + 1000, ...ctx() });
  assert.equal(s2.calls(), 0, 'pre-send durable claim still blocks repurchase even when terminal record write failed');
  assert.deepEqual(r2.ambiguous, ['MAD>PRG|2027-01']);
});

test('concurrent identical resume attempts are serialized by the lease and never double-buy', async () => {
  const store = calendarStore(memoryBackend());
  const oneJob = [{ from: 'WAW', to: 'PRG', month: '2027-02', kind: 'intercity' }];
  const ev = { globevoyJob: 'ignav-calendar', origin: 'YYZ', storeOrigin: 'YTO', runId: 'rc2-concurrent', jobs: oneJob, maxRequests: 1 };
  let release;
  const gate = new Promise(r => { release = r; });
  const s1 = paidSource({ behave: async () => { await gate; return null; } });
  const s2 = paidSource();
  const p1 = job.handler(ev, { env: ENV, store, source: s1, clock: () => NOW, ...ctx() });
  const p2 = job.handler(ev, { env: ENV, store, source: s2, clock: () => NOW, ...ctx() });
  await settle();
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(s1.calls() + s2.calls(), 1, 'exactly one concurrent caller buys the job');
  assert.ok((r1.ok && r2.reason === 'calendar-job-already-running') || (r2.ok && r1.reason === 'calendar-job-already-running'));
});
