'use strict';
// GV-TRIP-BANK-PROD-002: the trip bank and V55 together. V55 runs first and in full, exactly as without a bank. This module adds
// the bank's trips to V55's answer and decides which trips are checked live first. It never removes a V55 trip, never changes
// V55's own list and never shows anything: every trip still has to pass the live flight and hotel check.
const engine = require('../opportunities/opportunity-engine'), M = require('./memory'), H = require('../discovery/hotel-recovery'), { comfort, landing } = require('./plan');

// MIN_CHANCE: once a page has a trip, a check less likely to pass than this is not worth its requests.
const MAX_BANKED = 12, MAX_EXPLORE = 40, MIN_CHANCE = 0.15;
const banked = t => t?.fareMap?.opportunity?.checkedBefore === true;
const ids = t => (t?.stops || []).map(s => String(s.cityId || s.city || '').toLowerCase());
const lands = t => new Set((t?.stops || []).map(s => String(s.countryCode || '').toUpperCase()));

// ---- how likely a trip is to pass its live check ----------------------------------------------------------------------
// Fitted on the two paired live tests of 22-24 December 2026. The bank's trips passed 111 of 125 checks: all 40 that were planned at
// no more than 80% of the budget, 28 of 34 that were closer to it (74 with the same dates as in the bank). For V55's trips (335
// checks of all live tests in December) live flights cost about 1.35 times the plan for one city and 1.5 times for more.
const BANKED = Object.freeze({ usual: 0.89, best: 0.97, lead: 0.35, stays: 0.3, flights: 0.08 }), FAILED_BEFORE = 0.05, PLAN = Object.freeze({ one: 1.35, more: 1.5, flightSpread: 0.45, stays: 0.9, staySpread: 0.3, seenSpread: 0.08, oneOther: 0.97, moreOther: 0.92 });
function normal(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2), p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return z > 0 ? 1 - p : p; }
// Whether a trip can still pass the website's own schedule rule once its flights land when flights of that length usually do, or, where
// the flight was seen live, when it really does. Of V55's 23 checks that failed on schedule live, 20 had a chance of 0 here; of its 232
// that passed, none was below 0.35. Those three or four paid flights per check can be saved. origin: opportunity-world.resolveOrigin.
function schedule(origin) {
  const rules = origin && comfort(origin), km = engine._internal.km, done = new WeakMap(), day = l => engine._internal.dayNum(String(l.departureDate || '').slice(0, 10));
  const ask = (t, seen) => {
    const cities = (t.stops || []).map(s => ({ code: s.cityId, cityId: s.cityId, name: s.city, countryCode: s.countryCode, lat: s.latitude, lon: s.longitude })), legs = t.legs.map(l => ({ day: day(l) }));
    if (!rules || !cities.length || legs.length !== cities.length + 1 || cities.some(c => !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) || legs.some(l => !Number.isFinite(l.day))) return 1;
    try { return rules.chance({ cities, legs }, cities.map((c, i) => { const from = i ? cities[i - 1] : origin; return seen[i] ? [[seen[i].lands || 0, 1]] : landing(km(from, c) || 0, c.lon > from.lon); }), seen.length ? t.legs.map((_, i) => seen[i]?.stops || 0) : []); } catch (_) { return 1; }
  };
  return (t, seen = []) => { const k = seen.map(x => x ? `${x.lands || 0}.${x.stops || 0}` : '').join(), old = done.get(t); if (old?.k === k) return old.p; const p = ask(t, seen); done.set(t, { k, p }); return p; };
}
// No flight was offered, or it lands too late for the next one: the live check asks for two days in every place.
const impossible = (all, i, seen) => !(seen.usd > 0) || (!!all[i + 1] && engine._internal.dayNum(all[i + 1].departureDate) - engine._internal.dayNum(all[i].departureDate) - (seen.lands || 0) < 2);
const legKeyOf = (l, adults) => { const p = l?.providerDateEvidence; return p?.origin && p.destination ? M.legKey(p.origin, p.destination, String(l.departureDate || '').slice(0, 10), adults) : null; };
// legs: live flight prices seen in the last 36 hours for this party (memory.toLegs); own: those of this very search. A V55 trip
// whose real flight prices are already known to be too dear, or whose flight is known not to exist, is not worth asking again.
// fails: trips that failed the whole check lately at this budget or a larger one (memory.toFails), budgetCad: this customer's.
const keyOf = (t, adults) => M.tripKey((t?.stops || []).map(s => s.cityId), (t?.legs || []).map(l => String(l.departureDate || '').slice(0, 10)), adults);
// dear: trips in cities whose hotels cost far more than the model (discovery/hotel-recovery.js); Explore only, by setting.
function odds({ legs = null, own = null, fails = null, budgetCad = 0, adults = 1, origin = null, dear = null } = {}) {
  const works = schedule(origin);
  const know = l => { const k = legKeyOf(l, adults); return own?.get(k) || legs?.get(k); };
  return t => {
    if (fails?.size && fails.get(keyOf(t, adults)) >= budgetCad) return FAILED_BEFORE;
    const limit = Number(t?.usableTripBudgetUsd), stays = Number(t?.totalHotelEstimateUsd), all = t?.legs || [], one = (t?.stops || []).length < 2;
    if (banked(t)) {
      const flights = all.reduce((n, l) => n + Number(l.estimatedTransportUsd), 0), total = Math.min(flights + stays, t.fareMap.opportunity.fittedUsd || Infinity), spread = Math.hypot(stays * BANKED.stays, flights * BANKED.flights);
      return limit > 0 && total > 0 && spread > 0 ? BANKED.best * normal(BANKED.lead + (limit - total) / spread) : BANKED.usual;
    }
    if (!(limit > 0) || !(stays >= 0) || !all.length) return 0.3;
    const care = dear?.(t), level = care ? H.LEVEL : PLAN.stays; let open = 0, sure = 0, spread = (stays * (care ? H.SPREAD : PLAN.staySpread)) ** 2; const known = all.map(know);
    for (let i = 0; i < all.length; i++) {
      const seen = known[i], usd = Number(all[i].estimatedTransportUsd);
      if (seen && impossible(all, i, seen)) return 0.02;
      if (seen) { sure += seen.usd; spread += (seen.usd * PLAN.seenSpread) ** 2; } else open += usd >= 0 ? usd : 0;
    }
    open *= one ? PLAN.one : PLAN.more; spread += (open * PLAN.flightSpread) ** 2;
    const fits = works(t, known); if (fits < 0.05) return 0.02;
    return fits * (one ? PLAN.oneOther : PLAN.moreOther) * normal((limit - sure - open - stays * level) / Math.sqrt(spread || 1));
  };
}
const passChance = odds();

// ---- which trips to check first ---------------------------------------------------------------------------------------
// GlobeVoy is about journeys over several countries first, several cities next, and trips abroad before trips at home.
function worth(t, home = '') {
  const c = lands(t), abroad = [...c].some(x => x !== home);
  return (c.size > 1 ? 2 : (t?.stops || []).length > 1 ? 1.25 : 1) * (abroad ? 1 : 0.85);
}
const sharedPlaces = (t, others) => { const own = ids(t); return others.length ? Math.max(...others.map(o => { const c = new Set(ids(o)); return own.filter(x => c.has(x)).length / Math.max(1, own.length); })) : 0; };
// The best trips of both systems together, each next one with fewer places in common with those before it. chance: see odds();
// value: worth and taste (join() returns one made for the request); shown: trips that already have a place on the page.
function first(candidates, width, { fits = () => true, home = '', chance = passChance, value = worth, shown = [] } = {}) {
  const rest = [...new Set(candidates)].map(t => ({ t, base: chance(t) * value(t, home) || 0 })), out = [];
  while (rest.length && out.length < width) {
    let best = -1, top = -Infinity; const before = [...shown, ...out];
    rest.forEach(({ t, base }, i) => { if (base <= top || !fits(t, out)) return; const score = base * (1 - 0.6 * sharedPlaces(t, before)); if (score > top + 1e-9) { top = score; best = i; } });
    if (best < 0) break; out.push(rest.splice(best, 1)[0].t);
  }
  return out;
}
// Trips whose set of cities is not in the list yet, each set once.
function otherTrips(list, more) {
  const key = t => ids(t).sort().join('+'), have = new Set(list.map(key));
  return more.filter(t => { const k = key(t); if (!k || have.has(k)) return false; have.add(k); return true; });
}

// The bank's trips that suit a request: this party, a month, a budget they fitted that is no larger than the customer's and at
// least 60% of it, and flight prices less than 36 hours old.
function fitting(groups, { month = null, budgetUsd, adults, now, fails = null }) {
  const limit = budgetUsd / M.CAD_USD, today = Math.floor(now / M.DAY), out = new Map();
  for (const [key, g] of groups || []) {
    const variants = new Map();
    for (const [k, v] of g.variants) {
      if (v.adults !== adults || v.until <= now || v.legs[0].day <= today + 1 || (month && engine._internal.isoDay(v.legs[0].day).slice(0, 7) !== month) || !v.steps.some(s => s <= limit * 1.001 && s >= limit * M.MIN_USE)) continue;
      if (fails?.size && fails.get(M.tripKey(v.ids, v.legs.map(l => engine._internal.isoDay(l.day)), adults)) >= limit * 0.999) continue; // it failed since, at this budget or a larger one
      // The whole trip fitted its smallest step, so its stays cost no more than what the flights left of that.
      const left = (v.steps[0] * M.CAD_USD * M.SPEND * 0.995 - v.flightUsd * adults) / Math.ceil(adults / 2);
      variants.set(k, { ...v, hotelUsd: Math.max(0, Math.min(v.hotelUsd, left)), passed: true });
    }
    if (variants.size) out.set(key, { ...g, variants });
  }
  return out;
}

// base: V55's complete answer, not modified. memory: what memory.load() returned.
// Returns V55's answer with the bank's trips first in its list, more trips for Explore, and how to rank everything; null
// when there is no memory to use.
function join(base, query, options, memory, { own = null, env = process.env, optimizer = require('../fare-map/fare-map-optimizer'), guard = require('../routing/route-feasibility').evaluateTour } = {}) {
  const spendable = Number(base?.requested?.usableTripBudgetUsd); if (!memory?.groups || !(spendable > 0)) return null;
  const source = require('../opportunities/opportunity-candidate-source'), I = optimizer._internal, p = require('../pricing/traveller-pricing').normalizeParty(query), now = options?.now || Date.now();
  const party = { adults: p.flightFareUnits || p.adults || 1, rooms: p.rooms || 1 }, budgetUsd = Math.round(spendable / 0.9), h = source.history(query), byId = new Map([...memory.cities.values()].map(c => [String(c.cityId).toLowerCase(), c]));
  // What this visitor enjoys (query.interests), how much a place is liked, how often it was shown lately, and an order of the
  // visitor's own, so that the same few trips are not offered to everybody.
  const seed = require('../live-fares/verification-session').stableVisitorSeed(query) || '', turn = t => parseInt(engine._internal.hash(seed + '|' + ids(t).join('>')), 36) / 2 ** 32;
  const themes = String(query.interests || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean).slice(0, 6), score = require('../opportunities/opportunity-world').themeScore, mean = (t, f) => t.stops.length ? ids(t).reduce((n, id) => n + f(id), 0) / t.stops.length : 0;
  const value = (t, home) => worth(t, home) * (0.9 + 0.2 * mean(t, id => { const c = byId.get(id); return 0.5 * (c?.wow ?? 0.5) + 0.5 * (c?.quality ?? 0.35); })) * (1 + 0.06 * (themes.length ? mean(t, id => themes.reduce((m, k) => m + score(id, k), 0) / themes.length) : 0))
    * (0.85 + 0.3 * turn(t)) / (1 + 2 * mean(t, id => memory.shown?.get(id) || 0));
  const known = { legs: memory.legs, own, fails: memory.fails, budgetCad: budgetUsd / M.CAD_USD * 0.999, adults: party.adults, origin: require('../opportunities/opportunity-world').resolveOrigin(query.origin || query.originCode) }, chance = odds(known), dear = H.marginOn(env) ? H.dearCities(options?.hotelRatios) : null, home = String(base.requested?.origin?.countryCode || '').toUpperCase();
  const groups = fitting(memory.groups, { month: query.month || query.departureMonth || null, budgetUsd, adults: party.adults, now, fails: memory.fails }), trips = [];
  if (groups.size) {
    const pick = engine.retrieve({ cities: memory.cities, groups, model: null }, { budgetUsd, party, seen: h.shown, failed: h.failed, pageSize: 60, minUnseen: 0 }), not = new Set(h.excluded);
    const ctx = { I, origin: require('../routing/global-route-graph').resolveAnyOrigin(query.origin || query.originCode), budgetUsd, query, options: options || {}, party, now, priceTiers: 'uncalibrated', spendable, guard, guardRejected: [] };
    // fittedUsd: what the whole trip cost at most when it passed (its smallest budget step less the 10% reserve).
    for (const s of pick.page) { if (not.has(s.group.id)) continue; const st = source.stateFor(s, s.variant, ctx); if (!st || st.cost > spendable) continue; st.tour.fareMap.opportunity.fittedUsd = Math.round(s.variant.steps[0] * M.CAD_USD * M.SPEND); trips.push(st.tour); }
  }
  const ranked = first(trips, trips.length, { home, chance, value }), front = ranked.slice(0, MAX_BANKED), fresh = otherTrips(front, base.pool || []);
  const pool = front.length ? [...front, ...fresh].map((t, i) => ({ ...t, poolRank: i + 1 })) : base.pool, explorePool = otherTrips([...front, ...(base.pool || [])], ranked.slice(MAX_BANKED)).slice(0, MAX_EXPLORE);
  return { ...base, ...(front.length ? { pool, tours: base.tours?.length ? base.tours : front.slice(0, 3), reason: null } : {}), explorePool, tripBank: { chance, value, home, ...explore({ ...known, dear, chance: dear ? odds({ ...known, dear }) : chance, value, home }) },
    diagnostics: { ...(base.diagnostics || {}), tripBank: { banked: trips.length, v55: (base.pool || []).length, sameTrip: (base.pool || []).length - fresh.length } } };
}

// ---- Explore More -----------------------------------------------------------------------------------------------------
// Live flights against V55's plan by number of cities, and stays against theirs (168 recorded checks with every price): with these
// an estimate is typically 14% away from the live total instead of 18%, and no longer too low.
const TYPICAL = Object.freeze({ flights: { 1: 1.24, 2: 1.68, 3: 1.6 }, stays: 0.85 });
// Once the flights are known, a trip that leaves less than this share of its planned stays almost never fits (1 of 30 did).
const STAY_SHARE = 0.6, EXPLORE_MIN = 0.35, EXPLORE_FEW = 12;
function explore({ legs, own, fails, budgetCad, adults, chance, value, home, dear = null }) {
  const look = t => { const all = t?.legs || []; return all.map((l, i) => { const k = legKeyOf(l, adults), seen = own?.get(k) || legs?.get(k); return seen && { usd: seen.usd, never: impossible(all, i, seen) }; }); };
  const estimate = t => {
    const seen = look(t), known = seen.filter(Boolean).length, stays = Number(t.totalHotelEstimateUsd) || 0, factor = TYPICAL.flights[Math.min(3, (t.stops || []).length)] || 1;
    if (banked(t)) return { usd: Math.min(t.legs.reduce((n, l) => n + Number(l.estimatedTransportUsd), 0) + stays, t.fareMap.opportunity.fittedUsd || Infinity), known: 'all', fitted: true };
    return { usd: t.legs.reduce((n, l, i) => n + (seen[i]?.usd ?? Number(l.estimatedTransportUsd) * factor), 0) + stays * (dear?.(t) ? H.TYPICAL : TYPICAL.stays), known: known === t.legs.length ? 'all' : known ? 'some' : null };
  };
  const gone = t => { if (fails?.size && fails.get(keyOf(t, adults)) >= budgetCad) return true; if (banked(t)) return false; const seen = look(t); return seen.some(x => x?.never) || (seen.length > 0 && seen.every(Boolean) && Number(t.usableTripBudgetUsd) - seen.reduce((n, x) => n + x.usd, 0) < STAY_SHARE * Number(t.totalHotelEstimateUsd)); };
  // An idea that would probably fail when opened is only offered while there are few others.
  const gallery = (pool, shown) => { const left = pool.filter(t => !gone(t)), all = first(left, left.length, { home, chance, value, shown }), weak = t => chance(t) < EXPLORE_MIN; return [...all.filter(t => !weak(t)), ...all.filter(weak).sort((a, b) => chance(b) - chance(a)).slice(0, Math.max(0, EXPLORE_FEW - all.filter(t => !weak(t)).length))]; };
  return { estimate, gallery };
}

module.exports = { join, first, fitting, otherTrips, banked, odds, passChance, worth, legKeyOf, explore, TYPICAL, STAY_SHARE, BANKED, PLAN, MAX_BANKED, MAX_EXPLORE, MIN_CHANCE };
