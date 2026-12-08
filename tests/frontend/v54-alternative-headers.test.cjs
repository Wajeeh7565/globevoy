'use strict';
// PR #300 review (C4): the verified-alternative headers (X-GV-Alternative-Session/-Token) are custom headers, so every
// request that carries them needs a CORS preflight and a backend that allows them. The page sends them only on a
// Shuffle that has a stored token; a first search and a Shuffle without a token send none.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const FIX = JSON.parse(fs.readFileSync('tests/frontend/fixtures/generated-tour-sample.json', 'utf8'));
const SEARCH = { origin: 'Lisbon (LIS)', budget: 3000, currency: 'EUR', adults: 1, month: '', pace: 'balanced' };
const store = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };

function loadTripSearch(answers) {
  const calls = [];
  const window = {
    GLOBEVOY_CONFIG: { verifiedAlternatives: true },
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

test('trip search: alternative headers only on a Shuffle with a stored token', async () => {
  const tokenA = 'a'.repeat(32), tokenB = 'b'.repeat(32);
  const second = { ...FIX['most-memorable'].tour, routeId: 'second' }, third = { ...FIX['lowest-cost'].tour, routeId: 'third' };
  const { S, calls } = loadTripSearch([pooled(FIX['best-balance'].tour), pooled(second, { verifiedAlternativeToken: tokenA }),
    pooled(third, { verifiedAlternativeToken: tokenB }), pooled(FIX['best-balance'].tour)]);
  await S.findTrips(SEARCH, { member: false, force: true });
  assert.equal(calls[0].alternative, undefined, 'first search: no alternative headers');
  await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(calls[1].alternative, undefined, 'Shuffle without a stored token: no alternative headers');
  await S.findTrips(SEARCH, { member: false, refresh: true });
  assert.equal(calls[2].alternative?.token, tokenA, 'Shuffle with the stored token sends it');
  assert.match(String(calls[2].alternative?.session), /^[0-9a-f]{36}$/);
  await S.findTrips(SEARCH, { member: false, force: true });
  assert.equal(calls[3].alternative, undefined, 'a new search (not a Shuffle) sends none, even with a token stored');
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

test('api client: the session header is never sent without a token', async () => {
  const { api, requests } = loadApiClient();
  await api.getGeneratedTour({ origin: 'Lisbon' }, { session: 'f'.repeat(36) });
  await api.getGeneratedTour({ origin: 'Lisbon' }, { session: 'f'.repeat(36), token: 'c'.repeat(32) });
  await api.getGeneratedTour({ origin: 'Lisbon' });
  const custom = r => Object.keys(r.headers).filter(k => /^x-gv-alternative/i.test(k)).sort();
  assert.deepEqual(custom(requests[0]), []);
  assert.deepEqual(custom(requests[1]), ['X-GV-Alternative-Session', 'X-GV-Alternative-Token']);
  assert.deepEqual(custom(requests[2]), []);
});
