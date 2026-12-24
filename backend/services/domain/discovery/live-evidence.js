'use strict';
// GV-EXPLORE-PRICE-001 (FARE_MAP_EXPLORE_LIVE_REUSE=on, off by default). Reuses flight prices this same search
// already bought to update Explore More estimates. It never contacts a supplier.
const enabled=()=>String(process.env.FARE_MAP_EXPLORE_LIVE_REUSE||'').trim().toLowerCase()==='on';
// Past checks: when the money left after live flights covered under 60% of the destination's hotel
// estimate, 1 of 30 trips still fitted. Between 60% and 100%, 43 of 60 did, so those stay, at the new price.
const HOTEL_SHARE=0.6;
// Median live / saved flight price by number of cities. Used for the order of cards only, never shown.
const TYPICAL={1:1.24,2:1.68,3:1.6};
const code=n=>n?.airportCode||n?.code;
const legKey=l=>[code(l.from),code(l.to),l.departureDate].join('|');
function collector(){
 const fares=new Map();
 return {fares,observe(tour,currency){
  for(const l of tour?.legs||[]){
   const e=l.providerDateEvidence;
   if(e?.sourceType!=='LIVE'||e.productionEligible!==true||e.exactDateMatch!==true||e.departureDate!==l.departureDate||
     e.providerCurrency!==currency||!(e.providerPartyTotalAmount>0))continue;
   fares.set(legKey(l),e.providerPartyTotalAmount);
  }
 }};
}
// All amounts in the customer's currency. limit: the budget after the 10% reserve.
function reprice(candidate,fares,fx,limit){
 const legs=candidate.legs||[],planned=legs.map(l=>Number(l.estimatedTransportUsd)*fx),live=legs.map(l=>fares.get(legKey(l)));
 const known=live.filter(x=>x!==undefined).length,hotels=Number(candidate.totalHotelEstimateUsd)*fx;
 if(!planned.every(x=>x>=0)||!(hotels>0))return {known:0,drop:false,unlikely:false};
 const before=planned.reduce((a,b)=>a+b,0),flights=legs.reduce((n,_,i)=>n+(live[i]??planned[i]),0);
 const typical=TYPICAL[Math.min(3,candidate.stops.length)],expected=legs.reduce((n,_,i)=>n+(live[i]??planned[i]*typical),0);
 return {known,all:known===legs.length,delta:flights-before,
  drop:known===legs.length&&limit-flights<HOTEL_SHARE*hotels,
  unlikely:limit-expected<HOTEL_SHARE*hotels};
}
module.exports={enabled,collector,reprice,HOTEL_SHARE,TYPICAL};
