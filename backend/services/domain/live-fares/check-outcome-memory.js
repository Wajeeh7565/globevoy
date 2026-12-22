'use strict';
// GV-REC-RELIABILITY-006 (FARE_MAP_CHECK_MEMORY=on; learn = record only; off by default): do not pay twice for a check
// that is known to fail.
//
// Why: on 657 production checks (9-21 Dec 2026) Aruba was checked 52 times and Grand Cayman 17 times without one live
// hotel, because Nuitee has no market under those names. A plan refused on price was refused again on all 23 repeats
// within a day. Skipping both would have saved 84 checks and lost no trip that passed.
//
// city: two definitive "no hotels" replies in a row (inventory-unavailable, empty-offers; never a timeout, a deadline
//       or an error) keep the city out of planning for 1 day per reply, at most 7. It is then tried again. One live
//       hotel clears it.
// plan: the same flights, dates, party and currency refused on live price at this budget or a higher one is not checked
//       again for 24 hours. An explicit Explore selection is always checked.
// Passed trips are never promoted, so this cannot make a page more repetitive. Checks, budgets, evidence and expiry
// rules are untouched. Storage: one item in the fare-map table (pk MEM#checks, sk outcomes), read once per search and
// cached 60 s, like hotel memory. Any storage error is ignored. It holds no visitor data.
const { createHash } = require('node:crypto');
const store = require('../fare-map/fare-map-store');
const PK = 'MEM#checks', SK = 'outcomes', HOUR = 3600000, CACHE_MS = 60000, READ_MS = 1000, WRITE_MS = 300;
const MISSES = 2, MAX_PAUSE_DAYS = 7, PLAN_MS = 24 * HOUR, MAX_PLANS = 1500, CITY_KEEP_MS = 30 * 24 * HOUR;
const NO_HOTELS = new Set(['rates-inventory-unavailable', 'rates-empty-offers']);
const OVER = new Set(['fare-map-confirmed-flights-exceed-protected-budget', 'fare-map-live-hotels-exceed-protected-budget', 'fare-map-live-total-exceeds-protected-budget']);
let cached = null, pending = null;

const mode = env => { const v = String(env?.FARE_MAP_CHECK_MEMORY || '').trim().toLowerCase(); return v === 'on' || v === 'learn' ? v : null; };
const empty = () => ({ cities: {}, plans: {} });
const client = options => options.dynamo || store._internal.client(options);
const codeOf = x => (typeof x === 'string' ? x : x?.airportCode || x?.code) || '';
function planKey(legs, party = {}) {
  const l = (legs || []).map(x => [codeOf(x.from), codeOf(x.to), x.date || x.departureDate].join('>'));
  if (l.length < 2 || l.some(x => /^>|>>|>$|undefined/.test(x))) return null;
  return createHash('sha256').update(JSON.stringify([l, party.adults || 1, party.children || 0, party.infants || 0, party.rooms || 1, String(party.currency || '').toUpperCase()])).digest('hex').slice(0, 16);
}
function parse(item) {
  try { const s = JSON.parse(item?.state?.S || 'null'); return s && s.cities && s.plans ? { cities: s.cities, plans: s.plans } : empty(); } catch (_) { return empty(); }
}
async function load(options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!mode(env) || !store.tableName(env)) return empty();
  if (cached && now - cached.at < CACHE_MS && !options.fresh) return cached.state;
  if (!pending) pending = client(options).send(store._internal.cmd('GetItemCommand', { TableName: store.tableName(env), Key: { pk: { S: PK }, sk: { S: SK } } }))
    .then(r => { const state = parse(r?.Item); cached = { at: now, state }; return state; }).catch(() => null).finally(() => { pending = null; });
  let timer; const got = await Promise.race([pending, new Promise(z => { timer = setTimeout(() => z(null), READ_MS); })]); clearTimeout(timer);
  return got || (options.fresh ? null : cached?.state || empty());
}
const pausedCity = (state, cityId, now) => { const c = state?.cities?.[cityId]; return !!c && c[0] >= MISSES && now - c[1] < Math.min(MAX_PAUSE_DAYS, c[0]) * 24 * HOUR; };
const pausedCities = (state, now = Date.now()) => new Set(Object.keys(state?.cities || {}).filter(id => pausedCity(state, id, now)));
// The refusal counts only for the same or a smaller protected budget.
function refusedPlan(state, tour, party, now = Date.now()) {
  const hit = state?.plans?.[planKey(tour?.legs, party)], limit = Number(tour?.usableTripBudgetUsd);
  return !!hit && now - hit[0] < PLAN_MS && limit > 0 && limit <= hit[1];
}
function learn(state, attempts, party, now) {
  const next = { cities: { ...state.cities }, plans: { ...state.plans } }; let changed = 0;
  for (const a of attempts || []) {
    (a.cities || []).forEach((id, i) => {
      const outcome = a.stayOutcomes?.[i];
      if (outcome === 'ok') { if (next.cities[id]) { delete next.cities[id]; changed++; } }
      else if (id && NO_HOTELS.has(outcome)) { next.cities[id] = [(next.cities[id]?.[0] || 0) + 1, now]; changed++; }
    });
    const key = OVER.has(a.reason) ? planKey(a.legs, party) : null, limit = Number(a.planned?.protectedUsd);
    if (key && limit > 0) { const old = next.plans[key]; next.plans[key] = [now, old && now - old[0] < PLAN_MS ? Math.max(old[1], limit) : limit]; changed++; }
  }
  if (!changed) return null;
  next.plans = Object.fromEntries(Object.entries(next.plans).filter(([, v]) => now - v[0] < PLAN_MS).sort((a, b) => b[1][0] - a[1][0]).slice(0, MAX_PLANS));
  next.cities = Object.fromEntries(Object.entries(next.cities).filter(([, v]) => now - v[1] < CITY_KEEP_MS));
  return next;
}
// Best effort, at most 300 ms. Two searches saving at once can lose one observation, as with hotel memory.
async function record(attempts, party, options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!mode(env) || !store.tableName(env) || !learn(empty(), attempts, party, now) && !(attempts || []).some(a => a.stayOutcomes?.includes('ok') && a.cities?.some(id => cached?.state.cities[id]))) return false;
  const work = (async () => {
    const state = await load({ ...options, fresh: true }); if (!state) return false; // unread state is never overwritten
    const next = learn(state, attempts, party, now); if (!next) return false;
    await client(options).send(store._internal.cmd('PutItemCommand', { TableName: store.tableName(env), Item: { pk: { S: PK }, sk: { S: SK }, state: { S: JSON.stringify(next) }, savedAt: { N: String(now) } } }));
    cached = { at: now, state: next }; return true;
  })().catch(() => false);
  let timer; const done = await Promise.race([work, new Promise(z => { timer = setTimeout(() => z(false), WRITE_MS); })]); clearTimeout(timer); return done;
}
module.exports = { mode, load, record, pausedCities, refusedPlan, _internal: { learn, planKey, empty, PK, SK, reset: () => { cached = null; pending = null; } } };
