'use strict';

const { distanceKm } = require('./network');
const { LONG } = require('../routing/stay-burden');
const { key, portfolioMetrics } = require('./experience-options');
const { sendsOf } = require('../planner-v2/verification-planner');

const sum = values => values.reduce((a, b) => a + b, 0);
const cheaper = (a, b) => a.planningUsd - b.planningUsd || key(a).localeCompare(key(b));
const compareKnown = (a, b) => (a ?? Infinity) === (b ?? Infinity) ? 0 : (a ?? Infinity) < (b ?? Infinity) ? -1 : 1;
const compareWhenKnown = (a, b) => a != null && b != null ? a - b : 0;
const airportSet = cities => [...cities].sort().join('|');
const getSets = trips => new Set(trips.flatMap(t => t.cities));

function addBriefEvidence(trip, cities, brief) {
  const stops = trip.cities.map(c => cities.get(c) ?? {});
  const regions = stops.map(c => c.row?.unifiedRegistry?.worldRegion ?? null);
  const geographyOk = !brief.regions?.length || regions.every(r => brief.regions.includes(r));
  const distances = stops.slice(1).map((c, i) => distanceKm(stops[i], c));
  const crossRegion = regions.some((r, i) => i > 0 && r && regions[i - 1] && r !== regions[i - 1]);
  const unknownGeography = distances.some(d => d == null);
  const longOnward = distances.some(d => d != null && d >= LONG.km);
  const hasRegionEvidence = regions.every(Boolean);
  const documented = trip.assessment.interests.matches.map(m => new Set(m.hits.map(x => x.interest)));
  const documentedStops = documented.filter(x => x.size).length;
  const matchedThemes = new Set(documented.flatMap(s => [...s]));
  const coherent = stops.length === 1 || (!unknownGeography && !longOnward && hasRegionEvidence && !crossRegion);
  const travel = trip.assessment.travel;
  const documentedTravel = travel.scheduledMinutes ?? travel.observedOrScheduledMinutes;
  const countries = new Set(stops.map(c => c.countryCode).filter(Boolean));
  const qualifiedProperties = stops.map(c => c.hotelSupply?.good3to4Stars ?? null);
  return { ...trip, briefFit: { geographyOk, coherent, crossRegion, unknownGeography, longOnward, distances,
    regions: [...new Set(regions.filter(Boolean))], countries: [...countries],
    requestedRegions: brief.regions ?? [], regionPreferenceMet: geographyOk,
    requestedCountries: brief.minCountries ?? 1, countryPreferenceMet: countries.size >= (brief.minCountries ?? 1),
    documentedThemes: [...matchedThemes], documentedStops, documentedTravel,
    usefulHours: sum(travel.usefulHours), hotelChanges: travel.hotelChanges, connections: travel.connections,
    returnMinutes: travel.return?.minutes ?? null, flexibleDepartureDays: travel.flexibleDepartureDays,
    qualifiedProperties, lodgingSupplySupported: qualifiedProperties.every(Number.isFinite) ? qualifiedProperties.every(n => n >= 5) : null,
  } };
}

function fits(t, limit) {
  return t.assessment.feasible && Number.isFinite(t.planningUsd) && t.planningUsd <= limit && t.pWithinLimit >= 0.8;
}
const comparableInterest = (a, b) => b.briefFit.documentedThemes.length - a.briefFit.documentedThemes.length ||
  b.briefFit.documentedStops - a.briefFit.documentedStops || (b.assessment.interests.score ?? -1) - (a.assessment.interests.score ?? -1);
const briefEligible = t => t.briefFit.geographyOk && t.briefFit.coherent && t.briefFit.documentedThemes.length > 0;

function travelPreference(a, b) {
  const x = a.briefFit, y = b.briefFit;
  return compareKnown(x.documentedTravel, y.documentedTravel) || compareWhenKnown(x.connections, y.connections) ||
    compareWhenKnown(x.returnMinutes, y.returnMinutes) || compareWhenKnown(y.flexibleDepartureDays, x.flexibleDepartureDays);
}

function improvements(reference, pool) {
  if (!reference) return { comfort: null, adventure: null };
  const current = reference.briefFit, travel = reference.assessment.travel;
  const alternative = pool.filter(t => briefEligible(t) && key(t) !== key(reference) &&
    current.documentedThemes.every(theme => t.briefFit.documentedThemes.includes(theme)) &&
    (!current.countryPreferenceMet || t.briefFit.countryPreferenceMet));
  const comfort = alternative.filter(t => {
    const o = t.briefFit, oth = t.assessment.travel;
    if (o.hotelChanges > current.hotelChanges || o.usefulHours + 12 < current.usefulHours) return false;
    if (o.documentedTravel != null && current.documentedTravel != null && o.documentedTravel > current.documentedTravel) return false;
    if (oth.connections != null && travel.connections != null && oth.connections > travel.connections) return false;
    return (o.documentedTravel != null && current.documentedTravel != null && current.documentedTravel - o.documentedTravel >= 30) ||
      (oth.connections != null && travel.connections != null && oth.connections < travel.connections);
  }).sort((a, b) => compareKnown(a.briefFit.documentedTravel, b.briefFit.documentedTravel) || cheaper(a, b))[0];
  const adventure = alternative.filter(t => {
    const added = t.cities.filter(c => !reference.cities.includes(c));
    // Every stop needs its own sourced relevance and shared feasibility has already
    // checked minimum nights. The comparison also keeps time at retained stops.
    return added.length > 0 && t.cities.length > reference.cities.length &&
      t.briefFit.hotelChanges <= current.hotelChanges + 1 && t.briefFit.documentedStops === t.cities.length &&
      reference.cities.every(c => t.cities.includes(c) &&
        t.assessment.travel.usefulHours[t.cities.indexOf(c)] + 12 >= travel.usefulHours[reference.cities.indexOf(c)]) &&
      t.briefFit.usefulHours >= current.usefulHours && (!current.requestedCountries || t.briefFit.countries.length >= current.countries.length);
  }).sort(comparableInterest)[0];
  return { comfort: comfort ?? null, adventure: adventure ?? null };
}

function recommend(options, { limitUsd, submittedUsd, flexiblePool, flexibleLimitUsd, mode = 'evidence-first' }) {
  const affordable = options.filter(t => fits(t, limitUsd));
  const savings = [...affordable].sort(cheaper)[0] ?? null;
  const balance = (a, b) => Number(b.briefFit.countryPreferenceMet) - Number(a.briefFit.countryPreferenceMet) ||
    (mode === 'travel-first' ? travelPreference(a, b) || comparableInterest(a, b) : comparableInterest(a, b) || travelPreference(a, b)) ||
    b.briefFit.usefulHours - a.briefFit.usefulHours ||
    compareWhenKnown(b.briefFit.lodgingSupplySupported, a.briefFit.lodgingSupplySupported) ||
    a.briefFit.hotelChanges - b.briefFit.hotelChanges || cheaper(a, b);
  const balanced = affordable.filter(briefEligible).sort(balance)[0] ?? null;
  const strict = improvements(balanced, affordable);
  const overBudget = flexiblePool && flexibleLimitUsd > submittedUsd ?
    flexiblePool.filter(t => t.planningUsd > submittedUsd && fits(t, flexibleLimitUsd)) : [];
  const balancedAlreadySavings = Boolean(balanced && savings && key(balanced) === key(savings));
  return { savings, savingsComparisonOnly: Boolean(savings && (!briefEligible(savings) || !savings.briefFit.countryPreferenceMet)),
    balanced: balancedAlreadySavings ? null : balanced, balancedAlreadySavings, ...strict, flexible: improvements(balanced, overBudget) };
}

function contextMetrics(trips) {
  const p = portfolioMetrics(trips);
  return { ...p, distinctRegions: new Set(trips.flatMap(t => t.briefFit.regions)).size,
    documentedTrips: trips.filter(briefEligible).length, documentedThemes: sum(trips.map(t => t.briefFit.documentedThemes.length)) };
}

function selectPortfolio(incumbent, pool, limitUsd, maxSends = 20) {
  if (incumbent.length < 2) return incumbent;
  const baseline = contextMetrics(incumbent), cap = Math.min(maxSends, baseline.sends);
  const anchor = [...incumbent].sort(cheaper)[0];
  const existing = getSets(incumbent);
  const alternatives = pool.filter(t => fits(t, limitUsd) && briefEligible(t))
    .sort((a, b) => comparableInterest(a, b) || b.pWithinLimit - a.pWithinLimit).slice(0, 72);
  const sends = new Set(incumbent.flatMap(sendsOf));
  let best = null;
  incumbent.forEach((before, i) => {
    if (key(before) === key(anchor)) return;
    for (const t of alternatives) {
      if (!t.cities.some(c => !existing.has(c)) || t.pWithinLimit < before.pWithinLimit - 0.03 ||
        comparableInterest(t, before) > 0 || t.briefFit.usefulHours + 12 < before.briefFit.usefulHours ||
        incumbent.some((r, j) => j !== i && airportSet(r.cities) === airportSet(t.cities))) continue;
      const order = incumbent.with(i, t), next = contextMetrics(order);
      if (next.sends > cap || next.markets <= baseline.markets || next.distinctRegions < baseline.distinctRegions ||
        next.gatewayHHI > baseline.gatewayHHI || next.destinationHHI > baseline.destinationHHI ||
        next.multi < baseline.multi || next.documentedTrips < baseline.documentedTrips ||
        next.expectedPasses + 0.03 < baseline.expectedPasses) continue;
      const freshSends = sendsOf(t).filter(k => !sends.has(k)).length;
      const gain = (next.markets - baseline.markets) / Math.max(1, freshSends);
      if (!best || gain > best.gain || (gain === best.gain && next.sends < best.next.sends)) best = { order, next, gain };
    }
  });
  return best?.order ?? incumbent;
}

module.exports = { addBriefEvidence, contextMetrics, recommend, selectPortfolio };
