'use strict';

// Offline receiving-contract reference. The existing SerpApi adapters still own request/response handling.
const AIRPORT = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCES = new Set(['serpapi-explore', 'serpapi-deals']);

function admittedSerpEstimates({ rows = [], origin, exactMarketByAirport = new Map(), coveredPairs = new Set() } = {}) {
  const results = new Map();
  if (!AIRPORT.test(origin)) return [];
  for (const row of rows ?? []) {
    if (!SOURCES.has(row.source) || row.confidence !== 'estimated' || !(Number.isFinite(row.priceUsd) && row.priceUsd > 0) ||
        !AIRPORT.test(row.destination) || row.destination === origin || row.origin && row.origin !== origin ||
        !DATE.test(row.departureDate) || !DATE.test(row.returnDate) || row.returnDate <= row.departureDate) continue;
    // One active direct-air owner, or an explicit market selection supplied by the receiving adapter.
    // A shared physical airport alone does not identify the user's destination.
    const market = exactMarketByAirport.get(row.destination);
    if (!market || market.quarantined || market.requiresGatewayTransfer || market.destinationEligible !== true) continue;
    const key = [origin, row.destination, row.departureDate, row.returnDate].join('|');
    if (coveredPairs.has(key)) continue;
    const prior = results.get(key);
    if (!prior || row.priceUsd < prior.priceUsd) {
      results.set(key, { origin, arrivalAirport: row.destination, cityId: market.cityId,
        departureDate: row.departureDate, returnDate: row.returnDate, priceUsd: row.priceUsd,
        source: row.source, confidence: 'estimated', estimateOnly: true, verified: false,
        priceBasis: 'one-adult-round-trip' });
    }
  }
  return [...results.values()];
}

module.exports = { admittedSerpEstimates };
