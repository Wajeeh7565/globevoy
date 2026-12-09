'use strict';
// GV-REC-V2-012 / V2 integration: builds a planner instance from GlobeVoy's own data.
//   flights   a fare book (fare-book.js) over the Ignav calendar, SerpApi discovery rows and the fare map's cached rows
//             (or, for compatibility, a bare calendar matrix). Per-passenger estimate x the party's fare units
//             (traveller rules), then calibrated live/plan for that estimate's own source when calibration has
//             enough evidence; otherwise ratio 1 with a default spread. Stale cells and estimated dates widen the
//             spread. Stops: the source's stops, else the calendar's max_stops.
//   stays     accommodation-plan.planStay from the hotel prior (rooms and occupancy from the traveller rules).
//   cities    catalogue entries { code, countryCode, value(month), minNights, maxNights, depth, ... }.
//   stayRule  optional { minNights(prev, city, next, inFare, outFare, inDate) } (FIX-4): the guard's minimum nights.
//   neighbours the `neighbourCount` cheapest priced destinations from each city among the candidate cities, so the
//             expansion never wanders through pairs with no price.
const { normalizeParty } = require('../pricing/traveller-pricing');
const { planStay } = require('../pricing/accommodation-plan');
const { createFareBook } = require('./fare-book');

const SD = { default: 0.25, stale: 0.1, estimatedDate: 0.15, mirrored: 0.15 };

function buildInstance({ origin, dates, matrix, fareBook, catalogue, hotelPrior, calibration = null, query = {}, nowMs = Date.now(),
  neighbourCount = 10, minTier = 'budget', allowDorm = false, sources = null, stayRule = null } = {}) {
  const book = fareBook || createFareBook({ nowMs }).addCalendar(matrix);
  const party = normalizeParty(query);
  const allow = sources ? new Set(sources) : null; // restrict to some sources (benchmark variants, provider failures)
  const cities = new Map(catalogue.map(c => [c.code, { ...c, value: typeof c.value === 'function' ? c.value : () => Number(c.value) || 1 }]));
  const stats = { fareLookups: 0, fareMisses: 0, bySource: {} };
  function fare(from, to, date) {
    stats.fareLookups++;
    const cell = book.lookup(from, to, date);
    if (!cell || (allow && !allow.has(cell.source))) { stats.fareMisses++; return null; }
    stats.bySource[cell.source] = (stats.bySource[cell.source] || 0) + 1;
    const plan = cell.priceUsd * party.flightFareUnits;
    const cal = calibration?.predict({ source: cell.source, route: `r_${from}_${to}_${cell.dateEstimated ? 'e' : 'c'}`, planUsd: plan });
    const extra = (cell.freshness === 'stale' ? SD.stale ** 2 : 0) + (cell.dateEstimated ? SD.estimatedDate ** 2 : 0) + (cell.mirrored ? SD.mirrored ** 2 : 0);
    const mu = cal ? cal.mu : Math.log(plan), sd = Math.sqrt((cal ? cal.sd : SD.default) ** 2 + extra);
    return { mu, sd, medianUsd: Math.round(Math.exp(mu) * 100) / 100, perPassengerUsd: cell.priceUsd, stops: cell.stops, durationMinutes: cell.durationMinutes,
      source: cell.source, freshness: cell.freshness, dateEstimated: !!cell.dateEstimated, mirrored: !!cell.mirrored, monthCheapestUsd: cell.monthCheapestUsd || null, calibrated: !!cal,
      observedPriceUsd: cell.observedPriceUsd, observedAt: cell.observedAt };
  }
  const stayCache = new Map();
  let stayEvidenceEpoch;
  function stay(code, checkIn, nights) {
    const city = cities.get(code); if (!city) return null;
    const epoch = hotelPrior?.freshnessEpoch?.();
    if (epoch !== stayEvidenceEpoch) {
      stayCache.clear();
      stayEvidenceEpoch = epoch;
    }
    const dateAware = hotelPrior?.dateAware === true;
    const period = dateAware ? checkIn.slice(0, 10) : checkIn.slice(0, 7);
    // GV-QUALITY-V55-R2: include exact check-in date AND stay length in date-aware cache keys so
    // different check-in dates within one month and partial holiday stays never collide.
    const k = dateAware
      ? `${code}|${period}#${nights}`
      : code + checkIn.slice(0, 7) + '#' + nights;
    if (!stayCache.has(k)) {
      const plan = planStay({ hotelPrior, city, month: period, nights, party, minTier, allowDorm });
      stayCache.set(k, plan.ok ? { mu: plan.best.mu, sd: plan.best.sd, medianUsd: plan.best.totalUsd, tier: plan.best.tier, rooms: plan.best.rooms, beds: plan.best.beds,
        nightlyUsd: plan.best.nightlyUsd, source: plan.best.source || null, priorLevel: plan.best.priorLevel || null,
        currency: plan.best.currency || 'USD', occupancyBasis: plan.best.occupancyBasis || null, taxBasis: plan.best.taxBasis || null,
        evidenceAgeDays: plan.best.evidenceAgeDays || null, assumptions: plan.best.assumptions } : null);
    }
    return stayCache.get(k);
  }
  const neighbourCache = new Map();
  function neighbours(code) {
    if (!neighbourCache.has(code)) {
      const ranked = book.coverage(code).filter(x => x.to === origin || cities.has(x.to)).map(x => x.to);
      neighbourCache.set(code, code === origin ? ranked.filter(c => c !== origin) : ranked.slice(0, neighbourCount));
    }
    return neighbourCache.get(code);
  }
  // A view over a subset of cities (adaptive candidate selection), sharing fare and stay caches.
  function restrict(codes, k = neighbourCount) {
    const keep = new Set(codes);
    const sub = new Map([...cities].filter(([c]) => keep.has(c)));
    const nCache = new Map();
    return { ...api, cities: sub, neighbourCount: k, neighbours: c => {
      if (!nCache.has(c)) { const r = book.coverage(c).filter(x => x.to === origin || sub.has(x.to)).map(x => x.to); nCache.set(c, c === origin ? r.filter(x => x !== origin) : r.slice(0, k)); }
      return nCache.get(c); } };
  }
  // Lowest possible mean party price into / out of a city (admissible: raw floor x fare units x the lowest
  // calibration ratio, never above 1).
  const ratioFloor = Math.min(1, calibration?.minRatio ? calibration.minRatio() : 1);
  const fareFloor = (code, dir) => book.floor(code, dir) * party.flightFareUnits * ratioFloor;
  // stayRule (GV-REC-V2-FIX-4, planner-v2/feasibility.js): the final guard's minimum nights per stop; null = none.
  const api = { origin, dates, cities, fare, stay, neighbours, restrict, fareFloor, party, query, book, stats, hotelPrior, neighbourCount, stayRule };
  return api;
}

module.exports = { buildInstance, SD };
