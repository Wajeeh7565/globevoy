'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {analyze,experiment}=require('../../ops/planner-v2/v54-hotel-calibration.cjs');

test('censored hotel amounts cannot be used to fit exact fee-inclusive calibration',()=>{
  const r=analyze({rows:[
    {kind:'lower',boundUsd:150,plannedHotelsUsd:100},
    {kind:'upper',boundUsd:90,plannedHotelsUsd:100},
    {kind:'lower',boundUsd:80,plannedHotelsUsd:100},
  ]});
  assert.deepEqual([r.definiteUnderestimates,r.definiteSevereUnderestimates,r.definiteOverestimates],[1,1,1]);
  assert.equal(r.calibration.status,'insufficient-matched-pairs');
});

test('hotel evaluation uses disjoint dated search groups and reports false rejects as well as errors',()=>{
  const rows=Array.from({length:40},(_,i)=>({
    searchGroup:'search-'+i, cityId:'city-a', observedAt:new Date(Date.UTC(2027,0,i+1)).toISOString(),
    feeInclusive:true, sameDatesPartyAndTier:true, currency:'USD', plannedHotelUsd:100,actualHotelUsd:145,protectedHotelBudgetUsd:110,
  }));
  rows.push({...rows[39], observedAt:rows[0].observedAt});
  rows.push({...rows[30], feeInclusive:false, actualHotelUsd:1000});
  const r=experiment(rows);
  assert.equal(r.status,'modeled-holdout');
  assert.deepEqual([r.training,r.holdout],[28,12]);
  assert.equal(r.baseline.modeledBudgetFalsePass,12);
  assert.equal(r.calibrated.modeledBudgetFalsePass,0);
  assert.equal(r.calibrated.modeledBudgetFalseReject,0);
  assert.ok(r.calibrated.medianAbsoluteError<r.baseline.medianAbsoluteError);
});
