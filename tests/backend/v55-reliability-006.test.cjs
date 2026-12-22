'use strict';
// GV-REC-RELIABILITY-006. Offline regressions; every change is behind its own flag, off by default.
const test = require('node:test'), assert = require('node:assert/strict');
const D = '../../backend/services/domain/';
const memory = require(D + 'live-fares/check-outcome-memory'), session = require(D + 'live-fares/verification-session');
const optimizer = require(D + 'fare-map/fare-map-optimizer'), dates = require(D + 'fare-map/fare-map-dates');

const NOW = Date.parse('2026-12-21T12:00:00Z'), DAY = 86400000, ON = { FARE_MAP_CHECK_MEMORY: 'on', FARE_MAP_TABLE: 'fixture-table' };
const party = { adults: 1, currency: 'CAD' };
const legs = [{ from: { code: 'YYZ' }, to: { code: 'LIS' }, departureDate: '2027-02-01' }, { from: { code: 'LIS' }, to: { code: 'YYZ' }, departureDate: '2027-02-08' }];
const check = (outcome, reason, protectedUsd = 1000) => ({ cities: ['aruba-aw'], stayOutcomes: [outcome], reason, legs, planned: { protectedUsd } });
const I = memory._internal;

test('check memory: two definitive empty hotel replies pause a city; timeouts and errors never count', () => {
  let s = I.learn(I.empty(), [check('rates-inventory-unavailable')], party, NOW);
  assert.equal(memory.pausedCities(s, NOW).size, 0, 'one reply is not enough');
  s = I.learn(s, [check('rates-empty-offers')], party, NOW);
  assert.deepEqual([...memory.pausedCities(s, NOW)], ['aruba-aw']);
  assert.equal(memory.pausedCities(s, NOW + 2 * DAY + 1).size, 0, 'it is tried again after two days');
  for (const o of ['rates-timeout', 'rates-deadline', 'provider-error', undefined]) assert.equal(I.learn(I.empty(), [check(o), check(o)], party, NOW), null, String(o));
});

test('check memory: the pause is at most 7 days and one live hotel clears it', () => {
  let s = I.empty(); for (let i = 0; i < 40; i++) s = I.learn(s, [check('rates-empty-offers')], party, NOW);
  assert.equal(memory.pausedCities(s, NOW + 7 * DAY - 1).size, 1);
  assert.equal(memory.pausedCities(s, NOW + 7 * DAY + 1).size, 0);
  assert.equal(memory.pausedCities(I.learn(s, [check('ok')], party, NOW), NOW).size, 0);
});

test('check memory: a price refusal counts only for the same plan and party, the same or a smaller budget, and 24 hours', () => {
  const s = I.learn(I.empty(), [check('ok', 'fare-map-confirmed-flights-exceed-protected-budget', 1000)], party, NOW), t = usd => ({ legs, usableTripBudgetUsd: usd });
  assert.equal(memory.refusedPlan(s, t(1000), party, NOW), true);
  assert.equal(memory.refusedPlan(s, t(900), party, NOW), true);
  assert.equal(memory.refusedPlan(s, t(1001), party, NOW), false, 'a larger budget is checked');
  assert.equal(memory.refusedPlan(s, t(1000), { ...party, adults: 2 }, NOW), false);
  assert.equal(memory.refusedPlan(s, { legs: [{ ...legs[0], departureDate: '2027-02-02' }, legs[1]], usableTripBudgetUsd: 1000 }, party, NOW), false);
  assert.equal(memory.refusedPlan(s, t(1000), party, NOW + DAY), false);
  assert.equal(memory.refusedPlan(I.learn(I.empty(), [check('ok', 'verification-deadline')], party, NOW), t(1), party, NOW), false, 'a timeout is not a refusal');
});

test('check memory: off reads and writes nothing; an unread state is never overwritten; a failed write is ignored', async () => {
  I.reset(); const calls = [], client = reply => ({ async send(c) { calls.push(c.input.Item ? 'put' : 'get'); return reply(c); } });
  assert.equal(await memory.record([check('rates-empty-offers')], party, { env: { FARE_MAP_TABLE: 'fixture-table' }, dynamo: client(() => ({})) }), false);
  assert.deepEqual(await memory.load({ env: { FARE_MAP_TABLE: 'fixture-table' }, dynamo: client(() => ({})) }), I.empty());
  assert.deepEqual(calls, []);
  assert.equal(await memory.record([check('rates-empty-offers')], party, { env: ON, dynamo: client(() => { throw new Error('x'); }) }), false);
  assert.deepEqual(calls, ['get']);
  I.reset(); let saved; calls.length = 0;
  assert.equal(await memory.record([check('rates-empty-offers')], party, { env: ON, dynamo: client(c => { if (c.input.Item) saved = c.input.Item; return {}; }) }), true);
  assert.deepEqual(Object.keys(JSON.parse(saved.state.S).cities), ['aruba-aw']);
  assert.ok(!/YYZ|LIS|CAD/.test(saved.state.S), 'plans are stored as hashes only');
  I.reset();
});

const plan = (flights, hotels, extra = {}) => ({ usableTripBudgetUsd: 1000, totalFlightEstimateUsd: flights, totalHotelEstimateUsd: hotels, ...extra });
test('likely to price: the line is 1.1 of the protected limit at live-like prices, and the flag is off by default', () => {
  assert.equal(session.likelyFirstOn({}), false); assert.equal(session.likelyFirstOn({ FARE_MAP_LIKELY_FIRST: 'on' }), true);
  const low = plan(400, 300), high = plan(700, 400);
  assert.ok(session.projectedUse(low, {}) <= 1.1 && session.projectedUse(high, {}) > 1.1);
  assert.equal(session.unlikelyToPrice(low, {}), false); assert.equal(session.unlikelyToPrice(high, {}), true);
});

// City sweep, with stored daily dates served the way DynamoDB returns them.
const fare = (origin, destination, departureDate, priceUsd) => ({ origin, destination, month: departureDate.slice(0, 7), departureDate, priceUsd, source: 'travelpayouts-cached', observedAt: '2026-12-21T02:00:00Z', stops: 0, durationMinutes: null });
const BASE = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'offline', FARE_MAP_EXPERIENCE: 'on', FARE_MAP_DESTINATION_DISCOVERY: 'on', FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on',
  FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_ROUTE_DATES: 'on', FARE_MAP_VISITOR_VARIETY: 'on' };
function world(monthly, daily) {
  const seen = [], items = new Map();
  for (const f of daily) { const k = `D#${f.origin}#${f.month}|${f.destination}`; items.set(k, [...(items.get(k) || []), f]); }
  const item = (k, rows) => ({ pk: { S: k.split('|')[0] }, sk: { S: k.split('|')[1] }, d: { S: dates.pack(rows) }, observedAt: { S: '2026-12-21T02:00:00Z' }, ttl: { N: String(NOW / 1000 + DAY / 1000) } });
  const dynamo = { async send(c) { const i = c.input, pk = i.ExpressionAttributeValues?.[':pk']?.S; seen.push(pk || i.Key?.pk?.S);
    if (pk) return { Items: [...items].filter(([k]) => k.startsWith(pk + '|')).map(([k, v]) => item(k, v)) };
    const k = i.Key?.pk?.S + '|' + i.Key?.sk?.S; return items.has(k) ? { Item: item(k, items.get(k)) } : {}; } };
  return { seen, run: (env = {}, query = {}, options = {}) => optimizer.search({ origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1, varietySeed: 'one', ...query },
    { env: { ...BASE, ...env }, now: NOW, clock: () => NOW, readRoutes: async (o, m) => monthly.filter(f => f.origin === o && f.month === m), dynamo, hotelRatios: new Map(), verificationPool: true, allowCityExpansion: true, ...options }) };
}
const everyTrip = r => ['pool', 'singleCityBackups', 'fallbackBackups', 'rescueBackups'].flatMap(k => r[k] || []);
const singles = r => new Set(everyTrip(r).filter(t => t.stops.length === 1).map(t => t.stops[0].airportCode || t.stops[0].code));
// A narrow beam stands in for the real one, where hundreds of first stops compete.
const CITIES = ['LIS', 'DUB', 'MAD', 'BCN', 'CUN', 'MEX', 'PAR', 'ROM', 'ATH', 'LAS', 'MIL', 'PRG'];
const monthly = CITIES.map((c, i) => fare('YTO', c, '2027-01-10', 180 + i * 4));
const daily = CITIES.flatMap((c, i) => [fare('YTO', c, '2027-01-12', 185 + i * 4), fare(c, 'YTO', '2027-01-18', 150)]);

test('city sweep: affordable cities the search dropped are offered on real stored dates', async () => {
  const w = world(monthly, daily), options = { beamWidth: 7, maxReads: 8 };
  const before = await w.run({}, {}, options), after = await w.run({ FARE_MAP_CITY_SWEEP: 'on' }, {}, options);
  assert.equal(before.diagnostics.citySweep, undefined);
  assert.ok(after.diagnostics.citySweep.completed > 0, JSON.stringify(after.diagnostics.citySweep));
  assert.ok(singles(after).size >= singles(before).size, [...singles(after)].join());
  const swept = everyTrip(after).filter(t => t.stops.length === 1 && t.legs[0].departureDate === '2027-01-12');
  assert.ok(swept.length > 0);
  for (const t of swept) { assert.equal(t.legs[1].departureDate, '2027-01-18'); assert.equal(t.providerVerificationRequired, true); assert.ok(t.estimatedTotalUsd <= t.usableTripBudgetUsd); }
});

test('city sweep: reads stay inside the cap, and a failed read leaves the search working', async () => {
  const w = world(monthly, daily), r = await w.run({ FARE_MAP_CITY_SWEEP: 'on', FARE_MAP_CITY_SWEEP_CITIES: '3' }, {}, { beamWidth: 7, maxReads: 8 });
  assert.ok(r.diagnostics.citySweep.checked <= 3 && r.diagnostics.citySweep.reads <= 6);
  const broken = await w.run({ FARE_MAP_CITY_SWEEP: 'on' }, {}, { beamWidth: 7, maxReads: 8, dynamo: { async send() { throw new Error('down'); } } });
  assert.equal(broken.diagnostics.citySweep.completed, 0); assert.ok(broken.diagnostics.citySweepErrors > 0);
});

test('city sweep: a collected Ignav calendar day home completes a city that has no free stored date home', async () => {
  const w = world([fare('YTO', 'LIS', '2027-01-12', 190)], [fare('YTO', 'LIS', '2027-01-12', 190)]);
  const cell = { ...fare('LIS', 'YTO', '2027-01-19', 205), source: 'ignav-calendar', estimateOnly: true, observedAt: '2026-12-20T12:00:00Z' };
  const r = await w.run({ FARE_MAP_CITY_SWEEP: 'on' }, { budget: 2500 }, { discoveryRows: new Map([['LIS#2027-01', [cell]]]) });
  const trip = everyTrip(r).find(t => t.legs.at(-1).departureDate === '2027-01-19');
  assert.ok(trip, 'the calendar date is used'); assert.equal(trip.providerVerificationRequired, true);
});

test('paused cities are not proposed', async () => {
  const w = world(monthly, daily), id = everyTrip(await w.run())[0].stops[0].cityId;
  const r = await w.run({}, {}, { pausedCities: new Set([id]) });
  assert.ok(everyTrip(r).every(t => t.stops.every(s => s.cityId !== id)));
});

test('flags unset or off: the same trips as today', async () => {
  const w = world(monthly, daily), a = await w.run(), b = await w.run({ FARE_MAP_CITY_SWEEP: 'off', FARE_MAP_LIKELY_FIRST: 'off', FARE_MAP_SAFE_SLOT_VARIETY: 'off', FARE_MAP_CHECK_MEMORY: 'off' });
  for (const k of ['pool', 'fallbackBackups', 'rescueBackups']) assert.deepEqual(a[k], b[k], k);
});

test('return-date plan: only months without a stored date home are requested, in events of at most 14', async () => {
  const { gaps, events } = await import('../../ops/fare-map/plan-return-dates.mjs');
  const snapshot = { partitions: { 'YTO|2027-01': [fare('YTO', 'LIS', '2027-01-12', 190), fare('YTO', 'DUB', '2027-01-12', 190), fare('YTO', 'MAD', '2027-01-12', 2000)] }, packedDates: { 'DUB>YTO|2027-01': { d: 'x' } } };
  const jobs = gaps(snapshot, { budgetUsd: 1837, months: ['2027-01'], homes: { YTO: 'YYZ' } });
  assert.deepEqual(jobs.map(j => [j.from, j.to, j.month]), [['LIS', 'YYZ', '2027-01']]);
  const many = events(Array.from({ length: 30 }, () => jobs[0]));
  assert.deepEqual(many.map(e => e.jobs.length), [14, 14, 2]); assert.equal(new Set(many.map(e => e.runId)).size, 3);
});

// The whole page, through the real trip builder.
const { pageOf, codes } = require('./fixtures/reliability-page.cjs');
const PAGE = [['CUN', 190], ['MEX', 185], ['LAS', 195], ['MIA', 180]].flatMap(([c, p]) => [fare('YTO', c, '2027-01-10', p), fare(c, 'YTO', '2027-01-16', p)]);
const stored = state => ({ async send(c) { return c?.input?.Key?.pk?.S === 'MEM#checks' ? { Item: { state: { S: JSON.stringify(state) } } } : {}; } });

test('page: a plan refused on price in the last day is skipped, and is still checked when nothing else is left', async () => {
  I.reset(); const first = await pageOf(PAGE, { FARE_MAP_CHECK_MEMORY: 'on' }), trip = first.r.tours[0];
  assert.ok(trip); const key = I.planKey(trip.legs, { adults: 1, children: 0, rooms: 1, currency: 'CAD' });
  I.reset(); const next = await pageOf(PAGE, { FARE_MAP_CHECK_MEMORY: 'on' }, { dynamo: stored({ cities: {}, plans: { [key]: [Date.now(), 1e6] } }) });
  assert.ok(next.r.tours.length > 0);
  assert.ok(!next.r.tours.some(t => I.planKey(t.legs, { adults: 1, children: 0, rooms: 1, currency: 'CAD' }) === key));
  const lone = PAGE.slice(0, 2); I.reset(); const one = await pageOf(lone, { FARE_MAP_CHECK_MEMORY: 'on' });
  const plans = Object.fromEntries(one.r.tours.map(t => [I.planKey(t.legs, { adults: 1, children: 0, rooms: 1, currency: 'CAD' }), [Date.now(), 1e6]]));
  I.reset(); assert.equal((await pageOf(lone, { FARE_MAP_CHECK_MEMORY: 'on' }, { dynamo: stored({ cities: {}, plans }) })).r.tours.length, one.r.tours.length);
  I.reset();
});

test('page: with rotation on, visitors start with different fitting cities and one visitor keeps the same order', async () => {
  const lead = async (visitorId, env) => (await pageOf(PAGE, env, { query: { visitorId } })).checked.join();
  const on = { FARE_MAP_SAFE_SLOT_VARIETY: 'on' }, ids = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'], a = [], b = [];
  for (const id of ids) { a.push(await lead(id, on)); b.push(await lead(id, {})); }
  assert.equal(await lead('a1', on), a[0]);
  assert.ok(new Set(a.map(x => x.split(',')[0])).size > new Set(b.map(x => x.split(',')[0])).size, a.map(x => x.split(',')[0]) + ' / ' + b.map(x => x.split(',')[0]));
});
