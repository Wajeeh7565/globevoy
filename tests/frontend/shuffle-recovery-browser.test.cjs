'use strict';
// GV-AVAILABILITY-001 browser regression (offline, real page in Chromium, API mocked):
// Search Again, empty Shuffle recovery, cache behaviour and member recommendations.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { attachTourPresentation, currencyToUsdRate } = require('../../backend/services/domain/pricing/budget-presentation');
const { issue } = require('../../backend/services/domain/pricing/booking-evidence');

const SITE = 'https://offline.globevoy.test';
const SECRET = { BOOKING_EVIDENCE_SIGNING_KEY: 'offline-shuffle-fixture' };
const ROOT = path.resolve(process.env.GLOBEVOY_TEST_FRONTEND_ROOT || path.resolve(__dirname, '../../frontend'));
const origin = { cityId: 'toronto-ca', city: 'Toronto', airportCode: 'YYZ', country: 'Canada', latitude: 43.65, longitude: -79.38 };
const PLACES = [
  { cityId: 'mexico-city-mx', city: 'Mexico City', airportCode: 'MEX', country: 'Mexico', countryCode: 'MX', latitude: 19.43, longitude: -99.13 },
  { cityId: 'guatemala-city-gt', city: 'Guatemala City', airportCode: 'GUA', country: 'Guatemala', countryCode: 'GT', latitude: 14.63, longitude: -90.51 },
  { cityId: 'lima-pe', city: 'Lima', airportCode: 'LIM', country: 'Peru', countryCode: 'PE', latitude: -12.05, longitude: -77.04 },
  { cityId: 'bogota-co', city: 'Bogota', airportCode: 'BOG', country: 'Colombia', countryCode: 'CO', latitude: 4.71, longitude: -74.07 },
  { cityId: 'montreal-ca', city: 'Montreal', airportCode: 'YUL', country: 'Canada', countryCode: 'CA', latitude: 45.50, longitude: -73.57 },
  { cityId: 'boston-us', city: 'Boston', airportCode: 'BOS', country: 'United States', countryCode: 'US', latitude: 42.36, longitude: -71.06 }
];
const DATES = ['2027-05-01', '2027-05-06', '2027-05-09', '2027-05-12'];

function trip(places, id, role = 'best-balance', adults = 1) {
  const currency = 'CAD', comparable = currencyToUsdRate(currency), observedAt = new Date().toISOString(), fare = 170;
  const cities = places.map((node, i) => ({ ...node, nights: i ? 3 : 5, arrivalDate: DATES[i], departureDate: DATES[i + 1],
    hotel: { name: node.city + ' fixture hotel', nuiteeHotelId: 'h-' + id + i, livePriceVerified: true, estimatedStayUsd: Math.round(342 * comparable),
      checkIn: DATES[i], checkOut: DATES[i + 1], nuiteeLiveRate: { sourceType: 'LIVE', privateRoom: true, amount: 330, payAtHotelAmount: 12, currency,
        totalUsd: Math.round(342 * comparable), roomName: 'Double', checkin: DATES[i], checkout: DATES[i + 1], observedAt } } }));
  const nodes = [origin, ...cities, origin];
  const legs = nodes.slice(0, -1).map((from, i) => ({ from, to: nodes[i + 1], mode: 'flight', departureDate: DATES[i], liveFareVerified: true,
    estimatedTransportUsd: Math.round(fare * comparable), providerDateEvidence: { sourceType: 'LIVE', productionEligible: true, exactDateMatch: true,
      departureDate: DATES[i], providerPartyTotalAmount: fare, providerCurrency: currency, observedAt } }));
  const flightsUsd = legs.reduce((s, l) => s + l.estimatedTransportUsd, 0), hotelsUsd = cities.reduce((s, c) => s + c.hotel.estimatedStayUsd, 0);
  const tour = attachTourPresentation({ tourId: 'shuffle-' + id, title: cities.map(c => c.city).join(' + '), tourRole: role, fareMap: { arrivalDatesVerified: true },
    origin, legs, backendLegs: legs, cities, stops: cities, passengerPricing: { adults, children: 0, infants: 0, travellers: adults, rooms: 1, occupancies: [{ adults, children: [] }] },
    totalFlightEstimateUsd: flightsUsd, totalHotelEstimateUsd: hotelsUsd, estimatedTotalUsd: flightsUsd + hotelsUsd, totalBudgetUsd: 2000 * comparable,
    budget: { total: { amount: 2000, currency } }, itineraryDatePlan: { canonicalDepartureDate: DATES[0], canonicalReturnDate: DATES[places.length] } }, { budget: 2000, currency });
  tour.bookingEvidence = issue(tour, SECRET, Date.now());
  return tour;
}
const routeOf = t => t.stops.map(s => s.cityId).join('>');
function localFile(url) {
  if (process.env.GLOBEVOY_TEST_FRONTEND_ROOT) return path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  if (/^\/[^/]+\.html$/.test(url.pathname)) return path.join(ROOT, 'pages', url.pathname.slice(1));
  return path.join(ROOT, url.pathname.slice(1));
}
async function open(browser, { member = false, respond }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.addInitScript(() => sessionStorage.setItem('globevoy.search.started.v1', '1')); // a visitor who searched from the homepage form
  const calls = [], outcomes = [], errors = [];
  await context.addInitScript(isMember => { if (isMember) sessionStorage.setItem('globevoy.auth.session.705b-r3', JSON.stringify({
    version: 'GV-ACCOUNT-705B-R3', accessToken: 'offline-fixture', expiresAt: Date.now() + 3600000, user: { sub: 'fixture-user' } })); }, member);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== SITE) return route.abort();
    if (url.pathname === '/runtime/config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.GLOBEVOY_CONFIG={apiBaseUrl:"' + SITE + '",enableLiveApi:true};' });
    if (url.pathname === '/api/generated-tour') { const q = Object.fromEntries(url.searchParams); calls.push(q); return route.fulfill({ json: respond(q, calls.length) }); }
    if (url.pathname.startsWith('/api/analytics') || url.pathname.startsWith('/api/feedback') || url.pathname.startsWith('/api/trip-feedback')) {
      try { outcomes.push(route.request().postDataJSON()); } catch (_) {} return route.fulfill({ json: { ok: true } }); }
    if (url.pathname === '/api/booking-evidence') return route.fulfill({ json: { ok: false } });
    if (url.pathname.startsWith('/api/')) return route.abort();
    const file = localFile(url);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  return { context, page, calls, outcomes, errors };
}
const RESULTS = SITE + '/results.html?origin=Toronto%20%28YYZ%29&budget=2000&adults=1&currency=CAD';

test('Shuffle recovery, Search Again and cache in the real results page', { timeout: 120000 }, async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    await t.test('empty Shuffle keeps the previous verified trip and says so; failed routes are sent back', async () => {
      const first = trip(PLACES.slice(0, 2), 'a');
      const s = await open(browser, { respond: (q, n) => n === 1
        ? { ok: true, poolMode: true, tour: first, tours: [first], poolSize: 6, poolRemaining: 5, poolShownRoutes: [routeOf(first)],
            poolFailedRoutes: [{ route: 'phuket-th', scope: 'price', retryAfterMs: 1800000 }] }
        : { ok: true, poolMode: true, tour: null, tours: [], poolSize: 6, poolRemaining: 0, poolShownRoutes: [], reason: 'fare-map-live-total-exceeds-protected-budget', diagnostics: { verification: {} } } });
      try {
        await s.page.goto(RESULTS);
        await s.page.locator('#results').waitFor({ state: 'visible' });
        assert.match(await s.page.locator('#results').innerText(), /Mexico City/);
        await s.page.locator('a.show-more-trips').click();
        await s.page.waitForFunction(() => /No new verified alternative found/.test(document.querySelector('#options-note')?.innerText || ''));
        assert.match(await s.page.locator('#results').innerText(), /Mexico City/, 'previous trip still shown');
        assert.equal(s.calls.length, 2);
        assert.equal(s.calls[1].shuffle, '1');
        assert.deepEqual(JSON.parse(s.calls[1].seenRoutes), [routeOf(first)]);
        assert.deepEqual(JSON.parse(s.calls[1].failedRoutes), ['phuket-th']);
        assert.ok(s.calls[1].parentSid && s.calls[1].parentSid !== s.calls[1].sid, 'Shuffle links to the original search');
        assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
    for (const member of [false, true]) await t.test((member ? 'signed in' : 'guest') + ': reload, back and forward show the same trips without a new search', async () => {
      const ok = trip(PLACES.slice(0, 2), 'r'), s = await open(browser, { member, respond: () => ({ ok: true, poolMode: true, tour: ok, tours: [ok], poolSize: 1, poolRemaining: 0, poolShownRoutes: [routeOf(ok)] }) });
      const shown = async what => { await s.page.locator('#results').waitFor({ state: 'visible' }); await s.page.waitForTimeout(1000); assert.match(await s.page.locator('#results').innerText(), /Mexico City/); assert.equal(s.calls.length, 1, what); };
      try {
        await s.page.goto(SITE + '/index.html'); await s.page.goto(RESULTS); await shown('first'); await s.page.reload(); await shown('reload');
        await s.page.goBack(); await s.page.locator('#from').waitFor({ state: 'visible' }); await s.page.goForward(); await shown('back and forward'); assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
    await t.test('storage with room for the mark but not for the trips: a reload starts no search by itself', async () => {
      const ok = trip(PLACES.slice(0, 2), 'n'), s = await open(browser, { respond: () => ({ ok: true, poolMode: true, tour: ok, tours: [ok], poolSize: 1, poolRemaining: 0, poolShownRoutes: [routeOf(ok)] }) });
      try {
        await s.context.addInitScript(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (String(v).length > 500) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; });
        await s.page.goto(RESULTS); await s.page.locator('#results').waitFor({ state: 'visible' }); await s.page.reload(); await s.page.waitForTimeout(1500);
        assert.equal(s.calls.length, 1, await s.page.locator('#state').innerText()); assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
    await t.test('a verified result is cached; an empty one is not, and Search again asks the backend again', async () => {
      let empty = true; const ok = trip(PLACES.slice(2, 4), 'b');
      const s = await open(browser, { respond: () => empty
        ? { ok: true, poolMode: true, tour: null, tours: [], poolSize: 0, poolRemaining: 0, poolShownRoutes: [] }
        : { ok: true, poolMode: true, tour: ok, tours: [ok], poolSize: 1, poolRemaining: 0, poolShownRoutes: [routeOf(ok)] } });
      try {
        await s.page.goto(RESULTS);
        await s.page.waitForFunction(() => /No trip passed every live price check|No complete trip|No live trip/.test(document.body.innerText));
        assert.equal(s.calls.length, 1);
        empty = false;
        await s.page.getByRole('link', { name: /Search again/ }).click();
        await s.page.locator('#results').waitFor({ state: 'visible' });
        assert.equal(s.calls.length, 2, 'the empty answer was not reused');
        assert.match(await s.page.locator('#results').innerText(), /Lima/);
        await s.page.goto(RESULTS);
        await s.page.locator('#results').waitFor({ state: 'visible' });
        assert.equal(s.calls.length, 2, 'the verified answer is reused from the cache');
        assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
    await t.test('a member sees up to three verified recommendations in one request', async () => {
      const three = [trip(PLACES.slice(0, 2), 'm1', 'best-balance'), trip(PLACES.slice(2, 3), 'm2', 'lowest-cost'), trip(PLACES.slice(4, 6), 'm3', 'most-memorable')];
      const s = await open(browser, { member: true, respond: () => ({ ok: true, poolMode: true, tour: three[0], tours: three, poolSize: 3, poolRemaining: 0, poolShownRoutes: three.map(routeOf) }) });
      try {
        await s.page.goto(RESULTS);
        await s.page.locator('#results').waitFor({ state: 'visible' });
        assert.equal(s.calls.length, 1);
        assert.equal(s.calls[0].poolShow, '3');
        const tabs = await s.page.locator('[role="tab"]').count();
        assert.equal(tabs, 3, 'three recommendation tabs');
        assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
  } finally { await browser.close(); }
});
