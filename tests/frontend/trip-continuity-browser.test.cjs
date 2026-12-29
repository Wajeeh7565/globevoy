'use strict';
// GV-BOOK-CONTINUITY-001 (offline, real pages in Chromium, suppliers mocked): the trip a visitor chose is the
// trip they see on the trip page and on the booking page, also when browser storage is full, blocked or fills
// up half way. When it cannot be found the page says so; it never shows another trip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('../../web/node_modules/playwright');
const { createPreview } = require('./white-label-preview.cjs');
const { portfolioFixture, verifyFixtureQuote } = require('./portfolio-fixture.cjs');
const sample = require('./fixtures/generated-tour-sample.json');

const AUTH = 'globevoy.auth.session.705b-r3';
const RESULTS = '/results.html?origin=Toronto%20%28YYZ%29&budget=2600&adults=1&currency=CAD';
const DESKTOP = { width: 1280, height: 900 }, MOBILE = { width: 390, height: 844 };
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH }); });
test.after(async () => { await browser?.close(); });

// Each kind of answer the results page can receive: which card is trip A, which is trip B, and what only that trip shows.
const KINDS = {
  plain: { a: 0, b: 1, onlyA: 'Seville', onlyB: 'Mexico City' },
  guest: { a: 0, b: 2, onlyA: 'C$1,450.17', onlyB: 'C$1,630.62' },
  member: { a: 0, b: 2, onlyA: 'C$1,450.17', onlyB: 'C$1,630.62' }
};
const session = sub => JSON.stringify({ version: 'GV-ACCOUNT-705B-R3', accessToken: 'offline', expiresAt: Date.now() + 3600000, verifiedAt: Date.now(), user: { sub } });

const full = auth => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k !== auth) throw new DOMException('full', 'QuotaExceededError'); set.call(this, k, v); }; };
const block = names => { for (const k of names) Object.defineProperty(window, k, { get() { throw new DOMException('denied', 'SecurityError'); } }); };
const STORAGE = {
  normal: {},
  full: { start: [full, AUTH] },
  blocked: { start: [block, ['localStorage', 'sessionStorage']] },
  'local storage blocked': { start: [block, ['localStorage']] },
  'fills up between two trips': { later: [full, AUTH] }
};

async function open(t, kind, storage, viewport = DESKTOP) {
  const preview = createPreview(), site = await preview.listen(0);
  const ctx = await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
  ctx.setDefaultTimeout(10000);
  t.after(async () => { await ctx.close(); preview.server.closeAllConnections(); preview.server.close(); });
  const calls = [];
  let answer;
  if (kind !== 'plain') {
    answer = portfolioFixture(['best-balance', 'lowest-cost', 'most-memorable'].map(k => structuredClone(sample[k].tour)));
    if (kind === 'guest') { answer.publicV2 = { audience: 'guest', portfolio: true }; }
  }
  await ctx.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== site) return route.abort();
    if (url.pathname.startsWith('/api/')) calls.push(url.pathname);
    if (answer && url.pathname === '/api/generated-tour') return route.fulfill({ json: answer });
    if (answer && url.pathname === '/api/booking-evidence') { const quote = verifyFixtureQuote(req.postDataJSON().token); return route.fulfill({ json: { ok: !!quote, ...quote } }); }
    return route.continue();
  });
  if (kind === 'member') await ctx.addInitScript(([key, value]) => { try { if (!sessionStorage.getItem('signed-out') && !sessionStorage.getItem(key)) sessionStorage.setItem(key, value); } catch {} }, [AUTH, session('member-1')]);
  if (storage?.start) await ctx.addInitScript(...storage.start);
  const page = await ctx.newPage(), k = KINDS[kind];
  const choose = async card => {
    const ready = page.locator('#state-primary:visible, #book:visible').first();
    await ready.waitFor();
    if (await page.locator('#state-primary').isVisible()) await page.locator('#state-primary').click();
    await page.locator('#option-' + card).click();
  };
  const book = async () => { await page.locator('#book').click(); await page.waitForURL('**/multi-city-trip.html?*'); };
  const shows = async (want, where) => {
    await page.locator('#gv-mtd-app:visible, #gv-mtd-error:visible, #gv-booking-v2 .gvb2-total:visible, #gv-booking-error:visible').first().waitFor().catch(() => {});
    const text = await page.locator('main').first().innerText();
    const other = want === k.onlyB ? k.onlyA : k.onlyB;
    assert.equal(text.includes(other), false, where + ' shows the other trip');
    assert.ok(text.includes(want), where + ' does not show the chosen trip: ' + text.replace(/\s+/g, ' ').slice(0, 160));
  };
  return { ctx, page, site, calls, k, choose, book, shows };
}

async function journey(t, kind, mode, viewport) {
  const { ctx, page, site, calls, k, choose, book, shows } = await open(t, kind, STORAGE[mode], viewport);
  await page.goto(site + RESULTS);
  await choose(k.a); await book(); await shows(k.onlyA, 'trip page A');
  if (STORAGE[mode].later) await ctx.addInitScript(...STORAGE[mode].later);
  await page.goto(site + RESULTS);
  await choose(k.b); await book(); await shows(k.onlyB, 'trip page B');
  await page.reload(); await shows(k.onlyB, 'trip page B after reload');
  await page.locator('#gv-mtd-booking').click(); await page.waitForURL('**/booking.html?*');
  await shows(k.onlyB, 'booking page B');
  await page.reload(); await shows(k.onlyB, 'booking page B after reload');
  await page.locator('#gv-booking-back').click(); await page.waitForURL('**/multi-city-trip.html?*');
  await shows(k.onlyB, 'trip page B from the booking page');
  await page.goBack(); await page.waitForURL('**/booking.html?*'); await shows(k.onlyB, 'booking page B after Back');
  assert.equal(calls.filter(c => c === '/api/generated-tour').length <= 2, true, 'no extra search');
  assert.equal(calls.some(c => /control/.test(c)), false, 'the trip was carried, not restored through the suppliers');
  // The trip never travels in the address, and is not left behind for a partner page.
  assert.equal(/bookingEvidence|nuitee/i.test(page.url()), false);
  assert.equal(await page.evaluate(() => window.name), '');
}
for (const kind of Object.keys(KINDS)) for (const [i, mode] of Object.keys(STORAGE).entries()) {
  if (kind === 'member' && mode === 'blocked') continue; // the sign-in itself needs session storage
  const viewport = (i + kind.length) % 2 ? MOBILE : DESKTOP;
  test(`${kind} trip, storage ${mode}, ${viewport === MOBILE ? 'mobile' : 'desktop'}`, { timeout: 60000 }, t => journey(t, kind, mode, viewport));
}

test('going Back and pressing the same trip again opens it, storage blocked', { timeout: 60000 }, async t => {
  const { page, site, k, choose, book, shows } = await open(t, 'plain', STORAGE.blocked);
  await page.goto(site + RESULTS);
  await choose(k.b); await book(); await shows(k.onlyB, 'trip page');
  await page.goBack(); await page.waitForURL('**/results.html?*');
  await choose(k.b); await book(); await shows(k.onlyB, 'trip page again');
});

test('the keyboard opens the trip and the booking page, storage full', { timeout: 60000 }, async t => {
  const { page, site, k, choose, shows } = await open(t, 'guest', STORAGE.full);
  await page.goto(site + RESULTS);
  await choose(k.b);
  await page.locator('#book').focus(); await page.keyboard.press('Enter'); await page.waitForURL('**/multi-city-trip.html?*');
  await shows(k.onlyB, 'trip page');
  await page.locator('#gv-mtd-booking').focus(); await page.keyboard.press('Enter'); await page.waitForURL('**/booking.html?*');
  await shows(k.onlyB, 'booking page');
});

test('an address whose trip is gone says so and never shows the trip in this tab', { timeout: 60000 }, async t => {
  const { page, site, k, choose, book } = await open(t, 'plain', STORAGE.normal);
  await page.goto(site + RESULTS);
  await choose(k.b); await book();
  const other = new URL(page.url());
  other.searchParams.set('snapshot', 'gv2-unknown'); other.searchParams.set('variant', 'gv2-unknown'); other.searchParams.delete('savedStops');
  await page.goto(other.href);
  await page.locator('#gv-mtd-error:visible').waitFor();
  other.pathname = '/booking.html'; other.searchParams.set('multi', 'true');
  await page.goto(other.href); await page.waitForTimeout(600);
  assert.equal((await page.locator('main').first().innerText()).includes(k.onlyB), false);
});

test('booking a trip saved in the account opens that trip, not the last card looked at', { timeout: 60000 }, async t => {
  const { page, site, k, choose } = await open(t, 'plain', STORAGE.normal);
  await page.goto(site + RESULTS);
  await choose(k.a);
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('globevoy.multi.selected.v1')));
  await choose(k.b); // trip B is now waiting in this tab
  await page.evaluate(tour => {
    const tripId = 'saved-trip-1';
    sessionStorage.setItem('gv.account.booking.handoff.706a.' + tripId, JSON.stringify({ version: 'GV-BOOK-706A', tripId, kind: 'multi',
      createdAt: Date.now() - 1000, expiresAt: Date.now() + 60000, tour: { ...tour, savedAccountContext706A: { tripId, capturedAt: new Date().toISOString() } } }));
  }, saved);
  for (const step of ['open', 'reload']) {
    if (step === 'open') await page.goto(site + '/booking.html?accountTrip=saved-trip-1&accountSnapshot=1&multi=true'); else await page.reload();
    await page.waitForFunction(() => window.GlobevoyBooking673FR1?.tour);
    assert.deepEqual(await page.evaluate(() => GlobevoyBooking673FR1.tour.cities.map(c => c.city)), ['Lisbon', 'Seville', 'Marrakech'], step);
  }
});

test('a member trip carried in the tab is not shown after signing out or to another account', { timeout: 60000 }, async t => {
  const { page, site, k, choose, book, shows } = await open(t, 'member', STORAGE.full);
  await page.goto(site + RESULTS);
  await choose(k.b); await book(); await shows(k.onlyB, 'trip page');
  for (const next of [null, session('member-2')]) {
    await page.evaluate(([key, value]) => { sessionStorage.removeItem(key); if (value) sessionStorage.setItem(key, value); }, [AUTH, next]);
    const text = await page.evaluate(async () => !!(await GlobevoyTripHandoff.load()));
    assert.equal(text, false);
  }
});
