'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../../ops/planner-v2/flight-intelligence/owner-schedule.cjs');
const { discover } = require('../../ops/planner-v2/flight-intelligence/experience-leads.cjs');
const { airportIdentity } = require('../../ops/planner-v2/flight-intelligence/yyz-owner-audit.cjs');
const { matchesJourney } = require('../../ops/planner-v2/flight-intelligence/matched-evidence.cjs');
const { createNetwork } = require('../../backend/services/domain/flight-intelligence/network');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');

const packet = {
  schema: 'gv-adb-offline-v1', authorizedOffline: true, asOf: '2025-12-04T08:00:00Z',
  // Historical winter date before Manitoba adopted permanent UTC-05.
  from: '2026-01-14', to: '2026-01-20',
  airports: [
    { code: 'YYZ', city: 'YTO', timezone: 'America/Toronto', identitySource: 'fixture' },
    { code: 'YWG', city: 'YWG', timezone: 'America/Winnipeg', identitySource: 'fixture' },
  ],
  captures: [{ airport: 'YYZ', fetchedAt: '2025-12-04T07:00Z', windowStartUtc: '2026-01-14T05:00Z',
    windowEndUtc: '2026-01-15T05:00Z', response: { departures: [{
      isCargo: false, number: 'ZZ101', codeshareStatus: 'Unknown', airline: { iata: 'ZZ' }, lastUpdatedUtc: '2025-10-01T00:00Z',
      departure: { scheduledTime: { utc: '2026-01-14T16:00Z', local: '2026-01-14T11:00-05:00' } },
      arrival: { airport: { iata: 'YWG' }, scheduledTime: { utc: '2026-01-14T18:30Z', local: '2026-01-14T13:30-05:00' } },
    }] } }],
};

test('owner intake uses UTC and trusted airport clocks while keeping unknown operating identity', () => {
  const { graph, counts } = normalize(packet);
  assert.equal(counts.clockCorrections, 1);
  assert.equal(graph.flights[0].arrivalLocal, '2026-01-14T12:30');
  assert.equal(graph.flights[0].providerUpdatedAt, '2025-10-01T00:00:00.000Z');
  assert.equal(graph.flights[0].operator, null);
  assert.equal(graph.journeys('YTO', packet.from).length, 0);
  assert.equal(graph.journeys('YTO', packet.from, { includeUnconfirmed: true })[0].minutes, 150);
  const route = graph.routeStats('YYZ', 'YWG');
  assert.equal(route.operatingAirlines, null);
  assert.equal(route.unknownOperatorRecords, 1);
  assert.equal(route.daily['2026-01-15'].documented, null);
  assert.equal(route.complete, false);
});

test('owner intake fails closed on a shared physical airport assignment', () => {
  assert.throws(() => normalize({ ...packet, airports: [...packet.airports,
    { code: 'YYZ', city: 'NIA', timezone: 'America/Toronto', identitySource: 'fixture' }] }), /one verified primary/);
});

test('recovered capture without a timestamp can supply timed leads but cannot claim observation coverage', () => {
  const recovered = structuredClone(packet);
  recovered.captures[0].fetchedAt = null;
  assert.throws(() => normalize(recovered));
  recovered.allowUnrecordedCaptureTime = true;
  const { graph, schedule, counts } = normalize(recovered);
  assert.equal(counts.unrecordedCaptureTimes, 1);
  assert.equal(graph.flights[0].provenance[0].observedOn, null);
  assert.equal(graph.flights[0].operator, null);
  const fare = { origin: 'YTO', destination: 'YWG', departureDate: packet.from, actualStops: 0 };
  assert.equal(matchesJourney(fare, graph.journeys('YTO', packet.from, { includeUnconfirmed: true })[0]), false);
  assert.throws(() => createNetwork({ ...schedule,
    coverage: [{ from: 'YYZ', to: 'YWG', start: packet.from, end: packet.to, source: 'adb-owner', complete: true }],
  }), /Invalid directional coverage/);
});

test('reviewed physical airport identity handles lowercase countries and resolves verified metro members', () => {
  const result = airportIdentity('DTW', [{ countryCode: 'us', timeZone: 'America/Detroit' }]);
  assert.equal(result.status, 'mapped');
  assert.equal(result.city, 'DTT');
  assert.notEqual(airportIdentity('DTW', [{ countryCode: 'us', timeZone: 'America/Los_Angeles' }]).status, 'mapped');
  assert.equal(airportIdentity('DTW', [{ countryCode: 'us', timeZone: 'America/Detroit' },
    { countryCode: 'ca', timeZone: 'America/Detroit' }]).status, 'inconsistent-or-missing-airport-metadata');
});

test('known public evidence can yield timed discovery leads with no fare or protection claim', () => {
  const graph = createNetwork(require('../../ops/planner-v2/flight-intelligence/winter-schedule.cjs'));
  const cities = new Map(catalogue({}).map(c => [c.code, c]));
  const leads = discover({ graph, cities, home: cities.get('YTO'), dates: ['2027-01-11', '2027-01-12', '2027-01-16'], interests: ['culture'] });
  assert.ok(leads.completeTimedLeads > 0);
  assert.ok(leads.shared.some(x => x.cities.length === 2));
  assert.ok(leads.shared.every(x => x.price === null && x.usableHours.every(Number.isFinite)));
});
