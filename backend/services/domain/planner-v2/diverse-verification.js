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

module.exports = { select };
