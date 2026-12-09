'use strict';
// GV-SERPAPI-DISCOVERY: Google Travel Explore adapter (documented fields only; synthetic fixtures in tests).
// One request = one region (arrival_area_id) from one origin. Prices are round-trip totals for the party that
// was requested (measured: a 2-adult request costs about 2x a 1-adult one). GlobeVoy requests one adult with
// USD prices (canonical: shared SerpApi cache), so a price is a per-passenger round-trip estimate.
const REGIONS = Object.freeze({
  // Accepted in the measured trial:
  europe: '/m/02j9z', asia: '/m/0j0k', 'north-america': '/m/059g4',
  // Documented ids, not yet tested (enable with SERPAPI_EXPLORE_REGIONS):
  'south-america': '/m/06n3y', africa: '/m/0dg3n1', oceania: '/m/05nrg', caribbean: '/m/0261m'
});
const MEASURED_REGIONS = ['europe', 'asia', 'north-america'];

// Explore travel_duration: 1 weekend, 2 one week, 3 two weeks.
const travelDurationFor = nights => !(nights > 0) ? 2 : nights <= 4 ? 1 : nights <= 9 ? 2 : 3;

function exploreParams({ origin, region, nights, month, maxPriceUsd }) {
  return { departure_id: origin, arrival_area_id: REGIONS[region], type: 1, adults: 1, currency: 'USD', hl: 'en',
    travel_duration: travelDurationFor(nights), ...(month ? { month } : {}), ...(maxPriceUsd ? { max_price: Math.ceil(maxPriceUsd) } : {}) };
}

const iata = v => /^[A-Z]{3}$/.test(String(v || '')) ? String(v) : null;
const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v ? v : null;
const nightsBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const minutes = v => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null;

// Destinations GlobeVoy never plans regardless of the registry (Explore returns them: measured Russia, Belarus).
const DEFAULT_EXCLUDED = ['russia', 'belarus', 'north korea'];
function excludedCountries(env = process.env) {
  const raw = env.SERPAPI_DISCOVERY_EXCLUDED_COUNTRIES;
  return new Set((raw ? String(raw).split(',') : DEFAULT_EXCLUDED).map(s => s.trim().toLowerCase()).filter(Boolean));
}

// -> rows { destination, name, country, departureDate, returnDate, nights, priceUsd (per passenger, round trip),
//           stops, durationMinutes, airline, source, people:'per-passenger', confidence:'estimated' }
function normalizeExplore(body, { origin, env } = {}) {
  const excluded = excludedCountries(env), stats = { raw: 0, unpriced: 0, excluded: 0, invalid: 0, duplicateAirport: 0 };
  const byAirport = new Map();
  for (const d of Array.isArray(body?.destinations) ? body.destinations : []) {
    stats.raw++;
    const price = Number(d.flight_price);
    const airport = iata(d.destination_airport?.code ?? d.destination_airport);
    const start = day(d.start_date), end = day(d.end_date);
    if (!(price > 0)) { stats.unpriced++; continue; }
    if (excluded.has(String(d.country || '').trim().toLowerCase())) { stats.excluded++; continue; }
    if (!airport || airport === origin || !start || !end || end <= start) { stats.invalid++; continue; }
    const row = { destination: airport, name: String(d.name || ''), country: String(d.country || ''), departureDate: start, returnDate: end,
      nights: nightsBetween(start, end), priceUsd: price, stops: Number.isInteger(d.number_of_stops) ? d.number_of_stops : null,
      durationMinutes: minutes(d.flight_duration), airline: d.airline ? String(d.airline) : null,
      source: 'serpapi-explore', people: 'per-passenger', trip: 'round-trip', confidence: 'estimated' };
    // Same airport under two names (measured: Fort Lauderdale shown as "Miami" and "Fort Lauderdale"): keep the cheapest.
    const key = [airport, start, end].join('|');
    const prior = byAirport.get(key);
    if (prior) { stats.duplicateAirport++; if (prior.priceUsd <= row.priceUsd) continue; }
    byAirport.set(key, row);
  }
  return { rows: [...byAirport.values()], stats };
}

module.exports = { REGIONS, MEASURED_REGIONS, travelDurationFor, exploreParams, normalizeExplore, excludedCountries };
