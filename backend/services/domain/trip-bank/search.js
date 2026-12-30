'use strict';
// GV-TRIP-BANK-PROD-002: the trip bank in a customer's search. Everybody gets it: any number of adults, any supported budget,
// currency and departure city. V55 always runs in full; the bank's memory is read at the same time and its trips are added to
// V55's own (compete.js). Whenever the bank cannot help, V55's answer is used as it is: it is already there, so stepping
// aside costs no time and no request.
//
//   FARE_MAP_TRIP_BANK=on   the only switch. Unset: nothing is read, nothing is written, and the search is V55 alone.
//   Emergency stop without a deployment: memory.setBrake(true), see ops/trip-bank/README.md. Read at most once a minute.
const M = require('./memory'), C = require('./compete');
const lower = v => String(v ?? '').trim().toLowerCase(), enabled = (env = process.env) => lower(env.FARE_MAP_TRIP_BANK) === 'on';
const routeKey = t => (t?.stops || []).map(s => String(s.cityId || '').toLowerCase()).join('>');

// Why this search must be V55 alone, or null. A remembered trip answers "somewhere good for this budget"; as soon as the
// customer fixes something the memory does not know, V55 plans the trip.
function refusal(query, env = process.env) {
  if (lower(env.FARE_MAP_REQUIRE_LIVE) === 'false' || lower(env.FARE_MAP_SHOW_ESTIMATES) === 'true') return 'live-check-not-required'; // only where every trip is checked live before it is shown
  if (query.departureDate || query.returnDate || query.startDate || query.endDate) return 'exact-dates';
  if (['nights', 'totalNights', 'tripNights', 'durationNights', 'destinationCount', 'maxStops', 'stops', 'hotelMinStars', 'hotelMinReviewScore'].some(k => Number(query[k]) > 0) || lower(query.preferredStops).replace(/[[\]"]/g, '') || lower(query.flightComfort) === 'comfortable' || !/^(|any|anywhere|all|all continents|no preference|worldwide)$/.test(lower(query.region))) return 'own-wishes';
  const p = require('../pricing/traveller-pricing').normalizeParty(query);
  if (p.children > 0 || p.infants > 0) return 'children'; if (!(p.adults >= 1) || p.rooms !== Math.ceil(p.adults / 2)) return 'rooms';
  return require('../opportunities/opportunity-world').resolveOrigin(query.origin || query.originCode)?.homeCode ? null : 'origin';
}

// v55Search(query, options): the complete current engine. trace receives what happened, for the log.
// own: the live prices this search finds itself (memory.recorder().seen).
async function search(query, options, { env = process.env, v55Search, load = M.load, dynamo, own = null, trace = {} }) {
  let reading = null;
  try { trace.reason = refusal(query, env); if (!trace.reason) reading = Promise.resolve(load(require('../opportunities/opportunity-world').resolveOrigin(query.origin || query.originCode).homeCode, { env, dynamo })).catch(() => ({ why: 'storage-error' })); } catch (_) { trace.reason = 'error'; }
  const base = await v55Search(query, options); if (!reading) return base;
  try {
    const memory = await reading; if (memory.why) { trace.reason = memory.why; return base; }
    const joined = C.join(base, query, options, memory, { own, env }); if (!joined) { trace.reason = 'no-budget'; return base; }
    trace.banked = new Set([...(joined.pool || []), ...joined.explorePool].filter(C.banked).map(routeKey)); trace.reason = trace.banked.size ? 'used' : 'no-match'; return joined;
  } catch (_) { trace.reason = 'error'; return base; }
}

// What one page did, in numbers: for the search count (memory.asked) and for one log line. No date, exact budget, price, hotel,
// visitor or account.
function summary({ trace, query, result, telemetry, ms }) {
  const shown = [...new Map([result?.tour, ...(result?.tours || [])].filter(Boolean).map(t => [routeKey(t), t])).values()], tries = telemetry?.attempts || [], count = re => tries.filter(a => re.test(String(a.reason))).length;
  const none = /time-limit|timeout|deadline|unavailable|network|not-all-live|quota|provider-budget/, mine = tries.filter(a => trace.banked?.has((a.cities || []).map(c => String(c).toLowerCase()).join('>')) && !none.test(String(a.reason)));
  return { trips: shown.length, checks: mine.length, passed: mine.filter(a => a.shown === true || a.reason === 'ok').length, places: shown.flatMap(t => t.stops.map(s => String(s.cityId))),
    line: { event: 'gv-trip-bank', v: 2, bank: trace.reason || 'used', adults: Number(query.adults || query.passengers) || 1, want: Math.min(3, Math.max(1, Math.trunc(Number(query.poolShow) || 3))), trips: shown.length, fromBank: shown.filter(t => trace.banked?.has(routeKey(t))).length,
      multiCountry: shown.filter(t => new Set(t.stops.map(s => s.countryCode)).size > 1).length, checks: tries.length, bankChecks: mine.length, bankPassed: mine.filter(a => a.shown === true || a.reason === 'ok').length, noAnswer: count(/time-limit|timeout|deadline|unavailable|network|not-all-live/), quota: count(/quota|provider-budget/), ms: Math.round(ms) } };
}

module.exports = { enabled, refusal, search, summary, routeKey };
