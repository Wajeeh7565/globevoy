'use strict';

const { _internal: v1 } = require('../../../backend/services/domain/fare-map/fare-map-optimizer');
const { catalogue, cityFromRow } = require('../../../backend/services/domain/planner-v2/city-catalogue');
const registry = require('../../../backend/data/unified-city-registry-1000.json').records;
const globalRows = require('../../../backend/data/global-destination-catalogue.json').destinations;
const metroGroups = require('../../../backend/data/airport-metro-groups-683h.json').groups;
const IATA = /^[A-Z]{3}$/;
const MIN_HOTELS = 5;
const MIN_ROUTES = 15;
const airportOwners = new Map();
for (const [market, airports] of Object.entries(metroGroups)) {
  for (const { code } of airports) {
    if (!airportOwners.has(code)) airportOwners.set(code, new Set());
    airportOwners.get(code).add(market);
  }
}
const blockedCodes = new Set(registry.flatMap(({ origin }) =>
  [origin.providerLocationCode, ...(origin.airportCodes || [])]));
const blockMarketAliases = [...blockedCodes];
for (const market of blockMarketAliases) {
  for (const { code } of (metroGroups[market] || [])) blockedCodes.add(code);
}
const byCode = new Map();
for (const row of globalRows) {
  if (!byCode.has(row.cityCode)) byCode.set(row.cityCode, []);
  byCode.get(row.cityCode).push(row);
}
const timezones = new Map();
function validTimezone(zone) {
  if (!zone) return false;
  if (!timezones.has(zone)) {
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); timezones.set(zone, true); }
    catch { timezones.set(zone, false); }
  }
  return timezones.get(zone);
}

function identityAndStay(row, hotel, codes = blockedCodes, owners = airportOwners) {
  const code = v1.code(row);
  const airports = row.flightableAirportCodes || [];
  if (!IATA.test(code) || !airports.length || !airports.every(a => IATA.test(a) && row.physicalAirportCodes?.includes(a)) ||
      !airports.includes(row.primaryAirportCode)) return 'physical-airport-unresolved';
  if (codes.has(code) || airports.some(a => codes.has(a) || [...(owners.get(a) || [])].some(owner => owner !== code))) {
    return 'registry-or-metro-alias';
  }
  if (!row.canonicalCityName?.trim() || !/^[A-Z]{2}$/.test(row.countryCode) ||
      !Number.isFinite(row.latitude) || Math.abs(row.latitude) > 90 ||
      !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180 ||
      !validTimezone(row.timeZone)) return 'geography-unresolved';
  if (row.sourceConfidence !== 'high' || row.providerSupportStatus !== 'flightable-airport-supported') return 'identity-low-confidence';
  if (!hotel || !Number.isFinite(hotel.good3to4Stars)) return 'lodging-support-unknown';
  if (hotel.good3to4Stars < MIN_HOTELS) return 'lodging-supply-below-threshold';
  return null;
}

function collectorCity(row, hotel) {
  const city = cityFromRow(row);
  return {
    ...city, themes: {}, vibes: [], attractiveness: null, preferenceFit: null, season: null, value: () => 0,
    evidence: {
      identity: 'global-catalogue-high-confidence',
      accommodation: { kind: 'agoda-local-supply-summary', qualifiedProperties: hotel.good3to4Stars, offerVerified: false },
      tourism: null, schedule: null, planningStayRange: [city.minNights, city.maxNights],
    },
  };
}

function staticAdmission(codes, wanted, home) {
  const reviewed = catalogue({ exclude: [home], wanted });
  const reviewedCodes = new Set(reviewed.map(c => c.code));
  const base = new Map(v1.dynamicRows().map(r => [v1.code(r), r]));
  const expand = new Map(), decisions = new Map();
  for (const code of codes) {
    const candidates = byCode.get(code) || [];
    const row = base.get(code);
    let reason;
    if (reviewedCodes.has(code)) reason = 'reviewed-v2';
    else if (blockedCodes.has(code) || candidates.some(c => c.trustedDestinationIds?.length)) reason = 'registry-or-metro-alias';
    else if (!candidates.length) reason = 'catalogue-identity-missing';
    else if (candidates.length !== 1) reason = 'ambiguous-catalogue-city';
    else if (!row) reason = 'catalogue-not-direct-eligible';
    else {
      const hotel = v1.cityAccommodation(row);
      reason = identityAndStay(row, hotel);
      if (!reason) expand.set(code, collectorCity(row, hotel));
    }
    decisions.set(code, reason || 'static-pass');
  }
  return { reviewed, expand, decisions };
}

function connectedAdmission(expand, rows, home, decisions) {
  const byOrigin = new Map();
  for (const row of rows) {
    if (!byOrigin.has(row.origin)) byOrigin.set(row.origin, []);
    byOrigin.get(row.origin).push(row);
  }
  const admitted = [];
  for (const [code, city] of expand) {
    const outward = byOrigin.get(code);
    const byMonth = new Map();
    for (const row of outward || []) {
      if (!byMonth.has(row.month)) byMonth.set(row.month, new Set());
      byMonth.get(row.month).add(row.destination);
    }
    const routeCount = outward?.length ? Math.max(...[...byMonth.values()].map(s => s.size)) : null;
    if (routeCount == null) decisions.set(code, 'outbound-partition-not-observed');
    else if (routeCount < MIN_ROUTES) decisions.set(code, 'route-depth-below-threshold-in-sample');
    else if (!outward.some(r => r.destination === home)) decisions.set(code, 'direct-return-market-not-observed');
    else {
      admitted.push({ ...city, evidence: { ...city.evidence, sampledMonthlyRouteDepth: routeCount, return: 'cached-directional-market' } });
      decisions.set(code, 'collector-admitted');
    }
  }
  return admitted;
}

module.exports = { staticAdmission, connectedAdmission, identityAndStay, MIN_HOTELS, MIN_ROUTES };
