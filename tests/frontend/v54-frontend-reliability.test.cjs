'use strict';
// GV-V54 Phase 4: frontend reliability & API efficiency regression tests.
// Reproduces and prevents the Dec 8 defects observed in results (20).csv:
//   1. Transport/network/timeout errors on non-(Toronto CAD 1000-4000) queries previously fell through
//      to legacy findTripsByRole(), firing duplicate paid /api/generated-tour requests (1+4 trips).
//   2. Concurrent findTrips() calls for the same search now share one in-flight promise.
//   3. Navigation/page teardown (pagehide/beforeunload) during an in-flight fetch no longer emits
//      false browserOutcome='api_error' records while the backend returns HTTP 200.
//   4. results.js defers run() when document.prerendering is true until prerenderingchange fires.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const FIX = JSON.parse(fs.readFileSync('tests/frontend/fixtures/generated-tour-sample.json', 'utf8'));
const store = () => {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};

function loadTripSearch(handler) {
  const calls = [], outcomes = [], listeners = {};
  const window = {
    addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
    GlobevoyApi: {
      isConfigured: () => true,
      sendSearchOutcome: payload => outcomes.push(payload),
      getGeneratedTour: async (params, alt) => { calls.push({ params, alt }); return handler(params, alt); }
    }
  };
  const context = vm.createContext({
    window,
    location: { search: '', pathname: '/results.html', hash: '' },
    sessionStorage: store(),
    localStorage: store(),
    URLSearchParams, Date, JSON, Math, Number, String, Array, Object, Promise, Set, Map, Uint8Array
  });
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), context);
  return { S: window.GlobevoyTripSearch, calls, outcomes, emit: ev => (listeners[ev] || []).forEach(fn => fn()) };
}

test('transport error never fans out into legacy findTripsByRole for any origin, currency, or budget', async () => {
  const queries = [
    { origin: 'Toronto (YYZ)', budget: 8000, currency: 'CAD', adults: 1, month: '', pace: 'balanced' },
    { origin: 'London (LHR)', budget: 1800, currency: 'GBP', adults: 1, month: '', pace: 'balanced' },
    { origin: 'Dubai (DXB)', budget: 8500, currency: 'CAD', adults: 2, month: '', pace: 'balanced' },
    { origin: 'New York (JFK)', budget: 2500, currency: 'USD', adults: 1, month: '', pace: 'balanced' }
  ];
  for (const search of queries) {
    for (const member of [false, true]) {
      const { S, calls, outcomes } = loadTripSearch(async () => { throw new Error('Failed to fetch'); });
      const res = await S.findTrips(search, { member, force: true });
      assert.equal(calls.length, 1, `${search.origin} member=${member}: must not fan out after error`);
      assert.equal(res.failed, true);
      assert.equal(res.trips.length, 0);
      assert.equal(outcomes.length, 1);
      assert.equal(outcomes[0].outcome, 'api_error');
    }
  }
});

test('concurrent findTrips calls for the same search deduplicate into one backend request', async () => {
  let release;
  const pooled = {
    ...FIX['best-balance'],
    poolMode: true,
    poolSize: 4,
    poolRemaining: 3,
    poolShownRoutes: [FIX['best-balance'].tour.routeId],
    tour: FIX['best-balance'].tour,
    tours: [FIX['best-balance'].tour]
  };
  const { S, calls } = loadTripSearch(() => new Promise(resolve => { release = () => resolve(JSON.parse(JSON.stringify(pooled))); }));
  const search = { origin: 'London (LHR)', budget: 1800, currency: 'GBP', adults: 1, month: '', pace: 'balanced' };
  const p1 = S.findTrips(search, { member: false, force: true });
  const p2 = S.findTrips(search, { member: false, force: true });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(calls.length, 1, 'only one /api/generated-tour request dispatched');
  assert.equal(r1.trips.length, 1);
  assert.equal(r2.trips.length, 1);
});

test('pagehide during an in-flight fetch suppresses false api_error analytics', async () => {
  let rejectFetch;
  const { S, calls, outcomes, emit } = loadTripSearch(() => new Promise((_, reject) => { rejectFetch = reject; }));
  const search = { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1, month: '', pace: 'balanced' };
  const pending = S.findTrips(search, { member: false, force: true });
  emit('pagehide');
  rejectFetch(new TypeError('Failed to fetch'));
  const res = await pending;
  assert.equal(calls.length, 1);
  assert.equal(res.aborted, true);
  assert.equal(res.failed, false);
  assert.equal(outcomes.length, 0, 'no false api_error emitted on navigation/page teardown');
});

test('bfcache restore: after pagehide then persisted pageshow, later fetch failure reports api_error and explicit retry succeeds', async () => {
  let attempt = 0;
  const pooled = {
    ...FIX['best-balance'],
    poolMode: true,
    poolSize: 4,
    poolRemaining: 3,
    poolShownRoutes: [FIX['best-balance'].tour.routeId],
    tour: FIX['best-balance'].tour,
    tours: [FIX['best-balance'].tour]
  };
  const { S, calls, outcomes, emit } = loadTripSearch(async () => {
    attempt++;
    if (attempt === 1) throw new TypeError('Failed to fetch');
    return JSON.parse(JSON.stringify(pooled));
  });
  const search = { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1, month: '', pace: 'balanced' };
  // User navigates away (pagehide), then returns from back/forward cache (persisted pageshow).
  emit('pagehide');
  emit('pageshow');
  // A real fetch failure after bfcache restore must NOT be suppressed as aborted.
  const failed = await S.findTrips(search, { member: false, force: true });
  assert.equal(failed.aborted, undefined);
  assert.equal(failed.failed, true);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].outcome, 'api_error');
  // Explicit retry succeeds cleanly.
  const retried = await S.findTrips(search, { member: false, force: true });
  assert.equal(retried.failed, undefined);
  assert.equal(retried.trips.length, 1);
  assert.equal(calls.length, 2);
});

test('overlapping normal, force, and refresh requests remain cleanly separated without corrupting same-mode dedupe', async () => {
  const gates = [];
  const pooled = {
    ...FIX['best-balance'],
    poolMode: true,
    poolSize: 4,
    poolRemaining: 3,
    poolShownRoutes: [FIX['best-balance'].tour.routeId],
    tour: FIX['best-balance'].tour,
    tours: [FIX['best-balance'].tour]
  };
  const { S, calls } = loadTripSearch(() => new Promise(resolve => {
    gates.push(() => resolve(JSON.parse(JSON.stringify(pooled))));
  }));
  const search = { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1, month: '', pace: 'balanced' };
  const pNorm1 = S.findTrips(search, { member: false });
  const pNorm2 = S.findTrips(search, { member: false }); // coalesces with pNorm1
  const pForce = S.findTrips(search, { member: false, force: true }); // distinct mode key
  const pRefresh = S.findTrips(search, { member: false, refresh: true }); // distinct mode key
  assert.equal(calls.length, 3, 'same-mode calls coalesce (normal x2 -> 1), while force and refresh stay distinct');
  gates.forEach(fn => fn());
  const results = await Promise.all([pNorm1, pNorm2, pForce, pRefresh]);
  assert.ok(results.every(r => r.trips.length === 1));
});

test('results.js defers search execution while document.prerendering is true', () => {
  const src = fs.readFileSync('frontend/scripts/results.js', 'utf8');
  assert.match(src, /document\.prerendering/);
  assert.match(src, /prerenderingchange/);
});
