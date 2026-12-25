'use strict';
// GlobeVoy Opportunity Engine V1 (offline prototype; not wired into any Lambda).
//
// Builds a catalogue of cached ESTIMATED 2- and 3-city opportunities for one origin from
// collector data (cached fares + daily date rows + modelled hotels), exhaustively instead
// of with the optimizer's bounded beam. Nothing here is bookable: every opportunity must
// still pass the existing live Ignav + Nuitee verification before it is shown as a trip.
//
// Design points:
//  * No pairs, countries, routes or origins are hardcoded: candidates come only from the
//    fare legs that exist and the registry metadata the caller passes in.
//  * One catalogue per origin serves every budget and party size: flight cost is stored
//    per person and hotel cost per room, and a budget/party is applied at retrieval.
//  * The 10% reserve is applied at retrieval: spendable = 90% of the entered budget.
//  * Flight-price uncertainty is an explicit input (`ratios`). Without it the catalogue is
//    "uncalibrated" and only the cached tier exists. Nothing here reads live flight memory.
//  * Branch-and-bound: a partial trip is dropped as soon as its cost plus the cheapest
//    possible completion exceeds the catalogue cap.
const VERSION = 'opportunity-engine-v1';
const DAY = 86400000;

const DEFAULTS = Object.freeze({
  maxCities: 3,
  minCities: 2,
  minLeadDays: 10,
  horizonDays: 183,
  maxNightsPerCity: 10,
  maxIntercityKm: 4500,
  maxDetour: 1.25,
  // Usable days after arrival before the next departure; long-haul arrives a day later.
  minUsableDays: 2,
  longHaulKm: 5500,
  longHaulMinutes: 15 * 60,
  // Flight-quality rules (applied only when the fare row reports them).
  outer: { maxStops: 2, maxMinutes: 30 * 60 },
  between: { maxStops: 1, maxMinutes: 12 * 60 },
  // Hard safety stop for pathological inputs; reported, never silently hit.
  maxStatesVisited: 50e6
});

function finite(v) { return typeof v === 'number' && Number.isFinite(v); }
function dayNum(iso) { return Math.floor(Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z') / DAY); }
function isoDay(n) { return new Date(n * DAY).toISOString().slice(0, 10); }
function km(a, b) {
  if (![a?.lat, a?.lon, b?.lat, b?.lon].every(finite)) return null;
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function quantile(xs, q) {
  const s = xs.filter(finite).sort((a, b) => a - b); if (!s.length) return null;
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
// FNV-1a: short stable ids for destination groups (shuffle history) and inputs.
function hash(text) { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); }

// Historical live/cached ratios -> scenario multipliers per leg role. Input format matches
// the flight-truth fixtures: {ratios:{first:[], between:[], home:[]}}. Returns null when
// absent, which keeps the catalogue explicitly uncalibrated.
function uncertaintyModel(fixture) {
  const r = fixture?.ratios; if (!r) return null;
  const out = {};
  for (const role of ['first', 'between', 'home']) {
    const xs = (r[role] || []).filter(x => finite(x) && x > 0);
    if (xs.length < 5) return null;
    out[role] = { p50: quantile(xs, 0.5), p75: quantile(xs, 0.75), n: xs.length };
  }
  return out;
}

// Leg index: every usable fare from monthly partitions and daily date rows, deduplicated to
// the cheapest fare per (from, to, date). Freshness is per source.
function buildLegIndex(fares, { now, maxAgeMs = 3 * DAY, dailyMaxAgeMs = 7 * DAY, earliestDay, lastDay } = {}) {
  const best = new Map(); let dropped = { stale: 0, invalid: 0, window: 0 };
  for (const f of fares) {
    const from = f?.origin, to = f?.destination, d = String(f?.departureDate || '').slice(0, 10);
    if (!/^[A-Z]{3}$/.test(from || '') || !/^[A-Z]{3}$/.test(to || '') || from === to || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !finite(f.priceUsd) || f.priceUsd <= 0) { dropped.invalid++; continue; }
    const daily = f.source !== 'travelpayouts-cached', t = Date.parse(f.observedAt);
    if (!finite(t) || t > now + 60000 || t < now - (daily ? dailyMaxAgeMs : maxAgeMs)) { dropped.stale++; continue; }
    const n = dayNum(d); if ((earliestDay != null && n < earliestDay) || (lastDay != null && n > lastDay)) { dropped.window++; continue; }
    const key = from + '>' + to + '|' + n, prev = best.get(key);
    const leg = { from, to, day: n, priceUsd: f.priceUsd, stops: finite(f.stops) ? f.stops : null, minutes: finite(f.durationMinutes) ? f.durationMinutes : null, observedAt: t, daily };
    if (!prev || leg.priceUsd < prev.priceUsd || (leg.priceUsd === prev.priceUsd && leg.stops != null && prev.stops == null)) best.set(key, leg);
  }
  const byFrom = new Map();
  for (const leg of best.values()) { let a = byFrom.get(leg.from); if (!a) byFrom.set(leg.from, a = []); a.push(leg); }
  for (const a of byFrom.values()) a.sort((x, y) => x.day - y.day || x.priceUsd - y.priceUsd);
  // Cheapest fare from each city to each destination, for completion bounds.
  const cheapestTo = new Map();
  for (const leg of best.values()) { const k = leg.from + '>' + leg.to, c = cheapestTo.get(k); if (c == null || leg.priceUsd < c) cheapestTo.set(k, leg.priceUsd); }
  return { byFrom, cheapestTo, legs: best.size, dropped };
}

// First index in a date-sorted leg list with day >= n.
function lowerBound(a, n) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].day < n) lo = m + 1; else hi = m; } return lo; }

function legQualityOk(leg, rule) {
  if (leg.stops != null && leg.stops > rule.maxStops) return false;
  if (leg.minutes != null && leg.minutes > rule.maxMinutes) return false;
  return true;
}

// Enumerate the catalogue for one origin.
//  origin: {codes:[...], homeCode, countryCode, lat, lon}
//  cities: Map code -> {code, cityId, name, countryCode, region, lat, lon, nightlyUsd (per room),
//          hotelSource, stayMin, stayMax, quality 0-1, wow 0-1}
//  capUsd: the largest SPENDABLE amount (USD) the catalogue must serve for one traveller.
function enumerate({ origin, cities, legIndex, capUsd, now, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const t0 = process.hrtime.bigint();
  const homeCodes = new Set(origin.codes), homeCode = origin.homeCode;
  const today = dayNum(new Date(now).toISOString()), earliest = today + o.minLeadDays, last = today + o.horizonDays;
  const { byFrom, cheapestTo } = legIndex;
  // Cheapest way home from each city (any home airport), and cheapest nightly anywhere.
  const homeMin = new Map();
  for (const [code] of cities) { let m = Infinity; for (const h of homeCodes) { const c = cheapestTo.get(code + '>' + h); if (c != null && c < m) m = c; } homeMin.set(code, m); }
  const stayOf = c => ({ min: Math.max(2, c.stayMin || 2), max: Math.min(o.maxNightsPerCity, c.stayMax || o.maxNightsPerCity) });
  const groups = new Map(); let states = 0, itineraries = 0, pruned = 0, stopped = false;
  const ocity = { lat: origin.lat, lon: origin.lon };

  function record(path, legs) {
    const ids = path.map(c => c.cityId), key = [...ids].sort().join('+');
    const nights = []; for (let i = 0; i < path.length; i++) nights.push(legs[i + 1].day - legs[i].day);
    if (o.acceptRoute && !o.acceptRoute(path, nights)) return; // caller's own route rules, before a variant can displace a usable one
    const flightUsd = legs.reduce((s, l) => s + l.priceUsd, 0), hotelUsd = path.reduce((s, c, i) => s + c.nightlyUsd * nights[i], 0);
    const total = nights.reduce((a, b) => a + b, 0);
    let g = groups.get(key);
    if (!g) groups.set(key, g = { key, id: hash(key), size: path.length, variants: new Map(), itineraries: 0 });
    g.itineraries++; itineraries++;
    // Variants that can each be the best choice for some request: the cheapest for every
    // trip length (budget use), the one with the cheapest flights for every length (couples
    // and larger parties pay flights per person but share rooms, and flight-price uncertainty
    // scales flights only), and the cheapest per departure month (date choice; a live check
    // that rejects one date can fall back to another month).
    const v = { order: path.map(c => c.code), legs: legs.slice(), nights, flightUsd, hotelUsd, totalNights: total };
    const keep = (k, better) => { const prev = g.variants.get(k); if (!prev || better(v, prev)) g.variants.set(k, v); };
    keep('n' + total, (a, b) => a.flightUsd + a.hotelUsd < b.flightUsd + b.hotelUsd);
    keep('f' + total, (a, b) => a.flightUsd < b.flightUsd || (a.flightUsd === b.flightUsd && a.hotelUsd < b.hotelUsd));
    keep('m' + isoDay(legs[0].day).slice(0, 7), (a, b) => a.flightUsd + a.hotelUsd < b.flightUsd + b.hotelUsd);
  }

  // path: cities visited so far; legs: legs taken (legs[0] = outbound); cost: partial cost.
  function extend(path, legs, cost, dist) {
    if (stopped) return;
    const cur = path[path.length - 1], arrive = legs[legs.length - 1].day, stay = stayOf(cur);
    // The live check needs >= 2 days between ARRIVAL and the next departure; long-haul legs
    // land the next day (same convention as the live verification and the replay).
    const prev = path.length > 1 ? path[path.length - 2] : ocity, inbound = legs[legs.length - 1];
    const lag = (km(prev, cur) || 0) >= o.longHaulKm || (inbound.minutes != null && inbound.minutes >= o.longHaulMinutes) ? 1 : 0;
    const minGap = Math.max(stay.min, o.minUsableDays + lag);
    const out = byFrom.get(cur.code); if (!out) return;
    for (let i = lowerBound(out, arrive + minGap); i < out.length; i++) {
      const leg = out[i], nights = leg.day - arrive; if (nights > stay.max || leg.day > last) break;
      if (++states > o.maxStatesVisited) { stopped = true; return; }
      const stayCost = nights * cur.nightlyUsd, c = cost + stayCost + leg.priceUsd;
      if (homeCodes.has(leg.to)) {
        if (path.length < o.minCities || c > capUsd || !legQualityOk(leg, o.outer)) continue;
        const back = km(cur, ocity), far = Math.max(...path.map(p => km(p, ocity) || 0));
        if (back != null && far > 0 && (dist + back) / (2 * far) > o.maxDetour) continue;
        legs.push(leg); record(path, legs); legs.pop();
        continue;
      }
      if (path.length >= o.maxCities) continue;
      const nxt = cities.get(leg.to);
      if (!nxt || nxt.countryCode === origin.countryCode || path.some(p => p.cityId === nxt.cityId)) continue;
      if (!legQualityOk(leg, o.between)) continue;
      const hop = km(cur, nxt); if (hop == null || hop > o.maxIntercityKm) continue;
      // Bound: the next city needs at least its minimum stay and a way home (or onward).
      const lb = c + stayOf(nxt).min * nxt.nightlyUsd + (path.length + 1 >= o.maxCities ? homeMin.get(nxt.code) : Math.min(homeMin.get(nxt.code), cheapestOnward(nxt.code)));
      if (lb > capUsd) { pruned++; continue; }
      path.push(nxt); legs.push(leg); extend(path, legs, c, dist + hop); path.pop(); legs.pop();
    }
  }
  const onwardMemo = new Map();
  function cheapestOnward(code) {
    if (onwardMemo.has(code)) return onwardMemo.get(code);
    let m = Infinity; for (const leg of byFrom.get(code) || []) if (leg.priceUsd < m) m = leg.priceUsd;
    onwardMemo.set(code, m); return m;
  }

  for (const h of homeCodes) {
    const first = byFrom.get(h) || [];
    for (let i = lowerBound(first, earliest); i < first.length && !stopped; i++) {
      const leg = first[i]; if (leg.day > last) break;
      const a = cities.get(leg.to); if (!a || a.countryCode === origin.countryCode || !legQualityOk(leg, o.outer)) continue;
      const lb = leg.priceUsd + stayOf(a).min * a.nightlyUsd + Math.min(homeMin.get(a.code), cheapestOnward(a.code));
      if (lb > capUsd) { pruned++; continue; }
      extend([a], [leg], leg.priceUsd, km(ocity, a) || 0);
    }
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { groups, stats: { states, itineraries, groups: groups.size, pruned, stoppedAtLimit: stopped, ms } };
}

// Cost of one variant for a party under a scenario ('cached' | 'p50' | 'p75').
function variantCost(v, party, model, scenario = 'cached') {
  let flights = 0;
  v.legs.forEach((leg, i) => {
    const role = i === 0 ? 'first' : i === v.legs.length - 1 ? 'home' : 'between';
    const m = scenario === 'cached' || !model ? 1 : model[role][scenario];
    flights += leg.priceUsd * m;
  });
  return flights * party.adults + v.hotelUsd * party.rooms;
}

function party({ adults = 1 } = {}) { const a = Math.max(1, Math.min(9, Math.floor(adults) || 1)); return { adults: a, rooms: Math.ceil(a / 2) }; }

// Evidence completeness of one variant (0-1 parts, not a pass/fail).
function evidence(v, cities) {
  const legs = v.legs, n = legs.length;
  const stopsKnown = legs.filter(l => l.stops != null).length / n, durationKnown = legs.filter(l => l.minutes != null).length / n;
  const dailyRows = legs.filter(l => l.daily).length / n;
  const hotelIndexed = v.order.filter(c => cities.get(c)?.hotelSource === 'price-index').length / v.order.length;
  return { datesExact: 1, stopsKnown, durationKnown, dailyRows, hotelIndexed, complete: stopsKnown === 1 && durationKnown === 1 && hotelIndexed === 1 };
}

const WEIGHTS = Object.freeze({ affordability: 0.25, utilization: 0.2, convenience: 0.15, quality: 0.15, wow: 0.15, countries: 0.1 });

// Score one group's best variant for a request. Returns null when nothing fits.
function scoreGroup(g, req, cities, model) {
  let best = null;
  for (const v of g.variants.values()) {
    const cached = variantCost(v, req.party, model, 'cached'); if (cached > req.spendUsd) continue;
    const p50 = model ? variantCost(v, req.party, model, 'p50') : null, p75 = model ? variantCost(v, req.party, model, 'p75') : null;
    const tier = !model ? 'cached-uncalibrated' : p75 <= req.spendUsd ? 'robust' : p50 <= req.spendUsd ? 'likely' : 'cached-only';
    const affordability = { robust: 1, likely: 0.7, 'cached-only': 0.25, 'cached-uncalibrated': 0.6 }[tier];
    // Best Use: aim the expected price at the target share of the ENTERED budget (85-90%
    // by default = 94.4-100% of spendable); falls to 0 at 40 points below, nothing above.
    const planned = p50 ?? cached, use = planned / req.spendUsd, [lo, hi] = req.band || bestUseBand();
    const utilization = use >= lo && use <= hi ? 1 : use < lo ? Math.max(0, 1 - (lo - use) / 0.4) : Math.max(0, 1 - (use - hi) / 0.05);
    const conv = v.legs.map(l => (l.stops == null ? 0.5 : l.stops === 0 ? 1 : l.stops === 1 ? 0.6 : 0.3) - (l.minutes != null && l.minutes > 20 * 60 ? 0.2 : 0));
    const convenience = Math.max(0, conv.reduce((a, b) => a + b, 0) / conv.length);
    const cs = v.order.map(c => cities.get(c));
    const quality = cs.reduce((s, c) => s + (c.quality ?? 0.35), 0) / cs.length;
    const wow = Math.max(...cs.map(c => c.wow ?? 0));
    const countries = new Set(cs.map(c => c.countryCode)).size / cs.length;
    const score = WEIGHTS.affordability * affordability + WEIGHTS.utilization * utilization + WEIGHTS.convenience * convenience + WEIGHTS.quality * quality + WEIGHTS.wow * wow + WEIGHTS.countries * countries;
    if (!best || score > best.score) best = { group: g, variant: v, score, tier, cost: { cached, p50, p75 }, use, parts: { affordability, utilization, convenience, quality, wow, countries } };
  }
  return best;
}

// "85-90" (share of the entered budget) -> share of spendable (entered minus 10% reserve),
// the same convention as the optimizer's FARE_MAP_TARGET_BAND.
function bestUseBand(text = '85-90') {
  const m = String(text || '85-90').match(/^(\d{2})-(\d{2,3})$/), lo = m ? Number(m[1]) / 100 : 0.85, hi = m ? Number(m[2]) / 100 : 0.9;
  return lo >= 0.5 && hi <= 1 && lo < hi ? [Math.min(1, lo / 0.9), Math.min(1, hi / 0.9)] : [0.85 / 0.9, 1];
}

// Similarity for diversity (MMR): same city 1, same country 0.6, same region 0.3, per pair.
function similarity(a, b, cities) {
  const ca = a.variant.order.map(c => cities.get(c)), cb = b.variant.order.map(c => cities.get(c));
  let s = 0;
  for (const x of ca) { let m = 0; for (const y of cb) m = Math.max(m, x.cityId === y.cityId ? 1 : x.countryCode === y.countryCode ? 0.6 : x.region === y.region ? 0.3 : 0); s += m; }
  return s / ca.length;
}

// Ranked, diversified retrieval for one request. `seen` = group ids already shown to this
// visitor; they are skipped until fewer than `pageSize` unseen opportunities remain, then the
// cycle restarts (reported in `cycleRestarted`).
function retrieve(catalogue, request) {
  const { cities, groups, model } = catalogue;
  const req = { spendUsd: request.budgetUsd * 0.9, band: bestUseBand(request.targetBand), party: request.party || party(request), pageSize: request.pageSize || 3, lambda: request.lambda ?? 0.7, // With a calibration model, opportunities whose expected (p50) price exceeds the
    // spendable amount are kept in the catalogue but not shown unless asked for.
    tiers: request.tiers || (model && !request.includeCachedOnly ? ['robust', 'likely'] : null) };
  const scored = [];
  const failed = new Set(request.failed || []);
  for (const g of groups.values()) {
    if (failed.has(g.id) || (request.sizes && !request.sizes.includes(g.size))) continue;
    const s = scoreGroup(g, req, cities, model); if (s && (!req.tiers || req.tiers.includes(s.tier))) scored.push(s);
  }
  scored.sort((a, b) => b.score - a.score || a.group.key.localeCompare(b.group.key));
  const seen = new Set(request.seen || []);
  let pool = scored.filter(s => !seen.has(s.group.id)), cycleRestarted = false;
  // minUnseen: how many unseen groups must remain before the cycle restarts (default: a page).
  if (pool.length < Math.min(request.minUnseen ?? req.pageSize, req.pageSize) && scored.length) { pool = scored.slice(); cycleRestarted = true; }
  // MMR over the pool for the page only: O(page x pool).
  const page = [];
  while (page.length < req.pageSize && pool.length) {
    let bi = 0, bv = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const sim = page.length ? Math.max(...page.map(p => similarity(pool[i], p, cities))) : 0;
      const v = req.lambda * pool[i].score - (1 - req.lambda) * sim;
      if (v > bv) { bv = v; bi = i; }
    }
    page.push(pool.splice(bi, 1)[0]);
  }
  return { page, eligible: scored.length, unseen: scored.filter(s => !seen.has(s.group.id)).length, cycleRestarted, spendUsd: req.spendUsd };
}

module.exports = { VERSION, DEFAULTS, WEIGHTS, bestUseBand, buildLegIndex, enumerate, uncertaintyModel, variantCost, party, evidence, scoreGroup, retrieve, similarity, _internal: { km, quantile, hash, dayNum, isoDay, lowerBound, legQualityOk } };
