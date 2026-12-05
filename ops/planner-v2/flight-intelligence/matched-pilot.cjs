'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createNetwork, shift, isoDate } = require('../../../backend/services/domain/flight-intelligence/network');
const { runComparison } = require('../../../backend/services/domain/flight-intelligence/experience');
const { createFareBook } = require('../../../backend/services/domain/planner-v2/fare-book');
const { catalogue, wantedThemes } = require('../../../backend/services/domain/planner-v2/city-catalogue');
const { buildInstance } = require('../../../backend/services/domain/planner-v2/planner-instance');
const { createFeasibility } = require('../../../backend/services/domain/planner-v2/feasibility');
const { fromSetting } = require('../../../backend/services/domain/planner-v2/flight-calibration');
const { createHotelPrior } = require('../../../backend/services/domain/pricing/hotel-prior');
const { evidence: regional, ground } = require('./regional-pilot.cjs');
const winterSchedule = require('./winter-schedule.cjs');
const { equivalentSource, inCohort, isDatePass, matchesJourney } = require('./matched-evidence.cjs');
const { evaluateQuality } = require('./recommendation-quality.cjs');

// This command consumes normalized local snapshots only. It never acquires or verifies inventory.
const key = (a, b, day) => [a,b,day].join('|');
const WINDOW = { winter:'2027-01-11', summer:'2027-06-21' };
const scenarios = [
  ['strict','winter',1000,1,4,5,['food']],
  ['flexible','winter',1500,1,4,8,['family','food']],
  ['heritage','winter',2500,1,5,8,['history','culture','architecture']],
  ['winter_open_jaw','winter',3000,1,9,13,['history','culture','architecture']],
  ['explore','summer',3000,1,6,11,['architecture','food','culture']],
  ['adventure','summer',4000,2,7,13,['adventure','nature']],
];
const winterScenarios = [
  ['savings','winter',1000,1,4,6,['beaches','family']],
  ['balanced','winter',2300,1,5,9,['beaches','history','culture']],
  ['heritage','winter',4100,1,7,13,['history','culture','architecture']],
];
const originalJoins = [
  ['AC1022','2027-01-12'], ['AC1027','2027-01-18'], ['AT211','2027-01-11'],
  ['AT982','2027-01-18'], ['TP257','2027-01-23'],
];
const winterInterests = [
  ['fort-lauderdale-us','family','The area tourism board describes family activities and parks.',
    'https://www.visitlauderdale.com/blog/stories/post/affordable-family-travel/'],
  ['fort-lauderdale-us','beaches','The area tourism board lists Atlantic beaches.', 'https://www.visitlauderdale.com/things-to-do/beaches/'],
  ['lisbon-pt','history','Alfama is a historic Lisbon district.', 'https://www.visitlisboa.com/en/places/alfama'],
  ['lisbon-pt','culture','The Alfama guide documents the district’s fado tradition.', 'https://www.visitlisboa.com/en/places/alfama'],
  ['porto-pt','history','The historic centre of Porto is a World Heritage Site.', 'https://whc.unesco.org/en/list/755/'],
  ['porto-pt','architecture','UNESCO documents Porto’s architectural development along the Douro.', 'https://whc.unesco.org/en/list/755/'],
  ['casablanca-ma','architecture','The national tourism board describes Hassan II Mosque in Casablanca.',
    'https://www.visitmorocco.com/en/travel/casablanca'],
].map(([cityId, theme, fact, sourceUrl]) => ({ cityId, theme, fact, sourceUrl, confidence:'primary-published' }));

function representative(t) {
  return { cities:t.cities, start:t.start, homeArrival:t.end, stays:t.stays.map(s=>[s.city,s.checkIn,s.nights]),
    modeledPlanningUsd:t.planningUsd, interestHits:[...new Set(t.experience?.matches.flatMap(m=>m.hits.map(h=>h.interest)) ?? [])].sort(),
    interests:t.experience?.matches.map(m=>m.hits), feasibility:t.guard?.diagnostics ?? null,
    scheduledHours:t.experience?.flightHours ?? null, fullLocalDays:t.experience?.fullLocalDays ?? null,
    choices:t.experience && { dimension:t.experience.alternativeDimensions.destinationCount,
      lodging:t.experience.alternativeDimensions.lodgingChoices.map(options=>options.map(o=>[o.tier,o.totalUsd])),
      flights:t.experience.alternativeDimensions.flightChoices.map(options=>options.map(j=>({ flights:j.legs.map(f=>f.operator+f.number),
        departureUtc:new Date(j.departure).toISOString(), arrivalUtc:new Date(j.arrival).toISOString(), minutes:j.minutes }))),
      convenience:t.experience.convenience },
    legs:t.legs.map(l=>({ from:l.from,to:l.to,departure:l.date,fareSource:l.source,observedAt:l.observedAt,
      arrival:l.schedule?.arrivalDate ?? null, flights:l.schedule?.legs.map(f=>[f.operator+f.number,f.from,f.to,f.departure,f.arrival]) ?? [] })) };
}
const identity = t => [t.start,t.end,t.key,t.legs.map(l=>l.date).join('/')].join('|');
const citySet = t => [...t.cities].sort().join('|');
const cheapest = pool => pool.length ? Math.min(...pool.map(t=>t.planningUsd)) : null;

function run(file, cacheFile, cityFactsFile, quality = false) {
  const winterOnly=file==='--winter';
  const dataset=winterOnly ? { authorizedOffline:true, asOf:winterSchedule.asOf, schedule:winterSchedule, fares:[], interests:winterInterests,
    fx:{cadToUsd:0.7352,asOf:'2026-12-04',source:'Fixed offline replay assumption'},
    hotelPrior:{nightlyUsd:72,source:'Fixed offline room-rate prior, no hotel quotes'} } : JSON.parse(readFileSync(file,'utf8'));
  const bytes=readFileSync(cacheFile);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'f10d6d964135a53afec9b9085d3b7d02c1ce2b15210bcd5e114f2a557298fed8');
  const [cache]=JSON.parse(bytes);
  const clock=Date.parse(dataset.asOf);
  assert.ok(dataset.authorizedOffline && Number.isFinite(clock) && dataset.schedule.asOf === dataset.asOf);
  const graph=createNetwork(dataset.schedule);
  assert.ok(!dataset.schedule.synthetic && graph.flights.every(f=>f.kind==='published'));
  const requestedSeasons=quality ? dataset.seasons ?? ['winter'] : winterOnly ? ['winter'] : Object.keys(WINDOW);
  assert.ok(requestedSeasons.length && requestedSeasons.every(s=>s in WINDOW && graph.from<=WINDOW[s] && graph.to>=shift(WINDOW[s],19)));
  const evidence=[...regional,...(cityFactsFile ? JSON.parse(readFileSync(cityFactsFile)).evidence : []),
    ...(quality ? winterInterests : []),...(dataset.interests ?? [])];
  const procured=dataset.fares.map(row=>{
    assert.ok(row.authorizedOffline && (['ignav-calendar','travelpayouts-cached'].includes(row.source) || isDatePass(row.source)));
    assert.ok(isoDate(row.departureDate) && row.priceUsd>0 && row.priceBasis==='one-adult-one-way-all-in');
    assert.equal(row.scope==='airport',Boolean(row.providerOrigin && row.providerDestination));
    assert.ok(['airport','market'].includes(row.scope));
    return { ...row, month:row.departureDate.slice(0,7), stops:row.actualStops ?? null,
      fareBasisCompatible:true };
  });
  const previous=[...cache.root,...cache.partitions,...cache.calendar].map(r=>({
    ...r,stops:null,scope:r.providerOrigin && r.providerDestination ? 'airport' : 'market',
    fareBasisCompatible:!r.stale && r.observedAtKnown!==false,
  }));
  const fresh = r => inCohort(r, clock);
  const existingRoot=previous.filter(r=>(r.origin==='YTO'||r.source==='ignav-calendar') && fresh(r));
  const slotsFor=rows=>createFareBook({nowMs:clock,home:'YTO'}).addRows(rows).coverage('YTO').slice(0,24).map(r=>r.to);
  const originalSlots=slotsFor(existingRoot);
  const affordabilityOrigins=new Set(quality && originalSlots.length===24 ? originalSlots : slotsFor([...existingRoot,...procured.filter(fresh)]));
  const eligible=[...previous.filter(r=>r.origin==='YTO'||r.source==='ignav-calendar'||affordabilityOrigins.has(r.origin)),...procured].filter(fresh);
  const index=new Map();
  for(const r of eligible) {
    const k=key(r.origin,r.destination,r.departureDate);
    if(!index.has(k)) index.set(k,[]);
    index.get(k).push(r);
  }
  const journeys=(from, day)=>graph.journeys(from,day,{maxStops:quality ? 1 : 0,minConnect:120,maxConnect:240,maxMinutes:1440});
  const selectedRows=quality ? [...index.values()].flatMap(rows=>{
    const first=rows[0], timed=journeys(first.origin,first.departureDate);
    // A protected offer can supply this cell if no compatible nonstop prior is available.
    const direct=rows.filter(r=>timed.some(j=>j.stops===0 && matchesJourney(r,j)));
    return direct.length ? direct : rows.filter(r=>timed.some(j=>j.stops===1 && matchesJourney(r,j)));
  }) : eligible;
  const selected=new Set(selectedRows);
  const rawBook=createFareBook({ nowMs:clock,home:'YTO' }).addRows(selectedRows);
  function selectedSource(from,to,day,cell) {
    const rows=index.get(key(from,to,day)) ?? [];
    return rows.find(r=>isDatePass(r.source) && equivalentSource(r.source,cell.source) &&
      r.observedAt===cell.observedAt && r.priceUsd===cell.priceUsd && selected.has(r));
  }
  const book={...rawBook,lookup(from,to,day) {
    const cell=rawBook.lookup(from,to,day);
    if(!cell || cell.dateEstimated || cell.mirrored || cell.source!=='travelpayouts-cached') return cell;
    return selectedSource(from,to,day,cell) ? {...cell,source:'travelpayouts-date-pass'} : cell;
  }};
  function gate(j) {
    if(!quality && j.stops!==0) return false;
    const cell=book.lookup(j.from,j.to,j.departureDate);
    if(!cell || cell.dateEstimated || cell.mirrored || cell.freshness!=='fresh') return false;
    const matches=index.get(key(j.from,j.to,j.departureDate)) ?? [];
    return matches.some(r=>selected.has(r) && equivalentSource(r.source,cell.source) &&
      r.observedAt===cell.observedAt && r.priceUsd===cell.priceUsd && matchesJourney(r,j));
  }
  const overlap={};
  const joins=[];
  for(const [season,start] of Object.entries(WINDOW).filter(([s])=>requestedSeasons.includes(s))) {
    const end=shift(start,19);
    const inWindow=graph.flights.filter(f=>f.departureDate>=start && f.departureDate<=end);
    const fromDates=new Map(inWindow.map(f=>[key(f.fromCity,f.departureDate,''),[f.fromCity,f.departureDate]]));
    const matchJourneys=[...fromDates.values()].flatMap(([city,day])=>journeys(city,day).filter(gate));
    const matched=new Set(matchJourneys.map(j=>key(j.from,j.to,j.departureDate)));
    overlap[season]=matched.size;
    joins.push(...inWindow.map(f=>({ flight:f.operator+f.number, from:f.from, to:f.to, departureDate:f.departureDate,
      arrivalDate:f.arrivalDate, departureUtc:new Date(f.departure).toISOString(), arrivalUtc:new Date(f.arrival).toISOString(),
      minutes:f.minutes, matched:gate({ from:f.fromCity,to:f.toCity,departureDate:f.departureDate,stops:0,legs:[f] }) })));
  }
  const baselineCells = createNetwork(winterSchedule).flights.filter(f=>f.number!=='1928').map(f=>key(f.from,f.to,f.departureDate));
  if(quality) {
    const original=new Set(baselineCells);
    const newDirect=joins.filter(j=>j.matched && !original.has(key(j.from,j.to,j.departureDate)));
    const newThrough=selectedRows.filter(r=>r.protectedProduct && journeys(r.origin,r.departureDate).some(j=>j.stops && matchesJourney(r,j) && gate(j)));
    if(!newDirect.length && !newThrough.length) return {
      result:'awaiting_expanded_matched_evidence', overlap, cutoff:dataset.asOf, affordabilityOrigins:affordabilityOrigins.size,
    };
    assert.equal(affordabilityOrigins.size,24,'A matched quality run requires all 24 affordability slots');
  }
  if(Object.values(overlap).some(n=>!n)) return {
    result:winterOnly ? 'blocked_no_matching_winter_evidence' : 'blocked_no_matching_evidence_for_both_seasons',overlap,
  };
  const reconciled=originalJoins.map(([flight, day])=>joins.find(j=>j.flight===flight && j.departureDate===day && j.matched));
  if(winterOnly) assert.ok(reconciled.every(Boolean),'A previously matched direction/date is missing');

  assert.ok(dataset.fx?.cadToUsd>0 && dataset.fx.source && dataset.fx.asOf);
  assert.ok(dataset.hotelPrior?.nightlyUsd>0 && dataset.hotelPrior.source);
  if(!winterOnly && !quality) {
    assert.ok(dataset.stayPolicy?.revision && dataset.stayPolicy.minNightsByCity && typeof dataset.stayPolicy.minNightsByCity==='object');
    assert.ok(Number.isInteger(dataset.stayPolicy.floor) && dataset.stayPolicy.floor>=1);
  }

  const runs=[], excludedScenarios=[], qualityRuns=[];
  const scenarioList=quality ? [...winterScenarios,...scenarios.filter(s=>s[1]==='summer')] : winterOnly ? winterScenarios : scenarios;
  for(const [id,season,cad,adults,minDays,maxDays,interests] of scenarioList.filter(s=>requestedSeasons.includes(s[1]))) {
    const start=WINDOW[season];
    const dates=Array.from({length:7},(_,i)=>shift(start,i));
    const query={ adults,themes:interests.join(' ') };
    const floor=dataset.stayPolicy?.floor ?? 1;
    const cities=catalogue({exclude:['YTO'],wanted:wantedThemes(query)}).map(c=>{
      const local=dataset.stayPolicy?.minNightsByCity[c.code] ?? 1;
      assert.ok(Number.isInteger(local) && local>=1);
      return { ...c,minNights:Math.max(c.minNights||1,local,floor) };
    }).filter(c=>c.minNights<=(c.maxNights||7));
    const instance=buildInstance({ origin:'YTO',dates,fareBook:book,catalogue:cities,nowMs:clock,query,
      hotelPrior:createHotelPrior({baseNightly:()=>dataset.hotelPrior.nightlyUsd}),
      calibration:fromSetting('travelpayouts-cached:1.89:0.35,travelpayouts-date-pass:1.89:0.35'),minTier:'standard' });
    const options={minDays,maxDays,maxCities:2,maxTravelStops:quality ? 1 : 0,minNightsFloor:floor,deadlineMs:3000,maxLabels:400000};
    const home=catalogue({codes:['YTO']})[0];
    const feasibility=winterOnly || quality ? createFeasibility({ originCode:'YTO', originRow:home?.row, cities:instance.cities }) : null;
    if(winterOnly) assert.ok(Number.isFinite(feasibility.leg('YTO','LIS',null,'2027-01-12').distanceKm) &&
      feasibility.leg('YTO','LIS',null,'2027-01-12').distanceKm>5000);
    const result=runComparison({instance,network:graph,budgetUsd:cad*dataset.fx.cadToUsd,options,
      interests,evidence,ground,evidenceGate:gate,feasibility,matchedControl:winterOnly || quality});
    if(quality) qualityRuns.push({id, season, interests, result, limit:cad*dataset.fx.cadToUsd*0.9, alpha:0.8});
    const baseline=result.price;
    const corroboratedA=new Set(baseline.pool.filter(t=>t.legs.every((l,i)=>
      l.schedule ? gate(l.schedule) : journeys(l.from,l.date).some(j=>
        j.to===l.to && j.arrivalDate===(t.stays[i]?.checkIn ?? t.end) && gate(j))
    )).map(citySet));
    const priceKeys=new Set(result.combined.pool.filter(t=>t.lanes.includes('price')).map(identity));
    const arms=Object.fromEntries(Object.entries(result).map(([name,x])=>{
      const timed=x.pool.filter(t=>t.experience && t.legs.every(l=>l.schedule && gate(l.schedule)));
      const relevant=timed.filter(t=>t.experience.matches.some(m=>m.hits.length));
      const datesByGateway=new Map();
      for(const t of x.pool) {
        const k=key(t.cities[0],t.start.slice(0,7),'');
        if(!datesByGateway.has(k)) datesByGateway.set(k,new Set());
        datesByGateway.get(k).add(t.start);
      }
      assert.ok([...datesByGateway.values()].every(d=>d.size<=4));
      assert.ok(x.verification.order.length<=8 && x.verification.sends<=20);
      return [name,{ pool:x.pool.length, distinctCitySets:new Set(x.pool.map(citySet)).size,
        timed:timed.length, timedRelevant:relevant.length,
        additionalRelevantCitySets:[...new Set(relevant.map(citySet))].filter(k=>!corroboratedA.has(k)).sort(),
        minimumModeledUsd:cheapest(x.pool), checks:x.verification.order.length,sends:x.verification.sends,
        scope:x.scope,ms:x.ms,guardRejected:x.rejected,
        maximumDepartureDatesPerGateway:Math.max(0,...[...datesByGateway.values()].map(d=>d.size)),
        ...(winterOnly ? { candidates:x.pool.map(representative), rankedCitySets:x.ranked.map(citySet) } : {}),
        single:relevant.find(t=>t.cities.length===1) ? representative(relevant.find(t=>t.cities.length===1)) : null,
        multi:relevant.find(t=>t.cities.length>1) ? representative(relevant.find(t=>t.cities.length>1)) : null }];
    }));
    if((winterOnly || quality) && Object.values(arms).some(arm=>arm.timed===0 || arm.scope.truncated)) {
      excludedScenarios.push({ id, reason:'Missing a completed arm with timed candidates' });
      continue;
    }
    if(winterOnly || quality) {
      assert.equal(affordabilityOrigins.size,24);
      assert.ok(baseline.pool.every(t=>priceKeys.has(identity(t))));
      assert.ok(cheapest(result.combined.pool)<=cheapest(baseline.pool));
    }
    runs.push({ id,season,cad,adults,minDays,maxDays,interests,priceCandidatesRetained:baseline.pool.every(t=>priceKeys.has(identity(t))),
      priceFloorRetained:cheapest(baseline.pool)===null || cheapest(result.combined.pool)<=cheapest(baseline.pool),
      corroboratedPriceSets:corroboratedA.size,arms });
  }
  if(quality) return {
    overlap, joins, cutoff:dataset.asOf, affordabilitySlots:[...affordabilityOrigins], excludedScenarios,
    verification:'offline plan only', ...evaluateQuality(qualityRuns,{gradesByScenario:dataset.gradesByScenario,baselineCells}),
  };
  const complete=runs.some(r=>r.arms.combined.single)&&runs.some(r=>r.arms.combined.multi);
  return { result:complete?'offline_evidence_benchmark':'insufficient_complete_single_and_multi_city_evidence',
    overlap, affordabilityOrigins:affordabilityOrigins.size, affordabilitySlots:[...affordabilityOrigins],
    ...(winterOnly ? { joins, reconciled, cutoff:dataset.asOf, comparedOn:'same joined directional date panel', hotelPrior:dataset.hotelPrior,
      prices:'Modeled 80th-percentile flight and lodging cost below 90% of budget', excludedScenarios } : {}),
    stayPolicy:winterOnly ? 'PR #256 shared route-feasibility and stay-burden' : dataset.stayPolicy.revision, fx:dataset.fx, lodgingStatus:'modeled',
    caveat:'Exact-date directional priors are planning evidence. Two-adult inventory and offer-level price still require verification.',runs };
}

const args=process.argv.slice(2);
const quality=args[0]==='--quality';
if(quality) args.shift();
const [file, cache, cityFacts] = args;
if(require.main===module) {
  if(!file || !cache) throw new Error('Usage: node matched-pilot.cjs [--quality] <--winter | authorized normalized dataset> <pinned fare handoff> [#249 city evidence]');
  globalThis.fetch = () => { throw new Error('Offline replay'); };
  console.log(JSON.stringify(run(file,cache,cityFacts,quality),null,2));
}
module.exports = { run };
