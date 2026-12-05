'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBoundedArchive } = require('../../backend/services/domain/planner-v2/candidate-archive');
const { select, selectHubBalanced } = require('../../backend/services/domain/planner-v2/diverse-verification');
const { open } = require('../../ops/planner-v2/v49-replay.cjs');
const { review } = require('../../ops/planner-v2/v49-admission-review.cjs');
const make = (key, route, size, utility, cost, interest = null, comfort = null) => ({ key, route, size, utility, cost, interest, comfort });

test('bounded archive protects price, available shapes and known alternatives through repeated compaction', () => {
  const old = make('solo', 'A', 1, 1, 1), interest = make('interest', 'A>B', 2, 2, 8, 5);
  const comfort = make('comfort', 'X>Y', 2, 1, 9, null, -100);
  const archive = createBoundedArchive({ capacity: 20, policy: 'balanced', summarize: x => x });
  [old, interest, comfort].forEach(x => archive.add(x));
  for (let i = 0; i < 500; i++) archive.add(make('triple-' + i, 'A>B>C', 3, 10 + i, 100 + i));
  const rows = archive.labels();
  assert.ok(rows.length <= 20);
  assert.deepEqual(new Set(rows.map(x => x.size)), new Set([1, 2, 3]));
  assert.ok(rows.includes(old) && rows.includes(interest) && rows.includes(comfort));
  const unbalanced = createBoundedArchive({ capacity: 20, policy: 'shapes', summarize: x => x });
  for (let i = 0; i < 500; i++) unbalanced.add(make('triple-' + i, 'A>B>C', 3, 10 + i, 100 + i));
  assert.equal(unbalanced.labels().length, 20, 'Unused reservations must be available to other shapes');
});

function trip(cities, starts, score, price, pWithinLimit = 0.96) {
  const ends = ['YTO', ...cities, 'YTO'];
  return { cities, key: cities.join('>'), start: starts, end: '2027-01-20', planningUsd: price, pWithinLimit,
    legs: cities.map((_, i) => ({ from: ends[i], to: ends[i + 1], date: starts })).concat({ from: cities.at(-1), to: 'YTO', date: '2027-01-20' }),
    stays: cities.map(city => ({ city, checkIn: starts, nights: 3 })), ranking: { score, features: { flight: 0.9 } } };
}

test('diverse verification can trade a small rank difference for novelty while enforcing budget and send caps', () => {
  const anchor = trip(['AAA'], '2027-01-12', 0.95, 500);
  const repeat = trip(['AAA', 'BBB'], '2027-01-12', 0.99, 750);
  const novel = trip(['CCC', 'DDD'], '2027-01-13', 0.94, 850);
  const poor = trip(['EEE', 'FFF'], '2027-01-13', 0.97, 850, 0.79);
  const costly = trip(['GGG'], '2027-01-13', 2, 1050);
  const result = select([repeat, poor, novel, anchor, costly], { limitUsd: 1000, maxChecks: 2, maxSends: 8 });
  assert.deepEqual(result.order, [anchor, novel]);
  assert.equal(result.sends, 8);
  assert.equal(result.affordabilityProtected, true);
  assert.equal(result.rejected.budgetOrEvidence, 2);
});

test('historical date-pass and monthly observations share one source cutoff', () => {
  const recent = { origin: 'LIS', destination: 'OPO', departureDate: '2027-01-18', month: '2027-01',
    source: 'travelpayouts-month-matrix', observedAt: '2026-11-29T04:00Z', priceUsd: 70 };
  const late = { ...recent, observedAt: '2026-11-29T09:00Z' };
  const old = { ...recent, observedAt: '2026-11-25T09:00Z' };
  const data = open(Buffer.from(JSON.stringify({ takenAt: '2026-11-29T06:00Z', partitions: {}, dates: { a: [recent, late, old] } })));
  assert.deepEqual(data.dates, [recent]);
});

test('hub rebalancing keeps the cheapest anchor and each selected shape under the original caps', () => {
  const starts = '2027-01-12';
  const anchor = trip(['AAA'], starts, 0.95, 500);
  const repeat = trip(['AAA', 'BBB'], starts, 0.99, 750);
  const alternative = trip(['CCC', 'DDD'], starts, 0.875, 900, 0.88);
  const excluded = trip(['EEE', 'FFF'], starts, 1.03, 850, 0.79);
  repeat.interestCoverage = { known: 2, score: 4 };
  alternative.interestCoverage = { known: 2, score: 3.5 };
  const knobs = { limitUsd: 1000, maxChecks: 2, maxSends: 8, similarities: (a, b) => b === alternative ? 1 : 0 };
  const rows = [anchor, repeat, alternative, excluded];
  const prior = select(rows, knobs), improved = selectHubBalanced(rows, knobs);
  assert.deepEqual(prior.order, [anchor, repeat]);
  assert.deepEqual(improved.order, [anchor, alternative]);
  assert.deepEqual(selectHubBalanced([...rows].reverse(), knobs).order, improved.order);
  assert.equal(improved.exchanges, 1);
  assert.equal(improved.affordabilityProtected, true);
  assert.ok(improved.sends <= knobs.maxSends);
  assert.deepEqual(selectHubBalanced(rows, { ...knobs, maxSends: 7 }).order, prior.order);
  alternative.interestCoverage = { known: 1, score: 3.5 };
  assert.deepEqual(selectHubBalanced(rows, knobs).order, prior.order);
});

test('YYZ remains the Toronto market and a Niagara stay requires a separate sourced transfer', () => {
  const packet = { path: 'collector', cityId: 'new-niagara', market: 'NIA', airport: 'YYZ', country: 'CA',
    latitude: 43.1, longitude: -79, timezone: 'America/Toronto', identitySource: 'fixture',
    fares: { outbound: true, return: true }, hotels: { qualifiedSupply: true } };
  assert.ok(review(packet).reasons.includes('yyz-is-toronto-market'));
  assert.ok(review({ ...packet, path: 'gateway' }).reasons.includes('directional-gateway-transfer-unverified'));
});
