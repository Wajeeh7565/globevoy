'use strict';

const { readFileSync } = require('node:fs');
const registry = require('../../backend/data/unified-city-registry-1000.json').records;
const reviewed = new Map(registry.map(c => [c.cityId, c]));
const markets = new Map();
for (const city of registry) {
  const code = city.origin.providerLocationCode;
  if (city.origin.requiresGatewayTransfer) continue;
  if (!markets.has(code)) markets.set(code, new Set());
  markets.get(code).add(city.cityId);
}
const airportMap = new Map();
for (const c of registry.filter(r => !r.origin.requiresGatewayTransfer)) {
  for (const a of c.origin.airportCodes || []) {
    if (!airportMap.has(a)) airportMap.set(a, new Set());
    airportMap.get(a).add(c.cityId);
  }
}
const IATA = /^[A-Z]{3}$/;
const source = x => typeof x === 'string' && x.trim().length > 0;
const paths = new Set(['reviewed', 'collector', 'schedule', 'gateway']);

function review(row) {
  const city = reviewed.get(row.cityId), reasons = [];
  const held = markets.get(row.market);
  const airportCities = airportMap.get(row.airport);
  const gateway = !!city?.origin.requiresGatewayTransfer || row.path === 'gateway';
  if (!paths.has(row.path)) reasons.push('unrecognized-admission-path');
  if (!source(row.cityId) || !IATA.test(row.market) || !IATA.test(row.airport) ||
      !/^[A-Z]{2}$/.test(row.country) || !source(row.identitySource) || !source(row.timezone) ||
      !Number.isFinite(row.latitude) || Math.abs(row.latitude) > 90 || !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180) {
    reasons.push('missing-or-invalid-identity');
  } else {
    try { new Intl.DateTimeFormat('en', { timeZone: row.timezone }); } catch { reasons.push('invalid-timezone'); }
  }
  if (row.path === 'reviewed' && !city) reasons.push('unknown-registry-id');
  if (city && !city.destination?.eligible) reasons.push('registry-destination-ineligible');
  if (city && (city.countryCode !== row.country || city.origin.providerLocationCode !== row.market ||
    !city.origin.airportCodes.includes(row.airport))) reasons.push('registry-identity-mismatch');
  if (city && (Math.abs(row.latitude - city.latitude) > 0.2 || Math.abs(row.longitude - city.longitude) > 0.2 ||
      row.timezone !== city.timeZone)) reasons.push('registry-geography-mismatch');
  if (row.airport === 'YYZ' && row.market !== 'YTO' && !gateway) reasons.push('yyz-is-toronto-market');
  if (!gateway && (held?.size > 1 || (held?.size && !held.has(row.cityId)) ||
    (airportCities?.size && !airportCities.has(row.cityId)))) reasons.push('market-or-physical-airport-alias');
  if (gateway && (!source(row.ground?.source) || !(row.ground?.bothDirections === true) ||
    !(row.ground?.minutes > 0) || row.ground.fromAirport !== row.airport || row.ground.toCityId !== row.cityId)) {
    reasons.push('directional-gateway-transfer-unverified');
  }
  if (!row.fares?.outbound || !row.fares?.return || row.fares?.mirrored) reasons.push('directional-price-missing');
  if (!row.hotels?.qualifiedSupply && !row.hotels?.marketVerified) reasons.push('accommodation-evidence-missing');
  if (row.path === 'schedule' && !row.schedule?.datedOperatingEvidence) reasons.push('dated-schedule-missing');
  if (!row.hotels?.marketVerified) reasons.push('live-hotel-market-verification-pending');
  if (!row.flightMarketVerified) reasons.push('live-flight-market-verification-pending');
  return { cityId: row.cityId, market: row.market, airport: row.airport,
    eligibleForOfflineReview: reasons.every(r => r.startsWith('live-')),
    requiresSeparateGateway: gateway, reasons };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: v49-admission-review.cjs <authorized coverage handoff>');
  const packet = JSON.parse(readFileSync(file));
  if (packet.authorizedOffline !== true || !Number.isFinite(Date.parse(packet.asOf)) || !Array.isArray(packet.rows)) {
    throw new Error('Explicit offline authorization, cutoff and market rows are required');
  }
  console.log(JSON.stringify({ cutoff: packet.asOf, results: packet.rows.map(review) }, null, 2));
}

module.exports = { review };
