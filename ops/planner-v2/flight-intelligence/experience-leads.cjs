'use strict';

const { createNetwork, shift } = require('../../../backend/services/domain/flight-intelligence/network');
const { interestProfile, interestMatch, secondaryAccess } = require('../../../backend/services/domain/flight-intelligence/experience');
const { createFeasibility } = require('../../../backend/services/domain/planner-v2/feasibility');
const { catalogue } = require('../../../backend/services/domain/planner-v2/city-catalogue');
const { evidence: regional, ground } = require('./regional-pilot.cjs');
const { normalize } = require('./owner-schedule.cjs');
const { readFileSync } = require('node:fs');
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;

function discover({ graph, dates, cities, home, interests, evidence = [], ground = [], minDays = 4, maxDays = 13,
  maxCities = 2, includeUnconfirmed = true, minConnect = 120, maxConnect = 240, firstLeg = () => true, onward = () => true,
  returnLeg = () => true, onCandidate = null }) {
  const origin = home.code;
  const profiles = new Map([...cities].map(([code, c]) => [code, interestProfile(c, evidence)]));
  const fit = (c, d) => interestMatch(profiles.get(c), interests, d);
  const feas = createFeasibility({ originCode: origin, originRow: home.row, cities });
  const memo = new Map(), candidates = [], unresolved = new Set();
  function options(c, d) {
    const key = c + '|' + d;
    if (!memo.has(key)) memo.set(key, graph.journeys(c, d, { minConnect, maxConnect,
      maxStops: 1, includeUnconfirmed }).filter(j => j.to === origin || cities.has(j.to)));
    return memo.get(key);
  }
  const leg = j => ({ from: j.from, to: j.to, date: j.departureDate, schedule: j });
  const ease = j => {
    const depHour = Number(j.legs[0].departureLocal.slice(11, 13));
    const arrHour = Number(j.legs.at(-1).arrivalLocal.slice(11, 13));
    return { departureLocal: j.legs[0].departureLocal, arrivalLocal: j.legs.at(-1).arrivalLocal, elapsedMinutes: j.minutes,
      localHours8to21: Number(depHour >= 8 && depHour < 22) + Number(arrHour >= 8 && arrHour < 22),
      layovers: j.legs.slice(1).map((f, i) => (f.departure - j.legs[i].arrival) / 60000),
      operatingCarriers: j.legs.map(f => f.operator), connectionProtection: j.stops ? 'unknown' : null };
  };
  function walk(first, flown, stays, maxCities) {
    const incoming = flown.at(-1), city = cities.get(incoming.to);
    let closed = false;
    for (let nights = city.minNights; nights <= city.maxNights; nights++) {
      const checkIn = incoming.arrivalDate, date = shift(checkIn, nights);
      if (days(first.departureDate, date) > maxDays) break;
      const stay = { city: city.code, checkIn, nights };
      for (const j of options(city.code, date)) {
        if (j.departure <= incoming.arrival || days(first.departureDate, j.arrivalDate) > maxDays) continue;
        const sequence = [...stays, stay];
        if (j.to !== origin) {
          if (sequence.length < maxCities && !sequence.some(s => s.city === j.to) && onward(j)) {
            closed = walk(first, [...flown, j], sequence, maxCities) || closed;
          }
          continue;
        }
        if (!returnLeg(j) || days(first.departureDate, j.arrivalDate) < minDays) continue;
        const journeys = [...flown, j];
        const verdict = feas.check({ legs: journeys.map(leg), stays: sequence, end: j.arrivalDate });
        if (!verdict.ok) continue;
        closed = true;
        const matches = sequence.map(s => ({ ...s, match: fit(s.city, s.checkIn),
          excursionLeads: secondaryAccess({ from: s.city, cities, profiles, wanted: interests, day: s.checkIn, ground, nights: s.nights }) }));
        const candidate = { cities: sequence.map(s => s.city), depart: first.departureDate, homeArrival: j.arrivalDate,
          stays: matches, flights: journeys.map(ease), usableHours: verdict.diagnostics.stops.map(s => s.usableHours),
          longHaul: verdict.diagnostics.stops.some(s => Math.max(s.inboundKm, s.outboundKm) >= 3000),
          operatingIdentityComplete: journeys.every(k => k.legs.every(f => f.operator)), price: null,
          connectivity: journeys.reduce((n, k) => n + k.minutes + k.stops * 90, 0),
          interestMatches: new Set(matches.flatMap(m => m.match.hits.map(x => x.interest))).size };
        candidates.push(candidate);
        onCandidate?.({ journeys, stays: sequence, candidate, guard: verdict });
      }
    }
    return closed;
  }
  for (const date of dates) for (const j of options(origin, date)) {
    if (firstLeg(j) && !walk(j, [j], [], maxCities)) unresolved.add(j.to);
  }
  const onePerPattern = rows => {
    const seen = new Set();
    return rows.filter(r => { const key = r.cities.join('>'); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 12);
  };
  const byNetwork = [...candidates].sort((a, b) => a.connectivity - b.connectivity);
  const byInterest = [...candidates].sort((a, b) => b.interestMatches - a.interestMatches || a.connectivity - b.connectivity);
  return { status: 'schedule-leads-only', completeTimedLeads: candidates.length, unresolvedReturnsOrStays: [...unresolved].sort(),
    network: onePerPattern(byNetwork), interest: onePerPattern(byInterest), shared: onePerPattern([...byInterest, ...byNetwork]),
    gatewayLeads: [...new Set(candidates.map(c => c.cities[0]))].sort(),
    onwardDestinationLeads: [...new Set(candidates.flatMap(c => c.cities.slice(1)))].sort(),
    coverage: { daysRequested: dates, weeklyAndSeasonalCoverage: 'requires explicit multi-day directional coverage' } };
}

if (require.main === module) {
  const path = process.argv[2];
  const graph = path ? normalize(JSON.parse(readFileSync(path))).graph : createNetwork(require('./winter-schedule.cjs'));
  const cities = new Map(catalogue({}).map(c => [c.code, c]));
  const dates = [...new Set(graph.flights.filter(f => f.fromCity === 'YTO').map(f => f.departureDate))].slice(0, 14);
  const interestEvidence = [...regional,
    { cityId: 'lisbon-pt', theme: 'history', fact: 'Alfama is a historic Lisbon district', confidence: 'primary-published',
      sourceUrl: 'https://www.visitlisboa.com/en/places/alfama' }];
  console.log(JSON.stringify(discover({ graph, cities, dates, home: cities.get('YTO'), interests: ['history', 'culture'],
    evidence: interestEvidence, ground }), null, 2));
}
module.exports = { discover };
