'use strict';
// GV-REC-V2-V49 task D: schedule collection layer and AeroDataBox adapter. Offline: every provider reply is mocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const adb = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const norm = require('../../backend/services/domain/schedules/schedule-normalize');
const col = require('../../backend/services/domain/schedules/schedule-collector');

const YYZ = { code: 'YYZ', timeZone: 'America/Toronto' };
const ap = (iata, timeZone, countryCode) => ({ iata, icao: null, name: iata, timeZone, countryCode });
function flight({ number, airline = 'AC', to = 'LHR', toZone = 'Europe/London', country = 'GB', dep = '2027-01-12 23:00Z', depLocal = '2027-01-12 18:00-05:00', arr = '2027-01-13 06:00Z', arrLocal = '2027-01-13 06:00+00:00', status = 'IsOperator', cargo = false, updated = '2026-12-01 10:00Z' }) {
  return { number, airline: { iata: airline, name: airline }, codeshareStatus: status, isCargo: cargo, status: 'Expected', lastUpdatedUtc: updated,
    departure: { airport: ap('YYZ', 'America/Toronto', 'CA'), scheduledTime: { utc: dep, local: depLocal } },
    arrival: { airport: to ? ap(to, toZone, country) : {}, scheduledTime: arr ? { utc: arr, local: arrLocal } : {} } };
}
const sample = () => ({ departures: [
  flight({ number: 'AC 868' }),
  flight({ number: 'LH 6799', airline: 'LH', status: 'IsCodeshared' }),
  flight({ number: 'UA 8045', airline: 'UA', status: 'Unknown' }),
  flight({ number: 'WS 2', airline: 'WS', to: 'LGW', depLocal: '2027-01-12 19:00-05:00', dep: '2027-01-13 00:00Z', arr: '2027-01-13 07:00Z', arrLocal: '2027-01-13 07:00+00:00', status: 'Unknown' }),
  flight({ number: 'AC 100', to: 'YVR', toZone: 'America/Vancouver', country: 'CA', dep: '2027-01-12 13:00Z', depLocal: '2027-01-12 08:00-05:00', arr: '2027-01-12 18:10Z', arrLocal: '2027-01-12 10:10-08:00' }),
  flight({ number: 'TS 1', airline: 'TS', to: null, arr: null }),
  flight({ number: 'XX 9', airline: 'XX', to: 'CUN', toZone: 'Mars/Base', country: 'MX' }),
  flight({ number: 'FX 1', airline: 'FX', cargo: true })
], arrivals: [] });
const okFetch = (body = sample(), calls = []) => async url => { calls.push(url); return { status: 200, text: async () => JSON.stringify(body) }; };
const use2 = adb.usage({ unitsPerTier: { TIER_2: 2 }, usdPerUnit: 0.01 });
const fast = { sleep: async () => {}, limiter: async () => {} };

test('adapter: absolute-date airport-wide FIDS URL, both directions, at most 12 h, https only', () => {
  const url = adb.fidsUrl({ airport: 'YYZ', fromLocal: '2027-01-12T00:00', toLocal: '2027-01-12T11:59' });
  assert.match(url, /^https:\/\/aerodatabox\.p\.rapidapi\.com\/flights\/airports\/iata\/YYZ\/2027-01-12T00:00\/2027-01-12T11:59\?/);
  for (const p of ['withLeg=true', 'direction=Both', 'withCodeshared=true', 'withCargo=false', 'withPrivate=false']) assert.ok(url.includes(p), p);
  assert.throws(() => adb.fidsUrl({ airport: 'YYZ', fromLocal: '2027-01-12T00:00', toLocal: '2027-01-12T12:01' }), /window-over-12-hours/);
  assert.throws(() => adb.fidsUrl({ airport: 'YYZ', fromLocal: '2027-01-12T00:00', toLocal: '2027-01-12T06:00', baseUrl: 'http://x' }), /https-required/);
  assert.deepEqual(adb.usage({}), { requests: 1, units: null, usd: null, tier: 'TIER_2' });
  assert.deepEqual(use2, { requests: 1, units: 2, usd: 0.02, tier: 'TIER_2' });
});

test('windows: 12 h local windows, half-open UTC bounds, DST days split so no window exceeds 12 h', () => {
  const w = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-18' });
  assert.equal(w.length, 14);
  assert.deepEqual([w[0].fromLocal, w[0].toLocal, w[0].windowStartUtc, w[0].windowEndUtc], ['2027-01-12T00:00', '2027-01-12T11:59', '2027-01-12T05:00:00.000Z', '2027-01-12T17:00:00.000Z']);
  const fallBack = col.planWindows({ airports: [YYZ], fromDate: '2026-11-01', toDate: '2026-11-01' });
  assert.equal(fallBack.length, 3);
  assert.ok(fallBack.every(x => (Date.parse(x.windowEndUtc) - Date.parse(x.windowStartUtc)) / 3600000 <= 12));
  assert.equal(fallBack[0].windowStartUtc, '2026-11-01T04:00:00.000Z');
  assert.equal(fallBack.at(-1).windowEndUtc, '2026-11-02T05:00:00.000Z');
  assert.throws(() => col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'Toronto' }], fromDate: '2027-01-12', toDate: '2027-01-12' }), /IANA/);
});

test('normalise: UTC truth, local discrepancies flagged, missing arrival kept, carrier roles, codeshare-aware operations', () => {
  const moves = adb.movementsFromResponse(sample(), { airport: 'YYZ', airportTimeZone: 'America/Toronto' });
  const { records, operations, stats } = norm.buildDataset([...moves, ...moves]);
  assert.equal(stats.cargoExcluded, 2);
  assert.equal(stats.exactDuplicateKeys, 6);
  assert.equal(stats.records, 7 + 1); // 7 passenger records, plus the second copy of the incomplete record (no key to match)
  assert.equal(stats.missingArrival, 2);
  assert.equal(stats.timezoneProblems, 1);
  assert.equal(stats.implausibleDuration, 0);
  // YVR given as 10:10-08:00 for 18:10Z: consistent. A wrong provider local time is flagged:
  const bad = adb.movementsFromResponse({ departures: [flight({ number: 'AC 101', depLocal: '2027-01-12 17:00-05:00' })] }, { airport: 'YYZ' });
  assert.deepEqual(norm.normalizeMovement(bad[0]).flags, ['departure-local-wall-mismatch']);
  const short = adb.movementsFromResponse({ departures: [flight({ number: 'AC 1', arr: '2027-01-12 23:05Z', arrLocal: '2027-01-12 23:05+00:00' })] }, { airport: 'YYZ' });
  assert.ok(norm.normalizeMovement(short[0]).flags.includes('implausible-duration'));
  assert.equal(stats.explicitOperator, 5); // AC 868, AC 100, XX 9 and both copies of the incomplete TS 1
  assert.equal(stats.marketing, 1);
  assert.equal(stats.unknownCodeshare, 2); // UA 8045 and WS 2
  const lhr = operations.filter(o => o.to === 'LHR');
  assert.equal(lhr.length, 1, 'AC 868 operated, LH and UA listings are the same operation');
  assert.equal(lhr[0].operator, 'AC');
  assert.equal(lhr[0].listings.length, 3);
  const lgw = operations.find(o => o.to === 'LGW');
  assert.equal(lgw.operatorResolved, false);
  assert.equal(records.find(r => r.number === 'AC868').departureLocal, '2027-01-12T18:00');
  assert.equal(records.find(r => r.number === 'AC868').providerDepartureLocal, '2027-01-12 18:00-05:00');
  assert.equal(stats.connectedAirports, 4);
  assert.equal(stats.countries, 3);
});

test('collection is a dry run unless SCHEDULE_COLLECT=on and the caller approved it', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-18' });
  const calls = [];
  for (const [env, approved, reason] of [[{}, true, 'collection-off'], [{ SCHEDULE_COLLECT: 'on' }, false, 'not-approved']]) {
    const r = await col.collect({ windows, adapter: adb, fetch: okFetch(undefined, calls), env, approved, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
    assert.equal(r.dryRun, true); assert.equal(r.reason, reason);
    assert.deepEqual([r.plan.requests, r.plan.units, r.plan.usd], [14, 28, 0.28]);
  }
  assert.equal(calls.length, 0);
});

test('kill switch and caps stop before a send; an unknown price cannot pass a money cap', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-13' });
  const env = { SCHEDULE_COLLECT: 'on' };
  let calls = [];
  let r = await col.collect({ windows, adapter: adb, fetch: okFetch(undefined, calls), env: { ...env, SCHEDULE_COLLECT_KILL: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
  assert.equal(calls.length, 0); assert.equal(r.stoppedBy, 'kill-switch'); assert.equal(r.skipped, 4);
  const ledger = col.createLedger(col.memoryStore());
  r = await col.collect({ windows, adapter: adb, fetch: okFetch(undefined, calls), env, approved: true, ledger, use: use2, caps: { maxRequests: 3 }, ...fast });
  assert.equal(calls.length, 3); assert.equal(r.stoppedBy, 'request-cap'); assert.equal(r.coverage.complete, 1); assert.equal(r.coverage.partial, 1);
  assert.deepEqual(ledger.totals(Date.now()), { requests: 3, units: 6, usd: 0.06, unitsUnknown: 0 });
  calls = [];
  r = await col.collect({ windows, adapter: adb, fetch: okFetch(undefined, calls), env, approved: true, ledger: col.createLedger(col.memoryStore()), use: adb.usage({ unitsPerTier: { TIER_2: 2 } }), caps: { maxUsd: 1 }, ...fast });
  assert.equal(calls.length, 0); assert.equal(r.stoppedBy, 'price-unknown');
});

test('bounded retries for 429/5xx only, each retry counted; other errors fail without retry', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-12' });
  const seq = [429, 200, 503, 503, 503];
  const fetch = async () => { const s = seq.shift(); return { status: s, text: async () => JSON.stringify(sample()) }; };
  const ledger = col.createLedger(col.memoryStore());
  const r = await col.collect({ windows, adapter: adb, fetch, env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger, use: use2, maxRetries: 2, ...fast });
  assert.deepEqual([r.sent, r.retries, r.ok, r.failed], [5, 3, 1, 1]);
  assert.equal(ledger.totals(Date.now()).requests, 5);
  assert.equal(ledger.window(windows[1].key).reason, 'http-503');
  const r404 = await col.collect({ windows: windows.slice(0, 1), adapter: adb, fetch: async () => ({ status: 404, text: async () => '' }), env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
  assert.deepEqual([r404.sent, r404.retries, r404.failed], [1, 0, 1]);
});

test('resumable: windows already collected are never requested again; an empty window is coverage, not absence', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-12' });
  const store = col.memoryStore();
  let calls = [];
  await col.collect({ windows, adapter: adb, fetch: async u => { calls.push(u); return calls.length === 1 ? { status: 204, text: async () => '' } : { status: 200, text: async () => JSON.stringify(sample()) }; }, env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(store), use: use2, ...fast });
  assert.equal(calls.length, 2);
  calls = [];
  const again = await col.collect({ windows, adapter: adb, fetch: okFetch(undefined, calls), env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(store), use: use2, ...fast });
  assert.equal(calls.length, 0);
  assert.equal(again.plan.alreadyCollected, 2);
  const ledger = col.createLedger(store);
  const statuses = windows.map(w => ({ ...w, status: ledger.window(w.key).status === 'empty' ? 'ok' : ledger.window(w.key).status }));
  const { operations } = norm.buildDataset(adb.movementsFromResponse(sample(), { airport: 'YYZ' }));
  assert.equal(norm.routeEvidence({ from: 'YYZ', to: 'LHR', localDate: '2027-01-12', operations, windows: statuses }), 'observed');
  assert.equal(norm.routeEvidence({ from: 'YYZ', to: 'FCO', localDate: '2027-01-12', operations, windows: statuses }), 'not-observed-in-covered-windows');
  assert.equal(norm.routeEvidence({ from: 'YYZ', to: 'FCO', localDate: '2027-01-13', operations, windows: statuses }), 'not-covered');
});

test('owner packet for Codex (gv-adb-offline-v1): YYZ is the Toronto market, unknown endpoints are listed not invented', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-12' });
  const captures = [];
  await col.collect({ windows: windows.slice(1), adapter: adb, fetch: okFetch(), env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, saveCapture: async c => captures.push(c), now: () => Date.parse('2026-12-05T10:00:00Z'), ...fast });
  const markets = { YYZ: 'YTO', LHR: 'LON', LGW: 'LON', YVR: 'YVR' };
  const { packet, unresolvedAirports } = col.toOwnerPacket({ captures, asOf: '2026-12-05T10:00:00Z', from: '2027-01-12', to: '2027-01-12', marketFor: c => markets[c] || null });
  assert.equal(packet.schema, 'gv-adb-offline-v1');
  assert.equal(packet.authorizedOffline, true);
  assert.deepEqual(packet.airports.find(a => a.code === 'YYZ'), { code: 'YYZ', city: 'YTO', timezone: 'America/Toronto', identitySource: 'globevoy-registry-airport-code' });
  assert.deepEqual(unresolvedAirports, ['CUN']);
  assert.deepEqual(Object.keys(packet.captures[0]).sort(), ['airport', 'fetchedAt', 'response', 'windowEndUtc', 'windowStartUtc']);
  assert.equal(packet.captures[0].windowStartUtc, '2027-01-12T17:00:00.000Z');
});

test('owner-supplied windows: arbitrary local ranges up to 12 h, half-open UTC, rows outside the stated window counted', () => {
  // The owner's YYZ sample used three windows (00-08, 08-20, 20-24 Toronto time), not the planner's two 12 h windows.
  const w = col.ownerWindow({ airport: 'YYZ', timeZone: 'America/Toronto', fromLocal: '2027-01-12T20:00', toLocal: '2027-01-13T00:00' });
  assert.deepEqual([w.windowStartUtc, w.windowEndUtc, w.localDate, w.toLocal], ['2027-01-13T01:00:00.000Z', '2027-01-13T05:00:00.000Z', '2027-01-12', '2027-01-12T23:59']);
  assert.throws(() => col.ownerWindow({ airport: 'YYZ', timeZone: 'America/Toronto', fromLocal: '2027-01-12T08:00', toLocal: '2027-01-12T21:00' }), /at most 12 h/);
  assert.throws(() => col.ownerWindow({ airport: 'YYZ', timeZone: 'Mars/Base', fromLocal: '2027-01-12T00:00', toLocal: '2027-01-12T08:00' }), /IANA/);
  const inside = flight({ number: 'AC 1', dep: '2027-01-13 01:00Z' }), atEnd = flight({ number: 'AC 2', dep: '2027-01-13 05:00Z' }), before = flight({ number: 'AC 3', dep: '2027-01-13 00:59Z' });
  assert.equal(col.outsideWindow({ departures: [inside, atEnd, before] }, w), 2);
  assert.equal(col.outsideWindow({ departures: [inside] }, w), 0);
});

test('storage template: private, TLS only, expiring raw captures, and a collector policy without delete', () => {
  const yml = require('fs').readFileSync(require('path').join(__dirname, '../../ops/schedules/schedule-storage-template.yml'), 'utf8');
  for (const s of ['BlockPublicAcls: true', 'RestrictPublicBuckets: true', "'aws:SecureTransport': 'false'", 'Prefix: raw/', 'ExpirationInDays: !Ref RawRetainDays', 'NoncurrentDays: 7', 'BucketOwnerEnforced'])
    assert.ok(yml.includes(s), s);
  const policy = yml.slice(yml.indexOf('CollectorAccessPolicy:'), yml.indexOf('Outputs:'));
  assert.doesNotMatch(policy, /Effect: Deny/);
  const actions = [...policy.matchAll(/Action: (\[[^\]]+\]|'[^']+')/g)].map(m => m[1]).join(' ');
  assert.equal([...policy.matchAll(/Action:/g)].length, 4);
  assert.doesNotMatch(actions, /Delete|\*/);
  assert.match(actions, /secretsmanager:GetSecretValue/);
  assert.doesNotMatch(yml, /AWS::Lambda::|AWS::Events::|AWS::Scheduler::/);
});

// GV-V54 Phase 2 (RapidAPI pilot): refused credentials stop the run at once, repeated failures stop it, every request has
// a timeout, and the provider's rate-limit counters are kept (counts only) for reconciliation.
test('401/403 stop the run after one request; three failed windows in a row stop it; requests carry a timeout signal', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-14' });
  const seen = [];
  const r401 = await col.collect({ windows, adapter: adb, fetch: async (u, o) => { seen.push(o); return { status: 401, text: async () => '' }; },
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
  assert.deepEqual([r401.sent, r401.failed, r401.stoppedBy, r401.skipped], [1, 1, 'credentials-refused', windows.length - 1]);
  assert.ok(seen[0].signal instanceof AbortSignal);
  const r404 = await col.collect({ windows, adapter: adb, fetch: async () => ({ status: 404, text: async () => '' }),
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
  assert.deepEqual([r404.sent, r404.failed, r404.stoppedBy], [3, 3, 'consecutive-failures']);
});

test('rate-limit headers from the provider are kept as counts only', async () => {
  const windows = col.planWindows({ airports: [YYZ], fromDate: '2027-01-12', toDate: '2027-01-12' }).slice(0, 1);
  const headers = new Headers({ 'x-ratelimit-requests-remaining': '19990', 'x-ratelimit-units-remaining': '4980', 'x-api-key-echo': 'secret' });
  const r = await col.collect({ windows, adapter: adb, fetch: async () => ({ status: 200, headers, text: async () => JSON.stringify(sample()) }),
    env: { SCHEDULE_COLLECT: 'on' }, approved: true, ledger: col.createLedger(col.memoryStore()), use: use2, ...fast });
  assert.equal(r.provider['x-ratelimit-requests-remaining'], 19990);
  assert.equal(r.provider['x-ratelimit-units-remaining'], 4980);
  assert.equal(JSON.stringify(r.provider).includes('secret'), false);
});

// GV-V54 Phase 2: --derive coverage. Collector windows carry an inclusive toLocal minute, so their UTC span is used;
// a clock-change day is fully covered at 23 h (or 25 h), not 24.
test('derive coverage: collector windows use the UTC span and deterministic 23h/25h clock-change days', () => {
  const { windowHours, localDayHours } = require('../../ops/schedules/collect-schedules.cjs')._internal;
  const [am, pm] = col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-01-11', toDate: '2027-01-11' });
  assert.equal(am.toLocal, '2027-01-11T11:59');
  assert.equal(windowHours(am) + windowHours(pm), 24);
  assert.equal(windowHours({ fromLocal: '2027-01-11T00:00', toLocal: '2027-01-11T12:00' }), 12, 'owner windows: exclusive toLocal');

  // Statutory North American DST (America/Toronto): 23 h spring-forward and 25 h fall-back.
  const yyzSpring = col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-03-14', toDate: '2027-03-14' });
  assert.equal(yyzSpring.reduce((h, w) => h + windowHours(w), 0), 23);
  assert.equal(localDayHours('2027-03-14', 'America/Toronto'), 23);
  const yyzFall = col.planWindows({ airports: [{ code: 'YYZ', timeZone: 'America/Toronto' }], fromDate: '2027-11-07', toDate: '2027-11-07' });
  assert.equal(yyzFall.reduce((h, w) => h + windowHours(w), 0), 25);
  assert.equal(localDayHours('2027-11-07', 'America/Toronto'), 25);

  // Statutory European DST (Europe/Madrid): 23 h spring-forward, 25 h fall-back, 24 h standard day.
  const madSpring = col.planWindows({ airports: [{ code: 'MAD', timeZone: 'Europe/Madrid' }], fromDate: '2027-03-28', toDate: '2027-03-28' });
  assert.equal(madSpring.reduce((h, w) => h + windowHours(w), 0), 23);
  assert.equal(localDayHours('2027-03-28', 'Europe/Madrid'), 23);
  const madFall = col.planWindows({ airports: [{ code: 'MAD', timeZone: 'Europe/Madrid' }], fromDate: '2027-10-31', toDate: '2027-10-31' });
  assert.equal(madFall.reduce((h, w) => h + windowHours(w), 0), 25);
  assert.equal(localDayHours('2027-10-31', 'Europe/Madrid'), 25);
  assert.equal(localDayHours('2027-01-11', 'Europe/Madrid'), 24);
  assert.equal(localDayHours('2027-01-11', undefined), 24);
});

// Morocco's Africa/Casablanca Ramadan transitions vary by IANA tzdata release (e.g. tzdata 2026a vs 2026b+).
// Validate localDayHours and planWindows directly against the runtime's documented Intl offset transitions across Feb-Apr 2027.
test('derive coverage: Africa/Casablanca Ramadan transitions match runtime IANA tzdata', () => {
  const { windowHours, localDayHours } = require('../../ops/schedules/collect-schedules.cjs')._internal;
  const tz = 'Africa/Casablanca';
  // Compute UTC offset at local noon (12:00 UTC) for each date via Intl.DateTimeFormat timeZoneName=shortOffset.
  const offsetHoursAt = isoDate => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date(isoDate + 'T12:00:00Z'));
    const raw = parts.find(p => p.type === 'timeZoneName')?.value || 'GMT';
    const m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(raw);
    if (!m) return 0;
    return (m[1] === '+' ? 1 : -1) * (Number(m[2]) + Number(m[3] || 0) / 60);
  };
  const found23 = [], found25 = [];
  for (let d = new Date(Date.UTC(2027, 1, 1)); d <= new Date(Date.UTC(2027, 3, 30)); d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    const prev = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
    // Offset change from previous noon to current noon determines whether local clock moved forward (-1h day = 23h) or back (+1h day = 25h).
    const expected = 24 - (offsetHoursAt(iso) - offsetHoursAt(prev));
    const actual = localDayHours(iso, tz);
    assert.equal(actual, expected, `${tz} ${iso} expected ${expected}h (node ${process.version}, icu ${process.versions.icu}, tz ${process.versions.tz})`);
    if (actual === 23) found23.push(iso);
    if (actual === 25) found25.push(iso);
  }
  assert.ok(found25.length === 1, `expected one 25h Ramadan-start day in ${tz} Feb-Apr 2027, saw ${JSON.stringify(found25)}`);
  assert.ok(found23.length === 1, `expected one 23h Ramadan-end day in ${tz} Feb-Apr 2027, saw ${JSON.stringify(found23)}`);
  const w25 = col.planWindows({ airports: [{ code: 'CMN', timeZone: tz }], fromDate: found25[0], toDate: found25[0] });
  const w23 = col.planWindows({ airports: [{ code: 'CMN', timeZone: tz }], fromDate: found23[0], toDate: found23[0] });
  assert.equal(w25.reduce((h, w) => h + windowHours(w), 0), 25);
  assert.equal(w23.reduce((h, w) => h + windowHours(w), 0), 23);
});
