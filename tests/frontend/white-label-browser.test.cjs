'use strict';
// Every White Label journey in a real browser, on sample trips. Partner pages are never opened.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { createPreview } = require('./white-label-preview.cjs');
const SHOTS = process.env.GV_WL_SHOTS;
const PARTNERS = 'a[href*="flights.globevoy.com"], a[href*="nuitee.link/hotels?"], a[href*="agoda.com/search"]';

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
    const hotels = list => list.filter(href => new URL(href).hostname === 'globevoy.nuitee.link');
    const snap = async (id, selector) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sideways scroll at ' + id);
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      if (selector) await page.locator(selector).first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `${mobile ? 'mobile' : 'desktop'}-${id}.png`) });
    };
    const whole = `YYZ${ddmm(0)}LIS${ddmm(5)}SVQ${ddmm(9)}RAK${ddmm(14)}YYZ3`;

    await t.test('recommendations lead only to booking', async () => {
      await page.goto(site + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD');
      for (const i of [0, 1, 2]) {
        await page.locator('#option-' + i).click();
        assert.ok(await page.locator('#book').isVisible());
        assert.equal(await page.locator(PARTNERS).count(), 0);
      }
      await page.locator('#option-0').click();
      await snap('recommendation', '#book');
    });
    await t.test('Explore More cards only check the live price', async () => {
      await page.locator('.gv-switch button').nth(1).click();
      await page.locator('.xcard').first().waitFor();
      assert.equal(await page.locator('.xcard .xcheck').count(), 5);
      assert.equal(await page.locator(PARTNERS).count(), 0);
      await snap('explore-card', '.xcard');
    });
    const check = async card => { await card.locator('.xcheck').click(); await page.locator('.gvx-price:not(.is-busy)').waitFor(); };
    const named = name => page.locator('.xcard', { hasText: name });
    const close = async () => { await page.locator('.gvx-close').click(); await page.locator('.gvx').waitFor({ state: 'detached' }); };
    await t.test('a failed live price check offers one search', async () => {
      await check(named('Rome')); // hotel rates failed
      await page.locator('.gvx-price.is-error .gv-wl').waitFor();
      let list = await links('.gvx');
      assert.deepEqual(await page.locator('.gvx .gv-wl a').allTextContents(), ['Hotels in Barcelona ↗', 'Hotels in Rome ↗']);
      assert.equal(hotels(list).length, 2);
      assert.deepEqual(guests(list[0]), [2, 1]);
      assert.deepEqual(stay(list[1]), [preview.day(5), preview.day(9)]);
      await snap('failed-hotel-check');
      await close();
      for (const [name, route] of [['Mexico City', `YYZ${ddmm(0)}MEX${ddmm(5)}3`], ['Hoi An', `YYZ${ddmm(0)}DAD${ddmm(5)}BKK${ddmm(9)}YYZ3`]]) {
        await check(named(name));
        list = await links('.gvx');
        assert.deepEqual(list.map(code), [route], name);
        assert.ok(await page.locator('.gvx-foot').isVisible());
        if (name === 'Hoi An') await snap('failed-check');
        await close();
      }
      await check(named('Marrakech').filter({ hasNotText: 'Seville' }));
      assert.equal(await page.locator('.gvx .gv-wl').count(), 0, 'an expired search offers no old dates');
      await close();
    });
    await t.test('a successful live price check leads only to the trip', async () => {
      await check(named('Seville'));
      await page.locator('.gvx-price.is-ok').waitFor();
      assert.equal(await page.locator('.gvx').locator(PARTNERS).count(), 0);
      await close();
    });
    await t.test('booking options', async () => {
      await page.locator('.gv-switch button').nth(0).click();
      const details = await page.locator('#book').getAttribute('href');
      await page.goto(new URL(details, site).href);
      await page.locator('#gv-mtd-booking').click();
      await page.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
      await page.waitForFunction(() => document.querySelectorAll('.booking-step a[href*="nuitee.link/hotels?"]').length === 3);
      const flight = i => page.locator('.booking-step.flight').nth(i), main = i => flight(i).locator('.gvb2-main');
      const read = () => page.locator('.booking-step').evaluateAll(steps => steps.map(s => ({ hotel: s.classList.contains('stay'), main: s.querySelector('.gvb2-main').textContent.trim(), href: s.querySelector('a.gvb2-main')?.href, all: [...s.querySelectorAll('.step-side a')].map(a => [a.textContent, a.href]) })));
      const legs = [`YYZ${ddmm(0)}LIS3`, `LIS${ddmm(5)}SVQ3`, `SVQ${ddmm(9)}RAK3`, `RAK${ddmm(14)}YYZ3`];
      let rows = await read(), fly = rows.filter(r => !r.hotel);
      const stays = rows.filter(r => r.hotel);
      // "Book" only where GlobeVoy has a direct link for that flight.
      assert.deepEqual(fly.map(r => r.main), ['Find this flight ↗', 'Book this flight', 'Book this flight', 'Find this flight ↗']);
      assert.match(fly[0].href, /aviasales/, 'an exact flight link stays first');
      assert.equal(code(fly[3].href), legs[3]);
      for (const i of [0, 1, 2]) assert.equal(code(fly[i].all.find(a => a[0] === 'Compare flights')[1]), legs[i]);
      for (const r of rows) assert.equal(new Set(r.all.map(a => a[0].replace(/[^a-z ]/gi, '').trim())).size, r.all.length, 'every link in a step has its own label');
      assert.match(stays[0].href, /hotels\/sample0/, 'the chosen hotel stays first');
      assert.ok(stays[0].all.some(a => /Other hotels in Lisbon/.test(a[0])));
      assert.deepEqual(stay(stays[2].href), [preview.day(9), preview.day(14)]);
      const all = page.locator('.gvb2-all-go');
      assert.equal(await all.count(), 1);
      assert.equal(code(await all.getAttribute('href')), whole);
      assert.match(await all.innerText(), /Compare all flights ↗\s+Powered by Travelpayouts/);
      assert.equal(await page.locator('.gvb2-bag-note').count(), 1);
      assert.match(await page.locator('.gvb2-bag-note').textContent(), /added to the fare/);
      await snap('booking', '#step-1');
      await snap('booking-compare-all', '.gvb2-all-go');
      await main(1).click();
      await flight(1).getByRole('link', { name: /Book on Sample Air/ }).waitFor();
      await main(2).click();
      await flight(2).getByRole('link', { name: /Find this flight/ }).waitFor();
      assert.equal(code(await main(2).getAttribute('href')), legs[2]);
      assert.match(await flight(2).innerText(), /No direct booking link right now/);
      await snap('booking-direct', '#step-3');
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
    const details = await page.locator('#book').getAttribute('href');
    await page.locator('.gv-switch button').nth(1).click();
    await page.locator('.xcard', { hasText: 'Rome' }).locator('.xcheck').click();
    await page.locator('.gvx-price.is-error').waitFor();
    assert.equal(await page.locator('.gv-wl').count(), 0);
    await page.goto(new URL(details, site).href);
    await page.locator('#gv-mtd-booking').click();
    await page.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
    assert.equal(await page.locator('.gvb2-all, .gvb2-bag-note, a[href*="flights.globevoy.com"]').count(), 0);
    assert.ok(!asked.some(u => u.includes('white-label-cities')));
  } finally { await browser.close(); preview.server.close(); }
});

test('release settings show flight and hotel searches on the booking page', { timeout: 40000 }, async () => {
  const flag = name => new RegExp(`data-${name}="true"`).test(fs.readFileSync('frontend/pages/booking.html', 'utf8'));
  const preview = createPreview({ flights: flag('flights'), hotels: flag('hotels') }), site = await preview.listen(0);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', r => (new URL(r.request().url()).origin === site ? r.continue() : r.abort()));
    await page.goto(site + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=3&currency=CAD');
    await page.locator('#results').waitFor();
    await page.goto(new URL(await page.locator('#book').getAttribute('href'), site).href);
    await page.locator('#gv-mtd-booking').click();
    await page.locator('.gvb2-all-go').waitFor();
    await page.locator('.booking-step a[href*="nuitee.link/hotels?"]').first().waitFor();
    assert.ok(await page.locator('.booking-step a[href*="agoda.com"]').count());
  } finally { await browser.close(); preview.server.close(); }
});
