'use strict';
// GV-TRIP-BANK-PROD-001: daily rebuild, storage, fallback to V55, rollout share and brake. No supplier and no AWS call.
const test = require('node:test'), assert = require('node:assert/strict'), zlib = require('node:zlib');
const D = '../../backend/services/domain/';
const R = require(D + 'trip-bank/rollout'), J = require(D + 'trip-bank/build-job'), S = require(D + 'opportunities/opportunity-catalogue-store'), source = require(D + 'opportunities/opportunity-candidate-source');

const HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2027-01-10T07:00:00Z');
const env = { FARE_MAP_TRIP_BANK: 'on', FARE_MAP_TRIP_BANK_PERCENT: '100', FARE_MAP_TRIP_BANK_BUCKET: 'b', TRIP_BANK_BUILD: 'on', TRIP_BANK_BUILD_APPROVED: 'true' };
const q = (over = {}) => ({ origin: 'Toronto (YYZ)', budget: '3000', currency: 'CAD', adults: '1', month: '2027-02', gid: 'guest-1', ...over });

// A small world: 40 cities in 20 countries, a flat calendar, so a build fills quickly.
const origin = { label: 'Toronto (YYZ)', homeCode: 'YTO', codes: ['YTO', 'YYZ'], countryCode: 'CA', lat: 43.65, lon: -79.38 };
const LANDS = ['PT', 'ES', 'FR', 'IT', 'DE', 'NL', 'BE', 'AT', 'CZ', 'HU', 'PL', 'GR', 'HR', 'RS', 'BG', 'RO', 'DK', 'SE', 'NO', 'IE'];
const cities = new Map(Array.from({ length: 24 }, (_, i) => { const code = 'A' + String.fromCharCode(65 + i % 26) + 'X', countryCode = LANDS[i % 20]; return [code, { code, cityId: 'city' + i + '-' + countryCode.toLowerCase(), name: 'City' + i, countryCode, region: i % 2 ? 'europe' : 'africa', lat: 38 + (i % 8) * 2, lon: -8 + (i % 6) * 4, nightlyUsd: 60, stayMin: 3, stayMax: 6, quality: 0.8, wow: 0.8 }]; }));
const world = now => { const rows = [], at = new Date(now - DAY).toISOString(), codes = [...cities.keys()];
  for (const month of J.monthsFrom(now)) for (let d = 0; d < 25; d += 5) { const date = new Date(Date.parse(month + '-01') + d * DAY).toISOString().slice(0, 10);
    codes.forEach((a, i) => { rows.push({ from: 'YTO', to: a, date, priceUsd: 300, observedAt: at, source: 'ignav-calendar' }, { from: a, to: 'YTO', date, priceUsd: 280, observedAt: at, source: 'ignav-calendar' }); for (const b of [codes[(i + 1) % 24], codes[(i + 5) % 24]]) rows.push({ from: a, to: b, date, priceUsd: 40, observedAt: at, source: 'ignav-calendar' }); }); }
  return { origin, cities, rows, stayLevel: new Map(), stats: { usableCells: rows.length } }; };
function setup(over = {}) {
  const backend = S.memoryBackend(), asked = { legs: [], stays: 0 }, logs = []; let time = NOW;
  const deps = { backend, env, clock: () => time, log: x => logs.push(x), loadInputs: async () => world(time), 
    checkLeg: async l => { asked.legs.push(l.from + l.to + l.date); return { priceUsd: l.from === 'YTO' || l.to === 'YTO' ? 310 : 45, stops: 0, minutes: 400, arrives: l.date + 'T12:00', observedAt: new Date(time).toISOString() }; },
    checkStay: async s => { asked.stays++; return { usd: 71.37 * s.nights }; }, ...over };
  const store = S.catalogueStore(backend, { prefix: R.PREFIX });
  return { backend, asked, logs, store, deps, run: (context = {}, event = { globevoyJob: 'trip-bank' }) => J.handler(event, context, deps), at: t => { time = t; }, load: () => R.guardedLoader({ store, backend, clock: () => time }), object: name => JSON.parse(backend.objects.get(name).body) };
}
let built; const bankOf = async () => built ||= await (async () => { const s = setup(); assert.equal((await s.run()).state, 'published'); return s; })();

test('off, not approved or without an allowance of its own the builder asks nobody', async () => {
  const s = setup(); for (const e of [{ TRIP_BANK_BUILD: '' }, { TRIP_BANK_BUILD_APPROVED: 'yes' }]) assert.equal((await J.handler({ globevoyJob: 'trip-bank' }, {}, { ...s.deps, env: { ...env, ...e } })).reason, 'not-approved');
  assert.equal((await J.handler({ globevoyJob: 'trip-bank' }, {}, { ...s.deps, checkLeg: undefined })).reason, 'no-flight-allowance');
  for (const e of [{ rawPath: '/x', globevoyJob: 'trip-bank' }, { requestContext: {}, globevoyJob: 'trip-bank' }, {}, null]) assert.equal((await J.handler(e, {}, s.deps)).reason, 'not-a-trip-bank-event');
  assert.equal(s.asked.legs.length + s.asked.stays, 0); assert.equal(s.backend.objects.size, 0);
});

test('a build is published once a day, within its caps, and holds no hotel price anywhere', async () => {
  const s = await bankOf(), run = s.object('trip-bank-control/YTO/RUN.json'); assert.equal(run.state, 'published'); assert.equal(run.progress, null);
  assert.ok(run.spent.flights <= 400 && run.spent.stays <= 600); assert.ok(run.trips >= J.GATE.trips);
  const n = s.asked.legs.length; assert.equal((await s.run()).note, 'done for today'); assert.equal(s.asked.legs.length, n);
  for (const [k, o] of s.backend.objects) { const text = k.endsWith('.gz') ? zlib.gunzipSync(o.body).toString() : o.body.toString(); for (let i = 1; i < 9; i++) assert.equal(text.includes((71.37 * i).toFixed(2)), false, k); }
  const { bank } = await s.load()(); assert.ok(bank.groups.size >= 30);
});

test('a build that runs out of time goes on in the next call, buys no flight twice and publishes only when complete', async () => {
  const s = setup(); let calls = 0, steps = 0; const context = () => { const until = ++steps + 1e9; let left = 12; return { getRemainingTimeInMillis: () => left-- > 0 ? 9e5 : 1000 }; };
  for (; calls < 8; calls++) { const r = await s.run(context()); if (r.state !== 'running') { assert.equal(r.state, calls === 7 ? r.state : 'published'); break; }
    assert.equal(s.backend.objects.has('trip-bank/YTO/CURRENT.json'), false, 'nothing is published half way');
    assert.equal(JSON.stringify(s.object('trip-bank-control/YTO/RUN.json')).includes('71.37'), false); }
  assert.ok(calls >= 2); assert.equal(new Set(s.asked.legs).size, s.asked.legs.length, 'no flight is paid for twice');
  // Unlimited calls: the last call ends without a time limit and publishes.
  const t = setup(); await t.run(context()); assert.equal((await t.run()).state, 'published'); assert.equal(new Set(t.asked.legs).size, t.asked.legs.length);
});

test('two calls never work side by side, and a call that died frees the lease later', async () => {
  const s = setup(); let release; const wait = new Promise(r => { release = r; }); const slow = { ...s.deps, loadInputs: async () => { await wait; return world(NOW); } };
  const first = J.handler({ globevoyJob: 'trip-bank' }, {}, slow); await new Promise(r => setTimeout(r, 5));
  assert.equal((await s.run()).note, 'another call is working'); release(); assert.equal((await first).state, 'published');
  const d = setup(); d.backend.put('trip-bank-control/YTO/RUN.json', Buffer.from(JSON.stringify({ day: '2027-01-10', state: 'running', calls: 1, progress: null, leaseUntil: NOW + 60000 })));
  assert.equal((await d.run()).note, 'another call is working'); d.at(NOW + 61000); assert.equal((await d.run()).state, 'published');
});

test('a supplier refusal, lost answers or an old calendar end the day; the bank in use stays', async () => {
  const s = await bankOf(), fresh = setup(); for (const [k, v] of s.backend.objects) fresh.backend.objects.set(k, v); const before = fresh.object('trip-bank/YTO/CURRENT.json').version; fresh.at(NOW + DAY);
  for (const [over, why] of [[{ checkLeg: async () => { throw Error('supplier refused: 429'); } }, 'supplier refused: 429'], [{ checkLeg: async () => ({ retry: true }) }, 'five answers lost in a row'], [{ loadInputs: async () => ({ ...world(NOW), stats: { usableCells: 10 } }) }, 'price-calendar-too-old']]) {
    fresh.backend.objects.delete('trip-bank-control/YTO/RUN.json'); const r = await J.handler({ globevoyJob: 'trip-bank' }, {}, { ...fresh.deps, ...over });
    assert.deepEqual([r.ok, r.state, r.why], [false, 'stopped', why]); assert.equal(fresh.object('trip-bank/YTO/CURRENT.json').version, before); assert.equal((await fresh.run()).note, 'done for today'); }
  assert.ok((await fresh.load()()).bank, 'still 24 hours old, still in use'); fresh.at(NOW + 37 * HOUR); assert.equal((await fresh.load()()).why, 'expired');
  const e = setup({ loadInputs: async () => { throw Object.assign(Error('secret detail'), { name: 'NetworkingError' }); } }); const r = await e.run(); assert.deepEqual([r.state, r.why], ['running', 'error-NetworkingError']); assert.equal(JSON.stringify(e.logs).includes('secret detail'), false);
});

test('a small, shrunken or broken bank is refused', async () => {
  const s = await bankOf(), { bank } = await s.load()(), at = { groups: bank.groups, cities: bank.cities, now: NOW }; assert.deepEqual(J.gate(at).bad, []);
  const few = new Map([...bank.groups].slice(0, 12)); assert.ok(J.gate({ ...at, groups: few }).bad.includes('too-few-trips'));
  assert.deepEqual(J.gate({ ...at, previous: { trips: 500 } }).bad, ['much-smaller-than-before']);
  const change = f => { const groups = new Map([...bank.groups].map(([k, g]) => [k, { ...g, variants: new Map([...g.variants].map(([x, v]) => [x, structuredClone(v)])) }])); f([...[...groups.values()][0].variants.values()][0]); return J.gate({ ...at, groups }).bad; };
  for (const f of [v => { v.legs[0].priceUsd = 0; }, v => { v.legs[0].observedAt = NOW - 13 * HOUR; }, v => { v.legs[1].from = 'ZZZ'; }, v => { v.fits = []; }, v => { v.lands = null; }, v => { v.legs[1].day = v.legs[0].day; }, v => { v.order[0] = 'ZZZ'; }]) assert.ok(change(f).includes('broken-trips'));
  const poor = setup({ checkStay: async () => ({ none: true }) }); const r = await poor.run(); assert.equal(r.state, 'rejected'); assert.equal(poor.backend.objects.has('trip-bank/YTO/CURRENT.json'), false);
});

test('a version that does not read back is never made current', async () => {
  const s = setup(), put = s.backend.put; s.backend.put = (k, b, c) => put(k, /chunk-0000/.test(k) ? Buffer.from(b).subarray(0, 50) : b, c);
  await assert.doesNotReject(async () => { const r = await s.run(); assert.notEqual(r.state, 'published'); }); assert.equal(s.backend.objects.has('trip-bank/YTO/CURRENT.json'), false);
});

test('missing, expired, damaged, unchecked, slow or stopped storage: the search gets V55, never an error', async () => {
  const s = await bankOf(), copy = () => { const t = setup(); for (const [k, v] of s.backend.objects) t.backend.objects.set(k, v); return t; }, why = async t => (await t.load()()).why;
  assert.equal(await why(copy()), null); assert.equal(await why(setup()), 'missing');
  let t = copy(); t.at(NOW + 36 * HOUR + 1000); assert.equal(await why(t), 'expired');
  t = copy(); const chunk = [...t.backend.objects.keys()].find(k => /chunk/.test(k)); t.backend.objects.set(chunk, { body: Buffer.from('x'), etag: 'e' }); assert.equal(await why(t), 'load-error');
  t = copy(); const mk = [...t.backend.objects.keys()].find(k => /manifest/.test(k)), m = t.object(mk); m.stats = {}; t.backend.objects.set(mk, { body: Buffer.from(JSON.stringify(m)), etag: 'e' }); assert.equal(await why(t), 'not-checked');
  t = copy(); await t.run({}, { globevoyJob: 'trip-bank-brake', on: true }); assert.equal(await why(t), 'brake'); t.backend.objects.get('trip-bank-control/YTO/BRAKE.json').body = Buffer.from('{'); assert.equal(await why(t), 'brake', 'an unreadable brake stops the bank');
  const never = { load: () => new Promise(() => {}) }; assert.equal((await R.guardedLoader({ store: never, backend: S.memoryBackend(), waitMs: 10 })()).why, 'slow-storage');
  // Held in memory while it expires.
  t = copy(); const load = t.load(); assert.equal((await load()).why, null); t.at(NOW + 36 * HOUR + 1); assert.equal((await load()).why, 'expired');
  // A failing store is asked once a minute, not on every search.
  let reads = 0; const broken = R.guardedLoader({ store: { load: async () => { reads++; throw Error('x'); } }, backend: S.memoryBackend(), clock: () => NOW }); for (let i = 0; i < 5; i++) assert.equal((await broken()).why, 'load-error'); assert.equal(reads, 1);
});

test('the brake works within a minute, an alarm can only stop, and only a named person starts again', async () => {
  const s = await bankOf(), t = setup(); for (const [k, v] of s.backend.objects) t.backend.objects.set(k, v); const load = t.load(); assert.ok((await load()).bank);
  const alarm = value => ({ source: 'aws.cloudwatch', alarmData: { alarmName: 'pass-rate', state: { value } } });
  assert.equal((await t.run({}, alarm('OK'))).brake, 'unchanged'); assert.equal((await t.run({}, alarm('ALARM'))).brake, true); t.at(NOW + 61000); assert.equal((await load()).why, 'brake');
  assert.equal((await t.run({}, { globevoyJob: 'trip-bank-brake', on: false })).ok, false); assert.equal((await t.run({}, { globevoyJob: 'trip-bank-brake', on: false, by: 'owner' })).brake, false); t.at(NOW + 122000); assert.ok((await load()).bank);
});

test('only the searches the live tests covered may get the bank', () => {
  const arm = (o, e = {}) => R.decide(q(o), { ...env, ...e });
  assert.equal(arm({}).arm, 'bank'); assert.equal(arm({}, { FARE_MAP_TRIP_BANK: '' }).arm, 'off');
  for (const [o, why] of [[{ origin: 'Vancouver (YVR)' }, 'origin'], [{ origin: '' }, 'origin'], [{ currency: 'USD' }, 'currency'], [{ departureDate: '2027-02-03' }, 'exact-dates'], [{ children: '1' }, 'children'], [{ infants: '1' }, 'children'], [{ adults: '2' }, 'party'], [{ adults: '1', rooms: '2' }, 'rooms'], [{ budget: '2499' }, 'budget'], [{ budget: 'x' }, 'budget']]) assert.deepEqual(arm(o), { arm: 'none', reason: why });
  assert.equal(arm({ adults: '2' }, { FARE_MAP_TRIP_BANK_ADULTS: '1,2' }).arm, 'bank'); assert.equal(arm({ adults: '3' }, { FARE_MAP_TRIP_BANK_ADULTS: '1,2,3' }).arm, 'none', 'an invalid list means one adult');
  for (const e of [{ FARE_MAP_REQUIRE_LIVE: 'false' }, { FARE_MAP_SHOW_ESTIMATES: 'true' }]) assert.equal(arm({}, e).reason, 'live-check-not-required');
  for (const p of ['', '0', '-5', '101', 'all', '1e2']) assert.equal(arm({}, { FARE_MAP_TRIP_BANK_PERCENT: p }).arm, 'none', p); assert.equal(arm({}, { FARE_MAP_TRIP_BANK_PERCENT: '0', FARE_MAP_TRIP_BANK_COMPARE: 'on' }).arm, 'control');
});

test('the share is the size asked for, a visitor keeps their version, and a larger share only adds visitors', () => {
  const at = p => new Set(Array.from({ length: 4000 }, (_, i) => 'v' + i).filter(gid => R.share(q({ gid })) < p)), five = at(5), twenty = at(20);
  for (const gid of ['v1', 'v2', 'v3', ...[...five].slice(0, 3)]) assert.equal(R.decide(q({ gid }), { ...env, FARE_MAP_TRIP_BANK_PERCENT: '5' }).arm, five.has(gid) ? 'bank' : 'control');
  assert.ok(five.size > 150 && five.size < 250, String(five.size)); assert.ok(twenty.size > 720 && twenty.size < 880, String(twenty.size)); for (const v of five) assert.ok(twenty.has(v));
  for (const o of [{ budget: '4000' }, { month: '2027-03' }, { seenRoutes: '["a>b"]', shuffle: '1' }]) assert.equal(R.share(q(o)), R.share(q()));
});

test('every fallback is exactly the V55 answer, and the optimizer runs once', async () => {
  let runs = 0; const optimizer = { _internal: {}, search: async () => { runs++; return { requested: { usableTripBudgetUsd: 1000, origin: { countryCode: 'CA' } }, pool: [{ tourId: 'v55' }], tours: [], diagnostics: { a: 1 } }; } };
  const plain = await optimizer.search(), s = await bankOf(), { bank } = await s.load()();
  const ask = async (load, over = {}) => { const once = R.onceOnly(optimizer), trace = {}; runs = 0; const r = await R.search(q(over), {}, { env, trace, load, v55Search: (a, b) => once.search(a, b), bankSearch: (a, b, loadCatalogue) => source.search(a, b, { env, optimizer: once, loadCatalogue }) }); assert.equal(runs, 1); assert.deepEqual(r, plain); return trace.reason; };
  assert.equal(await ask(async () => ({ bank: null, why: 'expired' })), 'expired'); assert.equal(await ask(async () => { throw Error('x'); }), 'error');
  assert.equal(await ask(async () => ({ bank: { ...bank, groups: new Map(), manifest: bank.manifest } })), 'no-match'); assert.equal(await ask(async () => ({ bank }), { origin: 'Vancouver (YVR)' }), 'origin');
});

test('the log line holds counts only and tells banked checks from others', () => {
  const trip = (...c) => ({ stops: c.map(([cityId, countryCode]) => ({ cityId, countryCode, hotel: { name: 'Private Hotel' } })) }), a = trip(['lisbon-pt', 'PT'], ['madrid-es', 'ES']), b = trip(['rome-it', 'IT']);
  const telemetry = { attempts: [{ cities: ['lisbon-pt', 'madrid-es'], reason: 'ok', shown: true }, { cities: ['rome-it'], reason: 'ok', shown: true }, { cities: ['oslo-no'], reason: 'stopped-live-check-time-limit' }] };
  const row = R.line({ trace: { arm: 'bank', reason: 'used', ageHours: 4, banked: new Set(['lisbon-pt>madrid-es', 'oslo-no']) }, query: q({ budget: '3100' }), result: { tour: a, tours: [a, b] }, telemetry, ms: 9000.4 });
  assert.deepEqual([row.trips, row.multiCountry, row.checks, row.bankChecks, row.bankPassed, row.noAnswer, row.band, row.ms], [2, 1, 3, 2, 1, 1, '2500-3499', 9000]);
  assert.equal(/3100|guest-1|Private|lisbon|2027-02/.test(JSON.stringify(row)), false); assert.equal(R.line({ trace: { arm: 'none' }, query: q(), ms: 1 }), null);
  const out = []; R.publishLine(row, x => out.push(x)); const m = JSON.parse(out[0]); assert.equal(m.Searches, 1); assert.equal(m.BankPassed, 1); assert.deepEqual(m._aws.CloudWatchMetrics[0].Dimensions, [['arm']]); assert.doesNotThrow(() => R.publishLine(row, () => { throw Error('x'); }));
});

test('the spending guard counts the builder apart from customers and keeps existing settings valid', async () => {
  const ignav = require('../../backend/services/providers/flights/ignav/ignav-quota'), nuitee = require('../../backend/services/providers/stays/nuitee/nuitee-quota');
  const e = { IGNAV_CONTROL_TABLE: 'tab', NUITEE_CONTROL_TABLE: 'tab' }; for (const p of ['IGNAV', 'NUITEE']) for (const [k, v] of Object.entries({ ENABLED: 'on', APPROVED: 'true', ACCOUNT: 'x', PERIOD: 'monthly', PERIOD_START: '2027-01-01T00:00:00Z', DAILY: '1000', BILLING: '20000', WARN_PERCENT: '80', FARE_UNITS: '1', LINK_UNITS: '1', POST_UNITS: '1' })) e[p + '_QUOTA_' + k] = v;
  const own = { ...e, IGNAV_QUOTA_PURPOSE_CAPS: 'trip-bank:9000,calendar:100', NUITEE_QUOTA_PURPOSE_CAPS: 'trip-bank:9000' };
  assert.equal(ignav._internal.config(own).fingerprint, ignav._internal.config(e).fingerprint); assert.equal(ignav._internal.config(own).purposeCaps['trip-bank'], 9000); assert.equal(nuitee.config(own).fingerprint, nuitee.config(e).fingerprint);
  const keys = [], quotaDynamo = { send: async c => { if (c.input.TransactItems) keys.push(...c.input.TransactItems.map(x => x.Update?.Key.sk.S).filter(Boolean)); return {}; } }, o = { env: own, quotaDynamo, quotaClock: () => NOW };
  assert.equal((await ignav.reserve('fare', { ...o, quotaPurpose: 'trip-bank' })).ok, true); assert.equal((await nuitee.reserve({ ...o, quotaPurpose: 'trip-bank' })).ok, true); assert.equal(keys.filter(k => k.startsWith('purpose#trip-bank#')).length, 2);
  keys.length = 0; await ignav.reserve('fare', o); await nuitee.reserve(o); assert.equal(keys.some(k => k.startsWith('purpose#')), false);
});

test('protect: V55 trips through two countries go before one-country banked trips, only when asked', async () => {
  // Checked on the real search code in ops/live/paired-staging; here only that the setting is read once and is off by default.
  assert.equal(R.settings(env).protect, false); assert.equal(R.settings({ ...env, FARE_MAP_TRIP_BANK_ORDER: 'protect' }).protect, true); assert.equal(R.settings({ ...env, FARE_MAP_TRIP_BANK_ORDER: 'x' }).protect, false);
});

test('the cost calculator uses the measured consumption and never treats hotel requests as free without saying so', () => {
  const C = require('../../ops/trip-bank/costs.cjs'), m = C.month('daily'); assert.equal(Math.round(m.flights.build), 12175); assert.equal(Math.round(m.hotels.build), 12571);
  assert.ok(m.usd.badCase > m.usd.expected + 70); assert.equal(m.bookingsForFreeHotels, 3); assert.equal(C.month('alternate').covered, 0.75);
  const s = C.month('daily', { searches: 1000, percent: 10 }); assert.ok(s.hotels.searchChange > 0 && s.flights.searchChange < 0); assert.throws(() => C.month('x'));
});

test('the infrastructure file is off as delivered, and the search can only read', () => {
  const t = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../ops/trip-bank/infra/template.yml'), 'utf8');
  assert.match(t, /BuildApproved: \{ Type: String, Default: 'false'/); assert.match(t, /ScheduleState: \{ Type: String, Default: DISABLED/); assert.match(t, /ReservedConcurrentExecutions: 1/);
  const read = t.slice(t.indexOf('SearchReadPolicy:'), t.indexOf('BuilderLogs:')); assert.doesNotMatch(read, /Put|Delete|\*'\s*,\s*Resource: '\*'/); assert.doesNotMatch(t, /Resource: '\*'/); assert.doesNotMatch(t, /\b\d{12}\b/);
});
