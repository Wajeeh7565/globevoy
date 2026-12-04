'use strict';

const { _internal: { invNorm, moments, quantile } } = require('../../../backend/services/domain/planner-v2/planner-core');
const round = n => Math.round(n * 100) / 100;
const route = t => [...t.cities].sort().join('|');
const cell = l => [l.schedule.legs[0].from, l.schedule.legs.at(-1).to, l.date].join('|');

// Blinded reviewers grade this exact dated product, including the operating journeys.
function candidateId(t) {
  return [t.start, t.end, t.stays.map(s => [s.city, s.checkIn, s.nights, s.tier].join(':')).join('/'),
    t.legs.map(l => l.schedule.legs.map(f => f.key).join('+')).join('/')].join('|');
}

function accommodation(t, limit, alpha) {
  const options = t.experience.alternativeDimensions.lodgingChoices;
  return options.flatMap((rows, i) => rows.filter(o => o.tier !== t.stays[i].tier).map(option => {
    const prices = [...t.legs, ...t.stays.map((s, j) => j === i ? option : s)];
    const parts = prices.map(moments);
    const usd = round(quantile(parts.reduce((sum, x) => sum + x.mean, 0), parts.reduce((sum, x) => sum + x.variance, 0), invNorm(alpha)));
    return { city: t.stays[i].city, tier: option.tier, modeledUsd: usd, fitsBudget: usd <= limit };
  }));
}

function features(t, { limit, alpha, requested }) {
  const journeys = t.legs.map(l => l.schedule);
  const layovers = journeys.flatMap(j => j.legs.slice(1).map((f, i) => (f.departure - j.legs[i].arrival) / 60000));
  const matched = t.experience.matches.map(m => m.hits.map(h => h.interest));
  const themes = [...new Set(matched.flat())].sort();
  const choices = t.experience.alternativeDimensions.flightChoices;
  return {
    id: candidateId(t), start: t.start, homeArrival: t.end, destinations: t.cities, nightsByCity: t.stays.map(s => s.nights),
    destinationCount: t.stays.length, interestRelevantDestinations: matched.filter(m => m.length).length,
    themes, requestedInterestCoverage: requested.length ? themes.length / requested.length : null,
    elapsedMinutes: journeys.reduce((sum, j) => sum + j.minutes, 0), connections: layovers.length, layoverMinutes: layovers,
    longestLayoverMinutes: Math.max(0, ...layovers),
    usableHours: round(t.guard.diagnostics.stops.reduce((sum, s) => sum + s.usableHours, 0)),
    fullLocalDays: t.experience.fullLocalDays,
    modeledUsd: t.planningUsd, budgetHeadroomUsd: round(limit - t.planningUsd),
    lodgingUpgrades: accommodation(t, limit, alpha),
    flightUpgradeLeads: choices.flatMap((alternatives, i) => alternatives.filter(j => j.minutes < journeys[i].minutes ||
      j.stops < journeys[i].stops).map(j => ({ leg: i + 1, minutesSaved: journeys[i].minutes - j.minutes,
      connectionsSaved: journeys[i].stops - j.stops, departureUtc: new Date(j.departure).toISOString(),
      arrivalUtc: new Date(j.arrival).toISOString(), operatingKeys: j.legs.map(f => f.key), offerPrice: null }))),
  };
}

function ndcg(ranked, grades, ideal, k) {
  const dcg = values => values.slice(0, k).reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
  const max = dcg(ideal);
  return max ? round(dcg(ranked.map(t => grades[candidateId(t)])) / max) : null;
}

function evaluateQuality(runs, { gradesByScenario = {}, baselineCells = [], topK = 3 } = {}) {
  const baseline = new Set(baselineCells);
  // Require an expanded complete candidate before drawing conclusions. Extra isolated flights are not trips.
  const scenarios = runs.filter(s => Object.values(s.result).every(a => a.ranked.length && !a.scope.truncated));
  if (!scenarios.some(s => Object.values(s.result).some(a => a.pool.some(t => t.legs.some(l => !baseline.has(cell(l))))))) {
    return { status: 'no-complete-candidate-on-expanded-evidence', comparisons: [] };
  }
  const comparisons = scenarios.map(({ id, season, result, limit, alpha, interests }) => {
    const grades = gradesByScenario[id] || {};
    const judgmentUniverse = [...new Set(Object.values(result).flatMap(a => a.ranked.slice(0, topK).map(candidateId)))];
    const completeGrades = judgmentUniverse.every(k => Number.isInteger(grades[k]) && grades[k] >= 0 && grades[k] <= 3);
    const ideal = completeGrades ? judgmentUniverse.map(k => grades[k]).sort((a, b) => b - a) : [];
    const price = new Map(result.price.ranked.map(t => [route(t), features(t, { limit, alpha, requested: interests })]));
    const arms = Object.fromEntries(Object.entries(result).map(([name, arm]) => {
      const ranked = arm.ranked.slice(0, topK);
      const top = ranked.map(t => features(t, { limit, alpha, requested: interests }));
      return [name, {
        top, candidateCount: arm.pool.length, destinationSets: new Set(arm.pool.map(route)).size,
        checks: arm.verification.order.length, sends: arm.verification.sends,
        rankingNdcg: completeGrades && judgmentUniverse.length >= topK ? ndcg(ranked, grades, ideal, topK) : null,
        commonDestinationDeltas: ranked.flatMap((t, i) => {
          const base = price.get(route(t)), f = top[i];
          return base ? [{ destinations: t.cities, minutes: f.elapsedMinutes - base.elapsedMinutes,
            layoverMinutes: f.layoverMinutes.reduce((a, b) => a + b, 0) - base.layoverMinutes.reduce((a, b) => a + b, 0),
            usableHours: round(f.usableHours - base.usableHours), modeledUsd: round(f.modeledUsd - base.modeledUsd),
            interestThemes: f.themes.length - base.themes.length }] : [];
        }),
      }];
    }));
    return { id, season, arms, judgmentUniverse };
  });
  const seasons = [...new Set(comparisons.map(s => s.season))];
  const seasonalFlexibility = Object.fromEntries(Object.keys(comparisons[0].arms).map(arm => {
    const byDestinationSet = new Map();
    for (const s of scenarios) for (const t of s.result[arm].pool) {
      const key = route(t);
      if (!byDestinationSet.has(key)) byDestinationSet.set(key, {});
      const dates = byDestinationSet.get(key);
      (dates[s.season] ??= new Set()).add(t.start);
    }
    return [arm, Object.fromEntries([...byDestinationSet].map(([key, dates]) =>
      [key, Object.fromEntries(seasons.map(s => [s, dates[s] ? [...dates[s]].sort() : null]))]))];
  }));
  return { status: 'descriptive-comparison', topK, seasons, seasonalFlexibility, comparisons };
}

module.exports = { candidateId, cell, evaluateQuality };
