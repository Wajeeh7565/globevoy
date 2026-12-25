'use strict';
// GV-EXPLORE-PRICE-001: which trip an Explore More price check was for, and what was found.
// Same privacy rules as gv-verification-invocation: no travel dates, exact budget, live hotel price or account.
// Nothing here may change or delay a check: every entry point swallows its own errors.
const code=v=>typeof v==='string'&&/^[a-z0-9-]{1,80}$/i.test(v)?v:null;
const amount=v=>Number.isFinite(v)&&v>=0?Math.round(v):null;
const point=n=>code(n?.airportCode||n?.code);
const quiet=fn=>{try{return fn()}catch{return undefined}};
// What the customer saw, carried in the signed offer: [estimate, 0 saved / 1 some live / 2 all live flight prices].
const card=i=>[i.estimate,i.liveFlights==='all'?2:i.liveFlights==='some'?1:0];
const searchId=query=>quiet(()=>require('../../analytics/analytics-v1')._internal.searchIdFor(query.sid))||undefined;
function trip(t){
 return {cities:(t.stops||[]).slice(0,6).map(c=>code(c.cityId||c.city)),legs:(t.legs||[]).slice(0,7).map(l=>({from:point(l.from),to:point(l.to)})),
  nights:amount((t.stops||[]).reduce((n,c)=>n+Number(c.nights),0)),
  planned:{flightsUsd:amount((t.legs||[]).reduce((n,l)=>n+Number(l.estimatedTransportUsd),0)),hotelsUsd:amount(Number(t.totalHotelEstimateUsd)),totalUsd:amount(Number(t.estimatedTotalUsd))}};
}
// row: the result of the one live check.
function outcome(selected,row,query){
 return quiet(()=>{
  const a=row?.verification?.attempt,live=a?.live,flights=live?.confirmedFlightMinor,rules=(row?.guardReasons||a?.guard?.rules||[]).map(code).filter(Boolean).slice(0,12);
  const budget=require('../live-fares/verification-session').budgetMinor(query),limit=Number.isSafeInteger(budget)?Math.floor(budget*9/10):0;
  return {trip:trip(selected),check:{stage:code(a?.stage||row?.stage),code:code(row?.reason)||'ok',flights:code(a?.flightOutcome),
   ...(rules.length?{rules}:{}),currency:code(live?.currency),confirmedFlightMinor:Number.isSafeInteger(flights)?flights:null,
   // Whole per cent of the budget after the 10% reserve.
   flightPctOfLimit:limit&&live?.currency===query.currency&&flights>=0?Math.round(100*flights/limit):null,roomsPriced:live?.allStaysQuoted===true}};
 });
}
// The offered trip, for checks that end before a live price is asked.
function offered(payload,key,plan){
 return quiet(()=>{const i=payload.keys.indexOf(key),c=payload.cards?.[i];
  return {searchId:/^s_[0-9a-f]{8,64}$/.test(payload.search)?payload.search:undefined,position:i<0?undefined:i+1,...(c?{shown:{estimate:amount(c[0]),currency:code(payload.fields?.currency),liveFlights:['none','some','all'][c[1]]}}:{}),
   ...(plan?{trip:trip(plan)}:{})}})||{};
}
module.exports={card,searchId,outcome,offered,quiet};
