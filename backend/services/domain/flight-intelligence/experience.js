'use strict';

const { search } = require('../planner-v2/planner-search');
const { paretoFront } = require('../planner-v2/planner-core');
const { createRanker, linear } = require('../planner-v2/ranking');
const { plan } = require('../planner-v2/verification-planner');
const { planStay } = require('../pricing/accommodation-plan');
const { shift } = require('./network');

const INTERESTS = Object.freeze([
  'history', 'culture', 'food', 'nature', 'adventure', 'beaches', 'relaxation', 'family', 'shopping',
  'architecture', 'nightlife', 'museums', 'performing-arts', 'wildlife', 'wellness', 'sports',
  'festivals', 'scenic-journeys',
]);
const aliases = { beach: 'beaches' };
const canonical = name => aliases[name] || name;
const valid = new Set(INTERESTS);
const pair = (a, b) => a + '>' + b;

function interestProfile(city, evidence = []) {
  const values = Object.fromEntries(INTERESTS.map(name => [name, { score: null, evidence: [] }]));
  for (const [key, score] of Object.entries(city.themes || {})) {
    const name = canonical(key);
    if (valid.has(name) && Number.isFinite(score)) values[name].score = score;
  }
  for (const item of [...(city.interestEvidence || []), ...evidence]) {
    const name = canonical(item.theme);
    if (valid.has(name) && item.cityId === city.cityId && (item.fact || item.subject) && item.sourceUrl && item.confidence) values[name].evidence.push(item);
  }
  return values;
}

function interestMatch(profile, wanted, day) {
  const hits = [], knownScores = [], unknown = [];
  for (const name of wanted) {
    const item = profile[name];
    const facts = item.evidence.filter(f => !f.months || f.months.includes(Number(day.slice(5, 7))));
    if (facts.length) hits.push({ interest: name, facts });
    if (item.score != null) knownScores.push(item.score);
    if (!facts.length && item.score == null) unknown.push(name);
  }
  return { hits, knownScores, unknown };
}

// A ground operator's typical intercity time is useful for an excursion lead. It is not a dated
// train itinerary, a reserved seat, a cross-airport transfer or an additional priced V2 stay.
function secondaryAccess({ from, cities, profiles, wanted, day, ground, nights, air = [] }) {
  if (nights < 3) return [];
  const results = [];
  for (const edge of ground) {
    if (edge.from !== from || !cities.has(edge.to) || !edge.source || !(edge.minutes > 0)) continue;
    const back = ground.find(r => r.from === edge.to && r.to === from && r.source && r.minutes > 0);
    const roundTripMinutes = back ? edge.minutes + back.minutes : null;
    if (roundTripMinutes == null || roundTripMinutes > (nights >= 6 ? 360 : 240)) continue;
    const fit = interestMatch(profiles.get(edge.to), wanted, day);
    results.push({ to: edge.to, mode: 'ground-excursion-lead', roundTripMinutes, fit, sources: [edge.source, back.source] });
  }
  for (const journey of air) {
    if (journey.from !== from || !cities.has(journey.to)) continue;
    results.push({ to: journey.to, mode: 'air-onward', minutes: journey.minutes,
      fit: interestMatch(profiles.get(journey.to), wanted, journey.arrivalDate) });
  }
  return results.sort((a, b) => b.fit.hits.length - a.fit.hits.length ||
    (a.roundTripMinutes ?? a.minutes) - (b.roundTripMinutes ?? b.minutes) || a.to.localeCompare(b.to));
}

function networkView(instance, network, { interests, evidence, ground, policy, maxDays, minDays, maxStops, connectMinutes, minNightsFloor = 1, evidenceGate = null }) {
  const profiles = new Map([...instance.cities].map(([code, city]) => [code, interestProfile(city, evidence.filter(f => f.cityId === city.cityId))]));
  const dayJourneys = new Map(), graphNeighbours = new Map(), gateways = new Map();
  const start = instance.dates[0], last = shift(instance.dates.at(-1), maxDays);
  const candidates = new Set(network.flights.map(f => f.toCity));
  function journeys(city, day) {
    const key = pair(city, day);
    if (!dayJourneys.has(key)) dayJourneys.set(key, network.journeys(city, day, { maxStops, minConnect: connectMinutes,
      maxMinutes: instance.stayRule && maxStops === 0 ? 1440 : maxDays <= 5 ? 540 : 1080 }).filter(j => !evidenceGate || evidenceGate(j)));
    return dayJourneys.get(key);
  }
  function gateway(code) {
    if (gateways.has(code)) return gateways.get(code);
    const city = instance.cities.get(code);
    const outbound = instance.dates.flatMap(d => journeys(instance.origin, d).filter(j => j.to === code));
    const operators = new Set(), departures = new Set(), practicalDates = new Set(), onward = new Map();
    let nonstop = false, shortestMinutes = Infinity;
    const enough = (inbound, onward, nights) => !instance.stayRule ||
      nights >= instance.stayRule.minNights(inbound.from, inbound.to, onward.to, { schedule: inbound }, { schedule: onward },
        inbound.departureDate, onward.departureDate);
    for (const journey of outbound) {
      const canReturn = j => j.to === instance.origin && j.arrivalDate >= shift(journey.departureDate, minDays) &&
        j.arrivalDate <= shift(journey.departureDate, maxDays);
      for (let n = Math.max(minNightsFloor, city.minNights || 1); n <= (city.maxNights || 7) && n <= maxDays; n++) {
        const leaving = journeys(code, shift(journey.arrivalDate, n));
        let hasOnward = false;
        for (const next of leaving) {
          const other = instance.cities.get(next.to);
          if (!other || next.to === code || next.to === instance.origin || !enough(journey, next, n)) continue;
          for (let m = Math.max(minNightsFloor, other.minNights || 1); m <= (other.maxNights || 7) && n + m <= maxDays; m++) {
            if (journeys(next.to, shift(next.arrivalDate, m)).some(j => canReturn(j) && enough(next, j, m))) {
              hasOnward = true;
              if (!onward.has(next.to) || onward.get(next.to).minutes > next.minutes) onward.set(next.to, next);
              break;
            }
          }
        }
        if (!leaving.some(j => canReturn(j) && enough(journey, j, n)) && !hasOnward) continue;
        practicalDates.add(journey.departureDate);
        departures.add(journey.legs[0].key);
        nonstop ||= journey.stops === 0;
        if (journey.stops === 0) operators.add(journey.legs[0].operator);
        shortestMinutes = Math.min(shortestMinutes, journey.minutes);
      }
    }
    const fit = interestMatch(profiles.get(code), interests, start);
    const secondary = secondaryAccess({ from: code, cities: instance.cities, profiles, wanted: interests, day: start, ground, nights: maxDays,
      air: [...onward.values()] });
    const seasonShare = practicalDates.size / instance.dates.length;
    const connectivity = seasonShare + Math.log1p(departures.size) / 4 + Math.log1p(operators.size) / 4 +
      (nonstop ? 0.3 : 0) + (Number.isFinite(shortestMinutes) ? 1 / (1 + shortestMinutes / 180) : 0) +
      Math.min(secondary.length, 3) * 0.1;
    const preference = fit.hits.length + (fit.knownScores.length ? fit.knownScores.reduce((a, b) => a + b, 0) / (5 * fit.knownScores.length) : 0);
    const result = { code, practicalDates: practicalDates.size, nonstop, minimumMinutes: Number.isFinite(shortestMinutes) ? shortestMinutes : null,
      documentedDepartures: departures.size || null, nonstopOperators: operators.size ? [...operators] : null, secondary, connectivity, preference };
    gateways.set(code, result);
    return result;
  }
  function neighbours(code) {
    if (!graphNeighbours.has(code)) {
      const reached = new Set();
      for (let day = start; day <= last; day = shift(day, 1)) {
        for (const j of journeys(code, day)) if (j.to === instance.origin || instance.cities.has(j.to)) reached.add(j.to);
      }
      const list = [...reached];
      if (policy === 'price') {
        const ordered = instance.neighbours(code);
        graphNeighbours.set(code, ordered.filter(to => reached.has(to)));
        return graphNeighbours.get(code);
      }
      if (code === instance.origin) {
        list.forEach(gateway);
        list.sort((a, b) => gateway(b).connectivity - gateway(a).connectivity || a.localeCompare(b));
      }
      graphNeighbours.set(code, list);
    }
    return graphNeighbours.get(code);
  }
  function fare(a, b, day) {
    const match = journeys(a, day).filter(j => j.to === b).sort((x, y) => x.stops - y.stops || x.arrival - y.arrival || x.minutes - y.minutes);
    if (!match.length) return null;
    const prior = instance.fare(a, b, day);
    if (!prior || prior.mirrored || (evidenceGate && (prior.dateEstimated || prior.freshness !== 'fresh'))) return null; // require a directional price prior, independent of the schedule
    return { ...prior, durationMinutes: match[0].minutes, stops: match[0].stops, schedule: { ...match[0], alternatives: match.slice(1, 4) } };
  }
  const cities = new Map([...instance.cities].filter(([code]) => candidates.has(code)).map(([code, city]) => [code, { ...city, value(month) {
    const fit = interestMatch(profiles.get(code), interests, month + '-15');
    const affinity = fit.hits.length * 0.15;
    if (policy === 'price') return city.value(month);
    return city.value(month) + (policy === 'interest' ? affinity : policy === 'connectivity' ? Math.min(2, gateway(code).connectivity) * 0.15
      : affinity + Math.min(2, gateway(code).connectivity) * 0.1);
  } }]));
  const { restrict: unused, fareFloor: unusedFloor, ...base } = instance;
  return { instance: { ...base, cities, neighbours, fare, allowOnwardWithoutDirectReturn: true }, catalogue: instance.cities, profiles, gateways };
}

function candidateKey(t) {
  return t.start + '|' + t.end + '|' + t.key + '|' + t.legs.map(l => l.date).join('|');
}

function mergeCandidates(incumbent, discovery) {
  const pool = new Map(incumbent.map(t => [candidateKey(t), { ...t, lanes: ['price'] }]));
  const represented = new Map();
  function datesFor(t) {
    const key = pair(t.cities[0], t.start.slice(0, 7));
    if (!represented.has(key)) represented.set(key, new Set());
    return represented.get(key);
  }
  for (const t of incumbent) datesFor(t).add(t.start);
  for (const t of discovery) {
    const days = datesFor(t);
    if (days.size >= 4 && !days.has(t.start)) continue;
    days.add(t.start);
    const key = candidateKey(t);
    const baseline = pool.get(key);
    if (baseline?.lanes.includes('price') && baseline.planningUsd !== t.planningUsd) {
      pool.set(key + '|experience', { ...t, lanes: ['experience'] });
    } else if (baseline?.lanes.includes('price')) {
      pool.set(key, { ...baseline, experience: baseline.experience || t.experience, lanes: ['price', 'experience'] });
    } else pool.set(key, { ...t, lanes: ['experience'] });
  }
  return [...pool.values()];
}

function annotate(trip, view, interests, ground) {
  if (!trip.legs.every(l => l.schedule)) return trip;
  const matches = trip.stays.map(s => interestMatch(view.profiles.get(s.city), interests, s.checkIn));
  const excursions = trip.stays.flatMap(s => secondaryAccess({ from: s.city, cities: view.catalogue, profiles: view.profiles,
    wanted: interests, day: s.checkIn, ground, nights: s.nights }).map(x => ({ from: s.city, ...x })));
  const flightHours = trip.legs.reduce((sum, l) => sum + l.schedule.minutes / 60, 0);
  const fullLocalDays = trip.stays.reduce((sum, s) => sum + Math.max(0, s.nights - 1), 0);
  const lodgingChoices = view.instance.hotelPrior ? trip.stays.map(s => planStay({
    hotelPrior: view.instance.hotelPrior, city: view.catalogue.get(s.city), month: s.checkIn.slice(0, 7), nights: s.nights,
    party: view.instance.party, minTier: s.tier,
  }).options.filter(o => o.meetsTier)) : [];
  return { ...trip, experience: { matches, excursions, flightHours, fullLocalDays,
    convenience: { stops: trip.stops, flightHours, longestLegHours: Math.max(...trip.legs.map(l => l.schedule.minutes / 60)) },
    alternativeDimensions: { lodgingTiers: trip.stays.map(s => s.tier), nights: trip.stays.map(s => s.nights),
      destinationCount: trip.stays.length, priceUsd: trip.planningUsd, lodgingChoices,
      flightChoices: trip.legs.map(l => [l.schedule, ...l.schedule.alternatives].filter(j => j.arrivalDate === l.schedule.arrivalDate)) } } };
}

function runComparison({ instance, network, budgetUsd, options, evidence = [], ground = [], interests = [], evidenceGate = null,
  feasibility = null, matchedControl = false }) {
  const wanted = [...new Set(interests.map(canonical).filter(x => valid.has(x)))];
  const opts = { ...options, datesPerMonth: 4 };
  // Use the same V2 solver and verification planner. Each experiment gets the same solver limits;
  // the combined arm merges pools offline before one ranking / verification pass.
  const sharedInstance = feasibility ? { ...instance, stayRule: feasibility.stayRule } : instance;
  function runArm(policy) {
    const timed = policy !== 'price' || matchedControl;
    const view = timed ? networkView(sharedInstance, network, { interests: policy === 'connectivity' ? [] : wanted,
      evidence, ground, policy, minDays: opts.minDays, maxDays: opts.maxDays, maxStops: opts.maxTravelStops ?? 1,
      connectMinutes: instance.party?.adults > 1 ? 150 : 120, minNightsFloor: opts.minNightsFloor, evidenceGate }) : null;
    const result = search(view?.instance || sharedInstance, { budgetUsd }, opts);
    const rejected = {};
    const candidates = [];
    for (const trip of result.all) {
      const guard = feasibility?.check(trip);
      if (guard && !guard.ok) {
        for (const reason of guard.reasons) {
          const rule = reason.split(':')[0];
          rejected[rule] = (rejected[rule] || 0) + 1;
        }
        continue;
      }
      const candidate = guard ? { ...trip, guard } : trip;
      candidates.push(view ? annotate(candidate, view, wanted, ground) : candidate);
    }
    return { ...result, all: candidates, rejected, view };
  }
  const baselineStarted = performance.now();
  const base = runArm('price');
  const baseMs = performance.now() - baselineStarted;
  const origin = [...network.locations.values()].find(a => a.city === instance.origin);
  const ctx = { limitUsd: base.limitUsd, cities: instance.cities, party: instance.party,
    originCountry: origin?.countryCode, originPos: origin };
  function finish(pool, scope, startedAt, policy) {
    const ranker = createRanker(policy === 'price' ? {} : { model(f, trip) {
      const exp = trip.experience;
      if (!exp) return linear(f);
      const access = 0.10 / (1 + exp.flightHours / 12 + trip.stops) + (exp.fullLocalDays / trip.days) * 0.06;
      const relevance = new Set([...exp.matches, ...exp.excursions.map(x => x.fit)].flatMap(m => m.hits.map(h => h.interest))).size;
      const affinity = Math.min(0.18, relevance * 0.06);
      return linear(f) + (policy === 'connectivity' ? access : policy === 'interest' ? affinity : access + affinity);
    } });
    const order = ranker.rank(pool, ctx, { topN: 12 });
    const seen = new Set();
    const distinct = order.filter(t => {
      const key = [...t.cities].sort().join('|');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const pareto = paretoFront(pool);
    const verification = plan(distinct, { maxChecks: 8, maxSends: 20, hotelPrefetch: true, similarity: ranker.similarity, ctx });
    return { pool, ranked: distinct, scope, ms: performance.now() - startedAt, pareto, verification };
  }
  const experiments = { price: { ...finish(mergeCandidates(base.all, []), base.scope, baselineStarted, 'price'),
    rejected: base.rejected } };
  for (const policy of ['connectivity', 'interest', 'combined']) {
    const start = performance.now();
    const next = runArm(policy);
    const { view } = next;
    const pool = mergeCandidates(policy === 'combined' ? base.all : [], next.all);
    view.instance.neighbours(instance.origin); // compute gate features even if no fare permits expansion
    experiments[policy] = { ...finish(pool, next.scope, start - (policy === 'combined' ? baseMs : 0), policy),
      rejected: next.rejected, gateways: [...view.gateways.values()].filter(x => x.practicalDates > 0)
        .sort((a, b) => (policy === 'interest' ? b.preference - a.preference : 0) || b.connectivity - a.connectivity) };
  }
  return experiments;
}

module.exports = { INTERESTS, interestProfile, interestMatch, secondaryAccess, networkView, mergeCandidates, runComparison };
