'use strict';
// GV-EXPLORE-HOTELS-001: what the Explore More endpoint answers. Offline, no supplier.
const {test}=require('node:test'),assert=require('node:assert/strict');
const d='../../../backend/services/domain/',mod=require(d+'discovery/selective');
const {attachTourPresentation}=require(d+'pricing/budget-presentation');
process.env.AWS_LAMBDA_FUNCTION_NAME='globevoy-recommendations';process.env.BOOKING_EVIDENCE_SIGNING_KEY=require('node:crypto').randomUUID();
const origin='https://globevoy.com',query={pool:'1',__gvRequestOrigin687B:origin,currency:'CAD',budget:'2500'};
const make=city=>{const stop={city,cityId:city+'-xx',nights:4,arrivalDate:'2027-03-21',departureDate:'2027-03-25',hotel:{estimatedStayUsd:500}};
 return attachTourPresentation({tourId:city,origin:{code:'YYZ'},totalBudgetUsd:1800,usableTripBudgetUsd:1620,reserveAmountUsd:180,totalHotelEstimateUsd:500,totalFlightEstimateUsd:600,estimatedTotalUsd:1100,stops:[stop],cities:[stop],
  legs:[['YYZ','FCO','2027-03-21'],['FCO','YYZ','2027-03-25']].map(([a,b,departureDate])=>({from:{code:a},to:{code:b},departureDate,estimatedTransportUsd:300}))},query)};
const serving=require(d+'planner-v2/public-serving');
async function offer(t,setting='on'){
 process.env.EXPLORE_HOTEL_RECOVERY=setting;t.after(()=>{delete process.env.EXPLORE_HOTEL_RECOVERY;});
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));const lines=[];t.mock.method(console,'info',(...a)=>lines.push(a));
 const search=await mod.run(query,async(q,o)=>{o.discoverySnapshot([make('rome')]);return {tour:make('lisbon')}},{}),{token,ideas:[idea]}=search.supplement.explore;let checks=0;
 const click=async row=>{const r=await mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},requestContext:{http:{method:'POST'}},body:JSON.stringify({token,key:idea.key})},{},{},
  async(q,o)=>{checks++;return mod.verifyOne([o.discoveryPlan],o.selectedDiscovery,async()=>row)});return {status:r.statusCode,body:JSON.parse(r.body),log:JSON.parse(lines.filter(a=>a[0]==='GV_EXPLORE_021').at(-1)[1])}};
 return {click,checks:()=>checks};
}
const hotels=stayFailures=>({reason:'fare-map-hotels-not-all-live',verification:{attempt:{stage:'stays',live:{},stayFailures}}});
const verified=(ms=0)=>({affordable:false,currency:'CAD',flights:1200,hotels:1321,total:2521,limit:2250,over:271,observedAt:Date.now()-ms,validUntil:Date.now()-ms+30*60000});
const over=v=>({reason:'fare-map-live-hotels-exceed-protected-budget',stage:'final-budget',verified:v,verification:{attempt:{stage:'stays',live:{currency:'CAD',confirmedFlightMinor:120000,allStaysQuoted:true}}}});
test('a passing hotel fault offers the page\'s own "try again"; a real "no room" does not',async t=>{
 const o=await offer(t);
 for(const [f,status,reason] of [[['timeout'],504,'timeout'],[['service'],503,'service'],[['capacity'],503,'capacity'],[['hotel'],409,'hotel'],[['timeout','hotel'],409,'hotel']]){const r=await o.click(hotels(f));assert.deepEqual([r.status,r.body],[status,{ok:false,reason}]);}
 assert.equal(o.checks(),5,'none of these is remembered');
 assert.equal((await o.click(hotels(undefined))).body.reason,'hotel','without details: as before');
});
test('over budget stays "over budget", with the verified price and never as a trip that can be booked',async t=>{
 const o=await offer(t),r=await o.click(over(verified()));assert.equal(r.status,409);assert.deepEqual([r.body.ok,r.body.reason,r.body.verified.affordable,r.body.verified.total],[false,'budget',false,2521]);
 assert.equal('tour' in r.body||JSON.stringify(r.body).includes('bookingEvidence'),false);assert.equal(r.log.verifiedOver,'5-15%');for(const secret of ['1321','2521','271'])assert.ok(!JSON.stringify(r.log).includes(secret));
});
test('the same offer again uses the confirmed answer without a new check, until it is old',async t=>{
 const o=await offer(t),first=await o.click(over(verified())),again=await o.click(over(verified()));assert.equal(o.checks(),1);assert.deepEqual(again.body,first.body);assert.equal(again.log.reused,true);
 const now=Date.now;try{Date.now=()=>now()+9.5*60000;await o.click(over(verified()));assert.equal(o.checks(),1);}finally{Date.now=now;}
 const old=await offer(t);await old.click(over(verified(29.99*60000)));await new Promise(r=>setTimeout(r,700));await old.click(over(verified()));assert.equal(old.checks(),2,'older evidence is not used');
});
test('over budget without a complete live price is not remembered and shows no price',async t=>{
 const o=await offer(t);for(let i=0;i<2;i++)assert.deepEqual((await o.click(over(undefined))).body,{ok:false,reason:'budget'});assert.equal(o.checks(),2);
});
test('switched off: the answers of today',async t=>{
 const o=await offer(t,'');assert.deepEqual((await o.click(over(verified()))).body,{ok:false,reason:'budget'});await o.click(over(verified()));assert.equal(o.checks(),2);assert.equal((await o.click(hotels(['timeout']))).body.reason,'hotel');
});
test('a minimum star or review score of the search also holds for its Explore cards',async t=>{
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));t.mock.method(console,'info',()=>{});t.after(()=>{delete process.env.EXPLORE_HOTEL_ALTERNATIVES;});
 const asked=async setting=>{process.env.EXPLORE_HOTEL_ALTERNATIVES=setting;const search=await mod.run({...query,hotelMinStars:'4',hotelMinReviewScore:'8'},async(q,o)=>{o.discoverySnapshot([make('rome')]);return {tour:make('lisbon')}},{}),{token,ideas:[idea]}=search.supplement.explore;let got;
  await mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},requestContext:{http:{method:'POST'}},body:JSON.stringify({token,key:idea.key})},{},{},async(q,o)=>{got=[q.hotelMinStars,q.hotelMinReviewScore];return mod.verifyOne([o.discoveryPlan],o.selectedDiscovery,async()=>hotels(['hotel']))});return got;};
 assert.deepEqual(await asked('on'),['4','8']);assert.deepEqual(await asked(''),[undefined,undefined],'switched off: as today');
});
