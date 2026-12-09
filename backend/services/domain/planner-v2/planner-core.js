'use strict';
const { createBoundedArchive, tripSummary } = require('./candidate-archive');
// GV-REC-V2-012: joint trip planner. Chooses destinations, the number of cities (1..maxCities), their order, the
// departure and return dates, every intercity date and the nights in each city together, pricing flights and stays
// as distributions and keeping a trip only if P(total <= limit) >= alpha (chance constraint).
//
// Two searches over the same expansion, for comparison (planner-experiments):
//   pareto-dp  label-setting dynamic programming. A label is a partial trip ending on arrival in a city:
//              key = (current city, arrival date, set of cities visited). Within a key a label is kept unless another
//              dominates it on ALL of: mean cost, cost variance, utility (stops are inside utility), and days used:
//              the dominating label started no earlier, and either on the same day or with the minimum trip length
//              already reached, so every extension of the dominated label is also open to it.
//              So the state is never "the cheapest route to each city and date": a dearer label with more
//              utility, less price risk or a different visited set survives. Exact for the instance given (no
//              width parameter); a global label cap only guards memory and is reported if reached.
//              Option `epsilon` (default 0 = exact): epsilon-dominance, where a label is also dropped when another is
//              within (1+eps) on mean cost, (1+eps)^2 on variance and eps on utility. The loss is bounded per city
//              (at most about (1+eps)^cities on cost); feasibility is never relaxed, since every kept label is checked
//              on its own values.
//   beam       bounded beam search: the same expansion, but after each city only the `width` best partial trips
//              by a score (utility minus a cost penalty) survive. Fast, tuning-sensitive, may miss the optimum.
//
// Instance (planner-instance.js builds it from the calendar matrix, calibration, hotel prior and catalogue):
//   origin, dates (departure window, ISO days), cities Map(code -> { code, countryCode, value(month), minNights,
//   maxNights, depth }), neighbours(code) -> codes, fare(from, to, date) -> { mu, sd, medianUsd, stops, source } | null
//   (party total), stay(code, checkIn, nights) -> { mu, sd, medianUsd, tier } | null (party total).
// Costs combine by adding means and variances (independent components); P(total <= L) and quantiles use the
// Fenton-Wilkinson lognormal of the sum (price-calibration.js).
const DAY = 86400000;
// Day arithmetic is the hot path of the expansion: ISO days are mapped to integer day numbers once and memoised.
const dayNo = new Map(), isoOf = new Map();
function dayIndex(iso) { let n = dayNo.get(iso); if (n === undefined) { n = Math.round(Date.parse(iso + 'T00:00:00Z') / DAY); dayNo.set(iso, n); isoOf.set(n, iso); } return n; }
function isoDay(n) { let iso = isoOf.get(n); if (iso === undefined) { iso = new Date(n * DAY).toISOString().slice(0, 10); isoOf.set(n, iso); dayNo.set(iso, n); } return iso; }
const addDays = (iso, n) => isoDay(dayIndex(iso) + n);
const daysBetween = (a, b) => dayIndex(b) - dayIndex(a);

function erf(x) { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); }
const normCdf = z => 0.5 * (1 + erf(z / Math.SQRT2));
function invNorm(p) { let lo = -8, hi = 8; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (normCdf(m) < p) lo = m; else hi = m; } return (lo + hi) / 2; }
const moments = c => { const mean = Math.exp(c.mu + c.sd * c.sd / 2); return { mean, variance: (Math.exp(c.sd * c.sd) - 1) * mean * mean }; };
// Fenton-Wilkinson quantile of a sum with mean m and variance v.
function quantile(m, v, z) { if (m <= 0) return 0; const s2 = Math.log(1 + v / (m * m)); return Math.exp(Math.log(m) - s2 / 2 + z * Math.sqrt(s2)); }
function probWithin(m, v, limit) { if (m <= 0) return 1; if (limit <= 0) return 0; const s2 = Math.log(1 + v / (m * m)); return normCdf((Math.log(limit) - (Math.log(m) - s2 / 2)) / Math.sqrt(s2)); }

const DEFAULTS = Object.freeze({ maxCities: 3, minDays: 4, maxDays: 14, alpha: 0.8, limitShare: 0.9, stopPenalty: 0.25, legPenalty: 0.15,
  beamWidth: 200, beamCostWeight: 1, maxLabels: 2e6, epsilon: 0, deadlineAt: null, topN: 6, diversity: 0.35, minNightsFloor: 1, keepTop: 400 });

// Complete trips: only the exact Pareto front (planning cost, utility) and the `keepTop` best by utility are kept,
// which is all ranking and diversification use; millions of complete trips are never held in memory.
function createArchive(keepTop) {
  let top = [], front = [];
  function add(l, planning) {
    l.planning = planning;
    top.push(l);
    if (top.length > 2 * keepTop) top = top.sort((a, b) => b.u - a.u).slice(0, keepTop);
    if (front.some(x => x.planning <= planning && x.u >= l.u)) return;
    front = front.filter(x => !(planning <= x.planning && l.u >= x.u)); front.push(l);
  }
  const labels = () => { const set = new Set([...top.sort((a, b) => b.u - a.u).slice(0, keepTop), ...front]); return [...set]; };
  return { add, labels };
}

function archiveFor(instance, query, search) {
  const { archivePolicy, archiveAccept, archiveThemes = [], keepTop } = search.o;
  if (!archivePolicy) return createArchive(keepTop);
  return createBoundedArchive({ capacity: keepTop, policy: archivePolicy, summarize(label) {
    const trip = tripFrom(label, query, search);
    if (archiveAccept && !archiveAccept(trip)) {
      search.stats.archiveRejected = (search.stats.archiveRejected || 0) + 1;
      return null;
    }
    return tripSummary(trip, instance.cities, archiveThemes);
  } });
}

function concaveNights(n, depth) { let g = 0, w = 1; for (let i = 0; i < n; i++) { g += w; w *= depth; } return g; }

function createSearch(instance, query, opts) {
  const o = { ...DEFAULTS, ...opts };
  const limit = query.budgetUsd * o.limitShare, z = invNorm(o.alpha);
  // truncated: null (search ran to completion) | 'label-cap' | 'deadline'. A truncated search is never exact.
  const stats = { labels: 0, expanded: 0, dominated: 0, prunedBudget: 0, complete: 0, capped: false, truncated: null };
  const deadlineAt = Number(o.deadlineAt) || null;
  const outOfTime = () => { if (deadlineAt && (stats.expanded & 63) === 0 && Date.now() > deadlineAt) { stats.truncated = stats.truncated || 'deadline'; } return stats.truncated === 'deadline'; };
  const fareCache = new Map(), stayCache = new Map();
  // Nested caches (from -> to -> date, city -> nights -> date): the hot path builds no key strings.
  const sub = (m, k) => { let x = m.get(k); if (!x) { x = new Map(); m.set(k, x); } return x; };
  const fare = (a, b, d) => { const m = sub(sub(fareCache, a), b); let f = m.get(d); if (f === undefined) { const r = instance.fare(a, b, d); f = r ? { ...r, ...moments(r) } : null; m.set(d, f); } return f; };
  const stay = (c, d, n) => { const m = sub(sub(stayCache, c), n); let x = m.get(d); if (x === undefined) { const r = instance.stay(c, d, n); x = r ? { ...r, ...moments(r) } : null; m.set(d, x); } return x; };
  const valueCache = new Map();
  const cityValue = (c, city, month) => { const m = sub(valueCache, c); let v = m.get(month); if (v === undefined) { v = city.value(month); m.set(month, v); } return v; };
  // Admissible lower bound on what is still to pay from a city: the cheapest flight home on any date (mean, no variance).
  const homeFloor = new Map();
  const lastDate = addDays(instance.dates[instance.dates.length - 1], o.maxDays);
  function floorHome(c) {
    if (!homeFloor.has(c)) { let best = Infinity; for (let d = instance.dates[0]; d <= lastDate; d = addDays(d, 1)) { const f = fare(c, instance.origin, d); if (f && f.mean < best) best = f.mean; } homeFloor.set(c, best); }
    return homeFloor.get(c);
  }
  let cheapestHome;
  function feasibleBound(m, v, c, visitedCount) {
    let lb = floorHome(c);
    if (instance.allowOnwardWithoutDirectReturn && visitedCount < o.maxCities) {
      // A schedule-fed open jaw can end at a different city. Its eventual return fare is at
      // least the cheapest priced return in the instance. Later stays and legs can only add cost.
      cheapestHome ??= [...instance.cities.keys()].reduce((min, code) => Math.min(min, floorHome(code)), Infinity);
      lb = Math.min(lb, cheapestHome);
    }
    return Number.isFinite(lb) && quantile(m + lb, v, z) <= limit;
  }
  const legValue = f => -(o.legPenalty + o.stopPenalty * (Number.isFinite(f.stops) ? f.stops : 0.5));

  function startLabels() {
    const out = [];
    // instance.startDates(city), when given, limits the first departure to some dates per city (adaptive dates);
    // otherwise every date of the window.
    for (const c of instance.neighbours(instance.origin)) for (const d0 of (instance.startDates ? instance.startDates(c) : instance.dates)) {
      if (!instance.cities.has(c)) continue;
      const f = fare(instance.origin, c, d0); if (!f) continue;
      const l = { start: d0, city: c, date: f.schedule?.arrivalDate ?? d0, visited: [c], vk: c, m: f.mean, v: f.variance, u: legValue(f), stops: f.stops || 0, parent: null, prev: instance.origin, inFare: f, inDate: d0, step: { kind: 'leg', from: instance.origin, to: c, date: d0, fare: f } };
      if (!feasibleBound(l.m, l.v, c, 1)) { stats.prunedBudget++; continue; }
      out.push(l);
    }
    return out;
  }

  // All successors of an arrival label: stay n nights, then fly home (complete) or on to an unvisited city.
  function expand(l, onComplete, onLabel, retainRoute) {
    if (outOfTime()) return;
    stats.expanded++;
    const city = instance.cities.get(l.city), month = l.date.slice(0, 7);
    const lo = Math.max(o.minNightsFloor, city.minNights || 1), hi = city.maxNights || 7;
    // GV-REC-V2-FIX-4: instance.stayRule (planner-v2/feasibility.js) gives the fewest nights the final itinerary guard
    // accepts for this stop, given the flights into and out of it and an overnight arrival. A stay below it is skipped
    // (the search lengthens the stay instead); without a rule, behaviour is unchanged.
    const rule = instance.stayRule || null, needCache = rule ? new Map() : null;
    const need = (to, f, dep) => {
      const k = to + '|' + (f.stops ?? '?') + '|' + (f.durationMinutes || '') + (f.schedule ? '|' + f.schedule.departure : '');
      let x = needCache.get(k);
      if (x === undefined) { x = rule.minNights(l.prev, l.city, to, l.inFare, f, l.inDate, dep); needCache.set(k, x); }
      return x;
    };
    let routeBest, routeCost;
    for (let n = lo; n <= hi; n++) {
      const dep = addDays(l.date, n), used = daysBetween(l.start, dep);
      if (used > o.maxDays) break;
      const s = stay(l.city, l.date, n); if (!s) continue;
      const m1 = l.m + s.mean, v1 = l.v + s.variance, u1 = l.u + cityValue(l.city, city, month) * concaveNights(n, city.depth || 0.85);
      const home = fare(l.city, instance.origin, dep);
      const end = home?.schedule?.arrivalDate ?? dep;
      const totalDays = daysBetween(l.start, end);
      if (home && totalDays >= o.minDays && totalDays <= o.maxDays && (!rule || n >= need(instance.origin, home, dep))) {
        const m2 = m1 + home.mean, v2 = v1 + home.variance;
        const q2 = quantile(m2, v2, z);
        if (q2 <= limit) {
          const complete = { ...l, m: m2, v: v2, u: u1 + legValue(home), stops: l.stops + (home.stops || 0), end, parent: l,
            steps: [{ kind: 'stay', city: l.city, checkIn: l.date, nights: n, stay: s }, { kind: 'leg', from: l.city, to: instance.origin, date: dep, fare: home }] };
          onComplete(complete, q2);
          if (retainRoute && (!routeBest || complete.u > routeBest.u || (complete.u === routeBest.u && q2 < routeCost))) {
            routeBest = complete;
            routeCost = q2;
          }
        } else stats.prunedBudget++;
      }
      if (l.visited.length >= o.maxCities) continue;
      let thirdChoices = 0;
      for (const c2 of instance.neighbours(l.city)) {
        if (l.visited.length === 2 && thirdChoices >= (o.thirdCityWidth ?? Infinity)) break;
        if (c2 === instance.origin || l.visited.includes(c2) || !instance.cities.has(c2)) continue;
        const f = fare(l.city, c2, dep); if (!f) continue;
        if (rule && n < need(c2, f, dep)) continue;
        const m2 = m1 + f.mean, v2 = v1 + f.variance;
        if (!feasibleBound(m2, v2, c2, l.visited.length + 1)) { stats.prunedBudget++; continue; }
        thirdChoices++;
        const visited = [...l.visited, c2];
        onLabel({ start: l.start, city: c2, date: f.schedule?.arrivalDate ?? dep, visited, vk: visited.length > 1 ? [...visited].sort().join(',') : c2, m: m2, v: v2, u: u1 + legValue(f), stops: l.stops + (f.stops || 0), parent: l, prev: l.city, inFare: f, inDate: dep,
          steps: [{ kind: 'stay', city: l.city, checkIn: l.date, nights: n, stay: s }, { kind: 'leg', from: l.city, to: c2, date: dep, fare: f }] });
      }
    }
    // Every completion of this arrival label has the same ordered route. The
    // incumbent archive saw them all. Only the best competes for route retention.
    if (routeBest) retainRoute(routeBest, routeCost);
  }
  return { o, limit, z, stats, startLabels, expand };
}

function tripFrom(label, query, s) {
  const steps = [];
  for (let l = label; l; l = l.parent) { if (l.steps) steps.unshift(...l.steps); else if (l.step) steps.unshift(l.step); }
  const legs = steps.filter(x => x.kind === 'leg').map(x => ({ from: x.from, to: x.to, date: x.date, medianUsd: x.fare.medianUsd, mu: x.fare.mu, sd: x.fare.sd, stops: x.fare.stops ?? null, source: x.fare.source || null,
    perPassengerUsd: x.fare.perPassengerUsd ?? null, durationMinutes: x.fare.durationMinutes ?? null, dateEstimated: !!x.fare.dateEstimated, mirrored: !!x.fare.mirrored, monthCheapestUsd: x.fare.monthCheapestUsd ?? null,
    freshness: x.fare.freshness ?? null, calibrated: !!x.fare.calibrated, observedPriceUsd: x.fare.observedPriceUsd ?? null, observedAt: x.fare.observedAt ?? null,
    ...(x.fare.schedule ? { schedule: x.fare.schedule } : {}), estimateOnly: true, verificationRequired: true }));
  const stays = steps.filter(x => x.kind === 'stay').map(x => ({ city: x.city, checkIn: x.checkIn, nights: x.nights, medianUsd: x.stay.medianUsd, mu: x.stay.mu, sd: x.stay.sd, tier: x.stay.tier || null,
    nightlyUsd: x.stay.nightlyUsd ?? null, source: x.stay.source || null, priorLevel: x.stay.priorLevel || null,
    currency: x.stay.currency || 'USD', occupancyBasis: x.stay.occupancyBasis || null, taxBasis: x.stay.taxBasis || null,
    ...(x.stay.evidenceAgeDays ? { evidenceAgeDays: x.stay.evidenceAgeDays } : {}),
    ...(Array.isArray(x.stay.assumptions) && x.stay.assumptions.length ? { assumptions: x.stay.assumptions } : {}),
    estimateOnly: true, verificationRequired: true }));
  const r = v => Math.round(v * 100) / 100;
  return { cities: stays.map(x => x.city), stays, legs, start: label.start, end: label.end, days: daysBetween(label.start, label.end), utility: Number(label.u.toFixed(4)),
    meanUsd: r(label.m), p10Usd: r(quantile(label.m, label.v, -1.2816)), p50Usd: r(quantile(label.m, label.v, 0)), p90Usd: r(quantile(label.m, label.v, 1.2816)),
    planningUsd: r(quantile(label.m, label.v, s.z)), pWithinLimit: Number(probWithin(label.m, label.v, s.limit).toFixed(4)), stops: label.stops,
    key: stays.map(x => `${x.city}:${x.checkIn}:${x.nights}`).join('|') };
}

// Pareto front of complete trips on (planning cost lower, utility higher).
function paretoFront(trips) {
  const sorted = [...trips].sort((a, b) => a.planningUsd - b.planningUsd || b.utility - a.utility);
  const out = []; let best = -Infinity;
  for (const t of sorted) if (t.utility > best) { out.push(t); best = t.utility; }
  return out;
}

// Greedy maximal marginal relevance: utility minus similarity to what is already chosen (shared cities, same
// countries, same departure month). Deterministic: ties broken by the trip key.
function diversify(trips, instance, topN, lambda) {
  const country = c => instance.cities.get(c)?.countryCode || c;
  const sim = (a, b) => { const ca = new Set(a.cities), shared = b.cities.filter(c => ca.has(c)).length / Math.max(a.cities.length, b.cities.length);
    const ka = new Set(a.cities.map(country)), sameCountry = b.cities.map(country).some(c => ka.has(c)) ? 1 : 0;
    return 0.6 * shared + 0.3 * sameCountry + 0.1 * (a.start.slice(0, 7) === b.start.slice(0, 7) ? 1 : 0); };
  const pool = [...trips].sort((a, b) => b.utility - a.utility || (a.key < b.key ? -1 : 1));
  const chosen = [], scale = pool.length ? Math.max(1e-9, Math.abs(pool[0].utility)) : 1;
  while (chosen.length < topN && pool.length) {
    let bi = 0, bs = -Infinity;
    pool.forEach((t, i) => { const s = t.utility / scale - lambda * Math.max(0, ...chosen.map(c => sim(c, t))); if (s > bs + 1e-12) { bs = s; bi = i; } });
    chosen.push(pool.splice(bi, 1)[0]);
  }
  return chosen;
}

// Stops are already in utility (leg penalty), so they are not a separate criterion.
function dominatesCost(a, b) { return a.m <= b.m && a.v <= b.v && a.u >= b.u && (a.m < b.m || a.v < b.v || a.u > b.u); }
const dominates = dominatesCost;
// Days: a later start leaves more room under maxDays; minDays is only safe if same start or already reached.
function daysOk(a, b, minDays) { return a.start === b.start || (a.start > b.start && daysBetween(a.start, a.date) >= minDays); }

function paretoDp(instance, query, opts = {}) {
  const t0 = Date.now();
  const s = createSearch(instance, query, opts), { stats } = s;
  const fronts = new Map(); // key -> labels (non-dominated)
  const byDate = new Map(); // arrival date -> keys to expand (label-setting in time order: dates only increase)
  const archive = archiveFor(instance, query, s);
  // With a stay rule (FIX-4) the arrival's previous city is part of the state: it sets the next stay's minimum nights.
  const keyOf = l => l.city + '|' + l.date + '|' + (l.vk ?? [...l.visited].sort().join(',')) + (instance.stayRule ? '|' + l.prev + '|' + (l.inFare?.schedule?.minutes ?? '') + '|' + (l.inFare?.schedule?.stops ?? '') : '');
  const minDays = s.o.minDays;
  const e = Math.max(0, Number(s.o.epsilon) || 0);
  const beats = (a, b) => daysOk(a, b, minDays) && (dominatesCost(a, b) || (a.start !== b.start && a.m === b.m && a.v === b.v && a.u === b.u));
  const covers = (a, b) => e > 0 && daysOk(a, b, minDays) && a.m <= b.m * (1 + e) && a.v <= b.v * (1 + e) ** 2 && a.u >= b.u - e * Math.max(1, Math.abs(b.u));
  function insert(l) {
    if (stats.labels >= s.o.maxLabels) { stats.capped = true; stats.truncated = stats.truncated || 'label-cap'; return; }
    const k = keyOf(l), front = fronts.get(k) || [];
    if (front.some(x => beats(x, l) || covers(x, l) || (x.start === l.start && x.m === l.m && x.v === l.v && x.u === l.u))) { stats.dominated++; return; }
    const kept = front.filter(x => !beats(l, x)); stats.dominated += front.length - kept.length;
    kept.push(l); fronts.set(k, kept); stats.labels++;
    if (!front.length) { if (!byDate.has(l.date)) byDate.set(l.date, new Set()); byDate.get(l.date).add(k); }
  }
  for (const l of s.startLabels()) insert(l);
  const hook = s.o.retainComplete, pricing = { z: s.z, limit: s.limit };
  const materialize = complete => tripFrom(complete, query, pricing);
  const retainRoute = hook && ((l, q) => hook(l, q, materialize));
  const onComplete = (l, q) => {
    archive.add(l, q);
    stats.complete++;
  };
  while (byDate.size && stats.truncated !== 'deadline') {
    const d = [...byDate.keys()].sort()[0], keys = byDate.get(d); byDate.delete(d);
    for (const k of keys) { for (const l of fronts.get(k) || []) s.expand(l, onComplete, insert, retainRoute); fronts.delete(k); }
  }
  const trips = archive.labels().map(l => tripFrom(l, query, s));
  return finish(trips, instance, s, stats, t0, 'pareto-dp');
}

function beamSearch(instance, query, opts = {}) {
  const t0 = Date.now();
  const s = createSearch(instance, query, opts), { stats } = s, W = s.o.beamWidth;
  const score = l => l.u - s.o.beamCostWeight * (quantile(l.m, l.v, s.z) / s.limit) * 10;
  const archive = archiveFor(instance, query, s);
  const hook = s.o.retainComplete, pricing = { z: s.z, limit: s.limit };
  const materialize = complete => tripFrom(complete, query, pricing);
  const retainRoute = hook && ((l, q) => hook(l, q, materialize));
  const onComplete = (l, q) => {
    archive.add(l, q);
    stats.complete++;
  };
  let layer = s.startLabels().sort((a, b) => score(b) - score(a)).slice(0, W);
  stats.labels += layer.length;
  while (layer.length && stats.truncated !== 'deadline') {
    const next = [];
    for (const l of layer) s.expand(l, onComplete, x => next.push(x), retainRoute);
    stats.labels += next.length;
    layer = next.sort((a, b) => score(b) - score(a) || (a.city < b.city ? -1 : 1)).slice(0, W);
  }
  const trips = archive.labels().map(l => tripFrom(l, query, s));
  return finish(trips, instance, s, stats, t0, 'beam');
}

function finish(trips, instance, s, stats, t0, algorithm) {
  const unique = new Map(); for (const t of trips) if (!unique.has(t.key) || unique.get(t.key).utility < t.utility) unique.set(t.key, t);
  const all = [...unique.values()];
  const best = all.reduce((b, t) => !b || t.utility > b.utility ? t : b, null);
  const byShape = {}; for (const t of all) { const k = t.cities.length; if (!byShape[k] || t.utility > byShape[k].utility) byShape[k] = t; }
  return { algorithm, ms: Date.now() - t0, stats: { ...stats, trips: all.length, completeSeen: stats.complete }, limitUsd: Math.round(s.limit * 100) / 100, alpha: s.o.alpha,
    best, byShape, pareto: paretoFront(all), recommended: diversify(all, instance, s.o.topN, s.o.diversity), all };
}

module.exports = { paretoDp, beamSearch, paretoFront, diversify, DEFAULTS, _internal: { quantile, invNorm, moments, probWithin, concaveNights, addDays, daysBetween, dominates } };
