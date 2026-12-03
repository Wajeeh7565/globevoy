'use strict';
// GV-REC-V2-020: hotel price prior. An expected nightly price DISTRIBUTION per city x month x tier, from permitted
// evidence only, for planning and the V2 planner's chance constraint. It never confirms a price: every stay is still
// verified live (Nuitee) before a confirmed price is shown.
//
// Evidence, most specific first (hierarchical fallback; the first level that has a row wins):
//   1. a permitted statistics table (`table`): rows { level: city|country|region, key, month ('01'..'12' or
//      null = all year), tier, medianUsd, logSd?, n?, taxesIncluded?, source, license }. Intended inputs: GlobeVoy's
//      own published figures, Inside Airbnb (CC BY 4.0), Eurostat tourism statistics. Every row must name its
//      source and licence; rows from restricted sources (Nuitee / LiteAPI prices, the Price Index) are refused.
//   2. GlobeVoy's own regional planning constants (global-route-graph nightlyUsd: standard tier, per room-night,
//      planning figure inclusive of taxes), with a wide spread.
// Seasonality: when the matching row is all-year, a month index may scale it. The index comes from Ignav fare
// seasonality into the city (permitted data), damped by half and kept within 0.85-1.25. It is a PROXY: flight demand
// and hotel prices move together in most markets, but not exactly; the spread is widened when it is used.
// Tiers (relative to a standard 3-star private double, GlobeVoy's own judgement until permitted data exists):
//   hostel-bed 0.35 per bed, budget 0.75, standard 1, comfort 1.45 per room-night.
const RESTRICTED = /nuitee|liteapi|price-?index/i;
const TIERS = Object.freeze({ 'hostel-bed': { factor: 0.35, unit: 'per-bed', rank: 0 }, budget: { factor: 0.75, unit: 'per-room', rank: 1 },
  standard: { factor: 1, unit: 'per-room', rank: 2 }, comfort: { factor: 1.45, unit: 'per-room', rank: 3 } });
const Z90 = 1.2815515655446004;
const OWN_SD = 0.4, TABLE_SD = 0.25, SEASON_SD = 0.08;

function validateTable(rows = []) {
  const ok = [], refused = [];
  for (const r of rows) {
    const reason = !r || !r.source || !r.license ? 'source-and-license-required'
      : RESTRICTED.test(String(r.source)) || RESTRICTED.test(String(r.license)) ? 'restricted-source'
      : !['city', 'country', 'region'].includes(r.level) || !r.key ? 'level-and-key-required'
      : !TIERS[r.tier] ? 'unknown-tier'
      : !(Number(r.medianUsd) > 0) ? 'median-required'
      : r.month != null && !/^(0[1-9]|1[0-2])$/.test(String(r.month)) ? 'bad-month' : null;
    if (reason) refused.push({ key: r?.key || null, reason }); else ok.push({ ...r, key: String(r.key).toUpperCase() });
  }
  return { rows: ok, refused };
}

// Month index from a fare calendar matrix: median price of inbound pairs to `code` per month / median of the year.
function flightSeasonality(matrix, code, origins) {
  const byMonth = new Map();
  for (const o of origins || []) for (const c of matrix?.datesFor?.(o, code, { start: '0000-01-01', end: '9999-12-31' }) || []) {
    const m = c.date.slice(5, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(c.priceUsd);
  }
  const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const all = median([...byMonth.values()].flat());
  if (!all || byMonth.size < 3) return null; // too little coverage to say anything about seasons
  return new Map([...byMonth].map(([m, prices]) => [m, Math.min(1.25, Math.max(0.85, 1 + 0.5 * (median(prices) / all - 1)))]));
}

function createHotelPrior({ table = [], baseNightly, seasonality = () => null } = {}) {
  const { rows, refused } = validateTable(table);
  const index = new Map();
  for (const r of rows) index.set([r.level, r.key, r.month || '*', r.tier].join('|'), r);
  const find = (level, key, month, tier) => key ? index.get([level, String(key).toUpperCase(), month, tier].join('|')) : null;

  // city: { code, countryCode, region, row } ; month 'YYYY-MM' ; tier
  function prior(city, month, tier = 'standard') {
    const t = TIERS[tier];
    if (!t || !city) return null;
    const mm = String(month || '').slice(5, 7) || null;
    // Order: the tier's own row at city, country, region; else a standard row at those levels x the tier factor;
    // else the own constant. A table figure for the tier beats a derived one, and every derived tier comes from
    // table evidence when any exists (never a table standard beside an own-constant comfort).
    const levels = [['city', city.code], ['country', city.countryCode], ['region', city.region]];
    let hit = null, level = null, seasonal = false, factor = 1;
    for (const want of tier === 'standard' ? ['standard'] : [tier, 'standard']) {
      for (const [lvl, key] of levels) {
        hit = (mm && find(lvl, key, mm, want)) || find(lvl, key, '*', want);
        if (hit) { level = lvl; seasonal = !!hit.month; factor = want === tier ? 1 : t.factor; break; }
      }
      if (hit) break;
    }
    let median, sd, source, taxesIncluded, unit = t.unit;
    if (hit) { median = Number(hit.medianUsd) * factor; sd = (Number(hit.logSd) > 0 ? Number(hit.logSd) : TABLE_SD) + (factor !== 1 ? 0.1 : 0); source = hit.source + (factor !== 1 ? ' (tier factor)' : ''); taxesIncluded = hit.taxesIncluded === true ? true : hit.taxesIncluded === false ? false : null; }
    else {
      const base = typeof baseNightly === 'function' ? Number(baseNightly(city)) : NaN;
      if (!(base > 0)) return null;
      median = base * t.factor; sd = OWN_SD; source = 'globevoy-regional-constants'; level = 'own-constant'; taxesIncluded = true;
    }
    let seasonIndex = null;
    if (!seasonal && mm) {
      const s = seasonality(city.code, mm);
      if (Number.isFinite(s) && s > 0) { seasonIndex = s; median *= s; sd = Math.sqrt(sd * sd + SEASON_SD * SEASON_SD); }
    }
    const round = v => Math.round(v * 100) / 100;
    return { tier, unit, level, source, medianUsd: round(median), logSd: Number(sd.toFixed(3)), mu: Math.log(median),
      p10Usd: round(median * Math.exp(-Z90 * sd)), p90Usd: round(median * Math.exp(Z90 * sd)), seasonIndex, taxesIncluded,
      estimateOnly: true };
  }
  return { prior, refused, tiers: Object.keys(TIERS) };
}

// Adapter for accommodation-cost-map.quote(): a provider that answers with the prior's median (standard tier by
// default). `resolveCity(cityId)` maps the planner's city id to { code, countryCode, region, row }.
function priorProvider(hotelPrior, resolveCity, { tier = 'standard' } = {}) {
  return { quote(request) {
    const p = hotelPrior.prior(resolveCity(request.cityId), request.checkIn?.slice(0, 7), tier);
    if (!p || p.unit !== 'per-room') return null;
    return { nightlyUsd: p.medianUsd, currency: 'USD', source: 'hotel-prior:' + p.level, observedAt: null, taxesAndFeesUsd: null,
      uncertainty: `prior ${tier}: 80% range US$${p.p10Usd}-${p.p90Usd} a room-night; availability and final price unverified` };
  } };
}

module.exports = { createHotelPrior, validateTable, flightSeasonality, priorProvider, TIERS, _internal: { RESTRICTED } };
