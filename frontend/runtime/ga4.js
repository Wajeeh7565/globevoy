/* GV-ANALYTICS-GA4: Google Analytics 4 for globevoy.com (property 566694199, stream 16459194188).
 *
 * - Production hostnames only (globevoy.com, www.globevoy.com). Staging, Amplify preview
 *   domains and localhost never load the tag.
 * - Consent first: nothing is loaded or sent until the visitor clicks "Allow". Consent Mode v2
 *   defaults are all "denied"; ad storage and personalisation stay denied even after Allow.
 * - Loaded once: a second copy of this file, or any existing gtag.js, is detected and skipped.
 * - What GA4 receives: origin + path + utm_* only. No query strings (search parameters, budgets,
 *   sids, OAuth codes), no hash, no emails, no user ids, no tokens, no prices.
 * Classic pages and the React export both load this file. It never touches the DynamoDB
 * analytics or the API.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (typeof window !== 'undefined') api.start(window, document);
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';
  const MEASUREMENT_ID = 'G-9S8FY4GKGD';
  const PRODUCTION_HOSTS = ['globevoy.com', 'www.globevoy.com'];
  const CONSENT_KEY = 'gv-analytics-consent-v1';
  const KEEP_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  const EXCLUDED_PATHS = /(^|\/)auth-callback(\.html)?\/?$/i;
  const EMAIL = /[^\s@/?#&=]+@[^\s@/?#&=]+\.[a-z]{2,}/i;

  /** origin + path (+ utm_*). Paths holding an email-like string are replaced. */
  function cleanUrl(href) {
    let u;
    try { u = new URL(String(href)); } catch (_) { return ''; }
    if (!/^https?:$/.test(u.protocol)) return '';
    let path = u.pathname;
    try { if (EMAIL.test(decodeURIComponent(path))) path = '/redacted'; } catch (_) { path = '/redacted'; }
    const keep = new URLSearchParams();
    for (const k of KEEP_PARAMS) {
      const v = u.searchParams.get(k);
      if (v && !EMAIL.test(v) && v.length <= 100) keep.set(k, v);
    }
    const q = keep.toString();
    return u.origin + path + (q ? '?' + q : '');
  }
  function cleanReferrer(ref) {
    try { const u = new URL(String(ref)); return u.origin + (u.hostname.endsWith('globevoy.com') ? u.pathname : '/'); } catch (_) { return ''; }
  }
  const isProductionHost = loc => !!loc && loc.protocol === 'https:' && PRODUCTION_HOSTS.includes(loc.hostname);

  function readConsent(w) { try { return w.localStorage.getItem(CONSENT_KEY); } catch (_) { return null; } }
  function writeConsent(w, v) { try { w.localStorage.setItem(CONSENT_KEY, v); } catch (_) {} }

  // Google's tag also sends its own first page_view built from location.href, even with
  // send_page_view:false (seen live on 2026-12-02). So every GA4 hit has its page URL (dl)
  // and referrer (dr) cleaned here, before it leaves the browser.
  const COLLECT = /^https:\/\/([a-z0-9-]+\.)?(google-analytics\.com|analytics\.google\.com)\/g\/collect/;
  function scrubParams(text) {
    return String(text).replace(/(^|[?&])(dl|dr)=([^&\r\n]*)/g, (m, sep, key, value) => {
      let decoded = '';
      try { decoded = decodeURIComponent(value.replace(/\+/g, ' ')); } catch (_) {}
      return sep + key + '=' + encodeURIComponent(key === 'dl' ? cleanUrl(decoded) : cleanReferrer(decoded));
    });
  }
  const scrubHit = url => COLLECT.test(String(url)) ? scrubParams(url) : url;
  const scrubBody = body => typeof body === 'string' ? body.split('\n').map(scrubParams).join('\n') : body;
  function guardBeacons(w) {
    const nav = w.navigator;
    if (nav && typeof nav.sendBeacon === 'function') {
      const send = nav.sendBeacon.bind(nav);
      nav.sendBeacon = (url, body) => COLLECT.test(String(url)) ? send(scrubHit(url), scrubBody(body)) : send(url, body);
    }
    if (typeof w.fetch === 'function') {
      const get = w.fetch.bind(w);
      w.fetch = (input, init) => (typeof input === 'string' && COLLECT.test(input))
        ? get(scrubHit(input), init && typeof init.body === 'string' ? { ...init, body: scrubBody(init.body) } : init)
        : get(input, init);
    }
    const proto = w.HTMLImageElement && w.HTMLImageElement.prototype;
    const src = proto && Object.getOwnPropertyDescriptor(proto, 'src');
    if (src && src.set) Object.defineProperty(proto, 'src', { configurable: true, enumerable: src.enumerable, get: src.get, set(v) { src.set.call(this, scrubHit(v)); } });
  }

  function loadTag(w, d) {
    if (w.__gvGa4Loaded) return false;
    if (d.querySelector('script[src*="googletagmanager.com/gtag/js"]')) { w.__gvGa4Loaded = true; return false; }
    w.__gvGa4Loaded = true;
    guardBeacons(w);
    w.dataLayer = w.dataLayer || [];
    const gtag = w.gtag = w.gtag || function () { w.dataLayer.push(arguments); };
    gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('consent', 'update', { analytics_storage: 'granted' });
    gtag('js', new Date());
    const page = () => ({ page_location: cleanUrl(w.location.href), page_referrer: cleanReferrer(d.referrer), page_title: String(d.title || '').slice(0, 100) });
    gtag('config', MEASUREMENT_ID, { allow_google_signals: false, allow_ad_personalization_signals: false, ...page() });
    // The config sends the first page_view (page_location above; hits scrubbed by guardBeacons).
    // React (client-side) navigation: one sanitised page_view per new path.
    let last = w.location.pathname;
    const onNav = () => {
      if (w.location.pathname === last) return;
      last = w.location.pathname;
      const p = page();
      gtag('set', { page_location: p.page_location, page_title: p.page_title });
      gtag('event', 'page_view', p);
    };
    for (const m of ['pushState', 'replaceState']) {
      const orig = w.history && w.history[m];
      if (typeof orig === 'function') w.history[m] = function () { const r = orig.apply(this, arguments); setTimeout(onNav, 0); return r; };
    }
    w.addEventListener('popstate', onNav);
    const s = d.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + MEASUREMENT_ID;
    d.head.appendChild(s);
    return true;
  }

  // Lifts the question above any button pinned to the bottom of the screen, such as
  // "Continue booking" on phones, so it never has to be answered to go on.
  const BARS = '.book-bar, .s3-bar, .cx-savebar, #gv-personalize.float, #gq-edit';
  function clearOfBars(w, d, el) {
    const GAP = 16, own = el.getBoundingClientRect();
    let bottom = GAP;
    const bars = Array.from(d.querySelectorAll(BARS)).map(n => n.getBoundingClientRect())
      .filter(r => r.height && r.top < w.innerHeight && r.bottom > w.innerHeight / 2 && r.left < own.right && r.right > own.left)
      .sort((a, b) => b.top - a.top);
    for (const r of bars) if (w.innerHeight - r.bottom < bottom + own.height + 8) bottom = Math.max(bottom, w.innerHeight - r.top + 8);
    bottom = Math.max(GAP, Math.min(bottom, w.innerHeight - own.height - 8));
    if (el.style.bottom !== bottom + 'px') el.style.bottom = bottom + 'px';
    // Room to scroll the end of the page, such as footer links, out from under the question.
    const room = Math.ceil(bottom + own.height + GAP) + 'px';
    if (d.documentElement.style.paddingBottom !== room) d.documentElement.style.paddingBottom = room;
  }

  function banner(w, d) {
    if (d.getElementById('gv-consent')) return;
    const el = d.createElement('div');
    el.id = 'gv-consent';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Analytics choice');
    el.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000;max-width:560px;margin:0 auto;padding:14px 16px;background:#0f172a;color:#f8fafc;border-radius:12px;font:14px/1.45 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.3)';
    el.innerHTML = 'GlobeVoy would like to use Google Analytics cookies to count visits and see which pages help. No ads, and we never send your email or trip details. <a href="/privacy.html" style="color:#93c5fd">Privacy</a>' +
      '<div style="margin-top:10px;display:flex;gap:8px;justify-content:flex-end"><button type="button" data-v="denied" style="min-height:44px;padding:6px 14px;border-radius:8px;border:1px solid #64748b;background:transparent;color:inherit;cursor:pointer">Decline</button>' +
      '<button type="button" data-v="granted" style="min-height:44px;padding:6px 14px;border-radius:8px;border:0;background:#38bdf8;color:#0f172a;font-weight:600;cursor:pointer">Allow</button></div>';
    let timer;
    el.addEventListener('click', e => {
      const v = e.target && e.target.getAttribute && e.target.getAttribute('data-v');
      if (!v) return;
      writeConsent(w, v);
      el.remove();
      if (timer) { clearInterval(timer); d.documentElement.style.paddingBottom = ''; }
      if (v === 'granted') loadTag(w, d);
    });
    (d.body || d.documentElement).appendChild(el);
    // Booking bars appear, move and hide as a page loads, so check until there is an answer.
    if (el.getBoundingClientRect && d.querySelectorAll) {
      clearOfBars(w, d, el);
      timer = setInterval(() => clearOfBars(w, d, el), 400);
    }
  }

  function start(w, d) {
    if (!isProductionHost(w.location) || EXCLUDED_PATHS.test(w.location.pathname)) return 'skipped';
    if (w.__gvGa4Started) return 'duplicate';
    w.__gvGa4Started = true;
    // Lets the privacy page offer "change my choice".
    w.GlobevoyConsent = Object.freeze({
      get: () => readConsent(w),
      reset() { try { w.localStorage.removeItem(CONSENT_KEY); } catch (_) {} w.location.reload(); }
    });
    const choice = readConsent(w);
    if (choice === 'granted') return loadTag(w, d) ? 'loaded' : 'duplicate';
    if (choice === 'denied') return 'declined';
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', () => banner(w, d));
    else banner(w, d);
    return 'asking';
  }

  return { start, cleanUrl, cleanReferrer, scrubHit, scrubBody, isProductionHost, MEASUREMENT_ID, CONSENT_KEY };
});
