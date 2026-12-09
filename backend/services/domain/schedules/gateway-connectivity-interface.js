'use strict';

// GV-V56 Dynamic Group 1 Gateway & Group 2 Onward Destination Discovery Interface
//
// Strictly additive, default-off (GATEWAY_DISCOVERY_V56=off) interface layer combining:
//   1. Date-matched derived AeroDataBox schedule intelligence (gv-schedule-route-stats-v1,
//      zero raw flight rows, strict monthStats[travelMonth] period matching, finite future expiresAt).
//   2. A pluggable destination-intelligence catalogue adapter supporting BOTH the existing GlobeVoy
//      destination registry AND the upcoming research-curated 500-city destination intelligence catalogue.
//
// Standing invariants:
//   - ZERO hardcoded city pairs or triples.
//   - Missing, expired, or out-of-period schedule evidence is strictly 'unknown' (neutral, never
//     treated as unavailable).
//   - High flight frequency NEVER implies low price (impliesLowPrice: false everywhere). Live Ignav +
//     Nuitée verification and calibrated priors always govern affordability.

const { validateDerivedDataset, indexStats } = require('./schedule-intelligence');

const CATALOGUE_SCHEMA = 'gv-destination-intelligence-catalogue-v1';
const GATEWAY_MODES = new Set(['off', 'shadow', 'on']);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const AIRPORT_RE = /^[A-Z]{3}$/;
const EARTH_RADIUS_KM = 6371;

const MONTH_NAME_TO_NUM = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
});

function gatewayDiscoveryMode(env = process.env) {
  const mode = String(env?.GATEWAY_DISCOVERY_V56 || '').trim().toLowerCase();
  return GATEWAY_MODES.has(mode) ? mode : 'off';
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineKm(a, b) {
  if (!a || !b) return null;
  const lat1 = Number(a.lat), lng1 = Number(a.lng);
  const lat2 = Number(b.lat), lng2 = Number(b.lng);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h))));
}

function parseSeasonRange(seasonStr) {
  const out = {};
  const text = String(seasonStr || '').trim().toLowerCase();
  if (!text) return out;
  const m = text.match(/^([a-z]{3})\s*[-–]\s*([a-z]{3})$/);
  if (!m) return out;
  const start = MONTH_NAME_TO_NUM[m[1]];
  const end = MONTH_NAME_TO_NUM[m[2]];
  if (!start || !end) return out;
  let cur = start;
  for (let i = 0; i < 12; i++) {
    out[String(cur).padStart(2, '0')] = 1.0;
    if (cur === end) break;
    cur = cur === 12 ? 1 : cur + 1;
  }
  return out;
}

function normalizeTokenList(values) {
  const list = Array.isArray(values) ? values : (typeof values === 'string' ? values.split(/[,/|]+/) : []);
  return [...new Set(list.map(v => String(v || '').trim().toLowerCase()).filter(Boolean))];
}

function normalizeGroundLink(link) {
  if (!link || typeof link !== 'object') return null;
  const toCityId = link.toCityId ? String(link.toCityId).trim().toLowerCase() : null;
  const toAirport = AIRPORT_RE.test(String(link.toAirport || '').trim().toUpperCase())
    ? String(link.toAirport).trim().toUpperCase()
    : null;
  if (!toCityId && !toAirport) return null;
  const durationMin = Number(link.durationMin);
  return {
    toCityId,
    toAirport,
    mode: String(link.mode || 'rail').trim().toLowerCase(),
    durationMin: Number.isFinite(durationMin) && durationMin > 0 ? Math.round(durationMin) : null,
    dailyFrequency: Number.isFinite(Number(link.dailyFrequency)) ? Number(link.dailyFrequency) : null
  };
}

function normalizeCatalogueEntry(raw, keyHint = null) {
  if (!raw || typeof raw !== 'object') return null;
  const originObj = raw.origin && typeof raw.origin === 'object' ? raw.origin : null;
  const destObj = raw.destination && typeof raw.destination === 'object' ? raw.destination : null;
  const tpObj = raw.providers?.travelpayouts && typeof raw.providers.travelpayouts === 'object' ? raw.providers.travelpayouts : null;

  const primaryAirport = String(
    raw.primaryAirportCode ||
    raw.airportCode ||
    raw.code ||
    originObj?.preferredAirportCode ||
    tpObj?.preferredAirportCode ||
    tpObj?.locationCode ||
    originObj?.providerLocationCode ||
    (AIRPORT_RE.test(String(keyHint || '').toUpperCase()) ? keyHint : '')
  ).trim().toUpperCase();

  const airportCodes = [...new Set([
    ...(AIRPORT_RE.test(primaryAirport) ? [primaryAirport] : []),
    ...(Array.isArray(raw.airportCodes) ? raw.airportCodes : []),
    ...(Array.isArray(raw.flightableAirportCodes) ? raw.flightableAirportCodes : []),
    ...(Array.isArray(raw.travelpayoutsAirportCodes) ? raw.travelpayoutsAirportCodes : []),
    ...(Array.isArray(originObj?.airportCodes) ? originObj.airportCodes : []),
    ...(Array.isArray(tpObj?.airportCodes) ? tpObj.airportCodes : [])
  ].map(c => String(c || '').trim().toUpperCase()).filter(c => AIRPORT_RE.test(c)))];

  const cityId = String(raw.cityId || raw.globevoyCityId || primaryAirport || keyHint || '').trim().toLowerCase();
  if (!cityId) return null;

  const themes = normalizeTokenList([
    ...(Array.isArray(raw.themes) ? raw.themes : []),
    ...(Array.isArray(raw.vibes) ? raw.vibes : []),
    ...(Array.isArray(raw.interests) ? raw.interests : []),
    ...(raw.theme ? [raw.theme] : [])
  ]);

  const seasonalScores = {};
  if (raw.seasonalScores && typeof raw.seasonalScores === 'object') {
    for (const [k, v] of Object.entries(raw.seasonalScores)) {
      const mKey = /^\d{1,2}$/.test(k) ? String(Number(k)).padStart(2, '0') : null;
      const score = Number(v);
      if (mKey && Number(mKey) >= 1 && Number(mKey) <= 12 && Number.isFinite(score)) {
        seasonalScores[mKey] = Math.max(0, Math.min(1, score));
      }
    }
  } else if (raw.season) {
    Object.assign(seasonalScores, parseSeasonRange(raw.season));
  }

  const rawMinStay = raw.minStayNights ?? destObj?.minimumRecommendedNights;
  const rawMaxStay = raw.idealStayNights ?? destObj?.maximumRecommendedNights;
  const minStayNights = Number.isFinite(Number(rawMinStay)) && Number(rawMinStay) >= 1
    ? Math.round(Number(rawMinStay))
    : 2;
  const idealStayNights = Number.isFinite(Number(rawMaxStay)) && Number(rawMaxStay) >= minStayNights
    ? Math.round(Number(rawMaxStay))
    : Math.max(minStayNights, 4);

  const latVal = raw.lat ?? raw.latitude;
  const lngVal = raw.lng ?? raw.longitude;

  return {
    cityId,
    catalogueId: raw.catalogueId || null,
    code: AIRPORT_RE.test(primaryAirport) ? primaryAirport : (airportCodes[0] || null),
    airportCodes,
    city: String(raw.city || raw.displayName || raw.canonicalCityName || raw.name || cityId).trim(),
    country: raw.country ? String(raw.country).trim() : null,
    countryCode: raw.countryCode ? String(raw.countryCode).trim().toUpperCase() : null,
    region: raw.region
      ? String(raw.region).trim().toLowerCase()
      : (destObj?.regionCluster || raw.worldRegion)
        ? String(destObj?.regionCluster || raw.worldRegion).trim().toLowerCase()
        : null,
    timeZone: raw.timeZone || null,
    lat: Number.isFinite(Number(latVal)) ? Number(latVal) : null,
    lng: Number.isFinite(Number(lngVal)) ? Number(lngVal) : null,
    destinationEligible: destObj ? destObj.eligible !== false : raw.destinationEligible !== false,
    registryGroup: raw.group || null,
    registrySubtype: raw.groupSubtype || destObj?.routeNodeType || null,
    requiresGatewayTransfer: Boolean(originObj?.requiresGatewayTransfer || raw.requiresGatewayTransfer),
    selectionTier: raw.selectionTier || null,
    themes,
    seasonalScores,
    minStayNights,
    idealStayNights,
    qualityTier: raw.qualityTier ? String(raw.qualityTier).trim().toLowerCase() : 'standard',
    groundLinks: (Array.isArray(raw.groundLinks) ? raw.groundLinks : []).map(normalizeGroundLink).filter(Boolean)
  };
}

function extractRawEntries(source) {
  if (!source) return [];
  if (Array.isArray(source)) return source.map(r => [null, r]);
  if (Array.isArray(source.cities)) return source.cities.map(r => [null, r]);
  if (Array.isArray(source.records)) return source.records.map(r => [null, r]);
  if (Array.isArray(source.destinations)) return source.destinations.map(r => [null, r]);
  if (source.DESTINATIONS && typeof source.DESTINATIONS === 'object') return Object.entries(source.DESTINATIONS);
  if (typeof source === 'object') return Object.entries(source);
  return [];
}

// GV-V56.1-R1: Overlay enrichment NEVER mutates canonical registry identities, provider airport
// mappings, coordinates, country/region, gateway-transfer flags, or eligibility. Only optional
// descriptive intelligence (themes, seasonalScores, groundLinks, qualityTier) may be enriched.
function mergeCatalogueEntry(base, enrichment) {
  if (!enrichment) return base;
  return {
    ...base,
    themes: [...new Set([...base.themes, ...enrichment.themes])],
    seasonalScores: Object.keys(base.seasonalScores).length ? base.seasonalScores : enrichment.seasonalScores,
    groundLinks: base.groundLinks.length ? base.groundLinks : enrichment.groundLinks,
    qualityTier: base.qualityTier === 'standard' && enrichment.qualityTier && enrichment.qualityTier !== 'standard'
      ? enrichment.qualityTier
      : base.qualityTier
  };
}

function normName(v) {
  return String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function enrichmentMatchesCandidate(enrich, candidate) {
  if (!enrich || !candidate) return false;
  if (enrich.countryCode && candidate.countryCode && enrich.countryCode !== candidate.countryCode) return false;
  if (enrich.country && candidate.country && normName(enrich.country) !== normName(candidate.country)) return false;
  if (enrich.city && candidate.city && enrich.city.toLowerCase() !== enrich.cityId && normName(enrich.city) !== normName(candidate.city)) {
    return false;
  }
  return true;
}

/**
 * Pluggable adapter over:
 *   1. GlobeVoy's unified 1,000-city registry (unified-city-registry-1000-668b.json, `records[]`),
 *   2. The upcoming research-curated 500-city destination intelligence catalogue (`cities[]`),
 *   3. Legacy destination-meta.js (`DESTINATIONS`), optionally passed as `enrichmentSource` to attach
 *      themes/seasonality without altering canonical identities, airport ownership, or eligibility.
 */
function createDestinationCatalogueAdapter(source = null, { enrichmentSource = null } = {}) {
  const records = [];
  const byCityId = new Map();
  const byAirport = new Map();
  const byAirportAll = new Map();

  for (const [keyHint, raw] of extractRawEntries(source)) {
    const entry = normalizeCatalogueEntry(raw, keyHint);
    if (!entry) continue;
    if (!byCityId.has(entry.cityId)) {
      records.push(entry);
      byCityId.set(entry.cityId, entry);
    }
    for (const code of entry.airportCodes) {
      if (!byAirportAll.has(code)) byAirportAll.set(code, []);
      const list = byAirportAll.get(code);
      if (!list.some(item => item.cityId === entry.cityId)) list.push(entry);

      const prev = byAirport.get(code);
      const entryIsPrimaryDirect = code === entry.code && !entry.requiresGatewayTransfer;
      const prevIsPrimaryDirect = prev ? (code === prev.code && !prev.requiresGatewayTransfer) : false;
      if (!prev || (entryIsPrimaryDirect && !prevIsPrimaryDirect)) {
        byAirport.set(code, entry);
      }
    }
  }

  // Optional non-restrictive metadata overlay: preserves all canonical identities, provider airport
  // mappings, shared-airport hub precedence, and registry eligibility.
  if (enrichmentSource) {
    for (const [keyHint, raw] of extractRawEntries(enrichmentSource)) {
      const enrich = normalizeCatalogueEntry(raw, keyHint);
      if (!enrich) continue;
      let existing = byCityId.get(enrich.cityId) || null;
      if (!existing && enrich.airportCodes.length) {
        const candidates = [];
        const seenIds = new Set();
        for (const c of enrich.airportCodes) {
          for (const cand of (byAirportAll.get(c) || [])) {
            if (!seenIds.has(cand.cityId)) { seenIds.add(cand.cityId); candidates.push(cand); }
          }
        }
        const compatible = candidates.filter(cand => enrichmentMatchesCandidate(enrich, cand));
        if (compatible.length === 1) {
          existing = compatible[0];
        } else if (compatible.length > 1) {
          // Prefer exact city-name match on shared airports; never blindly attach satellite data to hub or vice versa
          existing = compatible.find(cand => enrich.city && normName(cand.city) === normName(enrich.city)) || null;
        }
      }
      if (existing) {
        const merged = mergeCatalogueEntry(existing, enrich);
        const idx = records.indexOf(existing);
        if (idx >= 0) records[idx] = merged;
        byCityId.set(merged.cityId, merged);
        // Update shared-airport lists in place and ONLY update byAirport for airports this city already owns
        for (const code of existing.airportCodes) {
          const list = byAirportAll.get(code);
          if (list) {
            const pos = list.findIndex(item => item.cityId === merged.cityId);
            if (pos >= 0) list[pos] = merged;
          }
          if (byAirport.get(code)?.cityId === merged.cityId) {
            byAirport.set(code, merged);
          }
        }
      }
    }
  }

  return {
    schema: source?.schema || CATALOGUE_SCHEMA,
    version: source?.version || null,
    size: records.length,
    list: () => records,
    getByCityId: cityId => byCityId.get(String(cityId || '').trim().toLowerCase()) || null,
    getByAirport: code => byAirport.get(String(code || '').trim().toUpperCase()) || null,
    getAllByAirport: code => [...(byAirportAll.get(String(code || '').trim().toUpperCase()) || [])],
    matchInterests(record, interests = []) {
      const wanted = normalizeTokenList(interests);
      if (!wanted.length) return { score: 0.5, matched: [], neutral: true };
      const have = new Set(record?.themes || []);
      const matched = wanted.filter(w => have.has(w));
      return {
        score: Number((matched.length / wanted.length).toFixed(4)),
        matched,
        neutral: false
      };
    },
    seasonSuitability(record, travelMonth) {
      const m = MONTH_RE.test(String(travelMonth || '')) ? String(travelMonth).slice(5, 7) : null;
      if (!m || !record?.seasonalScores || Object.keys(record.seasonalScores).length === 0) {
        return { score: 0.5, known: false };
      }
      if (Object.prototype.hasOwnProperty.call(record.seasonalScores, m)) {
        return { score: record.seasonalScores[m], known: true };
      }
      return { score: 0.35, known: true };
    },
    groundConnectionsFrom(codeOrCityId) {
      const rec = byAirport.get(String(codeOrCityId || '').trim().toUpperCase()) ||
        byCityId.get(String(codeOrCityId || '').trim().toLowerCase());
      return rec ? rec.groundLinks : [];
    }
  };
}

function resolveValidatedScheduleIndex(scheduleInput, now) {
  if (!scheduleInput) return null;
  // Accept either a raw derived dataset (gv-schedule-route-stats-v1) or an already indexed object
  if (scheduleInput.schema === 'gv-schedule-route-stats-v1') {
    const check = validateDerivedDataset(scheduleInput, { now, requirePeriodStats: true });
    if (!check.ok) return null;
    const idx = indexStats(scheduleInput);
    return idx.valid ? idx : null;
  }
  if (scheduleInput.valid === true && scheduleInput.routes instanceof Map && scheduleInput.coverage instanceof Map) {
    const expMs = typeof scheduleInput.expiresAt === 'number' ? scheduleInput.expiresAt : Date.parse(scheduleInput.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= now) return null;
    return scheduleInput;
  }
  return null;
}

function monthEntryForRoute(route, travelMonth) {
  if (!route || !MONTH_RE.test(String(travelMonth || ''))) return null;
  const m = Array.isArray(route.months) ? route.months.find(x => x.month === travelMonth) : null;
  const stats = route.monthStats?.[travelMonth] || null;
  if (!m || m.coveredDays < 7 || !stats || !stats.fullWeekCovered) return null;
  return { monthSummary: m, monthStats: stats };
}

function frequencyWeight(freq) {
  if (freq === 'daily') return 0.35;
  if (freq === 'frequent') return 0.22;
  if (freq === 'infrequent') return 0.08;
  return 0;
}

/**
 * Dynamically classify Group 1 gateways from date-matched derived AeroDataBox schedule evidence
 * and the pluggable destination catalogue. Zero hardcoded airport pairs.
 */
function classifyGroup1Gateways({
  originCode,
  travelMonth,
  scheduleIndex,
  catalogueAdapter = createDestinationCatalogueAdapter(),
  now = Date.now(),
  minDistanceKm = 800,
  maxResults = 25
} = {}) {
  const origin = String(originCode || '').trim().toUpperCase();
  const monthValid = MONTH_RE.test(String(travelMonth || ''));
  const idx = resolveValidatedScheduleIndex(scheduleIndex, now);

  if (!AIRPORT_RE.test(origin) || !monthValid || !idx) {
    return {
      originCode: origin || null,
      travelMonth: monthValid ? travelMonth : null,
      evidenceStatus: 'unknown',
      impliesLowPrice: false,
      gateways: []
    };
  }

  const originCov = idx.coverage.get(origin);
  const originMonthDays = originCov ? originCov.days.filter(d => d.startsWith(travelMonth)) : [];
  if (originMonthDays.length < 7) {
    return {
      originCode: origin,
      travelMonth,
      evidenceStatus: 'unknown',
      impliesLowPrice: false,
      gateways: []
    };
  }

  // Pre-compute onward direct connectivity per departure airport strictly within travelMonth
  const onwardByAirport = new Map();
  for (const route of idx.routes.values()) {
    const period = monthEntryForRoute(route, travelMonth);
    if (!period || period.monthSummary.daysWithService <= 0) continue;
    if (period.monthStats.frequency !== 'daily' && period.monthStats.frequency !== 'frequent') continue;
    if (!onwardByAirport.has(route.from)) onwardByAirport.set(route.from, new Set());
    onwardByAirport.get(route.from).add(route.to);
  }

  const originRecord = catalogueAdapter.getByAirport(origin);
  const gateways = [];

  for (const route of idx.routes.values()) {
    if (route.from !== origin) continue;
    const period = monthEntryForRoute(route, travelMonth);
    if (!period || period.monthSummary.daysWithService <= 0) continue;

    const { monthSummary, monthStats } = period;
    const destRecord = catalogueAdapter.getByAirport(route.to);
    const distanceKm = haversineKm(originRecord, destRecord);
    const isLongHaulCandidate = distanceKm == null ? true : distanceKm >= minDistanceKm;
    const onwardDirectSet = onwardByAirport.get(route.to);
    const onwardDirectCount = onwardDirectSet ? [...onwardDirectSet].filter(c => c !== origin).length : 0;
    const onwardGroundCount = catalogueAdapter.groundConnectionsFrom(route.to).length;

    const freqScore = frequencyWeight(monthStats.frequency);
    const operatorsCount = Number.isFinite(monthStats.operatorsCount) ? monthStats.operatorsCount : 0;
    const competitionScore = operatorsCount >= 3 ? 0.20 : operatorsCount === 2 ? 0.14 : operatorsCount === 1 ? 0.05 : 0;
    const connectivityScore = Math.min(0.25, onwardDirectCount * 0.015 + onwardGroundCount * 0.04);
    const rangeScore = isLongHaulCandidate ? 0.15 : 0.04;
    const blockPenalty = Number.isFinite(monthStats.minDurationMin) && monthStats.minDurationMin > 16 * 60 ? -0.15 : 0;
    const gatewayScore = Number(Math.max(0, Math.min(1, freqScore + competitionScore + connectivityScore + rangeScore + blockPenalty)).toFixed(4));

    gateways.push({
      gatewayCode: route.to,
      cityId: destRecord?.cityId || null,
      city: destRecord?.city || null,
      country: destRecord?.country || null,
      countryCode: destRecord?.countryCode || null,
      travelMonth,
      evidenceStatus: 'date-matched',
      impliesLowPrice: false,
      isLongHaulCandidate,
      distanceKm,
      frequency: monthStats.frequency,
      daysWithService: monthSummary.daysWithService,
      operationsInMonthWeek: monthSummary.operations,
      operatorsCount,
      multiCarrier: operatorsCount >= 2,
      minDurationMin: monthStats.minDurationMin ?? null,
      minArrivalDayOffset: monthStats.minArrivalDayOffset ?? null,
      maxArrivalDayOffset: monthStats.maxArrivalDayOffset ?? null,
      onwardDirectCount,
      onwardGroundCount,
      gatewayScore
    });
  }

  gateways.sort((a, b) => {
    if (b.gatewayScore !== a.gatewayScore) return b.gatewayScore - a.gatewayScore;
    if (b.operationsInMonthWeek !== a.operationsInMonthWeek) return b.operationsInMonthWeek - a.operationsInMonthWeek;
    return a.gatewayCode.localeCompare(b.gatewayCode);
  });

  return {
    originCode: origin,
    travelMonth,
    evidenceStatus: 'date-matched',
    impliesLowPrice: false,
    gateways: gateways.slice(0, Math.max(1, maxResults))
  };
}

/**
 * Dynamically discover onward Group 2 destinations from a Group 1 gateway using:
 *   - date-matched onward direct flight schedules (if observed for travelMonth),
 *   - structured ground/rail links from the destination intelligence catalogue,
 *   - neutral catalogue fallback (scheduleEvidence: 'unknown') when gateway schedules are unobserved,
 *   - customer interest/vibe overlap & seasonal suitability.
 * Zero hardcoded city pairs or triples.
 */
function discoverGroup2Destinations({
  gatewayCode,
  originCode = null,
  travelMonth,
  interests = [],
  scheduleIndex = null,
  catalogueAdapter = createDestinationCatalogueAdapter(),
  now = Date.now(),
  maxDirectDurationMin = 240,
  maxGroundMinutes = 300,
  maxProximityKm = 1200,
  maxResults = 20
} = {}) {
  const gateway = String(gatewayCode || '').trim().toUpperCase();
  const origin = String(originCode || '').trim().toUpperCase();
  const monthValid = MONTH_RE.test(String(travelMonth || ''));
  const idx = resolveValidatedScheduleIndex(scheduleIndex, now);
  const gatewayRecord = catalogueAdapter.getByAirport(gateway);
  const originRecord = origin ? catalogueAdapter.getByAirport(origin) : null;
  const originToGatewayKm = haversineKm(originRecord, gatewayRecord);

  const gatewayCov = idx && monthValid ? idx.coverage.get(gateway) : null;
  const gatewayHasMonthCoverage = Boolean(gatewayCov && gatewayCov.days.filter(d => d.startsWith(travelMonth)).length >= 7);

  const byKey = new Map();

  // 1. Date-matched onward flight schedules from gateway -> X
  if (idx && monthValid && gatewayHasMonthCoverage) {
    for (const route of idx.routes.values()) {
      if (route.from !== gateway || route.to === gateway || route.to === origin) continue;
      const period = monthEntryForRoute(route, travelMonth);
      if (!period || period.monthSummary.daysWithService <= 0) continue;
      const { monthSummary, monthStats } = period;
      if (Number.isFinite(monthStats.minDurationMin) && monthStats.minDurationMin > maxDirectDurationMin) continue;

      const destRecord = catalogueAdapter.getByAirport(route.to);
      const returnRoute = origin ? idx.routes.get(`${route.to}>${origin}`) : null;
      const returnPeriod = returnRoute ? monthEntryForRoute(returnRoute, travelMonth) : null;

      byKey.set(route.to, {
        destinationCode: route.to,
        cityId: destRecord?.cityId || null,
        city: destRecord?.city || null,
        country: destRecord?.country || null,
        destRecord,
        transportMode: 'direct-flight',
        scheduleEvidence: 'date-matched',
        frequency: monthStats.frequency,
        daysWithService: monthSummary.daysWithService,
        operatorsCount: Number.isFinite(monthStats.operatorsCount) ? monthStats.operatorsCount : 0,
        durationMin: monthStats.minDurationMin ?? null,
        returnDirectObserved: Boolean(returnPeriod && returnPeriod.monthSummary.daysWithService > 0)
      });
    }
  }

  // 2. Ground / rail links from catalogue (additive alongside direct flights)
  for (const link of catalogueAdapter.groundConnectionsFrom(gateway)) {
    if (link.durationMin != null && link.durationMin > maxGroundMinutes) continue;
    const destRecord = (link.toCityId && catalogueAdapter.getByCityId(link.toCityId)) ||
      (link.toAirport && catalogueAdapter.getByAirport(link.toAirport)) || null;
    const code = destRecord?.code || link.toAirport || null;
    if (!code || code === gateway || code === origin) continue;
    const existing = byKey.get(code);
    if (existing) {
      existing.groundLink = link;
    } else {
      byKey.set(code, {
        destinationCode: code,
        cityId: destRecord?.cityId || link.toCityId || null,
        city: destRecord?.city || null,
        country: destRecord?.country || null,
        destRecord,
        transportMode: link.mode || 'rail',
        scheduleEvidence: gatewayHasMonthCoverage ? 'ground-catalogue' : 'unknown',
        frequency: link.dailyFrequency >= 4 ? 'daily' : link.dailyFrequency >= 1 ? 'frequent' : null,
        daysWithService: null,
        operatorsCount: null,
        durationMin: link.durationMin,
        groundLink: link,
        returnDirectObserved: false
      });
    }
  }

  // 3. Neutral fallback when gateway schedule is unobserved in travelMonth: never treat unknown as unavailable
  if (!gatewayHasMonthCoverage && gatewayRecord) {
    for (const rec of catalogueAdapter.list()) {
      if (!rec.code || rec.code === gateway || rec.code === origin || byKey.has(rec.code)) continue;
      const dist = haversineKm(gatewayRecord, rec);
      if (dist != null && dist > maxProximityKm) continue;
      byKey.set(rec.code, {
        destinationCode: rec.code,
        cityId: rec.cityId,
        city: rec.city,
        country: rec.country,
        destRecord: rec,
        transportMode: 'catalogue-unobserved-schedule',
        scheduleEvidence: 'unknown',
        frequency: null,
        daysWithService: null,
        operatorsCount: null,
        durationMin: null,
        returnDirectObserved: false
      });
    }
  }

  const destinations = [];
  for (const item of byKey.values()) {
    const destRec = item.destRecord;
    const distFromGatewayKm = haversineKm(gatewayRecord, destRec);
    const distFromOriginKm = haversineKm(originRecord, destRec);
    // Avoid severe backtracking when long-haul coordinates are known
    const severeBacktrack = Number.isFinite(originToGatewayKm) &&
      originToGatewayKm >= 2500 &&
      Number.isFinite(distFromOriginKm) &&
      Number.isFinite(distFromGatewayKm) &&
      distFromOriginKm < originToGatewayKm * 0.55 &&
      distFromGatewayKm > 1500;
    if (severeBacktrack) continue;

    const interestMatch = catalogueAdapter.matchInterests(destRec, interests);
    const seasonMatch = catalogueAdapter.seasonSuitability(destRec, travelMonth);
    const transportScore = item.scheduleEvidence === 'date-matched'
      ? frequencyWeight(item.frequency) + ((item.operatorsCount || 0) >= 2 ? 0.12 : 0) + (item.groundLink ? 0.08 : 0)
      : item.groundLink
        ? 0.25
        : 0.15; // neutral baseline when schedule evidence is unknown
    const returnBonus = item.returnDirectObserved ? 0.10 : 0;
    const score = Number(Math.max(0, Math.min(1,
      interestMatch.score * 0.40 +
      seasonMatch.score * 0.20 +
      transportScore +
      returnBonus
    )).toFixed(4));

    destinations.push({
      destinationCode: item.destinationCode,
      cityId: item.cityId,
      city: item.city,
      country: item.country,
      countryCode: destRec?.countryCode || null,
      gatewayCode: gateway,
      travelMonth: monthValid ? travelMonth : null,
      transportMode: item.transportMode,
      scheduleEvidence: item.scheduleEvidence,
      impliesLowPrice: false,
      frequency: item.frequency,
      daysWithService: item.daysWithService,
      operatorsCount: item.operatorsCount,
      durationMin: item.durationMin,
      distanceFromGatewayKm: distFromGatewayKm,
      returnDirectObserved: item.returnDirectObserved,
      interestScore: interestMatch.score,
      matchedInterests: interestMatch.matched,
      seasonScore: seasonMatch.score,
      minStayNights: destRec?.minStayNights ?? 2,
      group2Score: score
    });
  }

  destinations.sort((a, b) => {
    if (b.group2Score !== a.group2Score) return b.group2Score - a.group2Score;
    return a.destinationCode.localeCompare(b.destinationCode);
  });

  return {
    gatewayCode: gateway || null,
    originCode: origin || null,
    travelMonth: monthValid ? travelMonth : null,
    scheduleEvidenceStatus: gatewayHasMonthCoverage ? 'date-matched' : 'unknown',
    impliesLowPrice: false,
    destinations: destinations.slice(0, Math.max(1, maxResults))
  };
}

module.exports = {
  CATALOGUE_SCHEMA,
  gatewayDiscoveryMode,
  createDestinationCatalogueAdapter,
  classifyGroup1Gateways,
  discoverGroup2Destinations,
  _internal: { haversineKm, parseSeasonRange, normalizeCatalogueEntry }
};
