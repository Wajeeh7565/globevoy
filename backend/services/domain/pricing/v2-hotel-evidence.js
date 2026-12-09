'use strict';
// GV-QUALITY-V55-R2: Evidence-aware runtime hotel prior adapter for Planner V2.
//
// Reuses the DynamoDB hotel evidence that generated-tour.js already loads on every search
// (zero extra DynamoDB reads, zero extra latency, zero paid provider calls):
//   1. `priceIndex` (PI#city/* in globevoy-fare-map: 467 city summaries with goodHotelMedianUsd,
//      medianUsd, byStars {"2","3","4","5"}, levelRatio, and optional daily/stay seasonality).
//   2. `hotelRatios` (MEM#hotel/ratios in globevoy-fare-map: rolling live/model ratios across 165+ cities).
//   3. Per-night calendar/holiday volatility (Dec 18 – Jan 4 winter holiday peak evaluated per night,
//      summer Europe, winter-sun Caribbean/MX) + optional Ignav calendar flightSeasonality proxy.
//
// R2 hard guarantees:
//   - Enforces PI#city TTL/age (35 d) and MEM#hotel age (60 d) at USE TIME inside prior(), even if a
//     caller passed warm-cached or failed-refresh maps.
//   - Computes regional PI medians strictly from unexpired entries at use time and falls back cleanly
//     to basePrior regional constants when evidence is expired or absent.
//   - Anchors standard tier on byStars['3'] (or 0.85 * goodHotelMedianUsd when absent) without adding
//     a redundant +5% markup on top of V2's lognormal chance constraint, avoiding excessive conservatism
//     that previously shortened affordable vacations by 1–2.5 nights.
//   - Records explicit occupancy, currency, source, freshness age, holidayNights, and tax assumptions.

const { TIERS, _internal: hpInternal } = require('./hotel-prior');
const hotelMemory = require('../live-fares/hotel-price-memory');

const Z90 = 1.2815515655446004;
const DAY_MS = 86400e3;
const PI_MAX_AGE_MS = 35 * DAY_MS;
const MEM_MAX_AGE_MS = 60 * DAY_MS;
const ADAPTIVE_PRIOR_WEIGHT = 3; // Empirical Bayes weight: w = n / (n + 3)
const MAX_MEM_N = 5;

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function medianOf(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function timestamp(value) {
  return typeof value === 'number' ? value : Date.parse(value);
}

function evidenceExpiry(from, maxAge, now) {
  if (from == null) return Infinity;
  const at = timestamp(from);
  return Number.isFinite(at) && at <= now ? at + maxAge : -Infinity;
}

function piExpiry(pi, now) {
  return Math.min(pi.ttlMs ?? Infinity, pi.expiresAt == null ? Infinity : timestamp(pi.expiresAt),
    evidenceExpiry(pi.collectedAt, PI_MAX_AGE_MS, now));
}

function isPiFresh(pi, now) {
  return Boolean(pi && typeof pi === 'object' && piExpiry(pi, now) > now);
}

function isMemFresh(mem, now) {
  return Boolean(mem && typeof mem === 'object' && Number(mem.ratio) > 0 &&
    evidenceExpiry(mem.at, MEM_MAX_AGE_MS, now) > now);
}

function buildRegionPriceIndexMedians(priceIndex, now = Date.now()) {
  if (!priceIndex || !(priceIndex instanceof Map) || !priceIndex.size) return null;
  const byFamily = new Map();
  const all = [];
  for (const s of priceIndex.values()) {
    if (!isPiFresh(s, now)) continue;
    const r = Number(s?.levelRatio);
    if (!Number.isFinite(r) || r <= 0) continue;
    all.push(r);
    const fam = String(s.regionFamily || 'other').toLowerCase();
    if (!byFamily.has(fam)) byFamily.set(fam, []);
    byFamily.get(fam).push(r);
  }
  if (all.length < 20) return null;
  const out = new Map();
  for (const [fam, list] of byFamily) {
    if (list.length >= 3) out.set(fam, medianOf(list));
  }
  out.set('__global', medianOf(all));
  return out;
}

function tierAnchoredPriceIndexRatio(pi, baseUsd, tier) {
  const byStars = pi?.byStars || null;
  const goodMed = Number(pi?.goodHotelMedianUsd);
  const rawLevel = Number(pi?.levelRatio);
  const fallbackRatio = Number.isFinite(rawLevel) && rawLevel > 0
    ? rawLevel
    : (Number.isFinite(goodMed) && goodMed > 0 && baseUsd > 0 ? goodMed / baseUsd : null);
  if (fallbackRatio == null) return null;
  if (!byStars || !(baseUsd > 0)) {
    // Without per-star breakdown, goodHotelMedianUsd includes 4-star inventory (~15-35% above cheapest bookable 3-star).
    const stdScale = tier === 'standard' ? 0.88 : (TIERS[tier]?.factor || 1);
    return fallbackRatio * stdScale;
  }
  const s2 = Number(byStars['2']), s3 = Number(byStars['3']), s4 = Number(byStars['4']);
  if (tier === 'standard') {
    // Standard tier = 3-star private double. Anchor directly on 3-star median when available so 4-star luxury
    // inventory does not over-inflate affordable destinations while expensive hubs (BCN $167, NYC $305, MAD $140) remain accurate.
    if (s3 > 0) return s3 / baseUsd;
    if (goodMed > 0) return (0.88 * goodMed) / baseUsd;
    return fallbackRatio * 0.88;
  }
  if (tier === 'comfort') {
    if (s4 > 0) return s4 / baseUsd;
    return fallbackRatio * TIERS.comfort.factor;
  }
  if (tier === 'budget') {
    if (s2 > 0) return s2 / baseUsd;
    if (s3 > 0) return (s3 * 0.8) / baseUsd;
    return fallbackRatio * TIERS.budget.factor;
  }
  return fallbackRatio * (TIERS[tier]?.factor || 1);
}

function createV2HotelEvidencePrior({
  basePrior,
  baseNightly,
  priceIndex = null,
  hotelRatios = null,
  seasonality = null,
  dailySeasonality = null,
  holidayCalibration = true,
  clock = Date.now
} = {}) {
  const piMap = priceIndex instanceof Map && priceIndex.size ? priceIndex : null;
  const memMap = hotelRatios instanceof Map && hotelRatios.size ? hotelRatios : null;
  const stats = {
    piAvailable: piMap ? piMap.size : 0,
    memAvailable: memMap ? memMap.size : 0,
    piAndMem: 0,
    piOnly: 0,
    memOnly: 0,
    regionFallback: 0,
    ownConstant: 0,
    expiredPiSkipped: 0,
    expiredMemSkipped: 0,
    dailySeasonalityHits: 0,
    holidayAdjustments: 0
  };
  let cachedRegionUntil = -Infinity, cachedRegionMedians = null;
  function getRegionMedians(now) {
    if (!piMap) return null;
    if (now >= cachedRegionUntil) {
      cachedRegionMedians = buildRegionPriceIndexMedians(piMap, now);
      cachedRegionUntil = Infinity;
      for (const row of piMap.values()) {
        if (isPiFresh(row, now)) cachedRegionUntil = Math.min(cachedRegionUntil, piExpiry(row, now));
      }
    }
    return cachedRegionMedians;
  }

  function prior(city, monthOrDate, tier = 'standard', nights = 1) {
    const t = TIERS[tier];
    if (!t || !city) return null;
    const now = typeof clock === 'function' ? Number(clock()) : Date.now();
    const baseUsd = typeof baseNightly === 'function' ? Number(baseNightly(city)) : NaN;
    if (!(baseUsd > 0)) return basePrior ? basePrior.prior(city, monthOrDate, tier, nights) : null;

    const cityId = city.cityId || city.row?.unifiedRegistry?.cityId || null;
    const rawPi = cityId && piMap ? piMap.get(cityId) || null : null;
    const rawMem = cityId && memMap ? memMap.get(hotelMemory._internal.attr(cityId)) || null : null;
    const pi = rawPi ? (isPiFresh(rawPi, now) ? rawPi : (stats.expiredPiSkipped++, null)) : null;
    const mem = rawMem ? (isMemFresh(rawMem, now) ? rawMem : (stats.expiredMemSkipped++, null)) : null;

    const piRatio = pi ? tierAnchoredPriceIndexRatio(pi, baseUsd, tier) : null;
    const memRaw = mem ? (mem.c > 0 && Number.isFinite(mem.q) ? mem.q : mem.ratio) : null;
    const memN = mem ? Math.min(MAX_MEM_N, Math.max(1, Number(mem.c > 0 ? mem.c : mem.n) || 1)) : 0;
    const memRatio = Number.isFinite(memRaw) && memRaw > 0 ? clamp(memRaw, 0.5, 3.5) * t.factor : null;
    const regionMedians = getRegionMedians(now);

    let medianUsd, sd, level, source, taxesIncluded = true, taxBasis = 'all-in-estimated';
    const evidenceTags = [];

    if (piRatio != null && memRatio != null) {
      // Empirical Bayes blend: unbiased median without extra +5% markup because V2's lognormal chance constraint
      // already accounts for upside price spread via logSd.
      const w = memN / (memN + ADAPTIVE_PRIOR_WEIGHT);
      const safePi = clamp(piRatio, 0.45, 4.0);
      const blended = w * memRatio + (1 - w) * safePi;
      medianUsd = baseUsd * blended;
      const disagreement = Math.abs(Math.log(Math.max(0.1, safePi) / Math.max(0.1, memRatio)));
      sd = clamp(0.20 + 0.28 * disagreement, 0.20, 0.42);
      level = 'price-index+memory';
      source = 'aws-pi-and-hotel-memory';
      taxesIncluded = true;
      taxBasis = 'live-memory-all-in-blended';
      stats.piAndMem++;
      evidenceTags.push('pi-and-memory');
    } else if (piRatio != null) {
      const safePi = clamp(piRatio, 0.45, 4.0);
      medianUsd = baseUsd * safePi;
      sd = 0.28;
      level = 'price-index';
      source = 'aws-price-index';
      taxesIncluded = true;
      taxBasis = 'pi-3star-anchored-inclusive';
      stats.piOnly++;
      evidenceTags.push('pi-only');
    } else if (memRatio != null) {
      const fam = String(city.family || city.region || '').toLowerCase();
      const regPrior = (regionMedians?.get(fam) ?? regionMedians?.get('__global') ?? 1.0) * t.factor;
      const w = memN / (memN + ADAPTIVE_PRIOR_WEIGHT);
      medianUsd = baseUsd * (w * memRatio + (1 - w) * regPrior);
      sd = 0.30;
      level = 'hotel-memory';
      source = 'aws-hotel-memory';
      taxesIncluded = true;
      taxBasis = 'live-memory-all-in';
      stats.memOnly++;
      evidenceTags.push('memory-only');
    } else if (regionMedians) {
      const fam = String(city.family || city.region || '').toLowerCase();
      const regPrior = regionMedians.get(fam) ?? regionMedians.get('__global');
      if (Number.isFinite(regPrior) && regPrior > 0) {
        medianUsd = baseUsd * clamp(regPrior, 0.7, 2.2) * t.factor;
        sd = 0.40;
        level = 'region-price-index';
        source = 'aws-price-index-region-median';
        taxesIncluded = true;
        taxBasis = 'pi-region-median-inclusive';
        stats.regionFallback++;
        evidenceTags.push('pi-region-fallback');
      }
    }

    if (!(medianUsd > 0)) {
      stats.ownConstant++;
      const fb = basePrior ? basePrior.prior(city, monthOrDate, tier, nights) : null;
      return fb ? {
        ...fb,
        currency: 'USD',
        occupancyBasis: t.unit === 'per-bed' ? 'per-bed' : 'per-room-double',
        taxBasis: fb.taxesIncluded === true ? 'regional-constant-inclusive' : 'taxes-estimated',
        evidenceAgeDays: null
      } : null;
    }

    // Date-level seasonality:
    // 1. Use PI#city daily/stay calendar arrays if present.
    let seasonIndex = null;
    const dayStr = /^\d{4}-\d{2}-\d{2}/.test(String(monthOrDate || '')) ? String(monthOrDate).slice(0, 10) : null;
    if (pi && dayStr && typeof dailySeasonality === 'function') {
      const piSeason = dailySeasonality(pi, dayStr, nights);
      if (Number.isFinite(piSeason) && piSeason > 0) {
        seasonIndex = clamp(piSeason, 0.7, 1.8);
        medianUsd *= seasonIndex;
        stats.dailySeasonalityHits++;
        evidenceTags.push('pi-daily-seasonality');
      }
    }
    // 2. Otherwise apply Ignav fare-calendar seasonality proxy if available.
    const mm = String(monthOrDate || '').slice(5, 7) || null;
    if (seasonIndex == null && typeof seasonality === 'function' && mm) {
      const s = seasonality(city.code, mm);
      if (Number.isFinite(s) && s > 0) {
        seasonIndex = s;
        medianUsd *= s;
        sd = Math.hypot(sd, 0.08);
        evidenceTags.push('flight-seasonality-proxy');
      }
    }
    // 3. Apply per-night calendar holiday / seasonal volatility when no daily PI array covered the date.
    let holidayNights = 0;
    if (holidayCalibration && !evidenceTags.includes('pi-daily-seasonality')) {
      const cal = hpInternal.calendarVolatilityAdjustment(city, monthOrDate, { alreadySeasonal: seasonIndex != null, nights });
      holidayNights = cal.holidayNights || 0;
      if (cal.factor !== 1) {
        medianUsd *= cal.factor;
        if (cal.extraSd > 0) sd = Math.hypot(sd, cal.extraSd);
        stats.holidayAdjustments++;
        evidenceTags.push(...cal.tags);
      }
    }

    const piAgeDays = pi?.collectedAt ? Number(((now - timestamp(pi.collectedAt)) / DAY_MS).toFixed(1)) : null;
    const memAgeDays = mem?.at ? Number(((now - Number(mem.at)) / DAY_MS).toFixed(1)) : null;
    const round = v => Math.round(v * 100) / 100;
    return {
      tier,
      unit: t.unit,
      currency: 'USD',
      occupancyBasis: t.unit === 'per-bed' ? 'per-bed' : 'per-room-double',
      taxBasis,
      level,
      source,
      medianUsd: round(medianUsd),
      logSd: Number(sd.toFixed(3)),
      mu: Math.log(medianUsd),
      p10Usd: round(medianUsd * Math.exp(-Z90 * sd)),
      p90Usd: round(medianUsd * Math.exp(Z90 * sd)),
      seasonIndex,
      taxesIncluded,
      holidayNights,
      nightsEvaluated: Number.isInteger(nights) && nights >= 1 ? nights : 1,
      evidenceAgeDays: { priceIndex: Number.isFinite(piAgeDays) ? piAgeDays : null, hotelMemory: Number.isFinite(memAgeDays) ? memAgeDays : null },
      evidenceTags,
      estimateOnly: true
    };
  }

  // All stays can depend on regional evidence; invalidate memoized estimates at the earliest evidence boundary.
  let freshUntil = -Infinity;
  let epoch = 0;
  function freshnessEpoch() {
    const now = Number(clock());
    if (now >= freshUntil) {
      epoch++;
      freshUntil = Infinity;
      for (const row of piMap?.values() || []) {
        if (isPiFresh(row, now)) freshUntil = Math.min(freshUntil, piExpiry(row, now));
      }
      for (const row of memMap?.values() || []) {
        if (isMemFresh(row, now)) freshUntil = Math.min(freshUntil, evidenceExpiry(row.at, MEM_MAX_AGE_MS, now));
      }
    }
    return epoch;
  }

  return {
    freshnessEpoch,
    prior,
    refused: [],
    tiers: Object.keys(TIERS),
    dateAware: true,
    stats: () => ({ ...stats })
  };
}

module.exports = {
  createV2HotelEvidencePrior,
  tierAnchoredPriceIndexRatio,
  buildRegionPriceIndexMedians,
  isPiFresh,
  isMemFresh,
  PI_MAX_AGE_MS,
  MEM_MAX_AGE_MS
};
