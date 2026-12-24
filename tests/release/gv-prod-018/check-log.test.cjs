'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const d='../../../backend/services/domain/',mod=require(d+'discovery/selective');
const {attachTourPresentation}=require(d+'pricing/budget-presentation');
process.env.AWS_LAMBDA_FUNCTION_NAME='globevoy-recommendations';process.env.BOOKING_EVIDENCE_SIGNING_KEY=require('node:crypto').randomUUID();
const origin='https://globevoy.com',query={pool:'1',__gvRequestOrigin687B:origin,currency:'CAD',budget:'2500',sid:'0123456789abcdef0123456789abcdef'};
const make=city=>{const stop={city,cityId:city+'-xx',nights:4,arrivalDate:'2027-03-21',departureDate:'2027-03-25',hotel:{estimatedStayUsd:500}};
 return attachTourPresentation({tourId:city,origin:{code:'YYZ'},totalBudgetUsd:1800,usableTripBudgetUsd:1620,reserveAmountUsd:180,totalHotelEstimateUsd:500,totalFlightEstimateUsd:600,estimatedTotalUsd:1100,stops:[stop],cities:[stop],
  legs:[['YYZ','FCO','2027-03-21'],['FCO','YYZ','2027-03-25']].map(([a,b,departureDate])=>({from:{code:a},to:{code:b},departureDate,estimatedTransportUsd:300}))},query)};
const serving=require(d+'planner-v2/public-serving');
// One search, then one check on its card; returns the reply and the log line.
async function check(t,generate,change=x=>x){
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));
 const lines=[];t.mock.method(console,'info',(...a)=>lines.push(a));
 const search=await mod.run(query,async(q,o)=>{o.discoverySnapshot([make('rome')]);return {tour:make('lisbon')}},{});
 const {token,ideas:[idea]}=search.supplement.explore;
 const res=await mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},requestContext:{http:{method:'POST'}},
  body:JSON.stringify({token:change(token),key:idea.key})},{},{},generate);
 const line=lines.filter(a=>a[0]==='GV_EXPLORE_021');assert.equal(line.length,1);
 return {res,idea,text:line[0][1],log:JSON.parse(line[0][1])};
}
const failing=row=>async(q,o)=>mod.verifyOne([o.discoveryPlan],o.selectedDiscovery,async()=>row);
test('a failed check records the trip, what was shown and the live flight result',async t=>{
 const {res,idea,log,text}=await check(t,failing({reason:'fare-map-live-total-exceeds-protected-budget',stage:'flights',
  verification:{attempt:{stage:'flights',flightOutcome:'ok',live:{currency:'CAD',confirmedFlightMinor:180000,hotelsUsd:777,totalMinor:314159}}}}));
 assert.equal(res.statusCode,409);assert.deepEqual(JSON.parse(res.body),{ok:false,reason:'budget'}); // the reply is unchanged
 assert.deepEqual([log.statusCode,log.reason,typeof log.elapsedMs],[409,'budget','number']);
 assert.match(log.searchId,/^s_[0-9a-f]+$/);assert.equal(log.position,1);assert.deepEqual(log.shown,{estimate:idea.estimate,currency:'CAD',liveFlights:'none'});
 assert.deepEqual(log.trip,{cities:['rome-xx'],legs:[{from:'YYZ',to:'FCO'},{from:'FCO',to:'YYZ'}],nights:4,planned:{flightsUsd:600,hotelsUsd:500,totalUsd:1100}});
 assert.deepEqual(log.check,{stage:'flights',code:'fare-map-live-total-exceeds-protected-budget',flights:'ok',currency:'CAD',confirmedFlightMinor:180000,flightPctOfLimit:80,roomsPriced:false});
 for(const secret of ['2027-','2500','2250','777','314159',query.sid])assert.ok(!text.includes(secret),secret); // dates, budget, live hotel price, session
});
test('a schedule failure records which rules failed',async t=>{
 const {log}=await check(t,failing({reason:'fare-map-final-business-or-date-guard',stage:'itinerary',guardReasons:['short-stay','<script>']}));
 assert.equal(log.reason,'schedule');assert.deepEqual(log.check.rules,['short-stay']);
});
test('a check that ends early still names the trip; a bad or altered offer names none',async t=>{
 const early=await check(t,async()=>({ok:false,reason:'timeout'}));assert.equal(early.res.statusCode,504);assert.deepEqual(early.log.trip.cities,['rome-xx']);assert.ok(!early.log.check);
 const bad=await check(t,()=>assert.fail('no check'),x=>'a'+x);assert.equal(bad.res.statusCode,403);assert.deepEqual(Object.keys(bad.log),['statusCode','reason','elapsedMs']);
});
test('a logging error never reaches the customer',async t=>{
 const {res}=await check(t,failing({reason:'fare-map-live-total-exceeds-protected-budget',verification:{attempt:{get live(){throw Error('broken')}}}}));
 assert.equal(res.statusCode,409);assert.equal(JSON.parse(res.body).reason,'budget');
});
test('the real engine fills the live part, on simulated suppliers',async t=>{
 const {ARMS,runArm,buildCases}=require('../../performance/v55-quality-benchmark.cjs'),{getGeneratedTour}=require(d+'tours/generated-tour.js');
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));
 const lines=[];t.mock.method(console,'info',(...a)=>lines.push(a));let ideas=[];
 await runArm(ARMS[0],buildCases(),3,async(q,o)=>{
  // A browser sends every field as text.
  const web=Object.fromEntries(Object.entries(q).map(([k,v])=>[k,String(v)]));
  const main=await mod.run({...web,__gvRequestOrigin687B:origin},getGeneratedTour,o),x=main.supplement?.explore;
  for(const i of x?.ideas||[]){ideas.push(i);await mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},requestContext:{http:{method:'POST'}},
   body:JSON.stringify({token:x.token,key:i.key})},{},{},(query,extra)=>getGeneratedTour(query,{...o,...extra}));}
  return main;});
 const logs=lines.filter(a=>a[0]==='GV_EXPLORE_021').map(a=>JSON.parse(a[1]));
 assert.ok(logs.length>0);assert.equal(logs.length,ideas.length);
 for(const l of logs){assert.ok(l.trip.cities.every(Boolean)&&l.trip.legs.every(x=>x.from&&x.to));assert.ok(l.check.code);
  if(l.reason==='priced'){assert.equal(l.check.code,'ok');assert.ok(l.check.confirmedFlightMinor>0&&l.check.flightPctOfLimit<=100&&l.check.roomsPriced)}}
});
