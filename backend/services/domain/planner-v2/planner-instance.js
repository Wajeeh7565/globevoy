'use strict';
// GV-REC-V2-012: builds a planner instance from GlobeVoy's own data.
//   flights  the Ignav calendar matrix (one adult, one way, USD), x the party's fare units (traveller rules), then
//            calibrated live/plan for source 'ignav-calendar' when calibration has enough evidence; otherwise
//            ratio 1 with a default spread. Stale cells (over the freshness policy, or with no observation
//            time) carry the 10% planning margin and a wider spread. Stops: the cell's stops, else max_stops sent.
//   stays    accommodation-plan.planStay from the hotel prior (rooms and occupancy from the traveller rules).
//   cities   catalogue entries { code, countryCode, region, value(month) | value, minNights, maxNights, depth }.
//   neighbours  the `neighbourCount` cities with the cheapest median fare from each city (calendar coverage), so the
//            expansion never wanders through pairs with no price.
const { normalizeParty } = require('../pricing/traveller-pricing');
const { planStay } = require('../pricing/accommodation-plan');
const { maxAgeMs } = require('../calendar/calendar-matrix');

function buildInstance({ origin, dates, matrix, catalogue, hotelPrior, calibration = null, query = {}, nowMs = Date.now(),
  neighbourCount = 10, defaultSd = 0.25, staleSd = 0.1, staleMargin = 0.1, minTier = 'budget' } = {}) {
  const party = normalizeParty(query);
  const cities = new Map(catalogue.map(c => [c.code, { ...c, value: typeof c.value === 'function' ? c.value : () => Number(c.value) || 1 }]));
  function fare(from, to, date) {
    const cell = matrix.lookup(from, to, date);
    if (!cell) return null;
    const stale = cell.observedAtKnown === false || nowMs - Date.parse(cell.observedAt) > maxAgeMs(date, nowMs);
    const plan = cell.priceUsd * party.flightFareUnits * (stale ? 1 + staleMargin : 1);
    const cal = calibration?.predict({ source: 'ignav-calendar', route: `r_${from}_${to}_c`, planUsd: plan });
    const mu = cal ? cal.mu : Math.log(plan), sd = Math.sqrt((cal ? cal.sd : defaultSd) ** 2 + (stale ? staleSd ** 2 : 0));
    return { mu, sd, medianUsd: Math.round(Math.exp(mu) * 100) / 100, stops: Number.isFinite(cell.stops) ? cell.stops : Number.isFinite(cell.maxStops) ? cell.maxStops : null,
      source: 'ignav-calendar', freshness: stale ? 'stale' : 'fresh', calibrated: !!cal, observedPriceUsd: cell.priceUsd };
  }
  const stayCache = new Map();
  function stay(code, checkIn, nights) {
    const city = cities.get(code); if (!city) return null;
    const k = code + checkIn.slice(0, 7) + nights;
    if (!stayCache.has(k)) {
      const plan = planStay({ hotelPrior, city, month: checkIn.slice(0, 7), nights, party, minTier });
      stayCache.set(k, plan.ok ? { mu: plan.best.mu, sd: plan.best.sd, medianUsd: plan.best.totalUsd, tier: plan.best.tier, rooms: plan.best.rooms, assumptions: plan.best.assumptions } : null);
    }
    return stayCache.get(k);
  }
  const lastDate = dates[dates.length - 1];
  const neighbourCache = new Map();
  function neighbours(code) {
    if (!neighbourCache.has(code)) {
      const ranked = [];
      for (const to of [...cities.keys(), origin]) {
        if (to === code) continue;
        const prices = matrix.datesFor(code, to, { start: dates[0], end: '9999-12-31' }).map(c => c.priceUsd).sort((a, b) => a - b);
        if (prices.length) ranked.push([to, prices[Math.floor(prices.length / 2)]]);
      }
      neighbourCache.set(code, ranked.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).slice(0, neighbourCount).map(x => x[0]));
    }
    return neighbourCache.get(code);
  }
  return { origin, dates, cities, fare, stay, neighbours, party, lastDate };
}

module.exports = { buildInstance };
