'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {measure,loadFix,ARM}=require('./discovery-002-offline.cjs');
const [file,mode='quick',offsetArg='0']=process.argv.slice(2);
const bytes=fs.readFileSync(file);
const sha=crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(sha,'f10d6d964135a53afec9b9085d3b7d02c1ce2b15210bcd5e114f2a557298fed8');
const [data]=JSON.parse(bytes);
assert.deepEqual([data.root.length,data.partitions.length,data.calendar.length],[819,7084,2262]);
const f={origin:data.origin,now:data.now,root:data.root,partitions:data.partitions,calendar:data.calendar};
assert.ok([...f.root,...f.partitions,...f.calendar].every(r=>['travelpayouts-cached','ignav-calendar'].includes(r.source)));
const profiles=[
  {...data.queries[0],themes:'family'},
  {...data.queries[1],themes:'history'},
  {...data.queries[2],themes:'food culture'},
  {id:'yto-pair-flex',budget:2600,adults:2,month:'2027-01',nights:9,themes:'shopping family'},
  {id:'yto-solo-fixed',budget:1838,adults:1,departureDate:'2027-01-11',returnDate:'2027-01-18',themes:'history'},
  {id:'yto-pair-fixed',budget:2600,adults:2,departureDate:'2027-01-13',returnDate:'2027-01-22',themes:'adventure'}
];
const timingArms=['24/0','production-date','regional-proxy'];
const analysisArms=[...timingArms,'22/2','20/4','18/6','adaptive'];
const fix=loadFix();
function run(arms,phase,iteration) {
  const cases=[];
  for(const [i,q] of profiles.entries()){
    const order=arms.map((_,j)=>arms[(j+i+iteration)%arms.length]);
    for(const id of order)cases.push({...measure(f,q,ARM.find(a=>a.id===id),fix),phase,iteration});
  }
  return cases;
}
if(mode==='city'){
  const path=require('node:path');
  const candidate=require(path.resolve(offsetArg,'backend/services/domain/planner-v2/city-catalogue.js')).catalogue;
  const arm=ARM[0], rows=[];
  for(const theme of ['history','adventure','family','shopping']){
    const tagged=new Set(candidate().filter(c=>c.interestEvidence.some(e=>e.theme===theme)).map(c=>c.code));
    for(const q of [profiles[0],profiles[2],profiles[3]]){
      const query={...q,themes:theme};
      const base=measure(f,query,arm,fix), next=measure(f,query,arm,fix,candidate);
      const coverage=r=>r.rankedDetails.filter(t=>t.cities.some(c=>tagged.has(c))).length;
      rows.push({theme,query:q.id,oldTagged:coverage(base),newTagged:coverage(next),
        changed:JSON.stringify(base.rankedDetails)!==JSON.stringify(next.rankedDetails),
        firstChanged:JSON.stringify(base.rankedDetails[0]?.cities)!==JSON.stringify(next.rankedDetails[0]?.cities),
        oldMinimum:base.cheapest,newMinimum:next.cheapest,oldChecks:base.fix3.checks,newChecks:next.fix3.checks});
    }
  }
  console.log(JSON.stringify({sha,rows},null,2));
} else if(mode==='cold-child') {
  console.log(JSON.stringify(run(timingArms,'cold-process',Number(offsetArg))));
} else {
  const cases=run(analysisArms,'analysis',0);
  if(mode==='repeat'){
    for(let i=0;i<3;i++){
      const child=spawnSync(process.execPath,[__filename,file,'cold-child',String(i)],{encoding:'utf8',maxBuffer:12*1024*1024});
      if(child.status!==0)throw new Error(child.stderr||String(child.error));
      cases.push(...JSON.parse(child.stdout));
    }
    for(let i=0;i<3;i++)cases.push(...run(timingArms,'warm-process',i));
  }
  const rows=cases.filter(x=>x.phase==='analysis');
  const target=new Set([profiles[1].id,profiles[2].id,profiles[3].id]);
  const results=analysisArms.map(arm=>{
    const all=rows.filter(x=>x.arm===arm), focus=all.filter(x=>target.has(x.query));
    const sum=(l,k)=>l.reduce((v,x)=>v+x[k],0);
    const order=(kind)=>all.reduce((v,x)=>v+x[kind].firstTwo.filter(n=>n>1).length,0);
    const sends=(kind)=>all.reduce((v,x)=>v+x[kind].sends,0);
    const lost=all.reduce((n,row)=>{
      const base=rows.find(x=>x.query===row.query&&x.arm==='24/0');
      const retained=new Set(row.exactItineraryKeys);
      return n+base.exactItineraryKeys.filter(x=>!retained.has(x)).length;
    },0);
    return {arm,sets:sum(all,'sets'),exactSets:sum(all,'exactMultiSets'),focusExact:sum(focus,'exactMultiSets'),
      exactCompletions:sum(all,'exactMulti'),swaps:sum(all,'evidenceSwaps'),reads:sum(all,'reads'),lost,
      populatedReads:sum(all,'populatedReadKeys'),calendarExactCompletions:sum(all,'calendarExactMulti'),
      single:sum(all,'singles'),multi:sum(all,'multis'),mirrored:sum(all,'mirrored'),
      oldSends:sends('old'),newSends:sends('fix3'),oldTopMulti:order('old'),newTopMulti:order('fix3'),
      cityOccurrences:sum(all,'cities'),countryOccurrences:sum(all,'countries')};
  });
  const timings=[];
  for(const phase of ['cold-process','warm-process']) for(const arm of timingArms) {
    const all=cases.filter(x=>x.phase===phase&&x.arm===arm);
    if(!all.length)continue;
    const values=all.map(x=>x.elapsedMs).sort((a,b)=>a-b);
    timings.push({phase,arm,n:all.length,p50:values[Math.ceil(.5*values.length)-1],p95:values[Math.ceil(.95*values.length)-1]});
  }
  // Only aggregate counters leave the process. Do not publish route/fare payloads.
  const perProfile=rows.map(({query,arm,sets,exactMultiSets,evidenceSwaps,reads,old,fix3,cheapest,removedReads})=>
    ({query,arm,sets,exactMultiSets,evidenceSwaps,reads,oldSends:old.sends,newSends:fix3.sends,modeledMinimum:cheapest,removed:removedReads.length}));
  console.log(JSON.stringify({sha,results,timings,perProfile},null,2));
}
