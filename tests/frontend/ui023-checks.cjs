// Offline QA only. No browser request is forwarded to a live service.
const { chromium } = require('../../web/node_modules/playwright');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

module.exports = ({fixture,localFile,issue,verify,SECRET,SITE,origin,tripDates}) => {
  const root = path.resolve(process.env.GV_UI_REVIEW);
  fs.mkdirSync(root,{recursive:true});
  const places = [
    ['Cairo','Egypt','EG','CAI',30.12,31.4],
    ['Dubai','United Arab Emirates','AE','DXB',25.25,55.36],
    ['Montreal','Canada','CA','YUL',45.5,-73.57],
    ['New York','United States','US','JFK',40.7,-74],
    ['Mexico City','Mexico','MX','MEX',19.43,-99.1],
    ['Cancun','Mexico','MX','CUN',21.04,-86.87],
    ['Miami','United States','US','MIA',25.8,-80.28],
    ['Montego Bay','Jamaica','JM','MBJ',18.5,-77.91],
  ].map(([city,country,countryCode,airportCode,latitude,longitude]) => ({
    cityId:airportCode.toLowerCase(),city,country,countryCode,airportCode,latitude,longitude
  }));
  const stop = c=>({...c,code:c.airportCode,lat:c.latitude,lng:c.longitude});
  function payload() {
    const build = (cities,extra=0) => {
      const {tour,quote}=fixture({size:cities.length,currency:'CAD',adults:1,rooms:1,places:cities});
      tour.displayBudget=structuredClone(quote);
      tour.tourId=cities.map(c=>c.airportCode).join('-');
      if(cities.length===1)tour.tourRole='lowest-cost';
      for (const [i,c] of tour.cities.entries()) {
        c.hotel.name=c.city+(i===0 && extra?' Park Hotel':' Central Hotel');
        c.hotel.rating=8.6;
        c.hotel.nuiteeLiveRate.rating=8.6;
      }
      if(extra){
        const b=tour.displayBudget;
        b.lineItems.stays[0].room+=extra;
        b.lineItems.exactTotal+=extra;
        b.tripEstimate+=extra;b.accommodationEstimate+=extra;b.amountLeft-=extra;
        tour.cities[0].hotel.nuiteeLiveRate.amount+=extra;
      }
      tour.bookingEvidence=issue(tour,SECRET,Date.now());
      return tour;
    };
    const tour=build(places.slice(0,2)),second=build(places.slice(2,3));
    const until=Date.now()+600000;
    const pool={tourId:tour.tourId,until,token:'local-stay',rows:tour.cities.map((c,i)=>[
      {name:c.hotel.name,room:'Double',rating:8.6,amount:(342+i)*100,fees:1200},
      {name:c.city+' Park Hotel',room:'King',rating:9,amount:(382+i)*100,fees:1200}
    ])};
    const pairs=[[0,1],[3,2],[4,5],[6,7],[4,2],[0,3],[2,7],[1,5],[2],[1]];
    const ideas=pairs.map((pair,i)=>({
      origin:stop(origin),interests:[],key:String(i),dates:tripDates.slice(0,pair.length+1),
      estimate:1040+i*70,stops:pair.map((idx,j)=>({...stop(places[idx]),nights:j?3:5,
        from:tripDates[j],to:tripDates[j+1],stay:342+j}))
    }));
    // The northeast label on this route touched the close control at phone widths.
    ideas[1].stops = ideas[1].stops.map((city,i)=>({...city,...(i
      ? {city:'Valencia',country:'Spain',countryCode:'ES',code:'VLC',lat:39.47,lng:-0.38}
      : {city:'Frankfurt',country:'Germany',countryCode:'DE',code:'FRA',lat:50.1,lng:8.68})}));
    return {changed:build(places.slice(0,2),40),tour,second,pool,ideas,
      search:{ok:true,poolMode:true,tour,tours:[tour,second],poolSize:4,poolRemaining:2,
        supplement:{hotels:[pool],explore:{token:'local-ideas',until,ideas}}}};
  }
  test('GV-UI-023 viewport review', {timeout:600000}, async t=>{
    const browser=await chromium.launch({executablePath:process.env.GLOBEVOY_TEST_BROWSER_PATH,args:['--disable-background-networking']});
    try{
      for(const width of (process.env.GV_WIDTHS||'320,375,390,430,768,1024,1440,1920').split(',').map(Number)){
        await t.test(String(width),async()=>{
          const height=({320:667,360:800,375:812,390:844,430:932,520:860,768:1024,1024:768,1440:900,1920:1080})[width];
          const ctx=await browser.newContext({viewport:{width,height},hasTouch:width<=768,isMobile:width<=768,serviceWorkers:'block'});
          await ctx.addInitScript(() => sessionStorage.setItem('globevoy.search.started.v1', '1')); // a visitor who searched from the homepage form
          const data=payload(),errors=[],calls=[];
          let release,reason;
          await ctx.route('**/*',async r=>{
            const u=new URL(r.request().url());
            if(u.origin!==SITE)return r.abort();
            const file=u.pathname;
            if(file==='/runtime/config.js')return r.fulfill({contentType:'text/javascript',body:'window.GLOBEVOY_CONFIG={apiBaseUrl:"'+SITE+'",enableLiveApi:true};'});
            if(file.startsWith('/api/')){
              calls.push(file);
              if(file==='/api/generated-tour')return r.fulfill({json:data.search});
              if(file==='/api/booking-evidence'){
                const quote=verify(r.request().postDataJSON()?.token,SECRET);
                return r.fulfill({json:{...quote,ok:!!quote}});
              }
              if(file==='/api/stay-selection'){
                const {choice}=r.request().postDataJSON();
                return r.fulfill({json:{ok:true,tour:choice[0]?data.changed:data.tour}});
              }
              if(file==='/api/explore-selection'){
                if(reason)return r.fulfill({status:503,json:{reason}});
                await new Promise(resolve=>release=resolve);
                return r.fulfill({json:{ok:true,tour:data.tour}});
              }
              return r.abort();
            }
            const disk=localFile(u);
            return fs.existsSync(disk)&&fs.statSync(disk).isFile()?r.fulfill({path:disk}):r.abort();
          });
          const page=await ctx.newPage();
          page.setDefaultTimeout(8500);
          page.on('pageerror',e=>errors.push(e.message));
          const $=s=>page.locator(s).first();
          const snap=async id=>{
            await page.waitForTimeout(180);
            await page.screenshot({path:path.join(root,width+'-'+id+'.jpg'),type:'jpeg',quality:88});
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow at '+id);
          };
          const go=async (selector,offset=0)=>{
            await page.evaluate(([s,delta])=>scrollTo({top:document.querySelector(s).getBoundingClientRect().top+scrollY-delta,behavior:'instant'}),[selector,offset]);
            await page.waitForTimeout(240);
          };
          try{
            await page.goto(SITE+'/results.html?origin=Toronto%20%28YYZ%29&budget=2500&adults=1&currency=CAD');
            await $('#results').waitFor();
            await $('.gv-switch').waitFor();
            await $('.gv-plane').waitFor({state:'attached'});
            await page.evaluate(()=>document.fonts.ready);
            await snap('01-picks');
            assert.equal(await page.locator('#option-tabs [role=tab]').count(),2);
            await go('.map-shell',20);
            const state=()=>page.evaluate(()=>window.GlobevoyResults.getState());
            await page.waitForFunction(()=>window.GlobevoyResults.getState().playing, null, {timeout:3000}).catch(()=>{});
            if(!(await state()).playing)await $('#play').click();
            await page.waitForFunction(()=>window.GlobevoyResults.getState().playing && window.GlobevoyResults.getState().elapsed>2000);
            await snap('02-route');
            assert.ok((await state()).elapsed>0);
            assert.equal(await page.locator('.route-arrow').count(),3);
            await $('#play').click();
            assert.equal((await state()).playing,false);
            const paused=(await state()).elapsed;
            await snap('03-paused');
            assert.equal((await state()).elapsed,paused);
            await $('#fit').click();
            await page.waitForTimeout(650);
            {
              const id='#map';
              assert.equal(await $(id).evaluate(n=>getComputedStyle(n).touchAction),'pan-y');
              assert.equal(await page.locator('.leaflet-control-zoom').count(),0);
              await $(id).hover();
              const top=await page.evaluate(()=>scrollY);
              await page.mouse.wheel(0,160);
              await page.waitForFunction(y=>scrollY>y,top);
            }
            await go('#destinations',70);
            await snap('04-stops');
            const angle=()=>$('.s3-chev').evaluate(n=>getComputedStyle(n,'::before').transform);
            const closed=await angle();
            await $('.s3-flight>summary').click();
            await page.waitForTimeout(300);
            assert.notEqual(await angle(),closed);
            assert.ok(await $('.s3-flight').evaluate(n=>n.open));
            assert.ok(await $('.s3-chev').evaluate(n=>parseFloat(getComputedStyle(n,'::before').width)>0 && getComputedStyle(n,'::before').display!=='inline'));
            await $('.s3-flight>summary').click();
            await page.evaluate(()=>scrollTo({top:document.body.scrollHeight,behavior:'instant'}));
            await snap('05-footer');
            await $('#gv-personalize').waitFor();
            const clearLauncher=async()=>{
              await page.waitForFunction(()=>{
                const btn=document.querySelector('#gv-personalize'),r=btn.getBoundingClientRect();
                const clear=[...document.querySelectorAll('footer.footer > *,footer .gv-social,#gv-consent,.summary-actions,.s3-save')].every(node=>{
                  const b=node.getBoundingClientRect();
                  return !b.height||r.bottom<=b.top||r.top>=b.bottom||r.right<=b.left||r.left>=b.right;
                });
                return clear&&btn.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
              });
              await $('#gv-personalize').click({trial:true});
            };
            const checkPhoneAnchor=async()=>{
              if(width>=740)return;
              const report=await page.evaluate(async()=>{
                const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
                await frame();await frame();
                const btn=document.getElementById('gv-personalize');
                const limit=document.documentElement.scrollHeight-innerHeight;
                const offsets=new Set();
                let overlaps=0;
                const controls=document.querySelectorAll(
                  'footer.footer > *,footer .gv-social,#gv-consent,#book,.summary-actions,.s3-save,.s3-swap,.hotel-change'
                );
                for(let i=0;i<=40;i++){
                  scrollTo({top:limit*Math.abs(i-20)/20,behavior:'instant'});
                  await frame();await frame();
                  const r=btn.getBoundingClientRect();
                  if(!r.height||getComputedStyle(btn).visibility==='hidden')continue;
                  offsets.add([Math.round(innerWidth-r.right),Math.round(innerHeight-r.bottom)].join(','));
                  for(const el of controls){
                    const b=el.getBoundingClientRect();
                    if(b.width&&b.height&&b.right>r.left&&b.left<r.right&&b.bottom>r.top&&b.top<r.bottom)overlaps++;
                  }
                }
                return {offsets:[...offsets],overlaps,limit};
              });
              assert.ok(report.limit>0);
              assert.equal(report.overlaps,0);
              assert.equal(report.offsets.length,1,'Preferences must return to one fixed corner while scrolling');
            };
            await checkPhoneAnchor();
            await clearLauncher();
            // Analytics is disabled on the offline host. Reproduce its fixed
            // banner geometry without starting analytics or changing consent.
            await page.evaluate(()=>{
              const banner=document.createElement('div');
              banner.id='gv-consent';
              banner.style.cssText='position:fixed;bottom:16px;left:16px;right:16px;max-width:560px;margin:auto;height:153px;z-index:2147483000';
              document.body.append(banner);
            });
            await checkPhoneAnchor();
            await clearLauncher();
            await page.evaluate(()=>document.getElementById('gv-consent').remove());
            await clearLauncher();
            const original=await $('#summary-total').innerText();
            await $('.hotel-change').click();
            await $('.hotel-dialog[open]').waitFor();
            await snap('06-hotels');
            await $('[data-review="1"]').click();
            await $('.hd-confirm').click();
            await $('.s3-swap.back').waitFor();
            assert.equal(Number((await $('#summary-total').innerText()).replace(/[^0-9]/g,'')),data.tour.displayBudget.tripEstimate+40);
            await snap('13-replaced');
            await $('.s3-swap.back').click();
            await page.waitForFunction(v=>document.querySelector('#summary-total').innerText===v,original);
            await $('.gv-switch button:last-child').click();
            await $('.xcard .xmap svg').waitFor();
            await go('.explore-list',64);
            await snap('07-explore');
            await $('.xcheck').click();
            await $('.gvx-map .xm-label').waitFor();
            await snap('08-checking');
            assert.ok(await page.evaluate(()=>{
              const c=document.querySelector('.gvx-close').getBoundingClientRect();
              const labels=[...document.querySelectorAll('.xm-label')].map(e=>e.getBoundingClientRect());
              return labels.length===3 && labels.every((r,i)=>[c,...labels.slice(0,i)].every(b=>
                r.right<b.left||r.left>b.right||r.top>b.bottom||r.bottom<b.top));
            }));
            release();
            await $('.gvx-price.is-ok').waitFor();
            await snap('09-checked');
            await $('.gvx-close').click();
            reason='service';
            await page.locator('.xcheck').nth(1).click();
            await $('.gvx-price.is-error').waitFor();
            await $('.gvx-map .xm-label').waitFor();
            assert.ok(await page.evaluate(()=>{
              const x=document.querySelector('.gvx-close').getBoundingClientRect();
              const city=[...document.querySelectorAll('.xm-label')].find(n=>n.textContent==='Frankfurt');
              const r=city.getBoundingClientRect();
              return r.right<x.left||r.top>x.bottom;
            }));
            await snap('12-retry');
            reason='expired';
            await $('.gvx-btn:not(.is-ghost)').click();
            await $('.gvx-foot a[href="./index.html"]').waitFor();
            assert.equal(new URL(await $('.gvx-foot a').evaluate(a=>a.href)).pathname,'/index.html');
            await $('.gvx-close').click();
            await page.getByRole('button',{name:'Single-city'}).click();
            assert.equal(await page.locator('.xcard').count(),2);
            await page.getByRole('button',{name:'Any trip'}).click();
            await $('.xcheck').click();
            assert.equal(await $('.gvx-btn.is-primary').innerText(),'Continue to trip details');
            await $('.gvx-btn.is-primary').click();
            await $('#gv-mtd-app').waitFor();
            await $('#trip-budget > summary').click();
            await go('#trip-budget',240);
            await snap('10-costs');
            assert.equal(await $('#map').evaluate(n=>getComputedStyle(n).touchAction),'pan-y');
            assert.equal(await page.locator('.leaflet-control-zoom').count(),0);
            assert.ok(await $('#trip-fit').isHidden());
            assert.equal(await $('#gv-mtd-sumtotal').innerText(),original);
            await $('#gv-mtd-booking').click();
            await $('#gv-booking-v2 .gvb2-total strong').waitFor();
            await snap('11-booking');
            assert.equal(calls.filter(x=>x.endsWith('generated-tour')).length,1);
            assert.equal(calls.filter(x=>x.endsWith('stay-selection')).length,2);
            assert.equal(calls.filter(x=>x.endsWith('explore-selection')).length,3);
            assert.deepEqual(errors,[]);
          }catch(e){
            console.log(width,errors,calls,await page.locator('body').innerText().then(s=>s.slice(0,200)));
            await page.screenshot({path:path.join(root,width+'-error.jpg')});
            throw e;
          }finally{release?.();await ctx.close()}
        });
      }
    }finally{await browser.close()}
  });
};
