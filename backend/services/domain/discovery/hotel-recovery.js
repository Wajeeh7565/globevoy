'use strict';
// GV-EXPLORE-HOTELS-001: rules for the hotel part of one Explore More price check. Three settings, each off by default:
//   EXPLORE_HOTEL_RECOVERY=on      hotels are asked together with the flights, a lost answer is asked once more, a pending answer may
//                                  finish shortly after the time limit, a passing fault is named as one, and a trip that is over budget
//                                  with every price verified keeps that evidence.
//   EXPLORE_HOTEL_MARGIN=on        Explore ideas in cities whose hotels cost far more than our model get a more careful chance and estimate.
//   EXPLORE_HOTEL_ALTERNATIVES=on  a trip just over budget may ask for other hotels of the same standard, one request. Not yet tested live.
// Every request still passes the check's send limit, its time limit, the supplier quota and the brakes in postJson. No hotel price is
// kept between searches: an over-budget answer is only repeated for the same signed offer.
const flag=(env,name)=>String(env?.[name]||'').trim().toLowerCase()==='on';
const on=(env=process.env)=>flag(env,'EXPLORE_HOTEL_RECOVERY'),marginOn=(env=process.env)=>flag(env,'EXPLORE_HOTEL_MARGIN'),alternativesOn=(env=process.env)=>flag(env,'EXPLORE_HOTEL_ALTERNATIVES');

// GRACE: of the hotel answers recorded in December 2026, 95% came within 10.1 s and 99% within 10.7 s. Hotels asked after the flights
// (median 3.5 s) can therefore miss the 15 s limit; six more seconds let an answer finish that is already on its way.
const GRACE_MS=6000,MIN_TIME_MS=1500,PAUSE_MS=300,VALID_MS=30*60000;

// ---- why a stay has no price ------------------------------------------------------------------------------------------
// kind: 'timeout' | 'service' | 'capacity' (our own limits or the supplier's) | 'hotel' (the supplier answered: nothing suitable).
const REPLY={'supplier-unavailable':['service',true],'malformed-response':['service',true],'rate-response-error':['service',true],'rate-limited':['capacity'],'authentication-failed':['service'],'invalid-request':['service'],'inventory-unavailable':['hotel'],'empty-offers':['hotel']};
const as=([kind,retry=false])=>({kind,retry}),NETWORK=/^(ECONN(RESET|REFUSED|ABORTED)|ETIMEDOUT|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|ENETDOWN|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET|CLOSED))$/;
function errorFailure(error){
 const code=String(error?.code||'');
 if(code==='rates-timeout')return as(['timeout',true]);
 if(/^(verification-deadline|rates-insufficient-time)$/.test(code))return as(['timeout']);
 if(/quota|budget|admission/.test(code))return as(['capacity']);
 return as(['service',!code||NETWORK.test(code)]); // fetch reports a lost connection as an error without a code
}
const replyFailure=category=>as(REPLY[category]||['hotel']);
const failuresOf=rows=>(rows||[]).filter(r=>!r.applied&&r.failure).map(r=>r.failure);
// One reason for the customer. A real "no room" is final, so it comes first.
const reasonOf=kinds=>['hotel','capacity','timeout','service'].find(k=>kinds?.includes(k))||null;

// ---- one more request for a lost answer -------------------------------------------------------------------------------
function createRetry({pauseMs=PAUSE_MS}={}){
 const asked=new Map();let retried=0;
 return {
  sent(key){asked.set(key,(asked.get(key)||0)+1);},
  get retried(){return retried;},
  // At most two requests per stay, early ones included, and only while there is time and room in the check for the answer.
  async again(key,failure,verification){
   const room=()=>!verification||(!verification.signal?.aborted&&!(verification.remainingMs?.()<MIN_TIME_MS)&&!verification.stopReason?.());
   if(!failure?.retry||!key||asked.get(key)>=2||!room())return false;
   if(pauseMs>0)await new Promise(r=>setTimeout(r,pauseMs));
   if(!room())return false;
   retried++;return true;
  }};
}

// ---- over budget, with every price verified -----------------------------------------------------------------------------
const cents=n=>Number.isFinite(n)&&n>=0?Math.round(n*100):NaN;
function overBudget(tour,{currency,limitMinor,now=Date.now()}){
 const legs=tour?.legs||[],stops=tour?.stops||[],total=cents(tour?.displayBudget?.lineItems?.exactTotal);
 if(!stops.length||legs.length!==stops.length+1||!(limitMinor>0)||!(total>limitMinor))return null;
 const flights=legs.map(l=>{const p=l.providerDateEvidence;return l.liveFareVerified===true&&p?.sourceType==='LIVE'&&p.exactDateMatch===true&&p.departureDate===l.departureDate&&p.providerCurrency===currency&&p.providerPartyTotalAmount>0?cents(p.providerPartyTotalAmount):NaN;});
 const hotels=stops.map(s=>{const r=s.hotel?.nuiteeLiveRate;return s.hotel?.livePriceVerified===true&&r?.sourceType==='LIVE'&&r.currency===currency&&r.checkin===s.arrivalDate&&r.checkout===s.departureDate&&r.amount>0&&r.payAtHotelAmount!=null?cents(r.amount)+cents(r.payAtHotelAmount):NaN;});
 const sum=a=>a.reduce((x,y)=>x+y,0),seen=[...legs.map(l=>l.providerDateEvidence?.observedAt),...stops.map(s=>s.hotel?.nuiteeLiveRate?.observedAt)].map(Date.parse),observedAt=Math.min(...seen),validUntil=observedAt+VALID_MS;
 if(![...flights,...hotels,observedAt].every(Number.isFinite)||!(validUntil>now)||observedAt>now+60000)return null;
 return {affordable:false,currency,flights:sum(flights)/100,hotels:sum(hotels)/100,total:total/100,limit:limitMinor/100,over:(total-limitMinor)/100,observedAt,validUntil};
}
// For the log: how far over, without a price.
const band=v=>{const x=v.over/v.limit;return x<.05?'0-5%':x<.15?'5-15%':x<.35?'15-35%':'35%+';};

// ---- other hotels for a trip that nearly fits -----------------------------------------------------------------------------
const PAGE=20,GOOD=7,NEAR=.35;
// The minimum a customer set for the search; nothing set: nothing to check. A star or score that is not known does not meet it.
const wanted=(rating,stars,query={})=>(!Number(query.hotelMinReviewScore)||Number(rating)>=Number(query.hotelMinReviewScore))&&(!Number(query.hotelMinStars)||Number(stars)>=Number(query.hotelMinStars));
// Another hotel: well rated, at the customer's minimum, and never a hostel.
const goodEnough=(offer,query={})=>Number(offer?.rating)>=GOOD&&!offer.hostelClass&&wanted(offer.rating,offer.starRating,query);
// Every stay of a trip that got another hotel. The other stays come from the "cheapest room" pass, which looks at no rating.
const meets=(tour,query)=>(tour?.stops||[]).every(s=>wanted(s.hotel?.nuiteeLiveRate?.rating,s.hotel?.nuiteeLiveRate?.starRating,query));
// The dearest stay, when the overrun is at most a third of it: a larger gap is not closed by another hotel of the same standard.
function otherHotels(tour,{limitMinor}){
 const over=cents(tour?.displayBudget?.lineItems?.exactTotal)-limitMinor,costs=(tour?.stops||[]).map(s=>{const r=s.hotel?.nuiteeLiveRate;return r?cents(r.amount+(r.payAtHotelAmount||0)):0;}),top=Math.max(0,...costs);
 return over>0&&over<=NEAR*top?{index:costs.indexOf(top)}:null;
}

// ---- cities whose hotels cost far more than the model ----------------------------------------------------------------------
// Recorded checks with every price, December 2026. With 1.2 to 2.2 times the planned hotels left after the live flights, 99% of trips passed
// when every city's learned price level was below 1.5, and 79% when one was at or above it.
const DEAR=1.5,LEVEL=.95,SPREAD=1.3,TYPICAL=1.25;
function dearCities(ratios){
 if(!(ratios instanceof Map)||!ratios.size)return null;
 const attr=require('../live-fares/hotel-price-memory')._internal.attr;
 return t=>(t?.stops||[]).some(s=>ratios.get(attr(s.cityId))?.ratio>=DEAR);
}
module.exports={on,marginOn,alternativesOn,GRACE_MS,errorFailure,replyFailure,failuresOf,reasonOf,createRetry,overBudget,band,PAGE,goodEnough,meets,otherHotels,dearCities,LEVEL,SPREAD,TYPICAL};
