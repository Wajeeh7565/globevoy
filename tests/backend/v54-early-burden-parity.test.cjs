'use strict';
// PR #300 review (A): the early travel-burden screen (FARE_MAP_EARLY_TRAVEL_BURDEN, default off) must never reject a
// candidate that the final feasibility guard (route-feasibility.evaluateTour, run in generated-tour after the live
// check) would accept, and shadow mode must count each candidate once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { earlyBurden } = require('../../backend/services/domain/routing/early-travel-burden');
const rf = require('../../backend/services/domain/routing/route-feasibility');
const { haversineKm } = rf._internal;

const DAY = 864e5;
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY;
const NOW = Date.parse('2027-01-01');

function trip(origin, stops, dates) {
  const nodes = [origin, ...stops, origin];
  return { origin, stops, legs: dates.map((departureDate, i) => ({ from: nodes[i], to: nodes[i + 1], mode: 'flight', departureDate })) };
}
// Complete product sets per leg, as the verifier may select them (scheduleBounds' evidence contract).
const evidenceFor = (tour, options) => leg => {
  const i = tour.legs.indexOf(leg);
  return { kind: 'authorized-compatible-products', completeForVerification: true, source: 'fixture',
    from: leg.from.airportCode, to: leg.to.airportCode, date: leg.departureDate,
    observedAt: '2027-01-01', expiresAt: '2027-01-02', options: options[i] };
};
// What the final guard sees when the live check selects option pick[i] on leg i: the stay is re-dated from the live
// arrival (generated-tour attempt()), the leg carries the provider duration and connections, and the planned distance.
function finalAccepts(tour, options, query = {}) {
  const nodes = [tour.origin, ...tour.stops, tour.origin];
  const n = tour.legs.length;
  const combos = options.reduce((acc, list) => acc.flatMap(prefix => list.map(o => [...prefix, o])), [[]]);
  return combos.some(pick => {
    const stops = tour.stops.map((s, i) => ({ ...s, nights: days(pick[i].arrivalDate, tour.legs[i + 1].departureDate) }));
    if (stops.some(s => s.nights < 2)) return false; // fare-map-live-arrival-or-stay-conflict
    const legs = tour.legs.map((l, i) => ({ ...l, durationMinutes: pick[i].minutes, transfers: pick[i].connections,
      distanceKm: Math.round(haversineKm(nodes[i], nodes[i + 1])) }));
    assert.equal(legs.length, n);
    return rf.evaluateTour({ origin: tour.origin, stops, legs, totalNights: stops.reduce((a, s) => a + s.nights, 0) }, query).accepted;
  });
}

test('rounding: the early screen uses the final guard\'s own travel-hours function (no separate approximation)', () => {
  const node = (airportCode, latitude, longitude) => ({ airportCode, city: airportCode, country: 'france', latitude, longitude });
  const origin = node('AJX', 50.305205718756284, 9.592515136856825);
  const stops = [node('AAX', 51.8199008944537, -2.9256669166151745), node('ABX', 59.23806632367804, -5.8192979431801)];
  const tour = trip(origin, stops, ['2027-01-10', '2027-01-14', '2027-01-19']);
  const options = [
    [{ arrivalDate: '2027-01-10', minutes: 373, connections: 2 }, { arrivalDate: '2027-01-10', minutes: 1239, connections: 2 }],
    [{ arrivalDate: '2027-01-15', minutes: 941, connections: 0 }, { arrivalDate: '2027-01-15', minutes: 1449, connections: 0 }],
    [{ arrivalDate: '2027-01-19', minutes: 977, connections: 2 }, { arrivalDate: '2027-01-20', minutes: 1191, connections: 0 }]];
  assert.equal(finalAccepts(tour, options), true, 'a selectable live itinerary passes the final guard');
  assert.deepEqual(earlyBurden(tour, {}, evidenceFor(tour, options), NOW), []);
});

test('provider durations are read the way the final guard reads them (seconds-sized values normalised)', () => {
  const node = (airportCode, latitude, longitude) => ({ airportCode, city: airportCode, country: 'canada', latitude, longitude });
  const yyz = node('YYZ', 43.68, -79.63), yul = node('YUL', 45.47, -73.74), yow = node('YOW', 45.32, -75.67);
  const tour = trip(yyz, [yul, yow], ['2027-01-10', '2027-01-12', '2027-01-15']);
  const options = [[{ arrivalDate: '2027-01-10', minutes: 3000, connections: 0 }],
    [{ arrivalDate: '2027-01-12', minutes: 60, connections: 0 }], [{ arrivalDate: '2027-01-15', minutes: 70, connections: 0 }]];
  assert.equal(finalAccepts(tour, options), true);
  assert.deepEqual(earlyBurden(tour, {}, evidenceFor(tour, options), NOW), []);
});

test('property: whenever the early screen rejects, no selectable live itinerary passes the final guard', () => {
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let rejected = 0;
  for (let k = 0; k < 2500; k++) {
    const count = 2 + Math.floor(rnd() * 2);
    const node = i => ({ airportCode: 'A' + String.fromCharCode(65 + i) + 'X', city: 'c' + i, country: 'france',
      latitude: 30 + rnd() * 30, longitude: -10 + rnd() * (rnd() < 0.5 ? 30 : 200) });
    const origin = node(9), stops = Array.from({ length: count }, (_, i) => node(i));
    let d = '2027-01-10'; const dates = [d];
    for (let i = 0; i < count; i++) { d = addDays(d, 1 + Math.floor(rnd() * 7)); dates.push(d); }
    const tour = trip(origin, stops, dates);
    const withEvidence = rnd() < 0.6;
    const options = tour.legs.map(l => withEvidence
      ? Array.from({ length: 2 }, () => ({ arrivalDate: addDays(l.departureDate, rnd() < 0.7 ? 0 : 1), minutes: 30 + Math.floor(rnd() * 1500), connections: Math.floor(rnd() * 3) }))
      // No evidence: the live check may still find a same-day, nonstop itinerary of any short duration.
      : [{ arrivalDate: l.departureDate, minutes: 1, connections: 0 }]);
    const reasons = earlyBurden(tour, {}, withEvidence ? evidenceFor(tour, options) : undefined, NOW);
    if (!reasons.length) continue;
    rejected++;
    assert.equal(finalAccepts(tour, options), false, 'early rejected ' + JSON.stringify({ reasons, dates, options }));
  }
  assert.ok(rejected > 50, 'the sweep exercises rejections: ' + rejected);
});

test('the early screen still rejects stays the final guard can never accept, with the guard\'s rule codes', () => {
  const node = (airportCode, latitude, longitude) => ({ airportCode, latitude, longitude });
  const yyz = node('YYZ', 43.68, -79.63), lis = node('LIS', 38.77, -9.13), vno = node('VNO', 54.63, 25.28);
  const tour = trip(yyz, [lis, vno], ['2027-01-10', '2027-01-12', '2027-01-15']);
  const reasons = earlyBurden(tour, {});
  assert.ok(reasons.includes('insufficient-nights-for-travel-burden'));
  assert.ok(reasons.includes('five-night-trip-should-not-chain-long-haul-destinations'));
  assert.ok(reasons.every(r => !r.includes(':')), 'rule codes only, no place names');
});
