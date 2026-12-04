'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createDateSelector}=require('../../backend/services/domain/planner-v2/date-evidence');
const {createFareBook}=require('../../backend/services/domain/planner-v2/fare-book');
const {DEFAULTS}=require('../../backend/services/domain/planner-v2/planner-core');
const {runV2}=require('../../backend/services/domain/planner-v2/v2-optimizer');

const now=Date.parse('2026-12-04');
const start=['2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05'];
const k=(a,b,d)=>[a,b,d].join('/');
function trial({protect=false, missingReturn=false, expensive=false, keepWitness=false, deadline=1000}={}) {
  const keys=new Map();
  const put=(a,b,d,p)=>keys.set(k(a,b,d),{mu:Math.log(p),sd:0,stops:0,durationMinutes:100});
  for(const d of start)put('YTO','AMS',d,100);
  put('AMS','BRU','2027-01-07',expensive?900:100);
  if(!missingReturn)put('BRU','YTO','2027-01-09',100);
  if(protect)put('AMS','YTO','2027-01-08',75);
  if(keepWitness){put('AMS','BRU','2027-01-06',100);put('BRU','YTO','2027-01-08',100);}
  const info={minNights:2,maxNights:4};
  const inst={origin:'YTO',cities:new Map([['AMS',info],['BRU',info]]),
    book:{evidence:(...x)=>keys.has(k(...x))?'observed':'missing'},
    fare:(...x)=>keys.get(k(...x)),stay:()=>({mu:Math.log(55),sd:0}),neighbours:()=>['BRU']};
  return createDateSelector(inst,{...DEFAULTS,minDays:4,maxDays:4},600,Date.now()+deadline)('AMS',start,4);
}
test('one exact compatible alternative replaces at most one date',()=>{
  assert.deepEqual(trial(),[...start.slice(0,3),start[4]]);
});
test('preserves existing compatible and cheapest single-city starts',()=>{
  assert.deepEqual(trial({protect:true}),[start[0],start[1],start[4],start[3]]);
  assert.deepEqual(trial({keepWitness:true}),start.slice(0,4));
});
test('missing reverse, unaffordable trip and exhausted clock preserve baseline',()=>{
  for(const opts of [{missingReturn:true},{expensive:true},{deadline:-1}])assert.deepEqual(trial(opts),start.slice(0,4));
});
test('fare evidence distinguishes exact, stale, moved, mirrored, unknown and inferred data',()=>{
  const d=start[0], row={origin:'YTO',destination:'AMS',departureDate:d,source:'travelpayouts-month-matrix',priceUsd:100,observedAt:new Date(now).toISOString()};
  const read=(extra={})=>createFareBook({nowMs:now,home:'YTO'}).addRows([{...row,...extra}]);
  const base=read();
  assert.equal(base.evidence('YTO','AMS',d),'observed');
  assert.equal(base.evidence('YTO','AMS',start[1]),'inferred');
  assert.equal(base.evidence('AMS','YTO',d),'mirrored');
  assert.equal(base.evidence('YTO','BRU',d),'missing');
  assert.equal(read({observedAt:'2026-11-01'}).evidence('YTO','AMS',d),'stale');
  assert.equal(read({freshness:'stale'}).evidence('YTO','AMS',d),'stale');
  assert.equal(read({observedAt:null}).evidence('YTO','AMS',d),'inferred');
  assert.equal(read({source:'serpapi-explore'}).evidence('YTO','AMS',d),'inferred');
  assert.equal(read({source:'ignav-calendar',observedAtKnown:false}).evidence('YTO','AMS',d),'inferred');
});
test('fixed-date searches ignore the date-guard flag through Hybrid V2',async()=>{
  const query={origin:'Toronto (YTO)',budget:2500,currency:'USD',adults:1,
    departureDate:'2027-01-05',returnDate:'2027-01-10'};
  const make=(origin,destination,departureDate)=>({origin,destination,departureDate,month:'2027-01',
    priceUsd:125,source:'travelpayouts-month-matrix',observedAt:new Date(now).toISOString()});
  const options={now,fallback:false,readRoutes:async (origin,month)=>month!=='2027-01'?[]:origin==='YTO'
    ? [make('YTO','AMS','2027-01-05')] : [make('AMS','YTO','2027-01-10')]};
  const base=await runV2(query,{...options,env:{}});
  const guarded=await runV2(query,{...options,env:{PLANNER_V2_DATE_EVIDENCE_GUARD:'on'}});
  assert.ok(base.ranked.length);
  assert.deepEqual(guarded.ranked,base.ranked);
  assert.deepEqual(guarded.reads,base.reads);
  assert.equal(guarded.scope.dateEvidenceSwaps,undefined);
});
