'use strict';
// Every White Label journey in a real browser, on sample trips. Partner pages are never opened.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { createPreview } = require('./white-label-preview.cjs');
const SHOTS = process.env.GV_WL_SHOTS;

for (const mobile of [false, true]) test(mobile ? 'mobile journeys' : 'desktop journeys', { timeout: 90000 }, async t => {
  const preview = createPreview(), site = await preview.listen(0);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await ctx.route('**/*', r => (new URL(r.request().url()).origin === site ? r.continue() : r.abort()));
    const page = await ctx.newPage(), errors = [];
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(e.message));
    const ddmm = n => preview.day(n).slice(8) + preview.day(n).slice(5, 7);
    const links = scope => page.locator(scope + ' .gv-wl a').evaluateAll(a => a.map(x => x.href));
    const code = href => new URL(href).searchParams.get('flightSearch');
    const guests = href => JSON.parse(atob(new URL(href).searchParams.get('occupancies'))).map(r => r.adults);
    const stay = href => { const u = new URL(href).searchParams; return [u.get('checkin'), u.get('checkout')]; };
    const on = host => href => new URL(href).hostname === host;
    const flights = list => list.filter(on('flights.globevoy.com')), hotels = list => list.filter(on('globevoy.nuitee.link'));
    const snap = async (id, selector) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sideways scroll at ' + id);
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      if (selector) await page.locator(selector).first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `${mobile ? 'mobile' : 'desktop'}-${id}.png`) });
    };
    const whole = `YYZ${ddmm(0)}LIS${ddmm(5)}SVQ${ddmm(9)}RAK${ddmm(14)}YYZ3`;

    await t.test('all three recommendations', async () => {
      await page.goto(site + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD');
      await page.locator('#gv-white-label .gv-wl').waitFor();
      await page.waitForFunction(() => window.GlobeVoyHotelCities);
      const expected = [[whole, 5, 3], [`YYZ${ddmm(0)}MEX${ddmm(5)}3`, 3, 1], [`YYZ${ddmm(0)}BCN${ddmm(5)}FCO${ddmm(9)}YYZ3`, 4, 2]];
      for (const [i, [route, flightCount, stays]] of expected.entries()) {
        await page.locator('#option-' + i).click();
        await page.waitForFunction(n => [...document.querySelectorAll('#gv-white-label a')].filter(a => a.hostname === 'globevoy.nuitee.link').length === n, stays);
        const list = await links('#gv-white-label');
        assert.equal(code(flights(list)[0]), route);
        assert.equal(flights(list).length, flightCount);
        assert.deepEqual(guests(hotels(list)[0]), [2, 1]);
        assert.deepEqual(stay(hotels(list)[0]), [preview.day(0), preview.day(5)]);
      }
      await page.locator('#option-0').click();
      await page.locator('#gv-white-label summary').click();
      assert.ok(await page.locator('#gv-white-label .gv-wl-bags').isVisible());
      await snap('recommendation', '#gv-white-label');
    });
    await t.test('Explore More cards', async () => {
      await page.locator('.gv-switch button').nth(1).click();
      await page.locator('.xcard').first().waitFor();
      assert.equal(await page.locator('.xcard').count(), 5);
      assert.equal(await page.locator('.xcard .gv-wl').count(), 5);
      const card = page.locator('.xcard', { hasText: 'Seville' });
      const list = await card.locator('.gv-wl a').evaluateAll(a => a.map(x => x.href));
      assert.equal(code(flights(list)[0]), whole);
      assert.equal(hotels(list).length, 3);
      assert.equal(await page.locator('.xcard', { hasText: 'Hoi An' }).locator('a[href*="nuitee"]').count(), 1);
      assert.equal(await page.locator('.xcard', { hasText: 'Hoi An' }).locator('a[href*="agoda"]').count(), 2);
      const other = page.locator('.xcard', { hasText: 'Hoi An' }), height = async () => (await other.boundingBox()).height;
      const before = await height();
      await card.locator('.gv-wl summary').click();
      assert.ok(await height() <= before + 1, 'opening one card leaves the others alone');
      await card.scrollIntoViewIfNeeded();
      await snap('explore-card');
    });
    const check = async name => { await page.locator('.xcard', { hasText: name }).locator('.xcheck').click(); await page.locator('.gvx-price:not(.is-busy)').waitFor(); };
    const close = async () => { await page.locator('.gvx-close').click(); await page.locator('.gvx').waitFor({ state: 'detached' }); };
    await t.test('failed live price checks open the searches', async () => {
      for (const [name, stays] of [['Rome', 2], ['Mexico City', 1], ['Hoi An', 1]]) {
        await check(name);
        await page.locator('.gvx-price.is-error .gv-wl[open]').waitFor();
        const list = await links('.gvx');
        assert.ok(flights(list).length >= 2, name);
        assert.equal(hotels(list).length, stays, name);
        if (name === 'Rome') { await snap('failed-check'); assert.ok(await page.locator('.gvx-foot').isVisible()); }
        await close();
      }
      const lone = page.locator('.xcard').filter({ hasText: 'Marrakech' }).filter({ hasNotText: 'Seville' });
      await lone.locator('.xcheck').click();
      await page.locator('.gvx-price.is-error').waitFor();
      assert.equal(await page.locator('.gvx .gv-wl').count(), 0, 'an expired search offers no old dates');
      await close();
    });
    await t.test('successful live price check', async () => {
      await check('Seville');
      await page.locator('.gvx-price.is-ok .gv-wl').waitFor();
      assert.equal(code(flights(await links('.gvx'))[0]), whole);
      await close();
    });
    await t.test('booking options', async () => {
      await page.locator('.gv-switch button').nth(0).click();
      const details = await page.locator('#book').getAttribute('href');
      await page.goto(new URL(details, site).href);
      await page.locator('#gv-mtd-booking').click();
      await page.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
      await page.waitForFunction(() => document.querySelectorAll('.booking-step a[href*="nuitee.link/hotels?"]').length === 3);
      const rows = await page.locator('.booking-step').evaluateAll(steps => steps.map(s => ({ hotel: s.classList.contains('stay'), main: s.querySelector('a.gvb2-main')?.href, all: [...s.querySelectorAll('.step-side a')].map(a => [a.textContent, a.href]) })));
      const fly = rows.filter(r => !r.hotel), stays = rows.filter(r => r.hotel);
      assert.equal(fly.length, 4); assert.equal(stays.length, 3);
      assert.match(fly[0].main, /aviasales/, 'an exact flight link stays first');
      assert.ok(fly[0].all.some(a => code(a[1]) === `YYZ${ddmm(0)}LIS3`));
      for (const r of rows) assert.equal(new Set(r.all.map(a => a[0].replace(/[^a-z ]/gi, '').trim())).size, r.all.length, 'every link in a step has its own label');
      assert.deepEqual(fly.slice(1).map(r => code(r.main)), [`LIS${ddmm(5)}SVQ3`, `SVQ${ddmm(9)}RAK3`, `RAK${ddmm(14)}YYZ3`]);
      assert.match(stays[0].main, /hotels\/sample0/, 'the chosen hotel stays first');
      assert.ok(stays[0].all.some(a => /Other hotels in Lisbon/.test(a[0])));
      assert.deepEqual(stay(stays[2].main), [preview.day(9), preview.day(14)]);
      assert.match(await page.locator('.gvb2-bag-note').textContent(), /added to the fare/);
      assert.equal(await page.locator('.booking-step.flight .gvb2-bags').count(), 4);
      assert.equal(await page.locator('.booking-step.stay .gvb2-bags').count(), 0);
      await snap('booking', '#step-1');
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); preview.server.close(); }
});

test('switched off, the pages show and link exactly what they do today', { timeout: 40000 }, async () => {
  const preview = createPreview({ flights: false, hotels: false }), site = await preview.listen(0);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage(), asked = [];
    page.on('request', r => asked.push(r.url()));
    await page.route('**/*', r => (new URL(r.request().url()).origin === site ? r.continue() : r.abort()));
    await page.goto(site + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD');
    await page.locator('#results').waitFor();
    await page.locator('.gv-switch button').nth(1).click();
    await page.locator('.xcard').first().waitFor();
    assert.equal(await page.locator('.gv-wl, .gv-wl-bags').count(), 0);
    assert.equal(await page.locator('#gv-white-label').isVisible(), false);
    assert.ok(!asked.some(u => u.includes('white-label-cities')));
  } finally { await browser.close(); preview.server.close(); }
});

test('release settings show both flight and hotel searches', { timeout: 40000 }, async () => {
  const flag = name => new RegExp(`data-${name}="true"`).test(require('node:fs').readFileSync('frontend/pages/results.html', 'utf8'));
  const preview = createPreview({ flights: flag('flights'), hotels: flag('hotels') }), site = await preview.listen(0);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', r => (new URL(r.request().url()).origin === site ? r.continue() : r.abort()));
    await page.goto(site + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD');
    await page.locator('#gv-white-label a[href^="https://globevoy.nuitee.link/"]').first().waitFor({ state: 'attached' });
    const hosts = await page.locator('.gv-wl a').evaluateAll(links => [...new Set(links.map(a => a.hostname))].sort());
    assert.deepEqual(hosts, ['flights.globevoy.com', 'globevoy.nuitee.link', 'www.agoda.com']);
    assert.equal(await page.locator('.gv-wl summary').first().textContent(), 'Search other flights and hotels');
  } finally { await browser.close(); preview.server.close(); }
});
