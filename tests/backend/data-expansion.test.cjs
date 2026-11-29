'use strict';
// Offline: data expansion settings (GV-DATA-DYN-001, GV-DATA-READS-001, GV-DATA-DATES-001).
const test = require('node:test');
const assert = require('node:assert/strict');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const B = require('../performance/recommendation-benchmark.cjs');
const I = optimizer._internal;

const search = (env, extra = {}) => {
  B.setOriginCodes(['YTO']);
  return optimizer.search({ origin: 'Toronto (YYZ)', budget: 5000, currency: 'CAD', adults: 1 },
    { env: { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark', ...env }, now: B.NOW, readRoutes: B.fareReader(), hotelRatios: B.simulatedMemory(), ...extra });
};

test('discovered cities come from the catalogue, never duplicate a registry city, and carry no list of places', () => {
  const base = I.rows(), dyn = I.dynamicRows(base);
  assert.ok(dyn.length > 1000, String(dyn.length));
  const taken = new Set();
  for (const r of base) for (const c of [I.code(r), r.cityCode, ...(r.unifiedRegistry?.origin?.airportCodes || [])]) if (c) taken.add(String(c).toUpperCase());
  const seen = new Set();
  for (const r of dyn) {
    const c = I.code(r);
    assert.ok(/^[A-Z]{3}$/.test(c));
    assert.ok(!taken.has(c), `${c} is a registry city`);
    assert.ok(!seen.has(c), `${c} twice`); seen.add(c);
    assert.ok(I.isDynamic(r));
    assert.ok(Number.isFinite(r.unifiedRegistry.latitude) && r.unifiedRegistry.timeZone);
    assert.equal(r.unifiedRegistry.destination.maximumRecommendedNights, 5, 'short stays until the city is known');
    assert.ok(r.unifiedRegistry.cityId.startsWith('discovered-'));
  }
});

test('dynamic destinations are off by default and change nothing', async () => {
  const a = await search({}), b = await search({ FARE_MAP_DYNAMIC_DESTINATIONS: 'off' });
  assert.equal(a.diagnostics.dynamicCandidates, undefined);
  assert.deepEqual(a.pool.map(t => t.stops.map(s => s.cityId).join('>')), b.pool.map(t => t.stops.map(s => s.cityId).join('>')));
});

test('with the flag: more candidates, at most the allowed discovered cities per trip, and each one connected', async () => {
  const r = await search({ FARE_MAP_DYNAMIC_DESTINATIONS: 'on', FARE_MAP_DYNAMIC_MIN_ROUTES: '1' });
  assert.ok(r.diagnostics.dynamicCandidates > 300, String(r.diagnostics.dynamicCandidates));
  const open = await search({ FARE_MAP_DYNAMIC_DESTINATIONS: 'on', FARE_MAP_DYNAMIC_MIN_GOOD_HOTELS: '0' });
  assert.ok(open.diagnostics.dynamicCandidates > r.diagnostics.dynamicCandidates, 'the good-hotel check removes thin cities');
  for (const t of r.pool || []) assert.ok(t.stops.filter(s => String(s.cityId).startsWith('discovered-')).length <= 1);
  const none = await search({ FARE_MAP_DYNAMIC_DESTINATIONS: 'on', FARE_MAP_DYNAMIC_MAX_PER_TRIP: '0' });
  for (const t of none.pool || []) assert.ok(!t.stops.some(s => String(s.cityId).startsWith('discovered-')));
});

test('study settings are bounded', async () => {
  const r = await search({ FARE_MAP_MAX_READS: '100000', FARE_MAP_MAX_AGE_DAYS: '999' });
  assert.ok(r.diagnostics.reads <= 256);
});

test('real route dates replace estimated return dates when they fit the stay', async () => {
  const est = await search({});
  const dates = (a, h) => Array.from({ length: 150 }, (_, i) => ({ departureDate: new Date(B.NOW + (i + 3) * 86400000).toISOString().slice(0, 10), priceUsd: 400, stops: 1 }));
  const real = await search({}, { routeDates: dates });
  if (est.diagnostics.estimatedReturnDates) assert.ok(real.diagnostics.realReturnDates > 0, JSON.stringify(real.diagnostics));
  assert.ok((real.diagnostics.estimatedReturnDates || 0) <= (est.diagnostics.estimatedReturnDates || 0));
});

const dates = require('../../backend/services/domain/fare-map/fare-map-dates');
const ingest = require('../../backend/services/domain/fare-map/fare-map-ingest');

test('month-matrix rows become one record per day, in USD, skipping stale and foreign-month rows', async () => {
  const now = Date.parse('2026-11-27T00:00:00Z'), seen = [];
  const fetch = async (url, init) => { seen.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: [
    { depart_date: '2027-01-05', value: 300, number_of_changes: 1, found_at: '2026-11-26T10:00:00Z' },
    { depart_date: '2027-01-05', value: 280, number_of_changes: 0, found_at: '2026-11-26T11:00:00Z' },
    { depart_date: '2027-01-09', value: 410, number_of_changes: 2, found_at: '2026-11-01T00:00:00Z' },
    { depart_date: '2027-02-01', value: 100, found_at: '2026-11-26T00:00:00Z' },
    { depart_date: '2027-01-12', value: 0 }] }) }; };
  const r = await dates.fetchRouteDates({ origin: 'lis', destination: 'YTO', month: '2027-01', token: 't', fetch, clock: () => now });
  assert.equal(r.ok, true);
  assert.deepEqual(r.records.map(x => [x.departureDate, x.priceUsd, x.stops]), [['2027-01-05', 280, 0]]);
  assert.match(seen[0].url, /currency=usd/); assert.match(seen[0].url, /origin=LIS/);
  assert.equal(seen[0].init.headers['X-Access-Token'], 't'); assert.doesNotMatch(seen[0].url, /token=/);
  const item = dates.toItem(r.records[0], now);
  assert.equal(item.pk.S, 'D#LIS#2027-01'); assert.equal(item.sk.S, 'YTO');
  assert.deepEqual(dates.fromItem(item).departureDate, '2027-01-05');
  assert.equal((await dates.fetchRouteDates({ origin: 'LIS', destination: 'LIS', month: '2027-01', token: 't', fetch })).reason, 'invalid-route');
  assert.equal((await dates.fetchRouteDates({ origin: 'LIS', destination: 'YTO', month: '2027-01', token: 't', fetch: async () => ({ ok: false, status: 429 }) })).reason, 'rate-limited');
});

test('route dates: one item per route-month, read with one GetItem per month', async () => {
  const recs = [{ origin: 'LIS', destination: 'YTO', month: '2027-01', departureDate: '2027-01-05', priceUsd: 280, stops: 0, durationMinutes: 455, observedAt: 'x' },
    { origin: 'LIS', destination: 'YTO', month: '2027-01', departureDate: '2027-01-09', priceUsd: 310, stops: null, durationMinutes: null, observedAt: 'x' }];
  const item = dates.toRouteItem(recs, Date.parse('2026-11-27T00:00:00Z'));
  assert.equal(item.pk.S, 'D#LIS#2027-01'); assert.equal(item.sk.S, 'YTO');
  const back = dates.fromRouteItem(item);
  assert.deepEqual(back.map(r => [r.departureDate, r.priceUsd, r.stops, r.durationMinutes]), [['2027-01-05', 280, 0, 455], ['2027-01-09', 310, null, null]]);
  const sent = [];
  const dynamo = { send: async c => { sent.push(c.input); return { Item: item }; } };
  const r = await dates.readRouteDates('LIS', 'YTO', ['2027-01', 'bad', '2027-01'], { env: { FARE_MAP_TABLE: 'tbl' }, dynamo, nowMs: Date.parse('2026-11-28T00:00:00Z') });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].Key, { pk: { S: 'D#LIS#2027-01' }, sk: { S: 'YTO' } });
  assert.equal(r.length, 2); assert.equal(r[0].priceUsd, 280);
  const expired = await dates.readRouteDates('LIS', 'YTO', ['2027-01'], { env: { FARE_MAP_TABLE: 'tbl' }, dynamo, nowMs: Date.parse('2026-12-10T00:00:00Z') });
  assert.equal(expired.length, 0, 'past the 7-day TTL');
});

test('collector asks for stops and duration only with FARE_MAP_COLLECT_COMFORT=on', () => {
  assert.doesNotMatch(ingest._internal.buildQuery('YTO', '2027-01', 0), /number_of_changes/);
  const q = ingest._internal.buildQuery('YTO', '2027-01', 0, true);
  assert.match(q, /number_of_changes/); assert.match(q, /duration/);
});

test('experience mode: off by default; on, it never shows same-country multi-city first when a cross-border trip exists', async () => {
  const off = await search({});
  assert.equal(off.diagnostics.experience, false);
  const on = await search({ FARE_MAP_EXPERIENCE: 'on' });
  assert.equal(on.diagnostics.experience, true);
  const pool = on.pool || [];
  const multi = pool.filter(t => t.stops.length > 1);
  const cross = multi.filter(t => new Set(t.stops.map(s => s.countryCode)).size > 1);
  if (cross.length && multi.length) assert.ok(new Set(multi[0].stops.map(s => s.countryCode)).size > 1, multi[0].stops.map(s => s.city).join('>'));
});

test('comfort hotel copies: only under 89% of spendable, at most +50% per stay, never past spendable', () => {
  const row = c => ({ unifiedRegistry: { countryCode: 'PT', origin: { providerLocationCode: c } }, cityCode: c });
  const base = { key: 'k', cost: 1000, cities: [row('LIS')], tour: { totalFlightEstimateUsd: 400, totalHotelEstimateUsd: 600, estimatedTotalUsd: 1000,
    stops: [{ city: 'Lisbon', nights: 6, hotel: { estimatedNightlyUsd: 100, estimatedStayUsd: 600 } }], legs: [] } };
  const [v] = I.comfortVariants([base], 2000);
  assert.ok(v && v.comfortHotels && v.tour.hotelTier === 'comfort');
  assert.ok(v.tour.stops[0].hotel.planUpgradePct <= 0.5);
  assert.ok(v.cost <= 2000, String(v.cost));
  assert.equal(I.comfortVariants([{ ...base, cost: 1800 }], 2000).length, 0, 'already at 90% of spendable');
  assert.equal(I.comfortVariants([{ ...base, cities: [row('ZZZ')] }], 2000).length, 0, 'no good 3-4 star supply');
});

test('hotel quality is a soft signal: unknown cities get a neutral value, not zero', () => {
  assert.ok(I.hotelQuality({ cityCode: 'LIS', unifiedRegistry: { origin: { providerLocationCode: 'LIS' } } }) > I.hotelQuality({ cityCode: 'GZP', unifiedRegistry: { origin: { providerLocationCode: 'GZP' } } }));
  assert.equal(I.hotelQuality({ cityCode: 'ZZZ', unifiedRegistry: { origin: { providerLocationCode: 'ZZZ' } } }), 0.35);
});

test('date pass: both directions, no duplicate requests, bounded, writes D# rows only', async () => {
  const { runDatePass } = require('../../backend/services/domain/fare-map/fare-map-date-pass');
  const calls = [], writes = [];
  const fetch = async url => { calls.push(url); return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: [{ depart_date: '2027-01-05', value: 300, number_of_changes: 0 }, { depart_date: '2027-01-09', value: 280, number_of_changes: 1 }] }) }; };
  let progress = null;
  const dynamo = { send: async c => { const i = c.input; if (i.RequestItems) writes.push(...Object.values(i.RequestItems)[0]); else if (i.Item) progress = JSON.parse(i.Item.state.S); else if (i.Key) return progress ? { Item: { state: { S: JSON.stringify(progress) } } } : {}; return {}; } };
  const readRoutes = async (o, m) => o === 'YTO' ? [{ destination: 'LIS', priceUsd: 300 }, { destination: 'MEX', priceUsd: 200 }, { destination: 'LIS', priceUsd: 350 }] : [];
  let t = Date.parse('2026-11-27T00:00:00Z');
  const stats = await runDatePass({ token: 't', fetch, dynamo, readRoutes, origins: ['YTO'], months: ['2027-01'], routes: 5, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; } });
  assert.equal(stats.requests, 4, 'YTO>LIS, LIS>YTO, YTO>MEX, MEX>YTO');
  assert.equal(new Set(calls).size, 4);
  assert.ok(writes.every(w => w.PutRequest.Item.pk.S.startsWith('D#')));
  assert.equal(stats.rows, 8); assert.equal(stats.items, 4, 'one item per route-month'); assert.equal(writes.length, 4);
  assert.ok(progress.completedAt, 'finished pass recorded');
  const capped = await runDatePass({ token: 't', fetch, dynamo, readRoutes, origins: ['YTO'], months: ['2027-01'], maxRequests: 1, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; }, dryRun: true });
  assert.equal(capped.requests, 1); assert.equal(capped.stoppedBy, 'max-requests');
  // A pass stopped by its time budget resumes at the saved origin next time.
  progress = null; calls.length = 0;
  const two = async (o, m) => [{ destination: o === 'YTO' ? 'LIS' : 'MEX', priceUsd: 300 }];
  const first = await runDatePass({ token: 't', fetch, dynamo, readRoutes: two, origins: ['YTO', 'LON'], months: ['2027-01'], maxMinutes: 0.03, perMinute: 60, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; } });
  assert.equal(first.stoppedBy, 'time-budget'); assert.equal(progress.completedAt, null);
  const second = await runDatePass({ token: 't', fetch, dynamo, readRoutes: two, origins: ['YTO', 'LON'], months: ['2027-01'], env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; } });
  assert.equal(second.startOrigin, 1, 'resumes at the origin it stopped in');
  assert.ok(progress.completedAt);
});

test('date pass months skip a nearly finished month', () => {
  const { passMonths } = require('../../backend/services/domain/fare-map/fare-map-date-pass');
  assert.deepEqual(passMonths(2, Date.parse('2026-11-28T00:00:00Z')), ['2026-12', '2027-01']);
  assert.deepEqual(passMonths(2, Date.parse('2026-11-05T00:00:00Z')), ['2026-11', '2026-12']);
});

test('legs carry stops; flight convenience prefers known direct legs', () => {
  const mk = st => ({ cost: 900, cities: [{ unifiedRegistry: { countryCode: 'PT' } }], tour: { stops: [{ nights: 5 }], legs: [{ stops: st }, { stops: st }] } });
  assert.ok(I.experienceParts(mk(0), 1000, 'CA').flight > I.experienceParts(mk(2), 1000, 'CA').flight);
  assert.equal(I.experienceParts(mk(null), 1000, 'CA').flight, 0.55);
});

test('stored Price Index summaries (PI#city) reach the trip search and raise its hotel plan', async () => {
  const store = require('../../backend/services/domain/pricing/hotel-price-index/store');
  const items = new Map();
  const dynamo = { send: async c => { const i = c.input;
    if (i.Item) { items.set(i.Item.sk.S, i.Item); return {}; }
    if (i.KeyConditionExpression) return { Items: [...items.values()] };
    return {}; } };
  const env = { FARE_MAP_TABLE: 'tbl', PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on' };
  const cities = I.rows().slice(0, 400).map(r => r.unifiedRegistry.cityId);
  for (const id of cities) assert.equal((await store.write({ cityId: id, levelRatio: 3 }, { env, dynamo })).stored, true);
  assert.equal((await store.write({ cityId: 'x', levelRatio: 3 }, { env: { FARE_MAP_TABLE: 'tbl' }, dynamo })).stored, false, 'off by default');
  store._internal.reset();
  const map = await store.loadAll({ env, dynamo, fresh: true });
  assert.equal(map.size, cities.length);
  store._internal.reset();
  assert.equal((await store.loadAll({ env: { FARE_MAP_TABLE: 'tbl', PRICE_INDEX_STORAGE: 'on' }, dynamo })).size, 0, 'planning flag needed');
  // Same trip, same search: the planned (protected) cost follows the stored level, x3 vs x1.
  const use = r => new Map((r.pool || []).map(t => [(t.stops || []).map(st => st.cityId).join('>') + '|' + (t.legs?.[0]?.departureDate || ''), t.budgetUse]));
  const ra = await search({ FARE_MAP_EXPERIENCE: 'on' }, { priceIndex: new Map(cities.map(id => [id, { cityId: id, levelRatio: 1 }])) });
  const rb = await search({ FARE_MAP_EXPERIENCE: 'on' }, { priceIndex: map });
  assert.ok(rb.diagnostics.priceIndexLevelCities > 0);
  const a = use(ra), b = use(rb), both = [...a.keys()].filter(k => b.has(k));
  assert.ok(both.length, 'a trip in both pools');
  for (const k of both) assert.ok(b.get(k) > a.get(k), `${k}: ${b.get(k)} vs ${a.get(k)}`);
});

test('date pass uses the worldwide origin catalogue and skips routes collected recently', async () => {
  const { runDatePass, originSet } = require('../../backend/services/domain/fare-map/fare-map-date-pass');
  const now = Date.parse('2026-11-28T00:00:00Z'), legacy = originSet('legacy', now), added = originSet('added', now), all = originSet('worldwide', now);
  assert.ok(legacy.length >= 900 && added.length > 2000, `${legacy.length} + ${added.length}`);
  assert.equal(all.length, legacy.length + added.length);
  assert.deepEqual(all.slice(0, legacy.length), legacy, 'registry origins first, as the main collector');
  const calls = [], fetch = async url => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ success: true, data: [{ depart_date: '2027-01-05', value: 300, number_of_changes: 0, found_at: new Date(now).toISOString() }] }) }; };
  const stats = await runDatePass({ token: 't', fetch, dryRun: true, origins: ['YTO'], months: ['2027-01'], readRoutes: async () => [{ destination: 'LIS', priceUsd: 300 }, { destination: 'MEX', priceUsd: 200 }],
    isFresh: async (a, b) => a === 'YTO' && b === 'LIS', clock: () => now, sleep: async () => {} });
  assert.equal(stats.skippedFresh, 1); assert.equal(stats.requests, 3, 'YTO>MEX, MEX>YTO, LIS>YTO');
});

test('date pass home origins: flights home from every destination first, then the usual pass, no duplicates', async () => {
  const { runDatePass } = require('../../backend/services/domain/fare-map/fare-map-date-pass');
  const calls = [];
  const fetch = async url => { calls.push(new URL(url).searchParams.get('origin') + '>' + new URL(url).searchParams.get('destination')); return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: [{ depart_date: '2027-01-05', value: 300 }] }) }; };
  const dynamo = { send: async () => ({}) };
  // Toronto flies to 4 places; only 1 is among its cheapest N=1, so Prague > YTO is missed without home origins.
  const readRoutes = async (o) => o === 'YTO' ? [{ destination: 'NYC', priceUsd: 90 }, { destination: 'PRG', priceUsd: 450 }, { destination: 'LIS', priceUsd: 400 }, { destination: 'BOG', priceUsd: 380 }] : [];
  let t = Date.parse('2026-11-27T00:00:00Z');
  const base = await runDatePass({ token: 't', fetch, dynamo, readRoutes, origins: ['YTO'], months: ['2027-01'], routes: 1, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; }, dryRun: true });
  assert.equal(base.requests, 2); assert.ok(!calls.includes('PRG>YTO'));
  calls.length = 0;
  const homes = await runDatePass({ token: 't', fetch, dynamo, readRoutes, origins: ['YTO'], homeOrigins: ['yto'], months: ['2027-01'], routes: 1, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; }, dryRun: true });
  assert.deepEqual(calls.slice(0, 4), ['NYC>YTO', 'BOG>YTO', 'LIS>YTO', 'PRG>YTO'], 'home legs first, cheapest first');
  assert.equal(homes.requests, 5, '4 home legs + YTO>NYC (NYC>YTO not asked twice)');
  assert.equal(homes.homeRoutesPlanned, 4);
});

test('date pass record-empty: an empty route is stored as a marker and skipped by the next run', async () => {
  const { runDatePass } = require('../../backend/services/domain/fare-map/fare-map-date-pass');
  const dates = require('../../backend/services/domain/fare-map/fare-map-dates');
  const items = new Map(); let calls = 0;
  const fetch = async () => { calls++; return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, data: [] }) }; };
  const dynamo = { send: async c => { const i = c.input; if (i.RequestItems) { for (const w of Object.values(i.RequestItems)[0]) items.set(w.PutRequest.Item.pk.S + '|' + w.PutRequest.Item.sk.S, w.PutRequest.Item); return {}; } if (i.Key?.pk?.S?.startsWith('D#')) return { Item: items.get(i.Key.pk.S + '|' + i.Key.sk.S) }; return {}; } };
  const readRoutes = async o => o === 'YTO' ? [{ destination: 'PRG', priceUsd: 450 }] : [];
  let t = Date.parse('2026-11-27T00:00:00Z');
  const opts = { token: 't', fetch, dynamo, readRoutes, origins: ['YTO'], months: ['2027-01'], routes: 5, env: { FARE_MAP_TABLE: 'tbl' }, clock: () => t, sleep: async ms => { t += ms; }, fresh: true };
  const first = await runDatePass({ ...opts, recordEmpty: true });
  assert.equal(first.emptyMarkers, 2); assert.equal(calls, 2);
  assert.deepEqual(dates.fromRouteItem(items.get('D#PRG#2027-01|YTO')), [], 'a marker reads as no dates');
  const second = await runDatePass({ ...opts, recordEmpty: true });
  assert.equal(second.requests, 0); assert.equal(second.skippedFresh, 2); assert.equal(calls, 2);
  // Without the option nothing is stored for empty routes (unchanged behaviour).
  items.clear(); calls = 0;
  await runDatePass(opts); assert.equal(items.size, 0);
});
