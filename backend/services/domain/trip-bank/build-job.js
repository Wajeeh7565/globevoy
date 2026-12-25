'use strict';
// GV-TRIP-BANK-PROD-001: rebuilds the Toronto trip bank once a day. DISABLED: it refuses unless TRIP_BANK_BUILD=on and
// TRIP_BANK_BUILD_APPROVED=true, and nothing schedules it (ops/trip-bank/infra/template.yml creates the schedule disabled).
//
// It runs in its own Lambda function, never in the one that answers customers: own role, own concurrency of 1, own time limit.
// The schedule calls it every 15 minutes in a morning window. One build needs about 40 minutes, longer than one run may last,
// so each call works until it is nearly out of time, writes down where it is and the next call goes on. When the day's bank is
// done the later calls end at once.
//
//   RUN.json    today's run: lease, requests spent, progress. Conditional writes, so two calls can never work side by side.
//   BRAKE.json  { on: true } sends every search back to V55 within a minute. Set by an alarm or by hand; only a person clears it.
//
// What protects the bank in use: a new one is written under its own name, must pass gate(), is read back from storage and
// compared, and only then becomes current, in one write. Anything less leaves the current bank in place until its prices are
// 36 hours old; after that searches use V55.
// In its own function: the same non-secret settings file as the website, before anything reads a setting.
if (/trip-bank-builder$/.test(process.env.AWS_LAMBDA_FUNCTION_NAME || '')) require('../../shared/settings-file').apply();
const B = require('./trip-bank'), { CONTROL, PREFIX, HOLD_MS } = require('./rollout');

const HARD = { flights: 400, stays: 600 }, MARGIN_MS = 75000, LEASE_MS = 16 * 60000;
const GATE = { trips: 30, multiCountry: 20, cities: 20, ofPrevious: 0.6 };
// The needs the tested bank was built for: budgets in C$ and how much each counts.
const BUDGETS = { 2000: 200, 2500: 130, 3000: 60, 4000: 60, 5000: 40 }, CAD_USD = 0.735;
const needsFor = months => months.flatMap(month => Object.entries(BUDGETS).flatMap(([b, w]) => [1, 2].map(adults => ({ month, budgetUsd: b * CAD_USD, adults, weight: w * (adults === 1 ? 0.8 : 0.2) }))));
const on = v => String(v || '').trim().toLowerCase() === 'on';
const cap = (v, hard) => /^\d+$/.test(String(v ?? '').trim()) ? Math.min(hard, Number(v)) : hard;
const monthsFrom = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1 + i, 1)).toISOString().slice(0, 7); });
const key = name => CONTROL + '/YTO/' + name;
const isTripBankEvent = e => !!e && !e.rawPath && !e.requestContext && ['trip-bank', 'trip-bank-brake'].includes(e.globevoyJob);

const lands = v => v.order.map(c => c); // city codes
function measure(groups, cities) {
  const all = [...groups.values()], abroad = g => new Set([...g.variants.values()][0].order.map(c => cities.get(c)?.countryCode)).size > 1;
  return { trips: all.length, multiCountry: all.filter(abroad).length, cities: new Set(all.flatMap(g => [...g.variants.values()][0].order)).size };
}

// Is this build good enough to replace what customers get now? Returns the reasons it is not.
function gate({ groups, cities, now, previous = null, limits = GATE }) {
  const m = measure(groups, cities), bad = [];
  for (const k of ['trips', 'multiCountry', 'cities']) if (m[k] < limits[k]) bad.push(`too-few-${k}`);
  if (previous && m.trips < previous.trips * limits.ofPrevious) bad.push('much-smaller-than-before');
  const today = Math.floor(now / 86400000);
  const broken = v => !(v.legs.length === v.order.length + 1 && v.nights.length === v.order.length && v.lands?.length === v.order.length && v.fits?.length > 0 && v.order.every(c => cities.has(c)) && v.legs[0].day > today
    && v.legs.every((l, i) => l.priceUsd > 0 && now - l.observedAt <= 12 * 3600000 && l.observedAt <= now + 300000 && (!i || (l.day > v.legs[i - 1].day && l.from === v.legs[i - 1].to))) && v.legs[0].from === v.legs.at(-1).to);
  let n = 0; for (const g of groups.values()) { if (!g.variants.size) n++; for (const v of g.variants.values()) if (broken(v)) n++; }
  if (n) bad.push('broken-trips'); return { ...m, bad };
}

async function setBrake(backend, value, now) {
  await backend.put(key('BRAKE.json'), Buffer.from(JSON.stringify({ ...value, at: new Date(now).toISOString() }))); return { ok: true, brake: value.on };
}

// deps (tests): backend, env, now, loadInputs, checkLeg, checkStay, log
async function handler(event, context = {}, deps = {}) {
  const env = deps.env || process.env, clock = deps.clock || Date.now, log = deps.log || (x => console.info(JSON.stringify({ event: 'gv-trip-bank-build', ...x })));
  const alarm = event?.source === 'aws.cloudwatch' && event.alarmData; if (!alarm && !isTripBankEvent(event)) return { ok: false, reason: 'not-a-trip-bank-event' };
  const bucket = String(env.FARE_MAP_TRIP_BANK_BUCKET || '').trim(); if (!bucket && !deps.backend) return { ok: false, reason: 'no-bucket' };
  const S = require('../opportunities/opportunity-catalogue-store'), backend = deps.backend || S.s3Backend({ bucket });
  // An alarm can only stop the bank. Starting it again needs a person: { globevoyJob: 'trip-bank-brake', on: false, by: '<name>' }.
  if (alarm) { if (alarm.state?.value !== 'ALARM') return { ok: true, brake: 'unchanged' }; const r = await setBrake(backend, { on: true, why: String(alarm.alarmName || 'alarm').slice(0, 120) }, clock()); log({ brake: true, why: alarm.alarmName }); return r; }
  if (event.globevoyJob === 'trip-bank-brake') { if (event.on === false && !event.by) return { ok: false, reason: 'name-needed-to-release' }; const r = await setBrake(backend, { on: event.on !== false, why: String(event.why || 'by hand').slice(0, 120), ...(event.by ? { by: String(event.by).slice(0, 60) } : {}) }, clock()); log({ brake: event.on !== false }); return r; }

  if (!on(env.TRIP_BANK_BUILD) || env.TRIP_BANK_BUILD_APPROVED !== 'true') return { ok: false, reason: 'not-approved' };
  // The builder may only spend from an allowance of its own, so it can never use up what customers' searches need.
  if (!deps.checkLeg) { const q = require('../../providers/flights/ignav/ignav-quota')._internal.config(env); if (env.IGNAV_QUOTA_ENABLED !== 'on' || !q?.purposeCaps['trip-bank']) return { ok: false, reason: 'no-flight-allowance' };
    const h = require('../../providers/stays/nuitee/nuitee-quota').config(env); if (env.NUITEE_QUOTA_ENABLED === 'on' && !h?.purposeCaps['trip-bank']) return { ok: false, reason: 'no-hotel-allowance' }; }
  const now = clock(), day = new Date(now).toISOString().slice(0, 10), caps = { flights: cap(env.TRIP_BANK_MAX_FLIGHTS, HARD.flights), stays: cap(env.TRIP_BANK_MAX_STAYS, HARD.stays) };

  const kept = await backend.get(key('RUN.json')), before = kept && JSON.parse(kept.body.toString('utf8')), same = before?.day === day;
  if (same && before.state !== 'running') return { ok: true, state: before.state, note: 'done for today' };
  if (before && before.leaseUntil > now) return { ok: true, state: 'running', note: 'another call is working' };
  // A call that was cut off left its progress; each trip in work at that moment may be asked again, within the same caps.
  const run = { ...(same ? before : { day, startedAt: new Date(now).toISOString(), state: 'running', calls: 0, progress: null }), leaseUntil: now + LEASE_MS }; run.calls++;
  let etag = kept?.etag; const save = async () => { etag = (await backend.put(key('RUN.json'), Buffer.from(JSON.stringify(run)), etag ? { ifMatch: etag } : { ifNoneMatch: '*' })).etag; };
  try { await save(); } catch (e) { if (e.code === 'PreconditionFailed') return { ok: true, state: 'running', note: 'another call is working' }; throw e; }
  const end = async (state, extra) => { Object.assign(run, { state, leaseUntil: 0, finishedAt: new Date(clock()).toISOString(), progress: null, ...extra }); await save(); log({ state, day, calls: run.calls, spent: run.spent, ...extra }); return { ok: state === 'published', state, ...extra }; };
  if (run.calls > 8) return end('stopped', { why: 'too-many-calls' });

  try {
    const months = monthsFrom(now), world = await (deps.loadInputs || require('./inputs').load)({ env, months, now });
    if (world.stats && !(world.stats.usableCells >= 1000)) return await end('stopped', { why: 'price-calendar-too-old', inputs: world.stats }); // nothing was spent
    let lost = 0; const ask = f => async x => { const r = await f(x); lost = r.retry ? lost + 1 : 0; if (lost >= 5) throw Error('five answers lost in a row'); return r; };
    const checks = require('./supplier-checks'), hotelKey = deps.checkStay ? null : await require('../../providers/stays/nuitee/nuitee-hotel-708c').getApiKey(env);
    const leg = ask(deps.checkLeg || (l => checks.checkLeg(l, { env, key: env.IGNAV_API_KEY }))), stay = ask(deps.checkStay || (s => checks.checkStay(s, { env, key: hotelKey })));
    const left = () => context.getRemainingTimeInMillis ? context.getRemainingTimeInMillis() : Infinity;
    const built = await B.build({ origin: world.origin, cities: world.cities, fares: world.rows, stayLevel: world.stayLevel, needs: needsFor(months), now,
      checkLeg: async l => { const r = await leg(l); return r.retry ? { retry: true } : r.none ? null : { priceUsd: r.priceUsd, stops: r.stops, minutes: r.minutes, arrives: r.arrives, observedAt: r.observedAt }; },
      checkStay: async s => { const r = await stay({ city: s.city.name, country: s.city.countryCode, checkin: s.checkin, nights: s.nights, adults: s.adults }); return r.retry ? { retry: true } : r.none ? null : { usd: r.usd }; },
      options: { flightRequests: caps.flights, stayRequests: caps.stays, maxPerCity: 12, fareMaxAgeMs: 30 * 86400000, resume: run.progress, pause: () => left() < MARGIN_MS,
        onStep: async state => { run.progress = state(); run.spent = { ...run.progress.spent }; await save(); } } });
    if (built.paused) { run.progress = built.state; run.spent = { ...built.state.spent }; run.leaseUntil = 0; await save(); log({ state: 'running', day, calls: run.calls, spent: run.spent }); return { ok: true, state: 'running', spent: run.spent }; }

    run.spent = { ...built.report.spent };
    const at = clock(), store = S.catalogueStore(backend, { prefix: PREFIX }), old = await store.load('YTO', { now: at }).catch(() => null);
    const g = gate({ groups: built.groups, cities: built.cities, now: at, previous: old && !old.expired && at - Date.parse(old.manifest.builtAt) <= HOLD_MS ? measure(old.groups, old.cities) : null });
    const result = { trips: g.trips, multiCountry: g.multiCountry, cities: g.cities, checked: built.report.checked, passed: built.report.passed };
    if (g.bad.length) return await end('rejected', { ...result, why: g.bad.join(',') });
    const body = S.serialize({ origin: world.origin, cities: built.cities, groups: built.groups, now: at, stats: { gate: 'passed', ...result }, inputs: { source: PREFIX, day }, freshness: { dailyMaxAgeMs: HOLD_MS, monthlyMaxAgeMs: HOLD_MS } });
    const p = await store.publish(body, { now: at, verify: true });
    return p.published ? await end('published', { ...result, version: p.version }) : await end('rejected', { ...result, why: p.reason });
  } catch (e) {
    if (e.code === 'PreconditionFailed') { log({ state: 'lost-lease', day }); return { ok: false, reason: 'another call took over' }; }
    // A refusal, five lost answers or a closed allowance ends today's build. The bank in use stays until it is 36 hours old.
    if (/^(supplier refused: \d+|closed: [\w :-]{1,60}|five answers lost in a row|inputs: [\w ]{1,40})$/.test(e.message)) return end('stopped', { why: e.message });
    // Anything else (storage, network, a bug): the next call goes on from the last trip written down, eight calls a day at most.
    run.leaseUntil = 0; await save(); const why = 'error-' + String(e.name || 'unknown').slice(0, 40); log({ state: 'interrupted', day, calls: run.calls, spent: run.spent, why }); return { ok: false, state: 'running', why };
  }
}

module.exports = { handler, gate, measure, needsFor, monthsFrom, isTripBankEvent, GATE, HARD, BUDGETS };
