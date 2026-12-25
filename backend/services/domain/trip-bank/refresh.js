'use strict';
// GV-TRIP-BANK-PROD-002: spends the background builder's requests, one trip at a time, always on the trip that adds most for the
// requests it needs. There is no schedule to follow and nothing to rebuild: a trip about to expire simply stops counting, its
// need opens again, and it or a better trip is checked. What customers' own searches found counts exactly the same.
const engine = require('../opportunities/opportunity-engine'), M = require('./memory'), P = require('./plan');
const isoDay = engine._internal.isoDay;

// stock: trips already in the memory, [{ groupKey, month, adults, steps, places, until, trip }]; one that expires before `until` is not counted.
const holds = (h, n) => h.adults === n.adults && h.month === n.month && h.steps.some(s => s <= n.step && s >= n.step * M.MIN_USE);
function stockOf(groups) {
  const out = []; for (const g of groups.values()) for (const v of g.variants.values()) out.push({ groupKey: g.key, month: isoDay(v.legs[0].day).slice(0, 7), adults: v.adults, steps: v.steps, places: g.key.split('+'), until: v.until, trip: M.tripKey(v.ids, v.legs.map(l => isoDay(l.day)), v.adults) }); return out;
}

// lists: { [adults]: trips } from plan.shortlist. checkLeg({ from, to, date, adults }) -> { usd (whole party), stops, minutes, lands,
// observedAt } | { none: true } | { retry: true }. checkStay({ city, checkin, nights, adults, rooms }) -> { usd } | { none } | { retry }.
// keep({ trip | legs }): writes what was learned, after every trip, so an interruption loses nothing.
async function refresh({ lists, needs, stock, fails = new Map(), book, level, now, until, rules, checkLeg, checkStay, keep = async () => {}, limits, pause = () => false, clock = () => now, options = {} }) {
  const o = { ...P.DEFAULTS, ...P.VALUE, ...options }, ctx = { book, level, now, rules, options: o }, spent = { flights: 0, stays: 0 }, report = { checked: 0, passed: 0, failed: {}, reusedLegs: 0, trips: [] }, use = new Map(), tried = new Set(), valid = stock.filter(h => h.until > until), have = new Set(valid.map(h => h.trip)); // asked again, those would only answer the same
  const open = needs.map(n => ({ ...n, held: new Set(valid.filter(h => holds(h, n)).map(h => h.groupKey)) }));
  for (const key of new Set(valid.map(h => h.groupKey))) for (const id of key.split('+')) use.set(id, (use.get(id) || 0) + 1);
  const byParty = new Map(); for (const n of open) { const k = n.month + '|' + n.adults; if (!byParty.has(k)) byParty.set(k, []); byParty.get(k).push(n); }
  const all = Object.entries(lists).flatMap(([a, trips]) => trips.map(t => ({ t, adults: Number(a), needs: byParty.get(t.month + '|' + a) || [], id: P.tripId(t) + '|' + a, key: M.tripKey(t.cities.map(c => c.cityId), t.legs.map(l => isoDay(l.day)), Number(a)) }))).filter(x => x.needs.length && !have.has(x.key)).map(x => ({ ...x, failed: fails.get(x.key) || 0 })); // failed: the largest budget it failed at lately
  // What a pass would add: the share of customers it serves, less the more trips they already have, times what kind of trip it is
  // and how rare its places are; divided by the requests it needs.
  function score(x) {
    if (tried.has(x.id)) return null; const c = P.cost(x.t, x.adults, ctx); if (!c) return null;
    let gain = 0, best = 0; for (const n of x.needs) { if (n.step <= x.failed || c.mean < P.spend(n.step) * M.MIN_USE || n.held.has(x.t.groupKey)) continue; const p = P.passAt(c, n.step); if (p < o.minChance) continue; best = Math.max(best, p); gain += p * n.weight * P.quality(x.t, o, n.step / x.adults) / (1 + n.held.size / o.enough) ** 2; }
    if (!gain) return null; const places = x.t.cities.map(k => use.get(k.cityId) || 0); if (places.some(k => k >= o.maxPerCity)) return null;
    return { x, c, best, value: gain * c.life * (places.reduce((n, k) => n + 1 / (1 + k), 0) / places.length) ** o.rare / (0.5 + c.fresh + o.stayCost * x.t.cities.length) };
  }
  const fail = why => { report.failed[why] = (report.failed[why] || 0) + 1; };
  // Scores only fall as trips are added, except where a flight became known: rank all once, then look again at the best ones and
  // at trips sharing a new flight.
  let ranked = all.map(score).filter(Boolean).sort((a, b) => b.value - a.value); const byLeg = new Map(); for (const x of all) for (const l of x.t.legs) { const k = P.legId(l, x.adults); if (!byLeg.has(k)) byLeg.set(k, []); byLeg.get(k).push(x); }
  function next() {
    for (;;) { const top = ranked.shift(); if (!top) return null; const again = score(top.x); if (!again) continue; if (!ranked.length || again.value >= ranked[0].value - 1e-12) return again; let i = ranked.findIndex(r => r.value < again.value); if (i < 0) i = ranked.length; ranked.splice(i, 0, again); }
  }
  while (spent.flights < limits.flights && spent.stays < limits.stays && !pause()) {
    const pick = next(); if (!pick || pick.value < o.stop) { report.enough = true; break; }
    const { t } = pick.x, adults = pick.x.adults, rooms = Math.ceil(adults / 2), top = Math.max(...pick.x.needs.filter(n => pick.c.mean >= P.spend(n.step) * M.MIN_USE).map(n => n.step)), learned = []; let why = null;
    if (spent.flights + pick.c.fresh > limits.flights || spent.stays + t.cities.length > limits.stays) { tried.add(pick.x.id); continue; } // does not fit what is left: a shorter one may
    tried.add(pick.x.id); report.checked++; report.reusedLegs += t.legs.length - pick.c.fresh;
    const live = l => { const r = book.get(P.legId(l, adults)); return r && now - r.observedAt < o.reuseMs ? r : null; };
    // The least certain flight first: a trip that cannot work should show it before more is paid for it.
    for (const i of t.legs.map((_, i) => i).sort((a, b) => pick.c.risk[b] - pick.c.risk[a])) {
      const l = t.legs[i]; if (live(l)) continue;
      spent.flights++; const r = await checkLeg({ from: l.from, to: l.to, date: isoDay(l.day), adults }); if (!r || r.retry) { why = 'no-answer'; break; }
      const row = { usd: r.none ? 0 : r.usd, stops: r.stops ?? null, minutes: r.minutes ?? null, lands: r.lands || 0, observedAt: r.observedAt || clock() }; book.set(P.legId(l, adults), row); learned.push({ from: l.from, to: l.to, date: isoDay(l.day), adults, ...row });
      if (!(row.usd > 0)) { why = 'no-flight'; break; }
      const c = P.cost(t, adults, ctx); if (!c) { why = 'comfort-rules'; break; } if (P.passAt(c, top) < o.giveUp) { why = 'too-dear'; break; }
    }
    // From here on with the real landing days and stops, as the live check will see them.
    const lands = why ? [] : t.cities.map((_, i) => live(t.legs[i]).lands || 0), stay = lands.map((d, i) => t.legs[i + 1].day - t.legs[i].day - d), stops = why ? [] : t.legs.map(l => live(l).stops || 0);
    if (!why && !(rules.ask(t.cities, stay, stops) && rules.planned(t.cities, t.nights, stops))) why = 'comfort-rules';
    let hotels = 0;
    if (!why) {
      const answers = await Promise.all(t.cities.map((c, i) => { spent.stays++; return checkStay({ city: c, checkin: isoDay(t.legs[i].day + lands[i]), nights: stay[i], adults, rooms }); }));
      answers.forEach((r, i) => { if (!r || r.retry) why ||= 'no-answer'; else if (!(r.usd > 0)) why ||= 'no-stay'; else { hotels += r.usd; const c = t.cities[i]; level.set(c.cityId, Math.min(3, Math.max(0.3, r.usd / (c.nightlyUsd * stay[i] * rooms)))); } });
    }
    const total = why ? 0 : t.legs.reduce((n, l) => n + live(l).usd, 0) + hotels; if (!why && total > P.spend(top)) why = 'too-dear';
    if (why) fail(why);
    const failed = why === 'comfort-rules' && lands.length ? M.ANY_BUDGET : why === 'too-dear' && hotels > 0 ? top : 0;
    const trip = why ? null : { cities: t.cities.map(c => c.cityId), adults, lands, totalUsd: total, budgetUsd: 0, legs: t.legs.map(l => ({ from: l.from, to: l.to, date: isoDay(l.day), ...live(l) })) };
    if (trip) { report.passed++; report.trips.push({ groupKey: t.groupKey, month: t.month, adults, countries: t.countries, cities: t.cities.length, steps: M.stepsFor(total) });
      const h = { groupKey: t.groupKey, month: t.month, adults, steps: M.stepsFor(total) }; for (const n of open) if (holds(h, n)) n.held.add(t.groupKey); for (const c of t.cities) use.set(c.cityId, (use.get(c.cityId) || 0) + 1); }
    await keep({ trip, legs: learned, spent, fail: failed ? { cities: t.cities.map(c => c.cityId), dates: t.legs.map(l => isoDay(l.day)), adults, budgetCad: failed } : null });
    if (learned.length) { const again = new Set(learned.flatMap(l => byLeg.get(M.legKey(l.from, l.to, l.date, adults)) || [])); if (again.size) { ranked = ranked.filter(r => !again.has(r.x)); ranked.push(...[...again].map(score).filter(Boolean)); ranked.sort((a, b) => b.value - a.value); } }
  }
  return { spent, report, needs: open.map(n => ({ month: n.month, step: n.step, adults: n.adults, weight: n.weight, held: n.held.size })) };
}

module.exports = { refresh, stockOf, holds };
