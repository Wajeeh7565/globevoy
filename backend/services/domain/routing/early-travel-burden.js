'use strict';

const { tier, usableHours } = require('./stay-burden');
const { _internal: { haversineKm }, maxStopsForNights, guardEnabled } = require('./route-feasibility');
const DAY = 86400000;
const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
const code = n => n?.airportCode ?? n?.code;
const flight = l => String(l?.mode || l?.transportType).toLowerCase() === 'flight';
const located = n => Number.isFinite(n?.latitude) && Number.isFinite(n?.longitude) && !n.gatewayAirport;
const days = (start,end) => (Date.parse(end) - Date.parse(start)) / DAY;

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
  return { hours: Math.min(...evidence.options.map(o=>o.minutes/60+3.5+o.connections*1.75)),
    connections:Math.min(...evidence.options.map(o=>o.connections)), firstArrival:evidence.options.map(o=>o.arrivalDate).sort()[0] };
}

function earlyBurden(tour, query = {}, evidenceFor, now) {
  if (!guardEnabled()) return [];
  const { stops, legs, origin } = tour;
  if (!Array.isArray(stops) || stops.length < 2 || !Array.isArray(legs) || legs.length !== stops.length + 1 ||
      !legs.every(l=>flight(l)&&code(l.from)&&code(l.to)&&iso(l.departureDate))) return [];
  const nodes = [origin,...stops,origin];
  const distances = legs.map((leg,i) => located(nodes[i]) && located(nodes[i+1]) &&
    code(leg.from)===code(nodes[i]) && code(leg.to)===code(nodes[i+1])
    ? Math.max(0,haversineKm(nodes[i],nodes[i+1])-100) : 0);
  const schedules=legs.map(l=>scheduleBounds(l,evidenceFor?.(l),now));
  // The live V1 check keeps all departure days and airport codes fixed and
  // rejects an arrival before the matching local departure day. Same-day
  // arrival is therefore always the optimistic bound when timing is missing.
  const upper=stops.map((_,i)=>days(schedules[i]?.firstArrival ?? legs[i].departureDate,legs[i+1].departureDate));
  const explicit=Number(query.totalNights ?? query.nights ?? query.tripNights ?? query.durationNights);
  const nights=Number.isFinite(explicit)&&explicit>0?Math.round(explicit):upper.reduce((n,x)=>n+Math.max(0,x),0);
  const hours=schedules.map(r=>r?.hours ?? 3.5);
  const reasons=new Set();
  if (upper.some(n=>n<2)) reasons.add('minimum-two-nights-per-destination-not-met');
  if (stops.length > maxStopsForNights(nights) || nights<stops.length*2) reasons.add('trip-too-rushed-for-stop-count');
  for(let i=0;i<stops.length;i++){
    const t=tier(Math.max(distances[i],distances[i+1]),Math.max(hours[i],hours[i+1]));
    if(upper[i]<t.minimumNights) reasons.add('insufficient-nights-for-travel-burden');
    if(usableHours(upper[i],hours[i],hours[i+1])+0.05<t.minimumUsefulHours) reasons.add('insufficient-usable-destination-time');
  }
  const total=hours.reduce((n,h)=>n+h,0);
  const maxLeg=Math.max(...distances), onward=Math.max(...distances.slice(1,-1));
  if(nights<=5&&maxLeg>3000) reasons.add('five-night-trip-should-not-chain-long-haul-destinations');
  if(nights<=5&&onward>900) reasons.add('five-night-multi-city-stops-are-not-nearby-enough');
  if(nights<=6&&maxLeg>=6500) reasons.add('short-trip-ultra-long-haul-must-use-fewer-destinations');
  if(nights<=6&&maxLeg>3500&&onward>1500) reasons.add('short-trip-long-haul-cities-are-too-far-apart');
  if(total/Math.max(24,nights*24)>(nights<=6?0.24:nights<=10?0.29:0.33)) reasons.add('too-much-of-trip-is-spent-in-transit');
  if(schedules.some(s=>s&&s.connections>(nights<=6?1:2))) reasons.add('confirmed-connections-exceed-trip-limit');
  return [...reasons];
}

module.exports={ earlyBurden, scheduleBounds };
