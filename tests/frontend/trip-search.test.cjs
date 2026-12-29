'use strict';
// GV-WEB-2: the new homepage/results search logic (frontend/scripts/trip-search.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const FIX = JSON.parse(fs.readFileSync('tests/frontend/fixtures/generated-tour-sample.json', 'utf8'));
const clone = x => JSON.parse(JSON.stringify(x));
const { portfolioFixture } = require('./portfolio-fixture.cjs');

function load({ responses, member = false, search = '', shared } = {}) {
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const calls = [], outcomes = [];
  const window = {
    GlobevoyApi: {
      isConfigured: () => true,
      sendSearchOutcome: outcome => outcomes.push(outcome),
      getGeneratedTour: async params => { calls.push(params); const r = responses[params.routeRole]; if (r instanceof Error) throw r; return clone(r); }
    }
  };
  const context = vm.createContext({ window, location: { search, pathname: '/results.html', hash: '' }, sessionStorage: shared?.sessionStorage || store(), localStorage: shared?.localStorage || store(), URL, URLSearchParams, Date, JSON, Math, Number, String, Array, Object, Promise, Set });
  if (member) context.sessionStorage.setItem('globevoy.auth.session.705b-r3', JSON.stringify({ version: 'GV-ACCOUNT-705B-R3', accessToken: 't', user: { sub: 'u' }, expiresAt: Date.now() + 3600e3 }));
  context.location.href = 'https://globevoy.com/results.html' + search;
  Object.assign(window, { location: context.location, localStorage: context.localStorage, sessionStorage: context.sessionStorage });
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-handoff.js', 'utf8'), context);
  return { S: window.GlobevoyTripSearch, calls, outcomes, context };
}
const okResponses = () => ({ 'best-balance': FIX['best-balance'], 'lowest-cost': FIX['lowest-cost'], 'most-memorable': FIX['most-memorable'] });
const SEARCH = { origin: 'Toronto (YYZ)', budget: 3000, currency: 'CAD', adults: 1, month: '', pace: 'balanced' };

test('trips with any estimated flight or hotel price are never shown', () => {
  const { S } = load({ responses: {} });
  assert.equal(S.isFullyLive(FIX['best-balance'].tour), true);
  const estimate = FIX['best-balance'].tours[1];
  assert.equal(S.isFullyLive(estimate), false, 'hotel without a live rate');
  const flight = clone(FIX['best-balance'].tour); flight.legs[1].liveFareVerified = false;
  assert.equal(S.isFullyLive(flight), false, 'flight without a live fare');
  const partial = clone(FIX['best-balance'].tour); partial.ignavLiveFares.partial = true;
  assert.equal(S.isFullyLive(partial), false, 'partially live flights');
});

const makePortfolio = () => portfolioFixture([FIX['best-balance'].tour, FIX['lowest-cost'].tour, FIX['most-memorable'].tour]);
const PORTFOLIO_SEARCH = { ...SEARCH, budget: 2600 };

test('V56.1 shows the four server roles without deduplicating the same-route upgrade or rounding its price', async () => {
  const portfolio = makePortfolio();
  const { S, calls } = load({ responses: { 'best-balance': portfolio }, member: true });
  const result = await S.findTrips(PORTFOLIO_SEARCH, { member: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].poolShow, '3');
  assert.deepEqual(clone(result.trips.map(t => t.meta.label)), ['Balanced Experience', 'Maximum Savings', 'Comfort Upgrade', 'Maximum Adventure']);
  const [balanced, , comfort] = result.trips;
  assert.equal(balanced.tour.routeId, comfort.tour.routeId);
  assert.equal(S.tripTotal(balanced.tour), 1450.17);
  assert.equal(S.tripTotal(comfort.tour), 1630.62);
  const option = S.portfolioOption(comfort.tour);
  assert.equal(option.reserve, 260);
  assert.equal(option.allowanceLeft, 709.38);
  assert.deepEqual(clone(S.portfolioNotes(option)), ['Hotel rating +1.2/10', '1 stay adds breakfast',
    '1 stay adds refundable rates', 'C$180.45 more than Balanced Experience']);
  const costs = S.portfolioCosts(comfort.tour, option);
  assert.equal(Math.round((costs.flights + costs.hotels + costs.fees) * 100), 163062);
});

test('V56.1 omits malformed and above-reserve options without filling empty roles', async () => {
  const payload = makePortfolio();
  payload.tours[0].verifiedBudgetFallback = true;
  payload.tours[0].tourRoleLabel = 'Verified trip within budget';
  payload.tours[1].portfolioOption.exactTotalDisplay -= 0.01;
  payload.tours[2].portfolioOption.proof.priceDeltaDisplay = 180;
  payload.tours[3].portfolioOption.requiresBudgetFlexConsent = true;
  const { S, calls } = load({ responses: { 'best-balance': payload }, member: true });
  const result = await S.findTrips(PORTFOLIO_SEARCH, { member: true });
  assert.deepEqual(clone(result.trips.map(t => t.meta.label)), ['Verified trip within budget']);
  assert.equal(calls.length, 1);
  const allMalformed = makePortfolio();
  allMalformed.tours.forEach(t => { t.portfolioRole = 'invented-option'; });
  const other = load({ responses: { 'best-balance': allMalformed }, member: true });
  assert.equal((await other.S.findTrips(PORTFOLIO_SEARCH, { member: true })).trips.length, 0);
  assert.equal(other.calls.length, 1);
  const differentBudget = load({ responses: { 'best-balance': makePortfolio() }, member: true });
  assert.equal((await differentBudget.S.findTrips(SEARCH, { member: true })).trips.length, 0);
});

test('V56.1 excludes portfolio-marked payloads on the public and unauthenticated paths', async () => {
  for (const member of [false, true]) {
    const { S, calls } = load({ responses: { 'best-balance': makePortfolio() } });
    assert.equal((await S.findTrips(PORTFOLIO_SEARCH, { member })).trips.length, 0);
    assert.equal(calls.length, 1);
  }
});

test('V56.1 persists and restores the selected offer and rejects a different session option when its snapshot is missing', async () => {
  const [balanced, , comfort] = makePortfolio().tours;
  const { S, context } = load({ responses: {}, member: true });
  const H = context.window.GlobevoyTripHandoff;
  const balancedId = S.saveInBrowser(balanced, PORTFOLIO_SEARCH), comfortId = S.saveInBrowser(comfort, PORTFOLIO_SEARCH);
  assert.notEqual(balancedId, comfortId);
  const query = id => new URLSearchParams({ saved: 'true', snapshot: id, savedStops: 'LIS' });
  assert.equal(S.savedTrip(query(balancedId)).portfolioRole, 'balanced-experience');
  assert.equal(S.savedTrip(query(comfortId)).portfolioRole, 'comfort-upgrade');
  assert.equal((await H.load(query(comfortId))).cities[0].hotel.name, 'Comfort House');
  context.localStorage.removeItem(H.SNAPSHOT_PREFIX + balancedId);
  assert.equal(await H.load(query(balancedId)), null);
  context.localStorage.removeItem(H.SNAPSHOT_PREFIX + comfortId);
  assert.equal((await H.load(query(comfortId))).portfolioRole, 'comfort-upgrade');
  const authKey = 'globevoy.auth.session.705b-r3';
  const originalSession = context.sessionStorage.getItem(authKey);
  const otherSession = JSON.parse(originalSession);
  otherSession.user.sub = 'different-member';
  context.sessionStorage.setItem(authKey, JSON.stringify(otherSession));
  assert.equal(await H.load(query(comfortId)), null);
  context.sessionStorage.setItem(authKey, originalSession);
  assert.equal((await H.load(query(comfortId))).portfolioRole, 'comfort-upgrade');
  context.sessionStorage.removeItem(authKey);
  assert.equal(await H.load(query(comfortId)), null);
});

test('guests can access all three legacy roles, as members can', async () => {
  const { S, calls } = load({ responses: okResponses() });
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(calls.length, 3);
  assert.equal(r.trips.length, 3);
  const signedIn = await load({ responses: okResponses(), member: true }).S.findTrips(SEARCH,{ member:true }); assert.deepEqual(clone(r.trips),clone(signedIn.trips));
  assert.ok(r.trips.every(t => S.isFullyLive(t.tour)));
});

test('a guest still sees a live trip when the main pick fails its live check (no flaky error page)', async () => {
  const responses = okResponses();
  responses['best-balance'] = clone(FIX['best-balance']);
  responses['best-balance'].tour.cities[0].hotel.livePriceVerified = false; // main pick not live
  responses['best-balance'].tours = [responses['best-balance'].tour, FIX['most-memorable'].tour];
  const { S } = load({ responses });
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(r.trips.length, 2);
  assert.equal(r.trips[0].tour.routeId, FIX['most-memorable'].tour.routeId);
});

test('signed-in travellers get three different trips and "Lowest cost" is the cheapest one', async () => {
  const { S, calls } = load({ responses: okResponses(), member: true });
  const r = await S.findTrips(SEARCH, { member: true });
  assert.equal(calls.length, 3);
  assert.equal(r.trips.length, 3);
  assert.equal(new Set(r.trips.map(t => t.tour.routeId)).size, 3);
  assert.ok(!r.trips.some(t => t.tour.routeId === 'estimate-only'));
  const lowest = r.trips.find(t => t.role === 'lowest-cost');
  const cheapest = Math.min(...r.trips.map(t => S.tripTotal(t.tour)));
  assert.equal(S.tripTotal(lowest.tour), cheapest);
  assert.deepEqual(clone(r.trips.map(t => t.meta.label)), ['Best use of your budget', 'Lowest cost', 'Something different']);
});

test('no-trip answers keep the suggested budget; total failure is reported as an error', async () => {
  const nt = load({ responses: { 'best-balance': FIX.noTrip } });
  const r = await nt.S.findTrips(SEARCH, { member: false });
  assert.equal(r.trips.length, 0);
  assert.equal(r.noTrip.suggestedBudget, 2900);
  const down = load({ responses: { 'best-balance': new Error('timeout') } });
  const f = await down.S.findTrips(SEARCH, { member: false });
  assert.equal(f.trips.length, 0);
  assert.equal(f.failed, true);
  assert.equal(down.calls.length, 1, 'a Toronto transport error does not fan out into new verifications');
});

// GV-ONE-SEARCH-001: the server's "nothing fits this budget" answer has no poolMode marker (generated-tour.js returns
// before the pool step when no route fits at all). It is still the complete answer to a pool request.
const NOTHING_FITS = { ok: true, tour: null, tours: [], reason: 'fare-map-no-route', noTrip: { title: 'Your budget is a little tight from New York', suggestedBudget: 4600, currency: 'CAD' } };

test('a search that finds nothing asks the server once, not once per option', async () => {
  const answers = { 'best-balance': NOTHING_FITS, 'lowest-cost': NOTHING_FITS, 'most-memorable': NOTHING_FITS };
  for (const member of [false, true]) {
    const t = load({ responses: answers, member });
    const r = await t.S.findTrips({ ...SEARCH, origin: 'New York (JFK)', budget: 3500, adults: 5 }, { member });
    assert.equal(t.calls.length, 1, 'one request');
    assert.equal(t.calls[0].pool, '1');
    assert.equal(r.trips.length, 0);
    assert.equal(r.failed, false);
    assert.equal(r.noTrip.suggestedBudget, 4600, 'the suggested budget is kept');
    assert.deepEqual(t.outcomes.map(o => o.outcome), ['empty']);
  }
});

test('an older server that answers one option at a time is still asked for the other two', async () => {
  const t = load({ responses: okResponses() });
  const r = await t.S.findTrips(SEARCH, { member: false });
  assert.equal(t.calls.length, 3);
  assert.equal(r.trips.length, 3);
});

test('a search counts as started by the visitor only in the tab where the visitor started it', () => {
  const visitor = load({ responses: {} });
  assert.equal(visitor.S.searchStarted(), false);
  visitor.S.startSearch();
  assert.equal(visitor.S.searchStarted(), true);
  assert.equal(load({ responses: {}, shared: visitor.context }).S.searchStarted(), true, 'reload, other trips, search again');
  assert.equal(load({ responses: {} }).S.searchStarted(), false, 'the same address opened in another browser');
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() {} };
  const strict = load({ responses: {}, shared: { sessionStorage: blocked } });
  assert.doesNotThrow(() => strict.S.startSearch());
  assert.equal(strict.S.searchStarted(), true, 'storage blocked: the tap still counts on this page');
});

test('dates stay open unless the traveller picks a month; old pinned links are unpinned', () => {
  const { S } = load({ responses: {} });
  const open = S.apiParams(SEARCH, 'best-balance', 1);
  assert.equal(open.preferredMonth, undefined);
  assert.equal(open.month, undefined);
  assert.equal(open.flexibility, undefined);
  assert.equal(open.minimumLeadDays, undefined, 'the backend decides how far ahead trips start');
  const picked = S.apiParams({ ...SEARCH, month: '2027-02' }, 'best-balance', 1);
  assert.equal(picked.preferredMonth, '2027-02');
  assert.equal(picked.flexibility, 'month');
  const old = S.readSearch(new URLSearchParams('origin=Toronto+(YYZ)&budget=2500&currency=CAD&passengers=2&preferredMonth=2026-12&month=2026-12&flexibility=month'));
  assert.equal(old.month, '', 'the old form forced the current month; that lock is dropped');
  assert.equal(old.adults, 2);
  const url = S.resultsUrl({ origin: 'Montreal (YUL)', budget: '2500', currency: 'USD', adults: 2, month: '2027-03', pace: 'see-more' });
  const back = S.readSearch(new URLSearchParams(url.split('?')[1]));
  assert.deepEqual({ ...back }, { origin: 'Montreal (YUL)', budget: 2500, currency: 'USD', adults: 2, month: '2027-03', pace: 'see-more' });
});

test('replaced pages redirect to the new homepage or results page', () => {
  for (const page of ['multicity-visualizer', 'mixed-results', 'multi-city', 'explore', 'ask']) {
    const html = fs.readFileSync(`frontend/pages/${page}.html`, 'utf8');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    for (const [search, expected] of [['?budget=3000&origin=Toronto', 'results.html?budget=3000&origin=Toronto'], ['', 'index.html']]) {
      let to;
      vm.runInNewContext(script, { URLSearchParams, location: { search, hash: '', replace: v => { to = v; } } });
      assert.equal(to, expected, page);
    }
  }
});

test('new pages load only files that exist', () => {
  for (const page of ['index', 'results']) {
    const html = fs.readFileSync(`frontend/pages/${page}.html`, 'utf8');
    for (const m of html.matchAll(/(?:src|href)="\.\/([^"?#]+)/g)) {
      const file = m[1].endsWith('.html') ? 'frontend/pages/' + m[1] : 'frontend/' + m[1];
      assert.ok(fs.existsSync(file), `${page}.html -> ${m[1]}`);
    }
    assert.ok(!/illustrative|prototype|demo preference/i.test(html), page + ' still has prototype wording');
  }
});

// GV-POOL-001: with a pool-capable API, one request returns the trips and "Show other
// trips" (refresh) sends the routes already shown so the next ones come back.
function poolApi() {
  const trips = ['best-balance', 'lowest-cost', 'most-memorable'].map(r => ({ ...clone(FIX[r].tour), tourRole: r }));
  const extra = ['best-balance', 'lowest-cost'].map((r, i) => { const t = clone(FIX[r].tour); t.routeId = 'pool-extra-' + i; t.cities = t.cities.map(c => ({ ...c, id: c.id + '-x' + i })); return { ...t, tourRole: i ? 'lowest-cost' : 'best-balance' }; });
  const all = [...trips, ...extra];
  const key = t => t.cities.map(c => c.id || c.cityId || c.city).join('>');
  return params => {
    if (params.pool !== '1') return FIX['best-balance'];
    const seen = new Set(JSON.parse(params.seenRoutes || '[]'));
    const left = all.filter(t => !seen.has(key(t)));
    const shown = left.slice(0, Number(params.poolShow) || 3);
    return { poolMode: true, poolSize: all.length, poolRemaining: left.length - shown.length, poolShownRoutes: shown.map(key), tour: shown[0] || null, tours: shown, noTrip: shown.length ? null : { title: 'none' } };
  };
}
function loadPool(member) {
  const api = poolApi();
  const ctx = load({ responses: {}, member });
  ctx.context.window.GlobevoyApi.getGeneratedTour = async params => { ctx.calls.push(params); return clone(api(params)); };
  return ctx;
}

test('pool API: one request gives a signed-in traveller three different live trips', async () => {
  const { S, calls } = loadPool(true);
  const r = await S.findTrips(SEARCH, { member: true });
  assert.equal(calls.length, 1, 'one request instead of three');
  assert.equal(calls[0].pool, '1'); assert.equal(calls[0].poolShow, '3'); assert.equal(calls[0].seenRoutes, '[]');
  assert.equal(r.trips.length, 3);
  assert.equal(new Set(r.trips.map(t => t.tour.routeId)).size, 3);
  assert.equal(r.poolSize, 5);
});

test('pool API: guest gets all available trips in one request', async () => {
  const { S, calls } = loadPool(false);
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(calls[0].poolShow, '3');
  assert.equal(r.trips.length, 3); assert.equal(calls.length, 1);
});

test('Toronto Show other trips skips previous routes and retains the last verified result at exhaustion', async () => {
  const { S, calls } = loadPool(true);
  const first = await S.findTrips(SEARCH, { member: true });
  const again = await S.findTrips(SEARCH, { member: true });
  assert.equal(calls.length, 1, 'same search without refresh uses the saved result');
  assert.deepEqual(clone(again.trips.map(t => t.tour.routeId)), clone(first.trips.map(t => t.tour.routeId)));
  const second = await S.findTrips(SEARCH, { member: true, refresh: true });
  assert.equal(JSON.parse(calls[1].seenRoutes).length, 3, 'sends the three routes already shown');
  const firstIds = new Set(first.trips.map(t => t.tour.routeId));
  assert.ok(second.trips.length >= 1 && second.trips.every(t => !firstIds.has(t.tour.routeId)), 'new trips only');
  const third = await S.findTrips(SEARCH, { member: true, refresh: true });
  assert.equal(third.keptPrevious, true);
  assert.deepEqual(clone(third.trips.map(t => t.tour.routeId)), clone(second.trips.map(t => t.tour.routeId)));
  assert.equal(calls.length, 3);
});

// Opportunity Engine Shuffle history: routes whose live check failed come back as
// poolFailedRoutes with a temporary scope; the page sends them as failedRoutes on later
// requests for the SAME search until each expires, shared by guest and member pages.
test('pool API: failed live checks are skipped for this search until they expire', async () => {
  const ctx = loadPool(true), api = poolApi();
  let now = 1_800_000_000_000;
  ctx.context.Date = class extends Date { static now() { return now; } };
  ctx.context.window.GlobevoyApi.getGeneratedTour = async params => {
    ctx.calls.push(params);
    const r = clone(api(params));
    if (ctx.calls.length === 1) r.poolFailedRoutes = [{ route: 'a>b', scope: 'price', retryAfterMs: 30 * 60000 }, { route: 'c>d', scope: 'schedule', retryAfterMs: 6 * 3600000 }];
    return r;
  };
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), ctx.context);
  const S = ctx.context.window.GlobevoyTripSearch;
  await S.findTrips(SEARCH, { member: true });
  assert.equal(ctx.calls[0].failedRoutes, undefined, 'nothing failed yet: request unchanged');
  await S.findTrips(SEARCH, { member: true, refresh: true });
  assert.deepEqual(JSON.parse(ctx.calls[1].failedRoutes).sort(), ['a>b', 'c>d']);
  await S.findTrips(SEARCH, { member: false });
  assert.deepEqual(JSON.parse(ctx.calls[2].failedRoutes).sort(), ['a>b', 'c>d'], 'guest page of the same search too');
  await S.findTrips({ ...SEARCH, budget: 3500 }, { member: true });
  assert.equal(ctx.calls[3].failedRoutes, undefined, 'another search is not affected');
  now += 31 * 60000;
  await S.findTrips(SEARCH, { member: true, refresh: true });
  assert.deepEqual(JSON.parse(ctx.calls.at(-1).failedRoutes), ['c>d'], 'price failure expired after 30 min');
  now += 6 * 3600000;
  await S.findTrips(SEARCH, { member: true, refresh: true });
  assert.equal(ctx.calls.at(-1).failedRoutes, undefined, 'nothing is excluded permanently');
});

test('an empty Shuffle retains the verified route, preserves cache and links to the previous page', async () => {
  const first = loadPool(false);
  const original = await first.S.findTrips(SEARCH, { member: false });
  first.S.rememberShuffleParent(SEARCH, false);
  const empty = { poolMode: true, poolRemaining: 6, tour: null, tours: [], noTrip: { title: 'No new result' },
    diagnostics: { verification: {} }, poolFailedRoutes: [{ route: 'lisbon-pt', retryAfterMs: 1800000 }] };
  const next = load({ responses: { 'best-balance': empty }, shared: first.context });
  const retained = await next.S.findTrips(SEARCH, { refresh: true });
  assert.equal(retained.keptPrevious, true);
  assert.equal(retained.trips[0].tour.routeId, original.trips[0].tour.routeId);
  assert.equal(next.calls.length, 1);
  assert.equal(next.calls[0].parentSid, first.S.pageSid);
  assert.equal(next.calls[0].shuffle, '1');
  assert.notEqual(next.calls[0].sid, first.S.pageSid);
  assert.equal(JSON.parse(next.calls[0].seenRoutes).length, 3);
  assert.equal(next.outcomes[0].outcome, 'empty');
  assert.equal(next.outcomes[0].keptPrevious, true);
  const revisit = load({ responses: { 'best-balance': empty }, shared: next.context });
  assert.equal((await revisit.S.findTrips(SEARCH)).trips.length, 3);
  assert.equal(revisit.calls.length, 0);
  assert.equal(revisit.outcomes[0].outcome, 'cache_hit');
  await revisit.S.findTrips(SEARCH, { force: true });
  assert.equal(revisit.calls.length, 1);
  assert.deepEqual(JSON.parse(revisit.calls[0].failedRoutes), ['lisbon-pt']);
});

test('empty results are retried and a Shuffle timeout records its outcome without launching a second request', async () => {
  const empty = { poolMode: true, tour: null, noTrip: { title: 'No trip' } };
  const t = load({ responses: { 'best-balance': empty } });
  await t.S.findTrips(SEARCH);
  await t.S.findTrips(SEARCH);
  assert.equal(t.calls.length, 2);
  assert.equal(t.outcomes[0].outcome, 'empty');
  const timeout = Object.assign(new Error('timed out'), { code: 'timeout' });
  const aborted = load({ responses: { 'best-balance': timeout } });
  await aborted.S.findTrips(SEARCH, { refresh: true });
  assert.equal(aborted.calls.length, 1);
  assert.equal(aborted.outcomes[0].outcome, 'timeout');
});

test('Shuffle ignores a repeated destination group even when the server reverses its order', async () => {
  const search = { ...SEARCH, origin: 'Vancouver (YVR)' };
  const first = loadPool(false);
  const original = await first.S.findTrips(search);
  const repeated = clone(original.trips[0].tour);
  repeated.cities.reverse();
  const next = load({ responses: { 'best-balance': { poolMode: true, poolRemaining: 0, tours: [repeated] } }, shared: first.context });
  const result = await next.S.findTrips(search, { refresh: true });
  assert.equal(result.keptPrevious, true);
  assert.equal(next.calls.length, 1);
  assert.deepEqual(clone(result.trips[0].tour.cities), clone(original.trips[0].tour.cities));
});

test('an unacknowledged browser timeout outcome retries independently of the planner', async () => {
  const items = new Map();
  const sessionStorage = { getItem: key => items.get(key), setItem: (key, value) => items.set(key, value) };
  const calls = [];
  const next = fetch => {
    const window = { GLOBEVOY_CONFIG: { enableLiveApi: true, apiBaseUrl: 'https://offline.test' } };
    vm.runInNewContext(fs.readFileSync('frontend/runtime/api-client.js', 'utf8'), { window, sessionStorage,
      fetch: async (url, options) => { calls.push({ url, options }); return fetch(); }, AbortController, setTimeout, clearTimeout });
    return window.GlobevoyApi;
  };
  const sid = 'anonymous-timeout-fixture';
  next(() => { throw Error('offline'); }).sendSearchOutcome({ action: 'search_outcome', outcome: 'timeout', sid });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(items.get('globevoy.analytics.search-outcomes.v1')).length, 1);
  next(() => ({ ok: true, headers: { get: () => 'recorded' } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(items.get('globevoy.analytics.search-outcomes.v1')).length, 0);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.url.endsWith('/api/trip-feedback')));
  assert.equal(JSON.parse(calls[1].options.body).sid, sid);
});

test('the quote reader rejects expired evidence even if the endpoint reports success', async () => {
  const { readVerifiedQuote } = require('../../frontend/runtime/api-client.js');
  const oldConfig = global.GLOBEVOY_CONFIG;
  global.GLOBEVOY_CONFIG = { apiBaseUrl: 'https://offline.test' };
  try {
    const tour = { ...FIX['best-balance'].tour, bookingEvidence: 'mock-token' };
    const check = expiresAt => readVerifiedQuote(tour,
      async () => ({ ok: true, json: async () => ({ ok: true, expiresAt, quote: tour }) }));
    assert.equal(await check(Date.now() - 1), null);
    assert.ok(await check(Date.now() + 60000));
  } finally {
    if (oldConfig === undefined) delete global.GLOBEVOY_CONFIG;
    else global.GLOBEVOY_CONFIG = oldConfig;
  }
});

// GV-REC-V2 hands-on fix: a browser opted in to V2 team testing never reuses the current engine's saved result or its
// failed routes; without the opt-in the saved keys are exactly as before.
test('V2 team opt-in: saved current-engine results and failed routes are kept apart', async () => {
  const first = loadPool(true);
  await first.S.findTrips(SEARCH, { member: true });
  first.context.sessionStorage.setItem('globevoy.results.failed.v1:' + JSON.stringify(SEARCH), JSON.stringify([{ route: 'a>b', until: Date.now() + 3600e3 }]));
  assert.ok(first.context.sessionStorage.getItem('globevoy.results.v3:' + JSON.stringify([SEARCH, true, first.S.viewer()])), 'untagged key bound to viewer');
  first.context.localStorage.setItem('globevoy.v2team', '1');
  const team = load({ responses: {}, shared: first.context });
  const api = poolApi(); team.context.window.GlobevoyApi.getGeneratedTour = async params => { team.calls.push(params); return clone(api(params)); };
  const r = await team.S.findTrips(SEARCH, { member: true });
  assert.equal(team.calls.length, 1, 'the API is asked, not the saved result');
  assert.equal(team.outcomes[0].outcome, 'results');
  assert.equal(team.calls[0].failedRoutes, undefined, "the current engine's failed routes are not sent");
  assert.ok(r.trips.length >= 1);
  assert.ok(first.context.sessionStorage.getItem('globevoy.results.v3:' + JSON.stringify([SEARCH, true, first.S.viewer(), 'v2team'])));
  first.context.localStorage.removeItem('globevoy.v2team');
  const back = load({ responses: {}, shared: first.context });
  await back.S.findTrips(SEARCH, { member: true });
  assert.equal(back.calls.length, 0); assert.equal(back.outcomes[0].outcome, 'cache_hit');
});

test('GV-PROD-018 repeated searches, Shuffle and refresh have identical access without extra retries',async()=>{
 for(const member of [false,true]){
  const {S,calls} = loadPool(member);
  for(let i=0;i<12;i++){
   const s={...SEARCH,origin:i%2?'Vancouver (YVR)':'Toronto (YYZ)',budget:2000+i*100,adults:i%3+1};
   const [a,b]=await Promise.all([S.findTrips(s,{member}),S.findTrips(s,{member})]);
   assert.equal(a.trips.length,3);assert.equal(b.at,a.at);
   assert.equal((await S.findTrips(s,{member,restore:a.at})).trips.length,3);
   await assert.rejects(S.findTrips(s,{member,restore:a.at-1}),/interrupted/);
   const shuffled=await S.findTrips(s,{member,refresh:true});
   assert.ok(shuffled.trips.length>=1);
   assert.equal(calls.length,2*(i+1));
  }
  assert.ok(calls.every(x=>x.poolShow==='3'));
 }
});
