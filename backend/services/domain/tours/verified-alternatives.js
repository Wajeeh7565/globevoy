'use strict';
const { createHash, randomBytes } = require('node:crypto');

const TTL = 90_000, LIMIT = 64, MAX_TOURS = 2;
const volatile = new Set(['sid','gid','parentSid','shuffle','seenRoutes','failedRoutes','failedChecks','diversityExcludedRoutes']);
const tokenPattern = /^[A-Za-z0-9_-]{32,64}$/;
const citySet = tour => (tour.stops || []).map(s=>String(s.cityId||s.city||'').toLowerCase()).sort().join('>');
function binding(query, session) {
  if(!tokenPattern.test(session||'') || !/^(1|true|yes)$/i.test(String(query.pool||'')) || String(query.poolShow)!=='1')return null;
  const values=Object.entries(query).filter(([k,v])=>!volatile.has(k)&&v!=null&&v!=='').sort(([a],[b])=>a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify([session,values])).digest('hex');
}
function exclusions(query) {
  try {
    const rows=Array.isArray(query.seenRoutes)?query.seenRoutes:JSON.parse(query.seenRoutes||'[]');
    return new Set(rows.slice(0,80).map(r=>String(r).toLowerCase().split('>').sort().join('>')));
  } catch { return new Set(); }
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
  function retain(query,session,candidates,shown,now=Date.now()) {
    const bind=binding(query,session);
    if(!bind)return null;
    const seen=exclusions(query);
    for(const t of shown)seen.add(citySet(t));
    const spares=[];
    for(const tour of candidates){
      const route=citySet(tour);
      if(seen.has(route)||!valid(tour,now))continue;
      const json=JSON.stringify(tour);
      if(Buffer.byteLength(json)>64*1024)continue;
      seen.add(route);spares.push(json);
      if(spares.length>=MAX_TOURS)break;
    }
    if(!spares.length)return null;
    while(entries.size>=LIMIT)entries.delete(entries.keys().next().value);
    const token=randomBytes(24).toString('base64url');
    entries.set(token,{bind,spares,until:now+TTL});
    return token;
  }
  function take(query,session,token,recheck,now=Date.now()) {
    if(String(query.shuffle)!=='1'||!tokenPattern.test(token||''))return null;
    const saved=entries.get(token);
    if(!saved||saved.bind!==binding(query,session))return null;
    if(saved.until<=now){entries.delete(token);return null;}
    const seen=exclusions(query);
    while(saved.spares.length){
      const tour=JSON.parse(saved.spares.shift());
      if(!valid(tour,now)||seen.has(citySet(tour))||!recheck(tour))continue;
      if(!saved.spares.length)entries.delete(token);
      return {tour, token:saved.spares.length?token:null, remaining:saved.spares.length};
    }
    entries.delete(token);
    return null;
  }
  return {retain,take};
}
module.exports={...createStore(),createStore};
