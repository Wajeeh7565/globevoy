'use strict';
// GV-TRIP-BANK-PROD-002: the trip bank's memory. One row per fact, in the fare-map table the search already reads and writes.
//
//   TBPASS#<origin>#<day>   a trip that passed the full live check: places, dates, party, whole-party flight prices with the time
//                           each was seen, landing days, and which round budgets the whole trip fitted
//                           ... and, as "x" rows, a trip that failed it: a code of the trip and the budget it did not fit (rounded),
//                           so that the next customer's requests are not spent on the same failure
//   TBLEG#<day>             one live flight price: route, date, party, whole-party price and time; price 0 = no flight was offered
//   TBASK#<day>             one search: origin, month, budget step, party, the places shown, and how the bank's trips did in its
//                           live checks
//   TBCTRL                  BRAKE (emergency stop), RUN#<origin> (the builder's lease and today's spending)
//
// Rows are written by customers' searches, whose live checks are paid for anyway, and by the background builder (build-job.js).
// Each row is complete in itself and written in one atomic step, so there is no bank file that could be half finished or damaged:
// an unreadable row is one trip less. Nothing older than 36 hours is used, counted from the oldest flight price in the trip.
//
// Never stored: who searched, an exact budget, or any hotel, room, rate, link or stay price (Nuitee does not permit a rate cache;
// Ignav permits keeping fares). A remembered trip is only a better guess: it is checked live again before anyone sees it.
const { createHash, randomUUID } = require('node:crypto');
const store = require('../fare-map/fare-map-store'), engine = require('../opportunities/opportunity-engine'), { placeKey, cityTag } = require('./airports');

const HOUR = 3600000, DAY = 24 * HOUR, HOLD_MS = 36 * HOUR, RELOAD_MS = 60000, WAIT_MS = 1000, FLUSH_MS = 300, KEEP_DAYS = 15, MAX_PAGES = 4;
const CAD_USD = 0.735, SPEND = 0.9, MIN_USE = 0.6;
// Round budgets in C$. A trip "fits" a step when it costs at most 90% of it and at least 60% of that amount.
const STEPS = Object.freeze([500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000, 5000, 6000, 7500, 10000, 15000]);
const HEALTH = Object.freeze({ checks: 20, passShare: 0.5 });
const iso = ms => new Date(ms).toISOString().slice(0, 10), dayNum = engine._internal.dayNum, cents = x => Math.round(x * 100) / 100;
const table = options => store.tableName(options.env || process.env), client = options => options.dynamo || store._internal.client(options);
const send = (options, name, input) => client(options).send(store._internal.cmd(name, input));
const stepFor = budgetUsd => [...STEPS].reverse().find(s => s * CAD_USD <= budgetUsd * 1.001) || STEPS[0];
const stepsFor = totalUsd => STEPS.filter(s => totalUsd <= s * CAD_USD * SPEND && totalUsd >= s * CAD_USD * SPEND * MIN_USE);
const row = (pk, sk, value, now) => ({ pk: { S: pk }, sk: { S: sk }, v: { S: JSON.stringify(value) }, at: { N: String(now) }, ttl: { N: String(Math.floor((now + KEEP_DAYS * DAY) / 1000)) } });
const short = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 24);

// The corrected airports a trip's flights were asked at, '' for nearly every trip (airports.js).
const tagOf = ids => ids.map(id => cityTag(id)).filter(Boolean).join('+');

// ---- rows -----------------------------------------------------------------------------------------------------------
// trip: { cities: [cityId], legs: [{ from, to, date, usd (whole party), stops, minutes, observedAt }], lands: [days after departure], adults, totalUsd, budgetUsd? }
function passRow(home, trip, now) {
  const { cities, legs, lands, adults, totalUsd, budgetUsd = 0 } = trip;
  if (!/^[A-Z]{3}$/.test(home || '') || !cities?.length || legs?.length !== cities.length + 1 || !(adults >= 1) || !(totalUsd > 0)) return null;
  if (legs.some(l => !/^[A-Z]{3}$/.test(l.from || '') || !/^[A-Z]{3}$/.test(l.to || '') || !/^\d{4}-\d{2}-\d{2}$/.test(l.date || '') || !(l.usd > 0) || !(now - l.observedAt < HOLD_MS && l.observedAt <= now + 300000))) return null;
  if (lands.length !== cities.length || lands.some(n => !(n >= 0 && n <= 2))) return null;
  const steps = stepsFor(totalUsd), own = Math.floor(budgetUsd / CAD_USD / 50) * 50; // the asked budget, rounded down to C$50, when it fits
  if (own >= STEPS[0] && !steps.includes(own) && totalUsd <= own * CAD_USD * SPEND) steps.push(own);
  if (!steps.length) return null;
  const tag = tagOf(cities), v = { c: cities, l: legs.map(l => [l.from, l.to, l.date, cents(l.usd), l.stops ?? null, l.minutes ?? null, l.observedAt]), d: lands, a: adults, f: steps.sort((a, b) => a - b), ...(tag ? { p: tag } : {}) };
  return row(`TBPASS#${home}#${iso(now)}`, short([v.c, v.l.map(l => l.slice(0, 3)), v.a]), v, now);
}
const legKey = (from, to, date, adults) => `${placeKey(from)}>${placeKey(to)}|${date}|${adults}`;
const legRow = ({ from, to, date, adults, usd, stops, minutes, lands, observedAt }, now) => row('TBLEG#' + iso(now), legKey(from, to, date, adults), [cents(usd || 0), stops ?? null, minutes ?? null, lands ?? 0, observedAt], now);

async function write(items, options) {
  const name = table(options); if (!name) return;
  const last = new Map(items.filter(Boolean).map(i => [i.pk.S + '|' + i.sk.S, i])), all = [...last.values()]; // one batch may not hold the same key twice
  for (let i = 0; i < all.length; i += 25) {
    let left = all.slice(i, i + 25).map(Item => ({ PutRequest: { Item } }));
    for (let n = 0; left.length && n < 2; n++) left = (await send(options, 'BatchWriteItemCommand', { RequestItems: { [name]: left } }))?.UnprocessedItems?.[name] || [];
  }
}

// A failed check that says something about the trip itself: the stays or the whole trip cost too much for this budget (then for every
// smaller one too), or its flights and nights do not fit together (then for every budget). No answer in time says nothing.
const ANY_BUDGET = 1e6, FAILED = Object.freeze({ 'fare-map-live-hotels-exceed-protected-budget': 'budget', 'fare-map-live-total-exceeds-protected-budget': 'budget', 'fare-map-final-business-or-date-guard': 'any', 'fare-map-live-arrival-or-stay-conflict': 'any' });
const tripKey = (ids, dates, adults) => short([ids.map(x => { const id = String(x).toLowerCase(), a = cityTag(id); return a ? `${id}:${a}` : id; }), dates, adults]);
const failRow = (home, { cities, dates, adults, budgetCad }, now) => /^[A-Z]{3}$/.test(home || '') && cities?.length && dates?.length === cities.length + 1 && dates.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) && budgetCad > 0
  ? row(`TBPASS#${home}#${iso(now)}`, 'x' + tripKey(cities, dates, adults), { x: Math.min(ANY_BUDGET, Math.ceil(budgetCad / 50) * 50) }, now) : null;

// ---- one search -----------------------------------------------------------------------------------------------------
// Writes start at once, next to the checks still running; flush() waits at most 300 ms. A failed write never matters to a search.
function recorder({ query, options = {}, clock = Date.now }) {
  const pricing = require('../pricing/budget-presentation'), party = require('../pricing/traveller-pricing').normalizeParty(query), adults = party.adults;
  const home = require('../opportunities/opportunity-world').resolveOrigin(query.origin || query.originCode)?.homeCode, writes = [], stats = { trips: 0, legs: 0 };
  let budgetUsd = NaN; try { budgetUsd = Number(query.budget) * pricing.currencyToUsdRate(query.currency || 'CAD'); } catch (_) { /* unknown currency: nothing is kept */ }
  const usable = !!table(options) && !!home && budgetUsd > 0 && !(party.children > 0 || party.infants > 0) && party.rooms === Math.ceil(adults / 2);
  const put = items => { items = held.get(home)?.value.why === 'brake' ? [] : items.filter(Boolean); if (items.length) writes.push(Promise.resolve().then(() => write(items, options)).catch(() => {})); return items.length; };
  const live = l => l?.liveFareVerified === true && l.providerDateEvidence?.sourceType === 'LIVE' && Number(l.estimatedTransportUsd) > 0;
  // The planner's own airport codes, so that a price is found again under the same name.
  const facts = (plan, l) => { const p = plan?.providerDateEvidence || {}, e = l.providerDateEvidence, date = String(l.departureDate || '').slice(0, 10); return { from: p.origin, to: p.destination, date, adults, usd: Number(l.estimatedTransportUsd), stops: e.stops ?? null, minutes: e.durationMinutes ?? null, lands: e.arrivalDate ? Math.max(0, dayNum(e.arrivalDate) - dayNum(date)) : 0, observedAt: Date.parse(e.observedAt) }; };
  const seen = new Map(); // what this search itself has learned, ready at once for its next checks
  return { stats, usable, seen,
    // After every live flight check, also a failed one: what each flight costs now for this party, or that there is none.
    legs(planned, checked, summary) { if (!usable) return; try {
      const now = clock(), plan = planned?.legs || [], out = [];
      if (checked?.legs?.length === plan.length) checked.legs.forEach((l, i) => { if (live(l) && l.departureDate === plan[i].departureDate) out.push(facts(plan[i], l)); });
      for (const f of summary?.failedLegs || []) if (f.reason === 'no-verified-fare') { const l = plan.find(x => x.departureDate === f.departureDate), p = l?.providerDateEvidence; if (p) out.push({ from: p.origin, to: p.destination, date: f.departureDate, adults, usd: 0, observedAt: now }); }
      const good = out.filter(x => /^[A-Z]{3}$/.test(x.from || '') && /^[A-Z]{3}$/.test(x.to || '')); for (const x of good) seen.set(legKey(x.from, x.to, x.date, adults), { ...x, lands: x.lands || 0 });
      stats.legs += put(good.map(x => legRow(x, now))); } catch (_) { /* best effort */ } },
    // planned: the trip as proposed. result: its complete live check.
    keep(planned, result) { if (!usable) return false; try { if (result?.reason) return this.failed(planned, result.reason);
      const now = clock(), t = result?.tour, stops = t?.stops || [], legs = t?.legs || [], plan = planned?.legs || [], seen = result?.verification?.attempt?.live;
      if (result?.reason || !stops.length || legs.length !== stops.length + 1 || plan.length !== legs.length || !legs.every((l, i) => live(l) && l.departureDate === plan[i].departureDate)) return false;
      const totalUsd = Number(seen?.totalMinor) / 100 * pricing.currencyToUsdRate(seen?.currency || 'CAD'), l = legs.map((x, i) => facts(plan[i], x)); if (!(totalUsd <= budgetUsd * SPEND * 1.001)) return false;
      stats.trips += put([passRow(home, { cities: stops.map(s => String(s.cityId)), legs: l, lands: stops.map((s, i) => l[i].lands || Math.max(0, dayNum(s.arrivalDate || l[i].date) - dayNum(l[i].date))), adults, totalUsd, budgetUsd }, now)]); return true; } catch (_) { return false; } },
    failed(planned, reason) { const kind = Object.hasOwn(FAILED, String(reason)) && FAILED[reason]; if (kind) put([failRow(home, { cities: (planned?.stops || []).map(s => String(s.cityId)), dates: (planned?.legs || []).map(l => String(l.departureDate || '').slice(0, 10)), adults, budgetCad: kind === 'any' ? ANY_BUDGET : budgetUsd / CAD_USD }, clock())]); return false; },
    asked({ trips = 0, checks = 0, passed = 0, places = [] } = {}) { if (!usable) return; try { const now = clock(), month = query.month || query.departureMonth || ''; put([row('TBASK#' + iso(now), randomUUID(), { o: home, m: /^\d{4}-\d{2}$/.test(month) ? month : null, b: stepFor(budgetUsd), a: adults, n: trips, c: checks, p: passed, s: [...new Set(places)].slice(0, 12) }, now)]); } catch (_) { /* counting never fails a search */ } },
    async flush(ms = FLUSH_MS) { if (!writes.length) return; let t; await Promise.race([Promise.allSettled(writes), new Promise(r => { t = setTimeout(r, ms); })]); clearTimeout(t); } };
}

// ---- reading --------------------------------------------------------------------------------------------------------
async function readDay(pk, options) {
  const out = []; let start, pages = 0;
  do { const r = await send(options, 'QueryCommand', { TableName: table(options), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: pk } }, ...(start ? { ExclusiveStartKey: start } : {}) });
    for (const i of r?.Items || []) try { out.push({ sk: i.sk.S, at: Number(i.at?.N) || 0, v: JSON.parse(i.v.S) }); } catch (_) { /* one unreadable row is one trip less */ } start = r?.LastEvaluatedKey; } while (start && ++pages < MAX_PAGES);
  return out;
}
async function readOne(pk, sk, options) { const r = await send(options, 'GetItemCommand', { TableName: table(options), Key: { pk: { S: pk }, sk: { S: sk } }, ConsistentRead: true }); return r?.Item ? { at: Number(r.Item.at?.N) || 0, v: JSON.parse(r.Item.v.S) } : null; }

// Rows -> trips in the opportunity engine's own format. cities: Map code -> city (opportunity-world). Solo and couple prices of the
// same trip stay apart: a price is only ever used for the party it was asked for.
function toGroups(rows, cities, now) {
  const byId = new Map([...cities.values()].map(c => [c.cityId, c])), groups = new Map();
  for (const x of rows) {
    if (!x || !Array.isArray(x.c) || !Array.isArray(x.l) || !Array.isArray(x.f) || !(x.a >= 1) || (x.p || '') !== tagOf(x.c)) continue; // p: checked at another airport than customers use
    const cs = x.c.map(id => byId.get(id)), legs = x.l.map(([from, to, date, usd, stops, minutes, observedAt]) => ({ from, to, day: dayNum(date), priceUsd: usd / x.a, stops, minutes, observedAt, daily: true }));
    if (!cs.length || cs.some(c => !c) || legs.length !== cs.length + 1 || !legs.every((l, i) => l.priceUsd > 0 && Number.isFinite(l.day) && now - l.observedAt < HOLD_MS && l.observedAt <= now + 300000 && (!i || l.day > legs[i - 1].day))) continue;
    const key = cs.map(c => c.cityId).sort().join('+'), k = legs.map(l => l.from + l.to + l.day).join(',') + '|' + x.a, nights = cs.map((_, i) => legs[i + 1].day - legs[i].day), until = Math.min(...legs.map(l => l.observedAt)) + HOLD_MS;
    if (!groups.has(key)) groups.set(key, { key, id: engine._internal.hash(key), size: cs.length, itineraries: 0, variants: new Map() });
    const g = groups.get(key), old = g.variants.get(k), steps = [...new Set([...(old?.steps || []), ...x.f])].sort((a, b) => a - b);
    if (old && old.until >= until) { old.steps = steps; continue; }
    g.variants.set(k, { ids: cs.map(c => c.cityId), order: cs.map(c => c.code), nights, legs, adults: x.a, steps, lands: x.d, until, flightUsd: legs.reduce((s, l) => s + l.priceUsd, 0), hotelUsd: cs.reduce((s, c, i) => s + c.nightlyUsd * nights[i], 0), totalNights: nights.reduce((a, b) => a + b, 0) });
    g.itineraries = g.variants.size;
  }
  return groups;
}
// Map tripKey -> the largest budget (C$) the trip failed at in the last 36 hours and has not passed since.
function toFails(rows, now) {
  const out = new Map(), passed = new Map(); for (const { at, v } of rows) if (Array.isArray(v?.l) && Array.isArray(v.c)) { const k = tripKey(v.c, v.l.map(l => l[2]), v.a); passed.set(k, Math.max(at, passed.get(k) || 0)); }
  for (const { sk, at, v } of rows) { if (!(v?.x > 0) || !(now - at < HOLD_MS)) continue; const k = String(sk).slice(1); if (at > (passed.get(k) || 0)) out.set(k, Math.max(v.x, out.get(k) || 0)); } return out;
}
// Map "from>to|date|adults" -> { usd (whole party; 0: no flight), stops, minutes, lands, observedAt }, newest first.
function toLegs(rows, now, maxAge = HOLD_MS) {
  const out = new Map();
  for (const { sk, v } of rows) { if (!Array.isArray(v)) continue; const [usd, stops, minutes, lands, observedAt] = v; if (!(usd >= 0) || !(now - observedAt < maxAge && observedAt <= now + 300000) || out.get(sk)?.observedAt >= observedAt) continue; out.set(sk, { usd, stops, minutes, lands, observedAt }); }
  return out;
}
// The bank steps aside by itself when, over a day, fewer than half of its trips passed the live check (they passed 89% in tests).
const lastDay = (rows, now) => rows.filter(r => now - r.at < DAY).reduce((s, { v }) => ({ searches: s.searches + 1, empty: s.empty + (v.n > 0 ? 0 : 1), checks: s.checks + (v.c || 0), passed: s.passed + (v.p || 0) }), { searches: 0, empty: 0, checks: 0, passed: 0 });
function healthy(rows, now) { const { checks, passed } = lastDay(rows, now); return checks < HEALTH.checks || passed >= checks * HEALTH.passShare; }

// Share of this origin's recent pages that showed each place, so that a few places cannot fill every page.
function exposure(rows, home, now) {
  const pages = rows.filter(r => r.v.o === home && now - r.at < HOLD_MS && r.v.s?.length), out = new Map(); if (pages.length < 10) return out;
  for (const { v } of pages) for (const id of v.s) out.set(id, (out.get(id) || 0) + 1 / pages.length); return out;
}

let world = null; const held = new Map();
async function citiesNow(options, now) {
  if (options.cities) return options.cities;
  if (!world || now - world.at > 30 * 60000 || now < world.at) { const index = await require('../pricing/hotel-price-index/store').loadAll({ env: options.env, dynamo: options.dynamo }).catch(() => new Map()); world = { at: now, cities: require('../opportunities/opportunity-world').buildCities(index).cities }; }
  return world.cities;
}
const recentDays = now => [...new Set([now, now - DAY, now - HOLD_MS].map(iso))];
async function readAll(home, options, now) {
  const days = recentDays(now), [cities, brake, trips, legs, asks] = await Promise.all([citiesNow(options, now), readOne('TBCTRL', 'BRAKE', options),
    Promise.all(days.map(d => readDay(`TBPASS#${home}#${d}`, options))), Promise.all(days.map(d => readDay('TBLEG#' + d, options))), Promise.all(days.slice(0, 2).map(d => readDay('TBASK#' + d, options)))]);
  return { why: brake?.v?.on === true ? 'brake' : healthy(asks.flat(), now) ? null : 'failing-checks', shown: exposure(asks.flat(), home, now), cities, groups: toGroups(trips.flat().map(r => r.v), cities, now), fails: toFails(trips.flat(), now), legs: toLegs(legs.flat(), now) };
}
// Everything one search needs, at most a minute old. Never throws and never waits longer than a second; a failed read is
// remembered for that minute, so a storage fault cannot slow every search. { why } without groups: use V55 alone.
async function load(home, options = {}) {
  const now = (options.clock || Date.now)(), cached = held.get(home); if (!table(options)) return { why: 'no-storage' };
  if (cached && now - cached.at < RELOAD_MS && now >= cached.at && !options.fresh) return cached.value;
  const read = readAll(home, options, now).catch(() => ({ why: 'storage-error' })).then(value => { held.set(home, { at: now, value }); return value; });
  let t; const value = await Promise.race([read, new Promise(z => { t = setTimeout(() => z({ why: 'slow-storage' }), options.waitMs || WAIT_MS); })]); clearTimeout(t);
  return value;
}
// The search counts of the last two weeks, and what they say was asked for from one departure city: [{ month, step, adults }].
async function pages(options = {}, days = 14) { const now = (options.clock || Date.now)(); return (await Promise.all(Array.from({ length: days }, (_, i) => readDay('TBASK#' + iso(now - i * DAY), options).catch(() => [])))).flat(); }
const toAsked = (rows, home) => rows.filter(r => r.v.o === home && r.v.b > 0 && r.v.a >= 1).map(r => ({ month: r.v.m || null, step: r.v.b, adults: r.v.a }));
async function setBrake(on, note, options = {}) { const now = (options.clock || Date.now)(); await write([row('TBCTRL', 'BRAKE', { on: !!on, ...note }, now + 3650 * DAY)], options); return { ok: true, brake: !!on }; }

module.exports = { recorder, load, pages, toAsked, lastDay, setBrake, write, readDay, readOne, passRow, legRow, legKey, tripKey, failRow, row, toGroups, toFails, toLegs, FAILED, ANY_BUDGET, healthy, exposure, stepFor, stepsFor, recentDays, citiesNow, table, send,
  STEPS, CAD_USD, SPEND, MIN_USE, HOLD_MS, DAY, HOUR, _internal: { reset: () => { held.clear(); world = null; } } };
