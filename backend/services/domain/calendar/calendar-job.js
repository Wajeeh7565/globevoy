'use strict';
// GV-IGNAV-CALENDAR: scheduled collection job (EventBridge -> Lambda). DISABLED: it refuses unless
// IGNAV_CALENDAR_COLLECT=on AND IGNAV_CALENDAR_APPROVED=true AND a store is configured. Nothing schedules it yet
// (ops/ignav/calendar-schedule-template.yml is a disabled template, not deployed).
// Event: { origin: 'YYZ', storeOrigin?: 'YTO', destinations?: [...], intercity?: ['LIS-MAD', ...], months?: 6, maxRequests?: n, dryRun?: bool,
//          jobs?: [{ from: 'YYZ', to: 'LIS', month: '2027-01', kind?: 'outbound' }, ...] }
// jobs (V49): exact directed pair-months from an approved manifest. When present, only those are planned (fresh months are
// still skipped, and maxRequests / IGNAV_CALENDAR_MAX_REQUESTS still bound the run); destinations and months are not used.
// An invalid jobs list is refused whole. Keep each invocation within the Ignav per-instance guard (60 a minute).
// Also invokable directly by an operator through the recommendations Lambda ({"globevoyJob":"ignav-calendar", ...}).
// Route coverage: destinations come from the event, else from the fare map's shortlist for the origin
// (deps.shortlist(origin) -> [{ code, demand }]), cheapest and most frequent first.
const { createCollector } = require('./calendar-collector');
const { storeFromEnv } = require('./calendar-store');
const { createIgnavCalendarSource } = require('../../providers/flights/ignav/ignav-calendar-source');

// Direct invocation by an operator (aws lambda invoke with {"globevoyJob":"ignav-calendar", ...}); never an HTTP request.
// Time left (Lambda context) below which no new round of requests starts: one round at IGNAV_TIMEOUT_MS (15 s)
// plus the final save must finish inside the 90 s function timeout.
const RESERVE_MS = 20000;

function isCalendarJobEvent(event) { return !!event && event.globevoyJob === 'ignav-calendar' && !event.rawPath && !event.requestContext; }

const IATA = /^[A-Z]{3}$/;
// Intercity pairs ("LIS-MAD" or {from, to}) for multi-city trips; invalid entries are ignored.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const KINDS = new Set(['outbound', 'return', 'intercity']);
function jobsOf(list) {
  if (list == null) return null;
  if (!Array.isArray(list) || !list.length || list.length > 1000) return false;
  const out = [];
  for (const j of list) {
    const from = String(j?.from || '').toUpperCase(), to = String(j?.to || '').toUpperCase(), month = String(j?.month || ''), kind = j?.kind || 'outbound';
    if (!IATA.test(from) || !IATA.test(to) || from === to || !MONTH.test(month) || !KINDS.has(kind)) return false;
    out.push({ from, to, month, kind });
  }
  return out;
}

function intercityOf(list) {
  return (Array.isArray(list) ? list : []).map(p => typeof p === 'string' ? { from: p.slice(0, 3), to: p.slice(4, 7), ok: /^[A-Z]{3}-[A-Z]{3}$/.test(p) } : { ...p, ok: true })
    .filter(p => p.ok && IATA.test(p.from) && IATA.test(p.to) && p.from !== p.to).map(({ from, to, demand }) => ({ from, to, demand }));
}

async function handler(event = {}, deps = {}) {
  const env = deps.env || process.env;
  const origin = String(event.origin || '').toUpperCase();
  if (!IATA.test(origin)) return { ok: false, reason: 'calendar-job-origin-required' };
  // storeOrigin: the code searches load the matrix under (the fare map's city code, e.g. YTO for Toronto), when the
  // airport code Ignav is asked for (YYZ) differs. Default: the origin.
  const storeOrigin = String(event.storeOrigin || origin).toUpperCase();
  if (!IATA.test(storeOrigin)) return { ok: false, reason: 'calendar-job-store-origin-invalid' };
  const store = deps.store || storeFromEnv(env);
  if (!store) return { ok: false, reason: 'calendar-store-not-configured' };
  const approved = String(env.IGNAV_CALENDAR_APPROVED || '') === 'true';
  const jobs = jobsOf(event.jobs);
  if (jobs === false) return { ok: false, reason: 'calendar-job-jobs-invalid' };
  const destinations = jobs ? [] : event.destinations || (deps.shortlist ? await deps.shortlist(origin) : []);
  if (!jobs && !destinations.length) return { ok: false, reason: 'calendar-job-no-destinations' };
  let { matrix, etag } = await store.load(storeOrigin);
  const collector = createCollector({ source: deps.source || createIgnavCalendarSource(), matrix, clock: deps.clock });
  // Progress is saved after every round that stored cells (conditional on the ETag, merged on a conflict), so a
  // Lambda timeout loses at most the round in flight; a failed intermediate save is retried by the next one.
  let saved = null, saves = 0, dirty = false, saveError = null;
  async function persist() {
    try { saved = await store.save(storeOrigin, matrix, etag); saves++; if (saved.saved) { etag = saved.etag || etag; dirty = false; } }
    catch (e) { saveError = String(e?.code || e?.name || 'calendar-store-error'); saved = { saved: false, reason: saveError }; }
  }
  const run = await collector.runScheduled({ origin, destinations, jobs, intercity: intercityOf(event.intercity), months: event.months || 6, approved, dryRun: !!event.dryRun,
    env: { ...env, ...(event.maxRequests ? { IGNAV_CALENDAR_MAX_REQUESTS: String(event.maxRequests) } : {}) },
    remainingMs: deps.getRemainingTimeInMillis, reserveMs: deps.reserveMs ?? RESERVE_MS,
    onRound: async () => { dirty = true; await persist(); } });
  if (!run.ok || run.dryRun || !run.succeeded) return run;
  if (dirty || !saves) await persist(); // the last round's save failed (or nothing was saved yet): try once more before returning
  return { ...run, storeOrigin, saved, saves, ...(saveError && !saved?.saved ? { saveError } : {}) };
}

module.exports = { handler, isCalendarJobEvent, RESERVE_MS, _internal: { intercityOf, jobsOf } };
