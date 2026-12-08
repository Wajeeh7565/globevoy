'use strict';
// GV-V54 Phase 2 review fixes (PR #304): paid-request safety and raw-data retention for ops/schedules/collect-schedules.cjs.
// Offline: every network call is blocked and recorded; no key, no AWS call, no provider request. Fake key values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const adb = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const col = require('../../backend/services/domain/schedules/schedule-collector');
const cli = require('../../ops/schedules/collect-schedules.cjs');

// Any network attempt from the CLI under test is recorded and refused.
const netCalls = [];
globalThis.fetch = async u => { netCalls.push(String(u)); throw Object.assign(new Error('network blocked in tests'), { code: 'blocked' }); };
const FAKE_KEY = 'test-key-not-real-0000';
process.env.SCHEDULE_COLLECT = 'on';
process.env.ADB_API_KEY = FAKE_KEY;
delete process.env.SCHEDULE_COLLECT_KILL;

const HOUR = 3600000, DAY = 86400000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gv-sched-'));
const mainOf = () => { assert.equal(typeof cli.main, 'function', 'collect-schedules.cjs must export main(argv, deps)'); return cli.main; };
const runArgs = dir => ['--airports', 'YYZ:America/Toronto', '--from', '2027-01-12', '--to', '2027-01-12', '--run', '--approved-by', 'test',
  '--plan', 'test-plan', '--max-requests', '1', '--min-interval-ms', '0', '--ledger', path.join(dir, 'ledger.json'), '--captures-dir', path.join(dir, 'captures')];
const fast = { sleep: async () => {}, limiter: async () => {} };
const use2 = adb.usage({ unitsPerTier: { TIER_2: 2 }, usdPerUnit: 0.01 });
const empty = () => ({ status: 200, text: async () => JSON.stringify({ departures: [], arrivals: [] }) });
const quiet = { log: () => {}, err: () => {} };

// Toronto departure; dep/arr are UTC instants.
function flight(number, depUtc, arrUtc = '2027-01-13 06:00Z') {
  const local = new Date(Date.parse(depUtc.replace(' ', 'T')) - 5 * HOUR).toISOString().slice(0, 16).replace('T', ' ') + '-05:00';
  return { number, airline: { iata: number.slice(0, 2), name: 'x' }, codeshareStatus: 'IsOperator', isCargo: false, status: 'Expected',
    departure: { airport: { iata: 'YYZ', timeZone: 'America/Toronto', countryCode: 'CA' }, scheduledTime: { utc: depUtc, local } },
    arrival: { airport: { iata: 'LHR', timeZone: 'Europe/London', countryCode: 'GB' }, scheduledTime: { utc: arrUtc, local: arrUtc.replace('Z', '+00:00') } } };
}
function writeCapture(dir, name, { window, fetchedAt, retainUntil, flights = [] }) {
  fs.mkdirSync(dir, { recursive: true });
  const meta = { provider: 'aerodatabox', window, ...(fetchedAt !== undefined ? { fetchedAt } : {}), ...(retainUntil !== undefined ? { retainUntil } : {}) };
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ meta, response: { departures: flights, arrivals: [] } }));
}
const iso = ms => new Date(ms).toISOString();
const [AM, PM] = col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-01-12', toDate: '2027-01-12' });

// ---- 1. Durable API reservations -------------------------------------------------------------------------------------
test('reservation: the paid request is durably recorded (reserved + counted + saved) before it is sent', async () => {
  const saved = [];
  const store = { load: () => null, save: s => saved.push(JSON.parse(JSON.stringify(s))) };
  let atSend = null;
  await col.collect({ windows: [AM], adapter: adb, fetch: async () => { atSend = saved.at(-1) || null; return empty(); },
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(store), use: use2, ...fast });
  assert.ok(atSend, 'ledger must be saved before the request is sent');
  assert.equal(atSend.windows[AM.key]?.status, 'reserved');
  assert.equal(Object.values(atSend.months)[0].requests, 1, 'the request is counted before it is sent');
  assert.equal(saved.at(-1).windows[AM.key].status, 'empty');
});

test('reservation: a reserved-but-unfinished request is reported and never resent without an explicit release', async () => {
  const state = { schema: 'gv-schedule-ledger-v1', months: {}, windows: { [AM.key]: { status: 'reserved', reservedAt: '2026-12-01T00:00:00.000Z' } } };
  const store = col.memoryStore(state);
  const calls = [];
  const r = await col.collect({ windows: [AM, PM], adapter: adb, fetch: async u => { calls.push(u); return empty(); },
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(store), use: use2, ...fast });
  assert.equal(calls.length, 1, 'only the unreserved window is sent');
  assert.ok(!calls[0].includes('T00:00/'), 'the reserved AM window is not resent');
  assert.deepEqual(r.unresolvedReservations, [AM.key]);
  assert.equal(r.plan.reserved, 1);
  assert.equal(col.createLedger(store).window(AM.key).status, 'reserved');
  // The operator may release it explicitly (after checking the provider dashboard).
  const again = [];
  const r2 = await col.collect({ windows: [AM, PM], adapter: adb, fetch: async u => { again.push(u); return empty(); },
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(store), use: use2, releaseReserved: true, ...fast });
  assert.equal(again.length, 1);
  assert.deepEqual(r2.unresolvedReservations, []);
});

test('reservation: the ledger file is written atomically (temp file + rename, never in place)', () => {
  const { fileStore } = cli._internal;
  assert.equal(typeof fileStore, 'function');
  const dir = tmp(), file = path.join(dir, 'ledger.json');
  const store = fileStore(file);
  store.save({ a: 1 });
  const writes = [], renames = [];
  const w = fs.writeFileSync, r = fs.renameSync;
  fs.writeFileSync = function (f, ...rest) { writes.push(String(f)); return w.call(this, f, ...rest); };
  fs.renameSync = function (a, b) { renames.push([String(a), String(b)]); return r.call(this, a, b); };
  try { store.save({ a: 2 }); } finally { fs.writeFileSync = w; fs.renameSync = r; }
  assert.ok(!writes.includes(file), 'the ledger is never written in place');
  assert.equal(renames.length, 1);
  assert.equal(renames[0][1], file);
  assert.deepEqual(store.load(), { a: 2 });
  assert.deepEqual(fs.readdirSync(dir), ['ledger.json'], 'no temp file is left behind');
});

// ---- 2. Concurrency protection ---------------------------------------------------------------------------------------
test('lock: one collector at a time; a stale lock needs --break-stale-lock; a live lock is never broken', () => {
  const { acquireLock } = cli._internal;
  assert.equal(typeof acquireLock, 'function');
  const dir = tmp(), lock = path.join(dir, 'collector.lock');
  const release = acquireLock(lock);
  assert.throws(() => acquireLock(lock), /another collector/i);
  assert.throws(() => acquireLock(lock, { breakStale: true }), /another collector/i, 'a live process keeps its lock');
  release();
  assert.equal(fs.existsSync(lock), false);
  fs.writeFileSync(lock, JSON.stringify({ pid: 2147483646, hostname: os.hostname(), startedAt: new Date().toISOString() }));
  assert.throws(() => acquireLock(lock), /stale.*--break-stale-lock/i);
  const r2 = acquireLock(lock, { breakStale: true });
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).pid, process.pid);
  r2();
});

test('lock: --run refuses before any request while another collector holds the ledger lock', async () => {
  const main = mainOf();
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'ledger.json.lock'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString() }));
  netCalls.length = 0;
  await assert.rejects(main(runArgs(dir), quiet), /another collector/i);
  assert.equal(netCalls.length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'ledger.json.lock')), true, 'someone else\'s lock is left in place');
});

// ---- 3. Exact credential destination ---------------------------------------------------------------------------------
const BAD_DESTINATIONS = ['https://evil.example', 'https://aerodatabox.p.rapidapi.com.evil.example', 'https://evilaerodatabox.p.rapidapi.com',
  'https://other.p.rapidapi.com', 'http://aerodatabox.p.rapidapi.com', 'https://aerodatabox.p.rapidapi.com:8443',
  'https://user:pw@aerodatabox.p.rapidapi.com', 'https://evil.example/?h=aerodatabox.p.rapidapi.com', 'not a url'];

test('key destination: only https://aerodatabox.p.rapidapi.com exactly; suffix, substring, port, userinfo and http refused', async () => {
  const { assertKeyDestination } = cli._internal;
  assert.equal(typeof assertKeyDestination, 'function');
  assert.doesNotThrow(() => assertKeyDestination('https://aerodatabox.p.rapidapi.com'));
  assert.doesNotThrow(() => assertKeyDestination('https://aerodatabox.p.rapidapi.com/'));
  for (const bad of BAD_DESTINATIONS) assert.throws(() => assertKeyDestination(bad), /allowed/i, bad);
  const main = mainOf();
  netCalls.length = 0;
  for (const bad of BAD_DESTINATIONS) await assert.rejects(main([...runArgs(tmp()), '--base-url', bad], quiet), /allowed/i, bad);
  assert.equal(netCalls.length, 0, 'the key is never sent to a refused destination');
});

test('key destination: the secret host field is checked exactly too', async () => {
  const main = mainOf();
  netCalls.length = 0;
  for (const host of ['evil.rapidapi.com', 'aerodatabox.p.rapidapi.com.evil.example', 'x.api.market', 'api.aerodatabox.com']) {
    await assert.rejects(main([...runArgs(tmp()), '--secret', 'test/secret'], { ...quiet, getSecret: async () => JSON.stringify({ apiKey: FAKE_KEY, host }) }), /allowed/i, host);
  }
  assert.equal(netCalls.length, 0);
});

test('key destination: collect() itself refuses to attach key headers to a non-allowed URL', async () => {
  const calls = [];
  await assert.rejects(col.collect({ windows: [AM], adapter: adb, fetch: async u => { calls.push(u); return empty(); }, baseUrl: 'https://aerodatabox.p.rapidapi.com.evil.example',
    keyHeaders: { 'X-RapidAPI-Key': FAKE_KEY }, allowedHosts: ['aerodatabox.p.rapidapi.com'], env: { SCHEDULE_COLLECT: 'on' }, approved: true,
    ledger: col.createLedger(col.memoryStore()), use: use2, ...fast }), /allowed/i);
  assert.equal(calls.length, 0);
});

// ---- Secret material never reaches an error message ------------------------------------------------------------------
test('secret: a bare-string SecretString is refused with a fixed message that never echoes the secret', async () => {
  const { parseSecret, safeErrorMessage } = cli._internal;
  assert.equal(typeof parseSecret, 'function');
  const bare = 'fake-bare-secret-value-9f8e7d';
  // On this runtime JSON.parse itself may echo its input; the collector must not let that through.
  let nodeMessage = '';
  try { JSON.parse(bare); } catch (e) { nodeMessage = e.message; }
  assert.throws(() => parseSecret(bare), e => e.message === 'Secret is not JSON {apiKey, host}' && !String(e.stack).includes(bare) && e.cause === undefined);
  assert.throws(() => parseSecret('{"host":"aerodatabox.p.rapidapi.com"}'), /apiKey/);
  assert.deepEqual(parseSecret(JSON.stringify({ apiKey: FAKE_KEY, host: 'aerodatabox.p.rapidapi.com' })), { apiKey: FAKE_KEY, host: 'aerodatabox.p.rapidapi.com' });
  // The top-level handler prints our own messages but only the class/code of anything else (e.g. a parser error).
  assert.ok(!safeErrorMessage(new SyntaxError(nodeMessage || `Unexpected token, "${bare}" is not valid JSON`)).includes(bare));
  assert.ok(!safeErrorMessage(new Error(`boom ${bare}`)).includes(bare));
  const main = mainOf();
  netCalls.length = 0;
  await assert.rejects(main([...runArgs(tmp()), '--secret', 'test/secret'], { ...quiet, getSecret: async () => bare }),
    e => { assert.ok(!String(e.message).includes(bare) && !String(e.stack).includes(bare) && !safeErrorMessage(e).includes(bare)); assert.match(safeErrorMessage(e), /Secret is not JSON/); return true; });
  assert.equal(netCalls.length, 0);
});

// ---- 4. Retention on every path --------------------------------------------------------------------------------------
function seedRetention(dir) {
  const now = Date.now();
  writeCapture(dir, 'fresh.json', { window: AM, fetchedAt: iso(now - HOUR), retainUntil: iso(now - HOUR + 7 * DAY), flights: [flight('AC 1', '2027-01-12 13:00Z')] });
  writeCapture(dir, 'old-90-day-default.json', { window: PM, fetchedAt: iso(now - 10 * DAY), retainUntil: iso(now + 80 * DAY), flights: [flight('AC 868', '2027-01-12 23:00Z')] });
  writeCapture(dir, 'no-retain-until.json', { window: PM, fetchedAt: iso(now - HOUR) });
  writeCapture(dir, 'bad-fetched-at.json', { window: PM, fetchedAt: 'yesterday', retainUntil: iso(now + DAY) });
  fs.writeFileSync(path.join(dir, 'corrupt.json'), '{"meta":');
}

test('retention: --purge removes captures past fetchedAt+7d whatever retainUntil says, and any with missing/invalid dates', async () => {
  const main = mainOf();
  const dir = tmp(), caps = path.join(dir, 'captures');
  seedRetention(caps);
  const out = await main(['--purge', '--captures-dir', caps, '--ledger', path.join(dir, 'ledger.json')], quiet);
  assert.equal(out.purged, 4);
  assert.deepEqual(fs.readdirSync(caps), ['fresh.json']);
});

test('retention: derive, quality and a plan purge first and never read an expired capture', async () => {
  const main = mainOf();
  netCalls.length = 0;
  for (const mode of ['derive', 'quality', 'plan']) {
    const dir = tmp(), caps = path.join(dir, 'captures'), ledger = path.join(dir, 'ledger.json');
    seedRetention(caps);
    const args = mode === 'derive' ? ['--derive', path.join(dir, 'route-stats.json')] : mode === 'quality' ? ['--quality']
      : ['--airports', 'YYZ:America/Toronto', '--from', '2027-01-12', '--to', '2027-01-12'];
    const out = await main([...args, '--captures-dir', caps, '--ledger', ledger], quiet);
    assert.deepEqual(fs.readdirSync(caps), ['fresh.json'], mode);
    if (mode === 'quality') assert.equal(out.captures, 1);
    if (mode === 'derive') {
      const ds = JSON.parse(fs.readFileSync(path.join(dir, 'route-stats.json'), 'utf8'));
      assert.deepEqual(ds.coverage, [], 'the expired PM capture must not complete the day');
    }
  }
  assert.equal(netCalls.length, 0);
});

test('retention: an owner manifest fetched more than 7 days ago is refused for derive and quality', async () => {
  const main = mainOf();
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'am.json'), JSON.stringify({ departures: [flight('AC 1', '2027-01-12 13:00Z')], arrivals: [] }));
  const manifest = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ airport: 'YYZ', timeZone: 'America/Toronto', fetchedAt: iso(Date.now() - 8 * DAY),
    files: [{ file: 'am.json', fromLocal: '2027-01-12T00:00', toLocal: '2027-01-12T12:00' }] }));
  for (const mode of ['--derive', '--quality'])
    await assert.rejects(main([mode, ...(mode === '--derive' ? [path.join(dir, 'out.json')] : []), '--owner-manifest', manifest, '--captures-dir', path.join(dir, 'c')], quiet), /retention|expired/i);
});

// ---- 5. Overlapping windows ------------------------------------------------------------------------------------------
async function derive(caps) {
  const dir = path.dirname(caps), out = path.join(dir, 'route-stats.json');
  await mainOf()(['--derive', out, '--captures-dir', caps, '--ledger', path.join(dir, 'ledger.json')], quiet);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

test('overlap: duplicate or overlapping windows do not add up to a covered day', async () => {
  const now = Date.now(), fetchedAt = iso(now - HOUR), retainUntil = iso(now + 6 * DAY);
  let caps = path.join(tmp(), 'captures');
  writeCapture(caps, 'a.json', { window: AM, fetchedAt, retainUntil });
  writeCapture(caps, 'b.json', { window: AM, fetchedAt, retainUntil });
  assert.deepEqual((await derive(caps)).coverage, [], 'the same 12 h window twice is not a day');
  caps = path.join(tmp(), 'captures');
  const ow = (f, t) => col.ownerWindow({ airport: 'YYZ', timeZone: 'America/Toronto', fromLocal: f, toLocal: t });
  writeCapture(caps, 'a.json', { window: ow('2027-01-12T00:00', '2027-01-12T12:00'), fetchedAt, retainUntil });
  writeCapture(caps, 'b.json', { window: ow('2027-01-12T06:00', '2027-01-12T18:00'), fetchedAt, retainUntil });
  assert.deepEqual((await derive(caps)).coverage, [], '00-12 and 06-18 leave 18-24 uncovered');
  caps = path.join(tmp(), 'captures');
  writeCapture(caps, 'a.json', { window: ow('2027-01-12T00:00', '2027-01-12T12:00'), fetchedAt, retainUntil });
  writeCapture(caps, 'b.json', { window: ow('2027-01-12T18:00', '2027-01-13T06:00'), fetchedAt, retainUntil });
  assert.deepEqual((await derive(caps)).coverage, [], 'a window running into the next day only covers its own part of this day');
  // Still correct on clock-change days: the planner's windows cover the 23 h and 25 h days exactly.
  caps = path.join(tmp(), 'captures');
  const dst = col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-03-14', toDate: '2027-03-14' })
    .concat(col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-11-07', toDate: '2027-11-07' }));
  dst.forEach((w, i) => writeCapture(caps, `d${i}.json`, { window: w, fetchedAt, retainUntil }));
  assert.deepEqual((await derive(caps)).coverage.map(c => c.days), [['2027-03-14', '2027-11-07']]);
});

test('overlap: a flight re-timed between two overlapping captures is counted once (the later capture wins its window)', async () => {
  const now = Date.now(), retainUntil = iso(now + 6 * DAY);
  const caps = path.join(tmp(), 'captures');
  writeCapture(caps, 'am.json', { window: AM, fetchedAt: iso(now - 3 * HOUR), retainUntil });
  writeCapture(caps, 'pm-old.json', { window: PM, fetchedAt: iso(now - 3 * HOUR), retainUntil, flights: [flight('AC 868', '2027-01-12 23:00Z')] });
  writeCapture(caps, 'pm-new.json', { window: PM, fetchedAt: iso(now - HOUR), retainUntil, flights: [flight('AC 868', '2027-01-12 23:10Z', '2027-01-13 06:10Z')] });
  const ds = await derive(caps);
  const r = ds.routes.find(x => x.from === 'YYZ' && x.to === 'LHR');
  assert.equal(r.operationsInCoveredDays, 1);
  assert.deepEqual(r.departuresLocal, ['18:10']);
});

// ---- 6. GV-V54-RC2 raw packet retention (Codex 8-day probe) ---------------------------------------------------------
test('retention: --packet raw export is disabled and --purge deletes pre-existing expired gv-adb-offline-v1 raw packet copies', async () => {
  const main = mainOf();
  const dir = tmp(), caps = path.join(dir, 'captures'), ledger = path.join(dir, 'ledger.json');
  const t0 = Date.parse('2026-12-08T12:00:00Z');
  writeCapture(caps, 'fresh.json', { window: AM, fetchedAt: iso(t0), retainUntil: iso(t0 + 7 * DAY), flights: [flight('AC 1', '2027-01-12 13:00Z')] });
  // Exporting a raw packet is refused so new raw copies cannot escape retention.
  await assert.rejects(
    main(['--packet', path.join(dir, 'owner-packet.json'), '--captures-dir', caps, '--ledger', ledger], { ...quiet, now: () => t0 }),
    /disabled|retention/i
  );
  // A pre-existing raw packet copy (e.g. from an earlier tool) is purged alongside captures once > 7 days old.
  const stalePacket = path.join(dir, 'owner-packet.json');
  fs.writeFileSync(stalePacket, JSON.stringify({
    schema: 'gv-adb-offline-v1',
    asOf: iso(t0),
    captures: [{ airport: 'YYZ', fetchedAt: iso(t0), response: { departures: [], arrivals: [] } }]
  }));
  // Still within 7 days: neither capture nor packet is expired yet.
  const mid = await main(['--purge', '--captures-dir', caps, '--ledger', ledger], { ...quiet, now: () => t0 + 3 * DAY });
  assert.equal(mid.purged, 0);
  assert.equal(fs.existsSync(stalePacket), true);
  // Advance clock 8 days: both source capture AND raw packet copy are deleted.
  const after8d = await main(['--purge', '--captures-dir', caps, '--ledger', ledger], { ...quiet, now: () => t0 + 8 * DAY });
  assert.equal(after8d.purgedCaptures, 1);
  assert.equal(after8d.purgedPackets, 1);
  assert.equal(after8d.purged, 2);
  assert.equal(fs.existsSync(path.join(caps, 'fresh.json')), false);
  assert.equal(fs.existsSync(stalePacket), false, 'raw packet copy cannot outlive 7-day retention');
});
