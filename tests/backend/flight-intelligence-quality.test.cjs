'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { candidateId, cell, evaluateQuality } = require('../../ops/planner-v2/flight-intelligence/recommendation-quality.cjs');
const { equivalentSource, inCohort, matchesJourney } = require('../../ops/planner-v2/flight-intelligence/matched-evidence.cjs');

const day = '2027-01-22';
const cutoff = Date.parse('2026-12-04T08:00Z');
const fare = { origin: 'BCN', destination: 'YTO', providerOrigin: 'BCN', providerDestination: 'YYZ', departureDate: day,
  observedAt: '2026-12-04T05:00Z', fareBasisCompatible: true, scope: 'airport', actualStops: 1 };
function flight(from, to, number, departure, arrival) {
  return { from, to, operator: 'ZZ', number, key: number, departure: Date.parse(day + 'T' + departure + 'Z'),
    arrival: Date.parse(day + 'T' + arrival + 'Z') };
}

test('date-pass rows must share the cutoff and be observed on the actual direction and date', () => {
  assert.ok(equivalentSource('travelpayouts-month-matrix', 'travelpayouts-date-pass'));
  assert.ok(equivalentSource('travelpayouts-month-matrix', 'travelpayouts-cached'));
  assert.ok(inCohort(fare, cutoff));
  for (const row of [{ observedAt: '2026-11-29T05:00Z' }, { dateEstimated: true }, { mirrored: true },
    { freshness: 'stale' }, { observedAt: '2026-12-04T10:00Z' }, { expiresAt: '2026-12-04T08:00Z' }]) {
    assert.equal(inCohort({ ...fare, ...row }, cutoff), false);
  }
});

test('protected connection needs the exact timed operating legs, terminals and an applicable minimum', () => {
  const legs = [flight('BCN', 'CDG', '11', '08:00', '10:00'), flight('CDG', 'YYZ', '12', '12:30', '20:00')];
  const journey = { from: 'BCN', to: 'YTO', departureDate: day, stops: 1, legs };
  const protectedProduct = { sameTicket: true, quoteReference: 'test', mctSource: 'test-applicable-MCT',
    minimumConnectionMinutes: 120, segments: legs.map(f => ({ ...f, departureTerminal: '1', arrivalTerminal: '1',
      departureUtc: new Date(f.departure).toISOString(), arrivalUtc: new Date(f.arrival).toISOString() })) };
  assert.ok(matchesJourney({ ...fare, protectedProduct }, journey));
  assert.equal(matchesJourney(fare, journey), false);
  assert.equal(matchesJourney({ ...fare, protectedProduct: { ...protectedProduct, minimumConnectionMinutes: 151 } }, journey), false);
  assert.equal(matchesJourney({ ...fare, departureDate: '2027-01-23', protectedProduct }, journey), false);
  assert.equal(matchesJourney({ ...fare, protectedProduct }, { ...journey, legs: [legs[0], { ...legs[1], from: 'ORY' }] }), false);
});

const fit = themes => ({ hits: themes.map(interest => ({ interest })) });
function trip({ out = '01', minutes = 420, usd = 500, city = 'LIS' } = {}) {
  const start = day, end = '2027-01-27';
  const prices = { mu: Math.log(125), sd: 0.1 };
  const leg = (id, from, to, date, mins) => ({ ...prices, date, schedule: { minutes: mins, stops: 0,
    legs: [{ from, to, key: id }] } });
  return { start, end, cities: [city], planningUsd: usd, legs: [leg(out, 'YYZ', city, day, minutes), leg('09', city, 'YYZ', end, 460)],
    stays: [{ city, tier: 'standard', checkIn: '2027-01-23', nights: 4, ...prices }],
    guard: { diagnostics: { stops: [{ usableHours: 85 }] } },
    experience: { matches: [fit(['history'])], fullLocalDays: 3, alternativeDimensions: {
      lodgingChoices: [[{ tier: 'standard' }, { tier: 'comfort', mu: Math.log(200), sd: 0.12 }]], flightChoices: [[], []],
    } } };
}
const arm = (ranked, pool = ranked) => ({ ranked, pool, scope: { truncated: null }, verification: { order: [1], sends: 3 } });

test('recommendation quality needs a newly joined complete trip and can improve the same destination', () => {
  const baseline = trip(), faster = trip({ out: '02', minutes: 390, usd: 520 }), fresh = trip({ city: 'OPO' });
  faster.experience.alternativeDimensions.flightChoices[0] = [{
    minutes: 360, stops: 0, departure: Date.parse(day + 'T10:00Z'), arrival: Date.parse(day + 'T16:00Z'),
    legs: [{ key: '03' }],
  }];
  const result = { price:arm([baseline]), connectivity:arm([faster]), interest:arm([baseline]), combined:arm([faster], [faster, fresh]) };
  const scenario = { id: 'replay', season: 'winter', interests: ['history', 'beach'], result, limit: 600, alpha: 0.8 };
  const baselineCells = baseline.legs.map(cell);
  const report = evaluateQuality([scenario], { baselineCells });
  assert.equal(report.status, 'descriptive-comparison');
  const better = report.comparisons[0].arms.connectivity;
  assert.equal(better.commonDestinationDeltas[0].minutes, -30);
  assert.equal(better.commonDestinationDeltas[0].modeledUsd, 20);
  assert.equal(better.top[0].requestedInterestCoverage, 0.5);
  assert.ok(better.top[0].lodgingUpgrades[0].fitsBudget);
  assert.equal(better.top[0].flightUpgradeLeads[0].minutesSaved, 30);
  assert.equal(better.top[0].flightUpgradeLeads[0].offerPrice, null);
  assert.equal(better.rankingNdcg, null);
  const judged = evaluateQuality([scenario], { baselineCells, topK: 1,
    gradesByScenario: { replay: { [candidateId(baseline)]: 1, [candidateId(faster)]: 3 } } });
  assert.equal(judged.comparisons[0].arms.connectivity.rankingNdcg, 1);
  assert.ok(judged.comparisons[0].arms.price.rankingNdcg < 1);
  assert.equal(evaluateQuality([scenario], { baselineCells: [...baselineCells, ...fresh.legs.map(cell)] }).status,
    'no-complete-candidate-on-expanded-evidence');
});
