'use strict';
// GV-REC-V2-V52: the external destination-corrections validator (read-only; synthetic corrections, real datasets).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { validate, loadCurrent } = require('../../ops/datasets/validate-corrections.cjs');
const current = loadCurrent(path.resolve(__dirname, '../..'));
const lisbon = current.cities.get('lisbon-pt');
const ev = 'https://example.org/evidence';

test('mechanically valid corrections are accepted; stale, invalid and unknown ones are rejected', () => {
  const r = validate({ corrections: [
    { cityId: 'lisbon-pt', field: 'timeZone', from: lisbon.timeZone, to: 'Atlantic/Azores', evidence: ev, confidence: 'high' },
    { cityId: 'lisbon-pt', field: 'timeZone', from: lisbon.timeZone, to: 'Europe/Madrid', evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'timeZone', from: 'Wrong/Zone', to: 'Europe/Copenhagen', evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'primaryAirport', from: current.cities.get('aarhus-dk').primaryAirport, to: 'JFK', evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'agodaCityId', from: current.cities.get('aarhus-dk').agodaCityId, to: -1, evidence: ev, confidence: 'high' },
    { cityId: 'no-such-city', field: 'timeZone', from: null, to: 'Europe/Lisbon', evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'displayName', from: 'Aarhus', to: 'Århus', evidence: 'x', confidence: 'high' }
  ] }, current);
  assert.equal(r.accepted.length, 1);
  assert.deepEqual(r.rejected.map(x => x.reason), ['duplicate-correction', 'stale: from does not match the current value', 'airport-in-another-country',
    'invalid-agoda-city-id', 'unknown-city-id (new destinations go in admissionCandidates)', 'evidence-required']);
});

test('eligibility, group and low-confidence changes always need an owner decision; admissions are never applied', () => {
  const a = current.cities.get('aarhus-dk');
  const r = validate({ corrections: [
    { cityId: 'aarhus-dk', field: 'eligibility', from: a.eligibility, to: !a.eligibility, evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'group', from: a.group, to: a.group === 'GROUP_1' ? 'GROUP_2' : 'GROUP_1', evidence: ev, confidence: 'high' },
    { cityId: 'aarhus-dk', field: 'latitude', from: a.latitude, to: a.latitude + 0.01, evidence: ev, confidence: 'low' },
    { cityId: 'aarhus-dk', field: 'longitude', from: a.longitude, to: a.longitude + 5, evidence: ev, confidence: 'high' }
  ], admissionCandidates: [{ name: 'Example', countryCode: 'PT', airports: ['OPO'], evidence: ev }] }, current);
  assert.equal(r.accepted.length, 0);
  assert.equal(r.ownerDecision.length, 4);
  assert.match(r.ownerDecision[3].notes[0], /moves the city \d+ km/);
  assert.equal(r.admissionCandidates.length, 1);
});
