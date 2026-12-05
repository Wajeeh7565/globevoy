'use strict';
// GV-SERPAPI-DISCOVERY: offline tests. All SerpApi bodies here are SYNTHETIC, built from the documented field
// lists (research on branch gv-provider-serpapi, summarised in docs/releases/GV-SERPAPI-V2-INTEGRATION-READINESS.md); no recorded response is used or committed. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSerpApiClient } = require('../../backend/services/providers/flights/serpapi/serpapi-client');
const { normalizeExplore, exploreParams } = require('../../backend/services/providers/flights/serpapi/serpapi-explore');
const { normalizeDeals, dealsParams } = require('../../backend/services/providers/flights/serpapi/serpapi-deals');
const { providerPlan } = require('../../backend/services/domain/discovery/provider-plan');
const discovery = require('../../backend/services/domain/discovery/serpapi-discovery');
const { createSearchSpend, createSpendLedger } = require('../../backend/services/providers/shared/provider-quota');

// GV-SERPAPI-V2: requests need a team search (SERPAPI_TEAM_SEARCH, set per search by the team gate), a key from the
// secret (injected here; a configured SERPAPI_API_KEY is refused) and the fail-closed guard fully configured. The guard
// below is the real one over an always-accepting offline store, so per-search caps and attribution are exercised.
const serpQuota = require('../../backend/services/providers/flights/serpapi/serpapi-quota');
const GUARD = { SERPAPI_QUOTA_ENABLED: 'on', SERPAPI_QUOTA_APPROVED: 'true', SERPAPI_CONTROL_TABLE: 'quota-test', SERPAPI_QUOTA_ACCOUNT: 'offline-serp',
  SERPAPI_QUOTA_PERIOD: 'monthly', SERPAPI_QUOTA_PERIOD_START: '2027-01-31T09:00:00Z', SERPAPI_QUOTA_DAILY: '30', SERPAPI_QUOTA_HOURLY: '10',
  SERPAPI_QUOTA_BILLING: '250', SERPAPI_QUOTA_EXPLORE_UNITS: '1', SERPAPI_QUOTA_DEALS_UNITS: '1', SERPAPI_QUOTA_WARN_PERCENT: '80' };
const ON = { SERPAPI_EXPLORE: 'on', SERPAPI_DEALS: 'on', SERPAPI_DISCOVERY: 'on', SERPAPI_TEAM_SEARCH: 'on', ...GUARD };
const GUARD_NOW = Date.parse('2027-02-02T09:30:00Z');
const acceptingStore = { async send() { return {}; } };
const mk = (deps = {}) => createSerpApiClient({ getKey: () => 'test-key-not-real',
  reserve: (endpoint, o) => serpQuota.reserve(endpoint, { ...o, quotaDynamo: acceptingStore, quotaClock: () => GUARD_NOW }), ...deps });
const dest = (o) => ({ name: 'City', country: 'Portugal', coordinates: { latitude: 0, longitude: 0 }, destination_airport: { code: 'LIS' },
  start_date: '2027-03-04', end_date: '2027-03-11', flight_price: 420, flight_duration: 415, number_of_stops: 0, airline: 'TAP', ...o });
const EXPLORE = { destinations: [
  dest({}), dest({ name: 'Moscow', country: 'Russia', destination_airport: { code: 'SVO' } }), dest({ name: 'Minsk', country: 'Belarus', destination_airport: { code: 'MSQ' } }),
  dest({ name: 'Miami', country: 'United States', destination_airport: { code: 'FLL' }, flight_price: 260 }),
  dest({ name: 'Fort Lauderdale', country: 'United States', destination_airport: { code: 'FLL' }, flight_price: 223 }),
  dest({ name: 'Unpriced', destination_airport: { code: 'OPO' }, flight_price: undefined }),
  dest({ name: 'Bad dates', destination_airport: { code: 'MAD' }, end_date: '2027-03-01' })] };
const deal = (o) => ({ price: 610, average_price: 980, discount_percentage: 38, outbound_date: '2027-02-10', return_date: '2027-02-17',
  departure_airport_code: 'YYZ', arrival_airport_code: 'KEF', flight_duration: 330, stops: 0, airline: 'Icelandair', airline_code: 'FI',
  flight_link: 'https://example.invalid/f', serpapi_flight_link: 'https://example.invalid/s', thumbnail: 'https://example.invalid/t.jpg',
  description: 'Reykjavik', highlights: ['nonstop'], destination_id: '/m/synthetic', ...o });
const DEALS = { deals: [deal({}), deal({ arrival_airport_code: 'LIS', price: 590, description: 'Lisbon' }), deal({ departure_airport_code: 'YTZ', arrival_airport_code: 'SVQ' }),
  deal({ arrival_airport_code: 'KEF', price: 650 })] };

function fakeFetch(bodies, { status = 200, delayMs = 0 } = {}) {
  const calls = [];
  const fn = async (url, { signal } = {}) => {
    calls.push(url);
    if (delayMs) await new Promise((res, rej) => { const t = setTimeout(res, delayMs); signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); }); });
    const engine = new URL(url).searchParams.get('engine');
    return { ok: status === 200, status, json: async () => bodies[engine] };
  };
  fn.calls = calls;
  return fn;
}
const bodies = { google_travel_explore: EXPLORE, google_flights_deals: DEALS };

test('client: off by default, never fetches; each engine has its own flag', async () => {
  const f = fakeFetch(bodies), c = createSerpApiClient({ fetch: f });
  assert.equal((await c.search('google_travel_explore', {}, { env: { SERPAPI_API_KEY: 'k' } })).reason, 'serpapi-feature-off');
  assert.equal((await c.search('google_flights_deals', {}, { env: { SERPAPI_EXPLORE: 'on', SERPAPI_API_KEY: 'k' } })).reason, 'serpapi-feature-off');
  assert.equal((await c.search('google_flights', {}, { env: ON })).reason, 'serpapi-engine-unsupported');
  assert.equal(f.calls.length, 0);
});

test('client: spending guard first; canonical sorted parameters; key never in the result; coalescing', async () => {
  const f = fakeFetch(bodies), c = mk({ fetch: f });
  assert.equal((await c.search('google_travel_explore', exploreParams({ origin: 'YYZ', region: 'europe', nights: 7 }), { env: { ...ON, SERPAPI_QUOTA_KILL: 'on' } })).reason, 'serpapi-quota-killed');
  assert.equal(f.calls.length, 0);
  const params = exploreParams({ origin: 'YYZ', region: 'europe', nights: 7 });
  const [a, b] = await Promise.all([c.search('google_travel_explore', params, { env: ON }), c.search('google_travel_explore', { ...params }, { env: ON })]);
  assert.equal(f.calls.length, 1, 'identical in-flight searches share one request');
  assert.equal(a, b);
  const url = new URL(f.calls[0]);
  assert.deepEqual([...url.searchParams.keys()], ['engine', 'adults', 'arrival_area_id', 'currency', 'departure_id', 'hl', 'travel_duration', 'type', 'api_key']);
  assert.ok(!JSON.stringify(a).includes('test-key-not-real'));
  const ledger = createSpendLedger(), spend = createSearchSpend({ serpapi: 1 });
  await c.search('google_flights_deals', dealsParams({ origin: 'YYZ' }), { env: ON, spendLedger: ledger, searchSpend: spend });
  assert.equal((await c.search('google_travel_explore', exploreParams({ origin: 'YYZ', region: 'asia' }), { env: ON, spendLedger: ledger, searchSpend: spend })).reason, 'serpapi-quota-search-cap');
  assert.deepEqual(ledger.summary().serpapi.byPurpose, { discovery: 1 });
});

test('client: errors and timeouts return empty, never throw; breaker opens after 3 failures', async () => {
  let t = 0;
  const bad = mk({ fetch: fakeFetch(bodies, { status: 500 }), clock: () => t });
  for (let i = 0; i < 3; i++) assert.equal((await bad.search('google_flights_deals', { departure_id: 'YYZ', n: i }, { env: ON })).reason, 'serpapi-http-500');
  assert.equal((await bad.search('google_flights_deals', { departure_id: 'YYZ' }, { env: ON })).reason, 'serpapi-circuit-open');
  t += 60001;
  assert.equal((await bad.search('google_flights_deals', { departure_id: 'YYZ' }, { env: ON })).reason, 'serpapi-http-500', 'half-open after the pause');
  const slow = mk({ fetch: fakeFetch(bodies, { delayMs: 200 }) });
  assert.equal((await slow.search('google_flights_deals', { departure_id: 'YYZ' }, { env: { ...ON, SERPAPI_TIMEOUT_MS: '20' } })).reason, 'serpapi-timeout');
  const nokey = mk({ fetch: fakeFetch(bodies), getKey: () => '' });
  assert.equal((await nokey.search('google_flights_deals', {}, { env: ON })).reason, 'serpapi-no-key');
  const thrower = mk({ fetch: async () => { throw new Error('dns'); } });
  assert.equal((await thrower.search('google_flights_deals', {}, { env: ON })).reason, 'serpapi-network');
});

test('Explore adapter: ineligible countries filtered, same airport deduped (FLL), unpriced and bad rows dropped', () => {
  const { rows, stats } = normalizeExplore(EXPLORE, { origin: 'YYZ', env: {} });
  assert.deepEqual(rows.map(r => r.destination).sort(), ['FLL', 'LIS']);
  assert.equal(rows.find(r => r.destination === 'FLL').priceUsd, 223, 'the cheaper of the two FLL names');
  assert.deepEqual(stats, { raw: 7, unpriced: 1, excluded: 2, invalid: 1, duplicateAirport: 1 });
  const lis = rows.find(r => r.destination === 'LIS');
  assert.deepEqual([lis.nights, lis.people, lis.trip, lis.confidence, lis.source], [7, 'per-passenger', 'round-trip', 'estimated', 'serpapi-explore']);
  assert.equal(exploreParams({ origin: 'YYZ', region: 'europe', nights: 3 }).travel_duration, 1, 'weekend');
  assert.equal(exploreParams({ origin: 'YYZ', region: 'europe', nights: 12 }).travel_duration, 3);
});

test('Deals adapter: 17 measured fields; discount is metadata only and never changes price', () => {
  const { rows, stats } = normalizeDeals(DEALS, { origin: 'YYZ', env: {} });
  assert.deepEqual(rows.map(r => r.destination).sort(), ['KEF', 'LIS']);
  assert.equal(stats.invalid, 1, 'a deal from another airport is not for this origin');
  assert.equal(rows.find(r => r.destination === 'KEF').priceUsd, 610);
  const noDiscount = normalizeDeals({ deals: DEALS.deals.map(d => ({ ...d, discount_percentage: 0, average_price: d.price })) }, { origin: 'YYZ', env: {} }).rows;
  const strip = rs => rs.map(({ googleReported, ...r }) => r);
  assert.deepEqual(strip(noDiscount), strip(rows));
  assert.equal(dealsParams({ origin: 'YYZ', nights: 3 }).travel_duration, 2, 'Deals codes: 2 = weekend');
  assert.equal(dealsParams({ origin: 'YYZ', nights: 7 }).travel_duration, 1);
});

const TORONTO = { origin: 'YYZ', budgetUsd: 700 * 0.735, party: { adults: 1 }, nights: 7 };
const FLOORS = { 'north-america': 180, caribbean: 260, europe: 520, asia: 900 };
test('providerPlan: table of decisions', () => {
  const cases = [
    [{}, TORONTO, {}, null, null, 'serpapi-off'],
    [ON, { ...TORONTO, origin: 'YVR' }, {}, null, null, 'explore-origin-unsupported'],
    [ON, { ...TORONTO, departureDate: '2027-03-01' }, {}, null, null, 'explore-exact-dates'],
    [ON, TORONTO, { quota: { serpapi: { nearCap: true } } }, null, null, 'serpapi-quota-near-cap'],
    [ON, TORONTO, { health: { serpapi: { open: true } } }, null, null, 'serpapi-circuit-open'],
    [ON, TORONTO, { remainingMs: 3000 }, null, null, 'serpapi-too-little-time']
  ];
  for (const [env, search, state, explore, deals, reason] of cases) {
    const p = providerPlan(search, { env, ...state });
    assert.equal(p.explore, explore, reason); if (!search.departureDate && reason !== 'explore-origin-unsupported') assert.equal(p.deals, deals, reason);
    assert.ok(p.reasons.includes(reason), reason + ' in ' + p.reasons);
    assert.deepEqual(p.always, ['travelpayouts', 'ignav', 'nuitee']);
  }
});

test('providerPlan: C$700 from Toronto requests only reachable regions; bigger budgets and families change the plan', () => {
  const env = { ...ON, SERPAPI_EXPLORE_REGIONS: 'north-america,caribbean,europe,asia' };
  const low = providerPlan(TORONTO, { env, regionFloorsUsd: FLOORS });
  assert.deepEqual(low.explore.regions.sort(), ['caribbean', 'north-america']);
  assert.ok(low.reasons.includes('explore-region-unaffordable:europe') && low.reasons.includes('explore-region-unaffordable:asia'));
  const high = providerPlan({ ...TORONTO, budgetUsd: 4000 }, { env, regionFloorsUsd: FLOORS, coverage: { 'north-america': 200, caribbean: 10, europe: 40, asia: 5 } });
  assert.deepEqual(high.explore.regions, ['asia', 'caribbean'], 'least-covered regions first; with Deals on, US$0.05 a search leaves 2 Explore requests');
  assert.ok(high.reasons.includes('explore-region-covered:north-america'), 'a region the fare map already covers is skipped');
  const family = providerPlan({ ...TORONTO, budgetUsd: 2000, party: { adults: 2, children: 2 } }, { env, regionFloorsUsd: FLOORS });
  assert.ok(!family.explore.regions.includes('europe'), 'four fares to Europe do not fit');
  assert.equal(providerPlan({ ...TORONTO, budgetUsd: 2000, departureDate: '2027-03-01', surprise: true }, { env: ON }).deals.purpose, 'surprise');
  assert.equal(providerPlan({ ...TORONTO, nights: 3 }, { env: ON }).explore.travelDuration, 1);
});

test('collect: estimated rows for the optimizer, out and home, half the round trip each; never verified', async () => {
  const client = mk({ fetch: fakeFetch(bodies) });
  const ledger = createSpendLedger();
  const r = await discovery.collect({ ...TORONTO, budgetUsd: 4000, party: { adults: 2, children: 2, infants: 1 } },
    { env: ON, client, originCode: 'YYZ', spendLedger: ledger, eligibleAirport: c => c !== 'FLL', state: {} });
  assert.deepEqual([r.stats.explore.requests, r.stats.deals.requests], [2, 1]);
  const out = r.rows.get('YYZ#2027-03');
  assert.ok(out.every(x => x.estimateOnly && x.source.startsWith('serpapi-')));
  const lisOut = out.find(x => x.destination === 'LIS' && x.source === 'serpapi-explore');
  assert.deepEqual([lisOut.priceUsd, lisOut.departureDate], [210, '2027-03-04']);
  assert.deepEqual(r.rows.get('LIS#2027-03').filter(x => x.source === 'serpapi-explore').map(x => [x.destination, x.departureDate, x.priceUsd]), [['YYZ', '2027-03-11', 210]]);
  assert.ok(![...r.rows.values()].flat().some(x => x.destination === 'FLL' || x.origin === 'FLL'), 'eligibility predicate applies');
  const kef = r.candidates.find(c => c.destination === 'KEF');
  assert.deepEqual([kef.partyFlightUsd, kef.verified], [2501, false], 'per-passenger estimate x 4.1 fare units');
  assert.equal(ledger.summary().serpapi.reserved, 3);
  const failing = await discovery.collect(TORONTO, { env: ON, client: mk({ fetch: fakeFetch(bodies, { status: 503 }) }), state: {} });
  assert.equal(failing.rows.size, 0, 'provider errors add nothing; the search continues as today');
});

test('forQuery: off unless SERPAPI_DISCOVERY is on; origin airport from the query; never throws', async () => {
  assert.equal(discovery.enabled({ SERPAPI_EXPLORE: 'on' }), false);
  assert.equal(discovery.enabled(ON), true);
  assert.equal(discovery._internal.airportOf('Toronto (YYZ)'), 'YYZ');
  const r = await discovery.forQuery({ origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 2 }, { env: ON, client: mk({ fetch: fakeFetch(bodies) }) });
  assert.ok(r.rows.size > 0);
  const broken = await discovery.forQuery({ origin: 'Toronto (YYZ)', budget: 2500 }, { env: ON, client: { search: () => { throw new Error('x'); }, health: () => ({}) } });
  assert.equal(broken.rows.size, 0);
});

test('Surprise me: ranked on whole-trip affordability within budget, never on discount', () => {
  const { rows } = normalizeDeals(DEALS, { origin: 'YYZ', env: {} });
  const cands = rows.map(r => ({ ...r, partyFlightUsd: r.priceUsd }));
  const stay = (d, n) => (d === 'KEF' ? 150 : 80) * n;
  const ranked = discovery.rankSurprise(cands, { budgetUsd: 2000, stayUsd: stay });
  const flipped = discovery.rankSurprise(cands.map(c => ({ ...c, googleReported: { discountPercentage: c.destination === 'LIS' ? 90 : 1 } })), { budgetUsd: 2000, stayUsd: stay });
  assert.deepEqual(ranked.map(c => c.destination), flipped.map(c => c.destination));
  assert.ok(ranked.every(c => c.tripUsd <= 1800));
});

test('optimizer: discovery rows join the reads as estimates; legs still require live verification', async () => {
  const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
  const B = require('../performance/recommendation-benchmark.cjs');
  B.setOriginCodes(['YTO']);
  const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark' };
  const q = { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1 };
  const at = new Date(B.NOW - 60000).toISOString();
  const mk = (o, d, date, extra = {}) => ({ origin: o, destination: d, month: date.slice(0, 7), departureDate: date, priceUsd: 90, stops: 0, durationMinutes: 420, observedAt: at, source: 'serpapi-explore', estimateOnly: true, ...extra });
  const rows = new Map([['YYZ#2027-01', [mk('YYZ', 'CUN', '2027-01-12')]], ['CUN#2027-01', [mk('CUN', 'YYZ', '2027-01-19')]]]);
  const run = discoveryRows => optimizer.search(q, { env, now: B.NOW, readRoutes: B.fareReader(), hotelRatios: B.simulatedMemory(), ...(discoveryRows ? { discoveryRows } : {}) });
  const on = await run(Promise.resolve(rows));
  assert.equal(on.diagnostics.discoveryRows, 2, 'read through the home airport (YYZ) for the city code (YTO)');
  const legs = on.tours.flatMap(t => t.legs || []).filter(l => l.providerDateEvidence?.source === 'serpapi-explore');
  assert.ok(legs.length >= 1, 'a cheaper discovered destination can be planned');
  for (const l of legs) {
    assert.deepEqual([l.providerDateEvidence.sourceType, l.providerDateEvidence.provider, l.providerVerificationRequired, l.liveFareVerified], ['ESTIMATED', 'serpapi', true, false]);
  }
  const unmarked = await run(new Map([['YYZ#2027-01', [mk('YYZ', 'CUN', '2027-01-12', { estimateOnly: undefined })]]]));
  assert.ok(!unmarked.tours.some(t => (t.legs || []).some(l => l.providerDateEvidence?.source === 'serpapi-explore')), 'rows not marked estimate-only are rejected');
  const failed = await run(Promise.reject(new Error('discovery failed')));
  const off = await run(null);
  assert.deepEqual(failed.tours.map(t => t.id || t.stops.map(s => s.cityId).join('>')), off.tours.map(t => t.id || t.stops.map(s => s.cityId).join('>')), 'a failed discovery leaves the search as today');
});

test('providerPlan: SerpApi only where it is expected to add value for its cost', () => {
  const env = { ...ON, SERPAPI_EXPLORE_REGIONS: 'north-america,caribbean,europe,asia' };
  const rich = { ...TORONTO, budgetUsd: 4000 };
  assert.equal(providerPlan(rich, { env, coverage: { 'north-america': 45, caribbean: 45, europe: 41, asia: 48 } }).explore, null, 'fare map and calendar already cover every region');
  const cheap = providerPlan(rich, { env: { ...env, SERPAPI_MAX_USD_PER_SEARCH: '0.015', SERPAPI_DEALS: 'off' } });
  assert.equal(cheap.explore.regions.length, 1, 'cost cap of one request');
  const poor = providerPlan({ ...TORONTO, budgetUsd: 500 }, { env: ON });
  assert.equal(poor.deals, null);
  assert.ok(poor.reasons.includes('deals-budget-too-low'));
  assert.ok(providerPlan({ ...TORONTO, budgetUsd: 2000 }, { env: ON }).deals, 'a deal can fit C$2,700-ish for one adult');
});

test('optimizer never waits for discovery; late rows top up later reads; optional bounded wait', async () => {
  const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
  const B = require('../performance/recommendation-benchmark.cjs');
  B.setOriginCodes(['YTO']);
  const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'benchmark' };
  const q = { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1 };
  const at = new Date(B.NOW - 60000).toISOString();
  const mk = (o, d, date) => ({ origin: o, destination: d, month: date.slice(0, 7), departureDate: date, priceUsd: 90, stops: 0, durationMinutes: 420, observedAt: at, source: 'serpapi-explore', estimateOnly: true });
  const rows = new Map([['YYZ#2027-01', [mk('YYZ', 'CUN', '2027-01-12')]], ['CUN#2027-01', [mk('CUN', 'YYZ', '2027-01-19')]]]);
  const run = extra => optimizer.search(q, { env, now: B.NOW, readRoutes: B.fareReader(), hotelRatios: B.simulatedMemory(), ...extra });
  const base = await run({});
  let release; const slow = new Promise(r => { release = r; });
  const t0 = Date.now();
  const late = await run({ discoveryRows: slow });
  const ms = Date.now() - t0;
  release(rows);
  assert.ok(ms < 3000, 'the search finished without waiting (' + ms + ' ms)');
  assert.equal(late.diagnostics.discoveryMissedFirstDepth, true);
  assert.deepEqual(late.tours.map(t => t.tourId), base.tours.map(t => t.tourId), 'nothing arrived: same result as without discovery');
  let release2; const slow2 = new Promise(r => { release2 = r; });
  setTimeout(() => release2(rows), 150);
  const waited = await run({ discoveryRows: slow2, discoveryWaitMs: 1000 });
  assert.ok(!waited.diagnostics.discoveryMissedFirstDepth, 'a bounded wait at depth 0 can include rows that arrive in time');
  assert.ok(waited.tours.some(t => (t.legs || []).some(l => l.providerDateEvidence?.source === 'serpapi-explore')));
});

test('GV-SERPAPI-V2 client gates: kill switch, team only, no plain key, fail-closed guard; nothing is fetched', async () => {
  const f = fakeFetch(bodies), c = mk({ fetch: f });
  const params = exploreParams({ origin: 'YYZ', region: 'europe', nights: 7 });
  assert.equal((await c.search('google_travel_explore', params, { env: { ...ON, SERPAPI_KILL: 'on' } })).reason, 'serpapi-killed');
  const { SERPAPI_TEAM_SEARCH, ...publicEnv } = ON;
  assert.equal((await c.search('google_travel_explore', params, { env: publicEnv })).reason, 'serpapi-not-team', 'public searches never call SerpApi');
  const real = createSerpApiClient({ fetch: f });
  assert.equal((await real.search('google_travel_explore', params, { env: { ...ON, SERPAPI_API_KEY: 'plain-key-in-config' } })).reason, 'serpapi-plain-key-refused');
  const guarded = createSerpApiClient({ fetch: f, getKey: () => 'test-key-not-real' });
  assert.equal((await guarded.search('google_travel_explore', params, { env: { SERPAPI_EXPLORE: 'on', SERPAPI_TEAM_SEARCH: 'on' } })).reason, 'serpapi-quota-not-enabled');
  const { SERPAPI_QUOTA_HOURLY, ...noHourly } = ON;
  assert.equal((await guarded.search('google_travel_explore', params, { env: noHourly })).reason, 'serpapi-quota-unconfigured');
  const noSecret = createSerpApiClient({ fetch: f, reserve: async () => ({ ok: true }) });
  assert.equal((await noSecret.search('google_travel_explore', params, { env: ON })).reason, 'serpapi-no-key', 'no SERPAPI_SECRET_ID: no key, no request');
  assert.equal(f.calls.length, 0);
});

test('GV-SERPAPI-V2 secret: Secrets Manager only, plain or JSON, cached, never throws', async () => {
  const { getSerpApiKey, _internal } = require('../../backend/services/providers/flights/serpapi/serpapi-secret');
  _internal.reset();
  assert.equal(_internal.parse('abcdefghijklmnop0123'), 'abcdefghijklmnop0123');
  assert.equal(_internal.parse('{"apiKey":"abcdefghijklmnop0123"}'), 'abcdefghijklmnop0123');
  assert.equal(_internal.parse('short'), '');
  assert.equal(_internal.parse('{not json'), '');
  assert.equal(await getSerpApiKey({}), '', 'no secret id: no key');
  assert.equal(await getSerpApiKey({ SERPAPI_SECRET_ID: 'bad id with spaces' }), '');
  let reads = 0; const read = async id => { reads++; assert.equal(id, 'globevoy/serpapi'); return '{"apiKey":"abcdefghijklmnop0123"}'; };
  assert.equal(await getSerpApiKey({ SERPAPI_SECRET_ID: 'globevoy/serpapi' }, { getSecretValue: read }), 'abcdefghijklmnop0123');
  assert.equal(await getSerpApiKey({ SERPAPI_SECRET_ID: 'globevoy/serpapi' }, { getSecretValue: async () => { throw new Error('AccessDenied'); } }), '');
  assert.equal(reads, 1);
  _internal.reset();
});
