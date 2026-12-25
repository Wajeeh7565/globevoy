'use strict';
// GV-EXPLORE-PRICE-001. Runs the real search and real Explore checks on simulated suppliers, switch off and on. No network.
process.env.AWS_LAMBDA_FUNCTION_NAME='globevoy-recommendations';process.env.BOOKING_EVIDENCE_SIGNING_KEY='offline-replay-key';
globalThis.fetch=()=>{throw Error('network is closed in this replay')};
const {ARMS,buildCases,runArm}=require('./v55-quality-benchmark.cjs'),mod=require('../../backend/services/domain/discovery/selective');
const {getGeneratedTour}=require('../../backend/services/domain/tours/generated-tour'),CARDS=+(process.env.CARDS??4),PART=+process.env.PART||0,PARTS=+process.env.PARTS||1;
(async()=>{const cases=buildCases().filter((_,i)=>i%PARTS===PART),arm=ARMS[0],out={},log=console.log;console.log=console.info=()=>{};
for(const mode of ['off','on']){process.env.FARE_MAP_EXPLORE_LIVE_REUSE=mode;const rows=[];
 const calls=await runArm(arm,cases,3,async(q,o)=>{const query={...q,pool:'1',__gvRequestOrigin687B:'https://globevoy.com'};let pool;const t=performance.now();
  const main=await mod.run(query,(x,y)=>getGeneratedTour(x,{...y,discoverySnapshot:l=>{pool=l.slice();y.discoverySnapshot(l)}}),o);const ms=performance.now()-t;
  const ideas=main.supplement?.explore?.ideas||[],row={tours:[main.tour,...(main.tours||[])].filter(Boolean).map(x=>mod.shape(x)+x.estimatedTotalUsd),ideas:ideas.length,ms,
   updated:ideas.filter(i=>i.liveFlights).length,cities:new Set(ideas.flatMap(i=>i.stops.map(s=>s.city))).size,checks:[]};
  // The page puts multi-city trips first and keeps this order otherwise.
  for(const i of ideas.slice().sort((a,b)=>(b.stops.length>1)-(a.stops.length>1)).slice(0,CARDS)){const planned=pool.find(x=>mod.shape(x)===i.key);
   const r=await getGeneratedTour(q,{...o,selectedDiscovery:i.key,discoveryPlan:planned}).catch(e=>({reason:'error '+e.message.slice(0,60)}));row.checks.push({ok:!!r?.ok&&!!r.tour,reason:r?.ok?'priced':r?.reason})}
  rows.push(row);return main;});
 out[mode]=rows.map((r,i)=>({...r,id:(calls.rows||calls)[i]?.id,ignav:(calls.rows||calls)[i]?.ignavHttpCalls,nuitee:(calls.rows||calls)[i]?.nuiteeHttpCalls}));}
log(JSON.stringify(out));})().catch(e=>{console.error(e);process.exit(1)});
