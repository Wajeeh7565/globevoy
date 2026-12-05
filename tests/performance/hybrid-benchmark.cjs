'use strict';
// GV-HYBRID-BENCHMARK: offline comparison of six recommendation engines. OFFLINE SIMULATION ONLY:
// every price, provider response and latency below is synthetic. Nothing here is recorded evidence or a live
// measurement, and no production improvement may be claimed from it. No network.
//
// Engines: existing (V40 defaults) | week1 | week1+Explore | week1+Deals | week1+calendar | full hybrid.
// The search engine, optimizer, SerpApi adapters, providerPlan, discovery and calendar code are the real
// modules; only the data and the "live" check are simulated.
//
// Market model (independent of any source, so no source can make itself look right):
//   market(from,to,date) = one-way per-passenger price = (45 + km x 0.075) x pair factor (0.7-1.3) x day factor (0.85-1.25)
//   Travelpayouts cached rows: ~35% of destinations per origin-month, market on one day x staleness noise (0.85-1.2)
//   Explore: per region, ~65% of the region's destinations priced, cheapest sampled dates, round trip x (0.95-1.08)
//   Deals: 30 destinations worldwide, fixed dates, round trip x (0.85-1.0)
//   Calendar: full months for the 40 cheapest shortlisted destinations, both directions, x (0.97-1.05)
//   Live check: market price of every leg on its date x party fare units + hotel truth (recommendation-benchmark)
// Usage: node tests/performance/hybrid-benchmark.cjs [--quick] [--json] [--save name]
const fs = require('node:fs');
const path = require('node:path');
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const legacy = require('../../backend/services/domain/routing/multicity-routes');
const B = require('./recommendation-benchmark.cjs');
const { createSerpApiClient } = require('../../backend/services/providers/flights/serpapi/serpapi-client');
const discovery = require('../../backend/services/domain/discovery/serpapi-discovery');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { calendarRows, mergeRowMaps } = require('../../backend/services/domain/calendar/calendar-collector');
const { REGIONS } = require('../../backend/services/providers/flights/serpapi/serpapi-explore');
const { normalizeParty } = require('../../backend/services/domain/pricing/traveller-pricing');

const I = opt._internal, NOW = B.NOW, DAY = 86400e3, CAD_PER_USD = B.CAD_PER_USD;
const seeded = str => { let s = [...str].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
const u = (key, lo, hi) => lo + seeded(key)() * (hi - lo);
const ALIAS = { YYZ: 'YTO', JFK: 'NYC', LHR: 'LON' };
const canon = c => ALIAS[c] || c;

const registry = I.rows().filter(I.eligible);
const pos = new Map(), family = new Map(), countryOf = new Map();
for (const r of registry) { const c = I.code(r); if (!c || pos.has(c)) continue; pos.set(c, { latitude: r.unifiedRegistry.latitude, longitude: r.unifiedRegistry.longitude }); family.set(c, I.regionFamily(r)); countryOf.set(c, r.unifiedRegistry.country); }
for (const r of I.rows()) { const c = I.code(r); if (c && !pos.has(c)) pos.set(c, { latitude: r.unifiedRegistry.latitude, longitude: r.unifiedRegistry.longitude }); }
const codes = [...family.keys()];
const km = (a, b) => legacy._internal.haversineKm(pos.get(canon(a)) || pos.get('YTO'), pos.get(canon(b)) || pos.get('YTO')) || 0;
const iso = ms => new Date(ms).toISOString().slice(0, 10);

function market(from, to, date) {
  const a = canon(from), b = canon(to), month = String(date).slice(0, 7);
  return (45 + km(a, b) * 0.075) * u('pair|' + a + '|' + b + '|' + month, 0.7, 1.3) * u('day|' + a + '|' + b + '|' + date, 0.85, 1.25);
}

let ORIGIN_CODES = [];
// DRIFT: the rerun for consistency sees slightly different provider data (as an hour later); the market is unchanged.
let DRIFT = '';
function tpReader() {
  const cache = new Map();
  return async (o, m) => {
    const k = o + '|' + m;
    if (!cache.has(k)) {
      const R = seeded('tp|' + DRIFT + k), rows = [];
      const fare = d => { const day = `${m}-${String(1 + Math.floor(R() * 27)).padStart(2, '0')}`;
        return { origin: o, month: m, destination: d, priceUsd: Math.round(market(o, d, day) * (0.85 + R() * 0.35)), departureDate: day, observedAt: new Date(NOW - 3600e3).toISOString(), source: 'travelpayouts-cached', durationMinutes: Math.round(60 + km(o, d) / 12), stops: km(o, d) > 6000 ? 1 : 0 }; };
      for (const d of codes) if (d !== o && R() < 0.35) rows.push(fare(d));
      for (const home of ORIGIN_CODES) if (home !== o && !rows.some(f => f.destination === home)) rows.push(fare(home));
      cache.set(k, rows);
    }
    return cache.get(k);
  };
}

// Synthetic SerpApi bodies (documented fields), served through the real client by a fake fetch.
const FAMILY_OF_REGION = { europe: 'europe', asia: 'asia', 'north-america': 'north-america', 'south-america': 'latin-america', caribbean: 'latin-america', africa: 'africa', oceania: 'oceania' };
const months = [0, 1, 2, 3].map(i => { const d = new Date(NOW); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + i + 1); return d.toISOString().slice(0, 7); });
function roundTrip(origin, dest, nights, R) {
  let best = null;
  for (let k = 0; k < 8; k++) { const dep = iso(NOW + (20 + Math.floor(R() * 100)) * DAY), ret = iso(Date.parse(dep) + nights * DAY);
    const p = market(origin, dest, dep) + market(dest, origin, ret); if (!best || p < best.p) best = { dep, ret, p }; }
  return best;
}
function exploreBody(origin, regionId, nights) {
  const region = Object.keys(REGIONS).find(k => REGIONS[k] === regionId), fam = FAMILY_OF_REGION[region];
  const R = seeded('explore|' + DRIFT + origin + '|' + region + '|' + nights);
  const destinations = codes.filter(c => family.get(c) === fam && canon(c) !== canon(origin)).filter(() => R() < 0.65).slice(0, 60).map(c => {
    const t = roundTrip(origin, c, nights, R);
    return { name: c, country: countryOf.get(c), destination_airport: { code: c }, start_date: t.dep, end_date: t.ret, flight_price: Math.round(t.p * (0.95 + R() * 0.13)),
      flight_duration: Math.round(60 + km(origin, c) / 12), number_of_stops: km(origin, c) > 6000 ? 1 : 0, airline: 'Synthetic' };
  });
  return { destinations };
}
function dealsBody(origin) {
  const R = seeded('deals|' + origin), N = seeded('dealsnoise|' + DRIFT + origin);
  const picks = codes.filter(c => canon(c) !== canon(origin)).filter(() => R() < 0.08).slice(0, 30);
  return { deals: picks.map(c => { const t = roundTrip(origin, c, 7, R), price = Math.round(t.p * (0.85 + N() * 0.15));
    return { price, average_price: Math.round(price * 1.4), discount_percentage: 29, outbound_date: t.dep, return_date: t.ret, departure_airport_code: origin, arrival_airport_code: c,
      flight_duration: Math.round(60 + km(origin, c) / 12), stops: km(origin, c) > 6000 ? 1 : 0, airline: 'Synthetic', airline_code: 'XX', flight_link: 'https://example.invalid', serpapi_flight_link: 'https://example.invalid', thumbnail: '', description: c, highlights: [], destination_id: 'x' }; }) };
}
function fakeFetch(counter) {
  return async url => {
    const p = new URL(url).searchParams, engine = p.get('engine');
    counter[engine] = (counter[engine] || 0) + 1;
    counter.latencies.push(engine === 'google_flights_deals' ? 940 : 2600 + seeded('lat|' + url)() * 3900); // measured ranges, modelled
    const body = engine === 'google_flights_deals' ? dealsBody(p.get('departure_id')) : exploreBody(p.get('departure_id'), p.get('arrival_area_id'), { 1: 3, 2: 7, 3: 14 }[p.get('travel_duration')]);
    return { ok: true, status: 200, json: async () => body };
  };
}

function calendarFor(origin, read) {
  const m = createCalendarMatrix();
  return (async () => {
    const shortlist = new Map();
    for (const month of months) for (const f of await read(canon(origin), month)) if (!shortlist.has(f.destination) || shortlist.get(f.destination) > f.priceUsd) shortlist.set(f.destination, f.priceUsd);
    const top = [...shortlist].sort((a, b) => a[1] - b[1]).slice(0, 40).map(([c]) => c).filter(c => !ORIGIN_CODES.includes(c));
    let requests = 0;
    for (const d of top) for (const month of months.slice(0, 3)) for (const [a, b] of [[origin, d], [d, origin]]) {
      requests++;
      const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
      for (let k = 1; k <= days; k++) { const date = month + '-' + String(k).padStart(2, '0');
        m.put({ from: a, to: b, date, priceUsd: Math.round(market(a, b, date) * u('cal|' + a + b + date, 0.97, 1.05)), stops: km(a, b) > 6000 ? 1 : 0, durationMinutes: Math.round(60 + km(a, b) / 12), observedAt: new Date(NOW - 2 * DAY).toISOString() }); }
    }
    return { matrix: m, requests };
  })();
}

// Live check: every leg at its market price on its date, x party fare units; hotels from the benchmark truth.
function liveCheck(t, party) {
  const flights = (t.legs || []).reduce((s, l) => s + market(l.providerDateEvidence?.origin || l.fromCode, l.providerDateEvidence?.destination || l.toCode, l.departureDate) * party.flightFareUnits, 0);
  const hotels = (t.stops || []).reduce((s, c) => s + (Number(c.hotel?.estimatedStayUsd) || 0) * B.hotelTruth(c), 0);
  return flights + hotels;
}

const W1 = { FARE_MAP_DEDUPE_ROUTES: 'on', FARE_MAP_STABLE_RESULTS: 'on', FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_MEMBER_FILL: 'on' };
// GV-SERPAPI-V2: the client is team-only and fail-closed. The benchmark simulates an approved team activation: the
// team marker is set, the key is injected (as from the secret) and the real guard runs over an accepting offline store,
// so the per-search caps apply exactly as before.
const SERP_GUARD = { SERPAPI_QUOTA_ENABLED: 'on', SERPAPI_QUOTA_APPROVED: 'true', SERPAPI_CONTROL_TABLE: 'benchmark', SERPAPI_QUOTA_ACCOUNT: 'benchmark',
  SERPAPI_QUOTA_PERIOD: 'monthly', SERPAPI_QUOTA_PERIOD_START: '2026-01-01T00:00:00Z', SERPAPI_QUOTA_DAILY: '1000000', SERPAPI_QUOTA_HOURLY: '1000000',
  SERPAPI_QUOTA_BILLING: '1000000', SERPAPI_QUOTA_EXPLORE_UNITS: '1', SERPAPI_QUOTA_DEALS_UNITS: '1', SERPAPI_QUOTA_WARN_PERCENT: '80' };
const serpQuota = require('../../backend/services/providers/flights/serpapi/serpapi-quota');
const SERP = { SERPAPI_DISCOVERY: 'on', SERPAPI_TEAM_SEARCH: 'on', ...SERP_GUARD, SERPAPI_EXPLORE_ORIGINS: 'YYZ,YVR,JFK,LHR', SERPAPI_DEALS_ORIGINS: 'YYZ,YVR,JFK,LHR' };
const ENGINES = {
  existing: { env: {} },
  week1: { env: W1 },
  'week1+explore': { env: { ...W1, ...SERP, SERPAPI_EXPLORE: 'on' }, serp: true },
  'week1+deals': { env: { ...W1, ...SERP, SERPAPI_DEALS: 'on' }, serp: true },
  'week1+calendar': { env: W1, calendar: true },
  hybrid: { env: { ...W1, ...SERP, SERPAPI_EXPLORE: 'on', SERPAPI_DEALS: 'on' }, serp: true, calendar: true }
};
const ORIGINS = ['Toronto (YYZ)', 'Vancouver (YVR)', 'New York (JFK)', 'London (LHR)', 'Lahore (LHE)', 'Dubai (DXB)', 'Addis Ababa (ADD)', 'Boston (BOS)'];
const BUDGETS = [800, 1500, 2500, 4000, 10000];
const PARTIES = { solo: { adults: 1 }, couple: { adults: 2 }, family: { adults: 2, children: 2 } };
const COST = { ignav: 0.002, serpapi: 0.015 }; // USD per request; SerpApi with no cache hits (worst case at launch volume)
const ROUND_MS = 12000; // modelled wait for one round of live checks

async function runCase(engineName, originName, budgetCad, partyName, calendarCache) {
  const engine = ENGINES[engineName], party = normalizeParty(PARTIES[partyName]);
  const origin = B.originInfo(originName), airport = originName.match(/\(([A-Z]{3})\)/)[1];
  const read = tpReader(), env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark', ...engine.env };
  const query = { origin: originName, budget: budgetCad, currency: 'CAD', ...PARTIES[partyName] };
  const counter = { latencies: [] };
  let rows = null, discoveryMs = 0, calendarRequests = 0;
  const t0 = process.hrtime.bigint();
  if (engine.serp) {
    const client = createSerpApiClient({ fetch: fakeFetch(counter), getKey: () => 'synthetic',
      reserve: (endpoint, o) => serpQuota.reserve(endpoint, { ...o, quotaDynamo: { async send() { return {}; } } }) });
    const d = await discovery.forQuery(query, { env, client, clock: () => NOW, state: { regionFloorsUsd: { 'north-america': 120, 'south-america': 300, caribbean: 200, europe: 280, asia: 450, africa: 450, oceania: 700 } } });
    rows = d.rows; discoveryMs = counter.latencies.length ? Math.min(5000, Math.max(...counter.latencies)) : 0;
  }
  if (engine.calendar) {
    calendarCache.has(airport) || calendarCache.set(airport, calendarFor(airport, read));
    const { matrix, requests } = await calendarCache.get(airport);
    calendarRequests = requests;
    rows = mergeRowMaps(rows, calendarRows(matrix, [airport], months, NOW));
  }
  const r = await opt.search(query, { env, now: NOW, readRoutes: read, hotelRatios: B.simulatedMemory(), ...(rows ? { discoveryRows: rows } : {}) });
  const computeMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const budgetUsd = budgetCad / CAD_PER_USD, spendable = budgetUsd * 0.9;
  // Page: check the pool in rounds (as generated-tour pool mode): want 3, at most 8 checks.
  const pool = r.pool || [], shown = []; let checks = 0, rounds = 0, i = 0, ignavRequests = 0, nuiteeRequests = 0;
  while (shown.length < 3 && i < pool.length && checks < 8) {
    const n = Math.min(3 - shown.length + 2, 8 - checks, pool.length - i); rounds++;
    for (const t of pool.slice(i, i + n)) {
      checks++; ignavRequests += (t.legs || []).length; nuiteeRequests += (t.stops || []).length;
      const live = liveCheck(t, party);
      if (live <= spendable && shown.length < 3) shown.push({ t, live, est: Number(t.estimatedTotalUsd) || 0 });
    }
    i += n;
  }
  const legs = shown.flatMap(s => s.t.legs || []);
  const sources = legs.map(l => l.providerDateEvidence?.source || 'travelpayouts-cached');
  const serpRequests = (counter.google_travel_explore || 0) + (counter.google_flights_deals || 0);
  return {
    id: `${engineName}|${airport}|${budgetCad}|${partyName}`, engine: engineName, origin: airport, budgetCad, party: partyName,
    found: shown.length > 0, shown: shown.length, multiCity: shown.filter(s => s.t.stops.length > 1).length,
    routes: shown.map(s => s.t.stops.map(c => c.cityId).join('>')),
    countries: new Set(shown.flatMap(s => s.t.stops.map(c => c.country))).size, cities: new Set(shown.flatMap(s => s.t.stops.map(c => c.cityId))).size,
    use: shown.map(s => s.live / budgetUsd), priceError: shown.map(s => Math.abs(s.est - s.live) / s.live),
    stops: legs.map(l => Number(l.stops) || 0), longLegs: legs.filter(l => (Number(l.durationMinutes) || 0) > 14 * 60).length, legs: legs.length,
    discoveryLegs: sources.filter(s => s !== 'travelpayouts-cached').length, checks, failed: checks - shown.length, rounds,
    requests: { travelpayoutsReads: r.diagnostics?.reads || 0, ignav: ignavRequests, nuitee: nuiteeRequests, serpapi: serpRequests, calendarAmortized: calendarRequests ? calendarRequests / 1000 : 0 },
    costUsd: ignavRequests * COST.ignav + serpRequests * COST.serpapi + (calendarRequests / 1000) * COST.ignav,
    latencyMs: Math.round(computeMs + discoveryMs + rounds * ROUND_MS)
  };
}

const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const q = (a, p) => { const v = [...a].sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
const r2 = x => x == null ? null : Math.round(x * 100) / 100;
function summarise(cases, consistency) {
  const f = cases.filter(c => c.found), shown = cases.reduce((s, c) => s + c.shown, 0);
  const uses = cases.flatMap(c => c.use);
  return {
    searches: cases.length, availability: r2(f.length / cases.length), fullPage: r2(cases.filter(c => c.shown >= 3).length / cases.length),
    feasibleTripsPerSearch: r2(shown / cases.length), multiCityShare: r2(cases.reduce((s, c) => s + c.multiCity, 0) / Math.max(1, shown)),
    distinctCountriesPerSearch: r2(mean(f.map(c => c.countries))), distinctCitiesPerSearch: r2(mean(f.map(c => c.cities))),
    budgetUseMean: r2(mean(uses)), budgetUseIn70to100: r2(uses.filter(x => x >= 0.7 && x <= 1).length / Math.max(1, uses.length)),
    priceErrorMedian: r2(q(cases.flatMap(c => c.priceError), 0.5)), priceErrorP90: r2(q(cases.flatMap(c => c.priceError), 0.9)),
    stopsPerLeg: r2(mean(cases.flatMap(c => c.stops))), longLegShare: r2(cases.reduce((s, c) => s + c.longLegs, 0) / Math.max(1, cases.reduce((s, c) => s + c.legs, 0))),
    discoveryLegShare: r2(cases.reduce((s, c) => s + c.discoveryLegs, 0) / Math.max(1, cases.reduce((s, c) => s + c.legs, 0))),
    liveFailureRate: r2(cases.reduce((s, c) => s + c.failed, 0) / Math.max(1, cases.reduce((s, c) => s + c.checks, 0))),
    consistency: consistency, // mean Jaccard of shown routes, run vs rerun
    requestsPerSearch: Object.fromEntries(['travelpayoutsReads', 'ignav', 'nuitee', 'serpapi', 'calendarAmortized'].map(k => [k, r2(mean(cases.map(c => c.requests[k])))])),
    apiCostUsdPerSearch: Math.round(mean(cases.map(c => c.costUsd)) * 10000) / 10000,
    latencyP50Ms: q(cases.map(c => c.latencyMs), 0.5), latencyP95Ms: q(cases.map(c => c.latencyMs), 0.95)
  };
}

async function main() {
  const quick = process.argv.includes('--quick');
  const list = [];
  const origins = quick ? ORIGINS.slice(0, 3) : ORIGINS, budgets = quick ? [1500, 4000] : BUDGETS;
  for (const o of origins) for (const b of budgets) list.push([o, b, 'solo']);
  for (const o of origins.slice(0, 4)) for (const b of [2500, 4000, 10000]) { list.push([o, b, 'couple']); list.push([o, b, 'family']); }
  ORIGIN_CODES = [...new Set(origins.map(o => B.originInfo(o).code))];
  B.setOriginCodes(ORIGIN_CODES);
  const result = { label: 'OFFLINE SIMULATION - synthetic market, providers and live checks; not evidence of production performance', at: new Date().toISOString(), engines: {}, cases: {} };
  for (const name of Object.keys(ENGINES)) {
    const cache = new Map(), cases = [], again = [];
    for (const [o, b, p] of list) cases.push(await runCase(name, o, b, p, cache));
    DRIFT = 'rerun|';
    for (const [o, b, p] of list) again.push(await runCase(name, o, b, p, new Map()));
    DRIFT = '';
    const jac = cases.map((c, k) => { const a = new Set(c.routes), z = new Set(again[k].routes); const inter = [...a].filter(x => z.has(x)).length, uni = new Set([...a, ...z]).size; return uni ? inter / uni : 1; });
    const s = summarise(cases, r2(mean(jac)));
    s.byParty = Object.fromEntries(Object.keys(PARTIES).map(p => [p, r2(mean(cases.filter(c => c.party === p).map(c => c.found ? 1 : 0)))]));
    s.byBudget = Object.fromEntries(BUDGETS.map(b => [b, r2(mean(cases.filter(c => c.budgetCad === b).map(c => c.found ? 1 : 0)))]));
    result.engines[name] = s; result.cases[name] = cases;
    process.stderr.write(`${name}: ${cases.length} searches\n`);
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(result.engines, null, 1));
  else {
    const keys = ['availability', 'fullPage', 'feasibleTripsPerSearch', 'multiCityShare', 'distinctCountriesPerSearch', 'budgetUseMean', 'budgetUseIn70to100', 'priceErrorMedian', 'priceErrorP90', 'stopsPerLeg', 'longLegShare', 'discoveryLegShare', 'liveFailureRate', 'consistency', 'apiCostUsdPerSearch', 'latencyP50Ms', 'latencyP95Ms'];
    console.log(result.label);
    console.log(['metric'.padEnd(28), ...Object.keys(ENGINES).map(k => k.padStart(15))].join(''));
    for (const k of keys) console.log([k.padEnd(28), ...Object.values(result.engines).map(s => String(s[k]).padStart(15))].join(''));
    console.log(['availability.byParty'.padEnd(28), ...Object.values(result.engines).map(s => JSON.stringify(s.byParty).replace(/"/g, '').slice(0, 14).padStart(15))].join(''));
    for (const k of ['ignav', 'nuitee', 'serpapi', 'calendarAmortized', 'travelpayoutsReads']) console.log([('requests.' + k).padEnd(28), ...Object.values(result.engines).map(s => String(s.requestsPerSearch[k]).padStart(15))].join(''));
  }
  const save = process.argv.indexOf('--save');
  if (save > 0) { const f = path.join(__dirname, '..', '..', '.cache', 'benchmark', process.argv[save + 1] + '.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(result, null, 1)); console.log('saved ' + f); }
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
module.exports = { market, liveCheck, ENGINES, runCase, summarise };
