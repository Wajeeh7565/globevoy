'use strict';
// GV-REC-V2 scalability: how the planner searches worldwide coverage (about 444 destinations, up to 180 days)
// without enumerating all of it, and how it says what it did.
//
// 1. Admissible candidate pruning. A city can be part of a feasible trip only if
//      cheapest flight into it + cheapest stay of its minimum nights + cheapest flight out of it  <=  limit
//    (means, over every date and every other city or home). Dropping a city that fails this never loses a feasible
//    trip: the chance-constraint quantile of a sum is at least its mean for alpha >= 0.5 and spreads up to
//    2 x z_alpha (all spreads used here are far below that).
// 2. Adaptive candidate selection and progressive expansion. Surviving cities are ordered by value per lowest
//    possible cost; the DP runs on the best `stages[0]` (default 20) cities, then 40, 80, ... while time remains,
//    each stage including the last; a stage predicted to fit in half the time left is jumped to directly. Prices (fares, stays) are memoised on the instance and reused by every stage;
//    DP labels are not reused, because dominance depends on the candidate set.
// 3. Adaptive dates. With long windows the first departure is limited, per city, to its cheapest
//    `datesPerMonth` dates in each month (the return and intercity dates stay free).
// 4. Time and memory bounds. Each stage has the remaining deadline and a label cap; when a stage is cut short
//    the bounded beam (same expansion) runs on that stage's candidates and its trips join the result.
// 5. Honest scope. `scope.optimality` is
//      'exact'                   every surviving city, every neighbour, every date, no cut: optimal for the data
//      'exact-within-candidates' the DP finished, but on fewer cities / neighbours / dates than exist
//      'truncated'               a stage was cut (deadline or label cap); results are the best found, not optimal
//    Nothing that is restricted or truncated is ever reported as globally optimal.
const core = require('./planner-core');
const { createDateSelector } = require('./date-evidence');
const { quantile } = core._internal;
const DAY = 86400000;
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

function memoise(instance) {
  const f = new Map(), s = new Map();
  // Instances without restrict (synthetic tests): a view that filters the instance's own neighbours.
  const restrict = instance.restrict || ((codes, k) => { const keep = new Set(codes); const sub = new Map([...instance.cities].filter(([c]) => keep.has(c)));
    return { ...instance, cities: sub, neighbours: c => instance.neighbours(c).filter(x => x === instance.origin || sub.has(x)).slice(0, c === instance.origin ? Infinity : k) }; });
  return { ...instance, restrict, fare: (a, b, d) => { const k = a + '>' + b + '@' + d; if (!f.has(k)) f.set(k, instance.fare(a, b, d)); return f.get(k); },
    stay: (c, d, n) => { const k = c + '@' + d + '#' + n; if (!s.has(k)) s.set(k, instance.stay(c, d, n)); return s.get(k); } };
}
const mean = x => x ? Math.exp(x.mu + x.sd * x.sd / 2) : Infinity;

// Lower bounds per city over the whole window: cheapest in, cheapest out, cheapest minimum stay.
function bounds(inst, opts) {
  const last = addDays(inst.dates[inst.dates.length - 1], opts.maxDays), allDates = [];
  for (let d = inst.dates[0]; d <= last; d = addDays(d, 1)) allDates.push(d);
  const months = [...new Set(allDates.map(d => d.slice(0, 7)))];
  const codes = [...inst.cities.keys()], nodes = [inst.origin, ...codes], out = new Map();
  for (const c of codes) {
    let inMin = Infinity, outMin = Infinity; const bestStart = new Map();
    // First-leg dates (also a valid inbound floor when no fare-floor is available).
    for (const d of inst.dates) { const fi = inst.fare(inst.origin, c, d); if (fi) { const m = mean(fi), mk = d.slice(0, 7); if (!bestStart.has(mk)) bestStart.set(mk, []); bestStart.get(mk).push([d, m]); } }
    if (inst.fareFloor) { inMin = inst.fareFloor(c, 'in'); outMin = inst.fareFloor(c, 'out'); }
    else for (const o of nodes) if (o !== c) for (const d of allDates) {
      const fi = inst.fare(o, c, d); if (fi) { const m = mean(fi); if (m < inMin) inMin = m; }
      const fo = inst.fare(c, o, d); if (fo) { const m = mean(fo); if (m < outMin) outMin = m; }
    }
    const city = inst.cities.get(c);
    const stayMin = Math.min(...months.map(m => mean(inst.stay(c, m + '-15', city.minNights || 1))));
    const lb = inMin + outMin + stayMin;
    const bestValue = Math.max(...months.map(m => city.value(m)));
    out.set(c, { lb, inMin, outMin, stayMin, bestValue, starts: bestStart });
  }
  return out;
}

function search(instance, query, options = {}) {
  const t0 = Date.now();
  const o = { ...core.DEFAULTS, stages: [20, 40, 80, 160, 320, 640], neighbourCount: 10, deadlineMs: 3000, datesPerMonth: 0, algorithm: 'pareto-dp', maxLabels: 4e5, ...options };
  const deadlineAt = t0 + o.deadlineMs, limit = query.budgetUsd * o.limitShare;
  const inst = memoise(instance);
  const b = bounds(inst, o);
  const survivors = [...b].filter(([, x]) => Number.isFinite(x.lb) && x.lb <= limit);
  const pruned = b.size - survivors.length;
  survivors.sort((x, y) => (y[1].bestValue / y[1].lb) - (x[1].bestValue / x[1].lb) || (x[0] < y[0] ? -1 : 1));
  const ranked = survivors.map(([c]) => c);
  const datesFor = o.datesPerMonth > 0 ? c => [...b.get(c).starts.values()]
    .map(list => list.sort((x,y) => x[1]-y[1]).map(([date]) => date)) : null;
  const startDates = datesFor ? c => datesFor(c).flatMap(days => days.slice(0,o.datesPerMonth)).sort() : null;
  // Share the evaluation allowance across progressive stages.
  const evidenceDeadline = Math.min(deadlineAt - 100, Date.now() + 60);
  const swappedStarts = o.dateEvidenceGuard && datesFor ? new Set() : null;
  const stages = [], all = new Map();
  let lastFull = null, cut = null;
  const sizes = [...o.stages.filter(n => n < ranked.length), ranked.length].filter((n, i, a) => n > 0 && a.indexOf(n) === i);
  // Progressive expansion with stage skipping: after a stage of n cities took t ms, jump to the largest later stage N
  // whose predicted time t x sqrt(N/n) fits half of the time left. Neighbours are capped (neighbourCount), so labels
  // grow far slower than the cities: measured 20 -> 300 cities, 65k -> 85k labels, 0.37 -> 0.76 s (exponent ~0.3).
  for (let si = 0; si < sizes.length; si++) {
    let n = sizes[si];
    if (Date.now() >= deadlineAt) { cut = cut || 'deadline'; break; }
    const prev = stages.at(-1);
    if (prev && !prev.truncated) { const left = deadlineAt - Date.now(); let j = si;
      for (let k = sizes.length - 1; k > si; k--) if (Math.max(1, prev.ms) * Math.sqrt(sizes[k] / prev.cities) <= left / 2) { j = k; break; }
      if (j > si) { si = j; n = sizes[j]; } }
    const cand = ranked.slice(0, n);
    const view = { ...inst.restrict(cand, o.neighbourCount), fare: inst.fare, stay: inst.stay, ...(startDates ? { startDates } : {}) };
    if (swappedStarts && Date.now() < evidenceDeadline) {
      const select = createDateSelector(view, o, limit, evidenceDeadline);
      const selectedByCity = new Map();
      view.startDates = c => {
        if (!selectedByCity.has(c)) selectedByCity.set(c, datesFor(c).flatMap(days => {
          const selected = select(c, days, o.datesPerMonth);
          const added=selected.find(date=>!days.slice(0,o.datesPerMonth).includes(date));
          if (added) swappedStarts.add(c+':'+added);
          return selected;
        }).sort());
        return selectedByCity.get(c);
      };
    }
    const run = (o.algorithm === 'beam' ? core.beamSearch : core.paretoDp)(view, query, { ...o, deadlineAt });
    const stage = { cities: n, algorithm: run.algorithm, ms: run.ms, labels: run.stats.labels, truncated: run.stats.truncated, trips: run.stats.trips };
    let used = run;
    if (run.stats.truncated && o.algorithm !== 'beam') {
      const beam = core.beamSearch(view, query, { ...o, deadlineAt: Math.max(deadlineAt, Date.now() + 300) });
      stage.beamFallback = { ms: beam.ms, trips: beam.stats.trips, truncated: beam.stats.truncated };
      for (const t of beam.all) all.set(t.key + t.start, { ...t, foundBy: 'beam-fallback' });
    }
    for (const t of used.all) { const k = t.key + t.start; if (!all.has(k) || all.get(k).utility < t.utility) all.set(k, { ...t, foundBy: run.algorithm }); }
    stages.push(stage);
    if (run.stats.truncated) { cut = run.stats.truncated; break; }
    lastFull = n;
  }
  const trips = [...all.values()];
  const best = trips.reduce((x, t) => !x || t.utility > x.utility ? t : x, null);
  const fullNeighbours = o.neighbourCount >= ranked.length;
  const optimality = cut ? 'truncated' : lastFull === ranked.length && fullNeighbours && !startDates ? 'exact' : 'exact-within-candidates';
  const byShape = {}; for (const t of trips) { const k = t.cities.length; if (!byShape[k] || t.utility > byShape[k].utility) byShape[k] = t; }
  return { ms: Date.now() - t0, best, all: trips, byShape, pareto: core.paretoFront(trips), limitUsd: Math.round(limit * 100) / 100, alpha: o.alpha,
    scope: { optimality, truncated: cut, destinations: b.size, admissible: ranked.length, prunedByBound: pruned, searchedCities: lastFull ?? (stages.at(-1)?.cities || 0),
      neighbourCount: o.neighbourCount, datesPerMonth: o.datesPerMonth || 'all', windowDays: instance.dates.length, stages, deadlineMs: o.deadlineMs,
      ...(swappedStarts ? { dateEvidenceSwaps: swappedStarts.size } : {}) } };
}

module.exports = { search, bounds, memoise };
