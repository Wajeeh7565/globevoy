'use strict';

const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
globalThis.fetch = () => { throw new Error('This replay prohibits network requests'); };

const root = '../../../backend/services/domain/';
const { createNetwork, shift } = require(root + 'flight-intelligence/network');
const { runComparison, INTERESTS, interestProfile, interestMatch } = require(root + 'flight-intelligence/experience');
const { createFareBook } = require(root + 'planner-v2/fare-book');
const { catalogue, wantedThemes } = require(root + 'planner-v2/city-catalogue');
const { buildInstance } = require(root + 'planner-v2/planner-instance');
const { createHotelPrior } = require(root + 'pricing/hotel-prior');
const { fromSetting } = require(root + 'planner-v2/flight-calibration');
const schedule = require('./toronto-public.cjs');
const { ground, evidence: extra } = require('./regional-pilot.cjs');

const [, , file, cityEvidenceFile, repeatsArg = '5'] = process.argv;
if (!file) throw new Error('Usage: node benchmark.cjs <authorized DISCOVERY-004 JSON> [#249 city-interest-evidence-003.json]');
const bytes = readFileSync(file);
assert.equal(createHash('sha256').update(bytes).digest('hex'), 'f10d6d964135a53afec9b9085d3b7d02c1ce2b15210bcd5e114f2a557298fed8');
const [snapshot] = JSON.parse(bytes);
const pilot = cityEvidenceFile ? JSON.parse(readFileSync(resolve(cityEvidenceFile))).evidence : [];
const evidence = [...pilot, ...extra];
const graph = createNetwork(schedule);
const priced = f => f.source === 'travelpayouts-cached' || f.source === 'ignav-calendar';

const common = { adults: 1, width: 14 };
const scenarios = [
  { ...common, id: 'strict', cad: 1000, first: '2027-01-02', min: 4, max: 5, interests: ['food'] },
  { ...common, id: 'flexible', cad: 1500, first: '2027-01-09', min: 4, max: 8, interests: ['food','family'] },
  { ...common, id: 'heritage', cad: 2500, first: '2027-02-06', min: 5, max: 8, interests: ['history','culture','architecture'] },
  { ...common, id: 'explore', cad: 3000, first: '2027-07-03', min: 6, max: 11, interests: ['architecture','food','culture'] },
  { ...common, id: 'adventure', cad: 4000, adults: 2, first: '2027-08-01', min: 7, max: 13, interests: ['adventure','nature'] },
];

const money = usd => Math.round(usd / 0.7352);
const average = arr => arr.length ? Math.round(arr.reduce((x, y) => x + y, 0) / arr.length * 100) / 100 : null;
function prepare(q, illustrative) {
  const origin = snapshot.origin, nowMs = snapshot.now;
  const dates = Array.from({ length: q.width }, (_, i) => shift(q.first, i));
  const last = shift(dates.at(-1), q.max);
  const months = new Set([q.first.slice(0, 7), last.slice(0, 7)]);
  const select = rows => rows.filter(r => months.has(r.month) && priced(r));
  const main = select(snapshot.root), calendar = select(snapshot.calendar);
  const book = createFareBook({ nowMs, home: origin }).addRows([...main, ...calendar]);
  const selected = new Set(book.coverage(origin).slice(0, 24).map(x => x.to));
  book.addRows(select(snapshot.partitions).filter(r => selected.has(r.origin)));
  const query = { adults: q.adults, themes: q.interests.join(' ') };
  const cities = catalogue({ exclude: [origin], wanted: wantedThemes(query) });
  const base = buildInstance({ origin, dates, fareBook: book, catalogue: cities, nowMs, query,
    hotelPrior: createHotelPrior({ baseNightly: () => 72 }), calibration: fromSetting('travelpayouts-cached:1.89:0.35'), minTier: 'standard' });
  if (!illustrative) return { base, partitions: selected.size };

  // Explicit scenario assumptions, solely for a separate real-schedule demonstration when the
  // December handoff contains no summer price observations. Do not mix them into the real replay.
  const hypothetical = new Map();
  for (const f of graph.flights) {
    if (!['OSL','NCE'].includes(f.fromCity) && !['OSL','NCE'].includes(f.toCity)) continue;
    const medianUsd = [f.fromCity, f.toCity].includes('NCE') ? 325 : 350;
    hypothetical.set(f.fromCity + '>' + f.toCity + '@' + f.departureDate, medianUsd);
  }
  const fare = (a,b,d) => {
    const value = hypothetical.get(a + '>' + b + '@' + d);
    if (!value) return null;
    const medianUsd = value * base.party.flightFareUnits;
    return { medianUsd, mu: Math.log(medianUsd), sd: 0.25, stops: null, source: 'illustrative-usd-prior', dateEstimated: true };
  };
  const byCode = new Map(cities.map(c => [c.code,c]));
  const baseNeighbours = a => a === origin ? ['OSL','NCE'] : ['OSL','NCE'].includes(a) ? [origin] : [];
  const isolate = map => ({ ...base, fare, fareFloor: undefined, cities: map,
    neighbours: a => baseNeighbours(a).filter(c => c === origin || map.has(c)) });
  // Explicit price floors keep the base comparison from looking up every pair in the full city catalogue.
  const cheapest = 325 * base.party.flightFareUnits;
  return { base: { ...isolate(byCode), fareFloor: code => baseNeighbours(code).length ? cheapest : Infinity,
    restrict: codes => isolate(new Map(codes.map(c => [c, byCode.get(c)]))) }, partitions: 0 };
}

function brief(t) {
  return { cities: t.cities, date: t.start, end: t.end, stays: t.stays.map(s => [s.city,s.checkIn,s.nights]),
    costCad: money(t.planningUsd), lanes: t.lanes,
    flights: t.legs.filter(l => l.schedule).map(l => l.schedule.legs.map(f => ({
      id: f.operator + f.number, from: f.from, to: f.to, date: f.departureDate, arrive: f.arrivalDate,
    }))),
    detours: t.experience?.excursions.map(x => ({ from: x.from, to: x.to, typicalRoundTripMinutes: x.roundTripMinutes })),
    usableDays: t.experience?.fullLocalDays ?? null, flightHours: t.experience ? Math.round(t.experience.flightHours * 10) / 10 : null };
}

function evaluate(q, illustrative = false) {
  const { base, partitions } = prepare(q, illustrative);
  const out = runComparison({ instance: base, network: graph, budgetUsd: q.cad * 0.7352,
    options: { minDays: q.min, maxDays: q.max, maxCities: 2, deadlineMs: 3000, maxLabels: 400000 }, evidence, ground, interests: q.interests });
  const profiles = new Map([...base.cities].map(([code,c]) => [code, interestProfile(c, evidence.filter(f => f.cityId === c.cityId))]));
  const floor = Math.min(...out.price.pool.map(t => t.planningUsd));
  const scheduledInPlace = t => t.legs.every((leg, i) => {
    const end = t.stays[i]?.checkIn ?? t.end;
    return graph.journeys(leg.from, leg.date, { minConnect: q.adults > 1 ? 150 : 120, maxMinutes: q.max <= 5 ? 540 : 1080 })
      .some(j => j.to === leg.to && j.arrivalDate === end);
  });
  const known = new Map();
  for (const leg of graph.flights) {
    const outbound = leg.fromCity === base.origin && base.cities.has(leg.toCity) && base.dates.includes(leg.departureDate);
    const returning = leg.toCity === base.origin && base.cities.has(leg.fromCity) && leg.departureDate >= q.first &&
      leg.departureDate <= shift(base.dates.at(-1),q.max);
    if (!outbound && !returning) continue;
    const row = known.get(outbound ? leg.toCity : leg.fromCity) || { outbound: 0, return: 0, outboundPriors: 0, returnPriors: 0 };
    const prior = base.fare(leg.fromCity,leg.toCity,leg.departureDate);
    if (outbound) { row.outbound++; if (prior && !prior.mirrored) row.outboundPriors++; }
    else { row.return++; if (prior && !prior.mirrored) row.returnPriors++; }
    known.set(outbound ? leg.toCity : leg.fromCity,row);
  }
  return { scenario: q.id, budgetCad: q.cad, adults: q.adults, window: q.first, duration: [q.min,q.max], partitions,
    schedulePriorOverlap: Object.fromEntries(known),
    priceEvidence: illustrative ? 'illustrative assumption' : 'authorized fare observations and imputed prices with modeled stays',
    arms: Object.fromEntries(Object.entries(out).map(([label,result]) => {
      const routeSets = new Set(result.pool.map(t => [...t.cities].sort().join('|')));
      const scheduled = result.ranked.filter(t => t.experience);
      assert.ok(result.pool.every(t => t.planningUsd <= 0.90 * q.cad * 0.7352 + 0.01));
      if (label === 'combined') {
        assert.ok(Math.min(...result.pool.map(t => t.planningUsd)) <= floor);
        assert.equal(result.pool.filter(t => t.lanes.includes('price')).length, out.price.pool.length);
      }
      return [label, { candidateSets: routeSets.size, multiCitySets: [...routeSets].filter(k => k.includes('|')).length,
        topScheduleFeasible: result.ranked.filter(scheduledInPlace).length, topCount: result.ranked.length,
        bestScheduled: scheduled.length ? brief(scheduled[0]) : null, example: result.ranked.length ? brief(result.ranked[0]) : null,
        avgSourcedInterests: average(result.ranked.map(t => new Set(t.stays.flatMap(s =>
          interestMatch(profiles.get(s.city), q.interests, s.checkIn).hits.map(h => h.interest))).size)),
        avgScheduledFullDays: average(scheduled.map(t => t.experience.fullLocalDays)),
        avgScheduledHours: average(scheduled.map(t => t.experience.flightHours)),
        avgScheduledStops: average(scheduled.map(t => t.stops)),
        cheapestCad: result.pool.length ? money(Math.min(...result.pool.map(t => t.planningUsd))) : null,
        checks: result.verification.order.length, sends: result.verification.sends,
        gateways: result.gateways?.map(g => [g.code, g.practicalDates]), ms: Math.round(result.ms), truncated: result.scope.truncated }];
    })) };
}

const cases = scenarios.map(q => evaluate(q));
const examples = scenarios.slice(-2).map(q => evaluate(q, true));
const repeats = Number(repeatsArg);
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 30);
const warm = Array.from({ length: repeats }, (_, index) => scenarios
  .map((_, i) => evaluate(scenarios[(i + index) % scenarios.length]))).flat();
const timing = Object.fromEntries(Object.keys(cases[0].arms).map(arm => {
  const samples = warm.map(r => r.arms[arm].ms).sort((a,b) => a - b);
  const percentile = p => samples[Math.ceil(p * samples.length) - 1];
  return [arm, { n: samples.length, p50: percentile(0.5), p95: percentile(0.95) }];
}));
const matchedProfiles = new Set(evidence.map(f => f.cityId));
const torontoEdges = new Set(schedule.evidence.filter(r => [r.from,r.to].some(c => c === 'YYZ' || c === 'YTZ')).map(r => r.from + '>' + r.to));
console.log(JSON.stringify({ dimensions: INTERESTS.length, pilotProfiles: matchedProfiles.size, groundEdges: ground.length, timing,
  publicSchedule: { instances: graph.flights.length, directedSeries: schedule.evidence.filter(x => x.kind === 'published').length,
    torontoDirectedEdges: torontoEdges.size, publicRouteOnly: graph.other.length,
    routeExample: graph.routeStats('YYZ','OSL','2027-06-07','2027-06-13') }, cases, examples },null,2));
