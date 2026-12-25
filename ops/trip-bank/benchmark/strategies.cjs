'use strict';
// Compares ways of keeping the bank fresh on the same simulated days and prices, without customers: node strategies.cjs <name> <seed> <flights a day>
// Every strategy gets the same number of requests a month, asks through the same rules (refresh.js) and is measured every hour.
// Private inputs: BENCH_DATA (folder with world.json.gz, main4.json.gz, settings.json).
const path = require('node:path'), fs = require('node:fs'), zlib = require('node:zlib');
const root = path.resolve(__dirname, '../../..'), D = root + '/backend/services/domain/', data = process.env.BENCH_DATA; if (!data) throw Error('BENCH_DATA is not set');
for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(data + '/settings.json', 'utf8')))) if (!/KEY|SECRET|TOKEN/.test(k)) process.env[k] = String(v);
const { createWorld } = require('./world.cjs'), M = require(D + 'trip-bank/memory'), P = require(D + 'trip-bank/plan'), R = require(D + 'trip-bank/refresh'), I = require(D + 'trip-bank/inputs'), W = require(D + 'opportunities/opportunity-world');
const HOUR = 3600000, DAY = 24 * HOUR, START = Date.parse('2026-12-14T00:00:00Z'), FIRST = Date.parse('2027-01-04T00:00:00Z'), MONTHS = ['2027-01', '2027-02', '2027-03'], WARM = 48, HOURS = WARM + 9 * 24;

// every: hours between runs. share: which trips a run may look at. fresh: a rebuild starts from nothing instead of what is there.
const group = (n, key) => (t, run) => t.cities.every(c => key(c) % n === run % n) || (t.cities.length > 1 && key(t.cities[0]) % n === run % n);
const alphabet = new Map(I.CITIES.slice().sort().map((id, i) => [id, i]));
const STRATEGIES = {
  'daily-rebuild': { every: 24, fresh: true }, 'rebuild-32h': { every: 32, fresh: true }, 'rebuild-36h': { every: 36, fresh: true }, 'rebuild-48h': { every: 48, fresh: true }, 'rebuild-72h': { every: 72, fresh: true },
  'rotate-48h-cities': { every: 24, fresh: true, share: group(2, c => alphabet.get(c.cityId)) }, 'rotate-48h-regions': { every: 24, fresh: true, share: 'regions' }, 'rotate-48h-routes': { every: 24, fresh: true, share: 'routes' }, 'rotate-48h-demand': { every: 24, fresh: true, share: 'demand' },
  'adaptive': { every: 4 }, 'adaptive-8h': { every: 8 }, 'adaptive-12h': { every: 12 }, 'adaptive-24h': { every: 24 },
  'flat-demand': { every: 4, flat: true }, 'same-trips-again': { every: 4, again: true }, 'expiring-only': { every: 4, again: true, late: 4 }, 'adaptive-rotating': { every: 4, share: group(2, c => alphabet.get(c.cityId)), turn: 6 }, 'cost-blind': { every: 4, options: { blind: true } }
};

function setup({ seed, calendar = 'all', ids, steps }) {
  const snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(data + '/main4.json.gz')).toString('utf8')), world = createWorld(data + '/world.json.gz', { seed }), origin = W.resolveOrigin('Toronto (YYZ)'), saved = [];
  for (const [k, p] of Object.entries(snap.packedDates)) { const [pair, m] = k.split('|'), [from, to] = pair.split('>'); if (m >= '2027-01' && m <= '2027-04') for (const x of p.d.split(';')) { const [date, usd, stops] = x.split(','); if (Number(usd) > 0) saved.push({ from, to, date, priceUsd: Number(usd), stops: stops ? Number(stops) : null, source: 'travelpayouts-month-matrix' }); } }
  for (const [k, list] of Object.entries(snap.partitions)) { const [from, m] = k.split('|'); if (m >= '2027-01' && m <= '2027-04') for (const r of list) if (r.departureDate) saved.push({ from, to: r.destination, date: r.departureDate, priceUsd: r.priceUsd, stops: r.stops, source: r.source }); }
  const cells = calendar === 'none' ? [] : Object.entries(world.calendar).map(([k, usd]) => { const [from, to, date] = k.split('|'); return { from, to, date, priceUsd: usd, source: 'ignav-calendar' }; });
  const at = new Date(START - DAY).toISOString(), w = I.world({ origin, saved, calendar: cells, priceIndex: new Map(snap.priceIndex.map(x => [x.cityId, x])), memory: new Map(snap.memory), ...(ids ? { ids } : {}) }); for (const f of w.rows) f.observedAt = at;
  const rules = P.comfort(origin), top = steps || M.STEPS.filter(s => s <= 6000), all = Object.fromEntries(MONTHS.map(month => [month, P.listTrips({ origin, cities: w.cities, fares: w.rows, month, capUsd: P.spend(P.LIST_STEP), now: START, rules, options: { minLeadDays: Math.round((FIRST - START) / DAY) } }).trips]));
  return { world, origin, w, rules, all, top };
}

// The simulated answers, straight from the world.
const answers = (world, at, count) => ({
  checkLeg: async l => { count.flights++; if (world.answer('flights', l.from + l.to + l.date + l.adults, at).lost) return { retry: true }; const usd = world.flight(l, at); return usd ? { usd, stops: 0, minutes: null, lands: world.lands(l, at), observedAt: at } : { none: true }; },
  checkStay: async s => { count.stays++; if (world.answer('hotels', s.city.cityId + s.checkin + s.nights, at).lost) return { retry: true }; const usd = world.stay({ city: s.city.name, country: s.city.countryCode, checkin: s.checkin, checkout: new Date(Date.parse(s.checkin) + s.nights * DAY).toISOString().slice(0, 10) }, at); return usd ? { usd: usd * s.rooms } : { none: true }; } });

const KINDS = { 'solo under 1,500': n => n.adults === 1 && n.step < 1500, 'solo 1,500-2,250': n => n.adults === 1 && n.step >= 1500 && n.step < 2500, 'solo from 2,500': n => n.adults === 1 && n.step >= 2500, 'couple under 2,500': n => n.adults === 2 && n.step < 2500, 'couple from 2,500': n => n.adults === 2 && n.step >= 2500 };
function measure(groups, needs, t) {
  const trips = [...groups.values()].flatMap(g => [...g.variants.values()].filter(v => v.until > t).map(v => ({ key: g.key, month: new Date(v.legs[0].day * DAY).toISOString().slice(0, 7), adults: v.adults, steps: v.steps, lands: new Set(g.key.split('+').map(x => x.slice(-2))).size }))), out = { some: 0, three: 0, country: 0, city: 0, choice: 0, kinds: {} }, reach = new Set();
  for (const n of needs) { const f = trips.filter(h => R.holds(h, n)), k = new Set(f.map(x => x.key)), w = n.weight; out.choice += w * new Set([...k].flatMap(x => x.split('+'))).size; for (const x of k) for (const c of x.split('+')) reach.add(c); if (k.size) out.some += w; out.three += w * Math.min(3, k.size) / 3; if (f.some(x => x.lands > 1)) out.country += w; if (f.some(x => x.key.includes('+'))) out.city += w;
    for (const [name, test] of Object.entries(KINDS)) if (test(n)) { const s = out.kinds[name] ||= [0, 0]; s[0] += w * Math.min(3, k.size) / 3; s[1] += w; } }
  return { ...out, trips: trips.length, cities: new Set(trips.flatMap(x => x.key.split('+'))).size, reach: reach.size };
}

async function run(name, { seed = 1, flightsADay = 75, options = {}, couples = null, calendar, ids, keepBase, asked = [], hours: length = HOURS } = {}) {
  const S = STRATEGIES[name] || STRATEGIES.adaptive, base = keepBase || setup({ seed, calendar, ids }), { world, rules, all, w } = base, needs = P.needsOf(asked, MONTHS, { couples }), judge = P.needsOf([], MONTHS, { couples: P.USUAL.couples }), o = { ...P.DEFAULTS, ...options, ...S.options };
  const plan = S.flat ? needs.map(n => ({ ...n, weight: 1 / needs.length })) : needs, rows = [], history = [], book = new Map(), count = { flights: 0, stays: 0 }, level = new Map(w.stayLevel), hours = []; let runs = 0, passed = 0, checked = 0, owed = 0, first = null; const failed = {};
  let share = S.share; const trips = Object.values(all).flat();
  if (typeof share === 'string') { // three other ways to split the 61 cities in two halves of about the same size
    const cities = [...w.cities.values()], half = new Map(), weight = new Map(cities.map(c => [c.cityId, 0]));
    if (share === 'regions') { const order = ['europe', 'africa']; cities.forEach(c => half.set(c.cityId, order.includes(c.region) && c.lon < 15 ? 0 : 1)); }
    else if (share === 'demand') { for (const t of trips.filter(t => needs.some(n => n.month === t.month && n.weight > 0.01))) for (const c of t.cities) weight.set(c.cityId, weight.get(c.cityId) + 1); [...weight].sort((a, b) => b[1] - a[1]).forEach(([id], i) => half.set(id, i % 2)); }
    else { const link = new Map(); for (const t of trips) for (let i = 1; i < t.cities.length; i++) { const k = [t.cities[i - 1].cityId, t.cities[i].cityId]; for (const [a, b] of [k, [...k].reverse()]) { if (!link.has(a)) link.set(a, new Map()); link.get(a).set(b, (link.get(a).get(b) || 0) + 1); } }
      const left = new Set(cities.map(c => c.cityId)); const one = []; let cur = [...link].sort((a, b) => b[1].size - a[1].size)[0][0]; while (one.length < cities.length / 2 && cur) { one.push(cur); left.delete(cur); const score = [...left].map(id => [id, one.reduce((n, x) => n + (link.get(id)?.get(x) || 0), 0)]).sort((a, b) => b[1] - a[1])[0]; cur = score?.[0]; } cities.forEach(c => half.set(c.cityId, one.includes(c.cityId) ? 0 : 1)); }
    share = (t, turn) => t.cities.filter(c => half.get(c.cityId) === turn % 2).length * 2 >= t.cities.length;
  }
  for (let h = 0; h < length; h++) {
    const now = START + h * HOUR + 60000;
    if (h % S.every === 0) {
      const days = S.every / 24; owed = flightsADay * days; const limits = { flights: Math.max(1, Math.round(owed)), stays: Math.max(1, Math.round(owed)) }, turn = Math.floor(runs / (S.turn || 1));
      const groups = M.toGroups(rows, w.cities, now); const only = f => Object.fromEntries(Object.entries(list).map(([m, l]) => [m, l.filter(f)])); let list = all; if (share) list = only(t => share(t, turn));
      if (S.again && first) { const old = new Set(rows.filter(x => !S.late || x.l.reduce((m, l) => Math.min(m, l[6]), Infinity) + M.HOLD_MS - now < (S.every + 1) * HOUR).map(x => x.c.slice().sort().join('+'))); list = only(t => old.has(t.groupKey)); }
      const ctx = S.fresh ? new Map() : book, lists = P.candidates(list, { steps: base.top, book: ctx, level, now, rules, options: o }), use = S.fresh ? [] : R.stockOf(groups);
      const r = await R.refresh({ lists, needs: plan, stock: use, fails: S.fresh ? new Map() : M.toFails(history, now), book: ctx, level, now, until: now + (S.fresh ? 0 : (S.every + 1) * HOUR), rules, limits, clock: () => now, options: o, ...answers(world, now, count), keep: async ({ trip, fail }) => { const x = trip ? M.passRow('YTO', trip, now) : fail ? M.failRow('YTO', fail, now) : null; if (!x) return; const v = JSON.parse(x.v.S); history.push({ sk: x.sk.S, at: now, v }); if (trip) rows.push(v); } });
      runs++; passed += r.report.passed; checked += r.report.checked; first ||= true; for (const [k, n] of Object.entries(r.report.failed)) failed[k] = (failed[k] || 0) + n;
    }
    if (h >= WARM) hours.push(measure(M.toGroups(rows, w.cities, now), judge, now));
  }
  const mean = f => hours.reduce((n, x) => n + f(x), 0) / hours.length, days = length / 24, kinds = Object.fromEntries(Object.keys(KINDS).map(k => [k, mean(x => x.kinds[k] ? x.kinds[k][0] / x.kinds[k][1] : 0)]));
  return { name, seed, flightsADay: count.flights / days, staysADay: count.stays / days, checked: checked / days, passRate: passed / Math.max(1, checked), three: mean(x => x.three), some: mean(x => x.some), country: mean(x => x.country), city: mean(x => x.city), choice: mean(x => x.choice), worstHour: Math.min(1, ...hours.map(x => x.three)), lowHours: hours.filter(x => x.three < 0.5 * mean(y => y.three)).length / hours.length, trips: mean(x => x.trips), cities: mean(x => x.cities), reach: mean(x => x.reach), kinds, failed };
}
module.exports = { run, setup, STRATEGIES, KINDS };
if (require.main === module) { const [name, seed, flights] = process.argv.slice(2); run(name, { seed: Number(seed) || 1, flightsADay: Number(flights) || 75, options: JSON.parse(process.env.OPTIONS || '{}'), calendar: process.env.CALENDAR, couples: process.env.COUPLES ? Number(process.env.COUPLES) : null, ...(process.env.HOURS ? { hours: Number(process.env.HOURS) } : {}), ...(process.env.IDS === 'all' ? { ids: [] } : {}) }).then(r => console.log(JSON.stringify(r))); }
