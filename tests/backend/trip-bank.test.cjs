'use strict';
// GV-TRIP-BANK-PROD-002: the trip bank's memory, how its trips compete with V55's, and how the background checker chooses. No supplier and
// no AWS call. The bank as a file and its daily build (GV-REC-BREAKTHROUGH-010, GV-TRIP-BANK-PROD-001) are gone from this version, their
// tests with them; both are kept on branch release/trip-bank-prod-001. The tests of the December tools that stay are at the end, unchanged.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const D = '../../backend/services/domain/';
const M = require(D + 'trip-bank/memory'), C = require(D + 'trip-bank/compete'), P = require(D + 'trip-bank/plan'), R = require(D + 'trip-bank/refresh'), I = require(D + 'trip-bank/inputs'), W = require(D + 'opportunities/opportunity-world');

const HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2027-01-10T12:00:00Z');
const all = W.buildCities(new Map()).cities, home = W.resolveOrigin('Toronto (YYZ)'), code = id => [...all.values()].find(c => c.cityId === id).code;
const cities = new Map(['lisbon-pt', 'madrid-es', 'porto-pt', 'paris-fr', 'mexico-city-mx'].map(id => [code(id), all.get(code(id))]));
const LIS = code('lisbon-pt'), MAD = code('madrid-es'), OPO = code('porto-pt'), PAR = code('paris-fr'), MEX = code('mexico-city-mx');
const leg = (from, to, date, usd, over = {}) => ({ from, to, date, usd, stops: 0, minutes: 400, observedAt: NOW - HOUR, ...over });
const trip = (over = {}) => ({ cities: ['lisbon-pt', 'madrid-es'], adults: 1, lands: [1, 0], totalUsd: 1200, legs: [leg('YTO', LIS, '2027-02-03', 310), leg(LIS, MAD, '2027-02-08', 45), leg(MAD, 'YTO', '2027-02-12', 300)], ...over });
const value = r => JSON.parse(r.v.S), rowsOf = (...items) => items.map(i => ({ sk: i.sk.S, at: Number(i.at.N), v: value(i) }));
const groupsOf = (list, now = NOW) => M.toGroups(list.map(t => value(M.passRow('YTO', t, NOW))), cities, now);

// ---- memory -----------------------------------------------------------------------------------------------------------
test('a passed trip is kept with whole-party flight prices, their times and round budgets, and with no hotel price', () => {
  const v = value(M.passRow('YTO', trip({ budgetUsd: 1650 }), NOW));
  assert.deepEqual(Object.keys(v).sort(), ['a', 'c', 'd', 'f', 'l']);
  assert.deepEqual(v.l[0], ['YTO', LIS, '2027-02-03', 310, 0, 400, NOW - HOUR]);
  assert.deepEqual(v.f, [2000, 2200, 2250, 2500, 3000]); // 1,200 US$ is at most 90% of these C$ budgets and at least 60% of that; 2,200 is the asked budget, rounded down
  assert.equal(JSON.stringify(v).includes('1200'), false); // not even the total, from which the stays could be worked out
});

test('a trip with a missing, old or wrong part is not kept', () => {
  for (const bad of [{ legs: trip().legs.slice(1) }, { adults: 0 }, { totalUsd: 0 }, { totalUsd: 90000 }, { lands: [1] }, { lands: [1, 3] },
    { legs: [leg('YTO', LIS, '2027-02-03', 310, { observedAt: NOW - 36 * HOUR }), ...trip().legs.slice(1)] }, { legs: [leg('YTO', LIS, '2027-02-03', 0), ...trip().legs.slice(1)] }, { legs: [leg('toronto', LIS, '2027-02-03', 310), ...trip().legs.slice(1)] }]) assert.equal(M.passRow('YTO', trip(bad), NOW), null);
  assert.equal(M.passRow('', trip(), NOW), null);
});

test('a trip lives 36 hours from its oldest flight price, and writing it again does not make it younger', () => {
  const old = trip({ legs: [leg('YTO', LIS, '2027-02-03', 310, { observedAt: NOW - 30 * HOUR }), ...trip().legs.slice(1)] }), v = value(M.passRow('YTO', old, NOW));
  assert.equal(M.toGroups([v], cities, NOW + 5.9 * HOUR).size, 1); assert.equal(M.toGroups([v], cities, NOW + 6 * HOUR).size, 0);
  const again = value(M.passRow('YTO', old, NOW + 5 * HOUR)); assert.equal(again.l[0][6], NOW - 30 * HOUR); assert.equal(M.toGroups([again], cities, NOW + 6 * HOUR).size, 0);
});

test('one adult and two adults are kept apart, each with the price asked for that party', () => {
  const two = trip({ adults: 2, totalUsd: 2100, legs: [leg('YTO', LIS, '2027-02-03', 640), leg(LIS, MAD, '2027-02-08', 96), leg(MAD, 'YTO', '2027-02-12', 610)] }), g = [...groupsOf([trip(), two]).values()][0];
  assert.deepEqual([...g.variants.values()].map(v => [v.adults, v.flightUsd * v.adults]).sort(), [[1, 655], [2, 1346]]);
  const fit = (adults, budgetUsd) => C.fitting(groupsOf([trip(), two]), { month: '2027-02', budgetUsd, adults, now: NOW }).size;
  assert.deepEqual([fit(1, 1700), fit(2, 1700), fit(2, 2700), fit(1, 5000)], [1, 0, 1, 0]);
});

test('a damaged row is one trip less, never an error', () => {
  const good = value(M.passRow('YTO', trip(), NOW)); assert.equal(M.toGroups([null, {}, { c: 'x' }, { ...good, l: good.l.slice(1) }, { ...good, c: ['nowhere-xx', 'madrid-es'] }, { ...good, l: good.l.map(() => []) }, good], cities, NOW).size, 1);
});

test('the newest price of a flight counts, 0 means no flight was offered, and old ones are forgotten', () => {
  const row = (usd, at) => ({ sk: 'YTO>LIS|2027-02-03|1', v: [usd, 0, 400, 1, at] });
  assert.equal(M.toLegs([row(310, NOW - 2 * HOUR), row(350, NOW - HOUR)], NOW).get('YTO>LIS|2027-02-03|1').usd, 350);
  assert.equal(M.toLegs([row(0, NOW - HOUR)], NOW).get('YTO>LIS|2027-02-03|1').usd, 0); assert.equal(M.toLegs([row(310, NOW - 36 * HOUR)], NOW).size, 0);
});

test('a trip that failed its whole check is not checked again for that budget or a smaller one, until it passes or 36 hours are over', () => {
  const dates = trip().legs.map(l => l.date), key = M.tripKey(trip().cities, dates, 1), failed = (budgetCad, at) => M.failRow('YTO', { cities: trip().cities, dates, adults: 1, budgetCad }, at);
  assert.deepEqual(Object.keys(value(failed(2310, NOW))), ['x']); assert.equal(value(failed(2310, NOW)).x, 2350); // rounded up to C$50: no exact budget is kept
  assert.equal(M.toFails(rowsOf(failed(2300, NOW)), NOW + HOUR).get(key), 2300); assert.equal(M.toFails(rowsOf(failed(2300, NOW)), NOW + 36 * HOUR).size, 0);
  assert.equal(M.toFails(rowsOf(failed(2300, NOW - 2 * HOUR), M.passRow('YTO', trip(), NOW)), NOW).size, 0); // passed since
  const groups = groupsOf([trip()]), fit = budgetCad => C.fitting(groups, { month: '2027-02', budgetUsd: budgetCad * M.CAD_USD, adults: 1, now: NOW, fails: new Map([[key, 2300]]) }).size; assert.deepEqual([fit(2250), fit(2300), fit(2500)], [0, 0, 1]);
});

test('the bank steps aside when fewer than half of its trips passed in a day, and not after a few unlucky checks', () => {
  const asks = (c, p, ago = 0) => ({ at: NOW - ago, v: { c, p, n: 3 } });
  assert.equal(M.healthy([asks(19, 0)], NOW), true); assert.equal(M.healthy([asks(20, 9)], NOW), false); assert.equal(M.healthy([asks(20, 10)], NOW), true); assert.equal(M.healthy([asks(20, 0, 25 * HOUR)], NOW), true);
  assert.deepEqual(M.lastDay([asks(2, 1), { at: NOW, v: { c: 1, p: 1, n: 0 } }], NOW), { searches: 2, empty: 1, checks: 3, passed: 2 });
});

const table = () => { const rows = new Map(); return { rows, async send(c) { const i = c.input; if (i.RequestItems) for (const r of Object.values(i.RequestItems).flat()) rows.set(r.PutRequest.Item.pk.S + '|' + r.PutRequest.Item.sk.S, r.PutRequest.Item); if (i.KeyConditionExpression) return { Items: [...rows.values()].filter(x => x.pk.S === i.ExpressionAttributeValues[':pk'].S) }; if (i.Key) return { Item: rows.get(i.Key.pk.S + '|' + i.Key.sk.S) }; return {}; } }; };
const env = { FARE_MAP_TABLE: 'test-table' };
const query = { origin: 'Toronto (YYZ)', budget: '2437', currency: 'CAD', adults: '1', month: '2027-02' };
const planned = { stops: [{ cityId: 'lisbon-pt' }, { cityId: 'madrid-es' }], legs: trip().legs.map(l => ({ departureDate: l.date, estimatedTransportUsd: 200, providerDateEvidence: { origin: l.from, destination: l.to } })) };
const passed = { tour: { stops: [{ cityId: 'lisbon-pt', arrivalDate: '2027-02-04', hotel: { name: 'Hotel Secreto', totalStayUsd: 413.37 } }, { cityId: 'madrid-es', arrivalDate: '2027-02-08', hotel: { name: 'Hotel Privado', totalStayUsd: 398.11 } }], legs: trip().legs.map((l, i) => ({ departureDate: l.date, liveFareVerified: true, estimatedTransportUsd: l.usd, providerDateEvidence: { sourceType: 'LIVE', observedAt: new Date(NOW - 1000).toISOString(), arrivalDate: i ? l.date : '2027-02-04', stops: 0 } })) }, verification: { attempt: { live: { totalMinor: 200000, currency: 'CAD' } } } };

test('one search leaves behind what its live checks found: no hotel, no price of one, no visitor and no exact budget', async () => {
  const t = table(), r = M.recorder({ query: { ...query, visitorId: 'visitor-77' }, options: { env, dynamo: t }, clock: () => NOW });
  r.legs(planned, passed.tour, { applied: true }); assert.equal(r.keep(planned, passed), true); r.keep(planned, { reason: 'fare-map-live-hotels-exceed-protected-budget' }); r.asked({ trips: 1, checks: 1, passed: 1, places: ['lisbon-pt', 'madrid-es'] }); await r.flush();
  const text = JSON.stringify([...t.rows.values()]); assert.equal(/Hotel|413|398|visitor|2437|2000\.|200000/.test(text), false); assert.deepEqual([...new Set([...t.rows.values()].map(x => x.pk.S.split('#')[0]))].sort(), ['TBASK', 'TBLEG', 'TBPASS']);
  assert.equal([...t.rows.keys()].filter(k => k.startsWith('TBLEG')).length, 3); assert.equal(r.seen.get(`YTO>${LIS}|2027-02-03|1`).usd, 310); // ready at once for this search's next checks
});

test('a check without an answer teaches nothing, and children, odd rooms, unknown places and no table are never recorded', async () => {
  const t = table(), r = M.recorder({ query, options: { env, dynamo: t }, clock: () => NOW }); r.keep(planned, { reason: 'fare-map-verification-time-limit' }); r.keep(planned, { ...passed, tour: { ...passed.tour, legs: passed.tour.legs.map(l => ({ ...l, liveFareVerified: false })) } }); await r.flush(); assert.equal(t.rows.size, 0);
  for (const q of [{ children: '1', childAges: '7' }, { origin: 'Nowhere (QQQ)' }, { adults: '2', rooms: '2' }]) assert.equal(M.recorder({ query: { ...query, ...q }, options: { env, dynamo: t } }).usable, false, JSON.stringify(q));
  assert.equal(M.recorder({ query, options: { env: {}, dynamo: t } }).usable, false);
});

test('reading: at most a second, at most once a minute, and every fault means V55 alone', async () => {
  M._internal.reset(); const t = table(); await M.write([M.passRow('YTO', trip(), NOW)], { env, dynamo: t }); let time = NOW, reads = 0; const counted = { send: c => { reads++; return t.send(c); } }, options = { env, dynamo: counted, cities, clock: () => time };
  assert.equal((await M.load('YTO', options)).groups.size, 1); const once = reads; await M.load('YTO', options); assert.equal(reads, once); time += 61000; await M.load('YTO', options); assert.equal(reads, 2 * once);
  M._internal.reset(); assert.deepEqual(await M.load('YTO', { ...options, dynamo: { send: async () => { throw Error('down'); } } }), { why: 'storage-error' });
  M._internal.reset(); const began = Date.now(); assert.deepEqual(await M.load('YTO', { ...options, waitMs: 60, dynamo: { send: () => new Promise(() => {}) } }), { why: 'slow-storage' }); assert.ok(Date.now() - began < 1000);
  M._internal.reset(); await M.setBrake(true, { by: 'test' }, options); assert.equal((await M.load('YTO', options)).why, 'brake'); assert.deepEqual(await M.load('YTO', { env: {} }), { why: 'no-storage' }); M._internal.reset();
});

test('places shown on many recent pages are known, once there are enough pages', () => {
  const page = (n, s) => ({ at: NOW - n, v: { o: 'YTO', s } }), nine = Array.from({ length: 9 }, (_, i) => page(i, ['lisbon-pt'])); assert.equal(M.exposure(nine, 'YTO', NOW).size, 0);
  const e = M.exposure([...nine, page(10, ['paris-fr'])], 'YTO', NOW); assert.equal(Math.round(e.get('lisbon-pt') * 10), 9); assert.equal(Math.round(e.get('paris-fr') * 10), 1);
});

// ---- together with V55 ---------------------------------------------------------------------------------------------------
const tour = (places, { flights = [250, 40, 240], stays = 300, limit = 1500, dates = ['2027-02-03', '2027-02-08', '2027-02-13'], bank = false, fitted } = {}) => { const stops = places.map(id => { const c = all.get(code(id)); return { cityId: id, city: c.name, countryCode: c.countryCode, latitude: c.lat, longitude: c.lon }; }), path = ['YTO', ...places.map(code), 'YTO'];
  return { stops, legs: dates.map((d, i) => ({ departureDate: d, estimatedTransportUsd: flights[i], providerDateEvidence: { origin: path[i], destination: path[i + 1] } })), totalHotelEstimateUsd: stays, usableTripBudgetUsd: limit, fareMap: { opportunity: bank ? { checkedBefore: true, fittedUsd: fitted } : {} } }; };

test('the chance to pass: more spare budget is safer, a remembered trip is safer than a plan, and known facts count', () => {
  const usual = C.odds({ origin: home }), pair = ['lisbon-pt', 'madrid-es'];
  assert.ok(usual(tour(pair, { limit: 1500 })) > usual(tour(pair, { limit: 1000 }))); assert.ok(usual(tour(pair, { limit: 1000, bank: true, fitted: 830 })) > usual(tour(pair, { limit: 1000 })));
  const known = (l, usd, more = {}) => new Map([[`${l}|1`, { usd, stops: 0, lands: 0, observedAt: NOW, ...more }]]), first = `YTO>${LIS}|2027-02-03`;
  assert.ok(C.odds({ origin: home, own: known(first, 1100) })(tour(pair)) < 0.1, 'a flight known to be dear'); assert.equal(C.odds({ origin: home, own: known(first, 0) })(tour(pair)), 0.02, 'a flight known not to exist'); assert.equal(C.odds({ origin: home, own: known(first, 250, { lands: 4 }) })(tour(pair)), 0.02, 'it lands too late');
  assert.equal(C.odds({ origin: home, budgetCad: 2000, fails: new Map([[M.tripKey(pair, ['2027-02-03', '2027-02-08', '2027-02-13'], 1), 2000]]) })(tour(pair)), 0.05, 'the same trip failed lately at this budget');
});

test('a trip whose flights leave no time for its places is seen before its flights are paid for', () => {
  const chance = C.odds({ origin: home }), pair = ['lisbon-pt', 'madrid-es']; // both weeks the same length; in the second Madrid keeps one night after an overnight start
  assert.ok(chance(tour(pair)) > 0.5); assert.equal(chance(tour(pair, { dates: ['2027-02-03', '2027-02-05', '2027-02-13'] })), 0.02);
});

test('the next check: likely trips first, several countries before one, and few places twice', () => {
  const pick = (list, n, more) => C.first(list, n, { home: 'CA', chance: C.odds({ origin: home }), ...more }), two = tour(['lisbon-pt', 'madrid-es']), one = tour(['lisbon-pt', 'porto-pt']), far = tour(['paris-fr'], { dates: ['2027-02-03', '2027-02-10'], flights: [260, 250] });
  assert.equal(pick([one, two], 1)[0], two); assert.equal(pick([two, one, far], 2)[1], far, 'the second trip does not repeat Lisbon'); assert.equal(pick([two, one, far], 9).length, 3, 'none is lost');
  assert.equal(pick([two, one], 1, { fits: t => t !== two })[0], one); assert.equal(pick([two, one, far], 1, { shown: [two] })[0], far);
});

const V55 = () => ({ pool: [tour(['paris-fr'], { dates: ['2027-02-03', '2027-02-10'], flights: [260, 250] }), tour(['lisbon-pt', 'madrid-es'])].map((t, i) => ({ ...t, poolRank: i + 1 })), tours: [], requested: { usableTripBudgetUsd: 1650, origin: { countryCode: 'CA' } }, diagnostics: {} });
const memory = list => ({ why: null, cities, groups: groupsOf(list), legs: new Map(), fails: new Map(), shown: new Map() });
const mexico = trip({ cities: ['mexico-city-mx'], lands: [0], totalUsd: 1100, legs: [leg('YTO', MEX, '2027-02-04', 280), leg(MEX, 'YTO', '2027-02-10', 260)] });

test('V55 keeps every trip of its own, the bank only adds, and V55\'s answer is not touched', () => {
  const base = V55(), before = JSON.stringify(base), joined = C.join(base, { ...query, budget: '2500' }, { now: NOW }, memory([mexico]));
  assert.equal(JSON.stringify(base), before); const routes = joined.pool.map(t => t.stops.map(s => s.cityId).join('+')); assert.deepEqual(routes.slice().sort(), ['lisbon-pt+madrid-es', 'mexico-city-mx', 'paris-fr']);
  assert.equal(joined.pool.filter(C.banked).length, 1); assert.deepEqual(joined.pool.map(t => t.poolRank), [1, 2, 3]); assert.equal(C.join(base, query, { now: NOW }, { why: 'brake' }), null);
  assert.equal(C.join(V55(), { ...query, budget: '2500', month: '2027-03' }, { now: NOW }, memory([mexico])).pool.filter(C.banked).length, 0, 'another month'); assert.equal(C.join(V55(), { ...query, budget: '2500', adults: '2' }, { now: NOW }, memory([mexico])).pool.filter(C.banked).length, 0, 'another party');
});

test('Explore More: ideas that cannot work are gone, weak ones only fill up, and nothing else is lost', () => {
  const chance = t => t.p, make = (p, i) => Object.assign(tour(['lisbon-pt', 'madrid-es']), { p, i }), gallery = (list, more = {}) => C.explore({ adults: 1, chance, value: () => 1, home: 'CA', ...more }).gallery(list, []);
  const strong = Array.from({ length: 13 }, (_, i) => make(0.5 + i / 100, i)), weak = Array.from({ length: 6 }, (_, i) => make(0.1 + i / 100, 'w' + i));
  assert.equal(gallery([...weak, ...strong]).length, 13); assert.equal(gallery([...weak, ...strong.slice(0, 8)]).length, 12); assert.deepEqual(gallery([...weak, ...strong.slice(0, 8)]).slice(8).map(t => t.i), ['w5', 'w4', 'w3', 'w2']); assert.equal(gallery(weak).length, 6, 'few ideas are better than none');
  const legs = new Map([[`YTO>${LIS}|2027-02-03|1`, { usd: 0 }]]); assert.equal(gallery(strong, { legs }).length, 0, 'a flight known not to exist');
});

// ---- what to check next --------------------------------------------------------------------------------------------------
test('the bank\'s own places are the 61 cities of the live test of 24 December, and the website knows them all', () => {
  assert.equal(I.CITIES.length, 61); assert.equal(new Set(I.CITIES).size, 61); for (const id of I.CITIES) assert.match(id, /^[a-z-]+-[a-z]{2}$/);
});

test('a saved fare is trusted less the lower it is for its distance, and two seats are asked, not multiplied', () => {
  const low = P.savedFare(100, 5700), fair = P.savedFare(300, 5700); assert.ok(low.usd / 100 > fair.usd / 300 && low.sd > fair.sd);
  const cheapest = P.USUAL.steps; assert.ok(Object.keys(cheapest).length === 14 && cheapest[500] > 0);
});

test('what to have ready: every budget of the assignment for one and two adults, more of what was asked for lately', () => {
  const months = ['2027-02', '2027-03', '2027-04'], none = P.needsOf([], months), sum = l => l.reduce((n, x) => n + x.weight, 0); assert.ok(Math.abs(sum(none) - 1) < 1e-9); assert.equal(none.length, 14 * 2 * 3); assert.ok(none.every(n => n.weight > 0));
  const asked = Array(60).fill({ month: '2027-03', step: 1500, adults: 2 }), more = P.needsOf(asked, months), at = l => l.find(n => n.month === '2027-03' && n.step === 1500 && n.adults === 2).weight; assert.ok(at(more) > 0.45 && at(more) > 20 * at(none)); assert.ok(more.every(n => n.weight > 0), 'no budget is forgotten');
  const share = l => sum(l.filter(n => n.adults === 2)) / sum(l), alone = Array(500).fill({ month: null, step: 2000, adults: 1 }); assert.ok(Math.abs(share(none) - 0.3) < 1e-9 && Math.abs(share(P.needsOf(alone, months)) - 0.3) < 1e-9, 'couples keep 30%'); assert.ok(share(more) > 0.5, 'and get more when more of them come');
  const half = P.needsOf([], months, { couples: 0.5 }); assert.ok(Math.abs(sum(half.filter(n => n.adults === 2)) - 0.5) < 1e-9);
});

const START = Date.parse('2027-01-10T00:00:00Z'), rules = P.comfort(home), rows = [];
for (let d = 0; d < 50; d++) { const date = new Date(Date.parse('2027-02-01') + d * DAY).toISOString().slice(0, 10), add = (from, to, priceUsd) => rows.push({ from, to, date, priceUsd, observedAt: new Date(START - DAY).toISOString(), source: 'ignav-calendar' });
  for (const a of cities.keys()) { add('YTO', a, a === MEX ? 200 : 300); add(a, 'YTO', a === MEX ? 190 : 280); for (const b of cities.keys()) if (a !== b && a !== MEX && b !== MEX) add(a, b, 45); } }
const listed = { '2027-02': P.listTrips({ origin: home, cities, fares: rows, month: '2027-02', capUsd: P.spend(3000), now: START, rules, options: { maxStates: 3e5 } }).trips };
const months = ['2027-02'], options = { minChance: 0.35 };
function refresh(over = {}, { needs = P.needsOf([], months), flights = 40, stays = 60, answer = {}, stock = [], book = new Map() } = {}) {
  const asked = { legs: [], stays: [] }, kept = [], ctx = { book, level: new Map(), now: START, rules, options }, lists = P.candidates(listed, { ...ctx, steps: [...new Set(needs.map(n => n.step))] });
  return R.refresh({ lists, needs, stock, book, level: ctx.level, now: START, until: START + 5 * HOUR, rules, limits: { flights, stays }, clock: () => START, options, keep: async x => { kept.push(x); },
    checkLeg: async l => { asked.legs.push(`${l.from}>${l.to}|${l.date}|${l.adults}`); return answer.leg ? answer.leg(l) : { usd: (l.from === 'YTO' || l.to === 'YTO' ? 290 : 45) * l.adults, stops: 0, lands: l.from === 'YTO' ? 1 : 0, observedAt: START }; }, checkStay: async s => { asked.stays.push(s); return answer.stay ? answer.stay(s) : { usd: 45 * s.nights * s.rooms }; }, ...over }).then(r => ({ ...r, asked, kept }));
}

test('the checker stays inside its limits and keeps only trips whose every flight and stay was checked and fits', async () => {
  const r = await refresh({}, { flights: 25, stays: 18 }); assert.ok(r.spent.flights <= 25 && r.spent.stays <= 18); assert.ok(r.report.passed > 3); assert.equal(r.asked.legs.length, r.spent.flights);
  for (const { trip: t } of r.kept.filter(k => k.trip)) { for (const l of t.legs) assert.ok(r.asked.legs.includes(`${l.from}>${l.to}|${l.date}|${t.adults}`)); assert.ok(M.stepsFor(t.totalUsd).length); assert.equal(t.legs.length, t.cities.length + 1); }
  const none = await refresh({}, { answer: { stay: () => ({ none: true }) } }); assert.equal(none.report.passed, 0); assert.equal(none.kept.some(k => k.trip), false);
});

test('stays are asked from the day the flight lands, for the nights that are left', async () => {
  const r = await refresh({}, { flights: 30 }), first = r.asked.stays[0], t = r.kept.find(k => k.trip).trip; assert.equal(first.checkin, new Date(Date.parse(t.legs[0].date) + DAY).toISOString().slice(0, 10));
  assert.equal(first.nights, (Date.parse(t.legs[1].date) - Date.parse(first.checkin)) / DAY); assert.equal(first.rooms, Math.ceil(first.adults / 2));
});

test('no flight is asked twice: trips share a flight already asked for the same date and party', async () => {
  const r = await refresh({}, { flights: 60, stays: 80 }); assert.equal(new Set(r.asked.legs).size, r.asked.legs.length); assert.ok(r.report.reusedLegs > 0);
  const book = new Map(r.kept.flatMap(k => k.legs).map(l => [M.legKey(l.from, l.to, l.date, l.adults), l])), again = await refresh({}, { flights: 60, stays: 80, book }); assert.equal(again.asked.legs.some(k => r.asked.legs.includes(k)), false, 'nor in a run a little later');
});

test('a flight that is too dear or missing ends the check before a hotel is asked, and is remembered', async () => {
  const dear = await refresh({}, { flights: 6, answer: { leg: () => ({ usd: 4000, stops: 0, lands: 0, observedAt: START }) } }); assert.equal(dear.asked.stays.length, 0); assert.ok(dear.report.failed['too-dear'] > 0); assert.equal(dear.kept.every(k => !k.trip && k.legs.length > 0), true);
  const gone = await refresh({}, { flights: 6, answer: { leg: () => ({ none: true }) } }); assert.equal(gone.asked.stays.length, 0); assert.ok(gone.kept.every(k => k.legs.every(l => l.usd === 0)));
  const stays = await refresh({}, { flights: 6, answer: { stay: s => ({ usd: 4000 * s.nights }) } }), fail = stays.kept.find(k => k.fail).fail; assert.ok(fail.budgetCad >= 500 && fail.dates.length === fail.cities.length + 1); assert.deepEqual(Object.keys(fail).sort(), ['adults', 'budgetCad', 'cities', 'dates'], 'and no hotel price');
});

test('trips already there are not bought again, and a city is not used without end', async () => {
  const first = await refresh({}, { flights: 60, stays: 80 }), stock = R.stockOf(M.toGroups(first.kept.filter(k => k.trip).map(k => value(M.passRow('YTO', k.trip, START))), cities, START)), second = await refresh({}, { flights: 60, stays: 80, stock }); assert.equal(stock.length, first.report.passed);
  const same = r => new Set(r.kept.filter(k => k.trip).map(k => M.tripKey(k.trip.cities, k.trip.legs.map(l => l.date), k.trip.adults))), had = same(first); assert.ok(second.report.checked < first.report.checked / 3, 'only what is still missing'); assert.equal([...same(second)].some(k => had.has(k)), false);
  const soon = await refresh({}, { flights: 60, stays: 80, stock: stock.map(s => ({ ...s, until: START + HOUR })) }); assert.ok(soon.report.trips.some(t => stock.some(s => s.groupKey === t.groupKey)), 'a trip about to expire opens its place again');
  const capped = await refresh({}, { flights: 80, stays: 90, stock: Array.from({ length: 12 }, (_, i) => ({ groupKey: 'lisbon-pt+x' + i, month: '2027-02', adults: 1, steps: [99999], places: [], until: START + 30 * HOUR })) }); assert.equal(capped.report.trips.some(t => t.groupKey.includes('lisbon-pt')), false);
});

test('the supplier questions: one request each, main airport, the real party, no identifier back', async () => {
  const { checkLeg, checkStay } = require(D + 'trip-bank/supplier-checks'), { pretend } = require('../../ops/live/paired-staging/engine.cjs');
  const asked = [], send = name => async (u, i) => { asked.push(JSON.parse(i.body)); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(pretend(name, JSON.parse(i.body), 300)) }; };
  const one = await checkLeg({ from: 'YTO', to: 'LON', date: '2099-02-04', adults: 2 }, { env: {}, key: 'k', fetch: send('ignav') });
  assert.equal(asked.length, 1); assert.equal(asked[0].origin, 'YYZ'); assert.equal(asked[0].destination, 'LHR'); assert.equal(asked[0].adults, 2); assert.ok(one.usd > 0 && one.lands >= 0);
  const stay = await checkStay({ city: 'Lisbon', country: 'PT', checkin: '2099-02-05', nights: 4, adults: 2 }, { env: {}, key: 'prod_x', fetch: send('nuitee') });
  assert.equal(asked.length, 2); assert.deepEqual(Object.keys(stay).sort(), ['sent', 'usd']); assert.equal(/lp1|dry/.test(JSON.stringify([one, stay])), false);
  await assert.rejects(checkLeg({ from: 'YTO', to: 'LIS', date: '2099-02-04', adults: 1 }, { env: {}, key: 'k', fetch: async () => ({ ok: false, status: 402, headers: { get: () => null }, text: async () => '{}' }) }), /refused: 402/);
});

test('one switch, read in one place, and nothing internal reaches the customer', () => {
  const root = path.resolve(__dirname, '../../backend/services'), hits = [], walk = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.js$/.test(f.name) && /env\.FARE_MAP_TRIP_BANK\b/.test(fs.readFileSync(p, 'utf8'))) hits.push(f.name); } };
  walk(root); assert.deepEqual(hits, ['search.js']); const S = require(D + 'trip-bank/search'); assert.equal(S.enabled({}), false); assert.equal(S.enabled({ FARE_MAP_TRIP_BANK: 'on' }), true); assert.equal(S.enabled({ FARE_MAP_TRIP_BANK: 'true' }), false);
  assert.match(fs.readFileSync(path.join(root, 'domain/tours/generated-tour.js'), 'utf8'), /explorePool=\[\],tripBank=null,\.\.\.exposedResult\}=result;/);
});

test('who gets the bank: every party of adults, budget, currency and departure city; V55 alone where the customer fixes what the bank does not know', () => {
  const { refusal } = require(D + 'trip-bank/search'), ask = (q, e) => refusal({ ...query, ...q }, e);
  for (const budget of [500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000, 5000, 6000]) for (const adults of ['1', '2']) assert.equal(ask({ budget: String(budget), adults }), null);
  assert.equal(ask({ adults: '5' }), null); assert.equal(ask({ origin: 'Vancouver (YVR)' }), null); assert.equal(ask({ currency: 'USD' }), null); assert.equal(ask({ interests: 'food,history' }), null); assert.equal(ask({ region: 'Any' }), null);
  assert.deepEqual([{ departureDate: '2027-02-03' }, { nights: '7' }, { region: 'Europe' }, { maxStops: '1' }, { hotelMinStars: '4' }, { children: '1' }, { adults: '2', rooms: '2' }, { origin: 'Nowhere (QQQ)' }].map(q => ask(q)), ['exact-dates', 'own-wishes', 'own-wishes', 'own-wishes', 'own-wishes', 'children', 'rooms', 'origin']);
  assert.equal(ask({}, { FARE_MAP_SHOW_ESTIMATES: 'true' }), 'live-check-not-required');
});

// ---- tools of the December tests that stay -----------------------------------------------------------------------------------
test('the ticket-shape test stays within its cap, asks each trip both ways and stops when refused', async () => {
  const t = require('../../ops/trip-bank/ticket-shape-test.cjs'), lines = [];
  assert.equal(t.requests, t.CAP);
  const sent = await t.run({ key: 'k', write: l => lines.push(l), send: async u => ({ ok: true, status: 200, json: async () => ({ itineraries: [{ ignav_id: 'secret-id', price: { amount: u.endsWith('/search') ? 700 : 300, currency: 'CAD' } }] }) }) });
  assert.equal(sent, 96); assert.equal(lines.length, 24);
  assert.equal(JSON.parse(lines[0]).saving, 0.222); assert.equal(lines.join().includes('secret-id'), false);
  await assert.rejects(t.run({ key: 'k', write: () => {}, send: async () => ({ ok: false, status: 429 }) }), /refused/);
});


test('practice mode cannot reach the network and live mode is closed without an end time', async () => {
  const { handler } = require('../../ops/live/paired-staging/handler.cjs'), before = globalThis.fetch; let real = 0; const own = async () => { real++; throw Error('network'); }; globalThis.fetch = own;
  const os = require('node:os'), file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gv-bank-')), 'settings.json'); fs.writeFileSync(file, '{}');
  try {
    const ask = x => handler({ test: 'GV-008', settings: file, ...x }), leg = { from: 'YYZ', to: 'LIS', date: '2099-02-04' };
    assert.equal((await ask({ mode: 'check-dry', leg })).ok, true); assert.equal(globalThis.fetch, own);
    assert.deepEqual(await ask({ mode: 'check', leg }), { ok: false, error: 'live-closed' }); assert.equal((await ask({ mode: 'check-dry' })).ok, false); assert.equal(real, 0);
  } finally { globalThis.fetch = before; }
});


test('the comparison gives Explore its own allowance and still stops at it', async () => {
  const { gate } = require('../../ops/live/paired-staging/engine.cjs'), sends = [], allowance = { cap: 1 };
  const f = gate({ mode: 'dry', allowance, sends, phase: { now: 'search', price: () => 300 } }), ask = () => f('https://ignav.com/api/fares/one-way', { method: 'POST', body: JSON.stringify({ origin: 'YYZ', destination: 'LIS', departure_date: '2027-02-04' }) });
  await ask(); await assert.rejects(ask(), /request cap/); allowance.cap = sends.length + 1; await ask(); await assert.rejects(ask(), /request cap/); assert.equal(sends.length, 2);
});


test('hotel pacing: waits only when the last minute is too full, and never for ever', () => {
  const { waitMs } = require('../../ops/live/paired-staging/pace.cjs'), now = 1e9, at = (n, ago) => Array(n).fill(now - ago);
  assert.equal(waitMs(at(100, 1000), now, 22, 0), 0); assert.equal(waitMs(at(18, 1000), now, 22, 40), 0);
  assert.equal(waitMs([...at(10, 50000), ...at(12, 5000)], now, 22, 40), 10001);
  assert.equal(waitMs(at(40, 61000), now, 22, 40), 0); assert.equal(waitMs([], now, 50, 40), 0); assert.equal(waitMs(at(3, 20000), now, 50, 40), 40001);
});


test('the comparison summary uses complete pairs only and applies the fixed rule', () => {
  const { compare } = require('../../ops/trip-bank/compare.cjs'), card = (route, multiCountry) => ({ route, multiCity: true, multiCountry, countries: [], flightsLive: true, staysLive: true });
  const row = (pair, algorithm, cards) => ({ pair, algorithm, ok: true, cards, counted: 5, searchMs: 1000, verification: { attempts: [] }, explore: null });
  const a = card('Rome 3n > Oslo 3n', true), b = card('Lisbon 3n > Porto 3n', false);
  const r = compare([row(1, 'baseline', [a]), row(1, 'bank', [a, a]), row(2, 'baseline', [b]), row(2, 'bank', [b, b]), row(3, 'bank', [a, a, a])]);
  assert.equal(r.completePairs, 2); assert.deepEqual([r.baseline.trips, r.bank.trips], [2, 4]); assert.deepEqual(r.rule, { trips20PercentMore: true, twiceMultiCountry: true, noMoreEmptyPages: true });
  assert.equal(compare([row(1, 'baseline', [b]), row(1, 'bank', [b])]).rule.twiceMultiCountry, false);
});
