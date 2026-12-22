'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const d='../../../backend/services/domain/';
const mod=require(d+'discovery/selective'),evidence=require(d+'pricing/booking-evidence');
const {attachTourPresentation}=require(d+'pricing/budget-presentation');
process.env.AWS_LAMBDA_FUNCTION_NAME='globevoy-recommendations';
process.env.BOOKING_EVIDENCE_SIGNING_KEY=require('node:crypto').randomUUID();
const origin='https://globevoy.com',query={pool:'1',__gvRequestOrigin687B:origin,currency:'CAD',budget:'2500'};
const observedAt=new Date().toISOString();
const leg=(from,to,departureDate)=>({from:{code:from},to:{code:to},departureDate,providerDateEvidence:{sourceType:'LIVE',
  observedAt,departureDate,exactDateMatch:true,productionEligible:true,providerPartyTotalAmount:250,providerCurrency:'CAD'}});
function hotel(id,n){
 return {name:id,nuiteeHotelId:id,checkIn:'2027-03-22',checkOut:'2027-03-25',estimatedStayUsd:n,
  nuiteeLiveRate:{sourceType:'LIVE',amount:n,totalUsd:n,currency:'CAD',observedAt,checkin:'2027-03-22',checkout:'2027-03-25',payAtHotelAmount:10},
  nuiteeWhitelabel:{url:'https://example.org/hotels/'+id,checkoutUrl:'https://example.org/booking?offerId='+id}};
}
const stop={city:'Lisbon',cityId:'lis',nights:3,arrivalDate:'2027-03-22',departureDate:'2027-03-25',hotel:hotel('original',700)};
const tour=attachTourPresentation({tourId:'id',fareMap:{arrivalDatesVerified:true},origin:{code:'YYZ'},totalBudgetUsd:1800,
 usableTripBudgetUsd:1620,reserveAmountUsd:180,totalHotelEstimateUsd:700,estimatedTotalUsd:1100,
 legs:[leg('YYZ','LIS','2027-03-21'),leg('LIS','YYZ','2027-03-25')],stops:[stop],cities:[stop]},query);
const pool=[500,900,2200].map(n=>({hotelName:'stay'+n,hotelId:String(n),offerId:'offer'+n,currency:'CAD',portfolioVerified:true,n}));
const post=(token,choice,host=origin)=>mod.handle({rawPath:'/api/stay-selection',headers:{origin:host,'content-type':'application/json'},
 requestContext:{http:{method:'POST'}},body:JSON.stringify({token,choice})});
async function run(){
 const main=structuredClone(tour);
 const r=await mod.run(query,async(q,opts)=>{
  assert.equal(q,query);
  mod.capture(pool,()=>pool);mod.observe(stop.hotel,{pool},o=>hotel(o.hotelId,o.n));
  opts.discoverySnapshot([tour,{...tour,stops:[{...stop,cityId:'new'}]}]);
  return {tour:main,tours:[main]};
 },{});
 assert.deepEqual(r.tour,tour);
 assert.equal(r.supplement.explore.ideas.length,1);
 return r.supplement.hotels[0];
}
test('only the signed same-stay pool can change a trip, without extra supplier requests',async()=>{
 const h=await run();
 for(const i of [1,2,0]){
  const response=await post(h.token,[i]); assert.equal(response.statusCode,200);
  const t=JSON.parse(response.body).tour;
  const proof=evidence.verify(t.bookingEvidence);
  assert.deepEqual(t.legs,tour.legs);
  assert.equal(proof.quote.cities[0].hotel.name,h.rows[0][i].name);
  assert.equal(t.displayBudget.reserveAmount,250);
  assert.equal(t.displayBudget.amountLeft,2250-500-h.rows[0][i].amount/100);
 }
});
test('overspend, missing stops, modified selections, unrelated origins and expired alternatives fail closed',async()=>{
 const h=await run();
 for(const indexes of [[],[3],[999],['1'],[1,0]])assert.equal((await post(h.token,indexes)).statusCode,409);
 assert.equal((await post('x'+h.token,[1])).statusCode,409);
 assert.equal((await post(h.token,[1],'https://example.org')).statusCode,403);
 const now=Date.now;
 try{Date.now=()=>h.until+1;assert.equal((await post(h.token,[1])).statusCode,409)}finally{Date.now=now}
});
test('an Explore failure cannot swap the selected itinerary or check another candidate',async()=>{
 let count=0;
 const wrong={...tour,stops:[{...stop,cityId:'other'}]};
 const check=async()=>{count++;return {arrivalVerified:true,tour:wrong}};
 assert.equal((await mod.verifyOne([tour],mod.shape(wrong),check)).ok,false);
 assert.equal(count,0);
 assert.equal((await mod.verifyOne([tour],mod.shape(tour),check)).ok,false);assert.equal(count,1);
});

test('selected discovery awaits both adapters before closing its metered session',async()=>{
 const {ARMS,runArm,buildCases}=require('../../performance/v55-quality-benchmark.cjs');
 const {getGeneratedTour}=require(d+'tours/generated-tour.js');
 const sample=buildCases().find(x=>x.id==='LHR|4000|GBP|couple');
 await runArm(ARMS[0],[sample],3,async(q,o)=>{
   let pool;
   const main=await getGeneratedTour(q,{...o,discoverySnapshot:x=>{pool=x.slice()}});
   assert.ok(main.tour);
   const key=mod.shape(main.tour);
   assert.ok(pool.some(x=>mod.shape(x)===key));
   const checked=await getGeneratedTour(q,{...o,selectedDiscovery:key});
   assert.ok(checked.ok);
   assert.equal(mod.shape(checked.tour),key);
   assert.ok(checked.tour.displayBudget.lineItems.exactTotal>0);
   return main;
 });
});

test('021 Explore excludes only known dated failures in this party, never a timeout or a different date',async()=>{
 const alt=structuredClone(tour);alt.stops[0].cityId='other';
 const later=structuredClone(alt);later.legs[0].departureDate='2027-03-22';
 const pending=structuredClone(alt);pending.stops[0].cityId='pending';
 const r=await mod.run(query,async(q,o)=>{
  o.discoverySnapshot([tour,alt,later,pending]);
  o.discoveryOutcome(alt,{reason:'fare-map-live-hotels-exceed-protected-budget'});
  o.discoveryOutcome(pending,{reason:'verification-deadline'});
  return {tour};
 },{});
 assert.deepEqual(r.supplement.explore.ideas.map(i=>i.key),[later,pending].map(mod.shape));
 assert.deepEqual(r.tour,tour);
});
test('021 Selected verification distinguishes pricing, timing, schedule and inventory outcomes',async()=>{
 for(const [reason,expected] of Object.entries({'verification-deadline':'timeout','fare-map-flights-not-all-live':'flight',
  'fare-map-final-business-or-date-guard':'schedule','fare-map-hotels-not-all-live':'hotel',
  'fare-map-live-total-exceeds-protected-budget':'budget','verification-provider-budget':'capacity','unrecognized':'unconfirmed'})){
  const checked=await mod.verifyOne([tour],mod.shape(tour),async()=>({reason}));
  assert.deepEqual(checked,{ok:false,reason:expected});
 }
});
test('021 analytics require consent and exclude queries and arbitrary payloads',()=>{
 const events=[],window={__gvGa4Loaded:true,gtag:(...args)=>events.push(args)};
 require('node:vm').runInNewContext(require('node:fs').readFileSync(__dirname+'/../../../frontend/scripts/explore-metrics.js','utf8'),
  {window,location:{origin,pathname:'/results.html',search:'?private'},document:{addEventListener(){}}});
 window.gvMeasure('explore_view');assert.equal(events.length,0);
 window.GlobevoyConsent={get:()=>'granted'};
 window.gvMeasure('explore_failure',true,'budget',55.9);
 window.gvMeasure('explore_open',false,'private');
 window.gvMeasure('private');
 assert.equal(events.length,2);assert.equal(events[0][2].duration_ms,56);
 assert.equal(events[0][2].outcome,'budget');assert.ok(!JSON.stringify(events).includes('private'));
});

test('021 actual rooms after a high forecast require confirmed airfare below the protected amount',()=>{
 const room=(n,currency='CAD')=>mod.canQuoteStays({currency,confirmedFlightMinor:n},query);
 assert.equal(room(210000),true);
 for(const n of [0,NaN,225000,225001])assert.equal(room(n),false);
 assert.equal(room(210000,'USD'),false);
});

test('021 encrypted selection survives shortlist churn, preserves exact dates and rejects tampering',async t=>{
 const serving=require(d+'planner-v2/public-serving');
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));
 const later=structuredClone(tour);later.legs[0].departureDate='2027-03-22';
 const r=await mod.run(query,async(q,o)=>{o.discoverySnapshot([later]);return {tour}}, {});
 const {token,ideas:[idea]}=r.supplement.explore;
 let calls=0,seen;
 const send=(value,key)=>mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},
   requestContext:{http:{method:'POST'}},body:JSON.stringify({token:value,key})},{},{},async(q,o)=>{
   calls++;seen=mod.selectedQueue([tour],o.selectedDiscovery,o.discoveryPlan);
   return {ok:false,reason:'budget'};
 });
 const res=await send(token,idea.key);
 assert.equal(JSON.parse(res.body).reason,'budget');assert.equal(calls,1);
 assert.equal(seen.length,1);assert.equal(mod.shape(seen[0]),idea.key);
 assert.equal((await send(token,mod.shape(tour))).statusCode,403);
 assert.equal((await send(token+'a',idea.key)).statusCode,403);
 assert.equal(calls,1);
 assert.deepEqual(mod.selectedQueue([],idea.key,tour),[]);
 assert.equal(mod.selectedQueue([tour,later],idea.key)[0],later);
 t.mock.method(Date,'now',()=>r.supplement.explore.until+1);
 assert.equal((await send(token,idea.key)).statusCode,410);
 assert.equal(calls,1);
});

test('021 signed airport choice takes precedence over a changed gateway on the same dates',()=>{
 const different=structuredClone(tour);different.legs[0].to.code='OPO';
 assert.equal(mod.selectedQueue([different],mod.shape(tour),tour)[0],tour);
});

test('006 likely ideas come first, and unlikely ones are left out only when eight likely ideas remain',async()=>{
 const idea=(n,flights)=>{const t=structuredClone(tour);t.stops[0].cityId='c'+n;t.totalFlightEstimateUsd=flights;t.totalHotelEstimateUsd=300;t.estimatedTotalUsd=flights+300;return t};
 const keys=async(list,env)=>{const r=await mod.run(query,async(q,o)=>{o.discoverySnapshot(list);return {tour}},{env});return r.supplement.explore.ideas.map(i=>i.key)};
 const costly=idea('x',1100),few=[costly,idea(1,400),idea(2,400)],many=[costly,...Array.from({length:8},(_,i)=>idea(i,400))];
 const on={FARE_MAP_LIKELY_FIRST:'on'};
 assert.deepEqual(await keys(few,{}),few.map(mod.shape),'off: unchanged order');
 assert.deepEqual(await keys(few,on),[few[1],few[2],costly].map(mod.shape));
 assert.deepEqual(await keys(many,on),many.slice(1).map(mod.shape));
 assert.equal((await keys(many,{})).length,9);
});
test('006 the Explore log keeps the exact failure code; the reply still holds only the category',async t=>{
 const serving=require(d+'planner-v2/public-serving');
 t.mock.method(serving,'enabled',()=>false);t.mock.method(serving,'servingPolicy',()=>({}));
 const lines=[];t.mock.method(console,'info',(...a)=>lines.push(a.join(' ')));
 const alt=structuredClone(tour);alt.stops[0].cityId='alt';
 const r=await mod.run(query,async(q,o)=>{o.discoverySnapshot([alt]);return {tour}},{});
 const {token,ideas:[i]}=r.supplement.explore;
 const res=await mod.handle({rawPath:'/api/explore-selection',headers:{origin,'content-type':'application/json'},requestContext:{http:{method:'POST'}},body:JSON.stringify({token,key:i.key})},{},{},
  async(q,o)=>mod.verifyOne([alt],o.selectedDiscovery,async()=>({reason:'fare-map-live-total-exceeds-protected-budget'})));
 assert.deepEqual(JSON.parse(res.body),{ok:false,reason:'budget'});
 const line=lines.find(x=>x.startsWith('GV_EXPLORE_021'));
 assert.match(line,/"code":"fare-map-live-total-exceeds-protected-budget"/);
 assert.ok(!line.includes(token));
});
