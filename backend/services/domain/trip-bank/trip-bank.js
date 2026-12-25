'use strict';
// GV-REC-BREAKTHROUGH-010: the trip bank itself. Who gets it, and when it steps aside: rollout.js. Daily rebuild: build-job.js.
//
// Today every search invents trips from old saved fares and finds out live, while the customer waits, which of them are
// real. The trip bank does that work beforehand: it lists multi-city trips over a fare grid, spends a small request budget
// checking the most promising and most varied ones, and keeps only trips whose flights were priced and whose stays fitted.
// A search then starts from trips that passed recently. The live check before a trip is shown is unchanged: a banked trip
// is a better guess, never a price we show.
//
// What is stored: the route, dates, live flight prices with their time (Ignav permits keeping them) and the budgets the
// whole trip fitted. No hotel, room, rate or nightly price is stored (Nuitee does not permit a rate cache).
//
// The bank is written in the Opportunity Engine's catalogue format, so the existing store, expiry rules, candidate source
// and top-up from the normal search are reused as they are.
const engine = require('../opportunities/opportunity-engine');

const DAY = 86400000, isoDay = engine._internal.isoDay, dayNum = engine._internal.dayNum;
const SOURCE = 'trip-bank';
// How far each kind of evidence was from the live price in the recorded observations: median ratio and spread of its log.
const ERROR = Object.freeze({ checked: { mid: 1, sd: 0.08 }, calendar: { mid: 1.05, sd: 0.15 }, saved: { mid: 1.36, sd: 0.33 }, hotel: { sd: 0.3 } });
const DEFAULTS = Object.freeze({ perNeed: 10, flightRequests: 400, stayRequests: 600, maxCandidatesPerNeed: 4000, minChance: 0.35, minUse: 0.6, spend: 0.9, holdMs: 36 * 3600000, maxStates: 6e6, tailDays: 24, maxPerCity: Infinity });

function normal(z) { // cumulative normal, Abramowitz-Stegun 26.2.17
  const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}
const legKey = l => l.from + '>' + l.to + '|' + l.day;
const tripKey = t => t.key ||= t.groupId + '|' + t.legs.map(legKey).join(',');
const kindOf = l => l.checked ? 'checked' : l.kind === 'saved' ? 'saved' : 'calendar';

const landsOn = (live, leg) => live.arrives ? dayNum(String(live.arrives).slice(0, 10)) : leg.day;

// Chance that the whole trip fits the money left, from what is known about each leg and stay.
function chance(trip, need, book, stayLevel) {
  let mean = 0, variance = 0, time = 1;
  // Each later flight must leave at least two days after the previous one lands, as the live check requires.
  for (let i = 0; i < trip.cities.length; i++) {
    const live = book.get(legKey(trip.legs[i])), gap = trip.legs[i + 1].day - trip.legs[i].day;
    if (live) { if (trip.legs[i + 1].day - landsOn(live, trip.legs[i]) < 2) return { p: 0, use: 0, mean: 0, late: true }; }
    else if (gap <= 2 && trip.hops[i] >= 2500) time *= 0.5; // a flight this long often lands the next day
  }
  for (const l of trip.legs) {
    const live = book.get(legKey(l)); if (live === null) return { p: 0, use: 0, mean: 0 };
    const e = ERROR[live ? 'checked' : kindOf(l)], usd = (live ? live.priceUsd : l.priceUsd) * need.adults; // unchecked prices were moved to their usual live level when listed
    mean += usd; variance += (usd * e.sd) ** 2;
  }
  trip.cities.forEach((c, i) => { const usd = c.nightlyUsd * trip.nights[i] * need.rooms * (stayLevel.get(c.cityId) ?? 1); mean += usd; variance += (usd * ERROR.hotel.sd) ** 2; });
  return { p: time * normal((need.spendUsd - mean) / Math.sqrt(variance || 1)), use: mean / need.spendUsd, mean };
}

// The website's own comfort rules (nights against travel time, backtracking, rushed trips), asked before anything is paid
// for. nights are the real ones: a flight of 5,500 km or more usually lands the next day, so its stay loses a night.
function comfort(origin, km = engine._internal.km) {
  const { evaluateTour } = require('../routing/route-feasibility'), seen = new Map();
  const names = new Intl.DisplayNames(['en'], { type: 'region' }), land = cc => names.of(cc) || cc;
  const home = { city: origin.label, countryCode: origin.countryCode, country: land(origin.countryCode), latitude: origin.lat, longitude: origin.lon, airportCode: origin.homeCode };
  const ask = (path, nights, stops = []) => {
    const k = path.map(c => c.code).join('>') + '|' + nights.join(',') + '|' + stops.join(','); if (seen.has(k)) return seen.get(k);
    const at = [origin, ...path, origin], legs = at.slice(1).map((c, i) => ({ distanceKm: km(at[i], c) || 0, stops: stops[i] || 0 }));
    const ok = evaluateTour({ origin: home, stops: path.map((c, i) => ({ cityId: c.cityId, city: c.name, countryCode: c.countryCode, country: land(c.countryCode), latitude: c.lat, longitude: c.lon, nights: nights[i] })), legs, totalNights: nights.reduce((a, b) => a + b, 0) }, {}).accepted;
    seen.set(k, ok); return ok;
  };
  return { ask, planned: (path, nights, stops) => ask(path, nights.map((n, i) => (km(i ? path[i - 1] : origin, path[i]) || 0) >= 5500 ? n - 1 : n), stops) };
}

// Every multi-city trip leaving in one month, from the same exact search the Opportunity Engine uses.
function listTrips({ origin, cities, fares, month, capUsd, now, options, rules = comfort(origin) }) {
  const homes = new Set(origin.codes), start = month + '-01', last = isoDay(dayNum(start) + 31 + options.tailDays);
  const rows = fares.filter(f => { const d = String(f.departureDate || f.date).slice(0, 10); return d >= start && d <= last && (!homes.has(f.origin || f.from) || d.slice(0, 7) === month); })
    .map(f => f.origin ? f : { ...f, origin: f.from, destination: f.to, departureDate: f.date });
  const kind = new Map();
  for (const f of rows) { const k = `${f.origin}>${f.destination}|${dayNum(f.departureDate)}`, saved = f.source === 'travelpayouts-cached' || f.source === 'travelpayouts-month-matrix'; if (!saved || !kind.has(k)) kind.set(k, saved ? 'saved' : 'calendar'); }
  // Plan on what each kind of fare usually turns out to cost, not on what it says. A saved fare never replaces a calendar one.
  const known = new Set([...kind].filter(([, k]) => k === 'calendar').map(([k]) => k));
  const planned = rows.map(f => { const saved = f.source === 'travelpayouts-cached' || f.source === 'travelpayouts-month-matrix'; if (saved && known.has(`${f.origin}>${f.destination}|${dayNum(f.departureDate)}`)) return null; return { ...f, source: SOURCE, priceUsd: f.priceUsd * ERROR[saved ? 'saved' : 'calendar'].mid }; }).filter(Boolean);
  const legIndex = engine.buildLegIndex(planned, { now, maxAgeMs: options.fareMaxAgeMs, dailyMaxAgeMs: options.fareMaxAgeMs });
  // Two-city trips are listed in full; three-city trips share a separate limit, so they can never crowd out the pairs.
  const pairs = engine.enumerate({ origin, cities, legIndex, capUsd, now, options: { maxStatesVisited: options.maxStates, maxCities: 2, acceptRoute: rules.planned } });
  const triples = engine.enumerate({ origin, cities, legIndex, capUsd, now, options: { maxStatesVisited: options.maxStates, acceptRoute: rules.planned, minCities: 3, maxCities: 3, maxNightsPerCity: 5 } });
  const trips = [];
  for (const g of [...pairs.groups.values(), ...triples.groups.values()]) for (const v of new Set(g.variants.values())) {
    const cs = v.order.map(c => cities.get(c)), places = [origin, ...cs];
    trips.push({ groupId: g.id, groupKey: g.key, order: v.order, nights: v.nights, cities: cs, legs: v.legs.map(l => ({ ...l, kind: kind.get(legKey(l)) })), month, hops: cs.map((c, i) => engine._internal.km(places[i], c) || 0),
      countries: new Set(cs.map(c => c.countryCode)).size, regions: new Set(cs.map(c => c.region)),
      appeal: cs.reduce((n, c) => n + 0.5 * (c.wow ?? 0.5) + 0.5 * (c.quality ?? 0.35), 0) / cs.length });
  }
  return { trips, stats: { stoppedAtLimit: pairs.stats.stoppedAtLimit, triplesStopped: triples.stats.stoppedAtLimit } };
}

// How much a trip adds: experience, more than one country, good use of the budget, places the bank does not have yet, and
// parts of the world this need does not have yet (without that, most of the bank was Europe, where most flights are).
const mixOf = t => [...t.regions].sort().join('+');
function worth(trip, odds, held, cityUse) {
  const shared = held.length ? Math.max(...held.map(h => trip.cities.reduce((n, c) => n + (h.ids.has(c.cityId) ? 1 : h.lands.has(c.countryCode) ? 0.5 : 0), 0) / trip.cities.length)) : 0;
  const fresh = trip.cities.reduce((n, c) => n + 1 / (1 + (cityUse.get(c.cityId) || 0)), 0) / trip.cities.length;
  const use = odds.use >= 0.8 ? 1 : Math.max(0, odds.use / 0.8);
  const mix = mixOf(trip), sameMix = held.filter(h => h.mix === mix).length;
  return 0.15 * trip.appeal + 0.25 * (trip.countries > 1 ? 1 : 0) + 0.1 * use + 0.2 * fresh * (1 - 0.8 * shared) + 0.3 / (1 + sameMix);
}

// needs: [{ month, budgetUsd, adults, rooms?, weight? }]
// checkLeg({from,to,date}) -> { priceUsd (one adult), stops, minutes, observedAt } | null (no flight or no answer: { retry: true })
// checkStay({city, checkin, nights, adults, rooms}) -> { usd } | null. Its price is used here and not kept.
async function build({ origin, cities, fares, needs, now, checkLeg, checkStay, stayLevel = new Map(), options = {} }) {
  const o = { ...DEFAULTS, fareMaxAgeMs: 7 * DAY, ...options }, book = new Map(), level = new Map(stayLevel), cityUse = new Map(), banked = new Map();
  const spent = { flights: 0, stays: 0 }, report = { listed: {}, checked: 0, passed: 0, failed: {}, reusedLegs: 0 };
  const open = needs.map(n => ({ rooms: Math.ceil(n.adults / 2), weight: 1, ...n, spendUsd: n.budgetUsd * o.spend, held: [], tried: new Set(), done: false }));
  const lists = new Map(), rules = comfort(origin);
  for (const month of new Set(open.map(n => n.month))) {
    const cap = Math.max(...open.filter(n => n.month === month).map(n => n.spendUsd));
    const l = listTrips({ origin, cities, fares, month, capUsd: cap, now, options: o, rules }); lists.set(month, l.trips); report.listed[month] = { trips: l.trips.length, partial: l.stats.stoppedAtLimit, partialTriples: l.stats.triplesStopped };
  }
  // A short list per need, scored once with what is known at the start; the rest of the work looks only at these.
  for (const n of open) {
    const scored = []; for (const t of lists.get(n.month)) { const c = chance(t, n, book, level); if (c && c.p >= o.minChance && c.use >= o.minUse) scored.push([c.p * worth(t, c, [], cityUse), t]); }
    scored.sort((a, b) => b[0] - a[0]); const perGroup = new Map(); n.list = [];
    for (const [, t] of scored) { const k = perGroup.get(t.groupId) || 0; if (k >= 3) continue; perGroup.set(t.groupId, k + 1); n.list.push(t); }
    if (n.list.length > o.maxCandidatesPerNeed) { const seen = new Map(); n.list = n.list.map((t, i) => { const m = mixOf(t), k = seen.get(m) || 0; seen.set(m, k + 1); return [k < 300 ? 0 : 1, i, t]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, o.maxCandidatesPerNeed).map(x => x[2]); }
    n.fits = perGroup.size;
  }
  // A long build can stop between two trips and go on later from what it wrote down: which trips were tried, which passed, and
  // the flight answers already paid for. No hotel price is in it; hotel levels are learned again from the next checks.
  const state = () => ({ spent, book: [...book], cityUse: [...cityUse], report: { checked: report.checked, passed: report.passed, failed: report.failed, reusedLegs: report.reusedLegs },
    needs: open.map(n => ({ id: n.month + '|' + n.budgetUsd + '|' + n.adults, done: n.done, tried: [...n.tried], held: n.held.map(h => ({ ...h, ids: [...h.ids], lands: [...h.lands] })) })),
    banked: [...banked].map(([k, b]) => [k, { fits: b.fits, trip: { groupId: b.trip.groupId, groupKey: b.trip.groupKey, order: b.trip.order, nights: b.trip.nights, legs: b.trip.legs, lands: b.trip.lands } }]) });
  if (o.resume) {
    const r = o.resume; Object.assign(spent, r.spent); Object.assign(report, r.report); r.book.forEach(([k, v]) => book.set(k, v)); r.cityUse.forEach(([k, v]) => cityUse.set(k, v));
    for (const [k, b] of r.banked) banked.set(k, { fits: b.fits, trip: { ...b.trip, cities: b.trip.order.map(c => cities.get(c)) } });
    for (const x of r.needs) { const n = open.find(y => y.month + '|' + y.budgetUsd + '|' + y.adults === x.id); if (n) Object.assign(n, { done: x.done, tried: new Set(x.tried), held: x.held.map(h => ({ ...h, ids: new Set(h.ids), lands: new Set(h.lands) })) }); }
  }
  const fail = why => { report.failed[why] = (report.failed[why] || 0) + 1; };
  let started = false;
  while (spent.flights < o.flightRequests && spent.stays < o.stayRequests) {
    if (started && o.onStep) await o.onStep(state); started = true;
    if (o.pause?.()) return { paused: true, state: state(), report };
    // The need furthest from its target goes next, busy ones first.
    const n = open.filter(x => !x.done && x.held.length < o.perNeed).sort((a, b) => b.weight / (1 + b.held.length) - a.weight / (1 + a.held.length))[0]; if (!n) break;
    let best = null;
    for (const t of n.list) {
      if (n.tried.has(tripKey(t)) || t.cities.some(x => (cityUse.get(x.cityId) || 0) >= o.maxPerCity)) continue; const c = chance(t, n, book, level); if (!c || c.p < o.minChance) continue;
      const fresh = t.legs.filter(l => !book.has(legKey(l))).length, value = c.p * worth(t, c, n.held, cityUse) / (2 + fresh);
      if (!best || value > best.value) best = { t, value, fresh };
    }
    if (!best) { n.done = true; continue; }
    const t = best.t; n.tried.add(tripKey(t)); report.checked++; report.reusedLegs += t.legs.length - best.fresh;
    let why = null;
    for (const l of t.legs) {
      const k = legKey(l); if (!book.has(k)) { if (spent.flights >= o.flightRequests) { why = 'request-budget'; break; } spent.flights++; const r = await checkLeg({ from: l.from, to: l.to, date: isoDay(l.day) }); if (r?.retry) { why = 'no-answer'; break; } book.set(k, r && r.priceUsd > 0 ? r : null); }
      if (!book.get(k)) { why = 'no-flight'; break; }
      const c = chance(t, n, book, level); if (c.p < 0.1) { why = c.late ? 'too-little-time' : 'too-dear'; break; } // stop paying for a trip that can no longer fit
    }
    // From here on with the real landing days and stops, as the live check will see them.
    const lands = why ? [] : t.cities.map((_, i) => Math.max(t.legs[i].day, landsOn(book.get(legKey(t.legs[i])), t.legs[i]))), stay = lands.map((d, i) => t.legs[i + 1].day - d);
    if (!why && !(rules.ask(t.cities, stay, t.legs.map(l => book.get(legKey(l)).stops || 0)) && rules.planned(t.cities, t.nights, t.legs.map(l => book.get(legKey(l)).stops || 0)))) why = 'comfort-rules';
    let hotels = 0;
    for (let i = 0; !why && i < t.cities.length; i++) {
      if (spent.stays >= o.stayRequests) { why = 'request-budget'; break; }
      const c = t.cities[i]; spent.stays++; const r = await checkStay({ city: c, checkin: isoDay(lands[i]), nights: stay[i], adults: n.adults, rooms: n.rooms });
      if (r?.retry) why = 'no-answer'; else if (!(r?.usd > 0)) why = 'no-stay'; else { hotels += r.usd; level.set(c.cityId, Math.min(3, Math.max(0.3, r.usd / (c.nightlyUsd * stay[i] * n.rooms)))); }
    }
    const flights = why ? 0 : t.legs.reduce((s, l) => s + book.get(legKey(l)).priceUsd, 0) * n.adults, total = flights + hotels;
    if (!why && total > n.spendUsd) why = 'too-dear';
    if (why) { fail(why); continue; }
    report.passed++;
    // One check serves every need the same total also fits: same month and party, a higher budget it still uses well.
    for (const x of open) if (x.month === n.month && x.adults === n.adults && total <= x.spendUsd && (x === n || total >= x.spendUsd * o.minUse) && !x.held.some(h => h.groupId === t.groupId)) {
      x.tried.add(tripKey(t)); x.held.push({ groupId: t.groupId, mix: mixOf(t), ids: new Set(t.cities.map(c => c.cityId)), lands: new Set(t.cities.map(c => c.countryCode)) });
      t.lands = lands.map((d, i) => d - t.legs[i].day);
      const key = tripKey(t); if (!banked.has(key)) banked.set(key, { trip: t, fits: [] });
      banked.get(key).fits.push({ month: x.month, adults: x.adults, budgetUsd: x.budgetUsd });
    }
    for (const c of t.cities) cityUse.set(c.cityId, (cityUse.get(c.cityId) || 0) + 1);
  }
  const groups = new Map();
  for (const { trip: t, fits } of banked.values()) {
    if (!groups.has(t.groupKey)) groups.set(t.groupKey, { key: t.groupKey, id: t.groupId, size: t.order.length, itineraries: 0, variants: new Map() });
    const g = groups.get(t.groupKey), legs = t.legs.map(l => { const r = book.get(legKey(l)); return { from: l.from, to: l.to, day: l.day, priceUsd: r.priceUsd, stops: r.stops ?? null, minutes: r.minutes ?? null, observedAt: Date.parse(r.observedAt) || now, daily: true }; });
    // hotelUsd stays our own planning estimate; the rate a supplier quoted is never written.
    g.itineraries++; g.variants.set(legs.map(l => l.from + l.to + l.day).join(','), { order: t.order, nights: t.nights, legs, flightUsd: legs.reduce((s, l) => s + l.priceUsd, 0), hotelUsd: t.cities.reduce((s, c, i) => s + c.nightlyUsd * t.nights[i], 0), totalNights: t.nights.reduce((a, b) => a + b, 0), fits, lands: t.lands });
  }
  report.spent = spent; report.needs = open.map(n => ({ month: n.month, budgetUsd: Math.round(n.budgetUsd), adults: n.adults, possibleGroups: n.fits, held: n.held.length }));
  return { groups, cities, report };
}

// The part of a bank that answers one request: trips that passed for this party, a budget no larger than the customer's, and
// the asked month. Returns null when there is nothing, so the normal search runs untouched.
function forRequest(bank, { month = null, budgetUsd, adults, now = Date.now(), minUse = DEFAULTS.minUse }) {
  if (!bank || !(budgetUsd > 0)) return null;
  const today = Math.floor(now / DAY), groups = new Map();
  for (const [key, g] of bank.groups) {
    const variants = new Map();
    for (const [k, v] of g.variants) {
      if (v.legs[0].day <= today + 1 || v.legs.some(l => now - l.observedAt > (bank.holdMs || DEFAULTS.holdMs))) continue;
      const fit = (v.fits || []).filter(f => f.adults === adults && (!month || f.month === month) && f.budgetUsd <= budgetUsd * 1.001 && f.budgetUsd >= budgetUsd * minUse).sort((a, b) => a.budgetUsd - b.budgetUsd)[0]; if (!fit) continue;
      // The whole trip fitted this budget, so its stays cost no more than what the flights left.
      const rooms = Math.ceil(adults / 2), left = (fit.budgetUsd * DEFAULTS.spend * 0.995 - v.flightUsd * adults) / rooms;
      variants.set(k, { ...v, hotelUsd: Math.max(0, Math.min(v.hotelUsd, left)), passed: true });
    }
    if (variants.size) groups.set(key, { ...g, variants });
  }
  return groups.size ? { ...bank, groups } : null;
}

// Loader for the existing candidate source: (origin text, query, request) -> the matching part of the stored bank, or null.
function loader(load) {
  return async (originText, query = {}, { budgetUsd, adults, now } = {}) => {
    const bank = await load(originText); if (!bank || bank.expired) return bank || null;
    if (query.departureDate || query.returnDate || Number(query.children) > 0) return null; // exact dates and children: the normal search
    return forRequest(bank, { month: query.month || query.departureMonth || null, budgetUsd, adults, now });
  };
}

module.exports = { loader, SOURCE, DEFAULTS, ERROR, build, forRequest, chance, listTrips, worth, _internal: { normal, legKey } };
