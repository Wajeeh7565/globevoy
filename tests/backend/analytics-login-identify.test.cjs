'use strict';
// GV-ANALYTICS: sign-in recorded at login; auth_time counting; optimistic locking; backfill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const a = require('../../backend/services/analytics/analytics-v1');
const I = a._internal;
const ON = { GV_ANALYTICS: 'on', GV_ANALYTICS_STORE_EMAIL: 'on', GV_ALGORITHM_VERSION: 'gv-test' };
const SID = '7f3c2a10-4b5e-4c1d-9e8f-123456789abc';
const KEY = 'k'.repeat(40);
const TOKEN = { sub: 'sub-1', username: 'sub-1', expiresAt: 1800000000, authTime: 1799996400 };
const verified = async () => ({ email: 'user@example.com', emailVerified: true });

// Fake DynamoDB that honours the identify condition expressions.
function fakeDb({ raceOnce } = {}) {
  const items = {}, calls = [];
  let raced = false;
  const send = async cmd => {
    calls.push(cmd);
    const k = cmd.input.Key?.userId?.S || cmd.input.Item?.userId?.S;
    if (cmd.name === 'GetItemCommand') return { Item: items[k] };
    if (cmd.name === 'PutItemCommand') {
      if (raceOnce && !raced) {
        raced = true; // another request for the same user lands between our read and write
        const cur = items[k] ? I.fromAttr({ M: items[k] }) : {};
        items[k] = I.toAttr(I.mergeUser(cur, { userId: k, guestId: 'g_unknown', tokenIat: 1, authTime: 1, hasSearch: true }, 0)).M;
      }
      const cur = items[k], c = cmd.input.ConditionExpression || '';
      const ok = c.startsWith('attribute_not_exists(userId)') ? !cur
        : c.startsWith('#rev') ? cur?.rev?.N === cmd.input.ExpressionAttributeValues[':rev'].N
        : c.includes('attribute_not_exists(#rev)') ? Boolean(cur && !cur.rev) : true;
      if (!ok) throw Object.assign(Error('cond'), { name: 'ConditionalCheckFailedException' });
      items[k] = cmd.input.Item;
    }
    return {};
  };
  return { items, calls, x: { sdk: new Proxy({}, { get: (_, name) => function (input) { this.name = name; this.input = input; } }), c: { send } } };
}
async function call(db, { token = TOKEN, body = {} } = {}) {
  I.setClientForTests(db.x); I.setKeyForTests(KEY);
  return a.handleRoute('/api/analytics/identify', { requestContext: { http: { method: 'POST' } }, body: JSON.stringify(body) }, { env: ON, verify: async () => token, lookupEmail: verified });
}
const row = db => I.fromAttr({ M: Object.values(db.items)[0] });

test('sign-in without a search creates the row with email, login and active month; no search counted', async () => {
  const db = fakeDb();
  await call(db);
  const r = row(db);
  assert.equal(r.loginCount, 1); assert.equal(r.searchCount, 0); assert.equal(r.email, 'user@example.com');
  assert.ok(r.lastLoginAt && r.lastSeenAt); assert.equal(r.activeMonths.size, 1);
  assert.ok(!db.calls.some(c => c.input.TableName === 'globevoy-analytics-searches'));
});

test('reloads, repeated identifies and refreshed tokens with the same sign-in are not new logins', async () => {
  const db = fakeDb();
  await call(db); await call(db); await call(db, { body: { sid: SID } });
  await call(db, { token: { ...TOKEN, expiresAt: TOKEN.expiresAt + 3600 } }); // new token, same auth_time
  let r = row(db);
  assert.equal(r.loginCount, 1); assert.equal(r.searchCount, 1);
  await call(db, { token: { ...TOKEN, authTime: TOKEN.authTime + 86400, expiresAt: TOKEN.expiresAt + 86400 } });
  r = row(db);
  assert.equal(r.loginCount, 2); assert.equal(r.searchCount, 1);
});

test('legacy row (no lastAuthTime, no rev) keeps its history and is not double counted', async () => {
  const db = fakeDb();
  const legacy = { userId: I.userIdFor('sub-1', KEY), firstSeenAt: '2026-11-01T00:00:00.000Z', loginCount: 3, searchCount: 7, bookingClicks: 2,
    lastTokenIat: TOKEN.expiresAt, activeMonths: new Set(['2026-11']), email: 'old@example.com', emailSource: 'cognito-verified' };
  db.items[legacy.userId] = I.toAttr(legacy).M;
  await call(db); // the token already counted before this change
  const r = row(db);
  assert.equal(r.loginCount, 3); assert.equal(r.searchCount, 7); assert.equal(r.bookingClicks, 2);
  assert.equal(r.firstSeenAt, legacy.firstSeenAt); assert.equal(r.email, 'old@example.com');
  assert.ok(r.activeMonths.has('2026-11')); assert.equal(r.lastAuthTime, TOKEN.authTime); assert.equal(r.rev, 1);
});

test('a concurrent write is retried on the fresh row: no lost counter update, one row', async () => {
  const db = fakeDb({ raceOnce: true });
  await call(db, { body: { sid: SID } });
  assert.equal(Object.keys(db.items).length, 1);
  assert.equal(row(db).searchCount, 2, 'both the racing search and ours are kept');
  assert.equal(db.calls.filter(c => c.name === 'PutItemCommand').length, 2);
});

test('verify exposes auth_time; sign-in callback calls identify with the bearer token', () => {
  assert.match(fs.readFileSync('backend/services/accounts/auth/production-cognito-auth.js', 'utf8'), /authTime: Number\(c\.auth_time\)/);
  const src = fs.readFileSync('frontend/scripts/auth-session-705b-r3.js', 'utf8');
  assert.match(src, /writeJson\(SESSION_KEY, session\);\s*remove\(PENDING_KEY\);\s*recordSignIn\(accessToken\);/);
  assert.match(src, /\/api\/analytics\/identify`, \{ method: 'POST', keepalive: true, credentials: 'omit',\s*body: '\{\}'/);
});

test('backfill only adds a missing email to an existing row', async () => {
  const { backfillUpdate } = await import('../../ops/analytics/backfill-verified-emails.mjs');
  const u = backfillUpdate('t', 'u_x', 'a@b.co', '2026-12-02T00:00:00.000Z');
  assert.equal(u.ConditionExpression, 'attribute_exists(userId) AND attribute_not_exists(email)');
  assert.doesNotMatch(u.UpdateExpression, /Count|ADD/);
});
