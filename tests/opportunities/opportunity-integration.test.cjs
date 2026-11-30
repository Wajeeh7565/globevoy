'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const E = require('../../backend/services/domain/opportunities/opportunity-engine');
const S = require('../../backend/services/domain/opportunities/opportunity-catalogue-store');
const C = require('../../backend/services/domain/opportunities/opportunity-candidate-source');
const G = require('../../backend/services/domain/opportunities/opportunity-generator');

const DAY = 86400000;
const now = Date.parse('2027-01-01T00:00:00Z');
const iso = d => new Date(now + d * DAY).toISOString().slice(0, 10);
const fare = (o, d, day, usd, extra = {}) => ({ origin: o, destination: d, departureDate: iso(day), priceUsd: usd, source: 'travelpayouts-cached', observedAt: new Date(now - DAY / 2).toISOString(), ...extra });
const city = (code, cc, lat, lon) => [code, { code, cityId: code.toLowerCase(), name: code, countryCode: cc, region: 'europe', lat, lon, nightlyUsd: 50, hotelSource: 'price-index', stayMin: 2, stayMax: 10, quality: 0.5, wow: 0.5 }];
const origin = { homeCode: 'HOM', codes: ['HOM'], countryCode: 'HC', lat: 50, lon: 0 };
const cities = new Map([city('AAA', 'XA', 50, 10), city('BBB', 'XB', 51, 12), city('CCC', 'XC', 49, 14)]);
function catalogue(extra = []) {
  const f = [fare('HOM', 'AAA', 20, 100), fare('AAA', 'BBB', 24, 30), fare('BBB', 'HOM', 28, 100), fare('BBB', 'CCC', 28, 30), fare('CCC', 'HOM', 31, 100, { source: 'travelpayouts-month-matrix', stops: 1, durationMinutes: 600 }), fare('HOM', 'CCC', 20, 120), fare('CCC', 'AAA', 24, 40), fare('AAA', 'HOM', 28, 90), ...extra];
  const r = E.enumerate({ origin, cities, legIndex: E.buildLegIndex(f, { now }), capUsd: 10000, now });
  return S.serialize({ origin, cities, groups: r.groups, model: null, stats: r.stats, inputs: { t: 1 }, now });
}

test('publication is atomic, versioned, checksummed and never regresses', async () => {
  const mem = S.memoryBackend(), store = S.catalogueStore(mem);
  assert.equal(await store.load('HOM', { now }), null);
  const v1 = catalogue();
  assert.deepEqual(await store.publish(v1, { now }), { published: true, version: v1.manifest.version });
  const loaded = await store.load('HOM', { now: now + DAY });
  assert.equal(loaded.groups.size, v1.manifest.counts.groups);
  assert.equal(loaded.manifest.tier, 'cached-estimate-not-bookable');
  // An older build cannot replace the current one.
  const old = { ...v1, manifest: { ...v1.manifest, version: v1.manifest.version + '-old', builtAt: new Date(now - DAY).toISOString() } };
  assert.equal((await store.publish(old, { now })).reason, 'newer-version-current');
  assert.equal((await store.readPointer('HOM')).pointer.version, v1.manifest.version);
  // Pointer written last: chunks exist under the version before CURRENT names it.
  const keys = [...mem.objects.keys()];
  assert.ok(keys.includes(`opportunities/HOM/${v1.manifest.version}/chunk-0000.gz`) && keys.includes('opportunities/HOM/CURRENT.json'));
  // Corruption is detected.
  const k = `opportunities/HOM/${v1.manifest.version}/chunk-0000.gz`; mem.objects.get(k).body = Buffer.from('x');
  await assert.rejects(store.load('HOM', { now }), /checksum/);
});

test('conditional pointer writes resolve concurrent publication', async () => {
  const mem = S.memoryBackend(), store = S.catalogueStore(mem), a = catalogue();
  const b = { ...a, manifest: { ...a.manifest, version: a.manifest.version + '-b', builtAt: new Date(now + 1000).toISOString() } };
  const [ra, rb] = await Promise.all([store.publish(a, { now }), store.publish(b, { now })]);
  assert.equal((await store.readPointer('HOM')).pointer.version, b.manifest.version);
  assert.ok(rb.published);
  assert.ok(ra.published || ra.reason === 'newer-version-current');
  await assert.rejects(mem.put('x', 'y', { ifMatch: '"nope"' }), e => e.code === 'PreconditionFailed');
});

test('expiry follows the 2-day collector cycle plus grace, staleness follows each fare source', async () => {
  const c = catalogue();
  // Catalogue expiry = min(build + 2-day cycle + 1-day grace, last itinerary whose fares are
  // all still fresh). Fixture fares were observed 12 h before the build with 3-day monthly
  // freshness, so every itinerary (and the catalogue) expires at build + 2.5 days.
  assert.equal(Date.parse(c.manifest.expiresAt) - now, 2.5 * DAY);
  // Day 2.4: still usable (a 24 h catalogue expiry would have discarded it).
  const d24 = S.deserialize(c.manifest, c.chunks, { now: now + 2.4 * DAY });
  assert.equal(d24.expired, false);
  assert.ok(d24.groups.size > 0);
  assert.equal(S.deserialize(c.manifest, c.chunks, { now: now + 2.5 * DAY }).expired, true);
  // With fresh fares the cycle bound applies: build + 3 days.
  const freshCat = (() => { const E2 = require('../../backend/services/domain/opportunities/opportunity-engine'); const f = [fare('HOM', 'AAA', 20, 100, { observedAt: new Date(now).toISOString() }), fare('AAA', 'BBB', 24, 30, { observedAt: new Date(now).toISOString() }), fare('BBB', 'HOM', 28, 100, { source: 'travelpayouts-month-matrix', observedAt: new Date(now).toISOString() })];
    const r = E2.enumerate({ origin, cities, legIndex: E2.buildLegIndex(f, { now }), capUsd: 10000, now }); return S.serialize({ origin, cities, groups: r.groups, model: null, stats: r.stats, inputs: {}, now }); })();
  assert.equal(Date.parse(freshCat.manifest.expiresAt) - now, 3 * DAY);
  // Monthly legs older than 3 days drop their variants; daily rows last 7.
  const late = S.deserialize({ ...c.manifest, expiresAt: new Date(now + 30 * DAY).toISOString() }, c.chunks, { now: now + 4 * DAY });
  assert.equal(late.groups.size, 0);
  assert.ok(late.droppedStale > 0);
});

test('file and S3 backends implement the same contract', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opp-'));
  try {
    const store = S.catalogueStore(S.fileBackend(dir)), c = catalogue();
    assert.ok((await store.publish(c, { now })).published);
    assert.equal((await store.load('HOM', { now })).groups.size, c.manifest.counts.groups);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // S3 backend against a fake client (no AWS): commands carry bucket, key and conditions.
  const sent = [], objects = new Map();
  class Get { constructor(i) { this.input = i; this.kind = 'get'; } }
  class Put { constructor(i) { this.input = i; this.kind = 'put'; } }
  const client = { async send(cmd) {
    sent.push(cmd);
    const o = objects.get(cmd.input.Key);
    if (cmd.kind === 'get') { if (!o) { const e = new Error('nf'); e.name = 'NoSuchKey'; throw e; } return { ETag: o.etag, Body: { transformToByteArray: async () => o.body } }; }
    if (cmd.input.IfNoneMatch === '*' && o) { const e = new Error('412'); e.name = 'PreconditionFailed'; throw e; }
    if (cmd.input.IfMatch && (!o || o.etag !== cmd.input.IfMatch)) { const e = new Error('412'); e.$metadata = { httpStatusCode: 412 }; throw e; }
    const etag = '"e' + sent.length + '"'; objects.set(cmd.input.Key, { body: Buffer.from(cmd.input.Body), etag }); return { ETag: etag };
  } };
  const store = S.catalogueStore(S.s3Backend({ bucket: 'b', client, sdk: { GetObjectCommand: Get, PutObjectCommand: Put } }));
  const c = catalogue();
  assert.ok((await store.publish(c, { now })).published);
  assert.ok(sent.every(x => x.input.Bucket === 'b'));
  assert.equal(sent.filter(x => x.kind === 'put').at(-1).input.IfNoneMatch, '*');
  assert.ok((await store.publish({ ...c, manifest: { ...c.manifest, version: 'v2', builtAt: new Date(now + 1).toISOString() } }, { now })).published);
  assert.ok(sent.filter(x => x.kind === 'put').at(-1).input.IfMatch);
  assert.equal((await store.load('HOM', { now })).manifest.version, 'v2');
});

// Stub optimizer: records calls and builds a trivial tour per state (the real makeTour,
// pool and roles run in the replay benchmark).
function stubOptimizer(spendable = 900) {
  const calls = [];
  const rows = [...cities.values()].map(c => ({ code: c.code, unifiedRegistry: { cityId: c.cityId, countryCode: c.countryCode } }));
  return { calls, MULTI_CITY_FROM_USD: 1500,
    async search(q, o) { calls.push({ q, o }); return { ok: true, requested: { usableTripBudgetUsd: spendable }, tours: [{ stops: [{ cityId: 'zzz' }] }], pool: [{ stops: [{ cityId: 'zzz' }] }], diagnostics: { base: true } }; },
    _internal: {
      rows: () => rows, eligible: () => true, code: r => r.code,
      makeTour: (state) => ({ stops: state.cities.map(c => ({ cityId: c.unifiedRegistry.cityId })), legs: state.edges, estimatedTotalUsd: state.edges.reduce((s, e) => s + e.priceUsd, 0) + 400, fareMap: {} }),
      roleCandidates: (states) => ({ 'best-balance': states.map(s => s.tour) }),
      buildPool: (states) => states.map((s, i) => ({ ...s.tour, poolRank: i + 1 })),
      pickDiverse: (a, n) => a.slice(0, n)
    } };
}

test('candidate source: off by default, falls back without a usable catalogue', async () => {
  assert.equal(C.enabled({}), false);
  assert.equal(C.enabled({ FARE_MAP_OPPORTUNITY_CATALOGUE: 'on' }), true);
  const opt = stubOptimizer(), q = { origin: 'X', budget: 1000, currency: 'USD', adults: 1 };
  for (const [loader, reason] of [[async () => null, 'no-catalogue-for-origin'], [async () => ({ expired: true }), 'catalogue-expired'], [async () => { throw new Error('boom'); }, 'catalogue-load-error:boom']]) {
    const r = await C.search(q, {}, { optimizer: opt, env: {}, loadCatalogue: loader });
    assert.equal(r.diagnostics.opportunityCatalogue.used, false);
    assert.equal(r.diagnostics.opportunityCatalogue.reason, reason);
    assert.deepEqual(r.pool, [{ stops: [{ cityId: 'zzz' }] }]); // the regular optimizer result
  }
});

test('candidate source plans catalogue groups within the protected budget and excludes history', async () => {
  const c = catalogue(), cat = S.deserialize(c.manifest, c.chunks, { now });
  const opt = stubOptimizer(900), q = { origin: 'X', budget: 1000, currency: 'USD', adults: 1 };
  const noTopUp = { FARE_MAP_OPPORTUNITY_MIN_GROUPS: '0' };
  const r = await C.search(q, { now }, { optimizer: opt, env: noTopUp, guard: null, loadCatalogue: async () => cat });
  const info = r.diagnostics.opportunityCatalogue;
  assert.equal(info.used, true);
  assert.equal(info.tier, 'cached-estimate-not-bookable');
  assert.ok(r.pool.length >= 1 && r.pool.every(t => t.fareMap.opportunity.cachedEstimateNotBookable));
  // Every planned state fits spendable (stub tour = flights + 400).
  assert.ok(r.pool.every(t => t.estimatedTotalUsd <= 900));
  assert.equal(r.diagnostics.base, true); // envelope from the regular search
  // History: a seen route and a failed route are excluded by unordered city set.
  const groups = r.pool.map(t => C.tourRouteKey(t));
  const r2 = await C.search({ ...q, seenRoutes: JSON.stringify([groups[0].split('>').reverse().join('>')]), failedRoutes: groups.slice(1) }, { now }, { optimizer: opt, env: noTopUp, guard: null, loadCatalogue: async () => cat });
  const after = (r2.pool || []).map(t => C.tourRouteKey(t).split('>').sort().join('>'));
  assert.ok(groups.slice(1).every(route => !after.includes(route.split('>').sort().join('>'))),
    'resetting the seen rotation never resets failed-route history');
  assert.ok(!after.includes(groups[0].split('>').sort().join('>')) || r2.diagnostics.opportunityCatalogue.cycleRestarted);
  assert.equal(r2.diagnostics.opportunityCatalogue.excludedShown, 1);
  assert.equal(r2.diagnostics.opportunityCatalogue.excludedFailed, groups.length - 1);
  // Fewer than FARE_MAP_OPPORTUNITY_MIN_GROUPS (default 8) planned: the regular trips top up the pool.
  const topped = await C.search(q, { now }, { optimizer: opt, env: {}, guard: null, loadCatalogue: async () => cat });
  assert.equal(topped.diagnostics.opportunityCatalogue.toppedUpFromOptimizer, 1);
  assert.equal(C.tourRouteKey(topped.pool.at(-1)), 'zzz');
  // The pre-verification guard drops candidates before any provider send.
  const guarded = await C.search(q, { now }, { optimizer: opt, env: noTopUp, guard: () => ({ accepted: false, reasons: ['x'] }), loadCatalogue: async () => cat });
  assert.equal(guarded.diagnostics.opportunityCatalogue.used, false);
  assert.ok(guarded.diagnostics.opportunityCatalogue.attempt.preVerificationGuardRejected > 0);
  assert.deepEqual(C.failedRoutes([{ stops: [{ cityId: 'a' }, { cityId: 'b' }] }, { stops: [{ cityId: 'c' }] }], [{ stops: [{ cityId: 'c' }] }]), ['a>b']);
});

test('cached loader reuses a catalogue within its reload window', async () => {
  let loads = 0, t = now;
  const loader = C.cachedLoader({ load: async () => { loads++; return { ok: true }; } }, { resolveOrigin: () => ({ homeCode: 'HOM' }), reloadMs: 1000, now: () => t });
  await loader('x'); await loader('x'); assert.equal(loads, 1);
  t += 2000; await loader('x'); assert.equal(loads, 2);
  assert.equal(await C.defaultLoader({})('x'), null); // no bucket configured: no catalogue
});

test('generator prioritizes popular origins and respects its bounds', async () => {
  const fares = [];
  // Toronto and Montreal with real registry cities; Montreal is more popular.
  for (const o of ['YTO', 'YMQ']) fares.push({ origin: o, destination: 'LIS', departureDate: iso(20), priceUsd: 300, source: 'travelpayouts-cached', observedAt: new Date(now).toISOString() }, { origin: 'LIS', destination: 'MAD', departureDate: iso(24), priceUsd: 40, source: 'travelpayouts-cached', observedAt: new Date(now).toISOString() }, { origin: 'MAD', destination: o, departureDate: iso(28), priceUsd: 300, source: 'travelpayouts-cached', observedAt: new Date(now).toISOString() });
  const mem = S.memoryBackend();
  const report = await G.generate({ fares, priceIndex: new Map(), catalogues: S.catalogueStore(mem), now, popularity: { YUL: 50, YTO: 10 }, limits: { minFirstLegs: 1, maxOrigins: 1 } });
  assert.equal(report.built.length, 1);
  assert.equal(report.built[0].origin, 'YUL');
  assert.equal(report.stoppedBy, 'max-origins');
  assert.ok(report.supported > 100); // every eligible registry origin is a candidate
  const again = await G.generate({ fares, priceIndex: new Map(), catalogues: S.catalogueStore(mem), now, limits: { minFirstLegs: 1, timeBudgetMs: 0 } });
  assert.equal(again.built.length, 0);
  assert.equal(again.stoppedBy, 'time-budget');
});

test('verification order: priority bands, and under Stage 1 the send cap is budgeted after the lead', async () => {
  const c = catalogue(), cat = S.deserialize(c.manifest, c.chunks, { now });
  const opt = stubOptimizer(5000);
  const base = opt.search; opt.search = async (q, o) => ({ ...(await base(q, o)), requested: { usableTripBudgetUsd: 5000, origin: { airportCode: /Toronto/.test(q.origin) ? 'YYZ' : 'LHR' } } });
  const q = { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1 };
  const r = await C.search(q, { now, verificationPool: true, liveCheckMaxSends: 12 }, { optimizer: opt, env: { FARE_MAP_OPPORTUNITY_MIN_GROUPS: '0' }, guard: null, loadCatalogue: async () => cat });
  const info = r.diagnostics.opportunityCatalogue, sends = t => t.fareMap.opportunity.verificationPriority.sends;
  assert.ok(info.stage1SendBudget, 'Stage 1 budgeting applied for the Toronto pilot');
  assert.equal(info.stage1SendBudget.cap, 12, 'uses the page send cap');
  const per = info.stage1SendBudget.perRemainingCard, tail = r.pool.slice(1);
  const firstOver = tail.findIndex(t => sends(t) > per);
  assert.ok(firstOver === -1 || tail.slice(firstOver).every(t => sends(t) > per), 'fitting checks come before ones that would exhaust the cap');
  assert.deepEqual(r.pool.map(t => t.poolRank), r.pool.map((_, i) => i + 1));
  // Outside the pilot (or without verificationPool) no send budgeting.
  const r2 = await C.search({ ...q, origin: 'London (LON)' }, { now, verificationPool: true }, { optimizer: opt, env: { FARE_MAP_OPPORTUNITY_MIN_GROUPS: '0' }, guard: null, loadCatalogue: async () => cat });
  assert.equal(r2.diagnostics.opportunityCatalogue.stage1SendBudget, undefined);
  assert.ok(r.pool.every(t => t.fareMap.opportunity.verificationPriority.score >= 0));
});
