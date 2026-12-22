#!/usr/bin/env node
'use strict';
// GV-REC-RELIABILITY-005: offline page replay on recorded fares. No network, no provider calls, no writes.
// The real trip builder runs (optimizer, pool, live-check session, final guard, budget gate); only the providers are
// stand-ins. Every variant sees the same fares, clock, prices, delays and failures (drawn per flight / stay and seed).
//
//   node tests/performance/reliability-replay.cjs --snapshot <file> --settings <flags.json> [--repo <checkout>]
//     [--scenarios <list.json> --rows <out.ndjson>]  one page per listed search (reliability-scenarios.cjs writes both)
//     [--origin "Toronto (YYZ)"] [--budgets 1500,2500] [--adults 1] [--show 3] [--seeds 24] [--scale 0.2] [--env K=V ...]
//
// Provider model, from 657 production checks (9-21 December 2026): live/planned flight ratio by trip (single / multi
// quantiles below), flight step median 3.2 s, hotel quote median 4.8 s and p95 10.4 s, hotel verified level from the
// snapshot's own hotel memory, else 0.67 x its Price Index level. Overnight arrivals follow distance and time zone.
// Results are simulated: they compare variants and do not predict live rates.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const extra = Object.fromEntries(argv.flatMap((a, i) => a === '--env' ? [argv[i + 1].split('=')] : []));
const repo = path.resolve(arg('--repo', path.join(__dirname, '../..'))), D = path.join(repo, 'backend/services/domain/');
const SCALE = Number(arg('--scale', 0.2)), SEEDS = Number(arg('--seeds', 24)), WANT = Number(arg('--show', 3)), ADULTS = Number(arg('--adults', 1));
const MONTHS = arg('--months', '').split(',');
const MEMORY_STRESS = Number(arg('--memory-stress', 1)), MULTI_STRESS = Number(arg('--multi-stress', 1)), SPREAD = Number(arg('--spread', 1));
const HOTEL_STRESS = Number(arg('--hotel-stress', 1)), ESTIMATE_STRESS = Number(arg('--estimate-stress', 1)), FLIGHT_STRESS = Number(arg('--flight-stress', 1));
const QUANTILES = { single: [0.72, 0.9, 1.01, 1.11, 1.225, 1.36, 1.53, 1.85, 2.4], multi: [0.8, 0.98, 1.09, 1.23, 1.405, 1.6, 1.81, 2.1, 2.7] };
const HOTEL_MS = [2300, 3100, 3700, 4300, 4800, 5400, 6300, 7600, 10400];
// Hotel markets that returned no hotels on every production check (Aruba 0 of 52, Grand Cayman 0 of 17, 9-21 Dec).
const DEAD = new Set(arg('--no-hotel-cities', 'aruba-aw,grand-cayman-island-ky,sint-maarten-sx,santiago-do').split(','));
const settings = JSON.parse(fs.readFileSync(arg('--settings'), 'utf8'));
const env = { ...(settings.settings || settings), ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_GENERATED_TOUR_651A: 'true', FARE_MAP_TABLE: 'offline', FARE_MAP_OPPORTUNITY_CATALOGUE: 'off', FARE_MAP_VISITOR_VARIETY: 'on',
  FARE_MAP_REQUIRE_LIVE: 'true', FARE_MAP_SHOW_ESTIMATES: 'false', FARE_MAP_OLD_ENGINE_FALLBACK: 'false', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline', IGNAV_FARE_COALESCE: 'off', ...extra };
env.FARE_MAP_MIN_CHECK_MS = String(Math.round(6000 * SCALE));
Object.assign(process.env, { ENABLE_GENERATED_TOUR_651A: 'true' }, Object.fromEntries(Object.entries(env).filter(([k]) => /^FARE_MAP_EXPERIENCE/.test(k))));
globalThis.fetch = async () => { throw Error('offline replay: network refused'); };
// NUITEE_MARKET_NAMES=on: ASSUMES the reviewed town names return hotels in production (seen in test-key prices for one set of dates).
if (String(env.NUITEE_MARKET_NAMES || '').toLowerCase() === 'on') for (const id of Object.keys(require(path.join(repo, 'backend/data/nuitee-market-names.json')).records)) DEAD.delete(id);
const optimizer = require(D + 'fare-map/fare-map-optimizer'), { getGeneratedTour } = require(D + 'tours/generated-tour'), burden = require(D + 'routing/stay-burden');
const { applyTravellerPricingToTour, normalizeParty } = require(D + 'pricing/traveller-pricing'), { currencyToUsdRate } = require(D + 'pricing/budget-presentation');
const { applyIgnavLiveFares } = require(D + 'live-fares/ignav-live-fares'), guard = require(path.join(repo, 'backend/services/providers/flights/ignav/ignav'))._internal.createGuard(Date.now, { perMinute: 1e6, perHour: 1e6 });
const I = optimizer._internal, body = JSON.parse(zlib.gunzipSync(fs.readFileSync(arg('--snapshot'))).toString('utf8')), NOW = Date.parse(body.takenAt);
const index = new Map(body.priceIndex.map(x => [x.cityId, x])), memory = new Map(body.memory), attr = id => String(id || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 120);
const rows = new Map(I.rows().map(r => [r.unifiedRegistry.cityId, r.unifiedRegistry]));
const hotelLevel = id => { const h = memory.get(attr(id)); if (h) return (h.c > 0 && Number.isFinite(h.q) ? h.q : h.ratio) * MEMORY_STRESS; const l = Number(index.get(id)?.levelRatio); return (l > 0 ? l * 0.67 : 1.1) * HOTEL_STRESS; };
const draw = key => { let h = 2166136261; for (const c of key) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const quantile = (q, u) => { const x = Math.max(0, Math.min(q.length - 1.0001, u * 10 - 1)), i = Math.floor(x); return q[i] + (q[i + 1] - q[i]) * (x - i); };
const wait = ms => new Promise(r => setTimeout(r, ms * SCALE));
// Dated fares answer the planner's own D# reads (fare-map-dates.js), so its read caps and expiry apply as in production.
const packedDates = body.packedDates || {}, dateStore = require(D + 'fare-map/fare-map-dates'), ttl = { N: String(Math.floor(NOW / 1000) + 86400) };
const dateItem = (from, month, to) => { const k = from + '>' + to + '|' + month, rows = body.dates[k], p = packedDates[k]; if (!rows?.length && !p) return null;
  return { pk: { S: `D#${from}#${month}` }, sk: { S: to }, d: { S: rows?.length ? dateStore.pack(rows) : p.d }, observedAt: { S: rows?.[0]?.observedAt || p?.at || body.takenAt }, ttl }; };
// One origin and month of stored dates (the Query form the city sweep uses).
const datedOut = new Map(); for (const k of new Set([...Object.keys(body.packedDates || {}), ...Object.keys(body.dates || {})])) { const [route, m] = k.split('|'), [from, to] = route.split('>'); if (!datedOut.has(from + '|' + m)) datedOut.set(from + '|' + m, []); datedOut.get(from + '|' + m).push(to); }
const dynamo = { async send(c) { const q = c?.input?.ExpressionAttributeValues?.[':pk']?.S; if (q) { const [, o, m] = q.split('#'); return { Items: (datedOut.get(o + '|' + m) || []).map(to => { const i = dateItem(o, m, to); return i && { ...i, pk: { S: q }, sk: { S: to } }; }).filter(Boolean) }; } const key = c?.input?.Key, pk = String(key?.pk?.S || ''); if (pk === 'MEM#checks') return { Item: { state: { S: JSON.stringify({ cities: Object.fromEntries([...DEAD].map(c => [c, [9, Date.now()]])), plans: {} }) } } }; if (!pk.startsWith('D#')) return {}; const [, from, month] = pk.split('#'); return { Item: dateItem(from, month, key.sk.S) || undefined }; } };
// The search is deterministic for one seed: run it once per case, outside the live-check clock.
const search = optimizer.search.bind(optimizer), searched = new Map();
optimizer.search = async (q, o) => { const k = [q.origin, q.budget, q.currency, q.adults, q.varietySeed, q.month || '', q.travelPace || ''].join('|'); if (!searched.has(k)) searched.set(k, await search(q, o)); return structuredClone(searched.get(k)); };
// Ignav Calendar (--calendar <matrix.json.gz>): its price, times the live/calendar ratio of 219 real checked flights, is the live
// price of every covered flight in EVERY variant. IGNAV_CALENDAR_READ=on lets the planner see it too, as if collected 2 days before.
const calendar = arg('--calendar') ? require(D + 'calendar/calendar-matrix').matrixFromJSON((j => ({ ...j, cells: j.cells.map(c => ({ ...c, observedAt: new Date(NOW - 2 * 864e5).toISOString() })) }))(JSON.parse(zlib.gunzipSync(fs.readFileSync(arg('--calendar'))).toString('utf8')))) : null;
const CALENDAR_LIVE = [0.88, 0.97, 1.03, 1.04, 1.05, 1.06, 1.1, 1.19, 1.31], readCalendar = calendar && String(env.IGNAV_CALENDAR_READ || '').toLowerCase() === 'on';
const calendarRows = () => { const c = require(D + 'calendar/calendar-collector'); return c.calendarRows(calendar, [], c._internal.monthsFrom(NOW, 7), NOW); }, cells = readCalendar ? calendarRows() : null;
const missing = new Set();
// Country of a departure airport, from the site's own list ([label, city, country, code, airport, ...]).
const COUNTRY = new Map(Object.values(require(path.join(repo, 'backend/data/selectable-origins.json'))).filter(o => Array.isArray(o)).map(o => [o[4], o[3]]));
const homeOf = text => COUNTRY.get(String(text).match(/\(([A-Z]{3})\)/)?.[1]) || '';
const READ_MS = Number(arg('--read-ms', 0)), reading = () => READ_MS ? new Promise(r => setTimeout(r, READ_MS)) : null;
const slowDynamo = READ_MS ? { async send(c) { await reading(); return dynamo.send(c); } } : dynamo;
const fareMap = () => ({ env, now: NOW, readRoutes: async (o, m) => { await reading(); const v = body.partitions[o + '|' + m]; if (!v) missing.add(o + '|' + m); return v || []; }, ...(cells ? { discoveryRows: cells } : {}), dynamo: slowDynamo, hotelRatios: memory, priceIndex: index, allowCityExpansion: true, verificationPool: true });

async function page(origin, budget, seed, own = null) {
  const query = own ? { origin: own.origin, budget: own.budget, currency: own.currency || 'CAD', adults: own.adults || 1, varietySeed: own.visitor, visitorId: own.visitor, ...(own.month ? { month: own.month } : {}), ...(own.pace ? { travelPace: own.pace } : {}), pool: '1', poolShow: String(own.show || WANT) } : { origin, budget, currency: 'CAD', adults: ADULTS, varietySeed: 's' + (seed % 6), visitorId: 'v' + (seed % 6), ...(MONTHS[seed % MONTHS.length] ? { month: MONTHS[seed % MONTHS.length] } : {}), pool: '1', poolShow: String(WANT) };
  await optimizer.search(query, fareMap());
  const calls = { flights: 0, hotels: 0, guard: 0 }, quoted = new Map(); let attempts = [];
  const r = await getGeneratedTour(query, { env: { ...env, IGNAV_CALENDAR_READ: 'off' }, dynamo: { async send() { return {}; } }, fareMap: fareMap(), liveCheckDeadlineMs: Math.round(15000 * SCALE), onFareMapRejection: () => { calls.guard++; },
    async applyIgnavLiveFares(t, q, o) {
      const id = seed + '|' + t.legs.map(l => (l.to.airportCode || '') + l.departureDate).join('>');
      const many = t.stops.length > 1, mid = many ? 1.405 : 1.225, ratio = mid * (quantile(many ? QUANTILES.multi : QUANTILES.single, draw('fr|' + id)) / mid) ** SPREAD * (many ? MULTI_STRESS : 1) * FLIGHT_STRESS, missing = draw('fx|' + id) < 0.03, delay = 2400 + 1700 * draw('fl|' + id);
      const airport = i => i < 0 || i >= t.stops.length ? t.origin : rows.get(t.stops[i].cityId) || t.stops[i], zone = x => x?.timeZone || (x === t.origin && String(q.origin).includes('YYZ') ? 'America/Toronto' : null);
      return applyIgnavLiveFares(t, q, { env, dynamo: { async send() { return {}; } }, fareCache: false, requestGuard: guard, verification: o?.verification,
        async fetchFn(_url, request) {
          const ask = JSON.parse(request.body), i = t.legs.findIndex(l => l.departureDate === ask.departure_date), l = t.legs[i]; if (!l) throw Error('unexpected offline flight date');
          calls.flights++; await wait(delay); const observed_at = new Date().toISOString();
          if (missing) return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at, itineraries: [] }) };
          const known = calendar?.lookup(ask.origin, ask.destination, ask.departure_date), usd = known ? known.priceUsd * normalizeParty(q).travellers * quantile(CALENDAR_LIVE, draw('cal|' + seed + ask.origin + ask.destination + ask.departure_date)) : l.estimatedTransportUsd * ratio * (l.providerDateEvidence?.dateEstimated && i < t.legs.length - 1 ? ESTIMATE_STRESS : 1), a = airport(i - 1), b = airport(i);
          const km = l.distanceKm, stops = Number.isFinite(l.stops) ? l.stops : km >= 3000 ? 1 : 0;
          const day = burden.arrivalDayOffset({ airborneHours: km / 800 + 0.5 + stops * 2, distanceKm: km, departureDate: l.departureDate, fromTimeZone: zone(a), toTimeZone: zone(b), fromLongitude: a?.longitude, toLongitude: b?.longitude });
          return { ok: true, status: 200, text: async () => JSON.stringify({ observed_at, itineraries: [{ ignav_id: 'offline-' + calls.flights, price: { amount: usd / currencyToUsdRate(q.currency), currency: q.currency, status: 'verified' },
            outbound: { segments: [{ departure: { airport: ask.origin, local_time: ask.departure_date + 'T09:00:00' }, arrival: { airport: ask.destination, local_time: I.plus(ask.departure_date, day) + 'T15:00:00' } }] } }] }) };
        } });
    },
    async applyNuiteeLiveStays(t, q, o) {
      const out = await Promise.all(t.stops.map(async s => { const k = [seed, s.cityId, s.arrivalDate, s.departureDate].join('|');
        if (!quoted.has(k)) { const send = o.verification?.beginSend('nuitee'); if (send?.blocked) return null; calls.hotels++; await wait(quantile(HOTEL_MS, draw('hl|' + k))); send?.headers?.(200); send?.finish?.('ok');
          quoted.set(k, DEAD.has(s.cityId) || draw('hx|' + k) < 0.02 ? null : hotelLevel(s.cityId) * (0.85 + 0.3 * draw('hp|' + k))); }
        const level = quoted.get(k); return level == null ? null : Math.round(s.hotel.estimatedStayUsd / (1 + (s.hotel.planUpgradePct || 0)) * level); }));
      const rooms = normalizeParty(q).rooms; // as the real adapter: the quote is for all rooms
      const stops = t.stops.map((s, i) => { if (out[i] == null) return s; const usd = out[i], amount = Math.round(usd / currencyToUsdRate(q.currency) * 100) / 100;
        return { ...s, hotel: { ...s.hotel, estimatedStayUsd: usd, pricingIntegrity: { ...s.hotel.pricingIntegrity, nightlyPerRoomUsd: usd / (s.nights * rooms) }, livePriceVerified: true,
          nuiteeLiveRate: { amount, totalUsd: usd, currency: q.currency, sourceType: 'LIVE', marketVerified: true, privateRoom: true, checkin: s.arrivalDate, checkout: s.departureDate, payAtHotelAmount: 0 } } }; });
      const n = out.filter(x => x != null).length;
      return { tour: applyTravellerPricingToTour({ ...t, stops }, q), summary: { applied: n > 0, appliedCount: n, stopCount: stops.length } };
    }, onVerification: v => { attempts = v?.attempts || []; } });
  const home = String(r.requested?.origin?.countryCode || homeOf(query.origin)).toUpperCase();
  const cards = (r.tours || []).map(t => { const cc = t.stops.map(s => String(s.countryCode || '').toUpperCase()); return { route: t.stops.map(s => s.city + ' ' + s.nights + 'n').join(' > '), key: t.stops.map(s => s.cityId).join('>'), countries: cc,
    tier: cc.includes(home) ? (cc.length > 1 ? 4 : 5) : cc.length === 1 ? 3 : new Set(cc).size > 1 ? 1 : 2, overLimit: t.estimatedTotalUsd > t.usableTripBudgetUsd + 1, total: t.displayBudget?.lineItems?.exactTotal ?? null, nights: t.stops.reduce((n, s) => n + (s.nights || 0), 0) }; });
  const tried = attempts.map(a => ({ cities: a.cities || [], reason: a.reason || 'not-finished', shown: cards.some(c => c.key === (a.cities || []).join('>')), plan: a.planned }));
  return { cards, calls, tried, why: r.reason || r.message || null, price: attempts.filter(a => a.reason === 'ok' || /exceed/.test(a.reason || '')).map(a => [(1.5 * a.planned.flightsUsd + 1.1 * a.planned.hotelsUsd) / a.planned.protectedUsd, a.reason === 'ok', a.cities.length > 1, a.cities.join('>') + a.planned.totalUsd]), reasons: attempts.filter(a => a.reason).map(a => (a.cities?.length > 1 ? 'M:' : 'S:') + a.reason), ms: attempts.length ? Math.max(...attempts.map(a => (a.timing?.startedMs || 0) + (a.timing?.elapsedMs || 0))) / SCALE : 0, checks: r.diagnostics?.poolChecks || 0, left: r.poolRemaining || 0, width: r.diagnostics?.firstRoundWidth || 0 };
}
const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const pageQuery = x => ({ origin: x.origin, budget: x.budget, currency: x.currency || 'CAD', adults: x.adults || 1, varietySeed: x.visitor, visitorId: x.visitor, ...(x.month ? { month: x.month } : {}), ...(x.pace ? { travelPace: x.pace } : {}) });
// Scenario mode: searches first (outside the live-check clock), then their pages together, 12 at a time.
async function scenarios() {
  const list = JSON.parse(fs.readFileSync(arg('--scenarios'), 'utf8')), out = arg('--rows'), part = [];
  for (let i = 0; i < list.length; i += 12) {
    const group = list.slice(i, i + 12); searched.clear();
    const took = new Map(); for (const x of group) { const t = performance.now(); await optimizer.search(pageQuery(x), fareMap()).catch(() => null); took.set(x.id, Math.round(performance.now() - t)); }
    if (argv.includes('--search-only')) continue;
    part.push(...await Promise.all(group.map(async x => { try { const p = await page(x.origin, x.budget, x.seed, x); return { id: x.id, cards: p.cards, tried: p.tried, calls: p.calls, ms: Math.round(p.ms), checks: p.checks, left: p.left, searchMs: took.get(x.id) }; } catch (e) { return { id: x.id, error: e.code || e.message, cards: [], tried: [], calls: { flights: 0, hotels: 0, guard: 0 }, ms: 0, checks: 0, left: 0, searchMs: took.get(x.id) }; } })));
  }
  if (arg('--missing')) fs.writeFileSync(arg('--missing'), JSON.stringify([...missing]));
  if (out) fs.writeFileSync(out, part.map(x => JSON.stringify(x)).join('\n') + '\n');
}
// Serve mode (ops/staging/reliability-simulation): one search per message from the parent process, in real time.
function serve() {
  process.on('message', async x => { searched.clear(); const own = { ...x, origin: x.origin }, cpu = process.cpuUsage(), t = performance.now();
    try { await optimizer.search(pageQuery(own), fareMap()); const searchMs = Math.round(performance.now() - t), used = process.cpuUsage(cpu), p = await page(x.origin, x.budget, x.seed, own);
      process.send({ id: x.id, cards: p.cards, tried: p.tried, calls: p.calls, checks: p.checks, left: p.left, searchMs, searchCpuMs: Math.round((used.user + used.system) / 1000), pageMs: Math.round(performance.now() - t) }); }
    catch (e) { process.send({ id: x.id, error: String(e.code || e.message).slice(0, 200), cards: [], tried: [], calls: { flights: 0, hotels: 0, guard: 0 } }); } });
  process.send({ ready: true });
}
(async () => {
  if (arg('--scenarios')) return scenarios();
  if (argv.includes('--serve')) return serve();
  const origin = arg('--origin', 'Toronto (YYZ)'), out = [];
  for (const budget of arg('--budgets', '1500,2000,2500,3000,4000').split(',').map(Number)) {
    for (let s = 0; s < Math.min(SEEDS, 6 * MONTHS.length); s++) { const m = MONTHS[s % MONTHS.length]; await optimizer.search({ origin, budget, adults: ADULTS, currency: 'CAD', varietySeed: 's' + (s % 6), visitorId: 'v' + (s % 6), ...(m ? { month: m } : {}) }, fareMap()); }
    const t0 = Date.now(), pages = []; for (let i = 0; i < SEEDS; i += 12) pages.push(...await Promise.all(Array.from({ length: Math.min(12, SEEDS - i) }, (_, k) => page(origin, budget, i + k))));
    const cards = pages.flatMap(p => p.cards), top = new Map(), why = {}; for (const c of cards) top.set(c.key, (top.get(c.key) || 0) + 1); for (const x of pages.flatMap(p => p.reasons)) why[x] = (why[x] || 0) + 1;
    const [name, n] = [...top].sort((a, b) => b[1] - a[1])[0] || ['-', 0], share = f => Math.round(100 * pages.filter(f).length / pages.length), avg = f => +(pages.reduce((a, p) => a + f(p), 0) / pages.length).toFixed(2);
    out.push({ budget, pages: pages.length, empty: share(p => !p.cards.length), cards: avg(p => p.cards.length), multiPage: share(p => p.cards.some(c => c.tier <= 2)), xCountryPage: share(p => p.cards.some(c => c.tier === 1)), multiCards: avg(p => p.cards.filter(c => c.tier <= 2).length), intlSingle: avg(p => p.cards.filter(c => c.tier === 3).length), domestic: avg(p => p.cards.filter(c => c.tier > 3).length),
      guard: avg(p => p.calls.guard), checks: avg(p => p.checks), sends: avg(p => p.calls.flights + p.calls.hotels), routes: top.size, topRoute: name.replace(/global-city-/g, '') + ' ' + Math.round(100 * n / pages.length) + '%', p50s: +(pct(pages.map(p => p.ms), .5) / 1000).toFixed(1), p95s: +(pct(pages.map(p => p.ms), .95) / 1000).toFixed(1), over: cards.filter(c => c.overLimit).length, unread: missing.size, wall: Date.now() - t0 });
    if (argv.includes('--why')) console.log(budget, JSON.stringify(why));
    if (argv.includes('--routes')) console.log(budget, [...top].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => k.replace(/global-city-/g, '') + ' ' + Math.round(100 * n / pages.length) + '%').join(', '));
    // Calibration: how often a trip passes on price, by projected use. Production, 9-21 Dec 2026: up to 1.1 89%, above 24%.
    if (argv.includes('--calibration')) for (const [n, f] of [['multi', true], ['single', false]]) { const by = new Map(); for (const p of pages.flatMap(q => q.price)) if (p[2] === f) { const e = by.get(p[3]) || [p[0], 0, 0]; e[1] += p[1]; e[2]++; by.set(p[3], e); } const x = [...by.values()].map(e => [e[0], e[1] / e[2]]), rate = (lo, hi) => { const z = x.filter(p => p[0] >= lo && p[0] < hi); return z.length + ':' + (z.length ? Math.round(100 * z.reduce((n, p) => n + p[1], 0) / z.length) : '-') + '%'; }; console.log(budget, n, '<=0.85', rate(0, .85), '0.85-1.1', rate(.85, 1.1), '1.1-1.2', rate(1.1, 1.2), '>1.2', rate(1.2, 9)); }
    if (argv.includes('--examples')) [...new Set(cards.filter(c => c.tier <= 2).map(c => c.route + '  C$' + Math.round(c.total)))].slice(0, 6).forEach(x => console.log('   ', x));
  }
  console.log((arg('--label', path.basename(repo)) + ' ' + origin + ' adults ' + ADULTS + ' ' + JSON.stringify(extra)).slice(0, 200));
  if (argv.includes('--json')) console.log(JSON.stringify(out)); else console.table(out);
})().catch(e => { console.error(e); process.exit(1); });
