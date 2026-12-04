'use strict';

const { sendsOf } = require('../../../backend/services/domain/planner-v2/verification-planner');
const unordered = t => [...t.cities].sort().join('>');
const ordered = t => t.cities.join('>');
const id = t => t.start + '|' + t.end + '|' + t.key;

function concentration(trips) {
  const counts = new Map();
  for (const trip of trips) for (const city of new Set(trip.cities)) counts.set(city, (counts.get(city) || 0) + 1);
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  return {
    destinations: counts.size, stops: total, maxOccurrences: Math.max(0, ...counts.values()),
    repeatPairs: [...counts.values()].reduce((sum, n) => sum + n * (n - 1) / 2, 0),
    topCityShare: total ? Math.max(...counts.values()) / total : null,
    hhi: total ? [...counts.values()].reduce((sum, n) => sum + (n / total) ** 2, 0) : null,
  };
}

function interestEvidence(trip, cities, wanted) {
  let sum = 0, known = 0;
  for (const city of trip.cities) for (const theme of wanted) {
    const score = cities.get(city)?.themes?.[theme];
    if (Number.isFinite(score)) { sum += score; known++; }
  }
  return { known, possible: trip.cities.length * wanted.length, score: known ? sum / known : null };
}

function diversifiedPlan(baseline, alternatives, { cities, wanted, approvalFloor = 0.8 }) {
  const order = [...baseline.order];
  const source = [...alternatives].sort((a, b) => b.ranking.score - a.ranking.score || id(a).localeCompare(id(b)));
  const cost = trips => new Set(trips.flatMap(sendsOf)).size;
  const protectedIds = new Set(order.length ? [id(order[0])] : []);
  for (const size of new Set(order.map(t => t.cities.length))) {
    const shape = order.filter(t => t.cities.length === size);
    protectedIds.add(id(shape.reduce((a, b) => a.planningUsd <= b.planningUsd ? a : b)));
    protectedIds.add(id(shape.reduce((a, b) => a.ranking.score >= b.ranking.score ? a : b)));
  }
  const swaps = [];
  for (let i = 0; i < order.length; i++) {
    const current = order[i];
    if (protectedIds.has(id(current))) continue;
    const before = concentration(order);
    const samePage = new Set(order.map(unordered));
    const reference = interestEvidence(current, cities, wanted);
    for (const candidate of source) {
      if (candidate.cities.length !== current.cities.length || samePage.has(unordered(candidate)) ||
          candidate.ranking.score < current.ranking.score || candidate.planningUsd > current.planningUsd ||
          candidate.pWithinLimit < Math.max(current.pWithinLimit, approvalFloor)) continue;
      const match = interestEvidence(candidate, cities, wanted);
      if (match.known < reference.known || (match.score ?? -Infinity) < (reference.score ?? -Infinity)) continue;
      const replacement = order.with(i, candidate);
      const after = concentration(replacement);
      if (cost(replacement) > baseline.sends || after.destinations < before.destinations ||
          after.maxOccurrences > before.maxOccurrences || after.repeatPairs >= before.repeatPairs) continue;
      order[i] = candidate;
      swaps.push({ from: ordered(current), to: ordered(candidate) });
      break;
    }
  }
  return { ...baseline, order, sends: cost(order), swaps,
    expectedPasses: Number(order.reduce((sum, t) => sum + t.pWithinLimit, 0).toFixed(3)) };
}

module.exports = { id, ordered, unordered, concentration, interestEvidence, diversifiedPlan };
