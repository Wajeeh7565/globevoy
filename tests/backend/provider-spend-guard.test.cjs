'use strict';
// GV-PROVIDER-SPEND-GUARD: the shared spending guard (providers/shared/provider-quota.js) used by Ignav and
// SerpApi. Offline only: a DynamoDB-like fake that holds rows for each transaction and cancels overlaps.
const test = require('node:test');
const assert = require('node:assert/strict');
const ignav = require('../../backend/services/providers/flights/ignav/ignav-quota');
const serpapi = require('../../backend/services/providers/flights/serpapi/serpapi-quota');
const { createSearchSpend, createSpendLedger } = require('../../backend/services/providers/shared/provider-quota');

const NOW = Date.parse('2027-02-02T09:30:00Z');
const IGNAV_ENV = {
  IGNAV_QUOTA_ENABLED: 'on', IGNAV_QUOTA_APPROVED: 'true', IGNAV_CONTROL_TABLE: 'quota-test', IGNAV_QUOTA_ACCOUNT: 'offline-account',
  IGNAV_QUOTA_PERIOD: 'monthly', IGNAV_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z', IGNAV_QUOTA_DAILY: '670', IGNAV_QUOTA_BILLING: '10000',
  IGNAV_QUOTA_FARE_UNITS: '1', IGNAV_QUOTA_LINK_UNITS: '1', IGNAV_QUOTA_WARN_PERCENT: '50,80,95'
};
const SERP_ENV = {
  SERPAPI_QUOTA_ENABLED: 'on', SERPAPI_QUOTA_APPROVED: 'true', SERPAPI_CONTROL_TABLE: 'quota-test', SERPAPI_QUOTA_ACCOUNT: 'offline-serp',
  SERPAPI_QUOTA_PERIOD: 'monthly', SERPAPI_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z', SERPAPI_QUOTA_DAILY: '30', SERPAPI_QUOTA_BILLING: '1000',
  SERPAPI_QUOTA_EXPLORE_UNITS: '1', SERPAPI_QUOTA_DEALS_UNITS: '1', SERPAPI_QUOTA_WARN_PERCENT: '80', SERPAPI_QUOTA_HOURLY: '30'
};

// Stop rows are keyed by pk; each holds the fingerprint it accepts. Counter rows hold `used`.
function store({ latencyMs = 3, stops = {} } = {}) {
  const rows = new Map(), held = new Set(), tokens = new Set();
  const db = { rows, stops, transactions: 0, conflicts: 0, forcedConflicts: 0,
    async send(command) {
      const name = command.constructor.name, input = command.input;
      const id = k => k.pk.S + '|' + k.sk.S;
      if (name === 'GetItemCommand') return { Item: rows.get(id(input.Key)) };
      db.transactions++;
      const items = input.TransactItems.map(t => t.ConditionCheck || t.Update), ids = items.map(t => id(t.Key));
      const reasons = ids.map(k => ({ Code: held.has(k) ? 'TransactionConflict' : 'None' }));
      if (db.forcedConflicts > 0) { db.forcedConflicts--; reasons[1] = { Code: 'TransactionConflict' }; }
      if (reasons.some(r => r.Code !== 'None')) { db.conflicts++;
        throw Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: reasons }); }
      ids.forEach(k => held.add(k));
      try {
        await new Promise(r => setTimeout(r, latencyMs));
        const stop = items[0];
        const failed = [db.stops[stop.Key.pk.S] !== stop.ExpressionAttributeValues[':config'].S,
          ...items.slice(1).map((u, i) => Number(rows.get(ids[i + 1])?.used.N || 0) > Number(u.ExpressionAttributeValues[':room'].N))];
        if (failed.some(Boolean)) throw Object.assign(new Error('condition'), { name: 'TransactionCanceledException',
          CancellationReasons: failed.map(b => ({ Code: b ? 'ConditionalCheckFailed' : 'None' })) });
        if (!tokens.has(input.ClientRequestToken)) {
          items.slice(1).forEach((u, i) => rows.set(ids[i + 1], { used: { N: String(Number(rows.get(ids[i + 1])?.used.N || 0) + Number(u.ExpressionAttributeValues[':units'].N)) } }));
          tokens.add(input.ClientRequestToken);
        }
        return {};
      } finally { ids.forEach(k => held.delete(k)); }
    } };
  return db;
}
const used = (db, pk, window) => Number([...db.rows].find(([k]) => k.startsWith(pk + '|') && k.includes(window))?.[1].used.N || 0);
const serpDb = (env = SERP_ENV, extra = {}) => store({ stops: { 'SERPAPISTOP#offline-serp': serpapi._internal.config(env).fingerprint }, ...extra });
const neverCalled = { send: () => { throw new Error('the store must not be used'); } };

test('Ignav: production configuration fingerprint is unchanged by the shared engine', () => {
  const production = { ...IGNAV_ENV, IGNAV_CONTROL_TABLE: 'globevoy-ignav-control-IgnavControlTable-DQQ451BZ2FPK',
    IGNAV_QUOTA_ACCOUNT: 'globevoy-ignav-production', IGNAV_QUOTA_PERIOD_START: '2026-12-01T00:00:00Z' };
  assert.equal(ignav._internal.config(production).fingerprint, 'b6a56fc76dbf2614277340e652e1dddca04f47e1b53a852d5374bd36a3f8b3fd');
  assert.equal(ignav._internal.config({ ...production, IGNAV_QUOTA_PURPOSE_CAPS: 'calendar:3500', IGNAV_QUOTA_KILL: 'off' }).fingerprint,
    'b6a56fc76dbf2614277340e652e1dddca04f47e1b53a852d5374bd36a3f8b3fd', 'purpose caps and the kill switch are not part of the fingerprint');
  assert.notEqual(ignav._internal.config({ ...production, IGNAV_QUOTA_HOURLY: '120' }).fingerprint,
    'b6a56fc76dbf2614277340e652e1dddca04f47e1b53a852d5374bd36a3f8b3fd', 'an hourly cap is a new limit and needs a new stop row');
});

test('malformed settings fail closed for both providers', async () => {
  for (const [q, env, reason] of [[ignav, { ...IGNAV_ENV, IGNAV_QUOTA_HOURLY: '-1' }, 'ignav-quota-unconfigured'],
    [serpapi, { ...SERP_ENV, SERPAPI_QUOTA_DEALS_UNITS: '' }, 'serpapi-quota-unconfigured'],
    [serpapi, { ...SERP_ENV, SERPAPI_QUOTA_PURPOSE_CAPS: 'booking-link:5' }, 'serpapi-quota-unconfigured']])
    assert.equal((await q.reserve(q === ignav ? 'fare' : 'explore', { env, quotaDynamo: neverCalled, quotaClock: () => NOW })).reason, reason);
  assert.equal((await serpapi.reserve('flights', { env: SERP_ENV, quotaDynamo: neverCalled })).reason, 'serpapi-quota-unconfigured');
});

test('disabled guard: Ignav allows without touching the store (unchanged); SerpApi refuses (fail-closed, GV-SERPAPI-V2)', async () => {
  assert.deepEqual(await ignav.reserve('fare', { env: {}, quotaDynamo: neverCalled }), { ok: true });
  assert.deepEqual(await serpapi.reserve('deals', { env: {}, quotaDynamo: neverCalled }), { ok: false, reason: 'serpapi-quota-not-enabled' });
  assert.deepEqual(await serpapi.reserve('explore', { env: { ...SERP_ENV, SERPAPI_QUOTA_ENABLED: 'off' }, quotaDynamo: neverCalled }), { ok: false, reason: 'serpapi-quota-not-enabled' });
});

test('SerpApi fail-closed: hourly and monthly billing limits are required; Ignav may still omit them', async () => {
  const { SERPAPI_QUOTA_HOURLY, ...noHourly } = SERP_ENV;
  for (const env of [noHourly, { ...SERP_ENV, SERPAPI_QUOTA_PERIOD: '30' }, { ...SERP_ENV, SERPAPI_QUOTA_APPROVED: 'false' }, { ...SERP_ENV, SERPAPI_CONTROL_TABLE: '' }])
    assert.deepEqual(await serpapi.reserve('explore', { env, quotaDynamo: neverCalled, quotaClock: () => NOW }), { ok: false, reason: 'serpapi-quota-unconfigured' });
  assert.ok(!('IGNAV_QUOTA_HOURLY' in IGNAV_ENV));
  const db = store({ stops: { 'IGNAVSTOP#offline-account': ignav._internal.config(IGNAV_ENV).fingerprint } });
  assert.equal((await ignav.reserve('fare', { env: IGNAV_ENV, quotaDynamo: db, quotaClock: () => NOW })).ok, true, 'Ignav without an hourly cap is unchanged');
  assert.equal((await serpapi.reserve('explore', { env: SERP_ENV, quotaDynamo: serpDb(), quotaClock: () => NOW })).ok, true, 'fully configured SerpApi reserves');
});

test('kill switch refuses at once, enabled or not, without the store', async () => {
  assert.deepEqual(await ignav.reserve('fare', { env: { ...IGNAV_ENV, IGNAV_QUOTA_KILL: 'on' }, quotaDynamo: neverCalled }), { ok: false, reason: 'ignav-quota-killed' });
  assert.deepEqual(await serpapi.reserve('explore', { env: { SERPAPI_QUOTA_KILL: 'ON ' }, quotaDynamo: neverCalled }), { ok: false, reason: 'serpapi-quota-killed' });
  assert.equal((await ignav.reserve('fare', { env: { SERPAPI_QUOTA_KILL: 'on' }, quotaDynamo: neverCalled })).ok, true, 'one provider\'s kill switch never stops another');
});

test('SerpApi: concurrent reservations are serialized and counted exactly; rows never touch Ignav rows', async () => {
  const db = serpDb();
  db.stops['IGNAVSTOP#offline-account'] = ignav._internal.config(IGNAV_ENV).fingerprint;
  const answers = await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => serpapi.reserve(i % 2 ? 'deals' : 'explore', { env: SERP_ENV, quotaDynamo: db, quotaClock: () => NOW })),
    ...Array.from({ length: 6 }, () => ignav.reserve('fare', { env: IGNAV_ENV, quotaDynamo: db, quotaClock: () => NOW }))]);
  assert.ok(answers.every(a => a.ok), JSON.stringify(answers));
  assert.equal(used(db, 'SERPAPI#offline-serp', 'daily#'), 6);
  assert.equal(used(db, 'SERPAPI#offline-serp', 'billing#'), 6);
  assert.equal(used(db, 'IGNAV#offline-account', 'daily#'), 6);
});

test('SerpApi: daily cap is exact under concurrency', async () => {
  const env = { ...SERP_ENV, SERPAPI_QUOTA_DAILY: '4' }, db = serpDb(env);
  const answers = await Promise.all(Array.from({ length: 7 }, () => serpapi.reserve('explore', { env, quotaDynamo: db, quotaClock: () => NOW })));
  assert.equal(answers.filter(a => a.ok).length, 4);
  assert.ok(answers.filter(a => !a.ok).every(a => a.reason === 'serpapi-quota-exhausted' && a.window === 'daily'));
});

test('hourly cap: enforced as its own window, in the fingerprint', async () => {
  const env = { ...SERP_ENV, SERPAPI_QUOTA_HOURLY: '3' }, db = serpDb(env);
  const answers = [];
  for (let i = 0; i < 5; i++) answers.push(await serpapi.reserve('explore', { env, quotaDynamo: db, quotaClock: () => NOW }));
  assert.deepEqual(answers.map(a => a.ok), [true, true, true, false, false]);
  assert.equal(answers[3].window, 'hourly');
  assert.equal(used(db, 'SERPAPI#offline-serp', 'hourly#2027-02-02T09:00'), 3);
  const later = await serpapi.reserve('explore', { env, quotaDynamo: db, quotaClock: () => NOW + 3600000 });
  assert.equal(later.ok, true, 'the next hour starts afresh');
  const stale = store({ stops: { 'SERPAPISTOP#offline-serp': serpapi._internal.config(SERP_ENV).fingerprint } });
  assert.equal((await serpapi.reserve('explore', { env, quotaDynamo: stale, quotaClock: () => NOW })).reason, 'serpapi-quota-stopped',
    'a stop row approved without the hourly cap refuses the new configuration');
});

test('hourly window boundary: a late acknowledgement in the next hour is refused', async () => {
  const env = { ...SERP_ENV, SERPAPI_QUOTA_HOURLY: '30' }, db = serpDb(env);
  let t = Date.parse('2027-02-02T09:59:59.990Z');
  const answer = await serpapi.reserve('explore', { env, quotaDynamo: db, quotaClock: () => (t += 20) - 20 });
  assert.equal(answer.reason, 'serpapi-quota-window-changed');
});

test('purpose caps: Surprise Me cannot use up the discovery allowance', async () => {
  const env = { ...SERP_ENV, SERPAPI_QUOTA_PURPOSE_CAPS: 'surprise:2' }, db = serpDb(env);
  const o = extra => ({ env, quotaDynamo: db, quotaClock: () => NOW, ...extra });
  const surprise = await Promise.all(Array.from({ length: 4 }, () => serpapi.reserve('deals', o({ quotaPurpose: 'surprise' }))));
  assert.deepEqual(surprise.map(a => a.ok).sort(), [false, false, true, true]);
  assert.ok(surprise.filter(a => !a.ok).every(a => a.reason === 'serpapi-quota-purpose-exhausted'));
  assert.equal((await serpapi.reserve('explore', o())).ok, true, 'discovery still has room');
  assert.equal(used(db, 'SERPAPI#offline-serp', 'billing#'), 3);
});

test('per-search caps: refused locally, released when the ledger refuses', async () => {
  const spend = createSearchSpend({ serpapi: 2, ignav: 1 });
  const env = { ...SERP_ENV, SERPAPI_QUOTA_DAILY: '1' }, db = serpDb(env);
  const o = { env, quotaDynamo: db, quotaClock: () => NOW, searchSpend: spend };
  assert.equal((await serpapi.reserve('explore', o)).ok, true);
  assert.equal((await serpapi.reserve('explore', o)).reason, 'serpapi-quota-exhausted');
  assert.equal(spend.used.serpapi, 1, 'a refused reservation gives its search allowance back');
  assert.equal((await serpapi.reserve('deals', { ...o, env: {} })).reason, 'serpapi-quota-not-enabled', 'a disabled SerpApi ledger refuses (fail-closed)');
  assert.equal(spend.used.serpapi, 1, 'a fail-closed refusal takes no search allowance');
  assert.equal(db.transactions, 2, 'the search cap is checked before the store');
  assert.equal((await ignav.reserve('fare', { env: {}, searchSpend: spend })).ok, true);
  assert.equal((await ignav.reserve('fare', { env: {}, searchSpend: spend })).reason, 'ignav-quota-search-cap');
});

test('attribution: units, estimated cost, purpose and refusal reasons per provider', async () => {
  const ledger = createSpendLedger(), db = serpDb();
  const o = extra => ({ env: { ...SERP_ENV, ...IGNAV_ENV, IGNAV_QUOTA_ENABLED: 'off' }, quotaDynamo: db, quotaClock: () => NOW, spendLedger: ledger, ...extra });
  await serpapi.reserve('explore', o());
  await serpapi.reserve('deals', o({ quotaPurpose: 'surprise' }));
  await serpapi.reserve('deals', o({ env: { SERPAPI_QUOTA_KILL: 'on' } }));
  await ignav.reserve('fare', o());
  await ignav.reserve('fare', o({ quotaPurpose: 'calendar' }));
  const s = ledger.summary();
  assert.deepEqual(s.serpapi, { reserved: 2, refused: 1, units: 2, estimatedCostMicroUsd: 30000,
    byPurpose: { discovery: 1, surprise: 1 }, byReason: { 'serpapi-quota-killed': 1 } });
  assert.deepEqual(s.ignav.byPurpose, { live: 1, calendar: 1 });
  assert.equal(s.ignav.estimatedCostMicroUsd, 4000);
  assert.ok(ledger.rows.every(r => Object.keys(r).sort().join() === 'audience,costMicroUsd,endpoint,ok,provider,purpose,reason,units'),
    'attribution rows carry operational fields only');
});

test('SerpApi: cross-instance conflicts retried; ambiguous commit counted once', async () => {
  const db = serpDb();
  db.forcedConflicts = 2;
  assert.equal((await serpapi.reserve('explore', { env: SERP_ENV, quotaDynamo: db, quotaClock: () => NOW })).ok, true);
  const send = db.send.bind(db);
  let first = true;
  db.send = async c => { const r = await send(c);
    if (first && c.constructor.name === 'TransactWriteItemsCommand') { first = false; throw Object.assign(new Error('ack lost'), { name: 'TimeoutError' }); }
    return r; };
  assert.equal((await serpapi.reserve('explore', { env: SERP_ENV, quotaDynamo: db, quotaClock: () => NOW })).ok, true);
  assert.equal(used(db, 'SERPAPI#offline-serp', 'daily#'), 2);
});
