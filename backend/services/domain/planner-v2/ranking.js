'use strict';
// GV-REC-V2 deterministic ranking (no ML). Scores complete, feasible V2 trips with the current engine's hand-set
// experience weights (fare-map-optimizer EXP, GV-EXPERIENCE-001) plus the components V2 can now measure. The
// planner's search objective (utility) finds good trips; this ranking decides their order on the page.
//
// Components (each 0..1; penalties subtract):
//   fit          budget use: full credit at 80-95% of the protected budget (the current engine's USE_BAND), falling
//                to 0 at 40 points below and at 100%; computed on the trip's expected (p50) cost.   EXP.fit .30
//   abroad / allAbroad  any / every stop outside the origin country                                   .15 / .05
//   countries    more countries (up to 3); sameCountry: a multi-city trip inside one country (penalty) .12 / -.40
//   hotel        hotel quality where the trip stays (Agoda supply summary: counts and ratings)         .22
//   thinHotels   share of stops with thin well-reviewed supply (penalty)                               -.12
//   flight       convenience: 0 stops = 1, 1 stop = .55, 2+ = .15 (unknown .55)                        .08
//   stay         share of stays within the city's recommended nights and >= 2                         .10
//   size         number of destinations, diminishing (log)                                            .08
//   estimated    share of legs priced on an estimated date (penalty)                                  -.12
//   detour       flown distance against an out-and-back to the farthest stop (penalty above 1)        -.30
//   V2 additions (GlobeVoy's own data; weights set here, documented, adjustable):
//   attractiveness  mean city attractiveness (selection score, hotels, theme strength)                .20
//   preference   match with the traveller's requested themes                                          .10
//   season       seasonal suitability (heuristic; see city-catalogue)                                 .06
//   longFlight   share of legs over 14 h when durations are known (penalty)                           -.06
//   risk         1 - P(total within the protected budget) (penalty)                                   -.10
//   accommodation  the chosen stay suits the party: private room for families, tier >= budget            .05
// Diversity is applied when choosing the page (MMR over shared cities, countries and month, weight .9 as EXP).
// Lowest price alone never decides the order.
//
// Pluggable: createRanker({ model }) replaces the linear score with any function of the same feature vector (for
// example a Bradley-Terry model later), without changing the planner or this interface.
const { screenItinerary } = require('../schedules/schedule-intelligence');
const WEIGHTS = Object.freeze({ fit: 0.30, abroad: 0.15, allAbroad: 0.05, countries: 0.12, sameCountry: 0.40, hotel: 0.22, thinHotels: 0.12, flight: 0.08, stay: 0.10, size: 0.08,
  estimated: 0.12, detour: 0.30, attractiveness: 0.20, preference: 0.10, season: 0.06, longFlight: 0.06, risk: 0.10, accommodation: 0.05, ambition: 0.18, headroom: 0.14, schedule: 1.0, similarity: 0.9 });
const R = 6371;
function km(a, b) { if (!a || !b) return 0; const toR = x => x * Math.PI / 180, dLat = toR(b.latitude - a.latitude), dLon = toR(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.latitude)) * Math.cos(toR(b.latitude)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }

function parseTargetBand(raw) {
  if (Array.isArray(raw) && raw.length === 2 && raw[0] > 0 && raw[1] <= 1 && raw[0] < raw[1]) return raw;
  const m = String(raw || '').trim().match(/^(\d{2})-(\d{2,3})$/);
  if (!m) return null;
  const lo = Number(m[1]) / 100, hi = Number(m[2]) / 100;
  if (!(lo >= 0.5 && hi <= 1 && lo < hi)) return null;
  // Convert entered-budget band to spendable (90% protected) band, keeping headroom below 0.96.
  return [Math.min(0.92, lo / 0.9), Math.min(0.96, hi / 0.9)];
}

// ctx: { limitUsd, originCountry, originPos, cities: Map(code -> catalogue city), party, targetBand, v54Quality, scheduleIndex, now }
function features(trip, ctx) {
  const cs = trip.cities.map(c => ctx.cities.get(c)).filter(Boolean), n = Math.max(1, cs.length);
  const use = trip.p50Usd / ctx.limitUsd;
  const band = parseTargetBand(ctx.targetBand) || [0.8, 0.95];
  // Budget-use band: headroom for live price drift; never forces 100% spend.
  const fit = use >= band[0] && use <= band[1] ? 1 : use < band[0] ? Math.max(0, 1 - (band[0] - use) / 0.4) : Math.max(0, 1 - (use - band[1]) / Math.max(0.04, 1 - band[1]));
  const cc = cs.map(c => c.countryCode), countries = new Set(cc).size;
  const known = trip.legs.filter(l => Number.isFinite(l.stops));
  const flight = known.length ? known.reduce((s, l) => s + (l.stops === 0 ? 1 : l.stops === 1 ? 0.55 : 0.15), 0) / known.length : 0.55;
  const durs = trip.legs.filter(l => Number.isFinite(l.durationMinutes));
  const pts = cs.map(c => ({ latitude: c.latitude, longitude: c.longitude })), o = ctx.originPos;
  let flown = 0; const nodes = o ? [o, ...pts, o] : pts; for (let i = 1; i < nodes.length; i++) flown += km(nodes[i - 1], nodes[i]);
  const far = o ? Math.max(0, ...pts.map(p => km(o, p))) : 0;
  const detour = pts.length > 1 && far > 0 ? Math.max(0, flown / (2 * far) - 1) : 0;
  const month = String(trip.start).slice(0, 7);
  const family = (ctx.party?.children || 0) + (ctx.party?.infants || 0) > 0;
  const abroad = ctx.originCountry ? (cc.some(c => c !== ctx.originCountry) ? 1 : 0) : 0;
  // GV-V54 Phase 2 (when ctx.v54Quality is enabled):
  //   ambition: for higher budgets (>= US$1,800 spendable, ~C$2,700+ total), rewards international/multi-city
  //             trips using a meaningful share of budget (peaking 0.65-0.90) without forcing 100% spend;
  //             avoids C$5,000 searches collapsing to C$1,200 domestic fallbacks when ambitious trips exist.
  //   headroom: penalizes planning totals hugging >92% of spendable where live price drift causes verification failure.
  let ambition = 0, headroom = 0;
  if (ctx.v54Quality || ctx.v55Quality) {
    const ambitionFloor = ctx.v55Quality ? 1450 : 1800;
    if (ctx.limitUsd >= ambitionFloor) {
      const depthUse = use >= 0.65 && use <= 0.90 ? 1 : use < 0.65 ? Math.max(0, (use - 0.30) / 0.35) : Math.max(0, 1 - (use - 0.90) / 0.10);
      const scope = (abroad ? 0.55 : 0) + (cs.length >= 2 ? 0.45 : 0.15);
      ambition = Number((depthUse * scope).toFixed(4));
    }
    const planUse = (trip.planningUsd ?? trip.p50Usd) / ctx.limitUsd;
    headroom = planUse > 0.92 ? Math.min(1, (planUse - 0.92) / 0.08) : 0;
  }
  // GV-V54 Phase 3 (AeroDataBox advisory schedule intelligence): neutral 0 when absent or unknown.
  let schedule = 0;
  if (ctx.scheduleIndex && ctx.scheduleMode === 'on') {
    const shortTrip = (trip.days || 0) <= 5;
    const legSpecs = (trip.legs || []).map(l => ({ from: l.from, to: l.to, date: l.date, shortTrip }));
    schedule = screenItinerary(legSpecs, ctx.scheduleIndex, { now: ctx.now || Date.now() }).score;
  }
  return {
    use, fit, abroad, allAbroad: ctx.originCountry ? (cc.every(c => c !== ctx.originCountry) ? 1 : 0) : 0,
    countries: Math.min(1, (countries - 1) / 2), sameCountry: cs.length > 1 && countries === 1 ? 1 : 0,
    hotel: cs.reduce((s, c) => s + (c.hotelQuality ?? 0.35), 0) / n, thinHotels: 0,
    flight, stay: trip.stays.filter(s => { const c = ctx.cities.get(s.city); return s.nights >= 2 && (!c || (s.nights >= c.minNights && s.nights <= c.maxNights)); }).length / Math.max(1, trip.stays.length),
    size: Math.min(1, Math.log2(cs.length + 1) / 2), estimated: trip.legs.filter(l => l.dateEstimated).length / Math.max(1, trip.legs.length), detour,
    attractiveness: cs.reduce((s, c) => s + (c.attractiveness ?? 0.5), 0) / n, preference: cs.reduce((s, c) => s + ((c.preferenceFit ?? 1) - 0.85) / 0.3, 0) / n,
    season: cs.reduce((s, c) => s + (c.season ? (c.season(month) - 0.88) / 0.2 : 0.6), 0) / n,
    longFlight: durs.length ? durs.filter(l => l.durationMinutes > 14 * 60).length / durs.length : 0,
    risk: 1 - (trip.pWithinLimit ?? 1),
    accommodation: trip.stays.every(s => !s.tier || s.tier !== 'hostel-bed' || !family) ? 1 : 0,
    ambition, headroom, schedule
  };
}

function linear(f, w = WEIGHTS) {
  return w.fit * f.fit + w.abroad * f.abroad + w.allAbroad * f.allAbroad + w.countries * f.countries - w.sameCountry * f.sameCountry + w.hotel * f.hotel - w.thinHotels * f.thinHotels
    + w.flight * f.flight + w.stay * f.stay + w.size * f.size - w.estimated * f.estimated - w.detour * f.detour + w.attractiveness * f.attractiveness + w.preference * f.preference
    + w.season * f.season - w.longFlight * f.longFlight - w.risk * f.risk + w.accommodation * f.accommodation
    + (w.ambition || 0) * (f.ambition || 0) - (w.headroom || 0) * (f.headroom || 0) + (w.schedule || 0) * (f.schedule || 0);
}

function similarity(a, b, ctx) {
  const ca = new Set(a.cities), shared = b.cities.filter(c => ca.has(c)).length;
  const country = c => ctx.cities.get(c)?.countryCode || c;
  const ka = new Set(a.cities.map(country)), kb = new Set(b.cities.map(country)), sc = [...ka].filter(c => kb.has(c)).length;
  return Math.min(1, 0.6 * shared / Math.min(a.cities.length, b.cities.length) + (shared ? 0.3 : 0) + 0.25 * sc / Math.min(ka.size, kb.size) + (String(a.start).slice(0, 7) === String(b.start).slice(0, 7) ? 0.15 : 0));
}

function createRanker({ weights = WEIGHTS, model = null } = {}) {
  const w = { ...WEIGHTS, ...weights };
  const score = (trip, ctx) => {
    const f = features(trip, ctx);
    const adjustment = ctx.intelligence?.score(trip, ctx.cities) || 0;
    return { score: Number(((model ? model(f, trip) : linear(f, w)) + adjustment).toFixed(6)),
      features: adjustment ? { ...f, destinationIntelligence: adjustment } : f };
  };
  // Ranked, diversified list: greedy MMR, deterministic (ties by trip key and start date).
  function rank(trips, ctx, { topN = 12 } = {}) {
    const pool = trips.map(t => ({ ...t, ranking: score(t, ctx) })).sort((a, b) => b.ranking.score - a.ranking.score || (a.key + a.start < b.key + b.start ? -1 : 1));
    const out = [];
    while (out.length < topN && pool.length) {
      let bi = 0, bs = -Infinity;
      pool.forEach((t, i) => { const s = t.ranking.score - w.similarity * Math.max(0, ...out.map(o => similarity(o, t, ctx))); if (s > bs + 1e-12) { bs = s; bi = i; } });
      out.push(pool.splice(bi, 1)[0]);
    }
    return out;
  }
  return { score, rank, weights: w, similarity: (a, b, ctx) => similarity(a, b, ctx) };
}

module.exports = { createRanker, features, linear, WEIGHTS, similarity, parseTargetBand };
