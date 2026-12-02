'use strict';
// GV-ANALYTICS-EMAIL: verified email on the analytics Users row (offline; mocked DynamoDB/Cognito).
const test = require('node:test');
const assert = require('node:assert/strict');
const a = require('../../backend/services/analytics/analytics-v1');
const { lookupVerifiedEmail } = require('../../backend/services/analytics/verified-email');
const I = a._internal;

const ON = { GV_ANALYTICS: 'on', GV_ANALYTICS_STORE_EMAIL: 'on', GV_ALGORITHM_VERSION: 'gv-test' };
const SID = '7f3c2a10-4b5e-4c1d-9e8f-123456789abc', GID = 'aa11bb22-cc33-dd44-ee55-ff6677889900-g';
const TOKEN = { sub: 'cognito-sub-1', username: 'cognito-sub-1', expiresAt: 1800000000 };

function fakeDb() {
  const calls = [], items = {};
  return { calls, items, x: { sdk: new Proxy({}, { get: (_, name) => function (input) { this.name = name; this.input = input; } }),
    c: { send: async cmd => { calls.push(cmd); if (cmd.name === 'GetItemCommand') return { Item: items[cmd.input.Key.userId.S] }; if (cmd.name === 'PutItemCommand') items[cmd.input.Item.userId.S] = cmd.input.Item; return {}; } } } };
}
const ev = (body = {}) => ({ requestContext: { http: { method: 'POST' } }, body: JSON.stringify({ sid: SID, gid: GID, origin: 'Toronto (YYZ)', budget: 3000, currency: 'CAD', ...body }) });
async function identify(db, { env = ON, token = TOKEN, lookupEmail, body } = {}) {
  I.setClientForTests(db.x);
  return a.handleRoute('/api/analytics/identify', ev(body), { env, verify: async () => token, lookupEmail });
}
const row = db => I.fromAttr({ M: Object.values(db.items)[0] });

test('verified Cognito email is stored; tokens, sub and passwords are not', async () => {
  const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
  const r = await identify(db, { lookupEmail: async () => ({ email: ' Mehdi@Example.COM ', emailVerified: true }) });
  assert.equal(r.headers['X-GV-Analytics'], 'recorded');
  const u = row(db);
  assert.equal(u.email, 'mehdi@example.com');
  assert.equal(u.emailSource, 'cognito-verified');
  assert.ok(u.emailUpdatedAt);
  const raw = JSON.stringify(db.items);
  assert.ok(!raw.includes('cognito-sub-1'));
  assert.ok(!/password|token"|marketing|consent/i.test(raw), 'no secrets or consent flags');
  assert.equal(Object.keys(db.items).length, 1);
});

test('frontend-supplied email in the body is ignored', async () => {
  const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
  await identify(db, { body: { email: 'attacker@evil.com' }, lookupEmail: async () => null });
  assert.equal(row(db).email, undefined);
  assert.ok(!JSON.stringify(db.items).includes('evil.com'));
});

test('unverified or malformed email is not stored', async () => {
  for (const r of [{ email: 'a@b.com', emailVerified: false }, { email: 'a@b.com' }, { email: 'not-an-email', emailVerified: true }, { email: '"x"@b.com', emailVerified: true }]) {
    const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
    await identify(db, { lookupEmail: async () => r });
    assert.equal(row(db).email, undefined, JSON.stringify(r));
  }
});

test('backfill keeps existing counts and id; one row per user; lookup runs only while email is missing', async () => {
  const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
  await identify(db, { env: { GV_ANALYTICS: 'on' }, lookupEmail: async () => { throw Error('flag off: must not be called'); } });
  const before = row(db);
  assert.equal(before.email, undefined);
  assert.equal(before.loginCount, 1); assert.equal(before.searchCount, 1);
  let lookups = 0;
  const lookupEmail = async () => { lookups++; return { email: 'user@example.com', emailVerified: true }; };
  await identify(db, { token: { ...TOKEN, expiresAt: 1800003600 }, lookupEmail });
  const after = row(db);
  assert.equal(after.userId, before.userId);
  assert.equal(after.email, 'user@example.com');
  assert.equal(after.loginCount, 2); assert.equal(after.searchCount, 2);
  assert.equal(after.firstSeenAt, before.firstSeenAt);
  await identify(db, { lookupEmail });
  assert.equal(lookups, 1, 'no repeat lookup once stored');
  assert.equal(row(db).email, 'user@example.com', 'carried across PutItem');
  assert.equal(Object.keys(db.items).length, 1);
});

test('lookup failure never blocks the analytics write', async () => {
  const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
  const r = await identify(db, { lookupEmail: async () => { throw Object.assign(Error('denied'), { name: 'AccessDeniedException' }); } });
  assert.equal(r.headers['X-GV-Analytics'], 'recorded');
  assert.equal(row(db).loginCount, 1);
});

test('email is never written to the Searches table', async () => {
  const db = fakeDb(); I.resetForTests(); I.setKeyForTests('s'.repeat(40));
  await identify(db, { lookupEmail: async () => ({ email: 'user@example.com', emailVerified: true }) });
  const searchWrites = db.calls.filter(c => c.input.TableName === 'globevoy-analytics-searches');
  assert.ok(searchWrites.length > 0);
  assert.ok(!JSON.stringify(searchWrites.map(c => c.input)).includes('@'));
});

test('lookupVerifiedEmail reads Cognito for the token user and rejects a mismatched record', async () => {
  const cfg = { schemaVersion: 1, enabled: true, origin: 'https://globevoy.com', pool: 'us-east-2_Prod12345', client: 'abcdefghijkl1234', table: 'globevoy-production-saved-trips' };
  const sent = [];
  const sdk = (attrs) => ({ CognitoIdentityProviderClient: function () { this.send = async cmd => { sent.push(cmd); return { UserAttributes: attrs }; }; }, AdminGetUserCommand: function (input) { this.input = input; } });
  const ok = await lookupVerifiedEmail(TOKEN, { accountConfig: cfg, sdk: sdk([{ Name: 'sub', Value: 'cognito-sub-1' }, { Name: 'email', Value: 'u@example.com' }, { Name: 'email_verified', Value: 'true' }]) });
  assert.deepEqual(ok, { email: 'u@example.com', emailVerified: true });
  assert.equal(sent[0].input.UserPoolId, 'us-east-2_Prod12345');
  assert.equal(await lookupVerifiedEmail(TOKEN, { accountConfig: cfg, sdk: sdk([{ Name: 'sub', Value: 'other' }, { Name: 'email', Value: 'x@example.com' }, { Name: 'email_verified', Value: 'true' }]) }), null);
  assert.equal(await lookupVerifiedEmail(TOKEN, { accountConfig: null }), null, 'no production config -> no lookup');
});
