'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { identityAndStay, connectedAdmission, MIN_ROUTES } = require('../../ops/planner-v2/destination-coverage/admission.cjs');
const { addHybrid, cohort, restrictUnsafeFares, tripAtMostOneDynamic } = require('../../ops/planner-v2/destination-coverage/replay.cjs');
const { concentration, diversifiedPlan } = require('../../ops/planner-v2/destination-coverage/diversity.cjs');
const { sendsOf } = require('../../backend/services/domain/planner-v2/verification-planner');

test('collector intake requires a distinct city with physical airport, real geography and evidenced lodging', () => {
  const row = { cityCode: 'AAA', canonicalCityName: 'Example', countryCode: 'CA', latitude: 45, longitude: -72,
    timeZone: 'America/Toronto', sourceConfidence: 'high', providerSupportStatus: 'flightable-airport-supported',
    primaryAirportCode: 'AAA', flightableAirportCodes: ['AAA'], physicalAirportCodes: ['AAA'] };
  const hotel = { good3to4Stars: 5 };
  assert.equal(identityAndStay(row, hotel, new Set(), new Map()), null);
  assert.equal(identityAndStay(row, null, new Set(), new Map()), 'lodging-support-unknown');
  assert.equal(identityAndStay(row, { good3to4Stars: 4 }, new Set(), new Map()), 'lodging-supply-below-threshold');
  assert.equal(identityAndStay({ ...row, timeZone: 'Unknown/Clock' }, hotel, new Set(), new Map()), 'geography-unresolved');
  assert.equal(identityAndStay(row, hotel, new Set(), new Map([['AAA', new Set(['BBB'])]])), 'registry-or-metro-alias');
  assert.equal(identityAndStay({ ...row, physicalAirportCodes: [] }, hotel, new Set(), new Map()), 'physical-airport-unresolved');
});

test('freshness is cohort-relative and a collector stop needs actual directional return support', () => {
  const observation = { origin: 'AAA', destination: 'YTO', month: '2027-01', departureDate: '2027-01-11',
    observedAt: '2026-12-04T06:00Z', source: 'travelpayouts-cached', priceUsd: 99 };
  const cutoff = '2026-12-04T08:00Z';
  const rows = cohort(Buffer.from(JSON.stringify({ takenAt: cutoff, partitions: { a: [observation,
    { ...observation, observedAt: '2026-11-29T01:00Z' }, { ...observation, mirrored: true },
    { ...observation, expiresAt: cutoff }, { ...observation, origin: 'BCN', observedAt: '2026-12-04T09:00Z' }] } }))).rows;
  assert.deepEqual(rows, [observation]);
  const expand = new Map([['AAA', { code: 'AAA', evidence: {} }]]);
  const decisions = new Map();
  const onward = Array.from({ length: MIN_ROUTES }, (_, i) => ({ ...observation, destination: 'AAAA' + i }));
  assert.deepEqual(connectedAdmission(expand, [], 'YTO', decisions), []);
  assert.equal(decisions.get('AAA'), 'outbound-partition-not-observed');
  assert.deepEqual(connectedAdmission(expand, onward, 'YTO', decisions), []);
  assert.equal(decisions.get('AAA'), 'direct-return-market-not-observed');
  assert.equal(connectedAdmission(expand, [...onward, ...rows], 'YTO', decisions).length, 1);
  assert.equal(decisions.get('AAA'), 'collector-admitted');
  const unsafe = new Set(['AAA', 'BBB']);
  assert.equal(restrictUnsafeFares({ lookup: () => ({ mirrored: true }) }, unsafe).lookup('AAA', 'YTO', '2027-01-11'), null);
  assert.equal(tripAtMostOneDynamic({ cities: ['AAA', 'BBB'], legs: [] }, unsafe), false);
});

function trip(cities, start, score, cost) {
  const ends = ['YTO', ...cities, 'YTO'];
  return { key: cities.join('>'), start, end: '2027-01-20', cities,
    legs: ends.slice(0, -1).map((from, i) => ({ from, to: ends[i + 1], date: start })),
    stays: cities.map(city => ({ city, checkIn: start, nights: 4 })),
    ranking: { score }, planningUsd: cost, pWithinLimit: 0.9 };
}

test('hybrid union preserves the incumbent price floor and four initial dates', () => {
  const first = [10, 11, 12, 13].map(d => trip(['AAA'], '2027-01-' + d, 1, d + 100));
  const added = [trip(['AAA', 'BBB'], '2027-01-14', 1, 130), trip(['BBB'], '2027-01-14', 1, 124)];
  const actual = addHybrid(added, first);
  assert.deepEqual(actual, [...first, added[1]]);
});

test('diversity replaces repeated destinations only at equal or better product quality and fixed demand', () => {
  const one = trip(['AAA'], '2027-01-10', 1, 120);
  const anchor = trip(['AAA', 'BBB'], '2027-01-11', 0.9, 150);
  const repeat = trip(['AAA', 'CCC'], '2027-01-12', 0.8, 180);
  const distinct = trip(['DDD', 'EEE'], '2027-01-13', 0.8, 180);
  const order = [one, anchor, repeat];
  const sends = new Set(order.flatMap(sendsOf)).size;
  const cities = new Map(['AAA','BBB','CCC','DDD','EEE'].map(code => [code, { themes: { nature: 4 } }]));
  const baseline = { order, sends };
  const result = diversifiedPlan(baseline, [distinct], { cities, wanted: ['nature'] });
  assert.deepEqual(result.order, [one, anchor, distinct]);
  assert.equal(result.sends, sends);
  assert.equal(concentration(result.order).destinations, 4);
  assert.ok(concentration(result.order).repeatPairs < concentration(order).repeatPairs);
  cities.set('DDD', { themes: {} });
  assert.deepEqual(diversifiedPlan(baseline, [distinct], { cities, wanted: ['nature'] }).order, order);
});
