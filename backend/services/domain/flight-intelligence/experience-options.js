'use strict';

const { interestProfile, interestMatch } = require('./experience');
const { diagnose, evaluateTour } = require('../routing/route-feasibility');
const { sendsOf } = require('../planner-v2/verification-planner');

const sum = xs => xs.reduce((a, b) => a + b, 0);
const allKnown = xs => xs.every(Number.isFinite) ? sum(xs) : null;
const key = t => [t.start, t.end, t.key].join('|');
const route = t => t.cities.join('>');
const knownHigher = (a, b) => (a ?? -Infinity) > (b ?? -Infinity) ? -1 : (a ?? -Infinity) < (b ?? -Infinity) ? 1 : 0;
const knownLower = (a, b) => knownHigher(a == null ? null : -a, b == null ? null : -b);
const price = (a, b) => a.planningUsd - b.planningUsd || key(a).localeCompare(key(b));

function assess(trip, { feasibility, cities, interests, profiles, evidence, flexibility = null, excursions = [] }) {
  const shape = feasibility.liveShape(trip);
  const check = evaluateTour(shape), stays = diagnose(check).stops;
  const matches = trip.stays.map(s => interestMatch(profiles?.get(s.city) ?? interestProfile(cities.get(s.city) || {}, evidence), interests, s.checkIn));
  const themes = [...new Set(matches.flatMap(m => m.hits.map(h => h.interest)))];
  const scores = matches.flatMap(m => m.knownScores);
  const timed = trip.legs.map(l => l.schedule ?? null);
  const confirmed = timed.every(Boolean);
  const knownDuration = trip.legs.map((l, i) => timed[i]?.minutes ?? (l.durationMinutes > 0 ? l.durationMinutes : null));
  const travel = {
    scheduledMinutes: confirmed ? sum(knownDuration) : null,
    observedOrScheduledMinutes: allKnown(knownDuration),
    overnightArrivalLegs: confirmed ? timed.filter(j => j.arrivalDate > j.departureDate).length : null,
    connections: allKnown(trip.legs.map((l, i) => timed[i]?.stops ?? l.stops ?? null)),
    layoversMinutes: confirmed ? timed.flatMap(j => j.legs.slice(1).map((f, i) => (f.departure - j.legs[i].arrival) / 60000)) : null,
    airportChanges: confirmed ? sum(timed.map(j => j.legs.slice(1).filter((f, i) => f.from !== j.legs[i].to).length)) : null,
    clocks: timed.map(j => j ? [j.legs[0].departureLocal, j.legs.at(-1).arrivalLocal] : null),
    return: timed.at(-1) ? { minutes: timed.at(-1).minutes, arrival: timed.at(-1).legs.at(-1).arrivalLocal,
      connectionProtection: trip.legs.at(-1).connectionProtection ?? (timed.at(-1).stops ? 'unknown' : null) } : null,
    usefulHours: stays.map(s => s.usableHours),
    usefulTimeBasis: confirmed ? 'scheduled flight durations and existing guard model' : 'existing guard model with unknown or estimated flight legs',
    hotelChanges: Math.max(0, trip.stays.length - 1),
    regions: [...new Set(trip.cities.map(c => cities.get(c)?.countryCode).filter(Boolean))],
    nights: trip.stays.map(s => s.nights),
    modeledLodgingTiers: trip.stays.map(s => s.tier ?? null),
    reviewedPropertyQuality: null,
    flexibleDepartureDays: flexibility,
    regionalGroundLeads: excursions,
  };
  return { ...trip, assessment: { interests: { themes, score: scores.length ? sum(scores) / scores.length : null,
    known: scores.length, possible: trip.stays.length * interests.length, matches }, travel, feasible: check.accepted } };
}

function optionsFromPool(pool, limitUsd, mode = 'interest-first') {
  const valid = pool.filter(t => t.assessment.feasible && Number.isFinite(t.planningUsd) &&
    t.planningUsd <= limitUsd && t.pWithinLimit >= 0.8);
  const cheapest = [...valid].sort(price)[0];
  if (!cheapest) return { savings: null, balanced: null, comfort: null, adventure: null };
  const metrics = t => t.assessment.travel;
  const relevance = (a, b) => b.assessment.interests.themes.length - a.assessment.interests.themes.length ||
    knownHigher(a.assessment.interests.score, b.assessment.interests.score);
  const convenience = (a, b) => knownLower(metrics(a).scheduledMinutes, metrics(b).scheduledMinutes) ||
    knownLower(metrics(a).connections, metrics(b).connections);
  const usefulTime = (a, b) => sum(metrics(b).usefulHours) - sum(metrics(a).usefulHours);
  const balance = (a, b) => (mode === 'travel-first' ? convenience(a, b) || relevance(a, b) || usefulTime(a, b) :
    relevance(a, b) || usefulTime(a, b) || convenience(a, b)) || price(a, b);
  const balanced = [...valid].sort(balance)[0];
  // Compare only known durations or known transfer counts and keep interest coverage.
  const anchor = metrics(balanced);
  const comfortDelta = t => {
    const m = metrics(t);
    if (relevance(t, balanced) > 0 || m.hotelChanges > anchor.hotelChanges) return null;
    if (m.connections != null && anchor.connections != null && m.connections > anchor.connections) return null;
    if (m.scheduledMinutes != null && anchor.scheduledMinutes != null && m.scheduledMinutes > anchor.scheduledMinutes) return null;
    if (m.scheduledMinutes != null && anchor.scheduledMinutes != null && anchor.scheduledMinutes - m.scheduledMinutes >= 30) {
      return 'At least 30 fewer scheduled travel minutes than Balanced Experience';
    }
    if (m.connections != null && anchor.connections != null && m.connections < anchor.connections) return 'Fewer documented flight connections';
    return null;
  };
  const comfort = valid.filter(t => comfortDelta(t)).sort((a, b) => convenience(a, b) || price(a, b))[0];
  const adventure = valid.filter(t => route(t) !== route(balanced) &&
    t.assessment.interests.themes.length >= balanced.assessment.interests.themes.length &&
    (balanced.assessment.interests.score == null || (t.assessment.interests.score ?? -Infinity) >= balanced.assessment.interests.score - 0.5) &&
    (metrics(t).regions.length > anchor.regions.length || t.cities.length > balanced.cities.length ||
     t.assessment.interests.themes.length > balanced.assessment.interests.themes.length))
    .sort((a, b) => metrics(b).regions.length - metrics(a).regions.length || relevance(a, b) || balance(a, b))[0];
  const present = (trip, why) => trip ? { trip, why, premiumOverSavingsUsd: +(trip.planningUsd - cheapest.planningUsd).toFixed(2),
    bookingStatus: 'live flight and lodging verification required' } : null;
  return {
    savings: present(cheapest, 'Lowest protected modeled cost among the feasible candidates'),
    balanced: present(balanced, mode === 'travel-first' ? 'Travel convenience first, then interest match and useful stay time' :
      'Customer interest evidence first, then useful stay time and known transport convenience'),
    comfort: present(comfort, comfort && comfortDelta(comfort)),
    adventure: present(adventure, 'Adds a country, meaningful stop or documented interest under the same stay and budget guard'),
  };
}

function portfolioMetrics(trips) {
  const markets = new Map(), gates = new Map(), intercity = new Set(), requests = new Set();
  for (const trip of trips) {
    for (const c of trip.cities) markets.set(c, (markets.get(c) || 0) + 1);
    gates.set(trip.cities[0], (gates.get(trip.cities[0]) || 0) + 1);
    for (const l of trip.legs.slice(1, -1)) intercity.add(l.from + '>' + l.to);
    for (const r of sendsOf(trip)) requests.add(r);
  }
  const exposures = sum([...markets.values()]);
  const hhi = (counts, total) => total ? sum([...counts.values()].map(x => (x / total) ** 2)) : null;
  return { markets: markets.size, gatewayHHI: hhi(gates, trips.length), destinationHHI: hhi(markets, exposures),
    distinctIntercity: intercity.size, sends: requests.size, marketsPerSend: requests.size ? markets.size / requests.size : null,
    checks: trips.length, multi: trips.filter(t => t.cities.length > 1).length,
    expectedPasses: sum(trips.map(t => t.pWithinLimit)) };
}

// One affordable anchor, then bounded portfolio exchanges. Shares send keys and
// counts dated repeats as the same destination set. No provider request is made.
function rebalance(incumbent, candidates, limitUsd, maxSends = 20) {
  const cap = Math.min(maxSends, portfolioMetrics(incumbent).sends);
  const eligible = candidates.filter(t => t.assessment.feasible && t.pWithinLimit >= 0.8 && t.planningUsd <= limitUsd);
  const anchor = [...eligible].sort(price)[0];
  if (!anchor || !incumbent.length) return incumbent;
  const ranked = [...eligible].sort((a, b) => b.experimentRank - a.experimentRank || price(a, b)).slice(0, 72);
  const order = [...incumbent];
  const citySet = t => [...t.cities].sort().join('|');
  if (!order.some(t => key(t) === key(anchor))) {
    const duplicate = order.findIndex(t => citySet(t) === citySet(anchor));
    const slot = duplicate >= 0 ? duplicate : order.length - 1;
    order[slot] = anchor;
    while (portfolioMetrics(order).sends > cap && order.length > 1) {
      order.splice(order.findLastIndex(t => t !== anchor), 1);
    }
    if (!order.includes(anchor) || portfolioMetrics(order).sends > cap) return incumbent;
  }
  for (let step = 0; step < 2; step++) {
    const base = portfolioMetrics(order);
    let best = null;
    for (let i = 0; i < order.length; i++) {
      const original = order[i];
      if (key(original) === key(anchor)) continue;
      for (const t of ranked) {
        if (t.pWithinLimit < original.pWithinLimit - 0.08 || t.experimentRank < original.experimentRank - 0.12 ||
            t.assessment.interests.themes.length < original.assessment.interests.themes.length ||
            (original.assessment.interests.score != null && (t.assessment.interests.score ?? -Infinity) < original.assessment.interests.score - 0.5) ||
            order.some((x, j) => j !== i && citySet(x) === citySet(t))) continue;
        const changed = order.with(i, t);
        const next = portfolioMetrics(changed);
        if (next.sends > cap || next.markets < base.markets || next.gatewayHHI > base.gatewayHHI ||
            (next.markets === base.markets && next.gatewayHHI === base.gatewayHHI &&
             next.distinctIntercity <= base.distinctIntercity && next.sends >= base.sends)) continue;
        if (!best || next.markets > best.next.markets || (next.markets === best.next.markets &&
            (next.gatewayHHI < best.next.gatewayHHI || (next.gatewayHHI === best.next.gatewayHHI && next.sends < best.next.sends)))) {
          best = { i, t, next };
        }
      }
    }
    if (!best) break;
    order[best.i] = best.t;
  }
  return order;
}

module.exports = { assess, optionsFromPool, portfolioMetrics, rebalance, key };
