'use strict';

const { readFileSync } = require('node:fs');
const { loadCohort } = require('./v50-offline.cjs');
const { readOwnerSample } = require('./flight-intelligence/yyz-owner-audit.cjs');
const { inCohort, matchesJourney } = require('./flight-intelligence/matched-evidence.cjs');
const { createNetwork } = require('../../backend/services/domain/flight-intelligence/network');
const winter = require('./flight-intelligence/winter-schedule.cjs');

const focus = {
  lisbonPorto: [['YYZ', 'LIS', '12'], ['LIS', 'OPO', '18'], ['OPO', 'YYZ', '23']],
  casablancaLisbon: [['YYZ', 'CMN', '11'], ['CMN', 'LIS', '17'], ['LIS', 'YYZ', '23']],
  lisbon: [['YYZ', 'LIS', '16'], ['LIS', 'YYZ', '23']],
  winnipeg: [['YYZ', 'YWG', '12'], ['YWG', 'YYZ', '17']],
  barcelonaReturn: [['BCN', 'YYZ', '22']],
};
const market = c => c === 'YYZ' ? 'YTO' : c;
const iso = t => new Date(t).toISOString();

function rowReport(a, b, day, cohort, publicGraph, ownerGraph = null) {
  const date = '2027-01-' + day, o = market(a), d = market(b), originMonth = o + '|2027-01';
  const rows = [...(cohort.monthly.get(originMonth) ?? []), ...(cohort.dated.get(originMonth) ?? [])].filter(r => r.destination === d);
  const dated = rows.filter(r => r.departureDate === date);
  const exact = dated.filter(r => r.providerOrigin === a && r.providerDestination === b);
  const dedupe = rs => new Set(rs.map(r => [r.source, r.observedAt, r.departureDate, r.providerOrigin, r.providerDestination].join('|'))).size;
  const find = (graph, includeUnconfirmed) => graph?.journeys(o, date, { maxStops: 1, minConnect: 120, maxConnect: 239, includeUnconfirmed })
    .filter(j => j.to === d && j.legs[0].from === a && j.legs.at(-1).to === b) ?? [];
  const published = find(publicGraph, false);
  const owner = find(ownerGraph, true);
  const compatible = j => dated.some(r => r.scope === 'airport' && Number.isInteger(r.actualStops) &&
    inCohort(r, cohort.cutoff) && matchesJourney(r, j));
  const reportJourneys = list => list.slice(0, 3).map(j => ({ durationMinutes: j.minutes, departureDate: j.departureDate,
    arrivalDate: j.arrivalDate, stops: j.stops, flightLegs: j.legs.map(f => ({ from: f.from, to: f.to, operator: f.operator,
      number: f.number, departureUTC: iso(f.departure), arrivalUTC: iso(f.arrival),
      departureLocal: f.departureLocal, arrivalLocal: f.arrivalLocal, marketedAs: f.marketing ?? [],
      observationKnown: f.provenance.some(s => s.observedOn && !s.observationUnknown) })) }));
  return { from: a, to: b, date, timedPublished: reportJourneys(published), ownerDiscoveryOnly: reportJourneys(owner),
    directionalMonthPriors: dedupe(rows), matchingDatedMarketPriors: dedupe(dated), matchingDatedPhysicalEstimates: dedupe(exact),
    matchedProducts: published.filter(compatible).length };
}

function focusReport(cohort, owner = null) {
  const graph = createNetwork(Date.parse(winter.asOf) <= cohort.cutoff ? winter : { ...winter, evidence: [] });
  const tests = Object.fromEntries(Object.entries(focus).map(([name, legs]) => {
    const reports = legs.map(([a, b, day]) => rowReport(a, b, day, cohort, graph, owner));
    const allMatched = reports.every(r => r.matchedProducts > 0);
    return [name, { legs: reports, allMatched, status: allMatched ? 'matching-leg-products-only; budget and itinerary guard still required' :
      'missing-schedule-or-compatible-fare-evidence', completeBudget: null, verified: false }];
  }));
  return { cutoff: iso(cohort.cutoff), preset: 'preferred physical airports and departure-local service days', tests };
}

if (require.main === module) {
  const [path, folder] = process.argv.slice(2);
  if (!path) throw new Error('Usage: node ops/planner-v2/v51-matched-focus.cjs <authorized fare snapshot> [owner sample or -]');
  const data = loadCohort(path);
  const owner = folder && folder !== '-' ? readOwnerSample(folder, iso(data.cutoff)).result.graph : null;
  console.log(JSON.stringify(focusReport(data, owner), null, 2));
}

module.exports = { focusReport, rowReport };
