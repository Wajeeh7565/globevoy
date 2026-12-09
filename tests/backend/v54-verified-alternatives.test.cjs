'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const { createStore }=require('../../backend/services/domain/tours/verified-alternatives');
const now=Date.parse('2026-12-07T09:00Z'), sid='0123456789abcdef'.repeat(3);
const query={pool:'1',poolShow:'1',origin:'YYZ',currency:'CAD',budget:'2500',adults:'1'};
const trip=city=>{
  const ev=departureDate=>({sourceType:'LIVE',exactDateMatch:true,departureDate,observedAt:new Date(now).toISOString()});
  const legs=['2027-01-10','2027-01-15'].map(departureDate=>({departureDate,liveFareVerified:true,providerDateEvidence:ev(departureDate)}));
  const stops=[{cityId:city,arrivalDate:'2027-01-10',departureDate:'2027-01-15',hotel:{nuiteeLiveRate:{
    sourceType:'LIVE',privateRoom:true,checkin:'2027-01-10',checkout:'2027-01-15',observedAt:new Date(now).toISOString()}}}];
  return {legs,stops,estimatedTotalUsd:800,usableTripBudgetUsd:1200,itineraryDatePlan:{consistent:true},
    displayBudget:{affordabilityStatus:'within-protected-budget',lineItems:{exactTotal:1000}}};
};
test('one fresh verified spare can be consumed by the same search and browser session with single-use token rotation',()=>{
  const cache=createStore(),mex=trip('mex'),lis=trip('lis'),yyz=trip('yyz');
  assert.equal(cache.retain(query,null,[mex,lis],[yyz],now),null,'sessionless retain is refused');
  assert.equal(cache.retain(query,'short',[mex,lis],[yyz],now),null,'invalid session retain is refused');
  const token=cache.retain(query,sid,[mex,mex,lis,yyz],[yyz],now);
  const shuffle={...query,shuffle:'1',seenRoutes:'["yyz"]'};
  assert.ok(token);
  assert.equal(cache.take(shuffle,null,token,()=>true,now),null,'sessionless take is refused');
  assert.equal(cache.take(shuffle,sid+'x',token,()=>true,now),null,'cross-session take is refused');
  assert.equal(cache.take({...shuffle,currency:'USD'},sid,token,()=>true,now),null,'changed search take is refused');
  assert.equal(cache.take({...shuffle,poolShow:'3'},sid,token,()=>true,now),null,'non-guest poolShow is refused');
  assert.equal(cache.take(query,sid,token,()=>true,now),null,'non-shuffle take is refused');
  const first=cache.take(shuffle,sid,token,()=>true,now);
  assert.equal(first.tour.stops[0].cityId,'mex');
  assert.equal(first.remaining,1);
  assert.ok(first.token && first.token!==token,'remaining spare rotates to a fresh single-use token');
  assert.equal(cache.take(shuffle,sid,token,()=>true,now),null,'original token cannot be redeemed twice');
  assert.equal(cache.take(shuffle,sid,first.token,()=>false,now),null,'rejected spare consumes rotated token');
  assert.equal(cache.take(shuffle,sid,first.token,()=>true,now),null,'rotated token cannot be redeemed twice');
});
test('concurrent redemption attempts on the same token succeed at most once', async ()=>{
  const cache=createStore(),mex=trip('mex'),lis=trip('lis');
  const token=cache.retain(query,sid,[mex,lis],[],now);
  const shuffle={...query,shuffle:'1'};
  const results=await Promise.all([
    Promise.resolve().then(()=>cache.take(shuffle,sid,token,()=>true,now)),
    Promise.resolve().then(()=>cache.take(shuffle,sid,token,()=>true,now)),
    Promise.resolve().then(()=>cache.take(shuffle,sid,token,()=>true,now))
  ]);
  const winners=results.filter(Boolean);
  assert.equal(winners.length,1,'exactly one concurrent redemption wins');
  assert.equal(winners[0].tour.stops[0].cityId,'mex');
  assert.ok(winners[0].token && winners[0].token!==token);
  const second=cache.take(shuffle,sid,winners[0].token,()=>true,now);
  assert.equal(second.tour.stops[0].cityId,'lis');
  assert.equal(second.token,null);
  assert.equal(second.remaining,0);
});
test('stale, estimated, and over-budget candidates fall back to ordinary verification',()=>{
  const cache=createStore(),candidate=trip('mex');
  const token=cache.retain(query,sid,[candidate],[],now);
  assert.equal(cache.take({...query,shuffle:'1'},sid,token,()=>true,now+90001),null);
  assert.equal(cache.retain(query,sid,[{...candidate,estimatedTotalUsd:1300}],[],now),null);
  candidate.legs[0].liveFareVerified=false;
  assert.equal(cache.retain(query,sid,[candidate],[],now),null);
});
