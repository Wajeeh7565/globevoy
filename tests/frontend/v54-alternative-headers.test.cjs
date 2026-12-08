'use strict';
// V54 RC: verified-alternative headers require an anonymous browser session (no login/registration).
// While config verifiedAlternatives is false (default), zero X-GV-Alternative-* headers are sent (no extra CORS preflight).
// Once enabled (after backend CORS deploy), guest searches send X-GV-Alternative-Session so the backend can bind any
// spare token to that session, and Shuffles with a stored token send both headers while consuming the stored token immediately.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const FIX = JSON.parse(fs.readFileSync('tests/frontend/fixtures/generated-tour-sample.json', 'utf8'));
const SEARCH = { origin: 'Lisbon (LIS)', budget: 3000, currency: 'EUR', adults: 1, month: '', pace: 'balanced' };
const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

function loadTripSearch(answers, enabled = true) {
  const calls = [];
  const window = {
    GLOBEVOY_CONFIG: { verifiedAlternatives: enabled },
    crypto: { getRandomValues: a => a.fill(7) },
    GlobevoyApi: { isConfigured: () => true, sendSearchOutcome() {},
      getGeneratedTour: async (params, alternative) => { calls.push({ params, alternative }); return JSON.parse(JSON.stringify(answers.shift())); } }
  };
  const context = vm.createContext({ window, location: { search: '', pathname: '/results.html', hash: '' }, sessionStorage: store(), localStorage: store(),
    URLSearchParams, Date, JSON, Math, Number, String, Array, Object, Promise, Set, Uint8Array });
  vm.runInContext(fs.readFileSync('frontend/scripts/trip-search.js', 'utf8'), context);
  return { S: window.GlobevoyTripSearch, calls };
}
const pooled = (tour, extra = {}) => ({ ...FIX['best-balance'], tour, tours: [tour], poolMode: true, poolShownRoutes: [String(tour.routeId)], ...extra });

test('trip search: sends zero alternative headers while config verifiedAlternatives is off', async () => {
  const { S, calls } = loadTripSearch([pooled(FIX['best-balance'].tour, { verifiedAlternativeToken: 'a'.repeat(32) }), pooled(FIX['most-memorable'].tour)], false);
  await S.findTrips(SEARCH, { member: false, force: true });
  await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(calls[0].alternative, undefined);
  assert.equal(calls[1].alternative, undefined);
});

test('trip search: sends anonymous session on guest search and consumes single-use token on Shuffle', async () => {
  const tokenA = 'a'.repeat(32), tokenB = 'b'.repeat(32);
  const second = { ...FIX['most-memorable'].tour, routeId: 'second' }, third = { ...FIX['lowest-cost'].tour, routeId: 'third' };
  const { S, calls } = loadTripSearch([
    pooled(FIX['best-balance'].tour, { verifiedAlternativeToken: tokenA }),
    pooled(second, { verifiedAlternativeToken: tokenB }),
    pooled(third),
    pooled(FIX['best-balance'].tour)
  ], true);
  await S.findTrips(SEARCH, { member: false, force: true });
  assert.match(String(calls[0].alternative?.session), /^[0-9a-f]{36}$/, 'first guest search sends anonymous session');
  assert.equal(calls[0].alternative?.token, undefined, 'first search sends no token');
  const sess = calls[0].alternative.session;
  await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(calls[1].alternative?.session, sess, 'Shuffle reuses same anonymous session');
  assert.equal(calls[1].alternative?.token, tokenA, 'Shuffle sends stored single-use token');
  await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(calls[2].alternative?.session, sess);
  assert.equal(calls[2].alternative?.token, tokenB, 'next Shuffle uses rotated token');
  await S.findTrips(SEARCH, { member: false, force: true });
  assert.equal(calls[3].alternative?.session, sess, 'new search keeps anonymous session');
  assert.equal(calls[3].alternative?.token, undefined, 'new search sends no token');
});

function loadApiClient() {
  const requests = [];
  const window = { GLOBEVOY_CONFIG: { enableLiveApi: true, apiBaseUrl: 'https://api.invalid' }, setTimeout, clearTimeout,
    location: { search: '' }, localStorage: store(), sessionStorage: store() };
  const fetch = async (url, init) => { requests.push({ url, headers: init.headers }); return { ok: true, status: 200, text: async () => '{"ok":true}' }; };
  const context = vm.createContext({ window, fetch, URL, URLSearchParams, AbortController, JSON, Number, String, Object, Array, Boolean, Date, Promise, Error });
  vm.runInContext(fs.readFileSync('frontend/runtime/api-client.js', 'utf8'), context);
  return { api: window.GlobevoyApi, requests };
}

test('api client: sends session alone when provided, session+token together, never token without session', async () => {
  const { api, requests } = loadApiClient();
  await api.getGeneratedTour({ origin: 'Lisbon' }, { session: 'f'.repeat(36) });
  await api.getGeneratedTour({ origin: 'Lisbon' }, { session: 'f'.repeat(36), token: 'c'.repeat(32) });
  await api.getGeneratedTour({ origin: 'Lisbon' }, { token: 'c'.repeat(32) });
  await api.getGeneratedTour({ origin: 'Lisbon' });
  const custom = r => Object.keys(r.headers).filter(k => /^x-gv-alternative/i.test(k)).sort();
  assert.deepEqual(custom(requests[0]), ['X-GV-Alternative-Session']);
  assert.deepEqual(custom(requests[1]), ['X-GV-Alternative-Session', 'X-GV-Alternative-Token']);
  assert.deepEqual(custom(requests[2]), [], 'never sends token without session');
  assert.deepEqual(custom(requests[3]), []);
});
