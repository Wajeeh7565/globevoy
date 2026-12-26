'use strict';
// GV-ONE-SEARCH-001 (offline, real pages in Chromium, API mocked): one visit is one paid search.
//   - A results address opened outside the visitor's own tab (Google-Read-Aloud, link scanner, preview) asks for nothing.
//   - The visitor's own search from the homepage starts by itself, once.
//   - A search that finds nothing asks once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');

const SITE = 'https://offline.globevoy.test';
const ROOT = path.resolve(process.env.GLOBEVOY_TEST_FRONTEND_ROOT || path.resolve(__dirname, '../../frontend'));
const NOTHING_FITS = { ok: true, tour: null, tours: [], reason: 'fare-map-no-route',
  noTrip: { title: 'Your budget is a little tight from New York', message: 'Trips start higher.', suggestedBudget: 4600, currency: 'CAD' } };
function localFile(url) {
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (process.env.GLOBEVOY_TEST_FRONTEND_ROOT) return path.join(ROOT, name);
  return /^[^/]+\.html$/.test(name) ? path.join(ROOT, 'pages', name) : path.join(ROOT, name);
}
async function open(browser, { phone = false, init, userAgent } = {}) {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block', userAgent });
  const searches = [], paid = [], errors = [];
  if (init) await context.addInitScript(init);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== SITE) return route.abort();
    if (url.pathname === '/runtime/config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.GLOBEVOY_CONFIG={apiBaseUrl:"' + SITE + '",enableLiveApi:true};' });
    if (url.pathname === '/api/generated-tour') { searches.push(Object.fromEntries(url.searchParams)); return route.fulfill({ json: NOTHING_FITS }); }
    if (/^\/api\/(explore|flight|hotel|generated)/.test(url.pathname)) paid.push(url.pathname);
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true } });
    const file = localFile(url);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  return { context, page, searches, paid, errors };
}
const settle = page => page.waitForTimeout(1500); // long enough for a second request to show up
async function searchFromHome(s, tap) {
  await s.page.goto(SITE + '/index.html');
  await s.page.locator('#from').fill('New York');
  await s.page.locator('#from-list li[data-i]').filter({ hasText: 'New York' }).first().click();
  await s.page.locator('#budget').fill('3500');
  await s.page.locator('#search .primary')[tap ? 'tap' : 'click']();
  await s.page.waitForURL(/results\.html\?/);
  await s.page.locator('#state').waitFor({ state: 'visible' });
}

test('one visit is one search', { timeout: 120000 }, async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    for (const phone of [true, false]) await t.test((phone ? 'phone' : 'computer') + ': a search from the homepage runs by itself, once, also when nothing is found', async () => {
      const s = await open(browser, { phone });
      try {
        await searchFromHome(s, phone); await settle(s.page);
        assert.match(await s.page.locator('#state').innerText(), /budget is a little tight/i);
        assert.equal(s.searches.length, 1);
        await s.page.locator('#state-primary').click(); // "Search with C$4,600"
        await s.page.waitForURL(/budget=4600/); await s.page.locator('#state').waitFor({ state: 'visible' }); await settle(s.page);
        assert.equal(s.searches.length, 2, 'the suggested budget searches by itself, once');
        assert.deepEqual(s.errors, []);
      } finally { await s.context.close(); }
    });
    await t.test('a copy of that address in another browser asks for nothing; a person there needs one tap', async () => {
      const visitor = await open(browser, { phone: true });
      try {
        await searchFromHome(visitor, true);
        const copy = await open(browser, { phone: true, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 (compatible; Google-Read-Aloud; +https://support.google.com/webmasters/answer/1061943)' });
        try {
          await copy.page.goto(visitor.page.url());
          await copy.page.locator('#state').waitFor({ state: 'visible' }); await settle(copy.page);
          assert.equal(copy.searches.length, 0, 'opening the address is free');
          assert.deepEqual(copy.paid, []);
          const text = await copy.page.locator('#state').innerText();
          assert.match(text, /New York/); assert.match(text, /3,500/); assert.match(text, /1 traveller/);
          await copy.page.locator('#state-primary').tap();
          await copy.page.waitForFunction(() => /budget is a little tight/i.test(document.querySelector('#state').innerText)); await settle(copy.page);
          assert.equal(copy.searches.length, 1);
          assert.equal(copy.searches[0].budget, '3500');
          await copy.page.locator('#state-primary').tap();
          await copy.page.waitForURL(/budget=4600/); await copy.page.waitForFunction(() => /budget is a little tight/i.test(document.querySelector('#state').innerText)); await settle(copy.page);
          assert.equal(copy.searches.length, 2, 'after that the tab works as usual');
          assert.deepEqual(copy.errors, []);
        } finally { await copy.context.close(); }
      } finally { await visitor.context.close(); }
    });
    await t.test('a browser that blocks storage still gets its search with one tap', async () => {
      const s = await open(browser, { init: () => { Storage.prototype.setItem = () => { throw new Error('blocked'); }; Storage.prototype.getItem = () => null; } });
      try {
        await s.page.goto(SITE + '/results.html?origin=New%20York%20%28JFK%29&budget=3500&adults=1&currency=CAD');
        await s.page.locator('#state').waitFor({ state: 'visible' });
        assert.equal(s.searches.length, 0);
        await s.page.locator('#state-primary').click();
        await s.page.waitForFunction(() => /budget is a little tight/i.test(document.querySelector('#state').innerText));
        assert.equal(s.searches.length, 1);
      } finally { await s.context.close(); }
    });
  } finally { await browser.close(); }
});
