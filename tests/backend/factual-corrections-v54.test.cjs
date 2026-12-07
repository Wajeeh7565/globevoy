'use strict';
// GV-V54 task H: Gemini's 101 Group 1 factual corrections to the 668B registry. The manifest and the registry must agree,
// and the corrected values must be well formed. Eligibility fields are not part of the manifest and are not changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../backend/data/factual-corrections-manifest-v54.json');
const registry = require('../../backend/data/unified-city-registry-1000-668b.json').records;
const byId = new Map(registry.map(r => [r.cityId, r]));
const get = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);

test('the manifest lists 101 factual changes in the categories reviewed', () => {
  assert.equal(manifest.changes.length, 101);
  const allowed = new Set(['timeZone', 'latitude/longitude', 'origin.gateway', 'origin.airportNames', 'displayName', 'aliases']);
  for (const c of manifest.changes) assert.ok(allowed.has(c.field), c.field);
});

test('every manifest value is what the registry now holds', () => {
  for (const c of manifest.changes) {
    const r = byId.get(c.cityId);
    assert.ok(r, c.cityId);
    if (c.field === 'latitude/longitude') assert.deepEqual({ latitude: r.latitude, longitude: r.longitude }, c.newValue, c.cityId);
    else assert.deepEqual(get(r, c.field), c.newValue, c.cityId + ' ' + c.field);
  }
});

test('corrected values are well formed: IANA zones resolve, coordinates are in range, names have no bidi marks', () => {
  for (const c of manifest.changes) {
    const r = byId.get(c.cityId);
    if (c.field === 'timeZone') assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: r.timeZone }), r.timeZone);
    if (c.field === 'latitude/longitude') assert.ok(Math.abs(r.latitude) <= 90 && Math.abs(r.longitude) <= 180, c.cityId);
    if (['displayName', 'aliases', 'origin.airportNames'].includes(c.field))
      assert.equal(/[‎‏‪-‮]/.test(JSON.stringify(get(r, c.field))), false, c.cityId);
  }
});

test('every move of 25 km or more is listed for review with its source', () => {
  const rad = x => x * Math.PI / 180;
  const km = (a, b) => 2 * 6371 * Math.asin(Math.sqrt(Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2));
  const large = manifest.changes.filter(c => c.field === 'latitude/longitude' && km(c.oldValue, c.newValue) >= 25).map(c => c.cityId).sort();
  assert.deepEqual(manifest.largeCoordinateMovesGe25Km.map(m => m.cityId).sort(), large);
  for (const m of manifest.largeCoordinateMovesGe25Km) assert.match(m.sourceUrl, /^https:\/\//);
});
