'use strict';
// GV-ANALYTICS-GA4: Google tag loader (offline; fake window/document, nothing is fetched).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ga = require('../../frontend/runtime/ga4.js');
const root = path.join(__dirname, '../..');

function fakeBrowser(href, { consent = null, referrer = '', existingTag = false } = {}) {
  const u = new URL(href), store = new Map(consent ? [[ga.CONSENT_KEY, consent]] : []);
  const appended = [], listeners = {};
  const d = {
    readyState: 'complete', title: 'GlobeVoy', referrer,
    head: { appendChild: n => appended.push(n) }, body: { appendChild: n => appended.push(n) },
    getElementById: id => appended.find(n => n.id === id) || null,
    querySelector: () => existingTag ? {} : null,
    createElement: tag => ({ tag, style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.on = f; }, remove() { appended.splice(appended.indexOf(this), 1); } }),
    addEventListener() {}
  };
  const w = { location: { href, protocol: u.protocol, hostname: u.hostname, pathname: u.pathname, reload() {} },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    history: { pushState() {}, replaceState() {} }, addEventListener: (k, f) => { listeners[k] = f; } };
  return { w, d, appended, store };
}
const tags = appended => appended.filter(n => n.tag === 'script');

test('staging, Amplify preview, localhost, http and the OAuth callback never load the tag', () => {
  for (const href of ['https://staging.dy4fw8gx1ccie.amplifyapp.com/', 'https://main.dttux5e6ddtzb.amplifyapp.com/', 'http://localhost:3000/', 'http://globevoy.com/', 'https://globevoy.com/auth-callback.html?code=abc&state=x']) {
    const b = fakeBrowser(href, { consent: 'granted' });
    assert.equal(ga.start(b.w, b.d), 'skipped', href);
    assert.equal(b.w.dataLayer, undefined);
    assert.equal(b.appended.length, 0);
  }
});

test('no consent yet: banner only, nothing sent; Decline stays off; Allow loads one tag', () => {
  const b = fakeBrowser('https://globevoy.com/');
  assert.equal(ga.start(b.w, b.d), 'asking');
  assert.equal(tags(b.appended).length, 0);
  assert.equal(b.w.dataLayer, undefined);
  const banner = b.appended.find(n => n.id === 'gv-consent');
  banner.on({ target: { getAttribute: () => 'granted' } });
  assert.equal(b.store.get(ga.CONSENT_KEY), 'granted');
  assert.equal(tags(b.appended).length, 1);
  assert.match(tags(b.appended)[0].src, /gtag\/js\?id=G-9S8FY4GKGD$/);

  const n = fakeBrowser('https://www.globevoy.com/', { consent: 'denied' });
  assert.equal(ga.start(n.w, n.d), 'declined');
  assert.equal(n.appended.length, 0);
});

test('consent defaults denied; ads stay denied; sanitised page_location; signals off', () => {
  const b = fakeBrowser('https://globevoy.com/results.html?origin=Toronto%20(YYZ)&budget=4000&sid=7f3c2a10&email=a%40b.com&utm_source=newsletter#x', { consent: 'granted', referrer: 'https://www.google.com/search?q=cheap+trips' });
  assert.equal(ga.start(b.w, b.d), 'loaded');
  const calls = b.w.dataLayer.map(a => [...a]);
  const def = calls.find(c => c[0] === 'consent' && c[1] === 'default')[2];
  assert.deepEqual(Object.values(def), ['denied', 'denied', 'denied', 'denied']);
  assert.deepEqual(calls.find(c => c[0] === 'consent' && c[1] === 'update')[2], { analytics_storage: 'granted' });
  const cfg = calls.find(c => c[0] === 'config')[2];
  assert.equal(cfg.page_location, 'https://globevoy.com/results.html?utm_source=newsletter');
  assert.equal(cfg.page_referrer, 'https://www.google.com/');
  assert.equal(cfg.allow_google_signals, false);
  // The config's own page_view is the only initial one (no duplicate manual event).
  assert.equal(calls.filter(c => c[0] === 'event' && c[1] === 'page_view').length, 0);
  const sent = JSON.stringify(calls);
  for (const bad of ['budget', '4000', 'sid', '7f3c2a10', '@', 'a%40b', 'YYZ', 'user_id', 'cheap']) assert.ok(!sent.includes(bad), bad);
});

test('every GA4 hit is scrubbed before it leaves the browser (Google sends its own page_view from location.href)', () => {
  const raw = 'https://www.google-analytics.com/g/collect?v=2&tid=G-9S8FY4GKGD&en=page_view' +
    '&dl=' + encodeURIComponent('https://globevoy.com/results.html?origin=Toronto%20(YYZ)&budget=4000&sid=7f3c2a10&utm_source=nl') +
    '&dr=' + encodeURIComponent('https://www.google.com/search?q=budget+trip');
  const clean = decodeURIComponent(ga.scrubHit(raw));
  assert.ok(clean.includes('dl=https://globevoy.com/results.html?utm_source=nl'), clean);
  assert.ok(clean.includes('dr=https://www.google.com/'), clean);
  for (const bad of ['budget', '4000', 'YYZ', '7f3c2a10', 'q=budget']) assert.ok(!clean.includes(bad), bad);
  assert.ok(clean.includes('tid=G-9S8FY4GKGD') && clean.includes('en=page_view'), 'other parameters kept');
  const body = 'en=scroll&dl=' + encodeURIComponent('https://globevoy.com/trip.html?tripId=1') + '\nen=user_engagement&dr=' + encodeURIComponent('https://globevoy.com/results.html?budget=9');
  assert.equal(decodeURIComponent(ga.scrubBody(body)), 'en=scroll&dl=https://globevoy.com/trip.html\nen=user_engagement&dr=https://globevoy.com/results.html');
  assert.equal(ga.scrubHit('https://globevoy.com/api?dl=x&budget=1'), 'https://globevoy.com/api?dl=x&budget=1', 'non-GA requests untouched');

  // The loader wraps sendBeacon before gtag.js can use it.
  const b = fakeBrowser('https://globevoy.com/', { consent: 'granted' });
  const sentBeacons = [];
  b.w.navigator = { sendBeacon: (u, body) => { sentBeacons.push([u, body]); return true; } };
  ga.start(b.w, b.d);
  b.w.navigator.sendBeacon(raw, body);
  assert.ok(!/budget|7f3c2a10/.test(decodeURIComponent(sentBeacons[0][0] + sentBeacons[0][1])));
});

test('never duplicated: second start, or a gtag.js already on the page', () => {
  const b = fakeBrowser('https://globevoy.com/', { consent: 'granted' });
  ga.start(b.w, b.d);
  assert.equal(ga.start(b.w, b.d), 'duplicate');
  assert.equal(tags(b.appended).length, 1);
  const e = fakeBrowser('https://globevoy.com/', { consent: 'granted', existingTag: true });
  assert.equal(ga.start(e.w, e.d), 'duplicate');
  assert.equal(tags(e.appended).length, 0);
});

test('cleanUrl strips queries, hashes and email-like paths', () => {
  assert.equal(ga.cleanUrl('https://globevoy.com/trip.html?tripId=1&token=eyJabc#a'), 'https://globevoy.com/trip.html');
  assert.equal(ga.cleanUrl('https://globevoy.com/u/someone@example.com'), 'https://globevoy.com/redacted');
  assert.equal(ga.cleanUrl('https://globevoy.com/?utm_source=x%40y.com&utm_medium=email'), 'https://globevoy.com/?utm_medium=email');
  assert.equal(ga.cleanUrl('javascript:alert(1)'), '');
});

test('pages: one loader each, no other Google tag, OAuth callback excluded', () => {
  const dir = path.join(root, 'frontend/pages');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok((html.match(/runtime\/ga4\.js/g) || []).length <= 1, f);
    assert.ok(!/googletagmanager\.com|gtag\(/.test(html), f + ' must not inline a Google tag');
  }
  assert.ok(!fs.readFileSync(path.join(dir, 'auth-callback.html'), 'utf8').includes('ga4.js'));
  assert.ok(fs.readFileSync(path.join(dir, 'index.html'), 'utf8').includes('runtime/ga4.js'));
  const layout = fs.readFileSync(path.join(root, 'web/app/layout.tsx'), 'utf8');
  assert.equal((layout.match(/runtime\/ga4\.js/g) || []).length, 1);
});
