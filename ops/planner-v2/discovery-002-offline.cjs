'use strict';

// Offline only. No cloud clients or provider calls; FIX-3 is read from its Git object.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { gunzipSync } = require('node:zlib');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
globalThis.fetch = () => { throw new Error('Offline replay forbids network requests'); };
const { catalogue, wantedThemes } = require('../../backend/services/domain/planner-v2/city-catalogue');
const foundation = new Map(require('../../backend/data/grouped-city-foundation.json').records.map(c=>[c.cityId,c]));
const { plannerQuery } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
const { search } = require('../../backend/services/domain/planner-v2/planner-search');
const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
const { createHotelPrior } = require('../../backend/services/domain/pricing/hotel-prior');
const oldVerifier = require('../../backend/services/domain/planner-v2/verification-planner');
const { maxAgeMs } = require('../../backend/services/domain/calendar/calendar-matrix');
const calibration = require('../../backend/services/domain/planner-v2/flight-calibration').fromSetting('travelpayouts-cached:1.89:0.35');
const FIX = '031ff61906c808dc4767e44d792fc8231ca70251';
const verifierPath = 'backend/services/domain/planner-v2/verification-planner.js';
const fixtureFile = process.argv[2];
const day = 86400000;
const shifted = (date,n) => new Date(Date.parse(date)+n*day).toISOString().slice(0,10);
const range = (start,n) => Array.from({length:n},(_,i)=>shifted(start,i));
const groupKey = t => [...t.cities].sort().join(',');
const key = (a,b,d) => `${a}>${b}@${d}`;
const mean = a => a.length ? a.reduce((s,v)=>s+v,0)/a.length : null;
const round = n => n == null ? null : +n.toFixed(3);
const fit = (c,w) => (0.5 + w.reduce((s,t)=>s+(Number.isFinite(c.themes[t])?c.themes[t]/5:0),0)) /
  (1+w.filter(t=>Number.isFinite(c.themes[t])).length);
const book = (origin,now,rows=[]) => createFareBook({nowMs:now,home:origin}).addRows(rows);

function loadFix() {
  const src = execFileSync('git',['show',FIX+':'+verifierPath],{encoding:'utf8'});
  const box = {module:{exports:{}}};
  vm.runInNewContext(src,box,{filename:FIX+':'+verifierPath,timeout:1000});
  assert.equal(box.module.exports.STAY_COMPLETION_PREFETCH,.9);
  return box.module.exports;
}

function synthetic(origin) {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const codes = 'YTO YUL BOS NYC MEX ATL FLL MIA YVR YYC YOW YQB YHZ DCA PHL DTT MSP DEN SEA PDX LAX SFO DUB LIS OPO AMS BRU MAD BCN PAR LON OSL NCE ROM'.split(' ').filter(c=>c!==origin);
  const dates = range('2027-01-01',43);
  const root = [], partitions = [], calendar = [];
  function add(target,from,to,days,p,{stops=0,minutes=120,stale=false,source='travelpayouts-month-matrix'}={}) {
    for (const date of days) target.push({origin:from,destination:to,departureDate:date,month:date.slice(0,7),
      priceUsd:p+(Number(date.slice(8))%7)*3, observedAt:new Date(now-(stale?18:1)*day).toISOString(),
      source,freshness:stale?'stale':'fresh',stops,durationMinutes:minutes});
  }
  codes.forEach((c,i)=>{
    const overseas = i>=21;
    const cost = overseas ? 195+(i-21)*10 : 44+i*4;
    add(root,origin,c,dates.filter((_,d)=>(d+i)%3!==0),cost,{stops:i%4===0?1:0,minutes:overseas?460:145});
    if(c!=='NCE') add(partitions,c,origin,dates.filter((_,d)=>(d+2*i)%4!==0),cost+12,{minutes:overseas?500:165,stale:c==='OSL'});
  });
  const pairs = [['LIS','OPO'],['AMS','BRU'],['BCN','NCE'],['MAD','BCN'],['PAR','BRU'],['YUL','YQB'],['YUL','BOS'],['NYC','BOS'],['BOS','YUL'],['YOW','YUL'],['SEA','PDX'],['LAX','SFO']];
  for (const [a,b] of pairs) if(a!==origin&&b!==origin) {
    add(partitions,a,b,dates.filter((_,i)=>i%5===3),44,{minutes:105});
    add(calendar,a,b,dates.filter((_,i)=>i%5===3&&i<26),62,{minutes:105,source:'ignav-calendar'});
    if(b!=='NCE') add(calendar,b,origin,dates.filter((_,i)=>i%4<2&&i<35),codes.indexOf(b)>=21?238:100,{minutes:codes.indexOf(b)>=21?490:145,source:'ignav-calendar'});
  }
  for (const [i,c] of codes.slice(0,14).entries()) if(c!=='BOS') add(partitions,'BOS',c,dates.filter((_,d)=>d%4===0),25+i,{minutes:250+i*28});
  return {evidence:'synthetic prices, dates and edges; checked-in city profiles',origin,now,root,calendar,partitions,
    queries:[
      {id:'low-fixed',budget:850,adults:1,departureDate:'2027-01-07',returnDate:'2027-01-12',themes:'food'},
      {id:'medium-flex',budget:1450,adults:1,month:'2027-01',nights:8,themes:'food culture'},
      {id:'pair-medium-fixed',budget:2150,adults:2,departureDate:'2027-01-09',returnDate:'2027-01-16',themes:'family history'},
      {id:'mixed-length-flex',budget:2550,adults:1,month:'2027-01',themes:'culture family'},
      {id:'high-flex',budget:3600,adults:1,month:'2027-01',nights:10,themes:'nature beach'},
      {id:'pair-high-flex',budget:4450,adults:2,month:'2027-01',nights:10,themes:'shopping adventure'}
    ]};
}

function historical(file) {
  const snapshot=JSON.parse(gunzipSync(fs.readFileSync(file)));
  const now=Date.parse(snapshot.takenAt);
  if(snapshot.kind!=='globevoy-fare-snapshot'||!Number.isFinite(now)) throw new Error('Expected a timestamped fare-map snapshot');
  // Allowlist flight-only input sections. Hotel indices and memory never reach the solver.
  const buckets=new Map();
  for(const section of [snapshot.partitions,snapshot.dates]) for(const rows of Object.values(section||{})) for(const r of rows) {
    if(!['2027-01','2027-02'].includes(r.month))continue;
    const age=now-Date.parse(r.observedAt), maxAge=r.source==='travelpayouts-month-matrix'?7:14;
    if(!(age>=0&&age<=maxAge*day))continue;
    if(!buckets.has(r.origin))buckets.set(r.origin,[]);
    buckets.get(r.origin).push(r);
  }
  const queries=synthetic('YTO').queries;
  return ['YTO','YVR','LON'].filter(origin=>buckets.has(origin)).map(origin=>({
    evidence:'historical fare-map only, '+snapshot.takenAt, origin, now, root:buckets.get(origin), calendar:[], buckets, queries
  }));
}

function quality(row,now) {
  if(!row || row.mirrored || row.dateEstimated || row.syntheticEstimate || row.observedAtKnown===false || row.freshness==='stale') return false;
  const age = now-Date.parse(row.observedAt);
  return age>=0 && age<= (row.source==='ignav-calendar'?maxAgeMs(row.departureDate,now):3*day);
}
function index(rows,now) {
  const exact = new Map();
  const onward = new Map();
  for(const r of rows) if(quality(r,now)) {
    const id=key(r.origin,r.destination,r.departureDate), old=exact.get(id);
    if(!old || old.priceUsd>r.priceUsd) exact.set(id,r);
    if(!onward.has(r.origin)) onward.set(r.origin,new Set());
    onward.get(r.origin).add(r.destination);
  }
  return {exact, onward};
}
function witness(panel, origin, cities, opts, depart, from, to, budget, adults) {
  const first=panel.exact.get(key(origin,from,depart));
  const a=cities.get(from), b=cities.get(to);
  if(!first||!a||!b||from===to||to===origin||opts.maxCities<2) return false;
  for(let n=a.minNights;n<=a.maxNights;n++){
    const hop=panel.exact.get(key(from,to,shifted(depart,n)));
    if(!hop || (Number.isFinite(hop.durationMinutes)&&hop.durationMinutes>360)) continue;
    for(let m=b.minNights;m<=b.maxNights;m++){
      if(n+m<opts.minDays||n+m>opts.maxDays)continue;
      const back=panel.exact.get(key(to,origin,shifted(depart,n+m)));
      if(back && (first.priceUsd+hop.priceUsd+back.priceUsd)*adults+72*(n+m)<=budget) return true;
    }
  }
  return false;
}
const ARM = [
  {id:'24/0', reserve:0}, {id:'22/2',reserve:2}, {id:'20/4',reserve:4}, {id:'18/6',reserve:6},
  {id:'adaptive',adaptive:true}, {id:'neighbour-only',reserve:0,neighbour:true},
  {id:'date-only',reserve:0,date:true}, {id:'guarded',adaptive:true,neighbour:true,date:true},
  {id:'production-date',reserve:0,productionDate:true}, {id:'regional-proxy',reserve:0,productionDate:true,proxy:true}
];
function distanceKm(a,b) {
  const rad=x=>x*Math.PI/180;
  const delta=Math.sin(rad(a.latitude-b.latitude)/2)**2+
    Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(rad(a.longitude-b.longitude)/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,delta)));
}
function uniqueDayRows(rows) { return new Set(rows.map(r=>r.departureDate)).size; }
function measure(fixture,q,arm,fixedVerifier,cityCatalogue=catalogue) {
  const t0=performance.now();
  const { origin,now,root,calendar,partitions,buckets }=fixture;
  const query={...q,origin:origin==='YTO'?'Toronto (YTO)':origin,maxStops:2,currency:'USD'};
  const pq=plannerQuery(query,{nowMs:now,env:{}});
  const {dates,opts,budgetUsd}=pq;
  const daysInScope=Math.round((Date.parse(dates.at(-1))-Date.parse(dates[0]))/day)+opts.maxDays+1;
  const months=[...new Set(range(dates[0],daysInScope).map(d=>d.slice(0,7)))];
  const rootBook=book(origin,now,[...calendar,...root.filter(r=>months.includes(r.month))]);
  const wanted=wantedThemes(query);
  const cat=cityCatalogue({exclude:[origin],wanted});
  const cities=new Map(cat.map(c=>[c.code,c]));
  const lead=rootBook.coverage(origin);
  const known=index([...root,...calendar],now);
  const canSpan=(panel,depart,from,to)=>witness(panel,origin,cities,opts,depart,from,to,budgetUsd*.9,q.adults);
  const canContinue=(panel,c,d)=>[...(panel.onward.get(c)||[])].some(to=>canSpan(panel,d,c,to));
  const features = new Map(lead.filter(x=>cities.has(x.to)).map(x=>{
    const c=cities.get(x.to);
    const direct = root.filter(r=>r.destination===x.to && dates.includes(r.departureDate) && quality(r,now));
    const qualityRows=direct.filter(r=>Number.isFinite(r.stops)&&Number.isFinite(r.durationMinutes));
    const comfort=mean(qualityRows.map(r=>1/(1+r.stops+r.durationMinutes/360)))??.5;
    const coverage=uniqueDayRows(direct)/dates.length;
    const gateway=dates.filter(d=>canContinue(known,x.to,d)).length/dates.length;
    const value=c.attractiveness;
    const interest=fit(c,wanted);
    const affordable=Math.max(0,1-2*x.medianUsd*q.adults/(budgetUsd*.9));
    const nonstopShare=mean(qualityRows.map(r=>Number(r.stops===0)));
    const minutes=mean(qualityRows.map(r=>r.durationMinutes));
    const secondaryPrior=foundation.get(c.cityId)?.group==='GROUP_2';
    return [x.to,{comfort,coverage,gateway,value,interest,affordable,nonstopShare,minutes,secondaryPrior,
      seasonalObservation:null,
      score:.30*interest+.25*gateway+.15*comfort+.10*coverage+.10*value+.10*affordable}];
  }));
  const price=lead.map(x=>x.to);
  const experience=[...features].sort((a,b)=>b[1].score-a[1].score||a[0].localeCompare(b[0]));
  const qualified=experience.filter(([,f])=>f.gateway>0&&f.affordable>0);
  const allowance=arm.adaptive ? Math.min(budgetUsd/q.adults<1100?1:2,qualified.length) : arm.reserve;
  const picked=new Set(price.slice(0,24-allowance));
  for(const [code] of arm.adaptive?qualified:experience){
    if(picked.size===24)break;
    picked.add(code);
  }
  for(const code of price){if(picked.size===24)break;picked.add(code);}
  const base=new Set(price.slice(0,24));
  const onwardRows=buckets?[...picked].flatMap(c=>buckets.get(c)||[]):partitions.filter(r=>picked.has(r.origin));
  const loaded=[...root,...calendar,...onwardRows.filter(r=>months.includes(r.month))];
  const populatedReadKeys=new Set([...root,...onwardRows].filter(r=>months.includes(r.month)).map(r=>r.origin+'#'+r.month)).size;
  const active=book(origin,now,loaded.filter(r=>months.includes(r.month)));
  const panel=index(loaded,now);
  const inst=buildInstance({origin,dates,fareBook:active,catalogue:cat,hotelPrior:createHotelPrior({baseNightly:()=>72}),
    calibration,query,nowMs:now,minTier:'standard'});
  const restrict=inst.restrict;
  if(arm.neighbour||arm.date) inst.restrict=(codes,k)=>{
    const view=restrict(codes,k), existing=view.neighbours;
    view.neighbours=c=>{
      const original=existing(c);
      if(c===origin||!arm.neighbour||original.length<k)return original;
      const extra=active.coverage(c).map(x=>x.to).filter(to=>view.cities.has(to)&&!original.includes(to))
        .find(to=>dates.some(d=>canSpan(panel,d,c,to)));
      return extra ? [...original.slice(0,-1),extra] : original;
    };
    if(arm.date&&dates.length>14) view.startDates=c=>months.flatMap(m=>{
      const priced=dates.filter(d=>d.startsWith(m)).map(d=>({d,f:inst.fare(origin,c,d)})).filter(x=>x.f)
        .sort((a,b)=>a.f.mu+a.f.sd**2/2-b.f.mu-b.f.sd**2/2||a.d.localeCompare(b.d));
      const first=priced.slice(0,4);
      if(first.length===4&&!first.some(x=>canContinue(panel,c,x.d))){
        const extra=priced.slice(4).find(x=>canContinue(panel,c,x.d));
        if(extra) first[3]=extra;
      }
      return first.map(x=>x.d).sort();
    });
    return view;
  };
  const intakeMs=performance.now()-t0;
  const filteredCalendar=new Set(calendar.filter(r=>r.observedAtKnown===true&&Number.isFinite(r.maxStops)&&r.maxStops<=1)
    .map(r=>key(r.origin,r.destination,r.departureDate)));
  const offlineRegionalProxy=arm.proxy ? (a,b,d,hop)=>hop.source==='ignav-calendar'&&hop.durationMinutes==null&&
    filteredCalendar.has(key(a,b,d))&&distanceKm(cities.get(a),cities.get(b))<=1500 : undefined;
  const result=search(inst,{budgetUsd},{...opts,deadlineMs:5000,datesPerMonth:dates.length>14&&!arm.date?4:0,
    dateEvidenceGuard:arm.productionDate===true&&!pq.fixedDates,offlineRegionalProxy});
  if(!buckets)assert.equal(result.scope.truncated,null);
  assert.ok(result.all.every(t=>t.planningUsd<=result.limitUsd+.01 && t.stays.every(s=>s.nights>=cities.get(s.city).minNights)));
  assert.equal(picked.size,Math.min(price.length,24));
  const trips=result.all;
  const exact=t=>t.legs.every(l=>!l.mirrored&&!l.dateEstimated&&active.evidence(l.from,l.to,l.date)==='observed');
  const cityCodes=[...new Set(trips.flatMap(t=>t.cities))];
  const ranker=createRanker(), home=catalogue({codes:[origin]})[0];
  const ctx={cities,limitUsd:result.limitUsd,originCountry:home?.countryCode,originPos:home,party:inst.party};
  const ranked=ranker.rank(trips,ctx,{topN:12}).filter((t,i,a)=>a.findIndex(x=>groupKey(x)===groupKey(t))===i);
  const config={maxChecks:8,maxSends:20,similarity:ranker.similarity,ctx};
  const prev=oldVerifier.plan(ranked,config);
  const next=fixedVerifier.plan(ranked,{...config,hotelPrefetch:true});
  const sequential=fixedVerifier.plan(ranked,config);
  assert.equal(JSON.stringify(sequential.order),JSON.stringify(prev.order),'FIX-3 must preserve sequential order');
  const summarize=p=>({sends:p.sends,firstTwo:p.order.slice(0,2).map(t=>t.cities.length),
    exactFirstTwo:p.order.slice(0,2).filter(exact).length,checks:p.order.length,estimatedPasses:p.expectedPasses});
  for(const p of [prev,next])assert.ok(p.sends<=20&&p.order.length<=8);
  return {origin,query:q.id,arm:arm.id,reads:(picked.size+1)*months.length,
    evidenceSwaps:result.scope.dateEvidenceSwaps??0,
    populatedReadKeys,
    truncated:result.scope.truncated,
    reserveUsed:[...picked].filter(c=>!base.has(c)),removedReads:[...base].filter(c=>!picked.has(c)),sets:new Set(trips.map(groupKey)).size,
    multiSets:new Set(trips.filter(t=>t.cities.length>1).map(groupKey)).size,exactMultiSets:new Set(trips.filter(t=>t.cities.length>1&&exact(t)).map(groupKey)).size,
    exactMultiSetKeys:[...new Set(trips.filter(t=>t.cities.length>1&&exact(t)).map(groupKey))].sort(),
    exactItineraryKeys:[...new Set(trips.filter(exact).map(t=>t.legs.map(l=>key(l.from,l.to,l.date)).join('|')))].sort(),
    singles:trips.filter(t=>t.cities.length===1).length,multis:trips.filter(t=>t.cities.length>1).length,
    exact:trips.filter(exact).length,exactMulti:trips.filter(t=>t.cities.length>1&&exact(t)).length,
    calendarExactMulti:trips.filter(t=>t.cities.length>1&&exact(t)&&t.legs.some(l=>l.source==='ignav-calendar')).length,
    mirrored:trips.filter(t=>t.legs.some(l=>l.mirrored)).length,
    cheapest:trips.length?Math.min(...trips.map(t=>t.planningUsd)):null,
    cities:cityCodes.length,countries:new Set(cityCodes.map(c=>cities.get(c).countryCode)).size,
    interest:round(mean(ranked.flatMap(t=>t.cities.map(c=>fit(cities.get(c),wanted))))),
    rankedDetails:ranked.slice(0,3).map(t=>({cities:t.cities,planningUsd:t.planningUsd})),
    gateway:round(mean([...picked].map(c=>features.get(c)?.gateway??0))),
    sampleFeatures:[...picked].slice(-4).map(c=>({code:c,...features.get(c)})),
    intakeMs:round(intakeMs),elapsedMs:round(performance.now()-t0),old:summarize(prev),fix3:summarize(next)};
}

if(require.main!==module) {
  module.exports={measure,loadFix,ARM};
} else {
const fixed=loadFix();
const history=catalogue({codes:['LIS']})[0];
assert.equal(fit(history,['history']),.5);
const test=synthetic('YTO');
const sample=test.partitions[0];
assert.equal(quality(sample,test.now),true);
for(const flags of [{dateEstimated:true},{mirrored:true},{syntheticEstimate:true},{observedAtKnown:false},{freshness:'stale'}]){
  assert.equal(quality({...sample,...flags},test.now),false);
}
assert.equal(quality({...sample,observedAt:'2026-11-01'},test.now),false);
assert.equal(quality({...sample,observedAt:'2026-12-05'},test.now),false);
const probeCities=new Map(['AMS','BRU'].map(c=>[c,{minNights:2,maxNights:2}]));
const probeLegs=[['YTO','AMS','2027-01-05'],['AMS','BRU','2027-01-07'],['BRU','YTO','2027-01-09']]
  .map(([origin,destination,departureDate])=>({...sample,origin,destination,departureDate,priceUsd:50,durationMinutes:90}));
const probe=(rows,budget=1000)=>witness(index(rows,test.now),'YTO',probeCities,{minDays:4,maxDays:4,maxCities:2},
  '2027-01-05','AMS','BRU',budget,1);
assert.equal(probe(probeLegs),true);
assert.equal(probe(probeLegs,400),false);
assert.equal(probe(probeLegs.slice(0,2)),false);
assert.equal(probe([probeLegs[0],{...probeLegs[1],departureDate:'2027-01-06'},probeLegs[2]]),false);
assert.equal(probe([probeLegs[0],{...probeLegs[1],durationMinutes:550},probeLegs[2]]),false);
const fromSnapshot=fixtureFile==='--snapshot';
const fixtures=fromSnapshot?historical(process.argv[3]):fixtureFile?JSON.parse(fs.readFileSync(fixtureFile,'utf8')):[test,synthetic('YUL')];
const arms=fromSnapshot?ARM.filter(a=>a.id==='24/0'||a.productionDate):ARM;
const cases=fixtures.flatMap(f=>f.queries.flatMap(q=>arms.map(a=>measure(f,q,a,fixed))));
// Conservative offline upper bound for a reserve: compare both already-computed
// arms and reject swaps that lose any exact affordable pair. No extra reads in serving.
const gatewayProtection=fromSnapshot?[]:cases.filter(c=>c.arm==='24/0').map(base=>{
  const alt=cases.find(c=>c.origin===base.origin&&c.query===base.query&&c.arm==='adaptive');
  const alternative=new Set(alt.exactItineraryKeys);
  const lost=base.exactItineraryKeys.filter(k=>!alternative.has(k)).length;
  return {origin:base.origin,query:base.query,lost,accepted:lost===0&&alt.exactMultiSets>base.exactMultiSets};
});
console.log(JSON.stringify({fix:FIX,evidence:fixtures.map(f=>f.evidence),cases,gatewayProtection},null,2));
}
