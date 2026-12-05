'use strict';
// GV-REC-V2-V50 (Task C): validated corrections to a city's primary physical airport.
//
// The route graph's `preferredAirport(row)` takes the catalogue's `primaryAirportCode`. For these cities it is closed,
// has no scheduled airline service, or is a secondary airport without the international service a trip from
// Toronto needs. That airport is what a trip stop carries, so live flight checks, booking links and the calendar
// plan asked for it.
//
// Each correction is keyed by the registry's stable cityId and must be one of the city's own flightable airports
// (the tests enforce this). The market code (the fare key) never changes, every physical airport stays listed, and
// no city is merged into another. ROUTE_AIRPORT_CORRECTIONS=off restores the catalogue value.
const AIRPORT_CORRECTIONS = Object.freeze({
  'beijing-cn': { from: 'NAY', airport: 'PEK', reason: 'Beijing Nanyuan (NAY) closed in September 2019; PEK is the main international airport' },
  'dakar-sn': { from: 'DKR', airport: 'DSS', reason: 'Dakar Leopold Sedar Senghor (DKR) closed to airline service in December 2017; Blaise Diagne (DSS) replaced it' },
  'detroit-us': { from: 'DET', airport: 'DTW', reason: 'Coleman A. Young (DET) has no scheduled airline service; DTW is the commercial airport' },
  'orlando-us': { from: 'ORL', airport: 'MCO', reason: 'Orlando Executive (ORL) has no airline service; MCO is the commercial airport' },
  'bucharest-ro': { from: 'BBU', airport: 'OTP', reason: 'Baneasa (BBU) has no scheduled airline service; OTP is the commercial airport' },
  'shanghai-cn': { from: 'SHA', airport: 'PVG', reason: 'Hongqiao (SHA) is mainly domestic; international long-haul is at Pudong (PVG)' },
  'rome-it': { from: 'CIA', airport: 'FCO', reason: 'Ciampino (CIA) has low-cost short-haul only; long-haul is at Fiumicino (FCO)' },
  'milan-it': { from: 'BGY', airport: 'MXP', reason: 'Bergamo (BGY) is a separate city with low-cost short-haul; long-haul is at Malpensa (MXP)' },
  'buenos-aires-ar': { from: 'AEP', airport: 'EZE', reason: 'Aeroparque (AEP) is domestic and regional; international long-haul is at Ezeiza (EZE)' },
  'tenerife-es': { from: 'TFN', airport: 'TFS', reason: 'Tenerife North (TFN) is mainly domestic and inter-island; international service is at Tenerife South (TFS)' },
  'flagstaff-us': { from: 'GCN', airport: 'FLG', reason: 'Grand Canyon (GCN) is a separate destination about 120 km away; Flagstaff has its own airport (FLG)' },
  'chengdu-cn': { from: 'CTU', airport: 'TFU', reason: 'International long-haul moved to Tianfu (TFU) in 2021; TFU is also the market code' }
});

const enabled = (env = process.env) => String(env?.ROUTE_AIRPORT_CORRECTIONS || 'on').trim().toLowerCase() !== 'off';
const cityIdOf = row => row?.unifiedRegistry?.cityId || null;

// The corrected airport for a catalogue or registry row, or null when no correction applies. `airports` are the
// row's own flightable airports; the correction applies only if the corrected airport is one of them.
function correctedAirport(row, airports, env = process.env) {
  if (!enabled(env)) return null;
  const c = AIRPORT_CORRECTIONS[cityIdOf(row)];
  if (!c) return null;
  return (airports || []).map(a => String(a).toUpperCase()).includes(c.airport) ? c.airport : null;
}

module.exports = { AIRPORT_CORRECTIONS, enabled, correctedAirport };
