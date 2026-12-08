'use strict';
// GV-QUALITY-V55: Evidence-aware runtime hotel prior adapter for Planner V2.
//
// Reuses the EXACT DynamoDB hotel evidence that generated-tour.js ALREADY loads on every search
// (zero extra DynamoDB reads, zero extra latency, zero paid provider calls):
//   1. `priceIndex` (PI#city/* in globevoy-fare-map: 467 city summaries with goodHotelMedianUsd,
//      medianUsd, byStars {"2","3","4","5"}, levelRatio, and optional daily/stay seasonality).
//      Consumed only when authorized (PRICE_INDEX_PLANNING=on & PRICE_INDEX_STORAGE=on or explicit
//      options.priceIndex override in offline tests).
//   2. `hotelRatios` (MEM#hotel/ratios in globevoy-fare-map: rolling live/model ratios from
//      verified Nuitee checks across 165+ cities).
//   3. General calendar/holiday volatility (Dec 18 – Jan 4 winter holiday peak, summer Europe,
//      winter-sun Caribbean/MX) + optional Ignav calendar flightSeasonality proxy, because the
//      467 current PI#city snapshots carry city/star levels without daily date arrays.
//
// Keeps hotel-prior.js's strict RESTRICTED static-table guard intact; this module operates strictly
// on runtime in-memory planning signals already authorized for the search invocation.

const { TIERS, _internal: hpInternal } = require('./hotel-prior');
const hotelMemory = require('../live-fares/hotel-price-memory');

const Z90 = 1.2815515655446004;
const ADAPTIVE_PRIOR_WEIGHT = 3; // matches fare-map-optimizer FARE_MAP_HOTEL_PLAN=adaptive: w = n / (n + 3)
const MAX_MEM_N = 5;
const PI_ONLY_TAX_UPLIFT = 1.05; // matches opportunity-world HOTEL_TAX = 1.05

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function medianOf(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildRegionPriceIndexMedians(priceIndex) {
  if (!priceIndex || !(priceIndex instanceof Map) || priceIndex.size < 20) return null;
  const byFamily = new Map();
  const all = [];
  for (const s of priceIndex.values()) {
    const r = Number(s?.levelRatio);
    if (!Number.isFinite(r) || r <= 0) continue;
    all.push(r);
    const fam = String(s.regionFamily || 'other').toLowerCase();
    if (!byFamily.has(fam)) byFamily.set(fam, []);
    byFamily.get(fam).push(r);
  }
  const out = new Map();
  for (const [fam, list] of byFamily) {
    if (list.length >= 3) out.set(fam, medianOf(list));
  }
  if (all.length >= 20) out.set('__global', medianOf(all));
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
  if (!byStars || !(baseUsd > 0)) return fallbackRatio * (TIERS[tier]?.factor || 1);
  const s2 = Number(byStars['2']), s3 = Number(byStars['3']), s4 = Number(byStars['4']);
  if (tier === 'standard') {
    // Standard tier = 3-star private double. When both 3-star and goodHotelMedianUsd exist, blend 50/50
    // so luxury 4-star inventory does not inflate affordable 3-star markets while high-cost hubs stay accurate.
    if (s3 > 0 && goodMed > 0) return ((0.5 * s3 + 0.5 * goodMed) / baseUsd);
    if (s3 > 0) return s3 / baseUsd;
    return fallbackRatio;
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
  holidayCalibration = true
} = {}) {
  const piMap = priceIndex instanceof Map && priceIndex.size ? priceIndex : null;
  const memMap = hotelRatios instanceof Map && hotelRatios.size ? hotelRatios : null;
  const regionMedians = buildRegionPriceIndexMedians(piMap);
  const stats = {
    piAvailable: piMap ? piMap.size : 0,
    memAvailable: memMap ? memMap.size : 0,
    piAndMem: 0,
    piOnly: 0,
    memOnly: 0,
    regionFallback: 0,
    ownConstant: 0,
    dailySeasonalityHits: 0,
    holidayAdjustments: 0
  };

  function prior(city, monthOrDate, tier = 'standard', nights = 3) {
    const t = TIERS[tier];
    if (!t || !city) return null;
    const baseUsd = typeof baseNightly === 'function' ? Number(baseNightly(city)) : NaN;
    if (!(baseUsd > 0)) return basePrior ? basePrior.prior(city, monthOrDate, tier) : null;

    const cityId = city.cityId || city.row?.unifiedRegistry?.cityId || null;
    const pi = cityId && piMap ? piMap.get(cityId) || null : null;
    const mem = cityId && memMap ? memMap.get(hotelMemory._internal.attr(cityId)) || null : null;
    const piRatio = pi ? tierAnchoredPriceIndexRatio(pi, baseUsd, tier) : null;
    const memRaw = mem ? (mem.c > 0 && Number.isFinite(mem.q) ? mem.q : mem.ratio) : null;
    const memN = mem ? Math.min(MAX_MEM_N, Math.max(1, Number(mem.c > 0 ? mem.c : mem.n) || 1)) : 0;
    const memRatio = Number.isFinite(memRaw) && memRaw > 0 ? clamp(memRaw, 0.5, 3.5) * t.factor : null;

    let medianUsd, sd, level, source, taxesIncluded = true;
    const evidenceTags = [];

    if (piRatio != null && memRatio != null) {
      // Empirical Bayes adaptive blend: moves from Price Index level toward verified live memory as checks accumulate.
      const w = memN / (memN + ADAPTIVE_PRIOR_WEIGHT);
      const safePi = clamp(piRatio, 0.45, 4.0);
      const blended = w * memRatio + (1 - w) * safePi;
      // Add modest 5% planning safety margin consistent with V1 adaptive mode.
      medianUsd = baseUsd * blended * 1.05;
      // Uncertainty scales with disagreement between Price Index and live memory.
      const disagreement = Math.abs(Math.log(Math.max(0.1, safePi) / Math.max(0.1, memRatio)));
      sd = clamp(0.22 + 0.30 * disagreement, 0.22, 0.44);
      level = 'price-index+memory';
      source = 'aws-pi-and-hotel-memory';
      taxesIncluded = true;
      stats.piAndMem++;
      evidenceTags.push('pi-and-memory');
    } else if (piRatio != null) {
      const safePi = clamp(piRatio, 0.45, 4.0);
      medianUsd = baseUsd * safePi * PI_ONLY_TAX_UPLIFT;
      sd = 0.30;
      level = 'price-index';
      source = 'aws-price-index';
      taxesIncluded = true;
      stats.piOnly++;
      evidenceTags.push('pi-only');
    } else if (memRatio != null) {
      const fam = String(city.family || city.region || '').toLowerCase();
      const regPrior = (regionMedians?.get(fam) ?? regionMedians?.get('__global') ?? 1.0) * t.factor;
      const w = memN / (memN + ADAPTIVE_PRIOR_WEIGHT);
      medianUsd = baseUsd * (w * memRatio + (1 - w) * regPrior) * 1.05;
      sd = 0.32;
      level = 'hotel-memory';
      source = 'aws-hotel-memory';
      taxesIncluded = true;
      stats.memOnly++;
      evidenceTags.push('memory-only');
    } else if (regionMedians) {
      const fam = String(city.family || city.region || '').toLowerCase();
      const regPrior = regionMedians.get(fam) ?? regionMedians.get('__global');
      if (Number.isFinite(regPrior) && regPrior > 0) {
        medianUsd = baseUsd * clamp(regPrior, 0.7, 2.5) * t.factor * PI_ONLY_TAX_UPLIFT;
        sd = 0.42;
        level = 'region-price-index';
        source = 'aws-price-index-region-median';
        taxesIncluded = true;
        stats.regionFallback++;
        evidenceTags.push('pi-region-fallback');
      }
    }

    if (!(medianUsd > 0)) {
      stats.ownConstant++;
      return basePrior ? basePrior.prior(city, monthOrDate, tier) : null;
    }

    // Date-level seasonality:
    // 1. Use PI#city daily/stay calendar arrays if present in future collections.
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
    // 3. Apply calendar holiday peak / seasonal volatility when no daily PI array covered the date.
    if (holidayCalibration && !evidenceTags.includes('pi-daily-seasonality')) {
      const cal = hpInternal.calendarVolatilityAdjustment(city, monthOrDate, { alreadySeasonal: seasonIndex != null });
      if (cal.factor !== 1) {
        medianUsd *= cal.factor;
        if (cal.extraSd > 0) sd = Math.hypot(sd, cal.extraSd);
        stats.holidayAdjustments++;
        evidenceTags.push(...cal.tags);
      }
    }

    const round = v => Math.round(v * 100) / 100;
    return {
      tier,
      unit: t.unit,
      level,
      source,
      medianUsd: round(medianUsd),
      logSd: Number(sd.toFixed(3)),
      mu: Math.log(medianUsd),
      p10Usd: round(medianUsd * Math.exp(-Z90 * sd)),
      p90Usd: round(medianUsd * Math.exp(Z90 * sd)),
      seasonIndex,
      taxesIncluded,
      evidenceTags,
      estimateOnly: true
    };
  }

  return {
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
  buildRegionPriceIndexMedians
};
