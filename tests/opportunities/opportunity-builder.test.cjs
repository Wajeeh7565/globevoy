'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../../backend/services/domain/opportunities/verification-failure-scope');
const N = require('../../backend/services/domain/opportunities/opportunity-inputs');
const B = require('../../backend/services/domain/opportunities/opportunity-builder');
const S = require('../../backend/services/domain/opportunities/opportunity-catalogue-store');
const store = require('../../backend/services/domain/fare-map/fare-map-store');

const DAY = 86400000, now = Date.parse('2027-01-01T00:00:00Z');

test('failed checks are excluded temporarily by reason, never for our own limits', () => {
  assert.equal(F.scopeOf('ok'), null);
  assert.equal(F.scopeOf('verification-provider-budget'), 'transient');
  assert.equal(F.scopeOf('stopped-live-check-time-limit'), 'transient');
  assert.equal(F.scopeOf('provider-unavailable'), 'transient');
  assert.equal(F.scopeOf('fare-map-live-total-exceeds-protected-budget'), 'price');
  assert.equal(F.scopeOf('fare-map-confirmed-flights-exceed-protected-budget'), 'price');
  assert.equal(F.scopeOf('fare-map-hotels-not-all-live'), 'availability');
  assert.equal(F.scopeOf('fare-map-final-business-or-date-guard'), 'schedule');
  assert.equal(F.scopeOf('something-new'), 'transient');
  const out = F.failedRoutes(new Map([['a>b', 'ok'], ['c>d', 'verification-deadline'], ['e>f', 'fare-map-live-total-exceeds-protected-budget'], ['g>h', 'fare-map-live-arrival-or-stay-conflict']]));
  assert.deepEqual(out, [{ route: 'e>f', scope: 'price', retryAfterMs: 30 * 60000 }, { route: 'g>h', scope: 'schedule', retryAfterMs: 6 * 3600000 }]);
});

// Fake DynamoDB: F# partitions, D# rows and META#job; records every command.
function fakeDynamo({ pass = { completedAt: new Date(now - 3600000).toISOString() } } = {}) {
  const sent = [], ttl = String(Math.floor(now / 1000) + 30 * 86400), obs = new Date(now - 3600000).toISOString();
  const fare = (o, d, date, usd) => ({ pk: { S: `F#${o}#${date.slice(0, 7)}` }, sk: { S: d }, priceUsd: { N: String(usd) }, departureDate: { S: date }, observedAt: { S: obs }, source: { S: 'travelpayouts-cached' }, ttl: { N: ttl } });
  const F_ = { 'F#YTO#2027-01': [fare('YTO', 'LIS', '2027-01-20', 300)], 'F#LIS#2027-01': [fare('LIS', 'MAD', '2027-01-24', 40)], 'F#MAD#2027-01': [fare('MAD', 'YTO', '2027-01-28', 300)] };
  return { sent, async send(cmd) {
    sent.push(cmd);
    const i = cmd.input || {};
    if (cmd.constructor.name === 'GetItemCommand' && i.Key?.pk?.S === 'META#job' && i.Key?.sk?.S === 'full-pass-worldwide') return pass ? { Item: { state: { S: JSON.stringify(pass) } } } : {};
    if (cmd.constructor.name === 'QueryCommand') { const pk = i.ExpressionAttributeValues[':pk'].S; return { Items: (F_[pk] || []), ConsumedCapacity: { CapacityUnits: 0.5 } }; }
    throw new Error('unexpected ' + cmd.constructor.name);
  } };
}

test('expansion is read-only, follows reachable destinations and respects its limits', async () => {
  const db = fakeDynamo(), env = { FARE_MAP_TABLE: 'globevoy-fare-map' };
  const snap = await N.expandSnapshot({ dynamo: db, env, now, seeds: ['YTO'], limits: { months: 1 } });
  assert.deepEqual(Object.keys(snap.partitions).sort(), ['LIS|2027-01', 'MAD|2027-01', 'YTO|2027-01']);
  assert.equal(snap.coverage.complete, true);
  assert.equal(snap.coverage.codesRead, 3);
  assert.ok(db.sent.every(c => N.READ_ONLY.has(c.constructor.name)));
  // A write is refused before it reaches DynamoDB.
  const ro = N._internal.readOnlyClient(db, { calls: 0, rcu: 0, pace: async () => {} });
  await assert.rejects(ro.send(store._internal.cmd('PutItemCommand', { TableName: 't', Item: {} })), /refused PutItemCommand/);
  // Call limit: stops, reports partial coverage.
  const small = await N.expandSnapshot({ dynamo: fakeDynamo(), env, now, seeds: ['YTO'], limits: { months: 1, maxCalls: 2 } });
  assert.equal(small.coverage.complete, false);
  assert.equal(small.usage.limitHit, 'max-calls');
  const plan = N.planExpansion({ codes: 1000 });
  assert.ok(plan.calls > 0 && plan.estimatedUsd < 1);
});

test('builder runs only after a newer successful collector pass', async () => {
  const env = { FARE_MAP_TABLE: 'globevoy-fare-map' };
  const mem = S.memoryBackend(), catalogues = S.catalogueStore(mem);
  const deps = (pass) => ({ dynamo: fakeDynamo({ pass }), backend: mem, catalogues, env, now, priceIndexLoader: async () => new Map(), limits: { expansion: { months: 1 }, generation: { minFirstLegs: 1, maxOrigins: 2 } } });
  assert.equal((await B.runBuild(deps(null))).reason, 'collector-pass-not-complete');
  assert.equal((await B.runBuild(deps({ startedAt: new Date(now - 3600000).toISOString(), completedAt: null, index: 2123, tasksTotal: 27053 }))).reason, 'collector-pass-running');
  assert.equal((await B.runBuild(deps({ completedAt: null }))).reason, 'collector-pass-not-complete');
  assert.equal((await B.runBuild(deps({ completedAt: new Date(now).toISOString(), lastError: 'x' }))).reason, 'collector-pass-not-complete');
  const first = await B.runBuild(deps({ completedAt: new Date(now - 3600000).toISOString() }));
  assert.equal(first.built, true);
  assert.equal(first.expansion.coverage.complete, true);
  assert.ok(mem.objects.has('opportunities/_builder/LAST.json'));
  assert.equal((await B.runBuild(deps({ completedAt: new Date(now - 3600000).toISOString() }))).reason, 'catalogues-current');
  assert.equal((await B.runBuild(deps({ completedAt: new Date(now - 1000).toISOString() }))).built, true);
});

test('opportunity sources contain no hardcoded airport, city or route codes', () => {
  const fs = require('fs'), path = require('path'), dir = path.join(__dirname, '../../backend/services/domain/opportunities');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    assert.equal((code.match(/['"`][A-Z]{3}['"`]/g) || []).length, 0, f + ' has a quoted 3-letter code');
    assert.ok(!/[A-Z]{3}>[A-Z]{3}/.test(code), f + ' has a literal route');
  }
});

test('shared verification budget setting', () => {
  const { verificationBudget } = require('../../backend/services/domain/live-fares/verification-session');
  assert.equal(verificationBudget({}), null);
  assert.deepEqual(verificationBudget({ FARE_MAP_VERIFICATION_BUDGET: '20' }), { sends: 20, deadlineMs: null });
  assert.deepEqual(verificationBudget({ FARE_MAP_VERIFICATION_BUDGET: '24/12000' }), { sends: 24, deadlineMs: 12000 });
  for (const bad of ['3', '61', '20/1000', '20/40000', 'on', '20x']) assert.equal(verificationBudget({ FARE_MAP_VERIFICATION_BUDGET: bad }), null, bad);
});
