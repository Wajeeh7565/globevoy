'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { compatibleProof } = require('../../ops/planner-v2/v52-admission.cjs');
const { addBriefEvidence } = require('../../backend/services/domain/flight-intelligence/brief-options');
const { compare } = require('../../ops/planner-v2/v52-dataset-check.cjs');

test('alternative dates cannot consume the route-set ranking limit in a distinct replay', () => {
  const ctx = { limitUsd: 500, cities: new Map() };
  const ranker = createRanker({ weights: { similarity: 0 }, model: (_, t) => t.value });
  const trip = (cities, day, value) => ({ cities, start: '2027-01-' + day, key: cities.join('>'),
    p50Usd: 100, pWithinLimit: 0.95, legs: [], stays: [], value });
  const best = trip(['MAD', 'LIS'], '10', 1);
  const reverse = trip(['LIS', 'MAD'], '12', 0.99);
  const other = trip(['BCN'], '13', 0.7);
  const pool = [best, reverse, other];
  assert.deepEqual(ranker.rank(pool, ctx, { topN: 2 }).map(t => t.key), [best.key, reverse.key]);
  assert.deepEqual(ranker.rank(pool, ctx, { topN: 2, groupOf: t => [...t.cities].sort().join('|') }).map(t => t.key),
    [best.key, other.key]);
});

test('admission package requires same-cohort fares and a stay covering the arrival and return', () => {
  const row = { identity: { stable: true, preferredAirport: 'LIS', timeZone: 'Europe/Lisbon', cityId: 'lisbon-pt', coordinates: [38.72, -9.14] } };
  const cutoff = Date.parse('2026-12-05T07:26:00Z'), observedAt = '2026-12-05T07:00:00Z';
  const leg = { observedAt, cohortId: 'dec', currency: 'USD', fareUnits: 1, totalUsd: 250,
    physicalScope: 'airport', evidencePurpose: 'passenger-scheduled', operatorConfirmed: true, fareBasisCompatible: true, stops: 0, source: 'fixture' };
  const outbound = { ...leg, id: 'out', from: 'YYZ', to: 'LIS', departureLocalDate: '2027-01-12',
    departureUtc: '2027-01-13T02:00:00Z', arrivalUtc: '2027-01-13T09:00:00Z' };
  const back = { ...leg, id: 'back', from: 'LIS', to: 'YYZ', departureLocalDate: '2027-01-19',
    departureUtc: '2027-01-19T14:00:00Z', arrivalUtc: '2027-01-19T21:00:00Z' };
  const stay = { cityId: 'lisbon-pt', checkIn: '2027-01-13', checkOut: '2027-01-19', occupancyAdults: 1, totalUsd: 350,
    allFeesIncluded: true, observedAt, source: 'fixture', observationId: 'stay' };
  const bundle = { cohortId: 'dec', outbound: [outbound], return: [back], package: { cohortId: 'dec', outboundId: 'out', returnId: 'back',
    submittedUsd: 1000, protectedLimitUsd: 900, adults: 1, stay } };
  assert.ok(compatibleProof(bundle, row, cutoff));
  assert.equal(compatibleProof({ ...bundle, return: [{ ...back, cohortId: 'nov' }] }, row, cutoff), null);
  assert.equal(compatibleProof({ ...bundle, package: { ...bundle.package, stay: { ...stay, checkIn: '2027-01-12' } } }, row, cutoff), null);
  assert.equal(compatibleProof({ ...bundle, package: { ...bundle.package, stay: { ...stay, totalUsd: 500 } } }, row, cutoff), null);
  const shortReturn = { ...back, departureLocalDate: '2027-01-15', departureUtc: '2027-01-15T14:00:00Z', arrivalUtc: '2027-01-15T21:00:00Z' };
  const shortStay = { ...stay, checkOut: '2027-01-15' };
  assert.equal(compatibleProof({ ...bundle, return: [shortReturn], package: { ...bundle.package, stay: shortStay } }, row, cutoff), null);
});

test('dataset validation flags stable IDs and new physical ownership while allowing evidence-backed review', () => {
  const row = { market: 'LIS', cityId: 'lisbon-pt', registryEligible: true,
    identity: { registryIncludesRequestAirport: true, requestAirportMatches: true, sharedRegistryAirportOwners: [] },
    geography: { latitude: 38, longitude: -9, timeZone: 'Europe/Lisbon' }, accommodation: { qualifiedProperties: 50 } };
  assert.equal(compare([row], [row]).reviewRequired, false);
  const bad = { ...row, cityId: 'other', identity: { ...row.identity, sharedRegistryAirportOwners: ['OPO'] } };
  assert.deepEqual(compare([row], [bad]).issues.map(r => r.reason), ['stable-city-id-changed', 'new-shared-physical-airport-ownership']);
});

test('the North America brief uses the registry family inside the Americas world region', () => {
  const cities = new Map([['YUL', { family: 'north-america', row: { unifiedRegistry: { worldRegion: 'Americas' } } }],
    ['MEX', { family: 'latin-america', row: { unifiedRegistry: { worldRegion: 'Americas' } } }]]);
  const assessment = { interests: { matches: [{ hits: [] }] }, travel: { usefulHours: [72] } };
  const grade = code => addBriefEvidence({ cities: [code], assessment }, cities, { regions: ['North America'] }).briefFit.geographyOk;
  assert.equal(grade('YUL'), true);
  assert.equal(grade('MEX'), false);
});
