'use strict';
// The cookie question must never cover a pinned control or the end of a page. It shows only on
// the real site address, so sample pages are served under that address. Nothing leaves this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { createPreview } = require('./white-label-preview.cjs');
const SITE = 'https://globevoy.com', SHOTS = process.env.GV_WL_SHOTS;
const SIZES = [[320, 568], [360, 740], [390, 844], [430, 932], [768, 1024], [844, 390], [1440, 900]];

for (const [width, height] of SIZES) test(`cookie question at ${width}x${height}`, { timeout: 60000 }, async () => {
  const preview = createPreview(), local = await preview.listen(0);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.GLOBEVOY_TEST_BROWSER_PATH, args: ['--disable-background-networking'] });
  try {
    const phone = width < 800 || height < 500;
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await ctx.addInitScript(() => sessionStorage.setItem('globevoy.search.started.v1', '1')); // a visitor who searched from the homepage form
    const google = [];
    await ctx.route('**/*', async r => {
      const u = new URL(r.request().url());
      if (/google/.test(u.hostname)) google.push(u.href);
      if (u.origin !== SITE) return r.abort();
      const res = await fetch(local + u.pathname + u.search, { method: r.request().method(), body: r.request().postData() || undefined, headers: { 'content-type': 'application/json' } });
      return r.fulfill({ status: res.status, contentType: res.headers.get('content-type') || undefined, body: Buffer.from(await res.arrayBuffer()) });
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    const ask = page.locator('#gv-consent');
    const check = async (name, main) => {
      await ask.waitFor();
      if (main) await page.locator(main).first().waitFor();
      await page.waitForTimeout(900); // two rounds of the notice's own check
      const covered = await page.evaluate(() => {
        const q = document.querySelector('#gv-consent'), a = q.getBoundingClientRect();
        return [...document.querySelectorAll('a[href],button,input,select,summary')].filter(n => {
          if (q.contains(n) || !n.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
          let p = n; while (p && !/fixed|sticky/.test(getComputedStyle(p).position)) p = p.parentElement;
          const r = n.getBoundingClientRect();
          // Sticky rows count only while they are pinned; before that they scroll like the page.
          if (p && getComputedStyle(p).position === 'sticky' && Math.abs(p.getBoundingClientRect().top - parseFloat(getComputedStyle(p).top)) > 2) return false;
          return p && r.width && r.top < innerHeight && r.bottom > 0 && r.left < a.right && r.right > a.left && r.top < a.bottom && r.bottom > a.top;
        }).map(n => n.outerHTML.slice(0, 120));
      });
      assert.deepEqual(covered, [], `${name}: covered controls`);
      const box = await ask.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= height, name + ': question is on screen');
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `cookie-${width}-${name}.png`) }); }
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(500);
      const last = await page.evaluate(() => {
        const top = document.querySelector('#gv-consent').getBoundingClientRect().top;
        return [...document.querySelectorAll('footer a')].filter(a => a.checkVisibility() && a.getBoundingClientRect().height)
          .filter(a => a.getBoundingClientRect().bottom > top + 1).map(a => a.textContent.trim());
      });
      assert.deepEqual(last, [], name + ': the end of the page scrolls clear');
    };
    await page.goto(SITE + '/privacy.html'); await check('privacy');
    await page.goto(SITE + '/index.html'); await check('home');
    await page.goto(SITE + '/results.html?origin=Toronto%20%28YYZ%29&budget=6000&adults=2&currency=CAD'); await check('results', '#book');
    await page.goto(new URL(await page.locator('#book').getAttribute('href'), SITE).href); await check('trip', '#gv-mtd-booking, .book-bar a');
    // "Continue booking" works without answering.
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator('#gv-mtd-booking').click({ noWaitAfter: true });
    await page.waitForURL(/booking\.html/, { waitUntil: 'commit' });
    await check('booking', '#gv-booking-v2 .gvb2-total strong');
    assert.deepEqual(google, [], 'no analytics before an answer');
    for (const b of await ask.locator('button').all()) assert.ok((await b.boundingBox()).height >= 44, 'easy to tap');
    await ask.locator('[data-v="denied"]').click();
    assert.equal(await ask.count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.style.paddingBottom), '');
    await page.reload(); await page.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
    assert.equal(await ask.count(), 0, 'the answer is remembered');
    assert.deepEqual(google, []);
  } finally { await browser.close(); preview.server.close(); }
});
