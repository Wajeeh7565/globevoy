'use strict';
// GV-TRIP-BANK-AIRPORT-001: the background checker asks for the airport a customer's own live check asks for, and a saved flight price counts
// only for the airport it was asked at. Buenos Aires was asked at Aeroparque (AEP) while customers are checked at Ezeiza (EZE).
// Suppliers are pretended; no network and no AWS call.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const D = '../../backend/services/domain/', ROOT = path.resolve(__dirname, '../..');
const K = require(D + 'trip-bank/supplier-checks'), M = require(D + 'trip-bank/memory'), C = require(D + 'trip-bank/compete'), J = require(D + 'trip-bank/build-job'), W = require(D + 'opportunities/opportunity-world');
const I = require(D + 'fare-map/fare-map-optimizer')._internal, graph = require(D + 'routing/global-route-graph')._internal, { endpointCode } = require(D + 'live-fares/ignav-live-fares'), { AIRPORT_CORRECTIONS } = require(D + 'routing/airport-corrections');
const plan = require('../../ops/planner-v2/calendar-plan/calendar-gap-plan.cjs'), { pretend } = require('../../ops/live/paired-staging/engine.cjs'), { createTable } = require('../../ops/trip-bank/benchmark/table.cjs'), BANK = require('../../backend/data/trip-bank-cities.json').cities;

const HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2027-01-10T00:17:00Z'), home = W.resolveOrigin('Toronto (YYZ)'), all = W.buildCities(new Map()).cities, city = id => [...all.values()].find(c => c.cityId === id);
const byId = new Map(I.rows().map(r => [r.unifiedRegistry?.cityId, r])), customerAirport = r => endpointCode({ airportCode: graph.destinationRecord(r, 4).airportCode });
const answer = send => ({ sent: [], fetch: async function (url, init) { const b = JSON.parse(init.body); this.sent.push([b.origin, b.destination]); return send(url, init, b); } });
const empty = { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [] }) };
// What the checker really sends for one question.
async function asked(from, to, env = {}) { const a = answer(async () => empty); await K.checkLeg({ from, to, date: '2099-02-04', adults: 2 }, { env, key: 'k', fetch: a.fetch.bind(a) }); assert.equal(a.sent.length, 1, 'one request'); return a.sent[0]; }

test('Buenos Aires is asked at Ezeiza in both directions; named airports stay as they are', async () => {
  assert.deepEqual(await asked('YTO', 'BUE'), ['YYZ', 'EZE']); assert.deepEqual(await asked('BUE', 'YTO'), ['EZE', 'YYZ']);
  assert.deepEqual(await asked('SCL', 'BUE'), ['SCL', 'EZE']);
  for (const [code, own] of [['AEP', 'AEP'], ['EZE', 'EZE'], ['LIN', 'LIN'], ['CIA', 'CIA'], ['TFN', 'TFN']]) assert.deepEqual(await asked(code, 'YTO'), [own, 'YYZ'], `${code} was named, so it is asked`);
  assert.deepEqual(await asked('YTO', 'BUE', { ROUTE_AIRPORT_CORRECTIONS: 'off' }), ['YYZ', 'AEP'], 'one switch for the page and the checker');
});

test('in every city the checker, the customer\'s live check and the price calendar use the same airport', () => {
  const eligible = I.rows().filter(I.eligible);
  for (const r of eligible) {
    const u = r.unifiedRegistry, o = u.origin || {}, code = I.code(r), checker = K.airportFor(code);
    assert.equal(checker, customerAirport(r), u.cityId);
    assert.equal(checker, plan.requestAirport({ cityId: u.cityId, market: code, preferredAirport: o.preferredAirportCode, airports: o.airportCodes }).airport, u.cityId + ' calendar');
    if (checker !== endpointCode({ code })) assert.ok(AIRPORT_CORRECTIONS[u.cityId], 'only where a correction is written down');
  }
  assert.ok(eligible.length > 300);
  const own = BANK.filter(id => { const r = byId.get(id); return K.airportFor(I.code(r)) !== endpointCode({ code: I.code(r) }); });
  assert.equal(BANK.length, 61); assert.deepEqual(own, ['buenos-aires-ar'], 'the only one of the 61 cities whose airport changes');
});

// ---- saved prices ------------------------------------------------------------------------------------------------------
const row = (sk, usd, at = NOW - HOUR) => ({ sk, at, v: [usd, 1, 900, 1, at] }), dates = ['2027-02-03', '2027-02-10'];
const tour = id => { const c = city(id); return { stops: [{ cityId: id, city: c.name, countryCode: c.countryCode, latitude: c.lat, longitude: c.lon }], legs: [['YTO', c.code], [c.code, 'YTO']].map(([origin, destination], i) => ({ departureDate: dates[i], estimatedTransportUsd: 420, providerDateEvidence: { origin, destination } })), totalHotelEstimateUsd: 250, usableTripBudgetUsd: 2500, fareMap: { opportunity: {} } }; };

test('an answer saved for Aeroparque no longer hides or prices a customer\'s trip through Ezeiza', () => {
  const BA = tour('buenos-aires-ar'), chance = (rows, t = BA) => C.odds({ origin: home, legs: M.toLegs(rows, NOW) })(t), plain = chance([]);
  assert.ok(plain > 0.2); assert.equal(chance([row(`YTO>BUE|${dates[0]}|1`, 0)]), plain, 'saved before the repair: "no flight" at Aeroparque'); assert.equal(chance([row(`YTO>BUE|${dates[0]}|1`, 90)]), plain, 'nor its price');
  const now = M.legKey('YTO', 'BUE', dates[0], 1); assert.equal(chance([row(now, 0)]), 0.02, 'what Ezeiza said counts'); assert.equal(chance([row(now, 0, NOW - 36 * HOUR)]), plain, 'for 36 hours, as before');
  assert.equal(M.legKey('YTO', 'LIS', dates[0], 1), `YTO>LIS|${dates[0]}|1`, 'every other city keeps its saved prices'); assert.equal(M.legKey('YTO', 'AEP', dates[0], 1), `YTO>AEP|${dates[0]}|1`);
  const old = process.env.ROUTE_AIRPORT_CORRECTIONS; process.env.ROUTE_AIRPORT_CORRECTIONS = 'off'; try { assert.equal(M.legKey('YTO', 'BUE', dates[0], 1), `YTO>BUE|${dates[0]}|1`); } finally { if (old === undefined) delete process.env.ROUTE_AIRPORT_CORRECTIONS; else process.env.ROUTE_AIRPORT_CORRECTIONS = old; }
});

test('a trip remembered or refused with Aeroparque flights is not used again; other trips are', () => {
  const trip = (id, code) => ({ cities: [id], adults: 1, lands: [1], totalUsd: 900, legs: [['YTO', code], [code, 'YTO']].map(([from, to], i) => ({ from, to, date: dates[i], usd: 300, stops: 1, minutes: 900, observedAt: NOW - HOUR })) });
  const value = t => JSON.parse(M.passRow('YTO', t, NOW).v.S), BA = value(trip('buenos-aires-ar', 'BUE')), LIS = value(trip('lisbon-pt', 'LIS')), { p, ...before } = BA;
  assert.equal(p, 'EZE'); assert.equal('p' in LIS, false); assert.equal(M.toGroups([before], all, NOW).size, 0); assert.equal(M.toGroups([BA], all, NOW).size, 1); assert.equal(M.toGroups([LIS], all, NOW).size, 1);
  const short = x => require('node:crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24), was = id => short([[id], dates, 1]);
  assert.notEqual(M.tripKey(['buenos-aires-ar'], dates, 1), was('buenos-aires-ar')); assert.equal(M.tripKey(['lisbon-pt'], dates, 1), was('lisbon-pt'));
});

// ---- a whole run ---------------------------------------------------------------------------------------------------------
test('a run finds Buenos Aires trips where only Ezeiza has flights, with no more requests than allowed', async () => {
  const cities = new Map([['BUE', { ...city('buenos-aires-ar'), nightlyUsd: 40, stayMin: 7, stayMax: 9 }]]), rows = []; for (let d = 0; d < 28; d++) for (const [from, to] of [['YTO', 'BUE'], ['BUE', 'YTO']]) rows.push({ from, to, date: new Date(Date.parse('2027-02-01') + d * DAY).toISOString().slice(0, 10), priceUsd: 380, observedAt: new Date(NOW - DAY).toISOString(), source: 'ignav-calendar' });
  const table = createTable({ root: ROOT }), env = { FARE_MAP_TABLE: 'test-table', TRIP_BANK_BUILD: 'on', TRIP_BANK_BUILD_APPROVED: 'true' }, a = answer(async (_, __, b) => b.origin === 'EZE' || b.destination === 'EZE' ? { ...empty, text: async () => JSON.stringify(pretend('ignav', b, 520 * b.adults)) } : empty);
  const checkLeg = async l => { const x = await K.checkLeg(l, { env: {}, key: 'k', fetch: a.fetch.bind(a) }); return x.usd ? { ...x, observedAt: NOW } : x; };
  const r = await J.handler({ globevoyJob: 'trip-bank', everyHours: 4 }, {}, { env, dynamo: table.dynamo, clock: () => NOW, log: () => {}, usage: async p => ({ start: NOW - 15 * DAY, end: NOW + 15 * DAY, limit: p === 'flights' ? 10000 : 6000, used: 900, purposes: {} }), loadInputs: async () => ({ origin: home, cities, rows, stayLevel: new Map(), stats: {} }), options: { maxStates: 3e5 }, checkLeg, checkStay: async s => ({ usd: 40 * s.nights * s.rooms }) });
  assert.equal(r.state, 'done'); assert.ok(r.passed >= 1, JSON.stringify(r.failed)); assert.equal(r.failed['no-flight'], undefined);
  assert.equal(a.sent.length, r.spent.flights); assert.ok(r.spent.flights <= Math.ceil(J.DAILY.flights / 6)); assert.ok(a.sent.every(([from, to]) => from === 'EZE' || to === 'EZE'));
  M._internal.reset(); const held = await M.load('YTO', { env, dynamo: table.dynamo, cities, clock: () => NOW }); assert.ok(held.groups.size >= 1, 'a customer can get it'); M._internal.reset();
});
