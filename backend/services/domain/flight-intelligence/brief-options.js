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

function addBriefEvidence(trip, cities, brief, { includeRegionFamily = true } = {}) {
  const stops = trip.cities.map(c => cities.get(c) ?? {});
  const regions = stops.map(c => c.row?.unifiedRegistry?.worldRegion ?? null);
  const normalizeRegion = value => String(value || '').trim().toLowerCase().replace(/\s+/g, '-');
  const requested = new Set((brief.regions ?? []).map(normalizeRegion));
  const geographyOk = includeRegionFamily ? !requested.size || stops.every((c, i) =>
    [regions[i], c.family, c.region].some(r => requested.has(normalizeRegion(r)))) :
    !brief.regions?.length || regions.every(r => brief.regions.includes(r));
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

function improvements(reference, pool, diagnostics = null) {
  if (!reference) {
    if (diagnostics) diagnostics.noReference = true;
    return { comfort: null, adventure: null };
  }
  function reject(role, reason) {
    if (diagnostics) {
      const counts = diagnostics[role] ??= {};
      counts[reason] = (counts[reason] ?? 0) + 1;
    }
    return false;
  }
  const hasDatedLegs = t => t.legs.every(l => !l.mirrored && !l.dateEstimated && l.freshness !== 'stale');
  const sameJourney = (a, b) => a.start === b.start && a.end === b.end &&
    a.cities.join('>') === b.cities.join('>');

  const current = reference.briefFit, travel = reference.assessment.travel;
  const alternative = pool.filter(t => briefEligible(t) && key(t) !== key(reference) &&
    current.documentedThemes.every(theme => t.briefFit.documentedThemes.includes(theme)) &&
    (!current.countryPreferenceMet || t.briefFit.countryPreferenceMet));
  if (diagnostics) Object.assign(diagnostics, { protectedPool: pool.length, comparableAlternatives: alternative.length });
  const comfort = alternative.filter(t => {
    const o = t.briefFit, oth = t.assessment.travel;
    if (o.hotelChanges > current.hotelChanges || o.usefulHours + 12 < current.usefulHours) return reject('comfort', 'more-hotel-changes-or-less-usable-time');
    if (diagnostics && (sameJourney(t, reference) || !hasDatedLegs(reference) || !hasDatedLegs(t))) return reject('comfort', 'ambiguous-or-estimated-journey');
    const timed = o.documentedTravel != null && current.documentedTravel != null;
    const counted = oth.connections != null && travel.connections != null;
    if (!timed && !counted) return reject('comfort', 'no-comparable-travel-time-or-connections');
    if ((timed && o.documentedTravel > current.documentedTravel) || (counted && oth.connections > travel.connections)) {
      return reject('comfort', 'worse-documented-travel');
    }
    return (timed && current.documentedTravel - o.documentedTravel >= 30) ||
      (counted && oth.connections < travel.connections) || reject('comfort', 'no-meaningful-travel-improvement');
  }).sort((a, b) => compareKnown(a.briefFit.documentedTravel, b.briefFit.documentedTravel) || cheaper(a, b))[0];
  const adventure = alternative.filter(t => {
    const added = t.cities.filter(c => !reference.cities.includes(c));
    // Every stop needs its own sourced relevance and shared feasibility has already
    // checked minimum nights. The comparison also keeps time at retained stops.
    if (!added.length || t.cities.length <= reference.cities.length || !reference.cities.every(c => t.cities.includes(c))) {
      return reject('adventure', 'no-additional-stop-preserving-original-stops');
    }
    if (t.briefFit.documentedStops !== t.cities.length) return reject('adventure', 'additional-stop-lacks-sourced-relevance');
    if (t.briefFit.hotelChanges > current.hotelChanges + 1 ||
      reference.cities.some(c => t.assessment.travel.usefulHours[t.cities.indexOf(c)] + 12 < travel.usefulHours[reference.cities.indexOf(c)]) ||
      t.briefFit.usefulHours < current.usefulHours || (current.requestedCountries && t.briefFit.countries.length < current.countries.length)) {
      return reject('adventure', 'extra-stop-costs-too-much-stay-time-or-country-coverage');
    }
    if (diagnostics && (!hasDatedLegs(t) || !t.legs.slice(1, -1).every(l => {
      const minutes = l.schedule?.minutes ?? l.durationMinutes;
      return minutes > 0 && minutes <= 240;
    }))) return reject('adventure', 'onward-duration-or-dated-fare-missing');
    return true;
  }).sort(comparableInterest)[0];
  return { comfort: comfort ?? null, adventure: adventure ?? null };
}

function recommend(options, { limitUsd, submittedUsd, flexiblePool, flexibleLimitUsd, mode = 'evidence-first', documentedUpgrades = false }) {
  const affordable = options.filter(t => fits(t, limitUsd));
  const savings = [...affordable].sort(cheaper)[0] ?? null;
  const balance = (a, b) => Number(b.briefFit.countryPreferenceMet) - Number(a.briefFit.countryPreferenceMet) ||
    (mode === 'travel-first' ? travelPreference(a, b) || comparableInterest(a, b) : comparableInterest(a, b) || travelPreference(a, b)) ||
    b.briefFit.usefulHours - a.briefFit.usefulHours ||
    compareWhenKnown(b.briefFit.lodgingSupplySupported, a.briefFit.lodgingSupplySupported) ||
    a.briefFit.hotelChanges - b.briefFit.hotelChanges || cheaper(a, b);
  const balanced = affordable.filter(briefEligible).sort(balance)[0] ?? null;
  const diagnostics = documentedUpgrades ? { strict: {}, flexible: {} } : null;
  const strict = improvements(balanced, affordable, diagnostics?.strict);
  const overBudget = flexiblePool && flexibleLimitUsd > submittedUsd ?
    flexiblePool.filter(t => t.planningUsd > submittedUsd && fits(t, flexibleLimitUsd)) : [];
  const balancedAlreadySavings = Boolean(balanced && savings && key(balanced) === key(savings));
  return { savings, savingsComparisonOnly: Boolean(savings && (!briefEligible(savings) || !savings.briefFit.countryPreferenceMet)),
    balanced: balancedAlreadySavings ? null : balanced, balancedAlreadySavings, ...strict, flexible: improvements(balanced, overBudget, diagnostics?.flexible),
    ...(diagnostics ? { diagnostics } : {}) };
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
  const shapes = new Set(incumbent.map(t => t.cities.length));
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
      if ([...shapes].some(n => !order.some(t => t.cities.length === n)) || next.sends > cap || next.markets <= baseline.markets || next.distinctRegions < baseline.distinctRegions ||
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
