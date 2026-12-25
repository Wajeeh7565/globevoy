'use strict';
// GV-TRIP-BANK-PROD-002: the background checker of the trip bank. DISABLED: it refuses unless TRIP_BANK_BUILD=on and
// TRIP_BANK_BUILD_APPROVED=true, and nothing schedules it (ops/trip-bank/infra/template.yml creates the schedule disabled).
//
// It runs in its own small Lambda function, never in the one that answers customers. The schedule starts it every few hours, for a
// minute or two. Each run looks at what customers asked for lately and at the trips still in the memory, customers' own checks
// included, and checks the few trips that add most (refresh.js). Every result is written at once. So there is no bank to publish,
// nothing half built, and nothing lost when a run is cut off: the next run goes on from what is there.
//
// What limits its spending; each of these is enough to stop it:
//   - an allowance of its own in the spending guard (purpose "trip-bank"), so it can never use up what customers' searches need
//   - a number of requests a day, spread over the day's runs
//   - the month: it only gets what customers' searches, the price calendar and a 5% reserve are expected to leave
//   - the emergency brake: nothing is asked while it is on
//   - a refusal by a supplier, or five answers lost in a row, ends the run
// In its own function: the same non-secret settings file as the website, before anything reads a setting.
if (/trip-bank-builder$/.test(process.env.AWS_LAMBDA_FUNCTION_NAME || '')) require('../../shared/settings-file').apply();
const { randomUUID } = require('node:crypto');
const M = require('./memory'), P = require('./plan'), R = require('./refresh');

const HARD = Object.freeze({ flights: 400, stays: 600 }), DAILY = Object.freeze({ flights: 75, stays: 60 }), RESERVE = 0.05, PRIOR_DAYS = 5;
const MARGIN_MS = 75000, LEASE_MS = 16 * 60000, EVERY_HOURS = 4, NEARLY = 90;
const on = v => String(v || '').trim().toLowerCase() === 'on', number = (v, usual, hard) => /^\d+$/.test(String(v ?? '').trim()) ? Math.min(hard, Number(v)) : usual;
const monthsFrom = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1 + i, 1)).toISOString().slice(0, 7); });
const isTripBankEvent = e => !!e && !e.rawPath && !e.requestContext && e.globevoyJob === 'trip-bank';
const iso = ms => new Date(ms).toISOString().slice(0, 10);

// How many requests a day the month still has for the builder. u: the guard's own counters (provider-quota.js usage()). Customers'
// use is measured in this billing period; for its first days an expected number helps.
function monthShare(u, now, expectedADay) {
  const own = u.purposes['trip-bank']?.used || 0, calendar = u.purposes.calendar || { used: 0, limit: 0 }, gone = Math.max(0, (now - u.start) / M.DAY), left = Math.max(0.5, (u.end - now) / M.DAY);
  const customers = (u.used - own - calendar.used + expectedADay * PRIOR_DAYS) / (gone + PRIOR_DAYS);
  const free = u.limit * (1 - RESERVE) - u.used - Math.max(0, calendar.limit - calendar.used) - customers * left;
  return { aDay: Math.max(0, Math.floor(free / left)), customersADay: Math.round(customers), usedPercent: Math.round(100 * u.used / u.limit), own };
}
// Today's part for this run: what is left of the day, over the runs still to come.
const runShare = (aDay, spent, runsLeft) => Math.max(0, Math.ceil((aDay - spent) / Math.max(1, runsLeft)));

// deps (tests and the benchmark): env, dynamo, clock, loadInputs, checkLeg, checkStay, usage, log, options
async function handler(event, context = {}, deps = {}) {
  const env = deps.env || process.env, clock = deps.clock || Date.now, options = { env, dynamo: deps.dynamo, clock }, log = deps.log || (x => console.info(JSON.stringify({ event: 'gv-trip-bank-build', ...x })));
  if (!isTripBankEvent(event)) return { ok: false, reason: 'not-a-trip-bank-event' };
  if (!on(env.TRIP_BANK_BUILD) || env.TRIP_BANK_BUILD_APPROVED !== 'true') return { ok: false, reason: 'not-approved' };
  if (!M.table(options)) return { ok: false, reason: 'no-table' };
  const flightGuard = require('../../providers/flights/ignav/ignav-quota'), hotelGuard = require('../../providers/stays/nuitee/nuitee-quota');
  if (!deps.checkLeg && (env.IGNAV_QUOTA_ENABLED !== 'on' || !flightGuard._internal.config(env)?.purposeCaps['trip-bank'])) return { ok: false, reason: 'no-flight-allowance' };
  if (!deps.checkStay && (env.NUITEE_QUOTA_ENABLED !== 'on' || !hotelGuard.config(env)?.purposeCaps['trip-bank'])) return { ok: false, reason: 'no-hotel-allowance' };
  const now = clock(), day = iso(now), origin = require('../opportunities/opportunity-world').resolveOrigin('Toronto (YYZ)'), home = origin.homeCode, me = randomUUID();
  const failed = e => { const why = 'error-' + String(e?.name || 'unknown').slice(0, 40); log({ state: 'stopped', day, why, attention: [why] }); return { ok: false, state: 'stopped', day, why, attention: [why] }; };
  let brake, before; try { [brake, before] = await Promise.all([M.readOne('TBCTRL', 'BRAKE', options), M.readOne('TBCTRL', 'RUN#' + home, options)]); } catch (e) { return failed(e); } // without its rows it asks nobody
  if (brake?.v?.on === true) { log({ state: 'brake', day }); return { ok: true, state: 'brake' }; }

  // One run at a time. The row also keeps what was spent today; a run that was cut off left its count there.
  const run = before?.v?.day === day ? { ...before.v } : { day, flights: 0, stays: 0, runs: 0, checked: 0, passed: 0 }; run.runs++;
  const save = until => M.send(options, 'PutItemCommand', { TableName: M.table(options), Item: { ...M.row('TBCTRL', 'RUN#' + home, run, clock()), owner: { S: me }, until: { N: String(until) } },
    ConditionExpression: 'attribute_not_exists(pk) OR #until < :now OR #owner = :own', ExpressionAttributeNames: { '#until': 'until', '#owner': 'owner' }, ExpressionAttributeValues: { ':now': { N: String(clock()) }, ':own': { S: me } } });
  try { await save(now + LEASE_MS); } catch (e) { if (e.name === 'ConditionalCheckFailedException') return { ok: true, state: 'running', note: 'another run is working' }; return failed(e); }
  // attention: what a person should look at; the alarm sends an e-mail when the line holds this word.
  const attention = new Set(), end = async (state, extra = {}) => { await save(0).catch(() => {}); if (state !== 'done') attention.add(extra.why || state);
    const out = { state, day, today: { flights: run.flights, stays: run.stays, runs: run.runs }, ...extra, ...(attention.size ? { attention: [...attention] } : {}) }; log(out); return { ok: state === 'done', ...out }; };

  try {
    const usage = deps.usage || (p => (p === 'flights' ? flightGuard : hotelGuard).usage({ env, dynamo: deps.dynamo, clock })), every = Number(event.everyHours) > 0 ? Number(event.everyHours) : EVERY_HOURS;
    const runsLeft = Math.floor((Date.parse(day) + M.DAY - 1 - now) / (every * M.HOUR)) + 1, limits = {}, month = {};
    for (const [p, name, expected] of [['flights', 'FLIGHTS', 230], ['stays', 'STAYS', 130]]) {
      const u = await usage(p); if (!u) return await end('stopped', { why: `no-${p}-counter` }); // not knowing what was used means asking nothing
      month[p] = monthShare(u, now, number(env['TRIP_BANK_CUSTOMER_' + name], expected, 1e5)); if (month[p].usedPercent >= NEARLY) attention.add(`${p}-month-nearly-used`);
      limits[p] = runShare(Math.min(number(env['TRIP_BANK_DAILY_' + name], DAILY[p], HARD[p]), month[p].aDay), run[p], runsLeft);
    }
    // How the last day went for customers: the search itself already steps back to V55 when too many checks fail (memory.healthy).
    const pages = await M.pages(options), customers = M.lastDay(pages, now); if (!M.healthy(pages, now)) attention.add('failing-checks'); if (customers.empty >= 4 && customers.empty >= 0.2 * customers.searches) attention.add('empty-pages');
    if (run.runs === 1) await sweep(home, now, options).catch(() => {});
    if (limits.flights < 1 || limits.stays < 1) return await end('done', { why: 'nothing-left-for-now', customers, month });

    const months = monthsFrom(now), [world, trips, legs] = await Promise.all([(deps.loadInputs || require('./inputs').load)({ env, dynamo: deps.dynamo, origin, months, now }),
      Promise.all(M.recentDays(now).map(d => M.readDay(`TBPASS#${home}#${d}`, options))), Promise.all(Array.from({ length: 15 }, (_, i) => M.readDay('TBLEG#' + iso(now - i * M.DAY), options)))]);
    const needs = P.needsOf(M.toAsked(pages, home), months, deps.options), stock = R.stockOf(M.toGroups(trips.flat().map(r => r.v), world.cities, now)), fails = M.toFails(trips.flat(), now), book = M.toLegs(legs.flat(), now, 15 * M.DAY), rules = P.comfort(origin);
    const all = Object.fromEntries(months.map(month => [month, P.listTrips({ origin, cities: world.cities, fares: world.rows, month, capUsd: P.spend(P.LIST_STEP), now, rules, options: deps.options }).trips]));
    const lists = P.candidates(all, { steps: [...new Set(needs.map(n => n.step))], book, level: world.stayLevel, now, rules, options: deps.options });

    let lost = 0; const ask = (p, f) => async x => { run[p]++; const r = await f(x); lost = r.retry ? lost + 1 : 0; if (lost >= 5) throw Error('five answers lost in a row'); return r; };
    const checks = require('./supplier-checks'), hotelKey = deps.checkStay ? null : await require('../../providers/stays/nuitee/nuitee-hotel-708c').getApiKey(env), left = () => context.getRemainingTimeInMillis ? context.getRemainingTimeInMillis() : Infinity;
    const { spent, report } = await R.refresh({ lists, needs, stock, fails, book, level: world.stayLevel, now, until: now + (every + 1) * M.HOUR, rules, limits, clock, options: deps.options, pause: () => left() < MARGIN_MS,
      checkLeg: ask('flights', deps.checkLeg || (l => checks.checkLeg(l, { env, key: env.IGNAV_API_KEY }))),
      checkStay: ask('stays', deps.checkStay || (s => checks.checkStay({ ...s, city: s.city.name, country: s.city.countryCode }, { env, key: hotelKey }))),
      keep: async ({ trip, legs: learned, fail }) => { const at = clock(); if (trip) run.passed++; run.checked++; await Promise.all([M.write([...learned.map(l => M.legRow(l, at)), trip && M.passRow(home, trip, at), fail && M.failRow(home, fail, at)], options), save(at + LEASE_MS)]); } });
    return await end('done', { spent, checked: report.checked, passed: report.passed, failed: report.failed, reusedLegs: report.reusedLegs, multiCountry: report.trips.filter(t => t.countries > 1).length, couples: report.trips.filter(t => t.adults > 1).length, enough: !!report.enough, customers, inputs: world.stats, month });
  } catch (e) {
    if (e.name === 'ConditionalCheckFailedException') { log({ state: 'lost-lease', day }); return { ok: false, reason: 'another run took over' }; }
    return end('stopped', { why: /^(supplier refused: \d+|closed: [\w :-]{1,60}|five answers lost in a row|inputs: [\w ]{1,40})$/.test(e.message) ? e.message : 'error-' + String(e.name || 'unknown').slice(0, 40) });
  }
}

// Rows are kept 15 days for planning. The table's own expiry is off, so the first run of a day removes what is older.
async function sweep(home, now, options) {
  for (let i = 16; i <= 18; i++) for (const pk of [`TBPASS#${home}#`, 'TBLEG#', 'TBASK#'].map(p => p + iso(now - i * M.DAY))) {
    const rows = await M.readDay(pk, options); for (let n = 0; n < rows.length; n += 25) await M.send(options, 'BatchWriteItemCommand', { RequestItems: { [M.table(options)]: rows.slice(n, n + 25).map(r => ({ DeleteRequest: { Key: { pk: { S: pk }, sk: { S: r.sk } } } })) } });
  }
}

module.exports = { handler, monthShare, runShare, monthsFrom, isTripBankEvent, sweep, HARD, DAILY };
