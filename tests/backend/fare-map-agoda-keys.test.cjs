'use strict';
// GV-REC-V2-V49: Agoda city summary lookup by stable city identity (metropolitan-code markets).
const test = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../../backend/services/domain/fare-map/agoda-summary-keys');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const summary = require('../../backend/data/agoda-city-accommodation-summary.json');
const { rows, code, eligible, cityAccommodation, hotelQuality, cityTierCap, dynamicRows } = optimizer._internal;

const AFFECTED = { 'montreal-ca': ['YUL', 'YMQ'], 'beijing-cn': ['PEK', 'BJS'], 'shanghai-cn': ['PVG', 'SHA'],
  'washington-d-c-us': ['DCA', 'WAS'], 'reykjavik-is': ['KEF', 'REK'], 'dakar-sn': ['DSS', 'DKR'],
  // GV-REC-V2-V50
  'alexandria-eg': ['HBE', 'ALY'], 'medan-id': ['KNO', 'MES'] };
const byCity = new Map(rows().map(r => [r.unifiedRegistry?.cityId, r]));
const entry = key => Object.fromEntries(summary.fields.map((f, i) => [f, summary.cities[key][i]]));
const withEnv = (vars, fn) => { const old = {}; for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(vars)) old[k] == null ? delete process.env[k] : process.env[k] = old[k]; } };

test('the mapping is explicit and validated: eligible markets with no own entry, metro keys that exist', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(AFFECTED).map(([c, [, k]]) => [c, k])), keys.SUMMARY_KEY_BY_CITY);
  for (const [cityId, [market, key]] of Object.entries(AFFECTED)) {
    const row = byCity.get(cityId);
    assert.ok(row, cityId);
    assert.equal(code(row), market, cityId);
    assert.equal(eligible(row), true, cityId);
    assert.equal(summary.cities[market], undefined, `${market} has its own entry; a mapping would hide it`);
    assert.ok(Array.isArray(summary.cities[key]), `${key} missing from the summary`);
  }
  assert.equal(new Set(Object.values(keys.SUMMARY_KEY_BY_CITY)).size, 8, 'one summary key per city');
});

test('affected cities read their metropolitan entry: supply, quality and stay-tier cap', () => {
  const expectedCap = { 'montreal-ca': 1, 'beijing-cn': 1, 'shanghai-cn': 1.5, 'washington-d-c-us': 1.5, 'reykjavik-is': 1, 'dakar-sn': 0,
    'alexandria-eg': 0, 'medan-id': 1 };
  for (const [cityId, [, key]] of Object.entries(AFFECTED)) {
    const row = byCity.get(cityId);
    assert.deepEqual(cityAccommodation(row), entry(key), cityId);
    assert.equal(cityTierCap(row), expectedCap[cityId], cityId);
    assert.notEqual(hotelQuality(row), 0.35, cityId);
  }
  // Dakar has one good 3-4 star property: found, but still below every supply threshold.
  assert.equal(cityAccommodation(byCity.get('dakar-sn')).good3to4Stars, 1);
});

test('unaffected cities are unchanged: every other registry and dynamic row reads its own market code', () => {
  let checked = 0;
  for (const row of [...rows(), ...dynamicRows(rows())]) {
    const cityId = row.unifiedRegistry?.cityId;
    if (AFFECTED[cityId] || cityId === 'saint-louis-sn') continue;
    const c = String(code(row) || '').toUpperCase();
    const want = summary.cities[c] ? entry(c) : null;
    assert.deepEqual(cityAccommodation(row), want, cityId);
    checked++;
  }
  assert.ok(checked > 3000, `checked ${checked}`);
  for (const [cityId, market] of [['toronto-ca', 'YTO'], ['lisbon-pt', 'LIS'], ['new-york-us', 'NYC'], ['london-gb', 'LON']]) {
    const row = byCity.get(cityId);
    if (row) assert.deepEqual(cityAccommodation(row), entry(market), cityId);
  }
});

test('a colliding code never borrows another city\'s entry (Saint-Louis is filed under DKR; DKR is Dakar)', () => {
  const stl = byCity.get('saint-louis-sn');
  assert.ok(stl);
  assert.equal(code(stl), 'DKR');
  assert.equal(eligible(stl), false);
  assert.equal(cityAccommodation(stl), null);
  assert.equal(keys.summaryKey({ unifiedRegistry: { cityId: 'somewhere-else' } }, 'YMQ'), null);
  assert.equal(keys.summaryKey({ unifiedRegistry: { cityId: 'somewhere-else' } }, 'lis'), 'LIS');
});

test('rollback: FARE_MAP_AGODA_CITY_KEYS=off restores the market-code-only lookup', () => {
  withEnv({ FARE_MAP_AGODA_CITY_KEYS: 'off' }, () => {
    for (const cityId of Object.keys(AFFECTED)) {
      assert.equal(cityAccommodation(byCity.get(cityId)), null, cityId);
      assert.equal(hotelQuality(byCity.get(cityId)), 0.35, cityId);
      assert.equal(cityTierCap(byCity.get(cityId)), 0, cityId);
    }
    assert.deepEqual(cityAccommodation(byCity.get('saint-louis-sn')), entry('DKR'));
  });
});
