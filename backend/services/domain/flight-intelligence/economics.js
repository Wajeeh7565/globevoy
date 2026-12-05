'use strict';

const { distanceKm } = require('./network');

const nullableNumber = x => Number.isFinite(x) ? x : null;
const DAY = 86400000;

// Fare observations carry their own provenance and comparison dimensions. Current inputs usually
// leave ticket-level details empty. Schedule denominators require explicit route/window completeness.
function priceFeatures({ origin, destination, observation, reverse, schedule }) {
  const total = nullableNumber(observation.total);
  const sameBasis = reverse && observation.from === reverse.to && observation.to === reverse.from &&
    ['departureDate', 'currency', 'sellerMarket', 'cabin', 'fareBasis', 'priceBasis', 'taxBasis', 'partyFareUnits', 'snapshotId']
      .every(key => observation[key] != null && observation[key] === reverse[key]);
  const complete = schedule && Object.values(schedule.daily || {}).length > 0 &&
    Object.values(schedule.daily).every(d => d.complete);
  const days = (Date.parse(observation.departureDate) - Date.parse(String(observation.observedAt).slice(0, 10))) / DAY;
  return {
    from: origin.code, to: destination.code, distanceKm: distanceKm(origin, destination),
    serviceType: origin.countryCode && destination.countryCode
      ? origin.countryCode === destination.countryCode ? 'domestic' : 'international' : null,
    observedAt: observation.observedAt ?? null, departureDate: observation.departureDate,
    departureMonth: observation.departureDate?.slice(0, 7) ?? null, bookingLeadDays: days >= 0 ? days : null,
    directionPriceDifference: sameBasis && total != null && Number.isFinite(reverse.total) ? total - reverse.total : null,
    total, currency: observation.currency ?? null, taxes: nullableNumber(observation.taxes), baseFare: nullableNumber(observation.baseFare),
    priceBasis: observation.priceBasis ?? null, taxBasis: observation.taxBasis ?? null, cabin: observation.cabin ?? null,
    fareBasis: observation.fareBasis ?? null, sellerMarket: observation.sellerMarket ?? null,
    partyFareUnits: nullableNumber(observation.partyFareUnits),
    source: observation.source ?? null, fareEvidence: observation.kind ?? null,
    schedule: { complete: !!complete, documentedDepartures: schedule?.scheduleCount ?? null,
      documentedOperators: schedule?.operatingAirlines ?? null, departures: complete ? schedule.scheduleCount : null,
      operators: complete ? schedule.operatingAirlines?.length ?? (schedule.scheduleCount === 0 ? 0 : null) : null,
      seats: nullableNumber(schedule?.completeSeats) },
  };
}

module.exports = { priceFeatures };
