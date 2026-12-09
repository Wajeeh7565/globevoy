'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reviewRegistry, budget, observationPeriods, sha256 } = require('../../ops/global-expansion/review.cjs');
const { admittedSerpEstimates } = require('../../ops/global-expansion/serp-admission.cjs');
const { isLiveVerifiedTour } = require('../../backend/services/domain/portfolio/experience-portfolio-contract');

function fixture() {
  const records = Array.from({ length: 1000 }, (_, i) => ({
    cityId: 'legacy-' + i, countryCode: 'CA', displayName: 'Legacy ' + i, airportCodes: ['YYZ']
  }));
  const entries = Array.from({ length: 85 }, (_, i) => ({
    cityId: 'gvdi-ca-' + i, countryCode: 'CA', country: 'Canada', displayName: 'Proposed ' + i,
    latitude: 45 + i / 100, longitude: -80, timeZone: 'America/Toronto', localAirports: [],
    alternativeAirports: [], surfaceGateways: ['YYZ'], requiresGatewayTransfer: true,
    minimumRecommendedNights: 2, maximumRecommendedNights: 5, originEligible: false,
    destinationEligible: false, bookable: false, prototypeEnabled: false, c2Quarantine: false,
    status: 'research-only', providerKeys: {}
  }));
  const legacy = records.slice(0, 415).map(row => ({
    destination_id: row.cityId, registry: { existing_city_shape: 'GROUP_1' }
  }));
  const newRows = entries.map(entry => ({
    destination_id: entry.cityId, canonical_city_name: entry.displayName, country_iso2: entry.countryCode,
    country: entry.country, latitude: entry.latitude, longitude: entry.longitude, time_zone: entry.timeZone,
    registry: { existing_city_shape: null }, stay_nights: { minimum: 2, maximum_useful: 5 },
    airport: { local_airports: [], alternative_physical_airports: [], ground_transfer_airports: [{ iata: 'YYZ' }], historical_code_transitions: [{ former: 'PNH', current: 'KTI' }] }
  }));
  const registryBytes = Buffer.from(JSON.stringify({ records }));
  const masterBytes = Buffer.from(JSON.stringify({ destinations: [...legacy, ...newRows] }));
  return { registryBytes, masterBytes, release: { schema: 'gv-registry-expansion-review-v1', activationAllowed: false,
    registrySha256: sha256(registryBytes), sourceMasterSha256: sha256(masterBytes), entries } };
}

test('append-only review preserves the original 1,000 identities and shared physical airports', () => {
  const input = fixture();
  const result = reviewRegistry(input);
  assert.equal(result.preservedExistingRecords, 1000);
  assert.equal(result.proposedRegistryRecords, 1085);
  assert.equal(result.runtimeEligibleAdditions, 0);
  assert.ok(result.inserts.every(row => row.surfaceGateways[0] === 'YYZ'));
  assert.equal(sha256(input.registryBytes), input.release.registrySha256);
  assert.equal(sha256(input.masterBytes), input.release.sourceMasterSha256);
});

test('rejects duplicates, registry drift and country or coordinate drift', () => {
  const input = fixture();
  const first = input.release.entries[0];
  assert.throws(() => reviewRegistry({ ...input, masterBytes: Buffer.from('{}') }), /Frozen C2 hash/);
  assert.throws(() => reviewRegistry({ ...input, registryBytes: Buffer.from('{}') }), /Registry hash/);
  first.latitude += 1;
  assert.throws(() => reviewRegistry(input), /Identity drift/);
  first.latitude -= 1;
  first.countryCode = 'US';
  assert.throws(() => reviewRegistry(input), /Identity drift/);
  first.countryCode = 'CA';
  first.cityId = input.release.entries[1].cityId;
  first.displayName = input.release.entries[1].displayName;
  first.latitude = input.release.entries[1].latitude;
  assert.throws(() => reviewRegistry(input), /Duplicate or unknown/);
});

test('rejects provider namespace injection, historical airports and activation of unsupported surface connectors', () => {
  const input = fixture();
  const first = input.release.entries[0];
  first.providerKeys = { ignav: 'YYZ', nuitee: 'hotel-123' };
  assert.throws(() => reviewRegistry(input), /Provider keys/);
  first.providerKeys = {};
  first.surfaceGateways = ['PNH'];
  assert.throws(() => reviewRegistry(input), /Historical airport/);
  first.surfaceGateways = ['YYZ'];
  first.requiresGatewayTransfer = false;
  assert.throws(() => reviewRegistry(input), /Invalid local\/gateway role/);
  first.requiresGatewayTransfer = true;
  first.destinationEligible = true;
  assert.throws(() => reviewRegistry(input), /Activation is forbidden/);
});

test('schedule budget counts multiday boundaries, both directions in one send and distinct airports', () => {
  const manifestBytes = Buffer.from('icao,iata,iata_aliases,time_zone,country\nCYYZ,YYZ,,America/Toronto,CA\nLPPT,LIS,,Europe/Lisbon,PT');
  const airports = [{ icao: 'CYYZ', iata: 'YYZ', timeZone: 'America/Toronto' }, { icao: 'LPPT', iata: 'LIS', timeZone: 'Europe/Lisbon' }];
  const schedule = { schema: 'gv-schedule-intelligence-release-v1', activationAllowed: false,
    materializedSchedulePayload: null, manifestSha256: sha256(manifestBytes), airports };
  const input = { schedule, manifestBytes, firstMonth: '2027-01', monthCount: 2, fullMonth: false, asOf: '2026-12-09' };
  assert.deepEqual(observationPeriods('2027-01', 2, false).map(p => p.from), ['2027-01-11','2027-02-08']);
  const plan = budget(input);
  const growth = plan.plans.find(r => r.plan === 'Direct Growth');
  assert.deepEqual([growth.httpRequests, growth.apiUnits, growth.maximumUnits], [29,56,60]);
  assert.equal(budget({ ...input, fullMonth: true }).plans.find(r => r.plan === 'Direct Scale').fidsRequests, 60);
  const november = budget({ ...input, firstMonth: '2027-11', monthCount: 1, fullMonth: true });
  assert.equal(november.plans.find(r => r.plan === 'Direct Growth').fidsRequests, 61, 'Toronto fall-back uses an extra page');
  assert.throws(() => budget({ ...input, schedule: { ...schedule,
    airports: [airports[0], { ...airports[1], iata: 'FAO' }] } }), /does not match/);
  airports.push({ icao: 'CYYZ', iata: 'YTO' });
  assert.throws(() => budget(input), /Invalid canonical airport manifest/);
});

test('SerpApi estimates require an active eligible endpoint, preserve authority and deduplicate incumbent pairs', () => {
  const row = { source: 'serpapi-explore', confidence: 'estimated', origin: 'YYZ', destination: 'LIS',
    departureDate: '2027-03-02', returnDate: '2027-03-09', priceUsd: 900, verified: true };
  const market = { cityId: 'lisbon-pt', destinationEligible: true, requiresGatewayTransfer: false };
  const exactMarketByAirport = new Map([['LIS', market], ['MAD', { ...market, requiresGatewayTransfer: true }],
    ['OPO', { ...market, quarantined: true }]]);
  const input = { rows: [row, { ...row, source: 'serpapi-deals', priceUsd: 800 }, { ...row, destination: 'MAD' },
    { ...row, destination: 'OPO' }, { ...row, destination: 'DPS' }, { ...row, origin: 'YTZ' }], origin: 'YYZ', exactMarketByAirport };
  const [result, ...extra] = admittedSerpEstimates(input);
  assert.deepEqual(extra, []);
  assert.equal(result.priceUsd, 800);
  assert.equal(result.estimateOnly, true);
  assert.equal(result.verified, false);
  assert.deepEqual(admittedSerpEstimates({ ...input, coveredPairs: new Set(['YYZ|LIS|2027-03-02|2027-03-09']) }), []);
  assert.deepEqual(admittedSerpEstimates({ ...input, rows: null }), []);
  assert.equal(isLiveVerifiedTour({ verified: true, stops: [{ city: 'Lisbon' }], legs: [result, result],
    displayBudget: { currency: 'USD', lineItems: { exactTotal: 800 } } }), false);
});
