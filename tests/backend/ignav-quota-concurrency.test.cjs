'use strict';
// GV-IGNAV-QUOTA-CONCURRENCY: regression tests for the 3 December 2026 production incident. A search
// starts about six Ignav requests at once; each reservation is a DynamoDB transaction on the same daily
// and billing counter rows, and DynamoDB cancels overlapping transactions (TransactionConflict). The
// quota treated that as "unavailable" and blocked most live fare checks. The fake store below takes
// time per transaction and cancels any overlap on the same row, as DynamoDB does.
const test = require('node:test');
const assert = require('node:assert/strict');
const quota = require('../../backend/services/providers/flights/ignav/ignav-quota');

const ENV = {
  IGNAV_QUOTA_ENABLED: 'on', IGNAV_QUOTA_APPROVED: 'true', IGNAV_CONTROL_TABLE: 'quota-test', IGNAV_QUOTA_ACCOUNT: 'offline-account',
  IGNAV_QUOTA_PERIOD: 'monthly', IGNAV_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z', IGNAV_QUOTA_DAILY: '670', IGNAV_QUOTA_BILLING: '10000',
  IGNAV_QUOTA_FARE_UNITS: '1', IGNAV_QUOTA_LINK_UNITS: '1', IGNAV_QUOTA_WARN_PERCENT: '50,80,95'
};
const NOW = Date.parse('2027-02-02T09:00:00Z');
const FINGERPRINT = quota._internal.config(ENV).fingerprint;

// DynamoDB-like store: each transaction holds its rows for `latencyMs`; a second transaction touching a
// held row is cancelled with TransactionConflict on that item. `forcedConflicts` simulates conflicts
// with other Lambda instances (which the in-process queue cannot prevent).
function conflictingStore({ latencyMs = 5, enabled = true, fingerprint = FINGERPRINT } = {}) {
  const rows = new Map(), held = new Set(), tokens = new Set();
  const db = { rows, tokens, transactions: 0, conflicts: 0, maxInFlight: 0, inFlight: 0, forcedConflicts: 0, enabled, fingerprint, exhaustedDaily: false,
    async send(command) {
      const name = command.constructor.name, input = command.input;
      const id = (k) => k.pk.S + '|' + k.sk.S;
      if (name === 'GetItemCommand') return { Item: rows.get(id(input.Key)) };
      assert.equal(name, 'TransactWriteItemsCommand');
      db.transactions++;
      const items = input.TransactItems.map(t => t.ConditionCheck || t.Update);
      const ids = items.map(t => id(t.Key));
      const reasons = ids.map(k => ({ Code: held.has(k) ? 'TransactionConflict' : 'None' }));
      if (db.forcedConflicts > 0) { db.forcedConflicts--; reasons[1] = { Code: 'TransactionConflict' }; }
      if (reasons.some(r => r.Code !== 'None')) {
        db.conflicts++;
        throw Object.assign(new Error('Transaction cancelled'), { name: 'TransactionCanceledException', CancellationReasons: reasons });
      }
      ids.forEach(k => held.add(k)); db.inFlight++; db.maxInFlight = Math.max(db.maxInFlight, db.inFlight);
      try {
        await new Promise(r => setTimeout(r, latencyMs));
        const control = items[0];
        const failed = [!db.enabled || db.fingerprint !== control.ExpressionAttributeValues[':config'].S,
          ...items.slice(1).map((u, i) => (i === 0 && db.exhaustedDaily) || Number(rows.get(ids[i + 1])?.used.N || 0) > Number(u.ExpressionAttributeValues[':room'].N))];
        if (failed.some(Boolean)) throw Object.assign(new Error('condition failed'),
          { name: 'TransactionCanceledException', CancellationReasons: failed.map(b => ({ Code: b ? 'ConditionalCheckFailed' : 'None' })) });
        if (!tokens.has(input.ClientRequestToken)) {
          items.slice(1).forEach((u, i) => rows.set(ids[i + 1], { used: { N: String(Number(rows.get(ids[i + 1])?.used.N || 0) + Number(u.ExpressionAttributeValues[':units'].N)) } }));
          tokens.add(input.ClientRequestToken);
        }
        return {};
      } finally { ids.forEach(k => held.delete(k)); db.inFlight--; }
    } };
  return db;
}
const used = (db, window) => Number([...db.rows].find(([k]) => k.includes(window))?.[1].used.N || 0);
const opts = (db, extra = {}) => ({ env: ENV, quotaDynamo: db, quotaClock: () => NOW, ...extra });

test('incident replay: six simultaneous fare reservations from one search all succeed and are counted once each', async () => {
  const db = conflictingStore();
  const answers = await Promise.all(Array.from({ length: 6 }, () => quota.reserve('fare', opts(db))));
  assert.deepEqual(answers.map(a => a.ok), [true, true, true, true, true, true], JSON.stringify(answers));
  assert.equal(db.maxInFlight, 1, 'reservations for one account run one at a time in an instance');
  assert.equal(db.conflicts, 0);
  assert.equal(used(db, 'daily#'), 6);
  assert.equal(used(db, 'billing#'), 6);
});

test('a busy search (14 reservations, two waves) never blocks on conflicts', async () => {
  const db = conflictingStore();
  const wave = n => Promise.all(Array.from({ length: n }, () => quota.reserve('fare', opts(db))));
  const [a, b] = await Promise.all([wave(8), wave(6)]);
  assert.ok([...a, ...b].every(x => x.ok));
  assert.equal(used(db, 'billing#'), 14);
});

test('conflicts with other Lambda instances are retried with a new token, then succeed', async () => {
  const db = conflictingStore(), retries = [];
  db.forcedConflicts = 2;
  const answer = await quota.reserve('fare', opts(db, { quotaConflictRetry: n => retries.push(n) }));
  assert.equal(answer.ok, true);
  assert.deepEqual(retries, [1, 2]);
  assert.equal(db.transactions, 3);
  assert.equal(used(db, 'daily#'), 1, 'cancelled attempts never count');
});

test('persistent conflicts still fail closed after the bounded retries', async () => {
  const db = conflictingStore();
  db.forcedConflicts = 99;
  const answer = await quota.reserve('fare', opts(db));
  assert.deepEqual(answer, { ok: false, reason: 'ignav-quota-unavailable', detail: 'transaction-canceled-exception' });
  assert.equal(db.transactions, quota._internal.CONFLICT_RETRIES + 1);
  assert.equal(used(db, 'daily#'), 0);
  db.forcedConflicts = 0;
  assert.equal((await quota.reserve('fare', opts(db))).ok, true, 'the queue keeps working after a failure');
});

test('stop row, fingerprint and exhaustion are never retried and keep their reasons', async () => {
  const stopped = conflictingStore({ enabled: false });
  assert.equal((await quota.reserve('fare', opts(stopped))).reason, 'ignav-quota-stopped');
  assert.equal(stopped.transactions, 1);
  const other = conflictingStore({ fingerprint: 'another-policy' });
  assert.equal((await quota.reserve('fare', opts(other))).reason, 'ignav-quota-stopped');
  const full = conflictingStore();
  full.exhaustedDaily = true;
  const answers = await Promise.all(Array.from({ length: 4 }, () => quota.reserve('fare', opts(full))));
  assert.ok(answers.every(a => a.reason === 'ignav-quota-exhausted'));
  assert.equal(full.transactions, 4);
});

test('a conflict reported together with a conditional failure is treated as the conditional failure', async () => {
  const db = conflictingStore();
  db.send = async () => { throw Object.assign(new Error('x'), { name: 'TransactionCanceledException',
    CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'TransactionConflict' }, { Code: 'None' }] }); };
  assert.equal((await quota.reserve('fare', opts(db))).reason, 'ignav-quota-stopped');
});

test('the daily cap still holds exactly under concurrency', async () => {
  const env = { ...ENV, IGNAV_QUOTA_DAILY: '5' };
  const db = conflictingStore({ fingerprint: quota._internal.config(env).fingerprint });
  const answers = await Promise.all(Array.from({ length: 9 }, () => quota.reserve('fare', { ...opts(db), env })));
  assert.equal(answers.filter(a => a.ok).length, 5);
  assert.ok(answers.filter(a => !a.ok).every(a => a.reason === 'ignav-quota-exhausted'));
  assert.equal(used(db, 'daily#'), 5);
});

const verificationFor = ms => { const c = new AbortController(), end = Date.now() + ms; setTimeout(() => c.abort(), ms).unref?.();
  return { signal: c.signal, remainingMs: () => Math.max(0, end - Date.now()) }; };

test('reservations still queued when the verification deadline passes are dropped, unreserved', async () => {
  const db = conflictingStore({ latencyMs: 40 });
  const verification = verificationFor(60);
  const answers = await Promise.all(Array.from({ length: 5 }, () => quota.reserve('fare', opts(db, { verification }))));
  const ok = answers.filter(a => a.ok).length;
  assert.ok(ok >= 1 && ok <= 2, JSON.stringify(answers));
  assert.ok(answers.filter(a => !a.ok).every(a => a.reason === 'verification-deadline'));
  assert.equal(used(db, 'daily#'), ok, 'dropped reservations reserve nothing');
});

test('no conflict retry starts when too little verification time is left', async () => {
  const db = conflictingStore();
  db.forcedConflicts = 3;
  const short = { signal: new AbortController().signal, remainingMs: () => quota._internal.RETRY_MIN_REMAINING_MS - 1 };
  assert.equal((await quota.reserve('fare', opts(db, { verification: short }))).reason, 'ignav-quota-unavailable');
  assert.equal(db.transactions, 1);
  db.forcedConflicts = 2;
  const long = { signal: new AbortController().signal, remainingMs: () => 10000 };
  assert.equal((await quota.reserve('fare', opts(db, { verification: long }))).ok, true);
});

test('ambiguous commit: a timed-out transaction that committed is not counted twice', async () => {
  const db = conflictingStore();
  const send = db.send.bind(db);
  let first = true;
  db.send = async command => { const r = await send(command);
    if (first && command.constructor.name === 'TransactWriteItemsCommand') { first = false; throw Object.assign(new Error('ack lost'), { name: 'TimeoutError' }); }
    return r; };
  assert.equal((await quota.reserve('fare', opts(db))).ok, true);
  assert.equal(db.tokens.size, 1, 'the ambiguous retry reused the token');
  assert.equal(used(db, 'daily#'), 1);
});

test('ambiguous commit: when the same-token retry is cancelled by a conflict, the new-token retry counts once', async () => {
  const db = conflictingStore();
  const send = db.send.bind(db);
  let step = 0;
  db.send = async command => {
    if (command.constructor.name !== 'TransactWriteItemsCommand') return send(command);
    step++;
    if (step === 1) throw Object.assign(new Error('no answer'), { name: 'TimeoutError' }); // never reached the table
    if (step === 2) { db.forcedConflicts = 1; }
    return send(command);
  };
  assert.equal((await quota.reserve('fare', opts(db))).ok, true);
  assert.equal(used(db, 'daily#'), 1);
});

test('purpose caps (GV-REC-WEEK1) hold exactly under concurrency, with the hotfix queue', async () => {
  const env = { ...ENV, IGNAV_QUOTA_PURPOSE_CAPS: 'calendar:3' };
  const db = conflictingStore({ fingerprint: quota._internal.config(env).fingerprint });
  const calendar = await Promise.all(Array.from({ length: 6 }, () => quota.reserve('fare', { ...opts(db), env, quotaPurpose: 'calendar' })));
  assert.equal(calendar.filter(a => a.ok).length, 3);
  assert.ok(calendar.filter(a => !a.ok).every(a => a.reason === 'ignav-quota-purpose-exhausted'), JSON.stringify(calendar));
  const live = await Promise.all(Array.from({ length: 4 }, () => quota.reserve('fare', { ...opts(db), env })));
  assert.ok(live.every(a => a.ok), 'live checks are unaffected by the calendar cap');
  assert.equal(used(db, 'daily#'), 7);
  assert.equal(quota._internal.config(env).fingerprint, FINGERPRINT, 'purpose caps do not change the fingerprint');
});
