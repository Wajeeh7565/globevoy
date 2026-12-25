'use strict';
// GV-TRIP-BANK-PROD-002: the background checker's runs, what happens to a search when the bank cannot be used, the emergency brake, the
// AWS file and the spending guard. No supplier and no AWS call. Whole searches are in trip-bank-search.test.cjs.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const D = '../../backend/services/domain/', ROOT = path.resolve(__dirname, '../..');
const M = require(D + 'trip-bank/memory'), J = require(D + 'trip-bank/build-job'), S = require(D + 'trip-bank/search'), W = require(D + 'opportunities/opportunity-world'), { createTable } = require('../../ops/trip-bank/benchmark/table.cjs');

const HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2027-01-10T00:17:00Z'), EVENT = { globevoyJob: 'trip-bank', everyHours: 4 };
const env = { FARE_MAP_TABLE: 'test-table', TRIP_BANK_BUILD: 'on', TRIP_BANK_BUILD_APPROVED: 'true' };
const home = W.resolveOrigin('Toronto (YYZ)'), all = W.buildCities(new Map()).cities, cities = new Map([...all].filter(([, c]) => ['lisbon-pt', 'madrid-es', 'porto-pt', 'paris-fr', 'mexico-city-mx'].includes(c.cityId)));
const calendar = now => { const rows = [], codes = [...cities.keys()], observedAt = new Date(now - DAY).toISOString(), far = c => cities.get(c).region === 'europe' ? 290 : 200;
  for (let d = 0; d < 28; d++) { const date = new Date(Date.parse('2027-02-01') + d * DAY).toISOString().slice(0, 10), add = (from, to, priceUsd) => rows.push({ from, to, date, priceUsd, observedAt, source: 'ignav-calendar' });
    for (const a of codes) { add('YTO', a, far(a)); add(a, 'YTO', far(a) - 10); for (const b of codes) if (a !== b && cities.get(a).region === cities.get(b).region) add(a, b, 45); } }
  return rows; };
// The month's counters, as the guard reports them. Half of the month is over; customers used 100 flights and 60 stays a day.
const counters = (over = {}) => async p => ({ start: NOW - 15 * DAY, end: NOW + 15 * DAY, limit: p === 'flights' ? 10000 : 6000, used: p === 'flights' ? 1500 : 900, purposes: {}, ...(typeof over === 'function' ? over(p) : over) });
function setup(over = {}) {
  const table = createTable({ root: ROOT }), asked = { legs: [], times: [], stays: [] }, logs = []; let time = over.now || NOW;
  const deps = { env, dynamo: table.dynamo, clock: () => time, log: x => logs.push(x), usage: counters(), loadInputs: async () => ({ origin: home, cities, rows: calendar(time), stayLevel: new Map(), stats: {} }), options: { maxStates: 3e5 },
    checkLeg: async l => { asked.legs.push(`${l.from}>${l.to}|${l.date}|${l.adults}`); asked.times.push(time); return { usd: (l.from === 'YTO' || l.to === 'YTO' ? 280 : 45) * l.adults, stops: 0, minutes: 400, lands: l.from === 'YTO' ? 1 : 0, observedAt: time }; },
    checkStay: async s => { asked.stays.push(s); return { usd: 71.37 * s.nights * s.rooms }; }, ...over.deps };
  return { table, asked, logs, deps, at: t => { time = t; }, run: (context = {}, event = EVENT) => J.handler(event, context, deps), rows: re => [...table.rows].filter(([pk]) => re.test(pk)).flatMap(([, l]) => [...l.values()]), load: () => { M._internal.reset(); return M.load('YTO', { env, dynamo: table.dynamo, cities, clock: () => time }); } };
}

// ---- the checker ---------------------------------------------------------------------------------------------------------
test('off, not approved, asked from the web or without an allowance of its own, the checker asks nobody and writes nothing', async () => {
  const s = setup(), run = (e, d = {}, event = EVENT) => J.handler(event, {}, { ...s.deps, env: { ...env, ...e }, ...d });
  for (const e of [{ TRIP_BANK_BUILD: '' }, { TRIP_BANK_BUILD_APPROVED: 'yes' }, { TRIP_BANK_BUILD_APPROVED: '' }]) assert.equal((await run(e)).reason, 'not-approved');
  assert.equal((await run({ FARE_MAP_TABLE: '' })).reason, 'no-table'); assert.equal((await run({}, { checkLeg: undefined })).reason, 'no-flight-allowance'); assert.equal((await run({}, { checkStay: undefined })).reason, 'no-hotel-allowance');
  for (const e of [{ ...EVENT, rawPath: '/x' }, { ...EVENT, requestContext: {} }, {}, null]) assert.equal((await run({}, {}, e)).reason, 'not-a-trip-bank-event');
  assert.equal(s.asked.legs.length + s.asked.stays.length, 0); assert.equal(s.table.rows.size, 0);
});

test('a run stays within its part of the day, saves what it found at once, and keeps no hotel price anywhere', async () => {
  const s = setup(), r = await s.run(); assert.equal(r.state, 'done'); assert.ok(r.spent.flights > 0 && r.spent.flights <= Math.ceil(J.DAILY.flights / 6)); assert.ok(r.spent.stays <= Math.ceil(J.DAILY.stays / 6)); assert.equal(r.attention, undefined);
  assert.equal(s.asked.legs.length, r.spent.flights); assert.equal(s.rows(/^TBLEG/).length, r.spent.flights); assert.equal(s.rows(/^TBPASS/).filter(x => !x.sk.S.startsWith('x')).length, r.passed); assert.ok(r.passed >= 2);
  const text = JSON.stringify([...s.table.rows.values()].map(l => [...l.values()])); for (let i = 1; i < 12; i++) assert.equal(text.includes((71.37 * i).toFixed(2)), false); assert.equal(/71\.37|hotel/i.test(JSON.stringify(s.logs)), false);
  const held = await s.load(); assert.equal(held.why, null); assert.ok(held.groups.size >= 2);
});

test('the day has an upper limit however often the checker runs, and the next day starts again', async () => {
  const s = setup(); for (let h = 0; h < 24; h += 4) { s.at(NOW + h * HOUR); await s.run(); } const day = s.asked.legs.length; assert.ok(day <= J.DAILY.flights && s.asked.stays.length <= J.DAILY.stays);
  for (let i = 0; i < 3; i++) await s.run(); assert.ok(s.asked.legs.length <= J.DAILY.flights, 'extra starts spend nothing more'); s.asked.legs.forEach((k, i) => { const before = s.asked.legs.lastIndexOf(k, i - 1); assert.ok(i < 1 || before < 0 || s.asked.times[i] - s.asked.times[before] >= 12 * HOUR, 'no flight is asked again within 12 hours'); });
  s.at(NOW + 24 * HOUR); const r = await s.run(); assert.equal(r.today.runs, 1); assert.ok(r.today.flights <= Math.ceil(J.DAILY.flights / 6));
});

test('no setting can raise the daily limit above the fixed maximum', async () => {
  const s = setup(); s.deps.env = { ...env, TRIP_BANK_DAILY_FLIGHTS: '99999', TRIP_BANK_DAILY_STAYS: '99999' }; s.deps.usage = counters({ limit: 1e7 }); const r = await s.run({}, { ...EVENT, everyHours: 24 }); assert.ok(r.spent.flights <= J.HARD.flights && r.spent.stays <= J.HARD.stays); assert.deepEqual(J.HARD, { flights: 400, stays: 600 });
});

test('customers come first: the checker gets only what the month is expected to leave, and stops when that is nothing', async () => {
  const day = 86400000, month = (used, purposes = {}, limit = 10000) => J.monthShare({ start: 0, end: 30 * day, limit, used, purposes }, 15 * day, 230);
  const calm = month(1500); assert.deepEqual([calm.customersADay, calm.aDay], [133, 400]); // 1,500 used in 15 days and 230 a day expected for 5 more: 132.5 a day; 9,500 - 1,500 - 15 x 132.5 is 400 a day
  assert.equal(month(6000).aDay, 0, 'customers alone will need the rest'); assert.ok(month(1500, { calendar: { used: 0, limit: 1000 } }).aDay < calm.aDay, 'the price calendar\'s part is left alone'); assert.ok(month(2500, { 'trip-bank': { used: 1000 } }).customersADay === calm.customersADay, 'its own use does not count as customers\'');
  const s = setup({ deps: { usage: counters({ used: 9200 }) } }), r = await s.run(); assert.deepEqual([r.state, r.why, s.asked.legs.length, s.asked.stays.length], ['done', 'nothing-left-for-now', 0, 0]); assert.deepEqual(r.attention, ['flights-month-nearly-used', 'stays-month-nearly-used']);
  const blind = setup({ deps: { usage: async () => null } }), b = await blind.run(); assert.deepEqual([b.ok, b.state, b.why, blind.asked.legs.length], [false, 'stopped', 'no-flights-counter', 0]);
});

test('two runs never work side by side, and a run that died frees its place later', async () => {
  const s = setup(); let release; const wait = new Promise(r => { release = r; }), load = s.deps.loadInputs; s.deps.loadInputs = async () => { await wait; return load(); };
  const first = s.run(); await new Promise(r => setTimeout(r, 20)); assert.equal((await s.run()).note, 'another run is working'); release(); assert.equal((await first).state, 'done');
  const d = setup(); d.deps.loadInputs = () => new Promise(() => {}); d.run(); await new Promise(r => setTimeout(r, 20)); d.deps.loadInputs = load; assert.equal((await d.run()).note, 'another run is working'); d.at(NOW + 17 * 60000); assert.equal((await d.run()).state, 'done');
});

test('a run cut off in the middle loses nothing: what it found stays, and the next run neither repeats it nor starts over', async () => {
  const s = setup(); let calls = 0; const r = await s.run({ getRemainingTimeInMillis: () => ++calls > 2 ? 60000 : 9e5 }); assert.equal(r.state, 'done'); assert.ok(r.checked >= 1 && r.checked <= 2, String(r.checked)); const before = s.asked.legs.slice(), kept = s.rows(/^TBPASS/).length;
  assert.equal(kept, r.checked); s.at(NOW + 4 * HOUR); await s.run(); assert.equal(s.asked.legs.slice(before.length).some(k => before.includes(k)), false); assert.ok(s.rows(/^TBPASS/).length > kept);
});

test('a supplier refusal, lost answers or an unexpected fault end the run, call for attention, and leave the bank as it is', async () => {
  for (const [over, why] of [[{ checkLeg: async () => { throw Error('supplier refused: 429'); } }, 'supplier refused: 429'], [{ checkLeg: async () => ({ retry: true }) }, 'five answers lost in a row'], [{ loadInputs: async () => { throw Object.assign(Error('secret detail'), { name: 'NetworkingError' }); } }, 'error-NetworkingError']]) {
    const s = setup(); await s.run(); const kept = s.rows(/^TBPASS/).length; Object.assign(s.deps, over); s.at(NOW + 4 * HOUR); const r = await s.run();
    assert.deepEqual([r.ok, r.state, r.why, r.attention], [false, 'stopped', why, [why]]); assert.equal(s.rows(/^TBPASS/).length, kept); assert.equal(JSON.stringify(s.logs).includes('secret detail'), false); assert.ok((await s.load()).groups.size >= 1);
  }
});

test('when the table does not answer, the checker asks nobody and calls for attention', async () => {
  const s = setup(); s.table.fail(true); const r = await s.run(); assert.deepEqual([r.ok, r.state, r.why, r.attention], [false, 'stopped', 'error-ServiceUnavailable', ['error-ServiceUnavailable']]); assert.equal(s.asked.legs.length, 0); assert.equal(s.logs.length, 1);
  s.table.fail(false); const put = s.table.dynamo.send; s.deps.dynamo = { send: c => c.input.Item ? Promise.reject(Object.assign(Error('x'), { name: 'ProvisionedThroughputExceededException' })) : put(c) }; const w = await s.run(); assert.equal(w.state, 'stopped'); assert.equal(s.asked.legs.length, 0, 'spending that cannot be written down is not started');
});

test('trips expire 36 hours after their flights were seen when the checker stops, and nothing is made younger', async () => {
  const s = setup(); await s.run(); s.at(NOW + 36 * HOUR - 60000); assert.ok((await s.load()).groups.size > 0); s.at(NOW + 36 * HOUR + 1000); assert.equal((await s.load()).groups.size, 0);
  const t = setup(); for (let h = 0; h <= 44; h += 4) { t.at(NOW + h * HOUR); await t.run(); const { groups } = await t.load(); for (const g of groups.values()) for (const v of g.variants.values()) assert.ok(v.until - (NOW + h * HOUR) > 0 && v.until <= Math.min(...v.legs.map(l => l.observedAt)) + 36 * HOUR); }
  assert.ok((await t.load()).groups.size > 0, 'with regular runs there is always something');
});

test('failing checks, empty pages and a nearly used month are reported, and old rows are removed', async () => {
  const s = setup(), page = (v, ago = HOUR) => M.row('TBASK#' + new Date(NOW - ago).toISOString().slice(0, 10), 'p' + Math.random(), { o: 'YTO', m: '2027-02', b: 2000, a: 1, s: [], ...v }, NOW - ago);
  await M.write([...Array.from({ length: 6 }, () => page({ n: 0, c: 4, p: 1 })), M.row('TBLEG#2026-12-25', 'old', [1], NOW - 16 * DAY), M.row('TBLEG#2026-12-28', 'kept', [1], NOW - 13 * DAY)], { env, dynamo: s.table.dynamo });
  const r = await s.run(); assert.deepEqual(r.attention, ['failing-checks', 'empty-pages']); assert.deepEqual(r.customers, { searches: 6, empty: 6, checks: 24, passed: 6 }); assert.equal(s.rows(/^TBLEG#2026-12-25/).length, 0); assert.equal(s.rows(/^TBLEG#2026-12-28/).length, 1);
});

// ---- the search when the bank cannot be used -------------------------------------------------------------------------------
test('whatever is wrong with the bank, the search gets V55\'s own answer, the very same object, and V55 ran once', async () => {
  const query = { origin: 'Toronto (YYZ)', budget: '3000', currency: 'CAD', adults: '1', month: '2027-02' }, base = { requested: { usableTripBudgetUsd: 1984.5, origin: { countryCode: 'CA' } }, pool: [{ tourId: 'v55', stops: [], legs: [] }], tours: [], diagnostics: { a: 1 } }, before = JSON.stringify(base); let runs = 0;
  const ask = async (load, over = {}, e = {}) => { const trace = {}; runs = 0; const r = await S.search({ ...query, ...over }, {}, { env: { ...env, ...e }, trace, load, v55Search: async () => { runs++; return base; } }); assert.equal(runs, 1); assert.equal(r, base); assert.equal(JSON.stringify(base), before); return trace.reason; };
  for (const why of ['brake', 'failing-checks', 'storage-error', 'slow-storage', 'no-storage']) assert.equal(await ask(async () => ({ why })), why);
  assert.equal(await ask(async () => { throw Error('x'); }), 'storage-error'); assert.equal(await ask(() => { throw Error('x'); }), 'error'); assert.equal(await ask(async () => ({ why: null, groups: 'broken' })), 'error');
  let reads = 0; const never = async () => { reads++; return { why: null }; }; assert.equal(await ask(never, { departureDate: '2027-02-03' }), 'exact-dates'); assert.equal(await ask(never, { children: '1' }), 'children'); assert.equal(await ask(never, { origin: 'Nowhere (QQQ)' }), 'origin'); assert.equal(await ask(never, {}, { FARE_MAP_REQUIRE_LIVE: 'false' }), 'live-check-not-required'); assert.equal(reads, 0, 'the memory is not even read');
});

test('an error of V55 itself is not hidden by the bank', async () => {
  await assert.rejects(S.search({ origin: 'Toronto (YYZ)', budget: '3000', currency: 'CAD', adults: '1' }, {}, { env, load: async () => ({ why: 'brake' }), v55Search: async () => { throw Error('v55 fault'); } }), /v55 fault/);
});

test('the log line holds counts only, and lost answers do not count against the bank', () => {
  const trip = (...c) => ({ stops: c.map(([cityId, countryCode]) => ({ cityId, countryCode, hotel: { name: 'Private Hotel' } })) }), a = trip(['lisbon-pt', 'PT'], ['madrid-es', 'ES']), b = trip(['rome-it', 'IT']);
  const telemetry = { attempts: [{ cities: ['lisbon-pt', 'madrid-es'], reason: 'ok', shown: true }, { cities: ['rome-it'], reason: 'ok', shown: true }, { cities: ['oslo-no'], reason: 'stopped-live-check-time-limit' }, { cities: ['porto-pt'], reason: 'fare-map-live-hotels-exceed-protected-budget' }] };
  const r = S.summary({ trace: { reason: 'used', banked: new Set(['lisbon-pt>madrid-es', 'oslo-no', 'porto-pt']) }, query: { budget: '3100', month: '2027-02', gid: 'guest-1', adults: '2' }, result: { tour: a, tours: [a, b] }, telemetry, ms: 9000.4 });
  assert.deepEqual([r.trips, r.checks, r.passed, r.places], [2, 2, 1, ['lisbon-pt', 'madrid-es', 'rome-it']]); const l = r.line; assert.deepEqual([l.bank, l.adults, l.trips, l.fromBank, l.multiCountry, l.checks, l.bankChecks, l.bankPassed, l.noAnswer, l.ms], ['used', 2, 2, 1, 1, 4, 2, 1, 1, 9000]);
  assert.equal(/3100|guest-1|Private|lisbon|2027-02/.test(JSON.stringify(l)), false);
});

// ---- emergency brake -------------------------------------------------------------------------------------------------------
test('the brake works within a minute for searches and for the checker, needs a name, and can be released', async () => {
  const { main } = require('../../ops/trip-bank/brake.cjs'), s = setup(), out = []; await s.run(); let time = NOW + HOUR; const o = { env, dynamo: s.table.dynamo, cities, clock: () => time }, tool = (...a) => main([...a, '--table', 'test-table'], { dynamo: s.table.dynamo, log: x => out.push(x), now: () => time });
  M._internal.reset(); assert.equal((await M.load('YTO', o)).why, null); await assert.rejects(tool('on'), /--by/); await assert.rejects(tool('stop', '--by', 'Owner'), /on, off or status/);
  const on = await tool('on', '--by', 'Owner'); assert.deepEqual(on.brake, { on: true, by: 'Owner', since: new Date(time).toISOString() }); time += 61000; assert.equal((await M.load('YTO', o)).why, 'brake');
  s.at(time); const asked = s.asked.legs.length; assert.equal((await s.run()).state, 'brake'); assert.equal(s.asked.legs.length, asked, 'the checker asks nobody');
  assert.equal((await tool('off', '--by', 'Owner')).brake.on, false); time += 61000; const back = await M.load('YTO', o); assert.equal(back.why, null); assert.ok(back.groups.size > 0, 'the trips were not thrown away');
  const st = await tool('status'); assert.ok(st.trips.ready > 0 && st.trips.forTwo >= 0 && st.checker.flights === asked); assert.equal(/lisbon|madrid|71/.test(out.join()), false, 'counts only');
});

test('the brake tool can only read, and write single rows, through the owner\'s own AWS sign-in', async () => {
  const { cliTable } = require('../../ops/trip-bank/brake.cjs'), store = require(D + 'fare-map/fare-map-store'), calls = [], t = cliTable({ region: 'us-east-2', run: a => { calls.push(a); return '{"Items":[]}'; } });
  await t.send(store._internal.cmd('QueryCommand', { TableName: 'x' })); assert.deepEqual(calls[0].slice(0, 4), ['dynamodb', 'query', '--region', 'us-east-2']); for (const c of ['DeleteItemCommand', 'UpdateItemCommand', 'TransactWriteItemsCommand']) await assert.rejects(t.send({ constructor: { name: c }, input: {} }), /not allowed/); assert.equal(calls.length, 1);
});

// ---- AWS and money -----------------------------------------------------------------------------------------------------------
const template = fs.readFileSync(path.join(ROOT, 'ops/trip-bank/infra/template.yml'), 'utf8');
test('the AWS file is off as delivered, changes nothing of the website, and holds no private name', () => {
  assert.match(template, /BuildApproved: \{ Type: String, Default: 'false'/); assert.match(template, /ScheduleState: \{ Type: String, Default: DISABLED/); assert.match(template, /ReservedConcurrentExecutions: 1 /); assert.doesNotMatch(template, /Resource: '\*'/); assert.doesNotMatch(template, /\b\d{12}\b/); assert.doesNotMatch(template, /\.(com|net|io)\b(?<!amazonaws\.com)/);
  assert.deepEqual([...template.matchAll(/Type: (AWS::(?:S3|DynamoDB|SQS|EC2|RDS|IAM::ManagedPolicy)[\w:]*)/g)].map(m => m[1]), []); assert.equal((template.match(/AWS::Lambda::Function$/gm) || []).length, 1); assert.match(template, /Handler: services\/domain\/trip-bank\/build-job\.handler/); assert.equal(typeof J.handler, 'function');
  assert.match(template, /MaximumRetryAttempts: 0, MaximumEventAgeInSeconds/); assert.match(template, /DailyFlights: \{ Type: Number, Default: 75, MinValue: 0, MaxValue: 400/); assert.deepEqual(J.DAILY, { flights: 75, stays: 60 });
  assert.equal(JSON.parse(template.match(/Input: '(\{.*?\})'/)[1]).everyHours, 4); assert.match(template, /cron\(17 0\/4 \* \* \? \*\)/);
});

test('the website alarms count the log lines the search really writes', () => {
  const { summary } = require(D + 'trip-bank/search'), pattern = name => JSON.parse('"' + template.match(new RegExp(`\\n  ${name}:[\\s\\S]*?FilterPattern: '([^\\n]*)'`))[1].replace(/\\?"/g, m => m === '"' ? '\\u0001' : '\\u0002') + '"');
  const hits = (name, line) => { const terms = [...pattern(name).matchAll(/([?-]?)\u0001(.*?)\u0001/g)].map(m => [m[1], m[2].replace(/\u0002/g, '"')]), any = terms.filter(t => t[0] === '?'); assert.ok(terms.length); return terms.every(([k, x]) => k === '?' || line.includes(x) === (k !== '-')) && (!any.length || any.some(([, x]) => line.includes(x))); };
  const trip = { stops: [{ cityId: 'a', countryCode: 'PT' }] }, line = (result, reason = 'used', attempts = []) => JSON.stringify(summary({ trace: { reason, banked: new Set() }, query: { adults: 1 }, result, telemetry: { attempts }, ms: 9 }).line);
  const good = line({ tour: trip }), empty = line({}), aside = line({ tour: trip }, 'storage-error'), refused = line({}, 'used', [{ reason: 'ignav-quota-exhausted' }]);
  const table = { SiteSearches: [good, empty, aside, refused], SiteEmpty: [empty, refused], SiteAside: [aside], SiteRefused: [refused] };
  for (const [name, expected] of Object.entries(table)) assert.deepEqual([good, empty, aside, refused].filter(l => hits(name, l)), expected, name);
  const warn = (threshold, window = 'billing') => JSON.stringify({ event: 'ignav-usage', action: 'quota-warning', endpoint: 'fare', window, used: 1, allowance: 1, threshold });
  assert.equal(hits('SiteLimits', warn(80)), true); assert.equal(hits('SiteLimits', warn(50)), false); assert.equal(hits('SiteLimits', warn(80, 'daily')), false);
  assert.doesNotMatch(template, /FunctionName: !Ref WebsiteFunction|AWS::Lambda::Permission/); assert.match(template, /AlertEmail: \{ Type: String, Default: ''/);
});

test('the checker\'s role reaches exactly the rows it reads and writes', async () => {
  const lists = [...template.matchAll(/'dynamodb:LeadingKeys': \[([^\]]*)\]/g)].map(m => m[1].match(/[^', ]+/g)), allowed = (list, pk) => list.some(p => p.endsWith('*') ? pk.startsWith(p.slice(0, -1)) : pk === p), [reads, writes] = lists, seen = { read: new Set(), write: new Set() };
  const s = setup(), real = s.table.dynamo; s.deps.dynamo = { send: c => { const i = c.input; if (i.RequestItems) for (const r of Object.values(i.RequestItems).flat()) seen.write.add((r.PutRequest?.Item || r.DeleteRequest.Key).pk.S); if (i.Item) seen.write.add(i.Item.pk.S); const q = i.ExpressionAttributeValues?.[':pk']?.S || i.Key?.pk?.S; if (q) seen.read.add(q); return real.send(c); } };
  s.deps.loadInputs = async x => { await require(D + 'trip-bank/inputs').load({ ...x, env: { ...env, PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on' } }).catch(e => assert.match(e.message, /no saved fares/)); return { origin: home, cities, rows: calendar(NOW), stayLevel: new Map(), stats: {} }; };
  assert.equal((await s.run()).state, 'done'); assert.ok(seen.read.size > 100 && seen.write.size >= 3);
  for (const pk of seen.read) assert.ok(allowed(reads, pk), 'read ' + pk); for (const pk of seen.write) assert.ok(allowed(writes, pk), 'write ' + pk); assert.deepEqual(reads.filter(p => ![...seen.read].some(pk => allowed([p], pk))), [], 'nothing it does not need');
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
