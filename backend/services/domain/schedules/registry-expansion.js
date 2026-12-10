'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { validZone } = require('./schedule-normalize');
const rawBase = require.resolve('../../../data/unified-city-registry-1000-668b.json');
const rawExpansion = require.resolve('../../../data/gv-registry-expansion-02.json');
const rawPromoted = require.resolve('../../../data/gv-registry-expansion-02-promoted.json');
const expansion = require('../../../data/gv-registry-expansion-02.json');
const PROMOTED_SCHEMA = 'gv-registry-expansion-promoted-v1';
const CITY = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const AIRPORT = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;
const MODES = new Set(['road', 'rail', 'ferry', 'shuttle']);
const DAY = 86_400_000;
const cleanName = s => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const nameKey = row => row.countryCode + '|' + cleanName(row.displayName);
const isoInstant = s => typeof s === 'string' && s.endsWith('Z') && Number.isFinite(Date.parse(s));
let bundledRegistry;
let bundledPromoted;

function promotedExpansionMode(env = process.env) {
  return String(env?.REGISTRY_EXPANSION_PROMOTED_V56 || '').trim().toLowerCase() === 'on' ? 'on' : 'off';
}

// The canonical array stays intact; only the separate identity view includes dormant additions.
function migrateRegistry(baseBytes, release = expansion) {
  const base = JSON.parse(baseBytes);
  if (base.records?.length !== 1000 || release.schema !== 'gv-registry-expansion-review-v1' ||
      release.activationAllowed !== false || release.entries?.length !== 85 ||
      crypto.createHash('sha256').update(baseBytes).digest('hex') !== release.registrySha256) {
    throw new Error('Registry expansion base or release mismatch');
  }
  const ids = new Set(base.records.map(row => row.cityId));
  const names = new Set(base.records.map(nameKey));
  if (ids.size !== 1000) throw new Error('Base registry IDs are not unique');
  for (const row of release.entries) {
    if (!CITY.test(row.cityId) || !COUNTRY.test(row.countryCode) || typeof row.displayName !== 'string' ||
        ids.has(row.cityId) || names.has(nameKey(row)) || row.bookable !== false || row.originEligible !== false ||
        row.destinationEligible !== false || row.prototypeEnabled !== false || row.status !== 'research-only' ||
        !row.providerKeys || Object.keys(row.providerKeys).length ||
        !Number.isFinite(row.latitude) || Math.abs(row.latitude) > 90 ||
        !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180 || !validZone(row.timeZone) ||
        !Number.isSafeInteger(row.minimumRecommendedNights) || row.minimumRecommendedNights < 1 ||
        !Number.isSafeInteger(row.maximumRecommendedNights) || row.maximumRecommendedNights < row.minimumRecommendedNights ||
        (row.requiresGatewayTransfer ? Boolean(row.localAirports?.length) : !row.localAirports?.length) ||
        ![row.localAirports, row.alternativeAirports, row.surfaceGateways].every(list =>
          Array.isArray(list) && list.every(code => AIRPORT.test(code)))) {
      throw new Error('Invalid or non-dormant expansion identity');
    }
    ids.add(row.cityId);
    names.add(nameKey(row));
  }
  const additions = structuredClone(release.entries);
  const byCityId = new Map(additions.map(row => [row.cityId, row]));
  return { base, combined: [...base.records, ...additions], additions, byCityId,
    adjudications: structuredClone(release.adjudications), withheldLodgingCityIds: [...release.withheldLodgingCityIds] };
}

function loadExpansion() {
  bundledRegistry ||= migrateRegistry(fs.readFileSync(rawBase));
  return bundledRegistry;
}

function validateTransfer(offer, { city, airport, direction, boundaryUtc, earliestUtc, partyKey, currency, now }) {
  if (!offer || offer.cityId !== city.cityId || offer.airport !== airport || offer.direction !== direction ||
      offer.partyKey !== partyKey || offer.currency !== currency || offer.status !== 'quoted' ||
      typeof offer.evidenceRef !== 'string' || !offer.evidenceRef.trim() ||
      typeof offer.operator !== 'string' || !offer.operator.trim() ||
      !Number.isSafeInteger(offer.totalMinor) || offer.totalMinor < 0 ||
      offer.includesMandatoryFees !== true || !isoInstant(offer.departureUtc) || !isoInstant(offer.arrivalUtc) ||
      !isoInstant(offer.observedAt) || !isoInstant(offer.expiresAt) || Date.parse(offer.observedAt) > now ||
      Date.parse(offer.expiresAt) <= now || Date.parse(offer.departureUtc) >= Date.parse(offer.arrivalUtc) ||
      !Array.isArray(offer.modes) || !offer.modes.length || !offer.modes.every(mode => MODES.has(mode))) return false;
  const dep = Date.parse(offer.departureUtc), arr = Date.parse(offer.arrivalUtc);
  return dep >= earliestUtc && arr <= boundaryUtc;
}

// A priced connector in each direction must fit its own booked airport and flight instant.
// A self-transfer is explicitly scoped to the visitor base; the quote cannot authorize a different hotel market.
function connectVisitorBase(city, itinerary, offers, { now = Date.now(), inboundBufferMinutes = 120, outboundBufferMinutes = 180 } = {}) {
  if (!city?.requiresGatewayTransfer || !itinerary || !Array.isArray(offers) ||
      !isoInstant(itinerary.arrivalUtc) || !isoInstant(itinerary.returnDepartureUtc) ||
      itinerary.stay?.cityId !== city.cityId || typeof itinerary.stay?.propertyId !== 'string' ||
      !itinerary.stay.propertyId || itinerary.stay.availabilityVerified !== true || !isoInstant(itinerary.stay.checkinDeadlineUtc) ||
      !isoInstant(itinerary.stay.checkoutReadyUtc) || typeof itinerary.partyKey !== 'string' || !itinerary.partyKey ||
      !/^[A-Z]{3}$/.test(itinerary.currency) ||
      ![inboundBufferMinutes, outboundBufferMinutes].every(value => Number.isFinite(value) && value >= 0) ||
      ![itinerary.arrivalAirport, itinerary.returnAirport].every(code => city.surfaceGateways.includes(code))) return null;
  const inboundStart = Date.parse(itinerary.arrivalUtc) + inboundBufferMinutes * 60_000;
  const outboundEnd = Date.parse(itinerary.returnDepartureUtc) - outboundBufferMinutes * 60_000;
  const find = (direction, airport, earliestUtc, boundaryUtc) => offers
    .filter(offer => validateTransfer(offer, { city, airport, direction, earliestUtc, boundaryUtc, now,
      partyKey: itinerary.partyKey, currency: itinerary.currency }))
    .sort((a, b) => a.totalMinor - b.totalMinor || Date.parse(a.arrivalUtc) - Date.parse(b.arrivalUtc))[0];
  const inbound = find('to-visitor-base', itinerary.arrivalAirport, inboundStart, Date.parse(itinerary.stay.checkinDeadlineUtc));
  const outbound = find('to-airport', itinerary.returnAirport, Date.parse(itinerary.stay.checkoutReadyUtc), outboundEnd);
  if (!inbound || !outbound || Date.parse(inbound.arrivalUtc) >= Date.parse(outbound.departureUtc)) return null;
  const totalMinor = inbound.totalMinor + outbound.totalMinor;
  if (!Number.isSafeInteger(totalMinor)) return null;
  return { cityId: city.cityId, propertyId: itinerary.stay.propertyId, currency: itinerary.currency,
    itineraryTransferCostMinor: totalMinor, inbound, outbound, requiresIndependentOfferVerification: true };
}

function validationBatch({ origin, departure, maxAttempts = 1, additions = loadExpansion().additions } = {}) {
  if (!AIRPORT.test(origin || '') || !/^\d{4}-\d{2}-\d{2}$/.test(departure || '') ||
      !Number.isFinite(Date.parse(departure)) || new Date(departure).toISOString().slice(0, 10) !== departure ||
      maxAttempts !== 1) throw new Error('A physical origin and ISO departure date are required. One attempt per validation task.');
  const start = Date.parse(departure);
  const air = additions.filter(row => !row.requiresGatewayTransfer);
  const jobs = new Map();
  const add = (provider, endpoint, key, cityId, inputs, prerequisites = []) => {
    const id = [provider, endpoint, key].join('|');
    if (!jobs.has(id)) jobs.set(id, { id, provider, endpoint, inputs, prerequisites, cityIds: [] });
    if (!jobs.get(id).cityIds.includes(cityId)) jobs.get(id).cityIds.push(cityId);
    return id;
  };
  for (const row of air) {
    const airport = row.localAirports[0];
    if (!airport) continue;
    const airportLookup = add('ignav', 'airport-search', airport, row.cityId, { airport, namespace: 'IATA' });
    const nights = Math.min(row.maximumRecommendedNights, Math.max(row.minimumRecommendedNights, 3));
    const returnDate = new Date(start + nights * DAY).toISOString().slice(0, 10);
    const scope = row.cityId + '|' + row.countryCode;
    const stayLookup = add('nuitee', 'property-scope', scope, row.cityId, {
      cityName: row.displayName, countryCode: row.countryCode, requireExactScope: true
    });
    if (airport === origin) continue;
    const fare = add('ignav', 'round-trip-fare', [origin, airport, departure, returnDate].join('|'), row.cityId,
      { origin, destination: airport, departure, returnDate, adults: 1, currency: 'USD' }, [airportLookup]);
    add('nuitee', 'stay-rates', [scope, departure, returnDate].join('|'), row.cityId,
      { cityId: row.cityId, currency: 'USD', rooms: 1, adults: 1, bindDatesToVerifiedArrival: true }, [stayLookup, fare]);
  }
  const counts = [...jobs.values()].reduce((sum, job) => {
    sum[job.provider] = (sum[job.provider] || 0) + 1;
    return sum;
  }, {});
  return { discoveryOnly: true, approved: false, airCompatibleIdentities: air.length,
    transferEvidenceRequired: additions.length - air.length, requests: jobs.size, providerMaximums: counts,
    referenceIgnavUsdAtStarterRate: Number(((counts.ignav || 0) * 0.002).toFixed(4)),
    actualNuiteeSpendUsd: null, tasks: [...jobs.values()] };
}

function buildPromotedRegistryRow(promotedEntry, expansionEntry) {
  const airport = promotedEntry.airportCode;
  const searchNames = [...new Set([
    promotedEntry.displayName.toLowerCase(),
    `${promotedEntry.displayName}, ${promotedEntry.country}`.toLowerCase(),
    airport.toLowerCase()
  ])];
  return {
    catalogueId: `city:${airport}`,
    canonicalCityName: promotedEntry.displayName,
    normalizedCityName: cleanName(promotedEntry.displayName),
    cityCode: airport,
    providerMetroCode: airport,
    countryCode: promotedEntry.countryCode,
    countryName: promotedEntry.country,
    latitude: promotedEntry.latitude,
    longitude: promotedEntry.longitude,
    timeZone: promotedEntry.timeZone,
    physicalAirportCodes: [airport],
    flightableAirportCodes: [airport],
    flightableAirportCount: 1,
    primaryAirportCode: airport,
    sourceConfidence: 'high',
    eligibilityStatus: 'eligible',
    eligibilityReasons: ['promoted-air-validated-expansion'],
    trusted500Status: false,
    providerSupportStatus: 'ignav-and-nuitee-live-validated',
    metadataCompletenessStatus: 'complete',
    class: 'promoted-expansion-air',
    registryDestinationEligible: true,
    verifiedActivationStatus: 'promoted-air-validated',
    liveRecommendationEligible: true,
    recommendationMode: 'live-verification-required',
    expansionCandidate: true,
    nuiteeMarket: {
      cityName: promotedEntry.nuiteeSearchCity,
      placeId: promotedEntry.evidence.nuiteePlaceId
    },
    unifiedRegistry: {
      cityId: promotedEntry.cityId,
      catalogueId: `city:${airport}`,
      displayName: promotedEntry.displayName,
      country: promotedEntry.country,
      countryCode: promotedEntry.countryCode,
      currency: 'USD',
      latitude: promotedEntry.latitude,
      longitude: promotedEntry.longitude,
      timeZone: promotedEntry.timeZone,
      worldRegion: promotedEntry.worldRegion,
      aliases: [promotedEntry.displayName, airport],
      normalizedSearchNames: searchNames,
      selectionTier: 'gv-di-500-promoted-air',
      selectionScore: 78,
      group: 'GROUP_2',
      groupSubtype: 'validated-air-expansion',
      origin: {
        eligible: false,
        providerLocationCode: airport,
        preferredAirportCode: airport,
        airportCodes: [airport],
        internationalAirportSignal: true,
        gateway: null,
        requiresGatewayTransfer: false
      },
      destination: {
        eligible: true,
        minimumRecommendedNights: expansionEntry.minimumRecommendedNights,
        maximumRecommendedNights: expansionEntry.maximumRecommendedNights,
        activationStatus: 'promoted-air-validated',
        deterministicFallbackEligible: false,
        providerDiscoveredEligible: true,
        requiresGatewayTransfer: false,
        routeNodeType: 'expansion-air',
        regionCluster: promotedEntry.regionCluster,
        readinessScore: 85
      },
      providers: {},
      validation: {
        status: 'live-flight-and-stay-validated',
        promotedExpansion: true,
        ignavAirportConfirmed: true,
        ignavDatedFareVerified: true,
        nuiteeLocalityVerified: true,
        nuiteeFeeAccountedStayVerified: true,
        observedDate: promotedEntry.evidence.observedDate
      }
    }
  };
}

function validatePromotedRelease({ baseBytes, expansionBytes, promoted }) {
  const base = JSON.parse(baseBytes);
  const expRelease = JSON.parse(expansionBytes);
  const loaded = migrateRegistry(baseBytes, expRelease);
  const baseSha = crypto.createHash('sha256').update(baseBytes).digest('hex');
  const expSha = crypto.createHash('sha256').update(expansionBytes).digest('hex');
  if (!promoted || promoted.schema !== PROMOTED_SCHEMA ||
      promoted.registrySha256 !== baseSha || promoted.expansionSha256 !== expSha ||
      !Array.isArray(promoted.entries)) {
    throw new Error('Promoted expansion manifest schema or hash mismatch');
  }
  const canonicalIds = new Set();
  const canonicalNames = new Set();
  const canonicalAirports = new Set();
  for (const r of base.records) {
    canonicalIds.add(r.cityId);
    canonicalNames.add(nameKey(r));
    for (const a of [
      ...(r.origin?.airportCodes || []),
      r.origin?.preferredAirportCode,
      r.origin?.providerLocationCode
    ]) {
      if (AIRPORT.test(a || '')) canonicalAirports.add(a);
    }
  }
  const seenIds = new Set();
  const seenAirports = new Set();
  const rows = [];
  for (const entry of promoted.entries) {
    const expRow = loaded.byCityId.get(entry?.cityId);
    if (!expRow) throw new Error('Promoted city missing from expansion release: ' + entry?.cityId);
    if (expRow.requiresGatewayTransfer === true) throw new Error('Surface-dependent city cannot be promoted: ' + entry.cityId);
    if (expRow.c2Quarantine === true) throw new Error('Identity-held city cannot be promoted: ' + entry.cityId);
    const airport = entry.airportCode;
    if (!AIRPORT.test(airport || '') || !expRow.localAirports.includes(airport)) {
      throw new Error('Promoted airport mismatch: ' + entry.cityId);
    }
    if (entry.countryCode !== expRow.countryCode || entry.displayName !== expRow.displayName ||
        entry.latitude !== expRow.latitude || entry.longitude !== expRow.longitude ||
        entry.timeZone !== expRow.timeZone) {
      throw new Error('Promoted identity drift: ' + entry.cityId);
    }
    if (canonicalIds.has(entry.cityId) || canonicalNames.has(nameKey(entry)) || canonicalAirports.has(airport)) {
      throw new Error('Promoted city conflicts with canonical registry identity or airport: ' + entry.cityId);
    }
    if (seenIds.has(entry.cityId) || seenAirports.has(airport)) {
      throw new Error('Duplicate promoted city or airport: ' + entry.cityId);
    }
    const ev = entry.evidence;
    if (!ev || ev.ignavAirportConfirmed !== true || ev.ignavDatedFareVerified !== true ||
        ev.nuiteeLocalityVerified !== true || typeof ev.nuiteePlaceId !== 'string' || !ev.nuiteePlaceId.trim() ||
        ev.nuiteeFeeAccountedStayVerified !== true || ev.nuiteeCurrency !== 'USD' ||
        !Number.isFinite(ev.nuiteeLowestPayableStayUsd) || ev.nuiteeLowestPayableStayUsd <= 0 ||
        typeof entry.nuiteeSearchCity !== 'string' || !entry.nuiteeSearchCity.trim()) {
      throw new Error('Promoted city lacks positive live Ignav and Nuitée verification evidence: ' + entry.cityId);
    }
    seenIds.add(entry.cityId);
    seenAirports.add(airport);
    rows.push(buildPromotedRegistryRow(entry, expRow));
  }
  return {
    schema: promoted.schema,
    release: promoted.release,
    promotedCount: rows.length,
    excludedValidated: structuredClone(promoted.excludedValidated || []),
    rows
  };
}

function loadPromotedDestinations({ env = process.env, promoted = null, force = false } = {}) {
  if (!force && promotedExpansionMode(env) !== 'on') {
    return { active: false, promotedCount: 0, rows: [] };
  }
  if (!promoted) {
    bundledPromoted ||= validatePromotedRelease({
      baseBytes: fs.readFileSync(rawBase),
      expansionBytes: fs.readFileSync(rawExpansion),
      promoted: JSON.parse(fs.readFileSync(rawPromoted, 'utf8'))
    });
    return { active: true, ...bundledPromoted };
  }
  const validated = validatePromotedRelease({
    baseBytes: fs.readFileSync(rawBase),
    expansionBytes: fs.readFileSync(rawExpansion),
    promoted
  });
  return { active: true, ...validated };
}

module.exports = {
  PROMOTED_SCHEMA,
  migrateRegistry,
  loadExpansion,
  promotedExpansionMode,
  validatePromotedRelease,
  loadPromotedDestinations,
  buildPromotedRegistryRow,
  connectVisitorBase,
  validationBatch
};
