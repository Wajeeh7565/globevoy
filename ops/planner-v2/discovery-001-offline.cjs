'use strict';

// Isolated investigation. Uses checked-in city data and synthetic fare evidence only.
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

globalThis.fetch = () => { throw new Error('Offline benchmark forbids fetch'); };

const foundation = require('../../backend/data/grouped-city-foundation.json');
const intelligence = require('../../backend/data/city-intelligence-510c.json');
const { catalogue, wantedThemes, THEMES } = require('../../backend/services/domain/planner-v2/city-catalogue');
const { createFareBook } = require('../../backend/services/domain/planner-v2/fare-book');
const { buildInstance } = require('../../backend/services/domain/planner-v2/planner-instance');
const { createHotelPrior } = require('../../backend/services/domain/pricing/hotel-prior');
const flightCalibration = require('../../backend/services/domain/planner-v2/flight-calibration');
const { search } = require('../../backend/services/domain/planner-v2/planner-search');
const { plannerQuery, runV2 } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { sendsOf } = require('../../backend/services/domain/planner-v2/verification-planner');

const HOME = 'YTO';
const NOW = Date.parse('2026-12-04T12:00:00Z');
const OBSERVED_AT = new Date(NOW).toISOString();
const CITY_LIMIT = 4;
const CHECK_LIMIT = 6;
const PLANNER_ENV = { PLANNER_V2_CITY_READS: String(CITY_LIMIT), PLANNER_V2_DEADLINE_MS: '10000',
  PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35' };

const rootFares = [
  ['YUL', 75, 0, 85], ['BOS', 95, 0, 110], ['NYC', 105, 0, 110],
  ['MEX', 160, 1, 520], ['LIS', 230, 0, 420], ['AMS', 245, 0, 440],
  ['OSL', 250, 1, 670], ['NCE', 255, 1, 730], ['OPO', 265, 1, 610],
  ['BCN', 275, 0, 440], ['BRU', 280, 0, 455]
];
// Artificial source rows deliberately expose bounded onward-read blind spots.
// They do not describe route schedules, operating carriers or current offers.
const edges = [
  ['YUL','BOS',120,0,100], ['BOS','NYC',145,0,85], ['NYC','YUL',130,0,100],
  ['LIS','OPO',45,0,70], ['OPO','LIS',48,0,70], ['LIS','BCN',74,0,125],
  ['AMS','BRU',50,0,85], ['BRU','AMS',54,0,85], ['BCN','NCE',58,0,85],
  ['OSL','AMS',95,0,120], ['NCE','BCN',63,0,95]
];
const prices = new Map(rootFares.map(([to,cost]) => [to, cost]));
const closeOnward = new Map(edges.map(([from,to]) => [from, to]));
const records = new Map();
const raw = new Set();
const key = (from,to,date) => `${from}>${to}@${date}`;
const groups = new Map(foundation.records.map(row => [row.cityId, row]));
const countries = {};
for (const city of foundation.records) countries[city.countryCode] = (countries[city.countryCode] || 0) + 1;
const eligibleCatalogue = catalogue();
const calendarRows = [];
const days = (start, last) => Array.from({ length:last-start+1 }, (_,n) => `2027-01-${String(start+n).padStart(2,'0')}`);
function row(origin, destination, departureDate, priceUsd, stops, durationMinutes) {
  raw.add(key(origin,destination,departureDate));
  return { origin, destination, month: departureDate.slice(0,7), departureDate, priceUsd, observedAt:OBSERVED_AT,
    source:'travelpayouts-month-matrix', stops, durationMinutes };
}
function add(from,to,dates,price,stops,minutes) {
  for (const [i,date] of dates.entries()) {
    const record = row(from,to,date,price + (i % 5)*4,stops,minutes);
    const part = `${from}#${record.month}`;
    if (!records.has(part)) records.set(part,[]);
    records.get(part).push(record);
  }
}
for (const [to,price,stops,minutes] of rootFares) {
  const broad = ['LIS','AMS','BRU','BCN'].includes(to);
  const depart = broad ? days(1,21) : ['OSL','NCE','OPO'].includes(to) ? ['2027-01-03','2027-01-07','2027-01-11'] : days(1,15);
  add(HOME,to,depart,price,stops,minutes);
  if (to !== 'NCE') add(to,HOME,broad ? days(6,31) : days(8,24),price+10,stops,minutes);
}
for (const [from,to,price,stops,minutes] of edges) {
  add(from,to,days(5,22),price,stops,minutes);
  // Calendar sample is deliberately incomplete and source-labelled. It is visible to all arms.
  if (from === 'LIS' || from === 'AMS') {
    const record = row(from,to,'2027-01-05',price+10,stops,minutes);
    calendarRows.push({ ...record, source:'ignav-calendar', observedPriceUsd:record.priceUsd, freshness:'fresh' });
  }
}

const variants = ['A','B','C','D'];
const profiles = [
  { id:'solo-tight', budget:1400, adults:1, nights:9, themes:'food culture' },
  { id:'solo-short', budget:1800, adults:1, nights:5, themes:'food culture' },
  { id:'solo-flex', budget:2000, adults:1, nights:10, themes:'beach nature' },
  { id:'pair-flex', budget:3200, adults:2, nights:10, themes:'food culture' },
  { id:'unknown-theme', budget:2000, adults:1, nights:10, themes:'history' },
  { id:'solo-broad', budget:3900, adults:1, nights:10, themes:'beach nature' }
];
const read = (code,month) => records.get(`${code}#${month}`) || [];
const unique = values => new Set(values).size;
const knownTheme = (city, wanted) => {
  const values = wanted.map(t => city.themes[t]).filter(Number.isFinite);
  return values.length ? values.reduce((a,b) => a+b,0)/(values.length*5) : null;
};
const mean = values => values.length ? values.reduce((a,b) => a+b,0)/values.length : null;
const round = n => n == null ? null : +n.toFixed(3);
function sorted(codes, score) {
  return codes.slice().sort((a,b) => score(b)-score(a) || a.localeCompare(b));
}
function select(book, rootRows, cities, wanted, variant) {
  const price = book.coverage(HOME).map(x => x.to);
  const coverage = code => unique(rootRows.filter(r => r.destination===code).map(r=>r.departureDate))/31;
  const onward = code => Number(closeOnward.has(code)); // Fixture-only proxy for an existing local edge prior.
  const convenience = code => rootFares.find(a=>a[0]===code)[2]===0 ? 1 : 0.5;
  const gateway = sorted(price, c => .55*coverage(c)+.25*onward(c)+.20*convenience(c));
  const interests = sorted(price, c => .50*(knownTheme(cities.get(c),wanted)??.5)+.35*onward(c)+.15*coverage(c));
  if (variant === 'A') return price.slice(0,CITY_LIMIT);
  if (variant === 'B') return gateway.slice(0,CITY_LIMIT);
  if (variant === 'C') return interests.slice(0,CITY_LIMIT);
  const combined = new Set(price.slice(0,2));
  for (const candidates of [gateway,interests]) combined.add(candidates.find(code=>!combined.has(code)));
  return [...combined];
}

function measure(profile, variant) {
  const t0=performance.now();
  const query={ ...profile, origin:'Toronto (YTO)', currency:'USD', month:'2027-01' };
  const pq=plannerQuery(query,{nowMs:NOW,env:PLANNER_ENV});
  const wanted=wantedThemes(query);
  const cat=catalogue({codes:[...prices.keys()],wanted});
  const cities=new Map(cat.map(c=>[c.code,c]));
  assert.equal(cat.length, rootFares.length, 'Fixture airport aliases changed');
  const book=createFareBook({nowMs:NOW,home:HOME}).addRows(calendarRows);
  const month=pq.dates[0].slice(0,7);
  const rootRows=read(HOME,month);
  book.addRows(rootRows);
  const selected=select(book,rootRows,cities,wanted,variant);
  assert.equal(selected.length,CITY_LIMIT);
  let readPartitions=2;
  for(const c of selected) for (const m of ['2027-01','2027-02']) {
    book.addRows(read(c,m));
    readPartitions++;
  }
  const hotelPrior=createHotelPrior({baseNightly:()=>72});
  const instance=buildInstance({origin:HOME, dates:pq.dates,fareBook:book,catalogue:cat,hotelPrior,query,nowMs:NOW,minTier:'standard',
    calibration:flightCalibration.fromSetting(PLANNER_ENV.PLANNER_V2_FLIGHT_CALIBRATION)});
  const decisionMs = performance.now()-t0;
  const result=search(instance,{budgetUsd:pq.budgetUsd},{...pq.opts,datesPerMonth:4,deadlineMs:5000});
  assert.equal(result.scope.truncated,null,'Fixture should finish without deadline/label truncation');
  assert.ok(result.all.every(t=>t.planningUsd<=result.limitUsd+0.02));
  const elapsed = performance.now()-t0;
  const evidence = t => t.legs.every(l=>raw.has(key(l.from,l.to,l.date)) && !l.mirrored && !l.dateEstimated);
  const plans = result.all.slice().sort((a,b)=>b.utility-a.utility || a.planningUsd-b.planningUsd || a.key.localeCompare(b.key));
  const short = new Map();
  for(const t of plans) {
    const id=[...t.cities].sort().join(',');
    if(!short.has(id) && short.size<CHECK_LIMIT) short.set(id,t);
  }
  const trips=[...short.values()];
  const allCities=plans.flatMap(t=>t.cities);
  const directEvidence=plans.filter(evidence);
  const mixedRoles=plans.filter(t=>unique(t.cities.map(c=>groups.get(cities.get(c).cityId)?.group))>1);
  return {profile:profile.id,variant,selected,readPartitions,found:plans.length,singles:plans.filter(t=>t.cities.length===1).length,
    multis:plans.filter(t=>t.cities.length>1).length,
    distinctCitySets:unique(plans.map(t=>[...t.cities].sort().join(','))),
    cities:unique(allCities),countries:unique(allCities.map(code=>cities.get(code).countryCode)),
    mixedRoles:mixedRoles.length,exactEvidence:directEvidence.length,
    exactMulti:directEvidence.filter(t=>t.cities.length>1).length,
    cheapestPlanUsd:plans.length ? Math.min(...plans.map(t=>t.planningUsd)):null,
    selectedCoverage:round(mean(selected.map(c=>unique(rootRows.filter(r=>r.destination===c).map(r=>r.departureDate))/31))),
    interestFit:round(mean(trips.flatMap(t=>t.cities).map(c=>knownTheme(cities.get(c),wanted)).filter(x=>x!==null))),
    unknownInterest:unique(trips.flatMap(t=>t.cities).filter(c=>knownTheme(cities.get(c),wanted)===null)),
    short:trips.map(t=>({cities:t.cities,exactEvidence:evidence(t),planningUsd:t.planningUsd,legs:t.legs.length})),
    expectedKeys:unique(trips.flatMap(sendsOf)),intakeMs:round(decisionMs),elapsedMs:round(elapsed)};
}

async function main() {
  const cases=profiles.flatMap(profile=>variants.map(arm=>measure(profile,arm)));
  const controlProfile=profiles.find(p=>p.id==='solo-flex');
  const control = await runV2({ ...controlProfile, origin:'Toronto (YTO)', currency:'USD', month:'2027-01' }, {
    env:PLANNER_ENV, now:NOW, fallback:false, readRoutes:async (origin,month)=>read(origin,month),
    discoveryRows: new Map([['fixture-calendar',calendarRows]]), hotelPrior:createHotelPrior({baseNightly:()=>72})
  });
  assert.equal(control.ok,true);
  assert.equal(control.originCode,HOME);
  const matches=cases.find(x=>x.profile===controlProfile.id && x.variant==='A');
  assert.ok(matches.multis>0);
  assert.equal(control.reads.partitions,matches.readPartitions);
  assert.equal(control.shapes['1']?.found??0,matches.singles);
  assert.equal(control.shapes['2']?.found??0,matches.multis);
  const mergedRows = createFareBook({home:HOME,nowMs:NOW}).addRows(read(HOME,'2027-01'));
  const mirror = mergedRows.lookup('NCE',HOME,'2027-01-11');
  assert.equal(mirror.mirrored,true);
  assert.equal(raw.has(key('NCE',HOME,'2027-01-11')),false);
  const date = mergedRows.lookup(HOME,'NCE','2027-01-10');
  assert.equal(date.dateEstimated,true);
  assert.equal(knownTheme(eligibleCatalogue.find(c=>c.code==='LIS'),['history']),null);
  const fields = Object.fromEntries(THEMES.map(t=>[t,intelligence.records.filter(r=>Number.isFinite(r.themeScores?.[t])).length]));
  const result = {
    evidence:'synthetic route and price fixtures; real checked-in city profiles; no provider or production access',
    cityAudit:{ foundation:foundation.summary, total:eligibleCatalogue.length,
      excludesToronto:catalogue({exclude:['YTO']}).length,
      joinedProfiles:eligibleCatalogue.filter(c=>Object.keys(c.themes).length>0).length,
      countryCounts:{ IN:countries.IN||0, LK:countries.LK||0, NP:countries.NP||0, ZA:countries.ZA||0, KE:countries.KE||0, ID:countries.ID||0, BR:countries.BR||0 },
      gatewayStrength:Object.fromEntries([...new Set(foundation.records.map(r=>r.multiCitySuitability.gatewayStrength))].map(s=>[s,foundation.records.filter(r=>r.multiCitySuitability.gatewayStrength===s).length])),
      fields },
    baselineCrossCheck:{partitions:control.reads.partitions,shapes:control.shapes,onwardCities:control.onwardCities},cases
  };
  console.log(JSON.stringify(result,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
