// GV-PROVIDER-RESEARCH: the SerpApi Google Flights vs Ignav itinerary matcher (ops/serpapi/flight-match.mjs).
// Synthetic segments only; no supplier response is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFlightNumber, matchSegments, matchItineraries } from '../../ops/serpapi/flight-match.mjs';

const g = (flight, from, to, depart) => ({ ...parseFlightNumber(flight), from, to, depart });

test('flight numbers normalise with and without carrier codes', () => {
  assert.deepEqual(parseFlightNumber('BA 504'), { carrier: 'BA', number: '504' });
  assert.deepEqual(parseFlightNumber('BA504'), { carrier: 'BA', number: '504' });
  assert.deepEqual(parseFlightNumber('504'), { carrier: null, number: '504' });
  assert.deepEqual(parseFlightNumber('504', 'ba'), { carrier: 'BA', number: '504' });
  assert.deepEqual(parseFlightNumber('U2 0101'), { carrier: 'U2', number: '101' });
  assert.deepEqual(parseFlightNumber('9W12'), { carrier: '9W', number: '12' });
});

test('BA92+BA504 matches BA92+504 (the Trial A bug), validating what both sides give', () => {
  const google = [g('BA 92', 'YYZ', 'LHR', '2027-02-10 17:40'), g('BA 504', 'LHR', 'LIS', '2027-02-11 09:05')];
  const ignav = [g('BA92', 'YYZ', 'LHR', '2027-02-10T17:40'), g('504', 'LHR', 'LIS', '2027-02-11T09:05')];
  const v = matchSegments(google, ignav);
  assert.equal(v.level, 'flight-numbers-only', 'carrier missing on one side is reported, not assumed');
  assert.equal(v.airports, true);
  assert.equal(v.departure, true);
  assert.equal(matchSegments(google, [g('BA92', 'YYZ', 'LHR', '2027-02-10T17:40'), g('BA504', 'LHR', 'LIS', '2027-02-11T09:05')]).level, 'full');
});

test('different carrier, airport, departure time or segment count is not a match', () => {
  const base = [g('BA 92', 'YYZ', 'LHR', '2027-02-10 17:40')];
  assert.equal(matchSegments(base, [g('AA92', 'YYZ', 'LHR', '2027-02-10T17:40')]), null);
  assert.equal(matchSegments(base, [g('BA92', 'YYZ', 'LGW', '2027-02-10T17:40')]), null);
  assert.equal(matchSegments(base, [g('BA92', 'YYZ', 'LHR', '2027-02-11T17:40')]), null);
  assert.equal(matchSegments(base, [g('BA92', 'YYZ', 'LHR', null), g('BA504', 'LHR', 'LIS', null)]), null);
});

test('itineraries pair one-to-one and report what only one side found', () => {
  const r = matchItineraries(
    [{ segments: [g('TP 262', 'YYZ', 'LIS', null)], price: 1149 }, { segments: [g('EI 126', 'YYZ', 'DUB', null), g('EI 482', 'DUB', 'LIS', null)], price: 747 }],
    [{ segments: [g('262', null, null, null)], price: 1149 }, { segments: [g('211', null, null, null), g('982', null, null, null)], price: 952 }]);
  assert.equal(r.matched.length, 1);
  assert.equal(r.matched[0].bMinusAPct, 0);
  assert.deepEqual(r.onlyInA, ['EI126+EI482 747']);
  assert.deepEqual(r.onlyInB, ['??211+??982 952']);
});
