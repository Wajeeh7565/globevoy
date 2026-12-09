'use strict';
// GV-REC-V2-INTEGRATION: one per-date fare view for the V2 planner over every permitted discovery source.
//   ignav-calendar        per-date cells from the calendar matrix (Ignav cheapest-dates; storage permitted)
//   serpapi-explore/deals per-date rows from SerpApi discovery (fresh per search; needs SerpApi permission to be on)
//   travelpayouts-cached  the fare map's cached rows (existing travel data): one observed date per route and month
// Every price is one adult, one way, USD (the sources' own basis after price-basis normalisation upstream).
//
// Precedence for a (from, to, date), best first, so a fresher, date-exact observation always wins:
//   1 fresh calendar cell   2 cached row observed on that date   3 SerpApi row on that date
//   4 stale calendar cell (+10% planning margin)   5 cached month-cheapest moved to another date (x1.3, as the
//   current engine plans an estimated date; flagged dateEstimated)
//   6 return-flight coverage (`home` set): a flight home from a city with no observed return is planned from the
//     outbound direction on that date (home > city) x MIRROR (1.15), flagged mirrored and dateEstimated, as the
//     current engine plans mirrored returns. Cached data is filed by origin, so most destinations have no
//     observed return; without this the planner could only use the ~24 cities whose own partitions are read.
// Codes: the planner's codes (fare-map metro codes such as YTO). `alias` maps provider airport codes (YYZ) to them.
const { maxAgeMs } = require('../calendar/calendar-matrix');
const DATE_BUFFER = 1.3, STALE_MARGIN = 0.1, MIRROR = 1.15;
const RANK = { 'calendar-fresh': 1, serpapi: 3, 'cached-exact': 2, 'calendar-stale': 4, 'cached-month': 5 };

function createFareBook({ nowMs = Date.now(), alias = c => c, maxStaleFactor = 2, home = null } = {}) {
  const exact = new Map();   // from>to@date -> best candidate
  const monthly = new Map(); // from>to@YYYY-MM -> cheapest cached row
  const pairs = new Map();   // from -> Map(to -> [prices])
  const stats = { calendar: 0, serpapi: 0, cached: 0, rejected: 0 };
  const minIn = new Map(), minOut = new Map(); // lowest one-adult price into / out of each code, any date, any source
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const remember = (from, to, price) => {
    if (!(minIn.get(to) <= price)) minIn.set(to, price); if (!(minOut.get(from) <= price)) minOut.set(from, price); if (!pairs.has(from)) pairs.set(from, new Map()); const m = pairs.get(from); if (!m.has(to)) m.set(to, []); m.get(to).push(price); };
  // A city-code fare (fare-city-codes.js) never displaces an exact market-code fare of the same rank on the same date.
  const cityCode = c => c?.fareCodeKind === 'city-code';
  function offer(key, cand) {
    const cur = exact.get(key);
    if (cur && RANK[cand.kind] === RANK[cur.kind] && cityCode(cand) !== cityCode(cur)) { if (cityCode(cur)) exact.set(key, cand); return; }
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
        observedAt: c.observedAt, freshness: stale ? 'stale' : 'fresh', dateEstimated: false });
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
      // Calendar cells loaded from the bucket arrive as rows (calendar-collector calendarRows, merged into the search's
      // discovery rows): kept as Ignav calendar prices with their freshness, exactly as addCalendar would, so they are
      // never taken for cached Travelpayouts fares (whose calibration would mark them up). priceUsd already carries the
      // stale margin; observedPriceUsd is the observed price.
      if (r.source === 'ignav-calendar') {
        const stale = r.freshness === 'stale' || r.stale === true, observed = Number(r.observedPriceUsd) > 0 ? Number(r.observedPriceUsd) : price;
        offer(`${from}>${to}@${date}`, { kind: stale ? 'calendar-stale' : 'calendar-fresh', source: 'ignav-calendar', priceUsd: price, observedPriceUsd: observed,
          stops: Number.isFinite(r.stops) ? r.stops : null, durationMinutes: Number.isFinite(r.durationMinutes) ? r.durationMinutes : null, observedAt: r.observedAt || null,
          freshness: stale ? 'stale' : 'fresh', dateEstimated: false });
        remember(from, to, observed); stats.calendar++; continue;
      }
      // GV-REC-V2-DATEPASS: Travelpayouts date-pass rows (month-matrix, D# partitions): a cached observation on that
      // exact date and in that direction, with the provider's stops and duration. Same rank as a cached row observed
      // on that date; their own source name, so their use and accuracy can be measured apart.
      const serp = String(r.source || '').startsWith('serpapi-');
      if (serp && (!(r.estimateOnly === true) || RANK[exact.get(`${from}>${to}@${date}`)?.kind] < RANK.serpapi)) continue;
      const datePass = r.source === 'travelpayouts-month-matrix' || r.source === 'travelpayouts-date-pass';
      if (datePass) stats.datePass = (stats.datePass || 0) + 1;
      const base = { source: serp ? r.source : datePass ? 'travelpayouts-date-pass' : 'travelpayouts-cached', priceUsd: price, observedPriceUsd: price, stops: Number.isFinite(r.stops) ? r.stops : null,
        durationMinutes: Number.isFinite(r.durationMinutes) ? r.durationMinutes : null, observedAt: r.observedAt || null, freshness: 'fresh', dateEstimated: false,
        ...(serp ? { estimateOnly: true } : {}),
        ...(r.fareCodeKind === 'city-code' ? { fareCodeKind: 'city-code', fareCode: r.fareDestinationCode || r.fareOriginCode } : {}) };
      offer(`${from}>${to}@${date}`, { ...base, kind: serp ? 'serpapi' : 'cached-exact' });
      if (!serp) { const mk = `${from}>${to}@${date.slice(0, 7)}`; const cur = monthly.get(mk);
        const better = !cur || (cityCode(cur) !== cityCode(base) ? cityCode(cur) : price < cur.priceUsd);
        if (better) monthly.set(mk, { ...base, departureDate: date }); }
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
    // GV-REC-V2-V50: a fare filed under a city code (fare-city-codes.js) never seeds a mirrored return.
    if (back && back.fareCodeKind === 'city-code') return null;
    return back ? { ...back, kind: 'mirrored', priceUsd: back.priceUsd * MIRROR, mirrored: true, dateEstimated: true, monthCheapestUsd: back.monthCheapestUsd || back.priceUsd } : null;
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
  const api = { addCalendar, addRows, lookup, coverage, floor, stats, origins: () => [...pairs.keys()] };
  return api;
}

module.exports = { createFareBook, DATE_BUFFER, STALE_MARGIN, MIRROR, RANK };
