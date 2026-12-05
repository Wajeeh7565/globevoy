'use strict';

const { isoDate } = require('../../../backend/services/domain/flight-intelligence/network');
const { layoverRule } = require('../../../backend/services/domain/live-fares/flight-quality-rule');
const DATE_PASS = 'travelpayouts-date-pass';
const isDatePass = source => source === DATE_PASS || source === 'travelpayouts-month-matrix';
const equivalentSource = (row, cell) => row === cell || (isDatePass(row) && ['travelpayouts-cached', DATE_PASS].includes(cell));
const CHANCE_COHORT_MS = 3 * 86400000;
const checkedRule = layoverRule({ FARE_MAP_LAYOVER_RULE: 'on' });

function inCohort(row, cutoff) {
  const age = cutoff - Date.parse(row.observedAt);
  return row.fareBasisCompatible && isoDate(row.departureDate) && !row.stale && row.freshness !== 'stale' &&
    row.observedAtKnown !== false && !row.dateEstimated && !row.mirrored && age >= 0 && age <= CHANCE_COHORT_MS &&
    (row.expiresAt == null || Date.parse(row.expiresAt) > cutoff);
}

function protects(row, journey) {
  const p = row.protectedProduct;
  if (journey.stops !== 1 || row.scope !== 'airport' || row.actualStops !== 1 || p?.sameTicket !== true ||
      !p.quoteReference || !p.mctSource || !Number.isInteger(p.minimumConnectionMinutes) ||
      p.minimumConnectionMinutes <= 0 || p.segments?.length !== 2) return false;
  const [first, second] = journey.legs;
  if (first.to !== second.from) return false;
  const minutes = (second.departure - first.arrival) / 60000;
  return minutes >= p.minimumConnectionMinutes && minutes <= checkedRule.maxConnectionMin &&
    journey.legs.every((f, i) => {
      const s = p.segments[i];
      return f.from === s.from && f.to === s.to && f.operator === s.operator && f.number === s.number &&
        Date.parse(s.departureUtc) === f.departure && Date.parse(s.arrivalUtc) === f.arrival &&
        Boolean(s.departureTerminal && s.arrivalTerminal);
    });
}

function matchesJourney(row, journey) {
  if (row.origin !== journey.from || row.destination !== journey.to || row.departureDate !== journey.departureDate) return false;
  // An observation with no recorded capture date can seed discovery, but cannot
  // establish a common observation cutoff with the fare cohort.
  if (journey.legs.some(f => f.provenance?.length && f.provenance.every(s => s.observationUnknown))) return false;
  if (row.scope === 'airport' && (row.providerOrigin !== journey.legs[0].from || row.providerDestination !== journey.legs.at(-1).to)) return false;
  return journey.stops === 0 ? row.actualStops == null || row.actualStops === 0 : protects(row, journey);
}

module.exports = { isDatePass, equivalentSource, inCohort, matchesJourney };
