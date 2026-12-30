'use strict';
// Optional post-selection data, never a second recommendation engine.
const {AsyncLocalStorage}=require('node:async_hooks');
const {createCipheriv,createDecipheriv,randomBytes,createHmac,timingSafeEqual,createHash}=require('node:crypto');
const z=require('node:zlib');
const evidence=require('../pricing/booking-evidence');
const {attachTourPresentation}=require('../pricing/budget-presentation');
const context=new AsyncLocalStorage();
const now=()=>Date.now();
const origins=new Set(['https://globevoy.com','https://www.globevoy.com']);
const secret=()=>process.env.BOOKING_EVIDENCE_SIGNING_KEY||process.env.IGNAV_API_KEY;
const enabled=()=>process.env.AWS_LAMBDA_FUNCTION_NAME==='globevoy-recommendations'&&process.env.GV_EXTRAS_DISABLED!=='on'&&secret();
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const mac=(kind,data)=>createHmac('sha256',secret()).update('gv018.'+kind+'.'+data).digest();
function encode(kind,payload){
 const data=z.deflateRawSync(JSON.stringify(payload),{level:2}).toString('base64url');
 if(data.length>190000)throw Error('oversize');
 return data+'.'+mac(kind,data).toString('base64url');
}
function decode(kind,token){
 if(typeof token!=='string'||!/^[-\w]{1,190000}\.[-\w]{43}$/.test(token))throw Error('invalid');
 const [data,sig]=token.split('.');
 if(!timingSafeEqual(Buffer.from(sig),Buffer.from(mac(kind,data).toString('base64url'))))throw Error('invalid');
 const o=JSON.parse(z.inflateRawSync(Buffer.from(data,'base64url'),{maxOutputLength:900000}));
 if(!(o.until>now()))throw Error('expired');
 return o;
}
// The V55 shortlist changes as price caches update. Carry the offered plans privately
// for the same ten minutes, never a reusable live price. Legacy tokens still work.
const planKey=()=>mac('explore-plans','v1');
function offerToken(fields,ideas,plans,until,search){
 const payload={until,fields,keys:ideas.map(i=>i.key),cards:ideas.map(checkLog.card),search};
 const bytes=Buffer.from(JSON.stringify(plans));
 if(bytes.length<=900000){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',planKey(),iv);
  const body=Buffer.concat([cipher.update(z.deflateRawSync(bytes)),cipher.final()]);
  if(body.length<120000){
   const sealed=Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
   try{return encode('explore',{...payload,sealed})}catch(e){if(e.message!=='oversize')throw e}
  }
 }
 return encode('explore',payload);
}
function selectedPlan(payload,key){
 if(!payload.sealed)return;
 const bytes=Buffer.from(payload.sealed,'base64url');
 const cipher=createDecipheriv('aes-256-gcm',planKey(),bytes.subarray(0,12));
 cipher.setAuthTag(bytes.subarray(12,28));
 const body=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);
 const plan=JSON.parse(z.inflateRawSync(body,{maxOutputLength:900000}))[payload.keys.indexOf(key)];
 if(!plan||shape(plan)!==key||plan.fareMap?.expansionCandidate)throw Error('invalid');
 return plan;
}
function selectedQueue(queue,key,plan){
 if(!key)return queue;
 // Keep the exact airport/date choice ahead of any route-only deduplication.
 if(plan)return !plan.fareMap?.expansionCandidate&&shape(plan)===key?[plan]:[];
 const match=queue.find(t=>shape(t)===key&&!t.fareMap?.expansionCandidate);
 return match?[match]:[];
}
function capture(pool,read){context.getStore()?.proof.set(pool,read)}
function observe(hotel,row,render){
 const store=context.getStore(),read=store?.proof.get(row.pool);
 if(read)store.stays.push({hotel,row,render,read});
}
const rate=h=>h.nuiteeLiveRate;
const cost=h=>Math.round(100*(rate(h).amount+(rate(h).payAtHotelAmount||0)));
const compact=h=>({name:h.name,room:rate(h).roomName,rating:h.rating,board:rate(h).boardName,
 refundable:rate(h).refundableTag,amount:cost(h),fees:Math.round((rate(h).payAtHotelAmount||0)*100)});
function alternatives(original,store){
 const match=store.stays.findLast(({hotel:h})=>h.nuiteeHotelId===original.nuiteeHotelId&&
   rate(h).observedAt===rate(original).observedAt&&rate(h).checkin===rate(original).checkin&&
   rate(h).checkout===rate(original).checkout&&h.nuiteeWhitelabel.url===original.nuiteeWhitelabel.url&&cost(h)===cost(original));
 if(!match)return [original];
 const {row,render,read}=match,eligible=new Set(row.pool.map(o=>o.offerId));
 const byHotel=new Map();
 for(const o of read()){
  if(!o.portfolioVerified||!o.offerId||!eligible.has(o.offerId)||!o.hotelName||o.hostelClass||
   o.hotelId===original.nuiteeHotelId||o.currency!==rate(original).currency)continue;
  const h=render(o);
  if(!h||!h.nuiteeWhitelabel?.url||!h.nuiteeWhitelabel.checkoutUrl||!Number.isSafeInteger(cost(h))||cost(h)<=0)continue;
  if(!byHotel.has(o.hotelId)||cost(byHotel.get(o.hotelId))>cost(h))byHotel.set(o.hotelId,h);
 }
 const all=[...byHotel.values()];
 const sorted=f=>all.slice().sort(f).slice(0,3);
 return [original,...new Set([...sorted((a,b)=>cost(a)-cost(b)),...sorted((a,b)=>(+b.rating||0)-(+a.rating||0)),
  ...sorted((a,b)=>Math.abs(cost(a)-cost(original))-Math.abs(cost(b)-cost(original)))])];
}
function stayOptions(tour,store){
 if(!tour?.stops?.length||tour.portfolioOption||tour.portfolioRole||!tour.displayBudget?.lineItems||
    tour.originAccessEstimateUsd||tour.destinationAccessEstimateUsd)return;
 const issued=now(),proof=evidence.verify(evidence.issue(tour,process.env,issued));
 if(!proof)return;
 const rows=tour.stops.map(st=>alternatives(st.hotel,store));
 if(!rows.some(x=>x.length>1)||rows.flat().some(h=>rate(h).currency!==tour.displayBudget.currency))return;
 const until=Math.min(now()+600000,proof.expiresAt,...rows.flat().map(h=>Date.parse(rate(h).observedAt)+30*60000));
 if(!(until>now()+15000))return;
 const base={...tour};delete base.bookingEvidence;
 return {tourId:tour.tourId,id:digest(proof.quote),until,rows:rows.map(a=>a.map(compact)),
  token:encode('stay',{until,issued,base,rows})};
}
function select({base,rows,issued},choice){
 if(!Array.isArray(choice)||choice.length!==rows.length)throw Error('invalid');
 const t=structuredClone(base);
 for(const [i,list] of rows.entries()){
  const j=choice[i];if(!Number.isInteger(j)||!list[j])throw Error('invalid');
  if(!j)continue;
  const h=list[j];
  if(h.checkIn!==t.stops[i].arrivalDate||h.checkOut!==t.stops[i].departureDate)throw Error('dates');
  for(const views of [t.stops,t.cities,t.stays])if(views?.[i])views[i].hotel=h;
  for(const legs of [t.legs,t.backendLegs]){
   if(legs?.[i]?.to&&typeof legs[i].to==='object'&&legs[i].to.hotel)legs[i].to.hotel=h;
   if(legs?.[i+1]?.from&&typeof legs[i+1].from==='object'&&legs[i+1].from.hotel)legs[i+1].from.hotel=h;
  }
 }
 const dollars=t.stops.reduce((s,c)=>s+c.hotel.estimatedStayUsd,0);
 const total=t.estimatedTotalUsd+dollars-t.totalHotelEstimateUsd;
 Object.assign(t,{estimatedTotalUsd:total,totalHotelEstimateUsd:dollars,amountLeftUsd:t.totalBudgetUsd-total,usableBudgetRoomUsd:t.usableTripBudgetUsd-total});
 t.passengerPricing={...t.passengerPricing,totalHotelEstimateUsd:dollars,estimatedTotalUsd:total};
 if(choice.some(Boolean)){
  delete t.upgradeEvidence;
  t.budgetUse=Number((total/t.usableTripBudgetUsd).toFixed(3));
 }
 const a=base.displayBudget;
 const priced=choice.some(Boolean)?attachTourPresentation(t,{currency:a.currency,budget:a.totalBudget}):t;
 const b=priced.displayBudget;
 if(!b.lineItems||b.currency!==a.currency||b.reserveAmount!==a.reserveAmount||b.usableTripBudget!==a.usableTripBudget||
    JSON.stringify(b.lineItems.flights)!==JSON.stringify(a.lineItems.flights)||!(b.amountLeft>=0&&total<=t.usableTripBudgetUsd&&
    b.lineItems.exactTotal<=a.usableTripBudget&&b.tripEstimate<=a.usableTripBudget))throw Error('budget');
 const token=evidence.issue(priced,process.env,issued);
 if(!token||!evidence.verify(token))throw Error('expired');
 return {...priced,bookingEvidence:token};
}
function shape(t){
 return digest([t.legs[0].from?.airportCode||t.legs[0].from?.code,t.stops.map(c=>[c.cityId||c.city]),t.legs.map(l=>l.departureDate)]);
}
function plan(t,currency,fx){
 if(!t.stops?.length||t.legs?.length!==t.stops.length+1||t.fareMap?.expansionCandidate||
   t.legs.some(l=>!/^\d{4}-\d{2}-\d{2}$/.test(l.departureDate)))return;
 const point=c=>({city:c.displayCity||c.city||c.name,code:c.airportCode||c.code,country:c.country,lat:c.latitude,lng:c.longitude});
 const stops=t.stops.map((c,i)=>({...point(c),nights:c.nights,from:c.arrivalDate||t.legs[i].arrivalDate||null,to:t.legs[i+1].departureDate,
   stay:c.hotel?.estimatedStayUsd>0?Math.round(fx*c.hotel.estimatedStayUsd):null}));
 if(!stops.every(c=>c.city&&c.nights>0)||!(t.estimatedTotalUsd>0&&fx>0))return;
 return {key:shape(t),origin:point(t.origin),stops,dates:t.legs.map(l=>l.departureDate),currency,
   interests:t.stops.flatMap(c=>Array.isArray(c.vibes)?c.vibes:[]).filter(s=>typeof s==='string').slice(0,10),
   estimate:Math.round(t.estimatedTotalUsd*fx)};
}
const failures=require('../opportunities/verification-failure-scope'),recovery=require('./hotel-recovery');
const liveEvidence=require('./live-evidence'),checkLog=require('./check-log');
const checked=new WeakMap(),overruns=new WeakMap();
function canQuoteStays(live,query){
 const budget=require('../live-fares/verification-session').budgetMinor(query);
 return Number.isSafeInteger(budget)&&live?.currency===query.currency&&
   Number.isSafeInteger(live.confirmedFlightMinor)&&live.confirmedFlightMinor>0&&
   live.confirmedFlightMinor<Math.floor(budget*9/10);
}
function category(row){
 // GV-EXPLORE-HOTELS-001: a hotel answer that was only lost is not "no room". Set only while EXPLORE_HOTEL_RECOVERY is on.
 const lost=recovery.on()&&row.reason==='fare-map-hotels-not-all-live'&&recovery.reasonOf(row.verification?.attempt?.stayFailures);
 if(lost)return lost;
 const code=failures.routeReason(row);
 if(/deadline|time-limit|timeout/.test(code))return 'timeout';
 if(/provider-budget|send-limit/.test(code))return 'capacity';
 if(/^provider-|^verification-/.test(code))return 'service';
 if(failures.scopeOf(code)==='price')return 'budget';
 if(failures.scopeOf(code)==='schedule'||/date-constraint/.test(code))return 'schedule';
 if(/hotel|stay-rate/.test(code))return 'hotel';
 if(/flight|fare-unavailable/.test(code))return 'flight';
 return 'unconfirmed';
}
async function verifyOne(pool,key,verify){
 const selected=pool.find(t=>shape(t)===key&&!t.fareMap?.expansionCandidate);
 if(!selected)return {ok:false,reason:"changed"};
 const r=await verify(selected);
 const store=context.getStore();if(store)store.check={selected,row:r};
 if(r.reason)return {ok:false,reason:category(r)};
 if(!r.tour||r.repairedFrom||shape(r.tour)!==key)return {ok:false,reason:'changed'};
 if(!r.arrivalVerified)return {ok:false,reason:'flight'};
 return {ok:true,tour:r.tour};
}
function enrich(result,query,store,selection){
 const all=[...new Set([result.tour,...(result.tours||[])].filter(Boolean))];
 const hotels=[];
 for(const tour of all){
  try{hotels.push(stayOptions(tour,store)||null)}catch{hotels.push(null)}
 }
 const extras={hotels};
 if(!selection&&store.pool?.length&&all[0]){
  const shown=new Set(all.map(shape)),b=all[0].displayBudget;
  const ideas=[],plans=[];
  let offered=store.pool;const priced=new Map();
  // GV-TRIP-BANK-PROD-002: with the bank's memory at hand, the trips most likely to pass and least like the page come first, and
  // each estimate uses the live prices seen lately (this search's own included). Trips known not to exist or fit are left out.
  if(store.bank){
   offered=store.bank.gallery(store.pool,all);
   for(const t of offered){const e=store.bank.estimate(t);priced.set(t,{total:e.usd*b.exchangeRateFromUsd,known:e.known,fitted:e.fitted})}
  }else if(store.live){
   for(const t of offered)priced.set(t,liveEvidence.reprice(t,store.live.fares,b.exchangeRateFromUsd,b.usableTripBudget));
   offered=offered.filter(t=>!priced.get(t).drop);
   offered=[...offered.filter(t=>!priced.get(t).unlikely),...offered.filter(t=>priced.get(t).unlikely)];
  }
  for(const candidate of offered){
   if(ideas.length>=32)break;
   const idea=plan(candidate,b.currency,b.exchangeRateFromUsd);
   if(!idea||store.rejected.has(failures.candidateKey(candidate,query))||(idea.estimate>b.usableTripBudget&&!priced.get(candidate)?.fitted)||shown.has(idea.key))continue;
   // The estimate shown uses the live flight prices of this search; it can now be above the budget, and the card says so.
   const update=priced.get(candidate);
   if(update?.total){idea.estimate=Math.round(update.total);if(update.known)idea.liveFlights=update.known}
   else if(update?.known){idea.estimate=Math.round(idea.estimate+update.delta);idea.liveFlights=update.all?'all':'some'}
   shown.add(idea.key);ideas.push(idea);plans.push(candidate);
  }
  const until=now()+600000;
  const allowed='origin budget currency adults travellers passengers children infants rooms tripLength dateMode flexible adaptiveDuration month preferredMonth departureDate returnDate interests nights totalNights travelPace mode region hotelStyle flightPreference routeRole pickRole recommendationContract recommendationScope routeRankingCandidateLimit diversityCandidateLimit threePickRequest diversityRequest diversitySlot diversityExcludedRoutes seenRoutes failedChecks failedRoutes pool poolShow'.split(' ').concat(recovery.alternativesOn()?['hotelMinStars','hotelMinReviewScore']:[]);
  const fields=Object.fromEntries(allowed.filter(k=>typeof query[k]==='string').map(k=>[k,query[k]]));
  if(ideas.length)extras.explore={ideas,until,token:offerToken(fields,ideas,plans,until,checkLog.searchId(query))};
 }
 // Bind by index in [tour, ...tours] after logical duplicate removal.
 extras.routes=all.map(shape);
 return extras;
}
async function run(query,fn,options){
 if(!enabled()||query.pool!=='1'||!origins.has(query.__gvRequestOrigin687B)||options.plannerV2Team||options.publicV2||query.__gvProviderCanary683K)return fn(query,options);
 const store={proof:new WeakMap(),stays:[],rejected:new Set(),live:!options.selectedDiscovery&&liveEvidence.enabled()?liveEvidence.collector():null};
 const r=await context.run(store,()=>fn(query,{...options,discoverySnapshot:(list,{bank=null}={})=>{store.pool=list.slice();store.bank=bank},
  ...(store.live?{discoveryFares:t=>{try{store.live.observe(t,query.currency)}catch{/* Optional gallery data. */}}}:{}),
  discoveryOutcome:(t,row)=>{
   // Scope to this search, party, airports, dates and stays. Transient failures are never exclusions.
   try{
    const exact=failures.exactFailure(t,query,row);
    // A flight plus a hotel forecast is not a confirmed overrun.
    const projected=exact?.scope==='price' && row.stage==='flights' &&
      !row.verification?.attempt?.live?.allStaysQuoted;
    if(exact&&!projected)store.rejected.add(exact.check);
   }catch{/* Optional gallery metadata must never change the V55 outcome. */}
  }}));
 try{
  if(r?.tour){
   const extra=enrich(r,query,store,!!options.selectedDiscovery);
   if(Buffer.byteLength(JSON.stringify(r))+Buffer.byteLength(JSON.stringify(extra))<4500000)r.supplement=extra;
  }
 }catch{/* Never fail Recommended. */}
 if(store.check?.row?.verified&&recovery.on()&&r&&typeof r==='object')overruns.set(r,store.check.row.verified);
 if(store.check&&r&&typeof r==='object')checked.set(r,checkLog.outcome(store.check.selected,store.check.row,query));
 return r;
}
const checking=new Map();
function once(token,key,start){
 const id=digest([token,key]);
 if(!checking.has(id))checking.set(id,Promise.resolve().then(start).finally(()=>checking.delete(id)));
 return checking.get(id);
}
// GV-EXPLORE-HOTELS-001: a trip that is over budget with every price verified. The same signed offer gets the same answer while that
// evidence and the offer are valid. In this server copy's memory only, never for another search.
const confirmed=new Map();
function remember(id,until,body){
 for(const [k,v] of confirmed)if(!(v.until>now()))confirmed.delete(k);
 if(confirmed.size>=200)confirmed.delete(confirmed.keys().next().value);
 confirmed.set(id,{until,body});
}
function header(event,n){return Object.entries(event.headers||{}).find(([k])=>k.toLowerCase()===n)?.[1]}
async function handle(event,ctx,cors,generate){
 const start=now(),explore=event.rawPath==='/api/explore-selection';
 let details={};
 const reply=(statusCode,body={ok:false})=>{
  if(explore){
   if(!body.ok&&!body.reason)body.reason=statusCode===403?'invalid':'service';
   console.info('GV_EXPLORE_021',JSON.stringify({statusCode,reason:body.ok?'priced':body.reason,elapsedMs:now()-start,...details}));
  }
  return {statusCode,headers:{...cors,'Cache-Control':'no-store','Content-Type':'application/json'},body:JSON.stringify(body)};
 };
 const origin=header(event,'origin');
 if(!enabled()||!origins.has(origin)||event.requestContext?.http?.method!=='POST'||
   !/^application\/json\b/i.test(header(event,'content-type')||'')||typeof event.body!=='string'||event.body.length>260000)return reply(403);
 try{
  const req=JSON.parse(event.isBase64Encoded?Buffer.from(event.body,'base64').toString():event.body);
  if(event.rawPath==='/api/stay-selection')return reply(200,{ok:true,tour:select(decode('stay',req.token),req.choice)});
  const serving=require('../planner-v2/public-serving');
  if(serving.enabled()||!serving.servingPolicy(process.env))return reply(503);
  const payload=decode('explore',req.token),{fields,keys,until}=payload;
  if(typeof req.key!=='string'||!keys.includes(req.key))return reply(403);
  const query={...fields,__gvRequestOrigin687B:origin};
  const offeredPlan=selectedPlan(payload,req.key);
  details=checkLog.offered(payload,req.key,offeredPlan);
  const offerId=recovery.on()&&digest([req.token,req.key]),before=offerId&&confirmed.get(offerId);
  if(before?.until>now()){details={...details,reused:true};return reply(409,before.body)}
  const result=await once(req.token,req.key,()=>run(query,generate,{selectedDiscovery:req.key,discoveryPlan:offeredPlan,anonymousWeb:!header(event,'authorization'),
   getRemainingTimeInMillis:ctx.getRemainingTimeInMillis?.bind(ctx)}));
  if(result&&typeof result==='object')details={...details,...checked.get(result)};
  const t=result?.tour,b=t?.displayBudget;
  if(now()>=until)return reply(410,{ok:false,reason:'expired'});
  if(!result?.ok||!t){
   const reason=['changed','timeout','capacity','budget','schedule','flight','hotel','service','unconfirmed'].includes(result?.reason)?result.reason:'unconfirmed';
   const over=reason==='budget'&&offerId&&result&&overruns.get(result);
   if(over?.validUntil>now()){
    // Never a trip and never booking evidence: "affordable" is false and the reply stays a refusal.
    const body={ok:false,reason,verified:over};details={...details,verifiedOver:recovery.band(over)};
    remember(offerId,Math.min(until,over.validUntil),body);return reply(409,body);
   }
   return reply(reason==='timeout'?504:['capacity','service'].includes(reason)?503:409,{ok:false,reason});
  }
  if(shape(t)!==req.key)return reply(409,{ok:false,reason:'changed'});
  if(!(b?.lineItems?.exactTotal>0&&b.usableTripBudget>0))return reply(409,{ok:false,reason:'unconfirmed'});
  if(!(b.lineItems.exactTotal<=b.usableTripBudget&&b.amountLeft>=0))return reply(409,{ok:false,reason:'budget'});
  t.bookingEvidence=evidence.issue(t);
  if(!t.bookingEvidence)return reply(409,{ok:false,reason:'unconfirmed'});
  return reply(200,{ok:true,tour:t,hotel:result.supplement?.hotels?.[0]});
 }catch(err){
  if(!explore)return reply(409);
  if(err.message==='expired')return reply(410,{ok:false,reason:'expired'});
  return ['invalid','oversize'].includes(err.message)?reply(403):reply(503);
 }
}
module.exports={selectedQueue,canQuoteStays,run,handle,observe,capture,verifyOne,shape};
