'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const { earlyBurden, scheduleBounds }=require('../../backend/services/domain/routing/early-travel-burden');
const node=(airportCode,latitude,longitude)=>({airportCode,latitude,longitude});
const yyz=node('YYZ',43.68,-79.63), yul=node('YUL',45.47,-73.74), yow=node('YOW',45.32,-75.67),lis=node('LIS',38.77,-9.13),vno=node('VNO',54.63,25.28);
const trip=(stops,dates)=>({origin:yyz,stops,legs:[yyz,...stops,yyz].slice(0,-1).map((from,i)=>({from,to:stops[i]??yyz,mode:'flight',departureDate:dates[i],durationMinutes:1600,stops:3}))});
test('early screening rejects fixed short long-haul stays and preserves plausible routes with unknown schedules',()=>{
  assert.deepEqual(earlyBurden(trip([yul,yow],['2027-01-10','2027-01-12','2027-01-15'])),[]);
  const impossible=trip([lis,vno],['2027-01-10','2027-01-12','2027-01-15']);
  assert.ok(earlyBurden(impossible).includes('insufficient-nights-for-travel-burden'));
  assert.ok(earlyBurden(impossible).includes('five-night-trip-should-not-chain-long-haul-destinations'));
  assert.deepEqual(earlyBurden(trip([lis,vno],['2027-01-10','2027-01-16','2027-01-22'])),[]);
});
test('schedule bounds use the earliest compatible arrival and cheapest physical burden across a complete product set',()=>{
  const tour=trip([yul,yow],['2027-01-10','2027-01-12','2027-01-15']), leg=tour.legs[0], now=Date.parse('2027-01-01');
  const source={kind:'authorized-compatible-products',completeForVerification:true,source:'fixture',from:'YYZ',to:'YUL',
    date:leg.departureDate,observedAt:'2027-01-01',expiresAt:'2027-01-02',
    options:[{arrivalDate:'2027-01-11',minutes:100,connections:2},{arrivalDate:'2027-01-10',minutes:70,connections:0}]};
  assert.equal(scheduleBounds(leg,{...source,kind:'published-schedule'},now),null);
  assert.equal(scheduleBounds(leg,{...source,observedAt:null},now),null);
  assert.equal(scheduleBounds(leg,source,now).firstArrival,'2027-01-10');
  assert.deepEqual(earlyBurden(tour,{},l=>l===leg?source:null,now),[]);
  assert.ok(earlyBurden(tour,{},l=>l===leg?{...source,options:source.options.slice(0,1)}:null,now).includes('minimum-two-nights-per-destination-not-met'));
});
