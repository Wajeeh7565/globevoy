'use strict';
// GV-IGNAV-CALENDAR: the operator calendar job must not lose paid results to the 90 s Lambda timeout.
// Offline only: a synthetic source and an in-memory store; no Ignav request is made.
const test = require('node:test');
const assert = require('node:assert/strict');
const { handler, RESERVE_MS } = require('../../backend/services/domain/calendar/calendar-job');
const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');

const NOW = Date.parse('2026-12-05T12:00:00Z');
const ENV = { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true' };
const DESTS = ['LIS', 'MAD', 'CUN', 'LHR', 'CDG', 'FCO', 'ATH', 'BCN', 'DUB', 'AMS', 'BER', 'PRG', 'VIE', 'BUD', 'OPO', 'NAP', 'MXP', 'ZRH', 'CPH', 'OSL'];
const JOBS = DESTS.map(to => ({ from: 'YYZ', to, month: '2027-01' }));

const monthCells = (from, to, month, observedAt = new Date(NOW - 60000).toISOString()) =>
  Array.from({ length: 31 }, (_, i) => ({ from, to, date: `${month}-${String(i + 1).padStart(2, '0')}`, priceUsd: 300 + i, stops: 0, durationMinutes: 420, observedAt }));

// Synthetic source; onCall(callIndex, job) may return a promise to hold a request (a slow Ignav).
function fakeSource({ onCall } = {}) {
  const calls = [];
  return { integrated: true, calls, async fetchMonth(job) {
    calls.push(job);
    if (onCall) await onCall(calls.length, job);
    return { ok: true, cells: monthCells(job.from, job.to, job.month) };
  } };
}

// Counts puts so a test can see when progress reached the store.
function countingStore() {
  const backend = memoryBackend(), store = calendarStore(backend);
  let puts = 0;
  const put = backend.put.bind(backend);
  // Matrix writes only (the V52 lease and run record are separate small objects next to it).
  backend.put = async (key, ...rest) => { const r = await put(key, ...rest); if (key.endsWith('matrix.json.gz')) puts++; return r; };
  return { store, backend, puts: () => puts };
}

const storedPairs = async (store, origin = 'YTO') => (await store.load(origin)).matrix.pairs().length;

test('time budget: no round starts with less than the reserve left; unstarted jobs come back deferred and results are saved', async () => {
  const { store, puts } = countingStore();
  const putsAtCall = [];
  const source = fakeSource({ onCall: () => { putsAtCall.push(puts()); } });
  // Each round of 4 requests costs 15 s of a 60 s budget: 60, 45, 30 -> start; 15 < 20 -> stop before round 4.
  const remaining = () => 60000 - 15000 * Math.ceil(source.calls.length / 4);
  const run = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS }, { env: ENV, store, source, clock: () => NOW, getRemainingTimeInMillis: remaining });
  assert.equal(RESERVE_MS, 20000);
  assert.equal(run.ok, true);
  assert.equal(run.stopped, 'calendar-time-budget');
  assert.equal(run.attempted, 12);
  assert.equal(run.succeeded, 12);
  assert.equal(source.calls.length, 12, 'no request is sent after the stop');
  assert.equal(run.deferredJobs.length, 8);
  assert.equal(run.deferred, 8);
  const sent = new Set(source.calls.map(j => j.to));
  for (const j of run.deferredJobs) {
    assert.ok(!sent.has(j.to), 'a deferred job was not requested');
    assert.deepEqual(Object.keys(j).sort(), ['from', 'kind', 'month', 'to']);
    assert.equal(j.kind, 'outbound');
  }
  assert.deepEqual([...sent, ...run.deferredJobs.map(j => j.to)].sort(), [...DESTS].sort(), 'every job is either attempted or deferred');
  assert.equal(run.saved.saved, true);
  assert.equal(run.saves, 3, 'one save per round, no redundant final save');
  assert.equal(await storedPairs(store), 12, 'every paid result is in the store');
  // The save after each round happened before the next round's requests went out.
  assert.deepEqual([putsAtCall[0], putsAtCall[4], putsAtCall[8]], [0, 1, 2]);
});

test('time budget: too little time at the start sends nothing and defers every job', async () => {
  const { store, puts } = countingStore();
  const source = fakeSource();
  const run = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS.slice(0, 6) }, { env: ENV, store, source, clock: () => NOW, getRemainingTimeInMillis: () => RESERVE_MS - 1 });
  assert.equal(run.ok, true);
  assert.equal(run.stopped, 'calendar-time-budget');
  assert.equal(run.attempted, 0);
  assert.equal(source.calls.length, 0);
  assert.equal(run.deferredJobs.length, 6);
  assert.equal(puts(), 0, 'nothing collected, nothing written');
});

test('time budget: a timeout during a round loses at most that round (earlier rounds are already stored)', async () => {
  const { store } = countingStore();
  let release;
  const held = new Promise(r => { release = r; });
  // Round 1 answers; round 2 hangs, as Ignav did on 5 Dec 2026 until Lambda killed the invocation.
  const source = fakeSource({ onCall: n => (n > 4 ? held : null) });
  const pending = handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS.slice(0, 8) }, { env: ENV, store, source, clock: () => NOW, getRemainingTimeInMillis: () => 80000 });
  for (let i = 0; i < 20 && source.calls.length < 8; i++) await new Promise(r => setImmediate(r));
  assert.equal(source.calls.length, 8, 'round 2 is in flight');
  assert.equal(await storedPairs(store), 4, 'round 1 is saved while round 2 is still waiting');
  release();
  const run = await pending;
  assert.equal(run.attempted, 8);
  assert.equal(await storedPairs(store), 8);
});

test('time budget: ample time runs every job exactly as without a context, with one save per round', async () => {
  const a = countingStore(), b = countingStore();
  const sa = fakeSource(), sb = fakeSource();
  const withTime = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS }, { env: ENV, store: a.store, source: sa, clock: () => NOW, getRemainingTimeInMillis: () => 900000 });
  const without = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS }, { env: ENV, store: b.store, source: sb, clock: () => NOW });
  for (const run of [withTime, without]) {
    assert.equal(run.ok, true);
    assert.equal(run.stopped, undefined);
    assert.equal(run.attempted, 20);
    assert.equal(run.succeeded, 20);
    assert.equal(run.deferred, 0);
    assert.deepEqual(run.deferredJobs, []);
    assert.equal(run.saved.saved, true);
    assert.equal(run.saves, 5);
  }
  assert.deepEqual(sa.calls, sb.calls, 'same requests in the same order');
  assert.deepEqual((await a.store.load('YTO')).matrix.toJSON().cells, (await b.store.load('YTO')).matrix.toJSON().cells);
});

test('per-round saves keep a concurrent writer\'s cells (ETag conflict merged, later saves do not drop them)', async () => {
  const { store } = countingStore();
  let wrote = false;
  const source = fakeSource({ onCall: async n => {
    if (n === 5 && !wrote) { // between round 1 and round 2 another writer stores a pair this run never asks for
      wrote = true;
      const other = await store.load('YTO');
      for (const c of monthCells('YYZ', 'NRT', '2027-02')) other.matrix.put(c);
      await store.save('YTO', other.matrix, other.etag);
    }
  } });
  const run = await handler({ origin: 'YYZ', storeOrigin: 'YTO', jobs: JOBS.slice(0, 12) }, { env: ENV, store, source, clock: () => NOW, getRemainingTimeInMillis: () => 900000 });
  assert.equal(run.saved.saved, true);
  const after = (await store.load('YTO')).matrix;
  assert.ok(after.lookup('YYZ', 'NRT', '2027-02-10'), 'the other writer\'s cells survive later rounds');
  assert.equal(after.pairs().length, 13);
});

test('store.save returns the new etag and merges stored cells into the caller\'s matrix on a conflict', async () => {
  const { store } = countingStore();
  const a = await store.load('YYZ'), b = await store.load('YYZ');
  a.matrix.put(monthCells('YYZ', 'LIS', '2027-01')[0]);
  b.matrix.put(monthCells('YYZ', 'CUN', '2027-01')[0]);
  const first = await store.save('YYZ', a.matrix, a.etag);
  assert.ok(first.etag);
  const second = await store.save('YYZ', b.matrix, b.etag);
  assert.deepEqual([second.saved, second.attempts], [true, 2]);
  assert.ok(b.matrix.lookup('YYZ', 'LIS', '2027-01-01'), 'caller now holds the merged matrix');
  b.matrix.put(monthCells('YYZ', 'MAD', '2027-01')[0]);
  const third = await store.save('YYZ', b.matrix, second.etag);
  assert.equal(third.attempts, 1, 'the returned etag is current');
  const stored = (await store.load('YYZ')).matrix;
  for (const to of ['LIS', 'CUN', 'MAD']) assert.ok(stored.lookup('YYZ', to, '2027-01-01'));
});

test('lambda passes the context\'s remaining time to the calendar job', async () => {
  const job = require('../../backend/services/domain/calendar/calendar-job');
  const original = job.handler;
  let seen;
  job.handler = async (event, deps) => { seen = deps; return { ok: true, spy: true }; };
  try {
    const context = { left: 42000, getRemainingTimeInMillis() { return this.left; } };
    const r = await require('../../backend/lambda').handler({ globevoyJob: 'ignav-calendar', origin: 'YYZ', dryRun: true }, context);
    assert.equal(r.spy, true);
    assert.equal(typeof seen.getRemainingTimeInMillis, 'function');
    assert.equal(seen.getRemainingTimeInMillis(), 42000, 'bound to the context');
  } finally { job.handler = original; }
});
