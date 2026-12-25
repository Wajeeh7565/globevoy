'use strict';
// GV-TRIP-BANK-PROD-002: which trips the background builder should check next. No request is made here.
//
// The builder has a small number of requests a day. This module lists every trip that could exist on the prices already known,
// estimates how likely each is to pass a live check for one or two travellers, and scores what a pass would add: for how many
// customers (their month, budget and party), how many trips they already have, and which places are missing.
const engine = require('../opportunities/opportunity-engine'), M = require('./memory');

const DAY = M.DAY, isoDay = engine._internal.isoDay, dayNum = engine._internal.dayNum;
// How far each kind of evidence was from the live price in the recorded observations: median ratio and spread of its log.
const ERROR = Object.freeze({ live: { mid: 1, sd: 0.08 }, seen: { mid: 1, sd: 0.15 }, calendar: { mid: 1.05, sd: 0.15 }, hotel: { sd: 0.3 } });
// A saved fare is the less to be trusted the lower it is for its distance (583 saved fares asked live the same week): one under half
// of what is usual turned out 1.6 times dearer, in one case out of ten more than 4.7 times. [below this share of usual, ratio, spread]
const SAVED = Object.freeze([[0.5, 1.61, 0.59], [0.75, 1.56, 0.4], [1.1, 1.37, 0.28], [Infinity, 1.19, 0.24]]);
const USUAL_FARE = Object.freeze([[800, 57], [1300, 66], [2000, 76], [3000, 110], [4500, 155], [6000, 252], [7500, 345], [9000, 400], [12000, 462], [Infinity, 667]]); // median saved one-way fare up to this many km, US$
function savedFare(usd, km) { const low = usd / USUAL_FARE.find(([max]) => km < max)[1], [, mid, sd] = SAVED.find(([share]) => low < share); return { usd: usd * mid * Math.exp(sd * sd / 2), sd }; }
// Two seats together cost twice one seat on nine of ten recorded flights (119 flights asked both ways within 12 hours), more on
// the rest. Only used to guess: a couple's trip is always checked and kept with a price for two.
const PAIR = Object.freeze({ mid: 1.01, sd: 0.06 });
// Days after departure on which a flight lands, by distance (km) and direction: shares of 797 recorded flights. Nights lost on the
// way are the main reason, after price, why a trip fails its live check. Over 5,500 km a flight usually has one stop.
const LANDS = Object.freeze([[2500, [[0.81, 0.19], [0.94, 0.06]]], [5500, [[0.53, 0.45, 0.02], [0.7, 0.29, 0.01]]], [7500, [[0.01, 0.84, 0.15], [0.72, 0.28]]], [Infinity, [[0, 0.56, 0.44], [0.69, 0.28, 0.03]]]]);
// A trip fails now and then for reasons nobody can foresee: no room to private standards, no answer.
const OTHER = 0.95;
// reuseMs: a live price this young is used again without asking; an older one would give a trip that expires too soon.
const DEFAULTS = Object.freeze({ minChance: 0.35, maxStates: 3e7, tailDays: 24, fareMaxAgeMs: 30 * DAY, perStep: 500, perGroup: 3, maxPerCity: 12, stayCost: 0.5, reuseMs: 12 * M.HOUR, giveUp: 0.2 });
// The dearest trip listed, for one person. Long flights need it: at C$3,000 only 49 of the 61 cities could be listed, at C$4,500 all
// but one. A trip near this price also serves budgets well above it.
const LIST_STEP = 4500;
const VALUE = Object.freeze({ manyCountries: 1.6, manyCities: 1.2, oneCity: 0.5, lowBudget: 1400, enough: 2, rare: 1, stop: 0.0001 });

function normal(z) { // cumulative normal, Abramowitz-Stegun 26.2.17
  const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}
const legId = (l, adults) => M.legKey(l.from, l.to, isoDay(l.day), adults), tripId = t => t.id ||= t.groupKey + '|' + t.legs.map(l => l.from + l.to + l.day).join(',');
const mixOf = t => t.mix ||= [...new Set(t.cities.map(c => c.region))].sort().join('+');
const spend = step => step * M.CAD_USD * M.SPEND;

// What the whole trip should cost this party, and how sure that is. ctx: { book, level, now, rules, options }. book holds live prices
// (memory.toLegs) of any age by legKey: a young one is used as it is, an older one only makes the guess better.
// null: a flight does not exist, or no landing days allow the trip.
function cost(trip, adults, { book, level, now, rules, options = DEFAULTS }) {
  const f = fixed(trip, adults), known = []; let mean = 0, spread = 0, fresh = 0, life = 1, any = false; const risk = [];
  for (let i = 0; i < trip.legs.length; i++) {
    const l = trip.legs[i], own = book.get(f.keys[i]), age = own ? now - own.observedAt : Infinity, live = age < options.reuseMs;
    if (age < M.HOLD_MS && !(own.usd > 0)) return null;
    if (live) { life = Math.min(life, 1 - age / M.HOLD_MS); any = true; } else fresh++;
    let usd, sd; if (own?.usd > 0) { usd = own.usd; sd = ERROR[live ? 'live' : 'seen'].sd; }
    else { const one = adults > 1 ? book.get(f.one[i]) : null; if (one?.usd > 0) { usd = one.usd * adults * PAIR.mid; sd = Math.hypot(PAIR.sd, ERROR.live.sd); } else { usd = l.priceUsd * adults * (adults > 1 ? PAIR.mid : 1); sd = l.sd; } }
    mean += usd; spread += (usd * sd) ** 2; risk.push(live ? -1 : usd * sd); known.push(live ? own : null);
  }
  const rooms = Math.ceil(adults / 2); for (let i = 0; i < trip.cities.length; i++) { const c = trip.cities[i], usd = c.nightlyUsd * trip.nights[i] * rooms * (level.get(c.cityId) ?? 1); mean += usd; spread += (usd * ERROR.hotel.sd) ** 2; }
  const comfortable = any ? rules.chance(trip, trip.cities.map((_, i) => known[i] ? [[known[i].lands || 0, 1]] : f.lands[i]), trip.legs.map((_, i) => known[i] ? known[i].stops || 0 : f.stops[i])) : (trip.usual ??= rules.chance(trip, f.lands, f.stops));
  return comfortable > 0.02 ? { mean, sd: Math.sqrt(spread || 1), sure: OTHER * comfortable, fresh, life, risk } : null;
}
// What never changes about a trip, worked out once: a run looks at tens of thousands of them.
const fixed = (t, adults) => (t.fixed ||= {})[adults] ||= { keys: t.legs.map(l => legId(l, adults)), one: adults > 1 ? t.legs.map(l => legId(l, 1)) : null, lands: t.cities.map((_, i) => landing(t.hops[i], t.east[i])), stops: t.legs.map((_, i) => t.hops[i] >= 5500 ? 1 : 0) };
const landing = (km, east) => LANDS.find(([max]) => km < max)[1][east ? 0 : 1].map((p, days) => [days, p]).filter(([, p]) => p > 0.03);
const passAt = (c, step) => c.sure * normal((spend(step) - c.mean) / c.sd);

// The website's own comfort rules (nights against travel time, backtracking, rushed trips), asked before anything is paid
// for. nights are the real ones: a flight of 5,500 km or more usually lands the next day, so its stay loses a night.
function comfort(origin, km = engine._internal.km) {
  const { evaluateTour } = require('../routing/route-feasibility'), seen = new Map();
  const names = new Intl.DisplayNames(['en'], { type: 'region' }), named = new Map(), land = cc => named.get(cc) || named.set(cc, names.of(cc) || cc).get(cc);
  const home = { city: origin.label, countryCode: origin.countryCode, country: land(origin.countryCode), latitude: origin.lat, longitude: origin.lon, airportCode: origin.homeCode };
  const ask = (path, nights, stops = []) => {
    const k = path.map(c => c.code).join('>') + '|' + nights.join(',') + '|' + stops.join(','); if (seen.has(k)) return seen.get(k);
    const at = [origin, ...path, origin], legs = at.slice(1).map((c, i) => ({ distanceKm: km(at[i], c) || 0, stops: stops[i] || 0 }));
    const ok = evaluateTour({ origin: home, stops: path.map((c, i) => ({ cityId: c.cityId, city: c.name, countryCode: c.countryCode, country: land(c.countryCode), latitude: c.lat, longitude: c.lon, nights: nights[i] })), legs, totalNights: nights.reduce((a, b) => a + b, 0) }, {}).accepted;
    seen.set(k, ok); return ok;
  };
  // The share of possible landing days with which the trip is still comfortable. lands: for every city [[days, chance], ...].
  const chance = (trip, lands, stops) => {
    const walk = (i, stay, p) => { if (i === lands.length) return ask(trip.cities, stay, stops) ? p : 0; let n = 0; for (const [d, q] of lands[i]) { const left = trip.legs[i + 1].day - trip.legs[i].day - d; if (left >= 2) n += walk(i + 1, [...stay, left], p * q); } return n; };
    return walk(0, [], 1);
  };
  return { ask, chance, planned: (path, nights, stops) => ask(path, nights.map((n, i) => (km(i ? path[i - 1] : origin, path[i]) || 0) >= 5500 ? n - 1 : n), stops) };
}

// Every trip abroad leaving in one month, from the same exact search the Opportunity Engine uses: one, two and three cities.
// fares: [{ from, to, date, priceUsd (one adult), observedAt, source }]; saved fares only where no better evidence exists.
function listTrips({ origin, cities, fares, month, capUsd, now, options = {}, rules = comfort(origin) }) {
  const o = { ...DEFAULTS, ...options }, homes = new Set(origin.codes), start = month + '-01', last = isoDay(dayNum(start) + 31 + o.tailDays), saved = f => f.source === 'travelpayouts-cached' || f.source === 'travelpayouts-month-matrix';
  const rows = fares.filter(f => f.date >= start && f.date <= last && (!homes.has(f.from) || f.date.slice(0, 7) === month)), at = c => homes.has(c) ? origin : cities.get(c), best = new Map(), k = f => `${f.from}>${f.to}|${dayNum(f.date)}`;
  // Plan on what each kind of fare usually turns out to cost, not on what it says; a saved fare only where nothing better is known.
  for (const f of rows) { const s = saved(f), x = s ? savedFare(f.priceUsd, engine._internal.km(at(f.from), at(f.to)) || 0) : { usd: f.priceUsd * ERROR[f.source === 'live' ? 'seen' : 'calendar'].mid, sd: ERROR[f.source === 'live' ? 'seen' : 'calendar'].sd }, old = best.get(k(f)); if (!old || (old.saved && (!s || x.usd < old.usd)) || (!old.saved && !s && x.usd < old.usd)) best.set(k(f), { ...x, saved: s, f }); }
  const usable = [...best.values()].map(({ usd, f }) => ({ origin: f.from, destination: f.to, departureDate: f.date, observedAt: f.observedAt, stops: f.stops, durationMinutes: f.durationMinutes, source: 'trip-bank', priceUsd: usd }));
  const legIndex = engine.buildLegIndex(usable, { now, maxAgeMs: o.fareMaxAgeMs, dailyMaxAgeMs: o.fareMaxAgeMs }), ask = (min, max, more = {}) => engine.enumerate({ origin, cities, legIndex, capUsd, now, options: { maxStatesVisited: o.maxStates, acceptRoute: rules.planned, minCities: min, maxCities: max, ...more } });
  // Listed apart, so that trips of three cities can never crowd out the pairs.
  const parts = [ask(1, 1), ask(2, 2), ask(3, 3, { maxNightsPerCity: 5 })], trips = [];
  for (const p of parts) for (const g of p.groups.values()) for (const v of new Set(g.variants.values())) trips.push(tripOf(g.key, v, cities, origin, month, l => best.get(`${l.from}>${l.to}|${l.day}`)?.sd));
  return { trips, stats: { trips: trips.length, stoppedAtLimit: parts.some(p => p.stats.stoppedAtLimit) } };
}
function tripOf(groupKey, v, cities, origin, month, spreadOf = () => ERROR.calendar.sd) {
  const cs = v.order.map(c => cities.get(c)), places = [origin, ...cs]; if (cs.some(c => !c)) return null;
  return { groupKey, month, order: v.order, nights: v.nights, cities: cs, legs: v.legs.map(l => ({ from: l.from, to: l.to, day: l.day, priceUsd: l.priceUsd, sd: spreadOf(l) ?? ERROR.calendar.sd })), hops: places.map((c, i) => engine._internal.km(c, places[i + 1] || origin) || 0).slice(0, cs.length + 1), east: places.map((c, i) => (places[i + 1] || origin).lon > c.lon), countries: new Set(cs.map(c => c.countryCode)).size,
    appeal: cs.reduce((n, c) => n + 0.5 * (c.wow ?? 0.5) + 0.5 * (c.quality ?? 0.35), 0) / cs.length };
}

// The part of a list worth looking at for one party: the most promising trips for every budget step, a few date choices per set
// of places, and room for every part of the world (without that most of it was Europe, where most flights are).
function shortlist(trips, { adults, steps, book = new Map(), level = new Map(), now, rules, options = {} }) {
  const o = { ...DEFAULTS, ...VALUE, ...options }, keep = new Set(), costs = trips.map(t => cost(t, adults, { book, level, now, rules, options: o }));
  for (const step of steps) {
    const scored = []; trips.forEach((t, i) => { const c = costs[i]; if (!c || c.mean < spend(step) * M.MIN_USE) return; const p = passAt(c, step); if (p >= o.minChance) scored.push([p * quality(t, o, step / adults), i]); });
    scored.sort((a, b) => b[0] - a[0]); const group = new Map(), mix = new Map(); let n = 0;
    for (const [, i] of scored) { const t = trips[i], g = group.get(t.groupKey) || 0, m = mix.get(mixOf(t)) || 0; if (g >= o.perGroup || (n >= o.perStep && m >= 25)) continue; group.set(t.groupKey, g + 1); mix.set(mixOf(t), m + 1); keep.add(i); n++; }
  }
  return [...keep].map(i => trips[i]);
}
// Everything one run chooses from: per party the short lists of all months. all: { [month]: trips } from listTrips.
function candidates(all, { steps, ...ctx }) {
  return Object.fromEntries([1, 2].map(adults => [adults, Object.values(all).flatMap(trips => shortlist(trips, { ...ctx, adults, steps }))]));
}
// What kind of trip it is. Where hardly any trip with two cities exists, one city abroad is worth as much as anything.
const quality = (t, o = VALUE, eachCad = Infinity) => (t.countries > 1 ? o.manyCountries : t.cities.length > 1 ? o.manyCities : eachCad < o.lowBudget ? 1 : o.oneCity) * (0.8 + 0.4 * t.appeal);

// needs: what customers ask for, [{ month, step, adults, weight }], weights adding up to 1. asked: memory.toAsked(). usual: the shape
// assumed until enough is known; every supported budget and both party sizes keep a small share, so none is ever forgotten. Couples count
// for at least 30%, however few ask: at the same cost that had three trips ready for 5 to 8 more couples in a hundred, and for solo
// travellers only 3 fewer under C$1,500 and none less above (simulation, four seeds). couples: an exact share, for experiments.
const USUAL = Object.freeze({ months: [0.45, 0.33, 0.22], couples: 0.2, couplesAtLeast: 0.3, steps: { 500: 1, 750: 2, 1000: 3, 1250: 3, 1500: 8, 1750: 8, 2000: 18, 2250: 8, 2500: 20, 3000: 10, 3500: 5, 4000: 5, 5000: 5, 6000: 4 }, trust: 60 });
function needsOf(asked, months, { usual = USUAL, couples = null } = {}) {
  const sum = Object.values(usual.steps).reduce((a, b) => a + b, 0), out = new Map(), add = (month, step, adults, w) => { const k = month + '|' + step + '|' + adults; const n = out.get(k) || { month, step, adults, weight: 0 }; n.weight += w; out.set(k, n); };
  const mine = asked.filter(a => a.adults <= 2 && (!a.month || months.includes(a.month))), real = mine.length / (mine.length + usual.trust), top = Math.max(...Object.keys(usual.steps).map(Number));
  months.forEach((m, i) => { for (const [s, w] of Object.entries(usual.steps)) for (const adults of [1, 2]) add(m, Number(s), adults, (1 - real) * usual.months[i] * w / sum * (adults === 2 ? usual.couples : 1 - usual.couples)); });
  for (const a of mine) months.forEach((m, i) => { if (!a.month || a.month === m) add(m, Math.min(a.step, top), a.adults, real / mine.length * (a.month ? 1 : usual.months[i])); });
  const list = [...out.values()], all = list.reduce((n, x) => n + x.weight, 0) || 1, two = list.reduce((n, x) => n + (x.adults === 2 ? x.weight : 0), 0) / all; if (couples == null && two < usual.couplesAtLeast) couples = usual.couplesAtLeast;
  if (couples != null) for (const adults of [1, 2]) { const part = list.filter(n => n.adults === adults), total = part.reduce((n, x) => n + x.weight, 0) || 1; for (const n of part) n.weight *= (adults === 2 ? couples : 1 - couples) / total; }
  return list;
}

module.exports = { landing, ERROR, SAVED, savedFare, PAIR, OTHER, LANDS, DEFAULTS, LIST_STEP, VALUE, USUAL, cost, passAt, comfort, listTrips, tripOf, shortlist, candidates, quality, needsOf, mixOf, legId, tripId, spend, _internal: { normal } };
