'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createNetwork } = require('../../../backend/services/domain/flight-intelligence/network');
const pub = require('./toronto-public.cjs');
globalThis.fetch = () => { throw new Error('Offline demonstration'); };
const [, , excerpts, snapshot, mode] = process.argv;
const samples=JSON.parse(readFileSync(excerpts,'utf8'));
const data=readFileSync(snapshot);
assert.equal(createHash('sha256').update(data).digest('hex'),'f10d6d964135a53afec9b9085d3b7d02c1ce2b15210bcd5e114f2a557298fed8');
const [fare]=JSON.parse(data);
const schedule={...pub,asOf:samples.asOf,airports:[...pub.airports,...samples.airports],
  sources:[...pub.sources,...samples.sources],evidence:[...pub.evidence,...samples.evidence]};
const graph=createNetwork(schedule);
if(mode==='--instances') { console.log(JSON.stringify(graph.flights)); process.exit(0); }
if(mode==='--preflight') { console.log(JSON.stringify({authorizedOffline:true,asOf:samples.asOf,schedule,fares:[]})); process.exit(0); }
const diffDays=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
const results=samples.examples.map(example=>{
  const holds=[];
  const legs=example.flightIds.map((id,i)=>{
    const f=graph.flights.find(x=>x.provenance.some(p=>p.id===id));
    assert.ok(f);
    assert.equal(f.minutes,samples.expectedMinutes[id]);
    const prior=fare.calendar.find(r=>r.providerOrigin===f.from && r.providerDestination===f.to &&
      r.departureDate===f.departureDate && r.observedAtKnown && !r.stale && r.priceUsd>0 &&
      Date.parse(r.observedAt)<=Date.parse(samples.asOf));
    assert.ok(prior,'No dated airport fare prior: '+id);
    if(i) assert.ok(f.departure>holds[i-1].arrival);
    holds.push(f);
    return { flight:id,from:f.from,to:f.to,departureDate:f.departureDate,arrivalDate:f.arrivalDate,
      elapsedMinutes:f.minutes,observedAt:prior.observedAt,oneAdultDirectionalPriorUsd:prior.priceUsd };
  });
  const stays=holds.slice(0,-1).map((f,i)=>{
    const n=holds[i+1];
    assert.equal(f.to,n.from);
    const nights=diffDays(f.arrivalDate,n.departureDate);
    assert.ok(nights>=1);
    return { city:f.toCity,checkIn:f.arrivalDate,checkOut:n.departureDate,nights };
  });
  assert.equal(holds[0].fromCity,'YTO');
  assert.equal(holds.at(-1).toCity,'YTO');
  return { id:example.id, fareEvidence:'matched airport-direction-date priors; no offer-level match', legs,stays,
    elapsedDateDays:diffDays(holds[0].departureDate,holds.at(-1).arrivalDate),
    fullLocalDays:stays.reduce((sum,s)=>sum+s.nights-1,0),flightMinutes:legs.reduce((sum,l)=>sum+l.elapsedMinutes,0),
    sumOfFlightPriorsUsd:legs.reduce((sum,l)=>sum+l.oneAdultDirectionalPriorUsd,0),
    totalTripCost:null, interestEvidence:example.interestEvidence };
});
console.log(JSON.stringify({ tzdata:process.versions.tz,coverage:'two documented examples; partial winter only',results },null,2));
