'use strict';
// GV-SERPAPI-DISCOVERY: Google Flights Deals adapter (the 17 fields measured on 3 December 2026; synthetic
// fixtures in tests). One request covers the world from one origin. Requested for one adult in USD, so a
// price is a per-passenger round-trip estimate (the basis is undocumented; Explore's measured party totals
// make per passenger the right reading for a 1-adult request).
// average_price and discount_percentage are Google's own comparison, not verified savings: they are kept as
// `googleReported` metadata only and never affect price, ranking or display.
const { excludedCountries } = require('./serpapi-explore');

// Deals travel_duration codes differ from Explore: 1 = one week, 2 = weekend.
const dealsDurationFor = nights => nights > 0 && nights <= 4 ? 2 : 1;
function dealsParams({ origin, nights }) {
  return { departure_id: origin, type: 1, adults: 1, currency: 'USD', hl: 'en', travel_duration: dealsDurationFor(nights) };
}

const iata = v => /^[A-Z]{3}$/.test(String(v || '')) ? String(v) : null;
const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v ? v : null;

function normalizeDeals(body, { origin, env } = {}) {
  const excluded = excludedCountries(env), stats = { raw: 0, unpriced: 0, excluded: 0, invalid: 0, duplicate: 0 };
  const seen = new Map();
  for (const d of Array.isArray(body?.deals) ? body.deals : []) {
    stats.raw++;
    const price = Number(d.price);
    const to = iata(d.arrival_airport_code), from = iata(d.departure_airport_code);
    const start = day(d.outbound_date), end = day(d.return_date);
    if (!(price > 0)) { stats.unpriced++; continue; }
    const country = String(d.country || d.destination_country || '').trim();
    if (country && excluded.has(country.toLowerCase())) { stats.excluded++; continue; }
    if (!to || to === origin || (origin && from !== origin) || !start || !end || end <= start) { stats.invalid++; continue; }
    const row = { destination: to, name: String(d.destination || d.description || ''), country, departureDate: start, returnDate: end,
      nights: Math.round((Date.parse(end) - Date.parse(start)) / 86400000), priceUsd: price,
      stops: Number.isInteger(d.stops) ? d.stops : null, durationMinutes: Number(d.flight_duration) > 0 ? Math.round(Number(d.flight_duration)) : null,
      airline: d.airline ? String(d.airline) : null, source: 'serpapi-deals', people: 'per-passenger', trip: 'round-trip', confidence: 'estimated',
      googleReported: { averagePrice: Number(d.average_price) || null, discountPercentage: Number(d.discount_percentage) || null } };
    const key = to + '|' + start + '|' + end;
    if (seen.has(key)) { stats.duplicate++; if (seen.get(key).priceUsd <= price) continue; }
    seen.set(key, row);
  }
  return { rows: [...seen.values()], stats };
}

module.exports = { dealsParams, dealsDurationFor, normalizeDeals };
