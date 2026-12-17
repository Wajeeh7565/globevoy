'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { portfolioFixture, verifyFixtureQuote } = require('./portfolio-fixture.cjs');
const sample = require('./fixtures/generated-tour-sample.json');
const site = 'https://globevoy.com';
const api = 'https://offline-test.lambda-url.us-east-2.on.aws';
const authKey = 'globevoy.auth.session.705b-r3';
const release = { environment:'production', target:'globevoy.com', apiBaseUrl:api, accountsEnabled:true, reactEnabled:true,
  auth:{ region:'us-east-2', userPoolId:'us-east-2_OfflineTest1', clientId:'offlineclient1234567890',
    issuer:'https://cognito-idp.us-east-2.amazonaws.com/us-east-2_OfflineTest1', domainBaseUrl:'https://offline-test.auth.us-east-2.amazoncognito.com' } };
const overrides = process.env.GV_HANDOFF_ASSETS;
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath:process.env.GLOBEVOY_TEST_BROWSER_PATH }); });
test.after(async () => { await browser?.close(); });

function offers(member) {
  const base = ['best-balance','lowest-cost','most-memorable'].map(k => structuredClone(sample[k].tour));
  for (const tour of base) {
    tour.passengerPricing = { adults:3, children:0, infants:0, travellers:3, rooms:2,
      occupancies:[{ adults:2, children:[] },{ adults:1, children:[] }] };
    tour.legs[0].booking = { url:'https://flight.example.test/path?adults=3' };
    tour.cities[0].hotel.booking = { url:'https://hotel.example.test/path?rooms=2' };
  }
  const data = portfolioFixture(base);
  if (!member) data.publicV2 = { audience:'guest', portfolio:true };
  return data;
}

async function journey(t, mode, member) {
  const data = offers(member), requests = [], partners = [];
  const ctx = await browser.newContext({ serviceWorkers:'block', reducedMotion:'reduce',
    viewport:member ? {width:1366,height:890} : {width:390,height:844} });
  t.after(() => ctx.close());
  await ctx.addInitScript(({release,member,mode,authKey}) => {
    window.GLOBEVOY_PRODUCTION_RELEASE = release;
    if (mode === 'blocked' || mode === 'both') Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});
    if (mode === 'both') Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('blocked','SecurityError');}});
    if (mode === 'reset') window.name = '';
    if (mode === 'full' || mode === 'reset') {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key,v) {
        if (key !== authKey) throw new DOMException('full','QuotaExceededError');
        set.call(this,key,v);
      };
    }
    try { localStorage.setItem('gv-analytics-consent-v1','denied'); } catch {}
    if (member && location.pathname === '/index.html') sessionStorage.setItem(authKey,JSON.stringify({
      version:'GV-ACCOUNT-705B-R3',accessToken:'offline-test',expiresAt:Date.now()+3600000,verifiedAt:Date.now(),user:{sub:'test-member'}
    }));
  }, {release,member,mode,authKey});
  await ctx.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === api) {
      const headers = {'Access-Control-Allow-Origin':site,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'GET,POST,OPTIONS'};
      if (req.method()==='OPTIONS') return route.fulfill({status:204,headers});
      requests.push(u.pathname);
      if (u.pathname === '/api/generated-tour') return route.fulfill({headers,json:data});
      if (u.pathname === '/api/booking-evidence') {
        const quote = verifyFixtureQuote(req.postDataJSON().token);
        return route.fulfill({headers,json:{ok:!!quote,...quote}});
      }
      return route.fulfill({headers,json:{ok:true}});
    }
    if (u.origin !== site) {
      if (u.hostname.endsWith('.example.test')) {
        partners.push(u.href);
        return route.fulfill({body:'Intercepted offline'});
      }
      return route.abort();
    }
    const asset = u.pathname.slice(1);
    const file = overrides && fs.existsSync(path.join(overrides,asset)) ? path.join(overrides,asset)
      : path.join('frontend',asset.endsWith('.html')?'pages':'',asset);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    return route.fulfill({path:file});
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  async function decline() {
    const button = p.locator('#gv-consent [data-v="denied"]');
    if (await button.isVisible()) await button.click();
  }
  p.on('pageerror',e=>t.diagnostic(e.message.slice(0,90)));
  await p.goto(site+'/index.html');
  await decline();
  await p.locator('#from').fill('Toronto (YYZ)');
  await p.locator('#from').press('Tab');
  await p.locator('#budget').fill('2600');
  await p.locator('#travelers').fill('3');
  await p.locator('#search .primary').click();
  await decline();
  await p.getByRole('tab',{name:/Comfort Upgrade/}).click();
  assert.equal(await p.locator('#save-portfolio-option').isVisible(),member);
  const details = new URL(await p.locator('#book').getAttribute('href'),site);
  const before = await p.evaluate(()=>GlobevoyTripSearch.guestId);
  if (mode === 'rotated') await p.evaluate(()=>localStorage.removeItem('globevoy.analytics.gid.v1'));
  await p.locator('#book').click();
  await p.waitForURL('**/multi-city-trip.html?*');
  await p.locator('#gv-mtd-app:visible,#gv-mtd-error:visible').first().waitFor();
  const sameGuest = before === await p.evaluate(()=>GlobevoyTripSearch.guestId);
  assert.equal(await p.locator('#gv-mtd-error').isVisible(),false,
    'guest ID stable='+sameGuest+' — '+await p.locator('#gv-mtd-error-copy').textContent());
  assert.equal(await p.locator('#gv-mtd-total').innerText(),'C$1,630.62');
  assert.match(await p.locator('#gv-mtd-timeline').innerText(),/Comfort House/);
  await decline();
  if (mode === 'both' || mode === 'full') {
    await p.reload();
    await p.locator('#gv-mtd-app:visible').waitFor();
    await decline();
    assert.equal(await p.locator('#gv-mtd-total').innerText(),'C$1,630.62');
  }
  await p.locator('#gv-mtd-booking').click();
  await p.waitForURL('**/booking.html?*');
  await p.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
  await decline();
  const selected = await p.evaluate(()=>window.GlobevoyBooking673FR1.tour);
  const expected = data.tours[2];
  for (const k of ['passengerPricing','cities','legs','bookingEvidence','portfolioOption']) assert.deepEqual(selected[k],expected[k],k);
  assert.equal(selected.displayBudget.lineItems.exactTotal,1630.62);
  assert.equal(new URL(p.url()).searchParams.get('snapshot'),details.searchParams.get('snapshot'));
  assert.equal(requests.filter(x=>x==='/api/generated-tour').length,1);
  assert.ok(requests.filter(x=>x==='/api/booking-evidence').length>=6);
  for (const host of ['flight','hotel']) {
    const popup = ctx.waitForEvent('page');
    await p.locator('a.gvb2-main[href^="https://'+host+'.example.test"]').first().click();
    await (await popup).close();
  }
  assert.deepEqual(partners,[expected.legs[0].booking.url,expected.cities[0].hotel.booking.url]);
  assert.equal(details.href.includes(expected.bookingEvidence),false);
  if (mode === 'both' || mode === 'full') {
    await p.reload();
    await p.locator('#gv-booking-v2 .gvb2-total strong').waitFor();
    await decline();
    await p.locator('#gv-booking-back').click();
    await p.locator('#gv-mtd-app:visible').waitFor();
    assert.equal(await p.locator('#gv-mtd-total').innerText(),'C$1,630.62');
  }
  assert.equal(requests.filter(x=>x==='/api/generated-tour').length,1);
  if (mode !== 'normal') return;
  // A pasted address has no usable snapshot in an unrelated tab.
  const other = await ctx.newPage();
  await other.goto(details.href);
  await other.locator('#gv-mtd-error:visible').waitFor({timeout:5000});
  await other.close();
  // Neither a stale tab slot nor a modified selection may supply another offer.
  const checks = await p.evaluate(async ({authKey,member}) => {
    const H = window.GlobevoyTripHandoff, S = window.GlobevoyTripSearch;
    const slot = 'globevoy.booking.selection.v1', q = new URLSearchParams(location.search);
    const selection = JSON.parse(sessionStorage.getItem(slot));
    const result = [];
    const swap = () => sessionStorage.setItem(authKey, JSON.stringify({version:'GV-ACCOUNT-705B-R3',
      accessToken:'fixture',user:{sub:'different-owner'},expiresAt:Date.now()+3600000}));
    const initial = sessionStorage.getItem(authKey);
    swap();
    result.push(await H.load(q) === null);
    sessionStorage.removeItem(authKey);
    if (member) {
      result.push(await H.load(q) === null);
      sessionStorage.setItem(authKey,initial);
    }
    result.push(!!(await H.load(q)));
    if (!member) {
      const proof = sessionStorage.getItem(slot+'.proof');
      sessionStorage.removeItem(slot+'.proof');
      result.push(await H.load(q) === null);
      sessionStorage.setItem(slot+'.proof',proof);
    }
    const missing = new URLSearchParams(q);
    missing.delete('snapshot');
    result.push(await H.load(missing) === null);
    const damaged = structuredClone(selection);
    damaged.tour.passengerPricing.adults++;
    sessionStorage.setItem(slot,JSON.stringify(damaged));
    result.push((await H.load(q))?.passengerPricing.adults===3);
    history.replaceState(null,'');
    result.push(await H.load(q) === null);
    const changed = structuredClone(selection.tour);
    changed.bookingEvidence += 'x';
    const alternate = await H.prepare(changed,S.memberId());
    result.push(alternate.id!==selection.id);
    H.backup(alternate);
    result.push(await H.load(q) === null);
    result.push(!window.name.includes('globevoy.trip.handoff'));
    return result;
  },{authKey,member});
  assert.ok(checks.every(Boolean),JSON.stringify(checks));
}
for (const member of [false,true]) for (const mode of ['normal','blocked','full',...(member ? ['reset'] : ['both','rotated'])]) {
  test((member?'member':'guest')+' same-tab '+mode, t=>journey(t,mode,member));
}
