'use strict';
// GV-IGNAV-CALENDAR (GV-REC-V2-010): the fare calendar - lowest one-way price per directed airport pair and
// departure date, with stops, duration and when it was observed. One matrix holds outbound (origin -> X),
// return (X -> origin) and intercity (X -> Y) pairs alike; the future V2 joint planner reads it directly
// (lookup / datesFor), and the current optimizer reads it as estimated fare rows (rowsFor).
//
// Cell contract (what a calendar source must produce; see ignav-calendar-source.js):
//   { from, to, date: 'YYYY-MM-DD', priceUsd (one adult, one way), stops, durationMinutes, observedAt (ISO) }
const DAY = 86400000;

// Freshness policy (V2 strategy, section 4): months 0-2 refreshed weekly, months 3-6 every two weeks, hot pairs
// every 3 days. A cell older than its limit is stale: still readable as a prior, flagged, and due for refresh.
function maxAgeMs(date, nowMs, { hot = false } = {}) {
  if (hot) return 3 * DAY;
  const monthsAhead = (Date.parse(date + 'T00:00:00Z') - nowMs) / (30.4 * DAY);
  return monthsAhead < 3 ? 7 * DAY : 14 * DAY;
}

const iata = v => /^[A-Z]{3}$/.test(String(v || ''));
const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

function createCalendarMatrix() {
  const cells = new Map(); // 'FROM>TO' -> Map(date -> cell)
  const stats = { added: 0, replaced: 0, keptExisting: 0, rejected: 0 };

  // Dedupe: one cell per pair and date. A newer observation replaces an older one (prices move); for the same
  // observation time the cheaper wins (two sources reporting the same moment).
  function put(cell) {
    const price = Number(cell?.priceUsd), at = Date.parse(cell?.observedAt);
    if (!iata(cell?.from) || !iata(cell?.to) || cell.from === cell.to || !isDay(cell.date) || !(price > 0) || !Number.isFinite(at)) { stats.rejected++; return false; }
    const key = cell.from + '>' + cell.to;
    if (!cells.has(key)) cells.set(key, new Map());
    const row = cells.get(key), prior = row.get(cell.date);
    const next = { from: cell.from, to: cell.to, date: cell.date, priceUsd: price, stops: Number.isInteger(cell.stops) ? cell.stops : null,
      durationMinutes: Number(cell.durationMinutes) > 0 ? Math.round(cell.durationMinutes) : null, observedAt: new Date(at).toISOString(), source: cell.source || 'ignav-calendar',
      // Ignav may not say when it observed a price (observed_at null): then the fetch time is kept, flagged unknown.
      observedAtKnown: cell.observedAtKnown !== false, priceStatus: cell.priceStatus === 'verified' ? 'verified' : 'unverified', maxStops: Number.isInteger(cell.maxStops) ? cell.maxStops : null };
    if (prior) {
      const pa = Date.parse(prior.observedAt);
      if (pa > at || (pa === at && prior.priceUsd <= price)) { stats.keptExisting++; return false; }
      stats.replaced++;
    } else stats.added++;
    row.set(cell.date, next);
    return true;
  }

  const lookup = (from, to, date) => cells.get(from + '>' + to)?.get(date) || null;
  function datesFor(from, to, { start, end } = {}) {
    const row = cells.get(from + '>' + to);
    if (!row) return [];
    return [...row.values()].filter(c => (!start || c.date >= start) && (!end || c.date <= end)).sort((a, b) => a.date.localeCompare(b.date));
  }
  // Coverage of one pair for one month: share of the month's future days with a fresh cell.
  function coverage(from, to, month, nowMs, opts = {}) {
    const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
    const today = new Date(nowMs).toISOString().slice(0, 10);
    let future = 0, fresh = 0, any = 0;
    for (let d = 1; d <= days; d++) {
      const date = month + '-' + String(d).padStart(2, '0');
      if (date < today) continue;
      future++;
      const c = lookup(from, to, date);
      if (!c) continue;
      any++;
      if (nowMs - Date.parse(c.observedAt) <= maxAgeMs(date, nowMs, opts)) fresh++;
    }
    return { future, any, fresh, share: future ? fresh / future : 1 };
  }
  // Optimizer rows (same shape as cached fare rows): estimates only, never verified.
  // Freshness (GV-IGNAV-CALENDAR review): 'fresh' = observed within the refresh policy with a known observation
  // time; 'stale' = older (up to maxStaleFactor x the policy) or of unknown age. A stale row is a planning prior:
  // its price carries a safety margin (staleMargin, default 10%) so plans built on it stay conservative, and the
  // observed price is kept alongside. Rows past maxStaleFactor are not offered at all.
  function rowsFor(from, month, nowMs, { maxStaleFactor = 2, staleMargin = 0.1 } = {}) {
    const out = [];
    for (const [key, row] of cells) {
      if (!key.startsWith(from + '>')) continue;
      for (const c of row.values()) {
        if (!c.date.startsWith(month) || c.date < new Date(nowMs).toISOString().slice(0, 10)) continue;
        const age = nowMs - Date.parse(c.observedAt);
        if (age > maxStaleFactor * maxAgeMs(c.date, nowMs)) continue; // too old even as a prior
        const stale = age > maxAgeMs(c.date, nowMs) || c.observedAtKnown === false;
        out.push({ origin: c.from, destination: c.to, month, departureDate: c.date, priceUsd: Math.round(c.priceUsd * (stale ? 1 + staleMargin : 1)), observedPriceUsd: c.priceUsd,
          stops: c.stops ?? c.maxStops ?? null, durationMinutes: c.durationMinutes, observedAt: c.observedAt, source: 'ignav-calendar', estimateOnly: true,
          stale, freshness: stale ? 'stale' : 'fresh' });
      }
    }
    return out;
  }
  const toJSON = () => ({ version: 1, cells: [...cells.values()].flatMap(r => [...r.values()]) });
  const size = () => [...cells.values()].reduce((n, r) => n + r.size, 0);
  return { put, lookup, datesFor, coverage, rowsFor, toJSON, size, stats, pairs: () => [...cells.keys()] };
}

function matrixFromJSON(json) {
  const m = createCalendarMatrix();
  for (const c of json?.cells || []) m.put(c);
  return m;
}

module.exports = { createCalendarMatrix, matrixFromJSON, maxAgeMs };
