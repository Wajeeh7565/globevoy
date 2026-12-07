'use strict';
const fs=require('node:fs');
const { createHash }=require('node:crypto');

const positive=x=>Number.isFinite(x)&&x>0;
const median=list=>list.length?[...list].sort((a,b)=>a-b)[Math.floor(list.length/2)]:null;
const valid=x=>x.feeInclusive===true&&x.sameDatesPartyAndTier===true&&x.currency==='USD'&&
  typeof x.searchGroup==='string'&&x.searchGroup&&typeof x.cityId==='string'&&x.cityId&&
  Number.isFinite(Date.parse(x.observedAt))&&positive(x.plannedHotelUsd)&&positive(x.actualHotelUsd);
function experiment(rows){
  const exact=rows.filter(valid);
  const all=[...new Set(exact.map(r=>r.searchGroup))].map(group=>({group,
    at:Math.max(...exact.filter(r=>r.searchGroup===group).map(r=>Date.parse(r.observedAt)))})).sort((a,b)=>a.at-b.at||a.group.localeCompare(b.group));
  if(all.length<30)return {eligibleRows:exact.length,distinctSearches:all.length,status:'insufficient-matched-pairs'};
  const split=all[Math.floor(all.length*.7)].at;
  const groups=new Set(all.filter(g=>g.at<split).map(g=>g.group));
  const training=exact.filter(r=>groups.has(r.searchGroup)&&Date.parse(r.observedAt)<split);
  const holdout=exact.filter(r=>!groups.has(r.searchGroup)&&Date.parse(r.observedAt)>=split);
  if(!training.length||!holdout.length)return {status:'no-disjoint-temporal-holdout'};
  const weights=new Map();
  for(const r of training){
    if(!weights.has(r.cityId))weights.set(r.cityId,[]);
    weights.get(r.cityId).push(r.actualHotelUsd/r.plannedHotelUsd);
  }
  const estimate=(r,calibrated)=>{
    const sample=weights.get(r.cityId)||[];
    if(!calibrated||sample.length<5)return r.plannedHotelUsd;
    const raw=median(sample),factor=1+(raw-1)*sample.length/(sample.length+12);
    return r.plannedHotelUsd*Math.min(1.4,Math.max(0.9,factor));
  };
  const metrics=calibrated=>{
    const comparisons=holdout.map(r=>({r,value:estimate(r,calibrated)}));
    const observed=comparisons.filter(({r})=>positive(r.protectedHotelBudgetUsd));
    return {medianSignedError:median(comparisons.map(({r,value})=>value/r.actualHotelUsd-1)),
      medianAbsoluteError:median(comparisons.map(({r,value})=>Math.abs(value/r.actualHotelUsd-1))),
      severeUnderestimation:comparisons.filter(({r,value})=>value<0.8*r.actualHotelUsd).length,
      modeledBudgetFalsePass:observed.filter(({r,value})=>value<=r.protectedHotelBudgetUsd&&r.actualHotelUsd>r.protectedHotelBudgetUsd).length,
      modeledBudgetFalseReject:observed.filter(({r,value})=>value>r.protectedHotelBudgetUsd&&r.actualHotelUsd<=r.protectedHotelBudgetUsd).length,
      viableCitiesRetained:new Set(observed.filter(({r,value})=>value<=r.protectedHotelBudgetUsd&&r.actualHotelUsd<=r.protectedHotelBudgetUsd).map(({r})=>r.cityId)).size,
      budgetComparisons:observed.length};
  };
  return {status:'modeled-holdout',split:new Date(split).toISOString(),training:training.length,holdout:holdout.length,
    baseline:metrics(false),calibrated:metrics(true)};
}
function analyze(bounds, exact=[]){
  const rows=bounds.rows||[],lower=rows.filter(r=>r.kind==='lower'),upper=rows.filter(r=>r.kind==='upper');
  return { total:rows.length,lower:lower.length,upper:upper.length,
    definiteUnderestimates:lower.filter(r=>r.boundUsd>=r.plannedHotelsUsd).length,
    definiteSevereUnderestimates:lower.filter(r=>r.boundUsd>=1.25*r.plannedHotelsUsd).length,
    definiteOverestimates:upper.filter(r=>r.boundUsd<r.plannedHotelsUsd).length,
    censoredByParty:bounds.byAdults??null,censoredByStops:bounds.byStops??null,censoredByCityCombination:bounds.byCity??null,
    missingDimensions:['exact-live-total','room-and-tier','exact-stay-dates-and-duration','property-fee-basis','source-price-index-level'],
    calibration:experiment(exact)};
}
if(require.main===module){
  const [bounds,exact]=process.argv.slice(2);
  if(!bounds)throw Error('Usage: v54-hotel-calibration.cjs <authorized-bounds.json> [exact-matched-rows.json]');
  const input=fs.readFileSync(bounds);
  console.log(JSON.stringify({boundsSha256:createHash('sha256').update(input).digest('hex'),
    ...analyze(JSON.parse(input),exact?JSON.parse(fs.readFileSync(exact)).rows:[])},null,2));
}
module.exports={analyze,experiment};
