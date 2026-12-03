'use strict';
// GV-IGNAV-CALENDAR: scheduled collection job (EventBridge -> Lambda). DISABLED: it refuses unless
// IGNAV_CALENDAR_COLLECT=on AND IGNAV_CALENDAR_APPROVED=true AND a store is configured. Nothing schedules it yet
// (ops/ignav/calendar-schedule-template.yml is a disabled template, not deployed).
// Event: { origin: 'YYZ', destinations?: [...], months?: 6, maxRequests?: n, dryRun?: bool }
// Route coverage: destinations come from the event, else from the fare map's shortlist for the origin
// (deps.shortlist(origin) -> [{ code, demand }]), cheapest and most frequent first.
const { createCollector } = require('./calendar-collector');
const { storeFromEnv } = require('./calendar-store');
const { createIgnavCalendarSource } = require('../../providers/flights/ignav/ignav-calendar-source');

async function handler(event = {}, deps = {}) {
  const env = deps.env || process.env;
  const origin = String(event.origin || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(origin)) return { ok: false, reason: 'calendar-job-origin-required' };
  const store = deps.store || storeFromEnv(env);
  if (!store) return { ok: false, reason: 'calendar-store-not-configured' };
  const approved = String(env.IGNAV_CALENDAR_APPROVED || '') === 'true';
  const destinations = event.destinations || (deps.shortlist ? await deps.shortlist(origin) : []);
  if (!destinations.length) return { ok: false, reason: 'calendar-job-no-destinations' };
  const { matrix, etag } = await store.load(origin);
  const collector = createCollector({ source: deps.source || createIgnavCalendarSource(), matrix, clock: deps.clock });
  const run = await collector.runScheduled({ origin, destinations, months: event.months || 6, approved, dryRun: !!event.dryRun,
    env: { ...env, ...(event.maxRequests ? { IGNAV_CALENDAR_MAX_REQUESTS: String(event.maxRequests) } : {}) } });
  if (!run.ok || run.dryRun || !run.succeeded) return run;
  const saved = await store.save(origin, matrix, etag);
  return { ...run, saved };
}

module.exports = { handler };
