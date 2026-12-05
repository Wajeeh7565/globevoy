'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createNetwork } = require('../../backend/services/domain/flight-intelligence/network');
const { INTERESTS, interestProfile, interestMatch, secondaryAccess, mergeCandidates, runComparison } =
  require('../../backend/services/domain/flight-intelligence/experience');
const { priceFeatures } = require('../../backend/services/domain/flight-intelligence/economics');
const publicToronto = require('../../ops/planner-v2/flight-intelligence/toronto-public.cjs');

const from = '2027-06-01', to = '2027-06-12', asOf = '2027-05-01T00:00Z';
const airports = [
  { code: 'AAA', city: 'AAA', timezone: 'America/Toronto', latitude: 43, longitude: -79, countryCode: 'CA' },
  { code: 'BBB', city: 'BBB', timezone: 'Europe/Paris', latitude: 48, longitude: 2, countryCode: 'FR' },
  { code: 'BBA', city: 'BBB', timezone: 'Europe/Paris' },
  { code: 'CCC', city: 'CCC', timezone: 'Europe/Paris' },
];
const sources = [{ id: 'test', observedOn: '2027-04-30', confidence: 'fixture', url: 'fixture:test' }];
const row = (a, b, n, depart, arrive, arrivalDayOffset = 0) => ({
  kind: 'synthetic', source: 'test', from: a, to: b, operator: 'ZZ', number: n, marketing: ['ZZ' + n],
  depart, arrive, arrivalDayOffset, start: from, end: to, days: [0,1,2,3,4,5,6],
});
const outbound = row('AAA','BBB','10','22:00','10:00',1);
const onward = row('BBB','CCC','20','13:00','14:00');
const home = row('CCC','AAA','30','11:00','13:00');
const input = evidence => ({ airports, sources, evidence, from, to, asOf, synthetic: true });

test('codeshares share an operating instance, retaining marketing and evidence', () => {
  const alias = { ...outbound, marketing: ['XX90'] };
  const network = createNetwork(input([outbound, alias]));
  assert.equal(network.flights.length, 12);
  assert.deepEqual(network.flights[0].marketing, ['ZZ10', 'XX90']);
  assert.equal(network.flights[0].minutes, 360);
  assert.equal(network.flights[0].arrivalDate, '2027-06-02');
  assert.ok(network.flights[0].distanceKm > 5000);
  assert.throws(() => createNetwork(input([outbound, { ...alias, depart: '21:00' }])), /Conflicting schedule/);
});

test('observed fare, operated and predicted events cannot create published frequency', () => {
  const other = ['operated','prediction','fare-itinerary','published-route'].map(kind => ({ kind, from: 'AAA', to: 'BBB', source: 'test' }));
  const network = createNetwork({ ...input(other), synthetic: false });
  assert.equal(network.journeys('AAA', from).length, 0);
  assert.equal(network.other.length, 4);
  const stats = network.routeStats('AAA','BBB');
  assert.equal(stats.scheduleCount, null);
  assert.equal(stats.daily[from].documented, null);
  assert.equal(stats.operatingAirlines, null);
  assert.throws(() => createNetwork({ ...input([outbound]), synthetic: false }), /separate graphs/);
});

test('known zero, partial weeks, seasons and operating diversity are explicit', () => {
  const other = { ...outbound, operator: 'YY', number: '19', start: '2027-06-03', end: '2027-06-04', days: [4] };
  const network = createNetwork({ ...input([{ ...outbound, days: [2] },other]),
    coverage: [{ from: 'AAA', to: 'BBB', complete: true, start: from, end: '2027-06-06', source: 'test' }] });
  const stats = network.routeStats('AAA','BBB','2027-06-01','2027-06-06');
  assert.deepEqual(stats.operatingAirlines,['YY','ZZ']);
  assert.deepEqual(stats.observedWeekdays,[2,4]);
  assert.deepEqual(stats.daily['2027-06-02'],{ documented: 0, complete: true });
  assert.equal(stats.weekly['2027-05-31'].daysInWindow,6);
  assert.equal(network.routeStats('AAA','BBB').months['2027-06'].complete,false);
});

test('connections use physical airport, elapsed wait and traveller tolerance', () => {
  const offAirport = row('BBA','CCC','99','13:00','14:00');
  const network = createNetwork(input([outbound,onward,offAirport]));
  const all = network.journeys('AAA',from);
  assert.equal(all.find(x => x.stops === 1).legs[1].number,'20');
  assert.equal(all.find(x => x.stops === 1).transfer,'same-airport-unverified-ticketing');
  assert.equal(network.journeys('AAA',from,{ minConnect: 181 }).length,1);
  assert.equal(network.journeys('AAA',from,{ maxStops: 0 }).length,1);
});

test('dated UTC fields disambiguate a fall clock change without guessing', () => {
  const day = '2027-11-07';
  const dated = { ...row('AAA','BBB','15','01:30','13:30'), start: day, end: day, days: [0],
    departureTimestamp: '2027-11-07T01:30:00-04:00', arrivalTimestamp: '2027-11-07T13:30:00+01:00' };
  const spec = { ...input([dated]), from: day, to: day };
  assert.equal(createNetwork(spec).flights[0].minutes,420);
  assert.throws(() => createNetwork({ ...spec, evidence:[{ ...dated, departureTimestamp: undefined }] }), /Ambiguous/);
  assert.throws(() => createNetwork({ ...spec, evidence:[{ ...dated, arrivalTimestamp:'2027-11-07T13:20:00+01:00' }] }), /disagree/);
});

test('public schedule records the announced Oslo season without filling unsampled days', () => {
  const network = createNetwork(publicToronto);
  const june = network.routeStats('YYZ','OSL','2027-06-07','2027-06-13');
  assert.equal(june.scheduleCount,4);
  assert.deepEqual(june.operatingAirlines,['AC']);
  assert.equal(june.daily['2027-06-08'].documented,null);
  assert.equal(network.routeStats('YYZ','OSL','2027-01-04','2027-01-10').scheduleCount,null);
  assert.ok(network.other.find(r => r.to === 'YYC').publishedWeeklyFrequency > 0);
  assert.equal(network.routeStats('YYZ','YYC').scheduleCount,null);
});

test('interest evidence remains qualitative, preserves explicit zero and limits seasonal signals', () => {
  const city = { cityId: 'bbb', themes: { nature: 0, culture: null, beach: 3 } };
  const finding = { cityId: 'bbb', theme: 'adventure', fact: 'Test trail', sourceUrl: 'fixture:test', confidence: 'fixture', months: [6] };
  const profile = interestProfile(city,[finding,{ ...finding, cityId: 'other' }]);
  assert.equal(INTERESTS.length,18);
  assert.equal(profile.beaches.score,3);
  assert.equal(profile.nature.score,0);
  assert.equal(profile.culture.score,null);
  assert.equal(profile.adventure.score,null);
  assert.equal(interestMatch(profile,['adventure','nature'],'2027-06-01').hits.length,1);
  assert.deepEqual(interestMatch(profile,['adventure','nature'],'2027-01-01').unknown,['adventure']);
});

test('secondary excursion needs two sourced directions and enough nights', () => {
  const profiles = new Map([['CCC',interestProfile({ cityId: 'ccc' })]]);
  const args = { from: 'BBB', cities: new Map([['CCC',{}]]), profiles,wanted:['culture'],day:from,nights:2,
    ground:[{from:'BBB',to:'CCC',minutes:50,source:'fixture'},{from:'CCC',to:'BBB',minutes:60,source:'fixture'}] };
  assert.equal(secondaryAccess(args).length,0);
  assert.equal(secondaryAccess({ ...args,nights:4 })[0].roundTripMinutes,110);
  assert.equal(secondaryAccess({ ...args,nights:4,ground:args.ground.slice(0,1) }).length,0);
});

test('combined caps departure diversity at four without displacing price dates', () => {
  const t = n => ({ start:'2027-06-0' + n,end:'2027-06-12',cities:['BBB'],key:String(n),legs:[] });
  const pool = mergeCandidates([t(1),t(2),t(3)],[t(2),t(4),t(5)]);
  assert.deepEqual(pool.map(x => x.start),[1,2,3,4].map(n => t(n).start));
  assert.deepEqual(pool[1].lanes,['price','experience']);
});

test('a connected two-city fixture uses the shared V2 solver, actual arrival days and cap', () => {
  const graph = createNetwork(input([outbound,onward,home]));
  const cities = new Map(['BBB','CCC'].map(code => [code,{ code,cityId:code.toLowerCase(),countryCode:'FR',minNights:2,maxNights:2,value:()=>1 }]));
  const price = { medianUsd:100,mu:Math.log(100),sd:0.05,source:'fixture-directional' };
  const canPrice = new Set(['AAA>BBB','BBB>CCC','CCC>AAA']);
  const inst = { origin:'AAA',dates:[from],cities,party:{adults:1},
    neighbours:a => a === 'AAA' ? ['BBB'] : a === 'BBB' ? ['CCC'] : ['AAA'],
    fare:(a,b) => canPrice.has(a + '>' + b) ? price : null,stay:()=>price };
  const options = { minDays:5,maxDays:5,maxCities:2 };
  const result = runComparison({ instance:inst,network:graph,budgetUsd:1000,options });
  assert.equal(result.price.pool.length,0);
  assert.equal(result.combined.pool.length,1);
  const trip = result.combined.pool[0];
  assert.deepEqual(trip.cities,['BBB','CCC']);
  assert.deepEqual(trip.stays.map(s=>s.checkIn),['2027-06-02','2027-06-04']);
  assert.equal(trip.end,'2027-06-06');
  assert.equal(trip.experience.fullLocalDays,2);
  assert.ok(result.combined.verification.sends <= 20);
  assert.equal(runComparison({ instance:inst,network:graph,budgetUsd:500,options }).combined.pool.length,0);
});

test('economic features require matched directional observations and complete denominators', () => {
  const [origin,destination] = airports;
  const observation = { from:'AAA',to:'BBB',total:380,currency:'CAD',sellerMarket:'CA',cabin:'economy',
    fareBasis:'fixture',priceBasis:'one-way',taxBasis:'inclusive',partyFareUnits:1,
    snapshotId:'may',departureDate:'2027-06-01',observedAt:'2027-05-01T12:00Z' };
  const reverse = { ...observation,from:'BBB',to:'AAA',total:375 };
  const a = priceFeatures({ origin,destination,observation,reverse,schedule:{ scheduleCount:12,operatingAirlines:['ZZ'] } });
  assert.equal(a.serviceType,'international');
  assert.equal(a.bookingLeadDays,31);
  assert.equal(a.directionPriceDifference,5);
  assert.equal(a.schedule.departures,null);
  assert.equal(a.schedule.documentedDepartures,12);
  assert.equal(priceFeatures({ origin,destination,observation,reverse:{ ...reverse,currency:'USD' } }).directionPriceDifference,null);
});

test('an earlier local arrival date still has a positive UTC flight duration', () => {
  const day = '2027-06-02';
  const flight = { ...row('AAA','BBB','16','00:05','09:05',-1), start: day, end: day };
  const locations = [
    { code: 'AAA', city: 'AAA', timezone: 'Pacific/Auckland' },
    { code: 'BBB', city: 'BBB', timezone: 'Pacific/Honolulu' },
  ];
  const result = createNetwork({ ...input([flight]), airports: locations }).flights[0];
  assert.equal(result.arrivalDate,'2027-06-01');
  assert.equal(result.minutes,420);
});

test('malformed coverage cannot turn a missing schedule into a known zero', () => {
  assert.throws(() => createNetwork({ ...input([]),
    coverage:[{ from:'AAA', to:'BBB', complete:'yes', start:from, end:to, source:'test' }],
  }), /Invalid directional coverage/);
});

test('a price option survives when a scheduled candidate reprices the same stays and dates', () => {
  const cached = { start:from, end:'2027-06-05', key:'BBB:3', cities:['BBB'], legs:[], planningUsd:300 };
  const scheduled = { ...cached, planningUsd:390 };
  const result = mergeCandidates([cached],[scheduled]);
  assert.deepEqual(result.map(t => [t.planningUsd,t.lanes]),[[300,['price']],[390,['experience']]]);
});

test('pilot evidence rejects date imputation and applies the effective minimum stay', () => {
  const graph = createNetwork(input([outbound,onward,home]));
  const cities = new Map(['BBB','CCC'].map(code => [code,{
    code,cityId:code,countryCode:'FR',minNights:1,maxNights:4,value:()=>1,
  }]));
  const price = { medianUsd:100,mu:Math.log(100),sd:0.05,source:'fixture',freshness:'fresh' };
  const pairs = new Set(['AAA>BBB','BBB>CCC','CCC>AAA']);
  const instance = { origin:'AAA',dates:[from],cities,party:{adults:1},
    neighbours:a => a === 'AAA' ? ['BBB'] : a === 'BBB' ? ['CCC'] : ['AAA'],
    fare:(a,b) => pairs.has(a + '>' + b) ? price : null,stay:()=>price };
  const q = { instance,network:graph,budgetUsd:1000,
    evidenceGate:j => j.stops === 0, options:{ minDays:5,maxDays:5,maxCities:2,minNightsFloor:2 } };
  const result = runComparison(q);
  const trip = result.interest.pool[0];
  assert.ok(trip.stays.every(s=>s.nights>=2));
  assert.deepEqual(trip.stays.map(s=>s.checkIn),['2027-06-02','2027-06-04']);
  const estimated={ ...instance,fare:(a,b)=>pairs.has(a+'>'+b)?{ ...price,dateEstimated:true }:null };
  assert.equal(runComparison({ ...q, instance:estimated }).interest.pool.length,0);
  assert.equal(runComparison({ ...q, options:{ ...q.options,minNightsFloor:3 } }).connectivity.pool.length,0);
});

test('a dated and sourced Morocco offset repairs older runtime time-zone data', () => {
  const day='2027-01-18';
  const flight={ ...row('AAA','BBB','982','15:25','16:55'),start:day,end:day,days:[1],
    departureTimestamp:day+'T15:25:00Z',arrivalTimestamp:day+'T16:55:00Z' };
  const locations=[{
    code:'AAA',city:'AAA',timezone:'Africa/Casablanca',
    offsetOverrides:[{ source:'test',fromUtc:'2026-09-20T01:00:00Z',untilUtc:'2027-07-13T00:00:00Z',offsetMinutes:0 }],
  },{ code:'BBB',city:'BBB',timezone:'Europe/Lisbon' }];
  const spec={ ...input([flight]),airports:locations,from:day,to:day,asOf:'2026-12-04T08:00:00Z',
    sources:[{ ...sources[0],observedOn:'2026-12-04' }] };
  assert.equal(createNetwork(spec).flights[0].minutes,90);
  assert.throws(()=>createNetwork({ ...spec,airports:[{ ...locations[0],offsetOverrides:[
    { ...locations[0].offsetOverrides[0],source:'unknown' },
  ] },locations[1]] }),/Invalid sourced time-zone override/);
});
