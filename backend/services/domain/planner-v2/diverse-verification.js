'use strict';

const { sendsOf, completion } = require('./verification-planner');
const { citySet, identity } = require('./candidate-archive');

function select(candidates, { limitUsd, alpha = 0.8, maxChecks = 8, maxSends = 20, hotelPrefetch = true, similarities } = {}) {
  const eligible = candidates.filter(t => Number.isFinite(t.planningUsd) && t.planningUsd <= limitUsd &&
    t.pWithinLimit >= alpha && Number.isFinite(t.ranking?.score));
  const order = [], used = new Set(), seen = new Set(), cityCounts = new Map(), shapeCounts = new Map();
  const score = t => t.ranking.score;
  const strength = (a, b) => score(b) - score(a) || a.planningUsd - b.planningUsd || identity(a).localeCompare(identity(b));
  const ordered = [...eligible].sort(strength);
  const cheapest = [...eligible].sort((a, b) => a.planningUsd - b.planningUsd || strength(a, b))[0];
  const seenByShape = [1, 2, 3].map(n => ordered.filter(t => t.cities.length === n).slice(0, 12)).flat();
  const options = [...new Set([cheapest, ...ordered.slice(0, 24), ...seenByShape].filter(Boolean))];
  const rankRange = Math.max(0.1, Math.max(0, ...ordered.map(score)) - Math.min(0, ...ordered.map(score)));
  const rejected = { budgetOrEvidence: candidates.length - eligible.length, sendLimit: 0, repeatedCitySet: 0, tradeoffLimit: 0 };
  const tradeoffs = new Set();
  const cost = t => sendsOf(t).filter(k => !used.has(k)).length;
  function take(t) {
    order.push(t);
    sendsOf(t).forEach(k => used.add(k));
    const size = t.cities.length;
    seen.add(citySet(t.cities));
    shapeCounts.set(size, 1 + (shapeCounts.get(size) || 0));
    t.cities.forEach(c => cityCounts.set(c, 1 + (cityCounts.get(c) || 0)));
  }
  if (maxChecks > 0 && cheapest && cost(cheapest) <= maxSends) take(cheapest);
  const distinct = options.sort(strength);
  while (order.length < maxChecks) {
    const fit = distinct.filter(t => !seen.has(citySet(t.cities)) && used.size + cost(t) <= maxSends);
    if (!fit.length) break;
    const reference = fit[0], best = fit.filter(t =>
      score(t) >= score(reference) - 0.12 && t.pWithinLimit >= Math.max(alpha, reference.pWithinLimit - 0.08));
    rejected.tradeoffLimit += fit.length - best.length;
    fit.filter(t => !best.includes(t)).forEach(t => tradeoffs.add(identity(t)));
    let pick = null, bestValue = -Infinity;
    for (const t of best) {
      const f = t.ranking.features || {};
      const other = Math.max(0, ...order.map(c => similarities ? similarities(c, t) : 0));
      const newCities = t.cities.filter(c => !cityCounts.has(c)).length / t.cities.length;
      const reusedShape = shapeCounts.has(t.cities.length);
      const knownInterest = t.interestCoverage?.score;
      const value = score(t) / rankRange + 0.22 * newCities + 0.08 * (1 - other) + (reusedShape ? 0 : 0.08)
        + 0.10 * t.pWithinLimit + 0.06 * (knownInterest == null ? 0.5 : knownInterest / 5)
        + 0.04 * (f.flight ?? 0.55) + 0.04 * (f.hotel ?? 0.35)
        + 0.04 * completion(t, { hotelPrefetch }) - 0.012 * cost(t);
      if (value > bestValue) { bestValue = value; pick = t; }
    }
    take(pick);
  }
  for (const t of distinct) if (!order.includes(t)) {
    if (seen.has(citySet(t.cities))) rejected.repeatedCitySet++;
    else if (cost(t) + used.size > maxSends) rejected.sendLimit++;
  }
  return { order, sends: used.size, expectedPasses: order.reduce((sum, t) => sum + t.pWithinLimit, 0), rejected,
    considered: options.length, consideredIdentities: new Set(options.map(identity)), tradeoffs,
    affordabilityProtected: !!cheapest && order.includes(cheapest) };
}

function concentration(order) {
  const counts = new Map();
  for (const t of order) for (const city of t.cities) counts.set(city, 1 + (counts.get(city) || 0));
  const exposures = [...counts.values()];
  return { cities: counts.size, peak: Math.max(0, ...exposures), squares: exposures.reduce((sum, n) => sum + n * n, 0) };
}

// Offline portfolio pass. Each exchange keeps the original number of checks per shape, so
// higher exposure has to come from visiting different hubs within those same shapes.
function selectHubBalanced(candidates, options) {
  const incumbent = select(candidates, options);
  const order = [...incumbent.order];
  const pools = new Map(), modeledKeys = new Map();
  const eligible = candidates.filter(t => Number.isFinite(t.ranking?.score) && Number.isFinite(t.planningUsd) &&
    t.planningUsd <= options.limitUsd && t.pWithinLimit >= (options.alpha ?? 0.8)).sort((a, b) =>
    b.ranking.score - a.ranking.score || a.planningUsd - b.planningUsd || identity(a).localeCompare(identity(b)));
  const routeVariants = new Map();
  for (const t of eligible) {
    const size = t.cities.length;
    if (!pools.has(size)) pools.set(size, []);
    const route = citySet(t.cities), variants = routeVariants.get(route) || 0;
    // A congested top-of-list gateway can hide viable replacements. Keep two dated
    // alternatives per market set within each bounded shape shortlist.
    if (variants >= 2 || pools.get(size).length >= 80) continue;
    routeVariants.set(route, variants + 1);
    pools.get(size).push(t);
    modeledKeys.set(t, sendsOf(t));
  }
  const key = t => citySet(t.cities);
  const sendCount = trips => new Set(trips.flatMap(t => modeledKeys.get(t) ?? sendsOf(t))).size;
  const reasonable = (t, former) => {
    const fit = t.interestCoverage, reference = former.interestCoverage;
    return t.planningUsd <= options.limitUsd && t.pWithinLimit >= Math.max(options.alpha ?? 0.8, former.pWithinLimit - 0.08) &&
      t.ranking.score >= former.ranking.score - 0.12 &&
      (reference?.score == null || (fit?.known >= reference.known && fit.score >= reference.score - 0.5));
  };
  const improve = (a, b) => a.cities >= b.cities && a.peak <= b.peak &&
    a.squares <= b.squares && (a.cities > b.cities || a.peak < b.peak || a.squares < b.squares);
  const compare = (a, b) => b.focus.cities - a.focus.cities || a.focus.peak - b.focus.peak ||
    a.focus.squares - b.focus.squares || b.trip.ranking.score - a.trip.ranking.score ||
    a.sends - b.sends || identity(a.trip).localeCompare(identity(b.trip));
  const changedSlots = new Set();
  while (changedSlots.size < order.length - 1) {
    const before = concentration(order);
    const exchanges = [];
    for (let slot = 1; slot < order.length; slot++) {
      if (changedSlots.has(slot)) continue;
      const unaffected = new Set(order.filter((_, i) => i !== slot).map(key));
      for (const trip of pools.get(order[slot].cities.length) || []) {
        if (trip === order[slot] || unaffected.has(key(trip)) || !reasonable(trip, incumbent.order[slot])) continue;
        const pending = [...order];
        pending[slot] = trip;
        const focus = concentration(pending), sends = sendCount(pending);
        if (sends <= (options.maxSends ?? 20) && improve(focus, before)) exchanges.push({ slot, trip, focus, sends });
      }
    }
    if (!exchanges.length) break;
    const best = exchanges.sort(compare)[0];
    order[best.slot] = best.trip;
    changedSlots.add(best.slot);
  }
  return { ...incumbent, order, sends: sendCount(order), exchanges: changedSlots.size,
    expectedPasses: order.reduce((sum, t) => sum + t.pWithinLimit, 0) };
}

module.exports = { select, selectHubBalanced };
