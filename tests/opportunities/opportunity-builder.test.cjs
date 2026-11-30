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

test('hotel supplier errors are transient; only inventory outcomes keep the availability scope', () => {
  const r = (cats) => ({ reason: 'fare-map-hotels-not-all-live', verification: { attempt: { stayRateFailures: cats.map((category, stop) => ({ stop, category })) } } });
  assert.equal(F.scopeOf(F.routeReason(r(['rate-limited']))), 'transient');
  assert.equal(F.scopeOf(F.routeReason(r(['inventory-unavailable', 'authentication-failed']))), 'transient');
  assert.equal(F.scopeOf(F.routeReason(r(['inventory-unavailable']))), 'availability');
  assert.equal(F.scopeOf(F.routeReason(r([]))), 'availability');
  assert.equal(F.routeReason({ reason: 'fare-map-live-total-exceeds-protected-budget', verification: { attempt: { stayRateFailures: [{ category: 'rate-limited' }] } } }), 'fare-map-live-total-exceeds-protected-budget');
  assert.equal(F.routeReason(undefined), 'ok');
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

test('supervised during-pass build: temporary prefix and retention cap only, never marks a pass built', async () => {
  const running = { startedAt: new Date(now - 3600000).toISOString(), completedAt: null, index: 2123, tasksTotal: 27053 };
  const mem = S.memoryBackend();
  const deps = (env, prefix) => ({ dynamo: fakeDynamo({ pass: running }), backend: mem, catalogues: S.catalogueStore(mem, { prefix }), prefix, env: { FARE_MAP_TABLE: 'globevoy-fare-map', ...env },
    now, duringPass: true, force: true, priceIndexLoader: async () => new Map(), limits: { expansion: { months: 1 }, generation: { minFirstLegs: 1, maxOrigins: 2 } } });
  assert.equal((await B.runBuild(deps({}, 'opportunities-firstrun'))).reason, 'during-pass-needs-temporary-prefix-and-retention-cap');
  assert.equal((await B.runBuild(deps({ FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS: '24' }, 'opportunities'))).reason, 'during-pass-needs-temporary-prefix-and-retention-cap');
  const r = await B.runBuild(deps({ FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS: '24' }, 'opportunities-firstrun'));
  assert.equal(r.built, true);
  assert.equal(r.collectorCompletedAt, null);
  assert.equal(r.duringPass.progress, '2123/27053');
  assert.ok(![...mem.objects.keys()].some(k => k.endsWith('_builder/LAST.json')));
  assert.ok(![...mem.objects.keys()].some(k => k.startsWith('opportunities/')));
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

test('fare retention cap: expired fares never enter a catalogue, also on rebuild; catalogue expiry follows its fares', async () => {
  const E = require('../../backend/services/domain/opportunities/opportunity-engine');
  const G = require('../../backend/services/domain/opportunities/opportunity-generator');
  const fresh = S.retentionFreshness({ FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS: '24' });
  assert.equal(fresh.monthlyMaxAgeMs, DAY); assert.equal(fresh.dailyMaxAgeMs, DAY);
  assert.deepEqual(S.retentionFreshness({}), {});
  const iso = d => new Date(now + d * DAY).toISOString().slice(0, 10);
  const row = (o, d, day, obsAgoH) => ({ origin: o, destination: d, departureDate: iso(day), priceUsd: 100, source: 'travelpayouts-cached', observedAt: new Date(now - obsAgoH * 3600000).toISOString() });
  const fares = o => [row(o, 'LIS', 20, 12), row('LIS', 'MAD', 24, 12), row('MAD', o, 28, 12)];
  const build = async (at, f) => { const mem = S.memoryBackend(), cat = S.catalogueStore(mem); const r = await G.generate({ fares: f, priceIndex: new Map(), catalogues: cat, now: at, limits: { minFirstLegs: 1, maxOrigins: 1 }, origins: ['YTO'], freshness: fresh }); return { r, cat }; };
  const a = await build(now, fares('YTO'));
  assert.equal(a.r.built.length, 1);
  const loaded = await a.cat.load('YTO', { now });
  // Catalogue expiry = oldest leg's observedAt + 24 h = now + 12 h (not the 3-day default).
  assert.equal(Date.parse(loaded.manifest.expiresAt), now + 12 * 3600000);
  assert.equal((await a.cat.load('YTO', { now: now + 13 * 3600000 })).expired, true);
  // Rebuilt 13 h later from the SAME rows: they are past 24 h, so nothing is built.
  const b = await build(now + 13 * 3600000, fares('YTO'));
  assert.equal(b.r.built.length, 0);
  assert.ok(b.r.skipped.some(s => s.reason === 'too-few-fresh-first-legs' || s.reason === 'no-opportunities'));
  assert.ok(E.buildLegIndex(fares('YTO'), { now: now + 13 * 3600000, maxAgeMs: DAY, dailyMaxAgeMs: DAY }).legs === 0);
});

test('dry run reads while a pass runs, persists nothing and reports aggregates only', async () => {
  const env = { FARE_MAP_TABLE: 'globevoy-fare-map' };
  const mem = S.memoryBackend(), catalogues = S.catalogueStore(mem);
  const r = await B.runBuild({ dryRun: true, dynamo: fakeDynamo({ pass: { startedAt: new Date(now - 3600000).toISOString(), completedAt: null, index: 5, tasksTotal: 10 } }), backend: mem, catalogues, env, now,
    priceIndexLoader: async () => new Map(), limits: { expansion: { months: 1 }, generation: { minFirstLegs: 1 } }, focus: ['YTO'] });
  assert.equal(r.dryRun, true); assert.equal(r.collectorPassRunning, true); assert.equal(r.persisted, 'nothing');
  const v = r.variants['freshness-rules'];
  assert.equal(v.worldwide.built >= 1, true);
  assert.ok(Array.isArray(v.focus.YTO) && v.focus.YTO.length === 18);
  assert.ok(r.inputs.fareRows > 0 && r.inputs.within24h > 0);
  const two = await B.runBuild({ dryRun: true, dynamo: fakeDynamo(), backend: mem, catalogues, env, now, priceIndexLoader: async () => new Map(), limits: { expansion: { months: 1 }, generation: { minFirstLegs: 1 } }, focus: ['YTO'],
    retentionVariants: [{ label: '24h', freshness: S.retentionFreshness({ FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS: '24' }) }, { label: 'freshness-rules', freshness: {} }] });
  assert.equal(two.variants['24h'].worldwide.built >= 1, true);
  assert.deepEqual(Object.keys(two.variants), ['24h', 'freshness-rules'], 'one bounded read, evaluated under each retention cap');
  assert.ok(![...mem.objects.keys()].some(k => k.includes('_builder')), 'no builder state written');
  const text = JSON.stringify(r);
  assert.ok(!/"priceUsd"|"observedAt"/.test(text), 'aggregates only, no fare values');
});
