'use strict';
// GV-EXPLORE-HOTELS-001: hotel checks of Explore More that failed for a passing reason. Offline: invented supplier replies.
const {test}=require('node:test'),assert=require('node:assert/strict');
const d='../../backend/services/domain/';
const recovery=require(d+'discovery/hotel-recovery');
const {applyNuiteeLiveStays,prefetchNuiteeStays}=require(d+'live-fares/nuitee-live-stays');
const {createVerificationSession}=require(d+'live-fares/verification-session');

const ENV={ENABLE_NUITEE_LIVE_STAYS:'true',NUITEE_SECRET_ID:'example'},QUERY={currency:'CAD',budget:'2500',adults:'2',rooms:'1',origin:'YYZ'};
const secret=async()=>JSON.stringify({apiKey:'prod_test_not_real'});
const tour=()=>({legs:[['YYZ','LIS','2027-03-12'],['LIS','BUD','2027-03-16'],['BUD','YYZ','2027-03-20']].map(([a,b,departureDate])=>({from:{code:a},to:{code:b},departureDate,estimatedTransportUsd:300})),
 stops:[{city:'Lisbon',countryCode:'PT',nights:4,hotel:{estimatedStayUsd:400}},{city:'Budapest',countryCode:'HU',nights:4,hotel:{estimatedStayUsd:350}}]});
const hotel=(id,rating,amount)=>({content:{id,name:'Hotel '+id,rating},rate:{hotelId:id,roomTypes:[{offerId:'offer-'+id,offerRetailRate:{amount,currency:'CAD'},rates:[{name:'Double Room',adultCount:2,childCount:0,retailRate:{total:[{amount,currency:'CAD'}],taxesAndFees:[]},cancellationPolicies:{refundableTag:'RFN'}}]}]}});
const reply=(list,status=200)=>({status,text:async()=>JSON.stringify({data:list.map(h=>h.rate),hotels:list.map(h=>h.content)})}),failed=(status,code)=>({status,text:async()=>JSON.stringify({error:{code}})});
// answers: city -> what each request for it gets, in order; the last one repeats.
function supplier(answers){const sent=[];return {sent,count:c=>sent.filter(b=>b.cityName===c).length,fetch:async(url,init)=>{const b=JSON.parse(init.body);sent.push(b);const list=answers[b.cityName],x=list[Math.min(list.length,sent.filter(s=>s.cityName===b.cityName).length)-1],v=typeof x==='function'?x(b):x;if(v instanceof Error)throw v;return v;}};}
const good=n=>reply([hotel('h'+n,8.2,n)]);
async function price(answers,{retry=recovery.createRetry({pauseMs:0}),session=createVerificationSession({deadlineMs:5000,maxSends:20}),timeoutMs=500,query=QUERY,...more}={}){
 const s=supplier(answers),rateCache=new Map();let r;
 await session.verify(tour(),{verifyFlights:async()=>({}),verifyStays:async(t,f,verification)=>{r=await applyNuiteeLiveStays(tour(),query,{env:ENV,getSecretValue:secret,fetch:s.fetch,rateCache,verification,timeoutMs,stayRetry:retry,...more});return {};}});session.close();
 return {...s,...r,failures:recovery.failuresOf(r.summary.rows)};
}

test('every part is off unless its own setting says on',()=>{
 for(const f of ['on','marginOn','alternativesOn'])assert.equal(recovery[f]({}),false);
 assert.equal(recovery.on({EXPLORE_HOTEL_RECOVERY:'on'}),true);assert.equal(recovery.marginOn({EXPLORE_HOTEL_MARGIN:' ON '}),true);assert.equal(recovery.alternativesOn({EXPLORE_HOTEL_ALTERNATIVES:'on'}),true);
 assert.equal(recovery.on({EXPLORE_HOTEL_MARGIN:'on',EXPLORE_HOTEL_ALTERNATIVES:'on'}),false);
});
test('without a retry policy a lost answer is asked once, as today',async()=>{
 const r=await price({Lisbon:[TypeError('fetch failed'),good(500)],Budapest:[good(400)]},{retry:undefined,stayRetry:undefined});
 assert.equal(r.sent.length,2);assert.equal(r.summary.appliedCount,1);assert.equal(r.summary.rows[0].failure,undefined);
});
test('a lost answer is asked again once, only for that stay',async()=>{
 const r=await price({Lisbon:[TypeError('fetch failed'),good(500)],Budapest:[good(400)]});
 assert.deepEqual([r.count('Lisbon'),r.count('Budapest'),r.summary.appliedCount],[2,1,2]);assert.equal(r.tour.stops[0].hotel.nuiteeLiveRate.amount,500);assert.deepEqual(r.failures,[]);
});
test('a slow answer is stopped and asked again once',async()=>{
 const r=await price({Lisbon:[good(500)],Budapest:[good(400)]},{timeoutMs:40,fetch:(()=>{let n=0;return async(url,init)=>{const b=JSON.parse(init.body);if(b.cityName==='Lisbon'&&!n++)return new Promise((_,no)=>init.signal.addEventListener('abort',()=>no(Error('aborted'))));return good(450);};})()});
 assert.equal(r.summary.appliedCount,2);
});
test('a supplier fault is asked again once; a second fault ends it',async()=>{
 for(const bad of [failed(503),failed(500,4011),{status:200,text:async()=>'{"oops":1}'}]){const r=await price({Lisbon:[bad],Budapest:[good(400)]});assert.equal(r.count('Lisbon'),2);assert.deepEqual(r.failures,['service']);assert.equal(recovery.reasonOf(r.failures),'service');}
});
test('no second request where it cannot help',async()=>{
 const none={status:200,text:async()=>JSON.stringify({data:[]})};
 for(const [answer,why] of [[failed(404,2001),'hotel'],[none,'hotel'],[failed(429,4290),'capacity'],[failed(401),'service'],[failed(400,4002),'service']]){
  const r=await price({Lisbon:[answer,good(1)],Budapest:[good(400)]});assert.equal(r.count('Lisbon'),1,why);assert.deepEqual(r.failures,[why]);}
});
test('a quota refusal is not a supplier fault and is never asked again',async()=>{
 let asked=0;const env={...ENV,NUITEE_QUOTA_KILL:'on'},r=await applyNuiteeLiveStays(tour(),QUERY,{env,getSecretValue:secret,fetch:async()=>{asked++;return good(1);},rateCache:new Map(),stayRetry:recovery.createRetry({pauseMs:0})});
 assert.equal(asked,0);assert.deepEqual(recovery.failuresOf(r.summary.rows),['capacity','capacity']);
});
test('the request limit and the time limit of the check still hold',async()=>{
 const full=await price({Lisbon:[TypeError('fetch failed')],Budapest:[good(400)]},{session:createVerificationSession({deadlineMs:5000,maxSends:2})});assert.equal(full.sent.length,2);
 const late=await price({Lisbon:[TypeError('fetch failed')],Budapest:[good(400)]},{session:createVerificationSession({deadlineMs:1000,maxSends:20})});assert.equal(late.count('Lisbon'),1);
});
test('hotels asked early count as the first request',async()=>{
 const s=supplier({Lisbon:[TypeError('fetch failed')],Budapest:[good(400)]}),options={env:ENV,getSecretValue:secret,fetch:s.fetch,rateCache:new Map(),stayRetry:recovery.createRetry({pauseMs:0})};
 assert.equal(await prefetchNuiteeStays(tour(),QUERY,options),2);await new Promise(r=>setTimeout(r,20));const r=await applyNuiteeLiveStays(tour(),QUERY,options);
 assert.equal(s.count('Lisbon'),2);assert.equal(s.count('Budapest'),1,'the answer that came is used');assert.equal(r.summary.appliedCount,1);
});
test('the reason a customer gets: no room wins over a passing fault',()=>{
 assert.equal(recovery.reasonOf(['timeout','hotel']),'hotel');assert.equal(recovery.reasonOf(['service','timeout']),'timeout');assert.equal(recovery.reasonOf(['capacity','service']),'capacity');assert.equal(recovery.reasonOf([]),null);
});
test('other hotels: a second page, well rated and at the wanted standard only, and the cheaper answer wins',async()=>{
 const page=(first,second)=>[b=>reply(b.offset?second:first)],more={index:0};
 const a=await price({Lisbon:page([hotel('lp0a',8,900)],[hotel('lp0b',6.1,200),hotel('lp0c',7.4,600)]),Budapest:[good(400)]},{moreHotels:more});
 assert.deepEqual([a.tour.stops[0].hotel.nuiteeHotelId,a.count('Lisbon'),a.count('Budapest')],['lp0c',2,1]);assert.equal(a.sent.find(b=>b.offset).offset,20);
 const b=await price({Lisbon:page([hotel('lp0a',8,900)],[hotel('lp0b',9,950)]),Budapest:[good(400)]},{moreHotels:more});assert.equal(b.tour.stops[0].hotel.nuiteeHotelId,'lp0a');
 const c=await price({Lisbon:page([hotel('lp0a',8,900)],[]),Budapest:[good(400)]},{moreHotels:more});assert.equal(c.summary.appliedCount,2,'no other hotel: the first answer stays');assert.equal(c.count('Lisbon'),2);
 assert.equal(recovery.goodEnough({rating:8.5,starRating:3},{hotelMinStars:'4'}),false);assert.equal(recovery.goodEnough({rating:8.5,starRating:4},{hotelMinStars:'4',hotelMinReviewScore:'8'}),true);assert.equal(recovery.goodEnough({rating:null},{}),false);
});
test('other hotels: never a hostel in place of a hotel, also for one traveller',async()=>{
 const one={content:{id:'lp0h',name:'Sunny Hostel',rating:9.1,starRating:1},rate:{...hotel('lp0h',9.1,300).rate}},solo=h=>{const c=structuredClone(h);c.rate.roomTypes[0].rates[0].adultCount=1;return c;};
 const a=await price({Lisbon:[b=>reply(b.offset?[solo(one)]:[solo(hotel('lp0a',8,900))])],Budapest:[reply([solo(hotel('h4',8.2,400))])]},{moreHotels:{index:0},env:{...ENV,NUITEE_HOTEL_CLASS:'on'},query:{...QUERY,adults:'1'}});
 assert.deepEqual([a.tour.stops[0].hotel.nuiteeHotelId,a.count('Lisbon')],['lp0a',2]);
});
test('other hotels: the stars of every stay are known, and a minimum the customer set holds for the whole trip',async()=>{
 const starred=(h,starRating)=>({...h,content:{...h.content,starRating}}),query={...QUERY,hotelMinStars:'4',hotelMinReviewScore:'8'};
 const ask=budapest=>price({Lisbon:[b=>reply(b.offset?[starred(hotel('lp0b',9,500),3),starred(hotel('lp0c',8.4,600),4)]:[starred(hotel('lp0a',8.1,900),4)])],Budapest:[reply([budapest])]},{moreHotels:{index:0},query});
 const a=await ask(starred(hotel('h4',8.2,400),4)),b=await ask(starred(hotel('h4',8.2,400),3)),c=await ask(starred(hotel('h4',7.6,400),5));
 assert.equal(a.tour.stops[0].hotel.nuiteeHotelId,'lp0c');assert.deepEqual([a,b,c].map(r=>recovery.meets(r.tour,query)),[true,false,false]);assert.equal(recovery.meets(b.tour,QUERY),true,'no minimum asked: nothing to check');
});
test('which stay to ask other hotels for: the dearest, and only when the trip is nearly affordable',()=>{
 const t=(total,...stays)=>({displayBudget:{lineItems:{exactTotal:total}},stops:stays.map(amount=>({hotel:{nuiteeLiveRate:{amount,payAtHotelAmount:0}}}))});
 assert.equal(recovery.otherHotels(t(2400,300,900),{limitMinor:225000}).index,1);assert.equal(recovery.otherHotels(t(2900,300,900),{limitMinor:225000}),null);assert.equal(recovery.otherHotels(t(2200,300,900),{limitMinor:225000}),null);
});

const observedAt=new Date().toISOString(),fullTour=(flights,rooms,fee=0)=>({displayBudget:{lineItems:{exactTotal:flights*2+rooms+fee}},stops:[{arrivalDate:'2027-03-21',departureDate:'2027-03-25',hotel:{livePriceVerified:true,nuiteeLiveRate:{sourceType:'LIVE',currency:'CAD',amount:rooms,payAtHotelAmount:fee,checkin:'2027-03-21',checkout:'2027-03-25',observedAt}}}],
 legs:['2027-03-21','2027-03-25'].map(departureDate=>({departureDate,liveFareVerified:true,providerDateEvidence:{sourceType:'LIVE',exactDateMatch:true,departureDate,providerCurrency:'CAD',providerPartyTotalAmount:flights,observedAt}}))});
test('an over-budget trip keeps its complete live price, marked as not affordable',()=>{
 const v=recovery.overBudget(fullTour(600,1300,20),{currency:'CAD',limitMinor:225000});
 assert.deepEqual({...v,observedAt:0,validUntil:0},{affordable:false,currency:'CAD',flights:1200,hotels:1320,total:2520,limit:2250,over:270,observedAt:0,validUntil:0});assert.equal(v.validUntil,Date.parse(observedAt)+30*60000);
});
test('anything unverified, incomplete, old or affordable gives no such record',()=>{
 const o={currency:'CAD',limitMinor:225000},change=f=>{const t=fullTour(600,1300);f(t);return recovery.overBudget(t,o);};
 assert.equal(recovery.overBudget(fullTour(400,700),o),null);
 for(const f of [t=>{t.legs[0].liveFareVerified=false;},t=>{t.legs[1].providerDateEvidence.exactDateMatch=false;},t=>{delete t.stops[0].hotel.nuiteeLiveRate;},t=>{t.stops[0].hotel.nuiteeLiveRate.checkin='2027-03-22';},t=>{t.stops[0].hotel.nuiteeLiveRate.currency='USD';},t=>{t.stops[0].hotel.nuiteeLiveRate.payAtHotelAmount=null;},t=>{t.legs.pop();},t=>{t.legs[0].providerDateEvidence.observedAt=new Date(Date.now()-31*60000).toISOString();},t=>{t.displayBudget={};}])assert.equal(change(f),null,String(f));
});

const C=require(d+'trip-bank/compete');
test('cities whose hotels cost far more than the model: a lower chance and a higher estimate, other trips as before',()=>{
 const t={stops:[{cityId:'cairo-eg'}],legs:[{departureDate:'2027-03-01',estimatedTransportUsd:300},{departureDate:'2027-03-08',estimatedTransportUsd:300}],totalHotelEstimateUsd:500,usableTripBudgetUsd:1500};
 const ratios=new Map([['cairo_eg',{ratio:1.98}],['lisbon_pt',{ratio:0.98}]]),other={...t,stops:[{cityId:'lisbon-pt'}]};
 const dear=recovery.dearCities(ratios),now=C.odds({}),careful=C.odds({dear});
 assert.ok(careful(t)<now(t)-0.1);assert.equal(careful(other),now(other));
 const x=o=>C.explore({adults:1,chance:C.odds(o),value:()=>1,home:'',...o});assert.ok(x({dear}).estimate(t).usd>x({}).estimate(t).usd);assert.equal(x({dear}).estimate(other).usd,x({}).estimate(other).usd);
});
