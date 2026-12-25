'use strict';
const {test,afterEach}=require('node:test'),assert=require('node:assert/strict');
const d='../../../backend/services/domain/',mod=require(d+'discovery/selective'),{reprice,collector}=require(d+'discovery/live-evidence');
const {attachTourPresentation}=require(d+'pricing/budget-presentation');
process.env.AWS_LAMBDA_FUNCTION_NAME='globevoy-recommendations';process.env.BOOKING_EVIDENCE_SIGNING_KEY=require('node:crypto').randomUUID();
afterEach(()=>{delete process.env.FARE_MAP_EXPLORE_LIVE_REUSE});
const query={pool:'1',__gvRequestOrigin687B:'https://globevoy.com',currency:'USD',budget:'2000'};
const make=(city,flights,hotels,day='2027-03-21')=>{const stop={city,cityId:city,nights:4,arrivalDate:day,departureDate:'2027-03-25',hotel:{estimatedStayUsd:hotels}};
 return attachTourPresentation({tourId:city+day,origin:{code:'YYZ',city:'Toronto'},totalBudgetUsd:2000,usableTripBudgetUsd:1800,reserveAmountUsd:200,totalHotelEstimateUsd:hotels,
  totalFlightEstimateUsd:flights*2,estimatedTotalUsd:flights*2+hotels,stops:[stop],cities:[stop],
  legs:[['YYZ',city,day],[city,'YYZ','2027-03-25']].map(([a,b,date])=>({from:{code:a},to:{code:b},departureDate:date,estimatedTransportUsd:flights}))},query)};
const live=(t,amount,over={})=>({...t,legs:t.legs.map(l=>({...l,providerDateEvidence:{sourceType:'LIVE',productionEligible:true,exactDateMatch:true,departureDate:l.departureDate,providerCurrency:'USD',providerPartyTotalAmount:amount,...over}}))});
const shown=make('LIS',300,500);
const gallery=async(pool,fares)=>(await mod.run(query,async(q,o)=>{o.discoverySnapshot(pool);
 for(const [t,amount,over] of fares){o.discoveryFares?.(live(t,amount,over));o.discoveryOutcome(t,{stage:'flights',reason:'fare-map-live-total-exceeds-protected-budget'})}return {tour:structuredClone(shown)}},{})).supplement.explore?.ideas||[];
test('switched off, the gallery is unchanged: the old estimate stays',async()=>{
 const a=make('FCO',300,600),ideas=await gallery([a],[[a,700]]);assert.equal(ideas[0].estimate,1200);assert.ok(!('liveFlights' in ideas[0]));
});
test('switched on: new price shown, clear misses replaced, exact dates only',async()=>{
 process.env.FARE_MAP_EXPLORE_LIVE_REUSE='on';
 const near=make('FCO',300,600),miss=make('CDG',300,600),other=make('CDG',300,600,'2027-03-20'),plain=make('MAD',250,500);
 const ideas=await gallery([near,miss,other,plain],[[near,650],[miss,800]]),by=c=>ideas.filter(i=>i.stops[0].city===c);
 assert.equal(by('FCO')[0].estimate,1900);assert.equal(by('FCO')[0].liveFlights,'all'); // 1,300 live + 600 hotels: over 1,800, may still fit
 assert.deepEqual(by('CDG').map(i=>i.dates[0]),['2027-03-20']);                       // 1,600 live leaves 200 for a 600 stay
 assert.equal(by('CDG')[0].estimate,800+300+600);assert.equal(by('CDG')[0].liveFlights,'some'); // shares only the flight home
 assert.equal(by('MAD')[0].estimate,1000);assert.ok(!by('MAD')[0].liveFlights);
});
test('estimates, other currencies and other dates are never taken for live prices',()=>{
 const t=make('FCO',300,600),c=collector();for(const o of [{sourceType:'CACHED'},{providerCurrency:'EUR'},{exactDateMatch:false},{productionEligible:false},{departureDate:'2027-01-01'},{providerPartyTotalAmount:0}])c.observe(live(t,900,o),'USD');
 assert.equal(c.fares.size,0);assert.deepEqual(reprice(t,c.fares,1,1800),{known:0,all:false,delta:0,drop:false,unlikely:false});
});
test('trips that will probably not fit go last and none is lost',async()=>{
 process.env.FARE_MAP_EXPLORE_LIVE_REUSE='on';const tight=make('NRT',650,480),easy=make('MAD',250,500);
 assert.deepEqual((await gallery([tight,easy],[])).map(i=>i.stops[0].city),['MAD','NRT']);
});
