'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { optionsFromPool, portfolioMetrics, rebalance } = require('../../backend/services/domain/flight-intelligence/experience-options');
const { gatewayInventory, priceTimed } = require('../../ops/planner-v2/v50-offline.cjs');

function trip(cities, planningUsd, minutes, { checkIn = '2027-01-13', score = 4, pWithinLimit = .95 } = {}) {
  return {
    cities, start: '2027-01-12', end: '2027-01-19', key: cities.join('>') + checkIn,
    planningUsd, pWithinLimit, experimentRank: .8,
    legs: ['YTO', ...cities].map((from, i) => ({ from, to: cities[i] ?? 'YTO', date: checkIn })),
    stays: cities.map(city => ({ city, checkIn, nights: 3 })),
    assessment: { feasible: true, interests: { score, themes: ['culture'] },
      travel: { scheduledMinutes: minutes, connections: null, hotelChanges: cities.length - 1,
        regions: cities, usefulHours: cities.map(() => 36) } },
  };
}

test('shared option pool keeps the lowest price and excludes weaker evidence and above-budget choices', () => {
  const savings = trip(['YUL'], 200, null, { score: 2 });
  const balanced = trip(['MAD'], 600, 850, { score: 5 });
  const adventure = trip(['MAD', 'OPO'], 690, 900, { score: 4.5 });
  const over = trip(['MAD', 'OPO', 'LIS'], 701, 500, { score: 5 });
  const weak = trip(['FRA'], 500, 600, { score: 5, pWithinLimit: .79 });
  const options = optionsFromPool([savings, balanced, adventure, over, weak], 700);
  assert.equal(options.savings.trip, savings);
  assert.equal(options.balanced.trip, balanced);
  assert.equal(options.comfort, null);
  assert.equal(options.adventure.trip, adventure);
  const quicker = trip(['LIS'], 670, 780, { score: 5 });
  quicker.assessment.travel.usefulHours = [34];
  assert.equal(optionsFromPool([balanced, quicker], 700).comfort.trip, quicker);
  assert.equal(optionsFromPool([balanced, quicker], 700, 'travel-first').balanced.trip, quicker);
  quicker.assessment.travel.usefulHours = [36];
  assert.equal(optionsFromPool([balanced, quicker], 700).balanced.trip, quicker);
});

test('offline portfolio keeps the cheapest anchor and can add a new hub without extra sends', () => {
  const anchor = trip(['LIS'], 400, null);
  const repeat = trip(['LIS'], 420, null, { checkIn: '2027-01-14' });
  const alternative = trip(['MAD'], 430, null);
  const unrelated = trip(['FCO'], 440, null, { score: 1 });
  const incumbent = [anchor, repeat];
  const picked = rebalance(incumbent, [anchor, repeat, unrelated, alternative], 600);
  assert.deepEqual(picked, [anchor, alternative]);
  assert.ok(portfolioMetrics(picked).sends <= portfolioMetrics(incumbent).sends);
  assert.ok(portfolioMetrics(picked).gatewayHHI < portfolioMetrics(incumbent).gatewayHHI);
});

test('timing alone does not establish compatible directions or the owner sample observation cutoff', () => {
  const date = '2027-01-12';
  const journeys = [['YTO', 'LIS'], ['LIS', 'YTO']].map(([from, to]) =>
    ({ from, to, departureDate: date, legs: [{ provenance: [{ observationUnknown: true }] }] }));
  const result = priceTimed({ journeys }, { instance: { fare: () => ({ observedAt: '2026-12-03T13:00:00Z' }) } },
    new Map(), Date.parse('2026-12-04T08:00:00Z'));
  assert.deepEqual(result.missing, ['YTO|LIS|2027-01-12', 'LIS|YTO|2027-01-12']);
  const origin = { code: 'YTO', latitude: 43.68, longitude: -79.63, lat: 43.68, lon: -79.63 };
  const cities = new Map([['LIS', { latitude: 38.77, longitude: -9.13, lat: 38.77, lon: -9.13 }]]);
  const inventory = gatewayInventory({ journeys: () => [{ to: 'LIS', stops: 0, minutes: 420,
    departureDate: date, legs: [{ operator: null }] }] }, [date], cities, origin);
  assert.equal(inventory[0].unknownOperatorDirect, 1);
  assert.equal(inventory[0].weeklyFrequency, null);
  assert.equal(inventory[0].seasonalService, null);
});
