'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/node_modules/playwright');
const { attachTourPresentation, currencyToUsdRate } = require('../../backend/services/domain/pricing/budget-presentation');
const { issue, verify } = require('../../backend/services/domain/pricing/booking-evidence');

const SITE = 'https://offline.globevoy.test';
const SECRET = { BOOKING_EVIDENCE_SIGNING_KEY: 'offline-journey-fixture' };
const PACKAGED_ROOT = process.env.GLOBEVOY_TEST_FRONTEND_ROOT;
const ROOT = path.resolve(PACKAGED_ROOT || path.resolve(__dirname, '../../frontend'));
const origin = { cityId: 'toronto-ca', city: 'Toronto', airportCode: 'YYZ', country: 'Canada', latitude: 43.65, longitude: -79.38 };
const destinations = [
  { cityId: 'montreal-ca', city: 'Montreal', airportCode: 'YUL', country: 'Canada', latitude: 45.50, longitude: -73.57 },
  { cityId: 'boston-us', city: 'Boston', airportCode: 'BOS', country: 'United States', latitude: 42.36, longitude: -71.06 },
  { cityId: 'new-york-us', city: 'New York', airportCode: 'JFK', country: 'United States', latitude: 40.71, longitude: -74.00 }
];
const tripDates = ['2027-05-01','2027-05-06','2027-05-09','2027-05-12'];

function fixture({ size, currency, adults, rooms, validity = 'valid', places = destinations }) {
  const now = Date.now();
  const observedAt = new Date(now - (validity === 'expired' ? 16 * 60000 : 0)).toISOString();
  const comparable = currencyToUsdRate(currency);
  const fare = size === 1 ? 170 : 170.49;
  const reservation = { adults, children: 0, infants: 0, travellers: adults, rooms,
    occupancies: Array.from({ length: rooms }, (_, index) => ({ adults: index === 0 ? adults - (rooms - 1) : 1, children: [] })) };
  const cities = places.slice(0, size).map((node, i) => ({
    ...node, nights: i ? 3 : 5, arrivalDate: tripDates[i], departureDate: tripDates[i + 1],
    hotel: { name: node.city + ' fixture hotel', nuiteeHotelId: 'test-hotel-' + i, livePriceVerified: true,
      estimatedStayUsd: Math.round((342 + i) * comparable),
      checkIn: tripDates[i], checkOut: tripDates[i + 1],
      nuiteeLiveRate: { sourceType: 'LIVE', amount: 330 + i, payAtHotelAmount: 12, currency,
        totalUsd: Math.round((342 + i) * comparable), roomName: 'Double',
        checkin: tripDates[i], checkout: tripDates[i + 1], observedAt } }
  }));
  const nodes = [origin, ...cities, origin];
  const legs = nodes.slice(0, -1).map((from, i) => ({
    from, to: nodes[i + 1], mode: 'flight', departureDate: tripDates[i], liveFareVerified: true,
    estimatedTransportUsd: Math.round(fare * comparable),
    providerDateEvidence: { sourceType: 'LIVE', productionEligible: true, exactDateMatch: true,
      departureDate: tripDates[i], providerPartyTotalAmount: fare, providerCurrency: currency, observedAt }
  }));
  const flightsUsd = legs.reduce((s, l) => s + l.estimatedTransportUsd, 0);
  const hotelsUsd = cities.reduce((s, c) => s + c.hotel.estimatedStayUsd, 0);
  const tour = attachTourPresentation({
    tourId: 'smoke-price-' + size, title: cities.map(c => c.city).join(' + '), tourRole: 'best-balance',
    fareMap: { arrivalDatesVerified: true }, origin, legs, backendLegs: legs, cities, stops: cities,
    passengerPricing: reservation, totalFlightEstimateUsd: flightsUsd, totalHotelEstimateUsd: hotelsUsd,
    estimatedTotalUsd: flightsUsd + hotelsUsd, totalBudgetUsd: 2500 * comparable,
    budget: { total: { amount: 2500, currency }, estimatedCoreTotal: { amount: 1122, currency } },
    itineraryDatePlan: { canonicalDepartureDate: tripDates[0], canonicalReturnDate: tripDates[size] }
  }, { budget: 2500, currency });
  const quote = tour.displayBudget;
  const exactTotal = fare * (size + 1) + cities.reduce((sum, _, i) => sum + 342 + i, 0);
  assert.equal(quote.lineItems.exactTotal, Math.round(exactTotal * 100) / 100);
  assert.equal(quote.tripEstimate, Math.round(exactTotal));
  assert.equal(quote.flightEstimate + quote.accommodationEstimate, quote.tripEstimate);
  assert.equal(tour.budget.estimatedCoreTotal.amount, quote.tripEstimate);
  assert.equal(quote.reserveAmount, 250);
  assert.equal(quote.amountLeft, 2250 - quote.tripEstimate);
  tour.bookingEvidence = issue(tour, SECRET, validity === 'expired' ? now - 16 * 60000 : now);
  // Recreate a v5-era stale legacy budget field in the saved/browser snapshot.
  tour.budget.estimatedCoreTotal.amount = 1122;
  if (validity === 'valid' && size === 1) {
    tour.displayBudget = { ...quote, tripEstimate: 1122, amountLeft: 1128 };
  }
  if (validity === 'invalid') tour.bookingEvidence += '!';
  if (validity === 'missing') delete tour.bookingEvidence;
  if (validity === 'mismatch') tour.passengerPricing.occupancies[0].adults++;
  return { tour, quote, validity };
}

function localFile(url) {
  if (PACKAGED_ROOT) return path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  if (url.pathname === '/') return path.join(ROOT, 'pages/index.html');
  if (/^\/[^/]+\.html$/.test(url.pathname)) return path.join(ROOT, 'pages', url.pathname.slice(1));
  return path.join(ROOT, url.pathname.slice(1));
}

async function visit(browser, data, { mobile, member }) {
  const context = await browser.newContext({ viewport: mobile ? {width:390,height:844} : {width:1440,height:900},
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [];
  const search = [];
  const pricing = [];
  const attestations = [];
  const { tour, quote, validity } = data;
  const live = validity === 'valid';
  try {
    await context.addInitScript(isMember => {
      if (isMember) sessionStorage.setItem('globevoy.auth.session.705b-r3', JSON.stringify({
        version:'GV-ACCOUNT-705B-R3', accessToken:'offline-fixture', expiresAt:Date.now()+3600000, user:{sub:'fixture-user'}
      }));
    }, member);
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== SITE) return route.abort();
      if (url.pathname === '/runtime/config.js') return route.fulfill({ contentType: 'text/javascript',
        body: 'window.GLOBEVOY_CONFIG={apiBaseUrl:"' + SITE + '",enableLiveApi:true};' });
      if (url.pathname === '/api/generated-tour') {
        search.push(url.searchParams.get('poolShow'));
        return route.fulfill({ json:{ok:true,poolMode:true,tour,tours:[tour],poolSize:1,poolRemaining:0} });
      }
      if (url.pathname === '/api/booking-evidence') {
        attestations.push(route.request().method());
        const data = verify(route.request().postDataJSON()?.token, SECRET);
        return route.fulfill({ status:data ? 200 : 400, json:data ? {...data,ok:true} : {ok:false} });
      }
      if (url.pathname.startsWith('/api/')) {
        if (/fare|price|hotel|generated|recommendation|booking-link/i.test(url.pathname)) pricing.push(url.pathname);
        return route.abort();
      }
      const assetPath = localFile(url);
      return fs.existsSync(assetPath) && fs.statSync(assetPath).isFile() ? route.fulfill({path:assetPath}) : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const readMoney = async selector => Number((await page.locator(selector).innerText()).replace(/[^0-9]/g, ''));
    const url = SITE + '/results.html?origin=Toronto%20%28YYZ%29&budget=2500&adults=' + tour.passengerPricing.adults + '&currency=' + quote.currency;
    await page.goto(url);
    await page.locator('#results').waitFor({state:'visible'});
    assert.equal(await readMoney('#summary-total'), quote.tripEstimate);
    const resultsLines = (await page.locator('#summary-list dd').allTextContents()).map(text => Number(text.replace(/[^0-9]/g, '')));
    assert.deepEqual(resultsLines, [quote.flightEstimate, quote.accommodationEstimate, quote.reserveAmount, quote.amountLeft]);
    assert.match(await page.locator('#live-note').innerText(), live ? /Live prices/ : /verification required/);
    assert.deepEqual(search, [member ? '3' : '1']);
    if (live) {
      if (await page.locator('#live-book').isVisible()) {
        await page.locator('#live-book').click();
      } else {
        await page.locator('.mobile-breakdown summary').click();
        await page.locator('.live-book-mobile').click();
      }
      await page.locator('#gv-live-booking .gvb2-total strong').waitFor();
      assert.equal(await readMoney('#gv-live-booking .gvb2-total strong'), quote.tripEstimate);
      assert.match(await page.locator('#gv-live-booking').innerText(), /local taxes paid at (?:the hotel|hotels)/i);
    } else {
      assert.equal(await page.locator('#live-book').isVisible(), false);
      assert.equal(await page.locator('#gv-live-booking').isVisible(), false);
    }
    await page.reload();
    await page.locator('#results').waitFor({state:'visible'});
    assert.equal(search.length, 2, 'reload requests a fresh quote');
    assert.equal(await readMoney('#summary-total'), quote.tripEstimate);
    const resultAttestations = attestations.length;
    const details = await page.locator('#book').getAttribute('href');
    const detailUrl = new URL(details, SITE);
    const stored = await page.evaluate(snapshot => ({
      route: localStorage.getItem('globevoy.generated.route.v2.' + snapshot),
      session: sessionStorage.getItem('globevoy.multi.route.v2'),
      handoff: window.name
    }), detailUrl.searchParams.get('snapshot'));
    for (const payload of Object.values(stored)) {
      assert.ok(payload);
      assert.doesNotMatch(payload, /nuiteeLiveRate|bookingEvidence|displayBudget|estimatedAccommodation|tripEstimate/);
    }
    await page.goto(detailUrl.href);
    await page.locator('#gv-mtd-app').waitFor({state:'visible'});
    assert.equal(await page.locator('#gv-mtd-total').innerText(), '—');
    assert.equal(await page.locator('#gv-mtd-remaining').innerText(), '—');
    assert.equal(await readMoney('#gv-mtd-budget-total'), quote.totalBudget);
    assert.match(await page.locator('#gv-mtd-live').innerText(), /verification required/);
    assert.doesNotMatch(await page.locator('#gv-mtd-timeline').innerText(), /Live rate/);
    await page.reload();
    await page.locator('#gv-mtd-app').waitFor({state:'visible'});
    assert.equal(await page.locator('#gv-mtd-total').innerText(), '—');
    assert.match(await page.locator('#gv-mtd-booking').getAttribute('href'), /results\.html/);
    assert.match(await page.locator('#gv-mtd-booking').innerText(), /Search again for live prices/);
    const bookingUrl = new URL(detailUrl);
    bookingUrl.pathname = '/booking.html';
    bookingUrl.searchParams.set('multi', 'true');
    await page.goto(bookingUrl.href);
    await page.getByRole('heading', { name:'Verify current prices before booking' }).waitFor();
    assert.equal(await page.locator('#gv-booking-v2 .gvb2-total').count(), 0);
    assert.equal(search.length, 2, 'route and booking pages do not search automatically');
    assert.equal(attestations.length, resultAttestations, 'saved pages never attest a stored quote');
    assert.deepEqual(pricing, []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

test('fresh prices render on results and saved pages retain route only', { timeout: 90000 }, async t => {
  const browser = await chromium.launch({ headless:true, executablePath:process.env.GLOBEVOY_TEST_BROWSER_PATH,
    args:['--disable-background-networking'] });
  try {
    const cases = [
      { size:1, currency:'CAD', adults:1, rooms:1, mobile:false, member:false },
      { size:2, currency:'USD', adults:3, rooms:2, mobile:true, member:true },
      { size:3, currency:'GBP', adults:2, rooms:2, mobile:false, member:true },
      ...['expired','invalid','missing','mismatch'].map(validity => ({
        size:1,currency:'CAD',adults:1,rooms:1,mobile:true,member:false,validity
      }))
    ];
    for(const options of cases) await t.test(JSON.stringify(options), () => visit(browser, fixture(options), options));
  } finally { await browser.close(); }
});

test('restored route layers, licensed media, slideshow and video work across itinerary sizes', { timeout: 85000 }, async t => {
  const places = [
    {cityId:'montego-bay-jm',city:'Montego Bay',country:'Jamaica',countryCode:'JM',airportCode:'MBJ',latitude:18.47,longitude:-77.92},
    {cityId:'fredericton-ca',city:'Fredericton',country:'Canada',countryCode:'CA',airportCode:'YFC',latitude:45.96,longitude:-66.64},
    {cityId:'lisbon-pt',city:'Lisbon',country:'Portugal',countryCode:'PT',airportCode:'LIS',latitude:38.72,longitude:-9.14}
  ];
  const browser = await chromium.launch({headless:true,executablePath:process.env.GLOBEVOY_TEST_BROWSER_PATH,args:['--disable-background-networking']});
  const cors={'access-control-allow-origin':'*'};
  try {
    for (const mobile of [false,true]) for (const size of [1,2,3]) await t.test((mobile?'mobile ':'desktop ')+size+' stops', async()=>{
      const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},
        isMobile:mobile,hasTouch:mobile,reducedMotion:'no-preference',serviceWorkers:'block'});
      const {tour}=fixture({size,currency:'CAD',adults:1,rooms:1,places});
      let search=0;
      const failures=[];
      try{
        await context.route('**/*',async route=>{
          const url=new URL(route.request().url());
          if(url.hostname==='en.wikipedia.org'){
            const title=(url.searchParams.get('page')||'').split(',')[0];
            const images=title==='Fredericton'?['river-photo.jpg','private.jpg']:title==='Montego Bay'?['beach-photo.jpg','harbor-photo.jpg']:[];
            return route.fulfill({headers:cors,json:{parse:{title,images}}});
          }
          if(url.hostname==='commons.wikimedia.org'){
            const names=(url.searchParams.get('titles')||'').split('|').filter(Boolean);
            return route.fulfill({headers:cors,json:{query:{pages:names.map(title=>({
              title,imageinfo:[{width:1280,height:720,mime:'image/jpeg',
                url:'https://'+(title.includes('river')?'thumb':'upload')+'.wikimedia.org/wikipedia/commons/fixture/'+title.slice(5),
                descriptionurl:'https://commons.wikimedia.org/wiki/'+title,
                extmetadata:{LicenseShortName:{value:title.includes('private')?'CC BY-NC 4.0':'CC BY-SA 4.0'},
                  LicenseUrl:{value:'https://creativecommons.org/licenses/by-sa/4.0/'},Artist:{value:'Fixture contributor'}}}]
            }))}}});
          }
          if(['upload.wikimedia.org','thumb.wikimedia.org'].includes(url.hostname)){
            assert.ok(!url.pathname.includes('private'), 'noncommercial image must not load');
            return route.fulfill({headers:cors,path:path.join(ROOT,'assets/images/ottawa.jpg')});
          }
          if(url.origin!==SITE)return route.abort();
          if(url.pathname==='/runtime/config.js')return route.fulfill({contentType:'text/javascript',
            body:'window.GLOBEVOY_CONFIG={apiBaseUrl:"'+SITE+'",enableLiveApi:true};'});
          if(url.pathname==='/api/generated-tour'){
            search++;
            return route.fulfill({json:{ok:true,poolMode:true,tour,tours:[tour],poolSize:1}});
          }
          if(url.pathname==='/api/booking-evidence'){
            const data=verify(route.request().postDataJSON().token,SECRET);
            return route.fulfill({json:{ok:!!data,...data}});
          }
          // Analytics v1 impressions (one per trip shown); answered like the live Lambda.
          if(url.pathname==='/api/trip-feedback')return route.fulfill({status:204,body:''});
          if(url.pathname.startsWith('/api/')){failures.push(url.pathname);return route.abort();}
          if(url.pathname.endsWith('/countries.geo.json')) await new Promise(r=>setTimeout(r,350));
          const file=localFile(url);
          if(fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
          // The production fixture includes the retained flag pack. A source
          // checkout may use the pack from its assembled frontend instead.
          if(!PACKAGED_ROOT&&url.pathname.startsWith('/assets/flags/'))return route.fulfill({status:204});
          if(!['/favicon.ico'].includes(url.pathname))failures.push(url.pathname);
          return route.abort();
        });
        const page=await context.newPage();
        page.on('pageerror',error=>failures.push(error.message));
        await page.goto(SITE+'/results.html?origin=Toronto%20%28YYZ%29&budget=2500&adults=1&currency=CAD');
        await page.locator('#results').waitFor({state:'visible'});
        await page.waitForFunction(()=>document.querySelector('.leaflet-land-pane canvas')&&document.querySelector('.leaflet-overlay-pane canvas'));
        assert.ok(await page.evaluate(()=>Number(getComputedStyle(document.querySelector('.leaflet-land-pane')).zIndex)<
          Number(getComputedStyle(document.querySelector('.leaflet-overlay-pane')).zIndex)));
        await page.waitForFunction(()=>window.GlobevoyResults.getState().playing);
        await page.waitForFunction(()=>document.querySelector('[data-photo=c0]')?.naturalWidth>0);
        assert.match(await page.locator('[data-photo=c0]').getAttribute('src'),/montego-bay\.jpg$/);
        await page.locator('button[data-city=c0]').first().click();
        await page.waitForFunction(()=>document.querySelector('#media-photo').src.includes('beach-photo')||document.querySelector('#media-photo').src.includes('harbor-photo'));
        if(size>=2){
          await page.locator('button[data-city=c1]').first().click();
          await page.locator('#media-panel .gv-photo-credit').getByText('Fixture contributor').waitFor();
          assert.match(await page.locator('[data-photo=c1]').getAttribute('src'),/river-photo/);
        }
        if(size===3){
          await page.locator('button[data-city=c2]').first().click();
          await page.waitForFunction(()=>document.querySelector('#city-video').currentSrc.endsWith('/lisbon.mp4')&&
            document.querySelector('#city-video').readyState>=2);
        }
        const details=await page.locator('#book').getAttribute('href');
        await page.goto(new URL(details,SITE).href);
        await page.locator('#gv-mtd-app').waitFor({state:'visible'});
        await page.waitForFunction(()=>document.querySelector('.gv-mtd-destination .destination-media img')?.src.endsWith('/montego-bay.jpg'));
        assert.equal(await page.locator('.gv-mtd-destination').count(),size);
        assert.equal(search,1);
        assert.deepEqual(failures,[]);
      }finally{await context.close();}
    });
  }finally{await browser.close();}
});
