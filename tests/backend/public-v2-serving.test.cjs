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
  PUBLIC_V2_SERVING: 'on', PUBLIC_V2_REQUESTS_PER_DAY: '50',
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
  const exhausted = await serving.admit(event('192.0.2.201'), { ...options, env: { ...env, PUBLIC_V2_REQUESTS_PER_DAY: '1' } });
  assert.equal(exhausted.status, 429);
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
  const current = process.env.PUBLIC_V2_SERVING;
  process.env.PUBLIC_V2_SERVING = 'on';
  t.after(() => {
    if (current === undefined) delete process.env.PUBLIC_V2_SERVING;
    else process.env.PUBLIC_V2_SERVING = current;
  });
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
  const current = process.env.PUBLIC_V2_SERVING;
  process.env.PUBLIC_V2_SERVING = 'on';
  t.after(() => {
    if (current === undefined) delete process.env.PUBLIC_V2_SERVING;
    else process.env.PUBLIC_V2_SERVING = current;
  });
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
