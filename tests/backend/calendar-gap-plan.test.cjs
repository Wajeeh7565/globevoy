'use strict';
// GV-REC-V2-V49 task B: the dry-run calendar plan (no provider call).
const test = require('node:test');
const assert = require('node:assert');
const { buildPlan, schedule, refreshLoad, marketPriority } = require('../../ops/planner-v2/calendar-plan/calendar-gap-plan.cjs');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const months = ['2027-01', '2027-02'];
const base = { lat: 0, lon: 0, gatewayStrength: 'single-airport', group: 'GROUP_2', readinessScore: 80, themeScores: { culture: 5, food: 4 }, hotelGood3to4: 20 };
const markets = [
  { ...base, market: 'YTO', preferredAirport: 'YYZ', airports: ['YYZ', 'YTZ'] },
  { ...base, market: 'LIS', preferredAirport: 'LIS', airports: ['LIS'], lat: 38.7, lon: -9.1 },
  { ...base, market: 'OPO', preferredAirport: 'OPO', airports: ['OPO'], lat: 41.2, lon: -8.7 },
  { ...base, market: 'MAD', preferredAirport: 'MAD', airports: ['MAD'], lat: 40.4, lon: -3.7 },
  { ...base, market: 'LON', preferredAirport: 'LHR', airports: ['LHR', 'LGW'], lat: 51.5, lon: -0.1 }
];
const cal = (from, to, month, at = '2026-12-04T05:00:00Z') => [from + '>' + to, new Map([[month, { cells: 28, newestObservedAt: at }]])];

test('no evidence: both directions requested for every month, at physical airports', () => {
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, months, nowMs: NOW,
    evidence: { tpOut: new Map(), tpRet: new Map(), calendar: new Map() } });
  assert.strictEqual(plan.gaps.requests, 4 * 2 * 2);
  const lon = plan.jobs.gaps.filter(j => j.market === 'LON');
  assert.ok(lon.every(j => (j.from === 'YYZ' && j.to === 'LHR') || (j.from === 'LHR' && j.to === 'YYZ')));
  assert.strictEqual(plan.markets.multiAirport, 1);
  assert.strictEqual(plan.gaps.usd, 0.03);
});

test('returns are never inferred from outbound evidence', () => {
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, months, nowMs: NOW,
    evidence: { tpOut: new Map([['LIS', new Set(months)]]), tpRet: new Map(), calendar: new Map() } });
  const lis = plan.jobs.gaps.filter(j => j.market === 'LIS');
  assert.deepStrictEqual(lis.map(j => j.direction).sort(), ['return', 'return']);
  assert.strictEqual(plan.jobs.tpUpgrades.filter(j => j.market === 'LIS').length, 2);
  assert.strictEqual(plan.perMarket.find(r => r.market === 'LIS').status, 'outbound-only');
  // Completing the missing direction outranks filling months of a usable market.
  assert.ok(lis[0].priority > plan.perMarket.find(r => r.market === 'LIS').priority);
});

test('fresh calendar months are skipped; stale ones are requested again', () => {
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, months, nowMs: NOW,
    evidence: { tpOut: new Map(), tpRet: new Map(), calendar: new Map([cal('YYZ', 'LIS', '2027-01'), cal('LIS', 'YYZ', '2027-01', '2026-11-20T00:00:00Z')]) } });
  const lis = plan.jobs.gaps.filter(j => j.market === 'LIS');
  assert.ok(!lis.some(j => j.direction === 'outbound' && j.month === '2027-01'));
  assert.ok(lis.some(j => j.direction === 'return' && j.month === '2027-01'));
});

test('return months known only as a count go to check-store, not to the paid plan', () => {
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, months, nowMs: NOW,
    evidence: { tpOut: new Map([['MAD', new Set(months)]]), tpRet: null, tpRetCount: new Map([['MAD', 3]]), calendar: new Map() } });
  assert.strictEqual(plan.jobs.checkStore.filter(j => j.market === 'MAD').length, 2);
  assert.strictEqual(plan.jobs.gaps.filter(j => j.market === 'MAD').length, 0);
  assert.strictEqual(plan.perMarket.find(r => r.market === 'MAD').status, 'two-way');
});

test('priority ignores price and rewards connectivity, interest, hotels and multi-city reach', () => {
  const weak = marketPriority({ ...base, gatewayStrength: 'unverified', themeScores: { beach: 2 }, hotelGood3to4: 0, readinessScore: 30 });
  const strong = marketPriority({ ...base, gatewayStrength: 'major-metro', group: 'GROUP_1', hotelGood3to4: 60 }, { neighbours: 12 });
  assert.ok(strong.score > weak.score);
  assert.ok(!('price' in strong.parts));
  assert.strictEqual(marketPriority(base, { scheduled: true }).parts.connectivity, 1);
});

test('intercity proposal: both directions as separate jobs, short hops and fresh pairs excluded', () => {
  const plan = buildPlan({ origin: 'YTO', originAirport: 'YYZ', markets, months, nowMs: NOW, intercity: { minPriority: 0, maxPairs: 10 },
    evidence: { tpOut: new Map(), tpRet: new Map(), calendar: new Map([cal('LIS', 'MAD', '2027-01')]) } });
  const ic = plan.jobs.intercity;
  assert.ok(ic.some(j => j.from === 'MAD' && j.to === 'LIS'));
  assert.ok(!ic.some(j => j.from === 'LIS' && j.to === 'MAD' && j.month === '2027-01'));
  assert.ok(!ic.some(j => j.pair === 'LIS+OPO' || j.pair === 'OPO+LIS'), 'Lisbon-Porto (about 275 km) is below the intercity minimum');
});

test('timing and refresh load', () => {
  const t = schedule({ requests: 1106 });
  assert.strictEqual(t.invocations, 4);
  assert.strictEqual(t.fitsOneInvocation, false);
  assert.strictEqual(refreshLoad({ pairMonthsByMonthsAhead: { 1: 7, 4: 14 } }), Math.round(7 * 30.4 / 7 + 14 * 30.4 / 14));
});
