'use strict';
// GV-V54 verified spare reuse (FARE_MAP_VERIFIED_ALTERNATIVES, default off): a guest page keeps up to two fresh,
// fully verified spare trips for the same search; the next Shuffle may show one without new provider requests.
// PR #300 + V54 RC review:
//   - spares are stored as finished page trips (role labels and planned totals), with the dated failure key of the
//     candidate they came from, and the page's public search fields, so a reused trip is the trip the page would show;
//   - the caller's recheck decides exclusions (seen, failed: the same rule the pool uses) and is given that key;
//   - anonymous browser sessions are REQUIRED (no account registration/login): retain() and take() both reject missing
//     or invalid session headers and fall back to normal verification;
//   - every token is a 192-bit single-use secret bound to (anonymous session, normalized search) with a 90 s TTL.
//     take() atomically consumes/deletes the presented token before inspecting spares (so concurrent redemption
//     attempts can never both succeed) and mints a fresh single-use token if a second spare remains.
const { createHash, randomBytes } = require('node:crypto');

const TTL = 90_000, LIMIT = 64, MAX_TOURS = 2, MAX_BYTES = 64 * 1024;
const volatile = new Set(['sid','gid','parentSid','shuffle','seenRoutes','failedRoutes','failedChecks','diversityExcludedRoutes']);
const tokenPattern = /^[A-Za-z0-9_-]{32,64}$/;
const routeKey = tour => (tour.stops || []).map(s=>String(s.cityId||s.city||'').toLowerCase()).join('>');
function binding(query, session) {
  if(typeof session!=='string'||!tokenPattern.test(session) || !/^(1|true|yes)$/i.test(String(query.pool||'')) || String(query.poolShow)!=='1')return null;
  const values=Object.entries(query).filter(([k,v])=>!volatile.has(k)&&v!=null&&v!=='').sort(([a],[b])=>a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify([session,values])).digest('hex');
}
// Routes the page has already shown, as the pool reads them (ordered city keys, seen and diversity-excluded).
function exclusions(query) {
  const out=new Set();
  for(const raw of [query.diversityExcludedRoutes,query.seenRoutes]){
    try{ for(const r of (Array.isArray(raw)?raw:JSON.parse(raw||'[]')).slice(0,80))out.add(String(r).toLowerCase()); }catch{}
  }
  return out;
}
function valid(tour, now) {
  const { legs, stops, displayBudget, itineraryDatePlan }=tour||{};
  const exact=displayBudget?.lineItems?.exactTotal;
  if(!Array.isArray(legs)||!Array.isArray(stops)||!stops.length||legs.length!==stops.length+1||
    itineraryDatePlan?.consistent!==true||displayBudget?.affordabilityStatus!=='within-protected-budget'||
    !Number.isFinite(exact)||exact<=0||!Number.isFinite(tour.estimatedTotalUsd)||
    !Number.isFinite(tour.usableTripBudgetUsd)||tour.estimatedTotalUsd>tour.usableTripBudgetUsd)return false;
  const fresh=e=>{
    const at=Date.parse(e?.observedAt);
    return Number.isFinite(at)&&at<=now&&now-at<=TTL&&(!e.expiresAt||Date.parse(e.expiresAt)>now);
  };
  return legs.every(l=>l.liveFareVerified===true&&l.providerDateEvidence?.sourceType==='LIVE'&&
    l.providerDateEvidence.exactDateMatch===true&&l.providerDateEvidence.departureDate===l.departureDate&&fresh(l.providerDateEvidence))&&
    stops.every(s=>s.hotel?.nuiteeLiveRate?.sourceType==='LIVE'&&s.hotel.nuiteeLiveRate.privateRoom===true&&
      s.hotel.nuiteeLiveRate.checkin===s.arrivalDate&&s.hotel.nuiteeLiveRate.checkout===s.departureDate&&fresh(s.hotel.nuiteeLiveRate));
}
function createStore() {
  const entries=new Map();
  // candidates: tours, or {tour, check, route} (check: the source candidate's dated failure key).
  function retain(query,session,candidates,shown,now=Date.now(),publicFields=null) {
    const bind=binding(query,session);
    if(!bind)return null;
    const seen=exclusions(query);
    for(const t of shown)seen.add(routeKey(t));
    const spares=[];
    for(const item of candidates){
      const wrapped=!!(item&&item.tour&&!Array.isArray(item.legs));
      const tour=wrapped?item.tour:item, route=wrapped&&item.route?item.route:routeKey(tour);
      if(seen.has(route)||!valid(tour,now))continue;
      const json=JSON.stringify({tour,check:wrapped?item.check??null:null,route});
      if(Buffer.byteLength(json)>MAX_BYTES)continue;
      seen.add(route);spares.push(json);
      if(spares.length>=MAX_TOURS)break;
    }
    if(!spares.length)return null;
    let extra=null;
    if(publicFields){const json=JSON.stringify(publicFields);if(Buffer.byteLength(json)<=MAX_BYTES)extra=json;}
    while(entries.size>=LIMIT)entries.delete(entries.keys().next().value);
    const token=randomBytes(24).toString('base64url');
    entries.set(token,{bind,spares,extra,until:now+TTL});
    return token;
  }
  // recheck(tour, {check, route}) applies the caller's exclusions and final checks; false skips the spare.
  function take(query,session,token,recheck,now=Date.now()) {
    if(String(query.shuffle)!=='1'||typeof token!=='string'||!tokenPattern.test(token))return null;
    const expected=binding(query,session);
    if(!expected)return null;
    const saved=entries.get(token);
    if(!saved)return null;
    if(saved.until<=now){entries.delete(token);return null;}
    if(saved.bind!==expected)return null;
    // Consume the presented token synchronously before inspecting spares so concurrent or repeat redemptions
    // with the same token can never both succeed.
    entries.delete(token);
    while(saved.spares.length){
      const {tour,check,route}=JSON.parse(saved.spares.shift());
      if(!valid(tour,now)||!recheck(tour,{check,route}))continue;
      let nextToken=null;
      if(saved.spares.length&&saved.until>now){
        while(entries.size>=LIMIT)entries.delete(entries.keys().next().value);
        nextToken=randomBytes(24).toString('base64url');
        entries.set(nextToken,{bind:saved.bind,spares:saved.spares,extra:saved.extra,until:saved.until});
      }
      return {tour, check, route, extra:saved.extra?JSON.parse(saved.extra):null, token:nextToken, remaining:saved.spares.length};
    }
    return null;
  }
  return {retain,take};
}
module.exports={...createStore(),createStore};
