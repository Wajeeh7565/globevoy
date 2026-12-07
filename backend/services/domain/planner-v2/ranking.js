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
const WEIGHTS = Object.freeze({ fit: 0.30, abroad: 0.15, allAbroad: 0.05, countries: 0.12, sameCountry: 0.40, hotel: 0.22, thinHotels: 0.12, flight: 0.08, stay: 0.10, size: 0.08,
  estimated: 0.12, detour: 0.30, attractiveness: 0.20, preference: 0.10, season: 0.06, longFlight: 0.06, risk: 0.10, accommodation: 0.05, similarity: 0.9 });
const R = 6371;
function km(a, b) { if (!a || !b) return 0; const toR = x => x * Math.PI / 180, dLat = toR(b.latitude - a.latitude), dLon = toR(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.latitude)) * Math.cos(toR(b.latitude)) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }

// ctx: { limitUsd, originCountry, originPos, cities: Map(code -> catalogue city), party }
function features(trip, ctx) {
  const cs = trip.cities.map(c => ctx.cities.get(c)).filter(Boolean), n = Math.max(1, cs.length);
  const use = trip.p50Usd / ctx.limitUsd;
  // The current engine's budget-use band (USE_BAND 80-95% of spendable): headroom for live price drift.
  const fit = use >= 0.8 && use <= 0.95 ? 1 : use < 0.8 ? Math.max(0, 1 - (0.8 - use) / 0.4) : Math.max(0, 1 - (use - 0.95) / 0.05);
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
  return {
    use, fit, abroad: ctx.originCountry ? (cc.some(c => c !== ctx.originCountry) ? 1 : 0) : 0, allAbroad: ctx.originCountry ? (cc.every(c => c !== ctx.originCountry) ? 1 : 0) : 0,
    countries: Math.min(1, (countries - 1) / 2), sameCountry: cs.length > 1 && countries === 1 ? 1 : 0,
    hotel: cs.reduce((s, c) => s + (c.hotelQuality ?? 0.35), 0) / n, thinHotels: 0,
    flight, stay: trip.stays.filter(s => { const c = ctx.cities.get(s.city); return s.nights >= 2 && (!c || (s.nights >= c.minNights && s.nights <= c.maxNights)); }).length / Math.max(1, trip.stays.length),
    size: Math.min(1, Math.log2(cs.length + 1) / 2), estimated: trip.legs.filter(l => l.dateEstimated).length / Math.max(1, trip.legs.length), detour,
    attractiveness: cs.reduce((s, c) => s + (c.attractiveness ?? 0.5), 0) / n, preference: cs.reduce((s, c) => s + ((c.preferenceFit ?? 1) - 0.85) / 0.3, 0) / n,
    season: cs.reduce((s, c) => s + (c.season ? (c.season(month) - 0.88) / 0.2 : 0.6), 0) / n,
    longFlight: durs.length ? durs.filter(l => l.durationMinutes > 14 * 60).length / durs.length : 0,
    risk: 1 - (trip.pWithinLimit ?? 1),
    accommodation: trip.stays.every(s => !s.tier || s.tier !== 'hostel-bed' || !family) ? 1 : 0
  };
}

function linear(f, w = WEIGHTS) {
  return w.fit * f.fit + w.abroad * f.abroad + w.allAbroad * f.allAbroad + w.countries * f.countries - w.sameCountry * f.sameCountry + w.hotel * f.hotel - w.thinHotels * f.thinHotels
    + w.flight * f.flight + w.stay * f.stay + w.size * f.size - w.estimated * f.estimated - w.detour * f.detour + w.attractiveness * f.attractiveness + w.preference * f.preference
    + w.season * f.season - w.longFlight * f.longFlight - w.risk * f.risk + w.accommodation * f.accommodation;
}

function similarity(a, b, ctx) {
  const ca = new Set(a.cities), shared = b.cities.filter(c => ca.has(c)).length;
  const country = c => ctx.cities.get(c)?.countryCode || c;
  const ka = new Set(a.cities.map(country)), kb = new Set(b.cities.map(country)), sc = [...ka].filter(c => kb.has(c)).length;
  return Math.min(1, 0.6 * shared / Math.min(a.cities.length, b.cities.length) + (shared ? 0.3 : 0) + 0.25 * sc / Math.min(ka.size, kb.size) + (String(a.start).slice(0, 7) === String(b.start).slice(0, 7) ? 0.15 : 0));
}

function createRanker({ weights = WEIGHTS, model = null } = {}) {
  const w = { ...WEIGHTS, ...weights };
  const score = (trip, ctx) => { const f = features(trip, ctx); return { score: Number((model ? model(f, trip) : linear(f, w)).toFixed(6)), features: f }; };
  // Ranked, diversified list: greedy MMR, deterministic (ties by trip key and start date).
  function rank(trips, ctx, { topN = 12, groupOf = null } = {}) {
    const pool = trips.map(t => ({ ...t, ranking: score(t, ctx) })).sort((a, b) => b.ranking.score - a.ranking.score || (a.key + a.start < b.key + b.start ? -1 : 1));
    const out = [], usedGroups = new Set();
    while (out.length < topN && pool.length) {
      let bi = -1, bs = -Infinity;
      pool.forEach((t, i) => {
        if (groupOf && usedGroups.has(groupOf(t))) return;
        const s = t.ranking.score - w.similarity * Math.max(0, ...out.map(o => similarity(o, t, ctx)));
        if (s > bs + 1e-12) { bs = s; bi = i; }
      });
      if (bi < 0) break;
      const chosen = pool.splice(bi, 1)[0];
      out.push(chosen);
      if (groupOf) usedGroups.add(groupOf(chosen));
    }
    return out;
  }
  return { score, rank, weights: w, similarity: (a, b, ctx) => similarity(a, b, ctx) };
}

module.exports = { createRanker, features, linear, WEIGHTS, similarity };
