'use strict';
// GV-REC-V2-INTEGRATION: one per-date fare view for the V2 planner over every permitted discovery source.
//   ignav-calendar        per-date cells from the calendar matrix (Ignav cheapest-dates; storage permitted)
//   serpapi-explore/deals per-date rows from SerpApi discovery (fresh per search; needs SerpApi permission to be on)
//   travelpayouts-cached  the fare map's cached rows (existing travel data): one observed date per route and month
// Every price is one adult, one way, USD (the sources' own basis after price-basis normalisation upstream).
//
// Precedence for a (from, to, date), best first, so a fresher, date-exact observation always wins:
//   1 fresh calendar cell   2 SerpApi row on that date   3 cached row observed on that date
//   4 stale calendar cell (+10% planning margin)   5 cached month-cheapest moved to another date (x1.3, as the
//   current engine plans an estimated date; flagged dateEstimated)
//   6 return-flight coverage (`home` set): a flight home from a city with no observed return is planned from the
//     outbound direction on that date (home > city) x MIRROR (1.15), flagged mirrored and dateEstimated, as the
//     current engine plans mirrored returns. Cached data is filed by origin, so most destinations have no
//     observed return; without this the planner could only use the ~24 cities whose own partitions are read.
// Codes: the planner's codes (fare-map metro codes such as YTO). `alias` maps provider airport codes (YYZ) to them.
const { maxAgeMs } = require('../calendar/calendar-matrix');
const DATE_BUFFER = 1.3, STALE_MARGIN = 0.1, MIRROR = 1.15;
const RANK = { 'calendar-fresh': 1, serpapi: 2, 'cached-exact': 3, 'calendar-stale': 4, 'cached-month': 5 };

function createFareBook({ nowMs = Date.now(), alias = c => c, maxStaleFactor = 2, home = null } = {}) {
  const exact = new Map();   // from>to@date -> best candidate
  const inferred = new WeakSet();
  const staleInputs = new WeakSet();
  const monthly = new Map(); // from>to@YYYY-MM -> cheapest cached row
  const pairs = new Map();   // from -> Map(to -> [prices])
  const stats = { calendar: 0, serpapi: 0, cached: 0, rejected: 0 };
  const minIn = new Map(), minOut = new Map(); // lowest one-adult price into / out of each code, any date, any source
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const remember = (from, to, price) => {
    if (!(minIn.get(to) <= price)) minIn.set(to, price); if (!(minOut.get(from) <= price)) minOut.set(from, price); if (!pairs.has(from)) pairs.set(from, new Map()); const m = pairs.get(from); if (!m.has(to)) m.set(to, []); m.get(to).push(price); };
  function offer(key, cand, inferredInput = false, staleInput = false) {
    if (inferredInput) inferred.add(cand);
    if (staleInput) staleInputs.add(cand);
    const cur = exact.get(key);
    if (!cur || RANK[cand.kind] < RANK[cur.kind] || (RANK[cand.kind] === RANK[cur.kind] && cand.priceUsd < cur.priceUsd)) exact.set(key, cand);
  }

  function addCalendar(matrix) {
    for (const c of matrix.toJSON().cells) {
      if (c.date < today) continue;
      const age = nowMs - Date.parse(c.observedAt), limit = maxAgeMs(c.date, nowMs);
      if (!(age <= maxStaleFactor * limit)) { stats.rejected++; continue; }
      const stale = age > limit || c.observedAtKnown === false;
      const from = alias(c.from), to = alias(c.to);
      offer(`${from}>${to}@${c.date}`, { kind: stale ? 'calendar-stale' : 'calendar-fresh', source: 'ignav-calendar', priceUsd: c.priceUsd * (stale ? 1 + STALE_MARGIN : 1),
        observedPriceUsd: c.priceUsd, stops: Number.isFinite(c.stops) ? c.stops : Number.isFinite(c.maxStops) ? c.maxStops : null, durationMinutes: c.durationMinutes ?? null,
        observedAt: c.observedAt, freshness: stale ? 'stale' : 'fresh', dateEstimated: false }, c.observedAtKnown === false);
      remember(from, to, c.priceUsd); stats.calendar++;
    }
    return api;
  }

  // rows: optimizer-style rows { origin, destination, month, departureDate, priceUsd, observedAt, source, stops, durationMinutes }
  function addRows(rows) {
    for (const r of rows || []) {
      const price = Number(r?.priceUsd), date = String(r?.departureDate || '');
      if (!(price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || !r.origin || !r.destination) { stats.rejected++; continue; }
      const from = alias(r.origin), to = alias(r.destination);
      if (from === to) { stats.rejected++; continue; }
      const inferredInput = r.dateEstimated === true || r.mirrored === true || r.syntheticEstimate === true || r.observedAtKnown === false;
      // Calendar cells loaded from the bucket arrive as rows (calendar-collector calendarRows, merged into the search's
      // discovery rows): kept as Ignav calendar prices with their freshness, exactly as addCalendar would, so they are
      // never taken for cached Travelpayouts fares (whose calibration would mark them up). priceUsd already carries the
      // stale margin; observedPriceUsd is the observed price.
      if (r.source === 'ignav-calendar') {
        const stale = r.freshness === 'stale' || r.stale === true, observed = Number(r.observedPriceUsd) > 0 ? Number(r.observedPriceUsd) : price;
        offer(`${from}>${to}@${date}`, { kind: stale ? 'calendar-stale' : 'calendar-fresh', source: 'ignav-calendar', priceUsd: price, observedPriceUsd: observed,
          stops: Number.isFinite(r.stops) ? r.stops : null, durationMinutes: Number.isFinite(r.durationMinutes) ? r.durationMinutes : null, observedAt: r.observedAt || null,
          freshness: stale ? 'stale' : 'fresh', dateEstimated: false }, inferredInput);
        remember(from, to, observed); stats.calendar++; continue;
      }
      const serp = String(r.source || '').startsWith('serpapi-');
      const base = { source: serp ? r.source : 'travelpayouts-cached', priceUsd: price, observedPriceUsd: price, stops: Number.isFinite(r.stops) ? r.stops : null,
        durationMinutes: Number.isFinite(r.durationMinutes) ? r.durationMinutes : null, observedAt: r.observedAt || null, freshness: 'fresh', dateEstimated: false };
      offer(`${from}>${to}@${date}`, { ...base, kind: serp ? 'serpapi' : 'cached-exact' },
        inferredInput || !['travelpayouts-cached','travelpayouts-month-matrix'].includes(r.source),
        r.freshness === 'stale' || r.stale === true);
      if (!serp) { const mk = `${from}>${to}@${date.slice(0, 7)}`; const cur = monthly.get(mk); if (!cur || price < cur.priceUsd) monthly.set(mk, { ...base, departureDate: date }); }
      remember(from, to, price); serp ? stats.serpapi++ : stats.cached++;
    }
    return api;
  }

  // Best estimate for one adult on that date, or null.
  function lookup(from, to, date) {
    const hit = exact.get(`${from}>${to}@${date}`);
    if (hit && RANK[hit.kind] <= RANK['calendar-stale']) return hit;
    const m = monthly.get(`${from}>${to}@${date.slice(0, 7)}`);
    const moved = m && date >= today ? { ...m, kind: 'cached-month', priceUsd: m.priceUsd * DATE_BUFFER, dateEstimated: true, monthCheapestUsd: m.priceUsd } : null;
    const own = hit || moved;
    if (own || !home || to !== home || from === home) return own;
    const back = lookup(home, from, date);
    return back ? { ...back, kind: 'mirrored', priceUsd: back.priceUsd * MIRROR, mirrored: true, dateEstimated: true, monthCheapestUsd: back.monthCheapestUsd || back.priceUsd } : null;
  }

  function evidence(from,to,date) {
    const cell=lookup(from,to,date);
    if (!cell) return 'missing';
    if (cell.mirrored) return 'mirrored';
    const age=nowMs-Date.parse(cell.observedAt);
    if (cell.kind==='calendar-stale' || staleInputs.has(cell)) return 'stale';
    if (inferred.has(cell) || cell.dateEstimated || cell.kind==='serpapi' || !Number.isFinite(age) || age<0) return 'inferred';
    const maxAge=cell.kind==='calendar-fresh' ? maxAgeMs(date,nowMs) : 3*86400000;
    return age>maxAge ? 'stale' : 'observed';
  }

  // Destinations priced from `from`, cheapest median first (for neighbour selection).
  function coverage(from) {
    const out = [];
    for (const [to, prices] of pairs.get(from) || []) { const s = [...prices].sort((a, b) => a - b); out.push({ to, medianUsd: s[Math.floor(s.length / 2)], n: s.length }); }
    return out.sort((a, b) => a.medianUsd - b.medianUsd || (a.to < b.to ? -1 : 1));
  }
  // Admissible floors for candidate pruning (no lookup can be cheaper; cached-month moves are dearer, x1.3).
  const rawMin = (a, b) => { const l = pairs.get(a)?.get(b); return l ? Math.min(...l) : Infinity; };
  const floor = (code, dir) => { const f = (dir === 'in' ? minIn : minOut).get(code) ?? Infinity;
    return dir === 'out' && home && code !== home ? Math.min(f, rawMin(home, code) * MIRROR) : f; };
  const api = { addCalendar, addRows, lookup, evidence, coverage, floor, stats, origins: () => [...pairs.keys()] };
  return api;
}

module.exports = { createFareBook, DATE_BUFFER, STALE_MARGIN, MIRROR, RANK };
