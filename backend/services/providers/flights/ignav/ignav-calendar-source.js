'use strict';
// GV-IGNAV-CALENDAR: Ignav cheapest-dates as the calendar source (contract confirmed from Ignav's public OpenAPI,
// /api/fares/cheapest-dates, 3 December 2026; see ignav.js searchCheapestDates). One request = one directed pair
// and up to 31 departure dates, one adult, USD (market US), at most `maxStops` stops (default 1). Each request is
// reserved with the Ignav spending guard as a fare unit under purpose 'calendar' (IGNAV_QUOTA_PURPOSE_CAPS).
// Paid collection stays disabled: the collector only runs with IGNAV_CALENDAR_COLLECT=on and operator approval.
const ignav = require('./ignav');

function monthRange(month, todayIso) {
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const first = month + '-01', last = month + '-' + String(days).padStart(2, '0');
  const start = todayIso && todayIso > first ? todayIso : first;
  return start > last ? null : { start, end: last };
}

function createIgnavCalendarSource(deps = {}) {
  const search = deps.searchCheapestDates || ignav.searchCheapestDates;
  const clock = deps.clock || Date.now;
  return {
    name: 'ignav-cheapest-dates',
    integrated: true,
    async fetchMonth(job, options = {}) {
      const range = monthRange(job.month, new Date(clock()).toISOString().slice(0, 10));
      if (!range) return { ok: false, reason: 'ignav-calendar-month-past', cells: [] };
      const r = await search({ origin: job.from, destination: job.to, ...range, maxStops: deps.maxStops ?? 1 }, options);
      return r.ok ? { ok: true, cells: r.cells, skipped: r.skipped } : { ok: false, reason: r.reason, status: r.status ?? null, cells: [] };
    }
  };
}

module.exports = { createIgnavCalendarSource, monthRange };
