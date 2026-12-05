'use strict';
// GV-REC-V2-V50: fares filed under the provider's city code (fare-city-codes.js).
const test = require('node:test'), assert = require('node:assert/strict');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const ids = require('../../backend/services/domain/fare-map/fare-city-codes');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const providerMappings = require('../../backend/data/provider-mappings-1000-668b.json');
const I = opt._internal;
const ON = { FARE_MAP_METRO_FARE_IDENTITY: 'on' };
const all = I.rows(), eligible = all.filter(I.eligible), byId = new Map(all.map(r => [r.unifiedRegistry?.cityId, r]));
const markets = new Set(eligible.map(I.code));
const tp = new Map(Object.values(providerMappings).find(x => Array.isArray(x) && x.length === 1000).map(x => [x.cityId, x.travelpayouts]));

test('every mapping is validated against the registry and the provider mapping', () => {
  for (const [cityId, e] of Object.entries(ids.FARE_CITY_CODES)) {
    const row = byId.get(cityId);
    assert.ok(row && I.eligible(row), `${cityId} is an eligible registry city`);
    assert.equal(I.code(row), e.market, `${cityId} market code`);
    assert.ok(!markets.has(e.cityCode), `${e.cityCode} is not another eligible market`);
    const physical = tp.get(cityId)?.physicalAirports || [];
    for (const a of e.airports) {
      assert.ok(row.unifiedRegistry.origin.airportCodes.includes(a), `${a} is a registry airport of ${cityId}`);
      assert.equal(physical.find(p => p.code === a)?.cityCode, e.cityCode, `provider files ${a} under ${e.cityCode}`);
    }
    assert.ok(!all.some(r => r.unifiedRegistry?.cityId !== cityId && I.eligible(r) && I.code(r) === e.cityCode), 'no other eligible city owns the code');
  }
  assert.equal(new Set(Object.values(ids.FARE_CITY_CODES).map(e => e.cityCode)).size, Object.keys(ids.FARE_CITY_CODES).length, 'one city per code');
});

test('registry-wide: every provider city code that differs from an eligible market code is mapped or explicitly rejected', () => {
  const seen = [];
  for (const r of eligible) {
    const id = r.unifiedRegistry.cityId, codes = new Set((tp.get(id)?.physicalAirports || []).map(a => a.cityCode).filter(Boolean));
    for (const c of codes) if (c !== I.code(r)) seen.push([id, c]);
  }
  assert.ok(seen.length >= 11);
  for (const [id, c] of seen) {
    const mapped = ids.FARE_CITY_CODES[id]?.cityCode === c, rejected = ids.REJECTED[id]?.code === c || (id === 'washington-d-c-us' && c === 'BWI');
    assert.ok(mapped || rejected, `${id} ${c} needs a decision`);
  }
  // Satellites and gateways are never merged into another city.
  assert.ok(markets.has('MIL') && !Object.values(ids.FARE_CITY_CODES).some(e => e.cityCode === 'MIL'));
  assert.ok(!Object.values(ids.FARE_CITY_CODES).some(e => ['BWI', 'KLO', 'GCN', 'ASR', 'AGB'].includes(e.cityCode)));
});

test('off by default: no resolver, rows unchanged', () => {
  assert.equal(ids.resolver(eligible, I.code, {}), null);
  assert.equal(ids.resolver(eligible, I.code, { FARE_MAP_METRO_FARE_IDENTITY: 'off' }), null);
  const res = ids.resolver(eligible, I.code, ON);
  assert.equal(res.toMarket.size, Object.keys(ids.FARE_CITY_CODES).length);
  assert.equal(res.market('YMQ'), 'YUL'); assert.equal(res.market('LIS'), 'LIS');
  // 'v2' scopes it to Planner V2; the fare map (guest engine) stays off.
  assert.equal(ids.resolver(eligible, I.code, { FARE_MAP_METRO_FARE_IDENTITY: 'v2' }), null);
  assert.equal(ids.resolver(eligible, I.code, { FARE_MAP_METRO_FARE_IDENTITY: 'v2' }, [], 'v2').toMarket.size, Object.keys(ids.FARE_CITY_CODES).length);
});

test('the origin and existing markets are never remapped', () => {
  const montreal = byId.get('montreal-ca');
  assert.equal(ids.resolver([montreal], I.code, ON, ['YUL']), null, 'a search from Montreal keeps YMQ as home');
  const fakeMarket = { unifiedRegistry: { cityId: 'x' }, code: 'YMQ' };
  const res = ids.resolver([montreal, fakeMarket], r => r.code || I.code(r), ON);
  assert.equal(res, null, 'a code that is itself a candidate market is not an alias');
});

test('normalised rows keep direction, dates, observation and source, with provenance', () => {
  const res = ids.resolver(eligible, I.code, ON);
  const base = { month: '2027-03', source: 'travelpayouts-cached', observedAt: '2027-02-01T00:00:00Z', stops: null, durationMinutes: null };
  const rows = [
    { ...base, origin: 'YTO', destination: 'YMQ', departureDate: '2027-03-01', priceUsd: 90 },
    { ...base, origin: 'YMQ', destination: 'YTO', departureDate: '2027-03-06', priceUsd: 95 },
    { ...base, origin: 'YTO', destination: 'LIS', departureDate: '2027-03-01', priceUsd: 400 }
  ];
  const stats = {}, out = ids.normalizeRows(rows, res, stats);
  const out1 = out.find(f => f.destination === 'YUL'), back = out.find(f => f.origin === 'YUL');
  assert.deepEqual(out1, { ...rows[0], destination: 'YUL', fareDestinationCode: 'YMQ', fareCodeKind: 'city-code' });
  assert.deepEqual(back, { ...rows[1], origin: 'YUL', fareOriginCode: 'YMQ', fareCodeKind: 'city-code' });
  assert.equal(out.find(f => f.destination === 'LIS'), rows[2], 'unaffected rows are the same objects');
  assert.equal(stats.cityCodeUsed, 2);
});

test('an exact market-code fare wins over a city-code fare on the same date; aliases never duplicate', () => {
  const res = ids.resolver(eligible, I.code, ON);
  const r = (destination, priceUsd, departureDate = '2027-03-01') => ({ origin: 'YTO', destination, departureDate, month: '2027-03', priceUsd, source: 'travelpayouts-cached', observedAt: '2027-02-01T00:00:00Z' });
  const stats = {}, out = ids.normalizeRows([r('YUL', 120), r('YMQ', 80), r('YMQ', 70, '2027-03-02'), r('YMQ', 75, '2027-03-02')], res, stats);
  assert.equal(out.filter(f => f.departureDate === '2027-03-01').length, 1);
  assert.equal(out.find(f => f.departureDate === '2027-03-01').priceUsd, 120, 'the physical-airport fare is kept, not the cheaper city-code estimate');
  assert.deepEqual(out.filter(f => f.departureDate === '2027-03-02').map(f => f.priceUsd), [70]);
  assert.equal(stats.cityCodeDroppedForExact, 1); assert.equal(stats.cityCodeCollapsed, 1);
  // Planner V2's fare book applies the same precedence across partitions.
  const book = createFareBook({ nowMs: Date.parse('2027-02-01T00:00:00Z'), alias: c => c });
  book.addRows([{ ...r('YUL', 80), fareCodeKind: 'city-code', fareDestinationCode: 'YMQ' }, r('YUL', 120)]);
  const hit = book.lookup('YTO', 'YUL', '2027-03-01');
  assert.equal(hit.priceUsd, 120); assert.equal(hit.fareCodeKind, undefined);
  const only = createFareBook({ nowMs: Date.parse('2027-02-01T00:00:00Z'), alias: c => c }).addRows([{ ...r('YUL', 80), fareCodeKind: 'city-code', fareDestinationCode: 'YMQ' }]);
  assert.equal(only.lookup('YTO', 'YUL', '2027-03-01').fareCode, 'YMQ');
  // A city-code outbound fare never becomes a mirrored return.
  const home = createFareBook({ nowMs: Date.parse('2027-02-01T00:00:00Z'), alias: c => c, home: 'YTO' });
  home.addRows([{ ...r('YUL', 80), fareCodeKind: 'city-code', fareDestinationCode: 'YMQ' }, r('LIS', 300)]);
  assert.equal(home.lookup('YUL', 'YTO', '2027-03-01'), null);
  assert.equal(home.lookup('LIS', 'YTO', '2027-03-01').mirrored, true, 'existing behaviour for other cities is unchanged');
});

test('fare-map search: Montreal fares filed under YMQ form a trip only when on; other cities unchanged', async () => {
  const NOW = Date.parse('2027-02-01T12:00:00Z'), obs = new Date(NOW).toISOString();
  const toronto = byId.get('toronto-ca'), montreal = byId.get('montreal-ca'), boston = byId.get('boston-us');
  const map = new Map(), add = (o, d, p, date) => { const k = `${o}#2027-03`; map.set(k, [...(map.get(k) || []), { origin: o, destination: d, month: '2027-03', departureDate: date, priceUsd: p, source: 'travelpayouts-cached', observedAt: obs, stops: 0, durationMinutes: 80 }]); };
  add('YTO', 'YMQ', 90, '2027-03-01'); add('YMQ', 'YTO', 95, '2027-03-06');
  add('YTO', 'BOS', 120, '2027-03-01'); add('BOS', 'YTO', 125, '2027-03-06');
  const reads = [];
  const options = env => ({ env: { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'globevoy-fare-map', FARE_MAP_REQUIRE_LIVE: 'false', ...env }, now: NOW,
    rows: [toronto, montreal, boston], readRoutes: async (o, m) => { reads.push(o); return (map.get(`${o}#${m}`) || []).map(r => ({ ...r })); }, timeBudgetMs: 5000 });
  const query = { origin: 'YYZ', budget: 3000, currency: 'USD', nights: 5, month: '2027-03', adults: 1, destinationCount: 1 };
  const off = await opt.search(query, options({}));
  const cities = r => new Set((r.tours || []).flatMap(t => t.stops.map(s => s.airportCode || s.cityCode)));
  assert.ok(!cities(off).has('YUL'), 'off: Montreal has no usable fare');
  assert.ok(!reads.includes('YMQ'), 'off: the city-code partition is never read');
  const on = await opt.search(query, options(ON));
  const mtl = (on.tours || []).find(t => t.stops.some(s => (s.airportCode || s.cityCode) === 'YUL'));
  assert.ok(mtl, 'on: Montreal forms a trip from its city-code fares');
  assert.ok(reads.includes('YMQ'), 'on: the return partition filed under YMQ is read');
  for (const l of mtl.legs) {
    assert.equal(l.providerDateEvidence.fareCodeKind, 'city-code');
    assert.equal(l.providerDateEvidence.exactAirportMatch, false);
  }
  assert.equal(mtl.legs[0].providerDateEvidence.providerDestination, 'YMQ');
  assert.equal(mtl.legs.at(-1).providerDateEvidence.providerOrigin, 'YMQ');
  assert.equal(mtl.legs.at(-1).departureDate, '2027-03-06', 'the observed return date, never a mirrored outbound');
  assert.equal(mtl.fareMap.mirroredReturn, false);
  const bos = t => (t.tours || []).filter(x => x.stops.some(s => (s.airportCode || s.cityCode) === 'BOS')).map(x => x.estimatedTotalUsd);
  assert.ok(bos(off).length > 0, 'the control city forms a trip');
  assert.deepEqual(bos(on), bos(off), 'an unaffected city is priced the same');
});
