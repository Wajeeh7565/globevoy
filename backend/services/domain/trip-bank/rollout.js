'use strict';
// GV-TRIP-BANK-PROD-001: who gets the trip bank in production, and when it must step aside.
//
// Everything here can only take the bank AWAY from a search. If any answer is "no", the search runs the current V55 engine
// exactly as if the bank did not exist (the same call, including the opportunity catalogue when that is on).
//
// Settings (all unset: off, nothing is read):
//   FARE_MAP_TRIP_BANK=on              master switch. Unset it to turn the bank off at once.
//   FARE_MAP_TRIP_BANK_BUCKET          private bucket the daily job writes to
//   FARE_MAP_TRIP_BANK_PERCENT         0-100, share of eligible visitors. Unset or invalid: 0, nobody.
//   FARE_MAP_TRIP_BANK_ADULTS          party sizes that may get it: "1" (default) or "1,2"
//   FARE_MAP_TRIP_BANK_MIN_CAD         smallest budget that may get it (default 2500)
//   FARE_MAP_TRIP_BANK_ORDER=protect   NEW, not part of the live tests: V55's own multi-country trips go before one-country banked trips
//   FARE_MAP_TRIP_BANK_COMPARE=on      with PERCENT=0: record eligible searches as the comparison group, change nothing
const { createHash } = require('node:crypto');

const HOLD_MS = 36 * 3600000, BRAKE_MS = 60000, RELOAD_MS = 5 * 60000, RETRY_MS = 60000, LOAD_WAIT_MS = 1500;
const PREFIX = 'trip-bank', CONTROL = 'trip-bank-control', MIN_TRIPS = 10;
const on = v => String(v || '').trim().toLowerCase() === 'on';
const number = (v, fallback) => { const t = String(v ?? '').trim(); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : fallback; };

function settings(env = process.env) {
  const percent = number(env.FARE_MAP_TRIP_BANK_PERCENT, 0), adults = String(env.FARE_MAP_TRIP_BANK_ADULTS || '1').split(',').map(x => x.trim());
  return { on: on(env.FARE_MAP_TRIP_BANK), bucket: String(env.FARE_MAP_TRIP_BANK_BUCKET || '').trim(), percent: percent <= 100 ? percent : 0,
    adults: new Set(adults.every(x => /^[12]$/.test(x)) ? adults.map(Number) : [1]), minCad: number(env.FARE_MAP_TRIP_BANK_MIN_CAD, 2500),
    protect: String(env.FARE_MAP_TRIP_BANK_ORDER || '').trim().toLowerCase() === 'protect', compare: on(env.FARE_MAP_TRIP_BANK_COMPARE) };
}

// Why this search may not use the bank, or null when it may. Only what the live tests covered is let in.
function refusal(query, s, env) {
  // A banked trip is only a better guess. It may be used only where every trip must pass a live check before it is shown.
  if (String(env.FARE_MAP_REQUIRE_LIVE || '').trim().toLowerCase() === 'false' || String(env.FARE_MAP_SHOW_ESTIMATES || '').trim().toLowerCase() === 'true') return 'live-check-not-required';
  const origin = require('../opportunities/opportunity-world').resolveOrigin(query.origin || query.originCode);
  if (origin?.homeCode !== 'YTO') return 'origin';
  if (String(query.currency || 'CAD').toUpperCase() !== 'CAD') return 'currency';
  if (query.departureDate || query.returnDate) return 'exact-dates';
  const p = require('../pricing/traveller-pricing').normalizeParty(query);
  if (p.children > 0 || p.infants > 0) return 'children';
  if (!s.adults.has(p.adults)) return 'party';
  if (p.rooms !== Math.ceil(p.adults / 2)) return 'rooms';
  if (!(Number(query.budget) >= s.minCad)) return 'budget';
  return null;
}

// The same visitor always gets the same answer, so a second page or an Explore click stays on the same version.
function share(query) {
  const seed = require('../live-fares/verification-session').stableVisitorSeed(query);
  return parseInt(createHash('sha256').update('gv-trip-bank-rollout-v1|' + seed).digest('hex').slice(0, 8), 16) / 0x100000000 * 100;
}

// arm: "bank", "control" (could have had it, for comparison), or "none" (not eligible).
function decide(query, env = process.env) {
  const s = settings(env); if (!s.on) return { arm: 'off' };
  if (!s.percent && !s.compare) return { arm: 'none', reason: 'percent-0' };
  const why = refusal(query, s, env); if (why) return { arm: 'none', reason: why };
  return share(query) < s.percent ? { arm: 'bank' } : { arm: 'control' };
}

// Why a loaded bank must not be used, or null.
function unusable(bank, now) {
  if (!bank) return 'missing'; if (bank.expired) return 'expired';
  const m = bank.manifest || {}, age = now - Date.parse(m.builtAt);
  if (m.inputs?.source !== PREFIX) return 'not-a-trip-bank';
  if (m.stats?.gate !== 'passed') return 'not-checked';
  if (!(age >= -300000 && age <= HOLD_MS)) return 'expired';
  let live = 0; for (const g of bank.groups.values()) for (const v of g.variants.values()) if (v.legs.every(l => now - l.observedAt <= HOLD_MS)) { live++; break; }
  return live < MIN_TRIPS ? 'too-few-trips' : null;
}

// One bank and one brake per Lambda instance. A failed read is remembered for a minute, so a storage fault never slows every
// search. Never throws; never waits longer than waitMs: the search then runs on V55 and the read finishes for the next one.
function guardedLoader({ store, backend, clock = Date.now, waitMs = LOAD_WAIT_MS }) {
  let bank = null, brake = null, busy = null;
  const readBank = async now => { try { const value = await store.load('YTO', { now }); const why = unusable(value, now); bank = { at: now, value: why ? null : value, why, keep: why ? RETRY_MS : RELOAD_MS }; } catch (e) { bank = { at: now, value: null, why: 'load-error', keep: RETRY_MS }; } };
  const readBrake = async now => { try { const r = await backend.get(CONTROL + '/YTO/BRAKE.json'); brake = { at: now, on: !!r && JSON.parse(r.body.toString('utf8')).on !== false }; } catch (_) { brake = { at: now, on: true }; } }; // unreadable brake: stop
  return async () => {
    const now = clock(), work = [];
    if (!busy) { if (!bank || now - bank.at >= bank.keep) work.push(readBank(now)); if (!brake || now - brake.at >= BRAKE_MS) work.push(readBrake(now)); if (work.length) busy = Promise.all(work).finally(() => { busy = null; }); }
    if (busy) { let t; const late = await Promise.race([busy.then(() => false), new Promise(z => { t = setTimeout(() => z(true), waitMs); })]); clearTimeout(t); if (late) return { bank: null, why: 'slow-storage' }; }
    if (brake.on) return { bank: null, why: 'brake' };
    const why = bank.value ? unusable(bank.value, clock()) : bank.why; // it can expire while it is held in memory
    return why ? { bank: null, why } : { bank: bank.value, why: null };
  };
}

let shared = null;
function loaderFor(env) {
  const { bucket } = settings(env); if (!bucket) return async () => ({ bank: null, why: 'no-bucket' });
  if (shared?.bucket !== bucket) { const S = require('../opportunities/opportunity-catalogue-store'), backend = S.s3Backend({ bucket }); shared = { bucket, load: guardedLoader({ backend, store: S.catalogueStore(backend, { prefix: PREFIX }) }) }; }
  return shared.load;
}

// bankSearch(q, o, loadBank) and v55Search(q, o) are the two complete engines. trace receives what happened, for the log.
// Both start with the same optimizer search; onceOnly keeps its answer, so falling back costs no second search.
function onceOnly(optimizer) {
  let answer = null;
  return { ...optimizer, search: async (q, o) => ({ ...await (answer ||= optimizer.search(q, o)) }) };
}
async function search(query, options, { env = process.env, bankSearch, v55Search, load, trace = {} }) {
  const d = decide(query, env), v55 = why => { if (why) trace.reason = why; return v55Search(query, options); };
  Object.assign(trace, d); if (d.arm !== 'bank') return v55();
  try {
    const { bank, why } = await (load || loaderFor(env))(); if (!bank) return v55(why || 'missing');
    trace.ageHours = Math.round((Date.now() - Date.parse(bank.manifest.builtAt)) / 360000) / 10;
    const result = await bankSearch(query, options, require('./trip-bank').loader(async () => bank));
    if (result?.diagnostics?.opportunityCatalogue?.used !== true) return v55('no-match');
    trace.reason = 'used'; trace.banked = new Set((result.pool || []).filter(t => t.fareMap?.opportunity?.checkedBefore === true).map(routeKey));
    return result;
  } catch (_) { return v55('error'); }
}
const routeKey = t => (t?.stops || []).map(s => String(s.cityId || '').toLowerCase()).join('>');

// One log line per eligible search, for the comparison and the automatic brake. Counts only: no dates, exact budget, prices,
// hotel names, visitor or account.
function line({ trace, query, result, telemetry, ms }) {
  if (trace.arm !== 'bank' && trace.arm !== 'control') return null;
  const shown = [...new Map([result?.tour, ...(result?.tours || [])].filter(Boolean).map(t => [routeKey(t), t])).values()], countries = t => new Set((t.stops || []).map(s => s.countryCode)).size;
  const tries = telemetry?.attempts || [], fromBank = a => !!trace.banked?.has((a.cities || []).map(c => String(c).toLowerCase()).join('>')), ok = a => a.shown === true || a.reason === 'ok', b = Number(query.budget);
  const count = re => tries.filter(a => re.test(String(a.reason))).length;
  return { event: 'gv-trip-bank', v: 1, arm: trace.arm, bank: trace.arm === 'bank' ? trace.reason || 'used' : null, ...(trace.ageHours != null ? { ageHours: trace.ageHours } : {}), adults: Number(query.adults || query.travellers || query.passengers) || 1,
    band: b < 2500 ? 'under-2500' : b < 3500 ? '2500-3499' : b < 4500 ? '3500-4499' : '4500-up', want: Math.min(3, Math.max(1, Math.trunc(Number(query.poolShow) || 3))), first: !/[a-z]/i.test(String(query.seenRoutes || '')),
    trips: shown.length, multiCountry: shown.filter(t => countries(t) > 1).length, checks: tries.length, bankChecks: tries.filter(fromBank).length, bankPassed: tries.filter(a => fromBank(a) && ok(a)).length,
    noAnswer: count(/time-limit|timeout|deadline|unavailable|network|not-all-live/), quota: count(/quota|provider-budget/), ms: Math.round(ms) };
}

// The same numbers as CloudWatch metrics (embedded metric format: a log line that is only JSON, so it is written directly).
// Written only while the bank or the comparison is on. The automatic brake watches these.
function publishLine(row, write = s => process.stdout.write(s)) {
  if (!row) return; const M = n => ({ Name: n, Unit: n === 'Ms' ? 'Milliseconds' : 'Count' }), bank = row.arm === 'bank';
  try {
    write(JSON.stringify({ ...row, _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: 'GlobeVoy/TripBank', Dimensions: [['arm']], Metrics: ['Searches', 'Empty', 'Trips', 'MultiCountry', 'Ms', ...(bank ? ['BankChecks', 'BankPassed'] : [])].map(M) }] },
      Searches: 1, Empty: row.trips ? 0 : 1, Trips: row.trips, MultiCountry: row.multiCountry, Ms: row.ms, ...(bank ? { BankChecks: row.bankChecks, BankPassed: row.bankPassed } : {}) }) + '\n');
  } catch (_) { /* measuring never fails a search */ }
}

module.exports = { HOLD_MS, PREFIX, CONTROL, settings, refusal, share, decide, unusable, guardedLoader, onceOnly, search, line, publishLine, _internal: { routeKey, reset: () => { shared = null; } } };
