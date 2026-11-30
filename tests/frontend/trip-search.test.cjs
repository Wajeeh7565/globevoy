'use strict';
// GV-WEB-2: the new homepage/results search logic (frontend/scripts/trip-search.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const FIX = JSON.parse(fs.readFileSync('tests/frontend/fixtures/generated-tour-sample.json', 'utf8'));
const clone = x => JSON.parse(JSON.stringify(x));

function load({ responses, member = false, search = '' } = {}) {
  const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  const calls = [];
  const window = {
    GlobevoyApi: {
      isConfigured: () => true,
      getGeneratedTour: async params => { calls.push(params); const r = responses[params.routeRole]; if (r instanceof Error) throw r; return clone(r); }
    }
  };
  const context = vm.createContext({ window, location: { search, pathname: '/results.html', hash: '' }, sessionStorage: store(), localStorage: store(), URLSearchParams, Date, JSON, Math, Number, String, Array, Object, Promise, Set });
  if (member) context.sessionStorage.setItem('globevoy.auth.session.705b-r3', JSON.stringify({ version: 'GV-ACCOUNT-705B-R3', accessToken: 't', user: { sub: 'u' }, expiresAt: Date.now() + 3600e3 }));
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), context);
  return { S: window.GlobevoyTripSearch, calls, context };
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

test('guests get one live trip from a single request', async () => {
  const { S, calls } = load({ responses: okResponses() });
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(calls.length, 1);
  assert.equal(r.trips.length, 1);
  assert.equal(r.trips[0].tour.routeId, FIX['best-balance'].tour.routeId);
  assert.ok(r.trips.every(t => S.isFullyLive(t.tour)));
});

test('a guest still sees a live trip when the main pick fails its live check (no flaky error page)', async () => {
  const responses = okResponses();
  responses['best-balance'] = clone(FIX['best-balance']);
  responses['best-balance'].tour.cities[0].hotel.livePriceVerified = false; // main pick not live
  responses['best-balance'].tours = [responses['best-balance'].tour, FIX['most-memorable'].tour];
  const { S } = load({ responses });
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(r.trips.length, 1);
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

test('pool API: a guest asks for one trip', async () => {
  const { S, calls } = loadPool(false);
  const r = await S.findTrips(SEARCH, { member: false });
  assert.equal(calls[0].poolShow, '1');
  assert.equal(r.trips.length, 1);
});

test('pool API: "Show other trips" skips trips already shown, then starts over when the pool is used up', async () => {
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
  assert.ok(third.trips.length >= 1, 'rotation starts over instead of showing nothing');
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

// GV-AVAILABILITY-001: an empty Shuffle keeps the previous verified trips (while valid), is never
// cached over them, links to the search it came from, and "Search again" always asks again.
test('Shuffle with no new verified alternative keeps the previous trips and never caches the empty answer', async () => {
  const ctx = loadPool(false), api = poolApi();
  let empty = false;
  ctx.context.window.GlobevoyApi.getGeneratedTour = async params => { ctx.calls.push(params);
    return empty ? { poolMode: true, poolSize: 5, poolRemaining: 2, poolShownRoutes: [], tour: null, tours: [], noNewAlternative: true,
      noTrip: null, diagnostics: { verification: {} } } : clone(api(params)); };
  const sent = []; ctx.context.window.GlobevoyApi.sendTripFeedback = p => sent.push(p);
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), ctx.context);
  const S = ctx.context.window.GlobevoyTripSearch;
  const first = await S.findTrips(SEARCH, { member: false });
  assert.equal(first.trips.length, 1);
  S.markParent();
  empty = true;
  const shuffled = await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(shuffled.previousKept, true);
  assert.equal(shuffled.noNewAlternative, true);
  assert.equal(shuffled.trips[0].tour.routeId, first.trips[0].tour.routeId, 'previous trip still shown');
  assert.equal(ctx.calls[1].parentSid, S.pageSid, 'Shuffle links to the search it came from');
  assert.ok(sent.some(p => p.action === 'search_outcome' && p.outcome === 'previous-kept'));
  // The cached good result is unchanged: a plain reload reuses it (cache hit, reported).
  const again = await S.findTrips(SEARCH, { member: false });
  assert.equal(again.trips[0].tour.routeId, first.trips[0].tour.routeId);
  assert.equal(ctx.calls.length, 2);
  assert.ok(sent.some(p => p.action === 'search_outcome' && p.outcome === 'cache-hit'));
});

test('an empty first search is not cached, so "Search again" asks the backend again', async () => {
  const ctx = load({ responses: {} });
  ctx.context.window.GlobevoyApi.getGeneratedTour = async params => { ctx.calls.push(params);
    return { poolMode: true, poolSize: 0, poolRemaining: 0, poolShownRoutes: [], tour: null, tours: [], noTrip: { title: 'none' } }; };
  const S = ctx.context.window.GlobevoyTripSearch;
  const a1 = await S.findTrips(SEARCH, { member: false });
  assert.equal(a1.trips.length, 0);
  await S.findTrips(SEARCH, { member: false });
  assert.equal(ctx.calls.length, 2, 'empty answer was not reused');
});
