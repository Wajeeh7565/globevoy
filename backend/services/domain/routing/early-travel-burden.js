'use strict';

// GV-V54 early travel-burden screen (FARE_MAP_EARLY_TRAVEL_BURDEN, default off).
// PR #300 review: the screen runs the final guard itself (route-feasibility.evaluateTour, with the stay-burden
// tiers and the guard's travel-hours function) on the most favourable trip the live check could still produce, and
// keeps only the guard rules that can only get worse after the live check. So it never rejects a candidate that the
// final guard would accept; it is not a separate approximation.
//   Most favourable trip: departure dates and airports fixed (the live check keeps them); each stay starts on the
//   earliest arrival day the verifier could select (the departure day without complete evidence); each leg has the
//   shortest door-to-door time and fewest connections it could have; distances are the planned great-circle
//   distance less 100 km (airport positions), never more than the leg's planned distance.
const { _internal: { haversineKm, estimateLegTravelHours }, guardEnabled, evaluateTour } = require('./route-feasibility');
const DAY = 86400000;
const AIRPORT_OVERHEAD_HOURS = 3.5, CONNECTION_HOURS = 1.75;
const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const code = n => n?.airportCode ?? n?.code;
const flight = l => String(l?.mode || l?.transportType).toLowerCase() === 'flight';
const located = n => Number.isFinite(n?.latitude) && Number.isFinite(n?.longitude) && !n.gatewayAirport;
const days = (start,end) => (Date.parse(end) - Date.parse(start)) / DAY;
// Final-guard rules that are monotone in the bounds above: fewer nights, longer journeys, more connections or longer
// distances can only add them. Route-shape rules (backtracking, regions, duplicates, airports, median-leg rules) do not
// depend on the live check, or are not monotone in distance, and are left to the final guard.
const MONOTONE = [/^minimum-two-nights-per-destination-not-met$/, /^too-many-stops-for-\d+-night-trip$/, /^trip-too-rushed-for-stop-count$/,
  /^insufficient-nights-for-travel-burden$/, /^insufficient-usable-destination-time$/, /^five-night-/, /^short-trip-ultra-long-haul-/,
  /^short-trip-long-haul-cities-are-too-far-apart$/, /^too-much-of-trip-is-spent-in-transit$/, /^too-many-connections-on-leg-\d+$/,
  /^short-trip-leg-\d+-has-too-many-connections$/];

function scheduleBounds(leg, evidence, now = Date.now()) {
  // Optional server-side evidence describing a complete set of the exact products
  // the verifier may select for this leg. An ordinary timetable is advisory only.
  if (!evidence || evidence.completeForVerification !== true || evidence.kind !== 'authorized-compatible-products' ||
      !(Date.parse(evidence.observedAt) <= now) || !(Date.parse(evidence.expiresAt) > now) ||
      evidence.from !== code(leg.from) || evidence.to !== code(leg.to) || evidence.date !== leg.departureDate ||
      !evidence.source || !Array.isArray(evidence.options) || !evidence.options.length) return null;
  const valid = o => Number.isFinite(o.minutes) && o.minutes > 0 && Number.isInteger(o.connections) && o.connections >= 0 &&
    !!iso(o.arrivalDate) && o.arrivalDate >= leg.departureDate;
  if (!evidence.options.every(valid)) return null;
  // Hours exactly as the final guard computes them for a live leg with that duration and those connections.
  const hoursOf = o => estimateLegTravelHours({ mode: 'flight', durationMinutes: o.minutes, transfers: o.connections });
  return { hours: Math.min(...evidence.options.map(hoursOf)),
    connections:Math.min(...evidence.options.map(o=>o.connections)), firstArrival:evidence.options.map(o=>o.arrivalDate).sort()[0] };
}

// A leg for which the final guard computes at most `bounds.hours` with `bounds.connections` connections
// (without evidence: the bare airport overhead and no known connections).
function boundLeg(leg, distanceKm, bounds) {
  const { durationMinutes, tripDurationMinutes, duration, providerDurationMinutes, transfers, stops, connectionCount, segments, ...rest } = leg;
  const out = { ...rest, mode: 'flight', transportType: 'flight', distanceKm: Math.max(0.001, distanceKm) };
  if (!bounds) return { ...out, durationMinutes: 1e-6 };
  const minutes = (bounds.hours - AIRPORT_OVERHEAD_HOURS - bounds.connections * CONNECTION_HOURS) * 60;
  // The guard reads durations above 2,500 as seconds; the cap keeps the bound a lower bound.
  return { ...out, transfers: bounds.connections, durationMinutes: Math.min(2500, Math.max(1e-6, minutes)) };
}

function earlyBurden(tour, query = {}, evidenceFor, now) {
  if (!guardEnabled()) return [];
  const { stops, legs, origin } = tour;
  if (!Array.isArray(stops) || stops.length < 2 || !Array.isArray(legs) || legs.length !== stops.length + 1 ||
      !legs.every(l=>flight(l)&&code(l.from)&&code(l.to)&&iso(l.departureDate))) return [];
  const nodes = [origin,...stops,origin];
  const distances = legs.map((leg,i) => {
    const planned = Number(leg.distanceKm) > 0 ? Number(leg.distanceKm) : Infinity;
    const physical = located(nodes[i]) && located(nodes[i+1]) && code(leg.from)===code(nodes[i]) && code(leg.to)===code(nodes[i+1])
      ? Math.max(0,haversineKm(nodes[i],nodes[i+1])-100) : 0;
    return Math.min(planned, physical);
  });
  const schedules=legs.map(l=>scheduleBounds(l,evidenceFor?.(l),now));
  // The live check keeps all departure days and airport codes fixed and rejects an arrival before the matching
  // departure day, so a same-day arrival is the favourable bound when complete evidence is missing.
  const upper=stops.map((_,i)=>days(schedules[i]?.firstArrival ?? legs[i].departureDate,legs[i+1].departureDate));
  const favourable = { origin, stops: stops.map((s,i)=>({ ...s, nights: upper[i] })),
    legs: legs.map((l,i)=>boundLeg(l,distances[i],schedules[i])), totalNights: upper.reduce((n,x)=>n+Math.max(0,x),0) };
  const rules = new Set();
  for (const reason of evaluateTour(favourable, query).reasons || []) {
    const rule = String(reason).split(':')[0];
    if (MONOTONE.some(re => re.test(rule))) rules.add(rule);
  }
  return [...rules];
}

module.exports={ earlyBurden, scheduleBounds, _internal: { MONOTONE, boundLeg } };
