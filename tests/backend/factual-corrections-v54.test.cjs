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

// GV-V54 review correction: every registry change, derived fields included, must be documented in the manifest.
// Reverting the documented changes (primary and derived) must reproduce the pre-correction registry exactly
// (canonical hash recorded in the manifest), so an undocumented change to any field fails here.
const crypto = require('node:crypto');
const registryPath = '../../backend/data/unified-city-registry-1000-668b.json';
const setPath = (o, p, v) => { const ks = p.split('.'); const last = ks.pop(); ks.reduce((x, k) => x[k], o)[last] = v; };
const cityRegistry = require('../../backend/services/cities/registry/city-registry');
const normalize = cityRegistry._internal.normalize; // the normaliser the runtime search index uses

test('reverting every documented change, derived search names included, reproduces the pre-correction registry', () => {
  assert.ok(manifest.baseRegistry?.canonicalSha256, 'manifest records the pre-correction registry hash');
  const restored = JSON.parse(JSON.stringify(require(registryPath)));
  const restoredById = new Map(restored.records.map(r => [r.cityId, r]));
  for (const c of [...manifest.changes, ...(manifest.derivedChanges || [])]) {
    const r = restoredById.get(c.cityId);
    assert.ok(r, c.cityId);
    if (c.field === 'latitude/longitude') { r.latitude = c.oldValue.latitude; r.longitude = c.oldValue.longitude; }
    else setPath(r, c.field, c.oldValue);
  }
  const sha = crypto.createHash('sha256').update(JSON.stringify(restored)).digest('hex');
  assert.equal(sha, manifest.baseRegistry.canonicalSha256, 'the registry differs from its base by something the manifest does not document');
});

test('derived search names are documented and consistent with the corrected names and aliases', () => {
  const derived = manifest.derivedChanges || [];
  assert.deepEqual(derived.map(d => `${d.cityId} ${d.field}`).sort(),
    ['basel-switzerland-mulhouse-ch normalizedSearchNames', 'elat-il normalizedSearchNames']);
  for (const d of derived) {
    const r = byId.get(d.cityId);
    assert.deepEqual(r.normalizedSearchNames, d.newValue, d.cityId);
    // the derived list gains exactly the normalised forms of the corrected name/aliases it was not already holding
    const added = d.newValue.filter(v => !d.oldValue.includes(v));
    for (const v of added) assert.ok([r.displayName, ...r.aliases].map(normalize).includes(v), `${d.cityId}: ${v}`);
  }
  // registry-wide invariant: normalizedSearchNames holds the normalised display name and every alias, already normalised
  for (const r of registry) {
    for (const v of [r.displayName, ...(r.aliases || [])].map(normalize)) assert.ok(r.normalizedSearchNames.includes(v), `${r.cityId}: ${v}`);
    for (const v of r.normalizedSearchNames) assert.equal(v, normalize(v), r.cityId);
  }
  // no generated search-index file exists: the runtime index is built in memory from the registry
  assert.equal(manifest.searchIndex?.generatedFiles?.length, 0);
});

test('the in-memory city search index built from the corrected 668B registry resolves the corrected names', () => {
  const previous = process.env.ENABLE_PROVIDER_MAPPING_COMPLETION_668B;
  process.env.ENABLE_PROVIDER_MAPPING_COMPLETION_668B = 'true';
  try {
    const resolveCity = cityRegistry.resolveRegistryCity;
    assert.equal(resolveCity('Eilat')?.cityId, 'elat-il');
    assert.equal(resolveCity('Basel', { countryCode: 'CH' })?.cityId, 'basel-switzerland-mulhouse-ch');
    assert.equal(resolveCity('Umueri')?.cityId, 'umueri-ng');
  } finally {
    if (previous === undefined) delete process.env.ENABLE_PROVIDER_MAPPING_COMPLETION_668B;
    else process.env.ENABLE_PROVIDER_MAPPING_COMPLETION_668B = previous;
  }
});

test('corrected coordinates follow the documented reference semantics (city centre, WGS 84, GeoNames record)', () => {
  const s = manifest.coordinateSemantics;
  assert.ok(s, 'manifest documents coordinate semantics');
  assert.equal(s.reference, 'city-centre');
  assert.equal(s.datum, 'WGS84');
  assert.equal(s.units, 'decimal-degrees');
  const decimals = x => (String(x).split('.')[1] || '').length;
  const allowedRefs = new Set([s.reference, ...(s.allowedExceptions || [])]);
  for (const c of manifest.changes.filter(c => c.field === 'latitude/longitude')) {
    assert.ok(allowedRefs.has(c.coordinateReference), c.cityId);
    if (c.coordinateReference !== s.reference) {
      assert.equal(c.geonameId, null, `${c.cityId}: non-city-centre exception must declare geonameId=null`);
      assert.ok(c.provenanceNote, `${c.cityId}: non-city-centre exception must include provenanceNote`);
      assert.notEqual(c.confidence, 'verified', `${c.cityId}: unverified town-centre exception cannot claim confidence=verified`);
    }
    const { latitude, longitude } = c.newValue;
    assert.ok(Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180, c.cityId);
    assert.ok(decimals(latitude) <= s.maxDecimals && decimals(longitude) <= s.maxDecimals, c.cityId);
    // city-centre points are never described as airport locations
    if (c.coordinateReference === s.reference) {
      assert.doesNotMatch(c.justification.split(/ with | to /i).slice(1).join(' '), /airport/i, c.cityId);
    }
    if (c.geonameId !== undefined) {
      if (c.geonameId === null) assert.ok(c.provenanceNote, c.cityId);
      else {
        assert.ok(Number.isInteger(c.geonameId) && c.geonameId > 0, c.cityId);
        assert.equal(c.recordUrl, `https://www.geonames.org/${c.geonameId}/`, c.cityId);
        assert.ok(c.recordDistanceKm <= s.maxRecordDistanceKm, c.cityId);
      }
    }
  }
  // every large move cites its GeoNames record (or explains why none exists)
  for (const m of manifest.largeCoordinateMovesGe25Km) assert.ok(Number.isInteger(m.geonameId) || (m.geonameId === null && m.provenanceNote), m.cityId);
});
