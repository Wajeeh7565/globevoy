'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const serving = require('../../backend/services/domain/planner-v2/public-serving');
const nuitee = require('../../backend/services/providers/stays/nuitee/nuitee-hotel-708c');
const { createVerificationSession } = require('../../backend/services/domain/live-fares/verification-session');
const now = Date.parse('2026-12-09T18:30:30Z');

function quotaEnv(provider, units) {
  return Object.fromEntries(Object.entries({
    ENABLED: 'on', APPROVED: 'true', ACCOUNT: 'offline', PERIOD: 'monthly',
    PERIOD_START: '2026-12-01T00:00:00Z', WARN_PERCENT: '90', DAILY: '40', BILLING: '120', ...units
  }).map(([key, value]) => [provider + '_QUOTA_' + key, value]));
}

const env = {
  PUBLIC_V2_SERVING: 'on', PUBLIC_V2_REQUESTS_PER_DAY: '50', PUBLIC_V2_ALLOCATION_EXPIRES_AT: '2026-12-12T00:00:00Z',
  FARE_MAP_VERIFICATION_BUDGET: '20', IGNAV_CONTROL_TABLE: 'test-control', NUITEE_CONTROL_TABLE: 'test-control',
  BOOKING_EVIDENCE_SIGNING_KEY: 'offline-public-v2-signing-fixture',
  ...quotaEnv('IGNAV', { FARE_UNITS: '1', LINK_UNITS: '1' }),
  ...quotaEnv('NUITEE', { POST_UNITS: '1' })
};

function event(ip, token) {
  return { requestContext: { http: { sourceIp: ip, method: 'GET' } }, headers: {
    'x-forwarded-for': '198.51.100.200', ...(token ? { authorization: 'Bearer ' + token } : {})
  } };
}

function store() {
  const counters = new Map();
  return { counters,
    async send(command) {
      const items = command.input.TransactItems;
      const updates = items.filter(row => row.Update).map(row => {
        const u = row.Update, v = u.ExpressionAttributeValues;
        const key = u.Key.pk.S + '|' + u.Key.sk.S;
        return { key, max: Number(v[':limit']?.N ?? (Number(v[':room'].N) + 1)) };
      });
      if (updates.some(({ key, max }) => (counters.get(key) || 0) >= max)) {
        throw Object.assign(new Error('conditional'), {
          name: 'TransactionCanceledException',
          CancellationReasons: items.map(row => ({ Code: row.ConditionCheck ? 'None' : 'ConditionalCheckFailed' }))
        });
      }
      for (const { key } of updates) counters.set(key, (counters.get(key) || 0) + 1);
      return {};
    }
  };
}

// The handler reads the real clock: give the allocation a live expiry for the test's duration.
function enablePublic(t, values = {}) {
  const settings = { PUBLIC_V2_SERVING: 'on', PUBLIC_V2_ALLOCATION_EXPIRES_AT: new Date(Date.now() + 86_400_000).toISOString(), ...values };
  const saved = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('public admission is default-off and rejects invalid caps and missing durable provider configuration', async () => {
  assert.equal(serving.enabled({}), false);
  for (const bad of [{ FARE_MAP_VERIFICATION_BUDGET: '21' }, { FARE_MAP_VERIFICATION_BUDGET: '' },
    { NUITEE_QUOTA_ENABLED: '' }, { IGNAV_QUOTA_ENABLED: '' }, { PUBLIC_V2_REQUESTS_PER_DAY: '' }]) {
    assert.equal((await serving.admit(event('192.0.2.20'), { env: { ...env, ...bad } })).status, 503);
  }
  assert.equal((await serving.admit(event(undefined), { env })).status, 503);
});

test('public admissions share network, global and verified account caps across invocations', async () => {
  const db = store();
  const options = { env, dynamo: db, clock: () => now, verify: async () => ({ sub: 'account-A' }) };
  const guest = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    serving.admit(event('2001:db8:1234:5678::' + (i + 1)), options)));
  assert.deepEqual(guest.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 429, 429]);
  assert.ok(guest.filter(r => r.status === 200).every(r => r.audience === 'guest'));
  const member = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    serving.admit(event('192.0.2.' + (i + 20), 'valid'), options)));
  assert.deepEqual(member.map(r => r.status).sort(), [200, 200, 200, 200, 429]);
  assert.ok(member.filter(r => r.status === 200).every(r => r.audience === 'member' && !r.team.mode));
  const badToken = await serving.admit(event('192.0.2.200', 'bad'), {
    ...options, verify: async () => { throw new Error('invalid-token'); }
  });
  assert.equal(badToken.status, 401);
  // A full public V2 allocation is not a rejection: the search falls back to V55 with no V2 budget.
  const exhausted = await serving.admit(event('192.0.2.201'), { ...options, env: { ...env, PUBLIC_V2_REQUESTS_PER_DAY: '1' } });
  assert.equal(exhausted.status, 200);
  assert.equal(exhausted.fallback, 'v55');
  assert.equal(exhausted.budget, undefined);
  assert.equal((await serving.admit(event('192.0.2.202'), {
    ...options, dynamo: { send: async () => { throw new Error('store unavailable'); } }
  })).status, 503);
});

test('Nuitée production transport obeys the persistent guard and combined request meter', async () => {
  const db = store();
  const session = createVerificationSession({ deadlineMs: 2500, maxSends: 2 });
  let sent = 0;
  const request = verification => nuitee.postJson('https://example.invalid/mock', {}, 'offline', {
    quotaDynamo: db, quotaClock: () => now, env: { ...env, NUITEE_QUOTA_DAILY: '1' }, verification,
    fetch: async () => { sent++; return { status: 200, text: async () => '{}' }; }
  });
  try {
    await session.verify({ legs: [], stops: [] }, {
      verifyFlights: async (_, verification) => {
        await request(verification);
        await assert.rejects(request(verification), /nuitee-quota-exhausted/);
        return { reason: 'fixture-finished' };
      }
    });
    assert.equal(sent, 1);
    assert.equal(session.remainingSends(), 1);
  } finally { session.close(); }
});

test('Nuitée reserves the shared slot before DynamoDB and releases it on quota failure', async () => {
  let debits = 0, sends = 0, unblock;
  let finishQuota;
  const entered = new Promise(resolve => { unblock = resolve; });
  const wait = new Promise(resolve => { finishQuota = resolve; });
  const db = { async send(command) {
    if (!command.input.TransactItems) return {};
    debits++;
    if (debits === 1) { unblock(); await wait; throw new Error('offline store failure'); }
    return {};
  } };
  const session = createVerificationSession({ deadlineMs: 2500, maxSends: 1 });
  const request = verification => nuitee.postJson('https://example.invalid/mock', {}, 'offline', {
    quotaDynamo: db, quotaClock: () => now, env, verification,
    fetch: async () => { sends++; return { status: 200, text: async () => '{}' }; }
  });
  try {
    await session.verify({ legs: [], stops: [] }, {
      verifyFlights: async (_, verification) => {
        const first = assert.rejects(request(verification), /nuitee-quota-unavailable/);
        await entered;
        await assert.rejects(request(verification), /verification-provider-budget/);
        assert.equal(debits, 1);
        assert.equal(sends, 0);
        finishQuota();
        await first;
        assert.equal(session.remainingSends(), 1);
        await request(verification);
        await assert.rejects(request(verification), /verification-provider-budget/);
        return { reason: 'fixture-finished' };
      }
    });
    assert.equal(debits, 2);
    assert.equal(sends, 1);
    assert.equal(session.snapshot(1, 0).usage.nuitee.sends, 1);
  } finally { finishQuota(); session.close(); }
});

test('Nuitée cancellation while the durable reservation is pending blocks HTTP and records zero sends', async () => {
  let entered, unlock, sends = 0;
  const pending = new Promise(resolve => { entered = resolve; });
  const quota = new Promise(resolve => { unlock = resolve; });
  const session = createVerificationSession({ deadlineMs: 2500, maxSends: 1 });
  try {
    await session.verify({ legs: [], stops: [] }, {
      verifyFlights: async (_, verification) => {
        const req = nuitee.postJson('https://example.invalid/mock', {}, 'offline', {
          quotaDynamo: { async send(command) { if (command.input.TransactItems) { entered(); await quota; } return {}; } },
          quotaClock: () => now, env, verification, fetch: async () => { sends++; }
        });
        const rejected = assert.rejects(req, /verification-deadline/);
        await pending;
        session.close();
        unlock();
        await rejected;
        return { reason: 'fixture-finished' };
      }
    });
    assert.equal(sends, 0);
    assert.equal(session.snapshot(1, 0).usage.nuitee.sends, 0);
  } finally { unlock(); session.close(); }
});

test('Function URL handler honors server admission, ignores spoofed pool size and keeps unsigned offers out', async t => {
  enablePublic(t);
  let audience = 'guest', admissionStatus = 200;
  t.mock.method(serving, 'admit', async () => ({ status: admissionStatus, audience, team: {}, budget: { sends: 20 } }));
  const pricing = require('../../backend/services/domain/pricing/booking-evidence');
  t.mock.method(pricing, 'issue', tour => tour?.offer ? 'offline-proof' : null);
  const search = require('../../backend/services/domain/tours/generated-tour');
  const calls = [];
  t.mock.method(search, 'getGeneratedTour', async (query, options) => {
    calls.push({ query, options });
    const tour = { offer: true, portfolioRole: 'balanced-experience' };
    return { poolMode: true, tour, tours: [tour, { portfolioRole: 'maximum-adventure' }] };
  });
  const { handler } = require('../../backend/lambda');
  const invocation = { ...event('192.0.2.30'), rawPath: '/api/generated-tour',
    queryStringParameters: { origin: 'Toronto', budget: '2600', poolShow: '4', recommendationContract: 'v56' } };
  for (audience of ['guest', 'member']) {
    const response = await handler(invocation);
    assert.equal(response.statusCode, 200);
    assert.match(response.headers['Cache-Control'], /no-store/);
    const result = JSON.parse(response.body);
    assert.equal(result.publicV2.audience, audience);
    assert.equal(result.tours.length, 1);
    assert.equal(calls.at(-1).query.poolShow, audience === 'guest' ? '1' : '3');
    assert.equal(calls.at(-1).options.liveCheckMaxSends, 20);
    assert.equal(calls.at(-1).options.plannerV2Team, undefined);
  }
  admissionStatus = 429;
  assert.equal((await handler(invocation)).statusCode, 429);
  assert.equal(calls.length, 2);
});

test('acceptance runner and Function URL share one public serving function: identical query, options and filtering', async t => {
  enablePublic(t);
  const served = () => {
    const balancedless = { offer: true, portfolioRole: 'maximum-savings' };
    return { poolMode: true, tour: balancedless, tours: [balancedless, { offer: true, portfolioRole: 'comfort-upgrade' },
      { portfolioRole: 'maximum-adventure' }], diagnostics: { plannerV2: { mode: 'on' } } };
  };
  const issue = tour => tour?.offer ? 'offline-proof' : null;
  t.mock.method(serving, 'admit', async () => ({ status: 200, audience: 'member', team: {}, budget: { sends: 20 } }));
  t.mock.method(require('../../backend/services/domain/pricing/booking-evidence'), 'issue', issue);
  const search = require('../../backend/services/domain/tours/generated-tour');
  const viaLambda = [];
  t.mock.method(search, 'getGeneratedTour', async (query, options) => { viaLambda.push({ query, options }); return served(); });
  // lambda.js binds getGeneratedTour when it loads: load it fresh so it serves this test's search.
  delete require.cache[require.resolve('../../backend/lambda')];
  const { handler } = require('../../backend/lambda');
  const response = await handler({ ...event('192.0.2.31'), rawPath: '/api/generated-tour',
    queryStringParameters: { origin: 'Toronto', budget: '2600', poolShow: '4', recommendationContract: 'v56' } });
  const lambdaResult = JSON.parse(response.body);

  const viaRunner = [];
  const runnerResult = await serving.serveAdmitted({
    query: { origin: 'Toronto', budget: '2600', poolShow: '4', recommendationContract: 'v56' },
    admission: { audience: 'member', budget: { sends: 20 }, team: {} }, contract: true,
    getGeneratedTour: async (query, options) => { viaRunner.push({ query, options }); return served(); },
    issueEvidence: issue
  });
  // Without a balanced option the comfort/adventure roles are withheld; unsigned offers never appear.
  assert.deepEqual(lambdaResult.tours.map(x => x.portfolioRole), ['maximum-savings']);
  assert.deepEqual(runnerResult.tours, lambdaResult.tours);
  assert.deepEqual(runnerResult.publicV2, lambdaResult.publicV2);
  for (const key of ['pool', 'poolShow']) assert.equal(viaRunner[0].query[key], viaLambda[0].query[key]);
  for (const key of ['publicV2', 'plannerV2Mode', 'liveCheckMaxSends', 'plannerV2Team']) {
    assert.deepEqual(viaRunner[0].options[key], viaLambda[0].options[key], key);
  }
});

test('servingPolicy is the admission policy without the admission counters', () => {
  assert.ok(serving.servingPolicy(env));
  const { PUBLIC_V2_REQUESTS_PER_DAY, ...withoutDaily } = env;
  assert.ok(serving.servingPolicy(withoutDaily));
  assert.equal(serving.policy(withoutDaily), null);
  for (const bad of [{ FARE_MAP_VERIFICATION_BUDGET: '21' }, { NUITEE_QUOTA_ENABLED: '' }, { IGNAV_QUOTA_ENABLED: '' },
    { BOOKING_EVIDENCE_SIGNING_KEY: '' }]) assert.equal(serving.servingPolicy({ ...env, ...bad }), null);
});

test('the public V2 allocation expires: at most seven days ahead, otherwise off and served by V55', async () => {
  assert.equal(serving.enabled(env, now), true);
  assert.ok(serving.policy(env, now));
  for (const expiry of [undefined, '', 'soon', '2026-12-12', '2026-12-09T18:30:30Z', '2026-12-01T00:00:00Z',
    '2026-12-16T18:30:31Z', '2027-01-01T00:00:00Z']) {
    const bad = { ...env, PUBLIC_V2_ALLOCATION_EXPIRES_AT: expiry };
    assert.equal(serving.enabled(bad, now), false, String(expiry));
    assert.equal(serving.policy(bad, now), null, String(expiry));
    assert.equal((await serving.admit(event('192.0.2.40'), { env: bad, dynamo: store(), clock: () => now })).status, 503);
  }
  // Exactly seven days is allowed; one millisecond past the expiry is off.
  assert.equal(serving.enabled({ ...env, PUBLIC_V2_ALLOCATION_EXPIRES_AT: '2026-12-16T18:30:30Z' }, now), true);
  assert.equal(serving.enabled(env, Date.parse('2026-12-12T00:00:00Z')), false);
});

test('a full V2 allocation falls back to V55 but keeps rate limits, sign-in checks and fail-closed storage', async () => {
  const db = store();
  const small = { ...env, PUBLIC_V2_REQUESTS_PER_DAY: '2' };
  const options = { env: small, dynamo: db, clock: () => now, verify: async () => ({ sub: 'account-B' }) };
  const day = 'GVV2#daily|' + Date.parse('2026-12-09T00:00:00Z');
  const first = await Promise.all(['192.0.2.50', '192.0.2.51', '192.0.2.52'].map(ip => serving.admit(event(ip), options)));
  assert.deepEqual(first.map(r => r.fallback || 'v2').sort(), ['v2', 'v2', 'v55']);
  assert.ok(first.filter(r => !r.fallback).every(r => r.budget.sends === 20));
  assert.equal(db.counters.get(day), 2);
  // Network limit still applies to fallback searches: six a minute from one address, then 429.
  const sameAddress = [];
  for (let i = 0; i < 7; i++) sameAddress.push(await serving.admit(event('192.0.2.60'), options));
  assert.deepEqual(sameAddress.map(r => r.status), [200, 200, 200, 200, 200, 200, 429]);
  assert.ok(sameAddress.slice(0, 6).every(r => r.fallback === 'v55'));
  // Invalid sign-in is 401, never a guest or V55 downgrade; the account limit holds in fallback too.
  assert.equal((await serving.admit(event('192.0.2.70', 'bad'), { ...options, verify: async () => { throw new Error('bad'); } })).status, 401);
  const member = [];
  for (let i = 0; i < 5; i++) member.push(await serving.admit(event('192.0.2.' + (80 + i), 'valid'), options));
  assert.deepEqual(member.map(r => r.status), [200, 200, 200, 200, 429]);
  assert.ok(member.slice(0, 4).every(r => r.fallback === 'v55' && r.audience === 'member'));
  // Rejected and fallback searches never consume the allocation.
  assert.equal(db.counters.get(day), 2);
  // The next UTC day has a fresh allocation.
  const tomorrow = await serving.admit(event('192.0.2.90'), { ...options, clock: () => now + 86_400_000 });
  assert.equal(tomorrow.fallback, undefined);
  // Store failure is 503 (fail closed), not a silent fallback.
  const failing = { send: async command => {
    if (command.input.TransactItems[0].Update.Key.pk.S === 'GVV2#daily') throw new Error('store unavailable');
    return {};
  } };
  assert.equal((await serving.admit(event('192.0.2.91'), { ...options, dynamo: failing })).status, 503);
});

test('Function URL end to end: V2 while the allocation lasts, then V55 fallback; rate limits and expiry hold', async t => {
  enablePublic(t);
  const db = store();
  let clock = Date.now();
  const realAdmit = serving.admit;
  const admitEnv = { ...env, PUBLIC_V2_REQUESTS_PER_DAY: '2', PUBLIC_V2_ALLOCATION_EXPIRES_AT: process.env.PUBLIC_V2_ALLOCATION_EXPIRES_AT };
  let admitted = 0;
  t.mock.method(serving, 'admit', async ev => { admitted++; return realAdmit(ev, { env: admitEnv, dynamo: db, clock: () => clock }); });
  t.mock.method(require('../../backend/services/domain/pricing/booking-evidence'), 'issue', tour => tour?.offer ? 'offline-proof' : null);
  const search = require('../../backend/services/domain/tours/generated-tour');
  const calls = [];
  t.mock.method(search, 'getGeneratedTour', async (query, options) => {
    calls.push({ query, options });
    const tour = { offer: true, portfolioRole: 'balanced-experience' };
    return { poolMode: true, tour, tours: [tour, { portfolioRole: 'best-balance' }] };
  });
  delete require.cache[require.resolve('../../backend/lambda')];
  const { handler } = require('../../backend/lambda');
  const request = ip => handler({ ...event(ip), rawPath: '/api/generated-tour',
    queryStringParameters: { origin: 'Toronto', budget: '2600', pool: '1', poolShow: '4', recommendationContract: 'v56' } });
  const served = [];
  for (const ip of ['192.0.2.100', '192.0.2.101', '192.0.2.102', '192.0.2.103']) {
    const response = await request(ip);
    assert.equal(response.statusCode, 200);
    served.push(JSON.parse(response.body));
  }
  // The first two are public V2: forced guest pool size, V2 options, signed offers only.
  for (const i of [0, 1]) {
    assert.equal(served[i].publicV2.audience, 'guest');
    assert.equal(served[i].tours.length, 1);
    assert.equal(calls[i].query.poolShow, '1');
    assert.equal(calls[i].options.publicV2.audience, 'guest');
    assert.equal(calls[i].options.liveCheckMaxSends, 20);
  }
  // Then V55: the request as sent, no public V2 options, results not filtered by the V2 step.
  for (const i of [2, 3]) {
    assert.equal(served[i].publicV2, undefined);
    assert.deepEqual(served[i].publicV2Fallback, { lane: 'v55', reason: 'public-v2-daily-allocation-exhausted' });
    assert.equal(served[i].tours.length, 2);
    assert.equal(calls[i].query.poolShow, '4');
    assert.equal(calls[i].options.publicV2, undefined);
    assert.equal(calls[i].options.liveCheckMaxSends, undefined);
  }
  // Fallback is still rate limited per address.
  const burst = [];
  for (let i = 0; i < 7; i++) burst.push((await request('192.0.2.110')).statusCode);
  assert.deepEqual(burst, [200, 200, 200, 200, 200, 200, 429]);
  assert.equal(calls.length, 10);
  // After expiry: no admission at all, plain V55 as before activation.
  process.env.PUBLIC_V2_ALLOCATION_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
  const before = admitted;
  const expired = await request('192.0.2.120');
  assert.equal(expired.statusCode, 200);
  assert.equal(admitted, before);
  const body = JSON.parse(expired.body);
  assert.equal(body.publicV2, undefined);
  assert.equal(body.publicV2Fallback, undefined);
  assert.equal(calls.at(-1).options.publicV2, undefined);
});
