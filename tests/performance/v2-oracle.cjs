'use strict';
// GV-REC-V2 benchmark oracle: exhaustive enumeration over the world's TRUE prices (v2-world market), for small
// instances. Independent of the V2 planner: it shares no candidate generation, neighbour selection, bound, label,
// dominance rule or price source with it. It enumerates every ordered sequence of distinct cities (1..maxCities, or
// exactly destinationCount), every start date in the window, every split of nights within each city's recommended
// limits (registry, as the product enforces) and the trip-length rule, prices each with the market and the cheapest
// suitable hotel tier, and keeps the trips whose true cost is within the protected budget. Its only pruning is
// exact: a partial trip whose true cost already exceeds the limit cannot become feasible (all prices are positive).
// Trip quality uses the product's deterministic ranking score (ranking.js) on true costs, so "quality relative to
// the oracle" compares the best served trip with the best feasible trip under the same objective.
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { normalizeParty } = require('../../backend/services/domain/pricing/traveller-pricing');
const DAY = 86400e3;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const add = (d, n) => iso(Date.parse(d + 'T00:00:00Z') + n * DAY);

// constraints: { dates, minDays, maxDays, maxCities, exactCities, limitUsd, tiers: ['budget','standard'] }
function solve(world, query, c) {
  const party = normalizeParty(query), units = party.flightFareUnits, rooms = party.rooms, o = world.origin.code;
  const ranker = createRanker(), cities = new Map(world.cities.map(x => [x.code, x]));
  const ctx = { limitUsd: c.limitUsd, originCountry: world.origin.country, originPos: world.origin.pos, cities, party };
  const stayCost = (code, d, n) => { let best = Infinity; for (const t of c.tiers) { let s = 0; for (let i = 0; i < n; i++) s += world.hotel(code, add(d, i), t); best = Math.min(best, s * rooms); } return best; };
  const sc = new Map(), stay = (code, d, n) => { const k = code + d + n; if (!sc.has(k)) sc.set(k, stayCost(code, d, n)); return sc.get(k); };
  const fl = (a, b, d) => world.flight(a, b, d) * units;
  let feasible = 0, multi = 0, best = null, cheapest = Infinity, enumerated = 0;
  const kMin = c.exactCities || 1, kMax = c.exactCities || c.maxCities;
  function rec(start, date, seq, cost, legs, stays) {
    const at = seq[seq.length - 1], city = cities.get(at);
    for (let n = city.minNights; n <= city.maxNights; n++) {
      const dep = add(date, n), used = Math.round((Date.parse(dep) - Date.parse(start)) / DAY);
      if (used > c.maxDays) break;
      const c1 = cost + stay(at, date, n); if (c1 > c.limitUsd) break; // hotel cost grows with n
      const st = [...stays, { city: at, checkIn: date, nights: n }];
      if (seq.length >= kMin && used >= c.minDays) {
        const home = fl(at, o, dep), total = c1 + home; enumerated++;
        if (total < cheapest) cheapest = total;
        if (total <= c.limitUsd) {
          feasible++; if (seq.length > 1) multi++;
          const lg = [...legs, { from: at, to: o, date: dep, stops: world.stops(at, o), durationMinutes: world.duration(at, o) }];
          const trip = { cities: [...seq], legs: lg, stays: st, start, p50Usd: total, pWithinLimit: 1, key: st.map(s => `${s.city}:${s.checkIn}:${s.nights}`).join('|') };
          const score = ranker.score(trip, ctx).score;
          if (!best || score > best.score) best = { ...trip, score, costUsd: total };
        }
      }
      if (seq.length < kMax) for (const nx of world.codes) if (!seq.includes(nx)) {
        const f = fl(at, nx, dep); if (c1 + f > c.limitUsd) continue;
        rec(start, dep, [...seq, nx], c1 + f, [...legs, { from: at, to: nx, date: dep, stops: world.stops(at, nx), durationMinutes: world.duration(at, nx) }], st);
      }
    }
  }
  const t0 = Date.now();
  for (const d of c.dates) for (const first of world.codes) {
    const f = fl(o, first, d); if (f > c.limitUsd) continue;
    rec(d, d, [first], f, [{ from: o, to: first, date: d, stops: world.stops(o, first), durationMinutes: world.duration(o, first) }], []);
  }
  return { feasible, multiCity: multi, best, cheapestUsd: Number.isFinite(cheapest) ? Math.round(cheapest) : null, enumerated, ms: Date.now() - t0 };
}

// True cost of a served trip (the simulated live check): market flights x fare units, hotel truth for the tier
// it was planned with x rooms.
function trueCost(world, query, trip) {
  const party = normalizeParty(query);
  const f = trip.legs.reduce((s, l) => s + world.flight(l.from, l.to, l.date) * party.flightFareUnits, 0);
  const h = trip.stays.reduce((s, x) => { let t = 0; for (let i = 0; i < x.nights; i++) t += world.hotel(x.city, add(x.checkIn, i), x.tier === 'budget' ? 'budget' : 'standard'); return s + t * party.rooms; }, 0);
  return f + h;
}

module.exports = { solve, trueCost };
