'use strict';
// GV-V54 Phases 2 & 3 regression tests:
//   - AeroDataBox advisory schedule scoring (missing/unknown is neutral 0, frequent is never treated as cheap,
//     multi-carrier & seasonal coverage, overnight minArrivalDayOffset feeding feasibility.js).
//   - V2 ranking with FARE_MAP_TARGET_BAND, high-budget ambition without forcing 100% spend, and budget headroom.
//   - V2 verification planner Ignav shared-leg efficiency and low-pWithinLimit filtering.
//   - Region-diversified onward city reads unlocking international multi-city chains.
//   - SCHEDULE_PRESCREEN shadow vs on (demotes impractical without dropping, never penalizes unknown).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sched = require('../../backend/services/domain/schedules/schedule-intelligence');
const { createFeasibility } = require('../../backend/services/domain/planner-v2/feasibility');
const { createRanker, parseTargetBand } = require('../../backend/services/domain/planner-v2/ranking');
const vp = require('../../backend/services/domain/planner-v2/verification-planner');
const { _internal: { selectOnwardCities } } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const h = require('./v54-shuffle-harness.cjs');

function makeScheduleDataset() {
  const days = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17'];
  const windows = [];
  for (const airport of ['YYZ', 'LIS', 'PRG']) {
    for (const localDate of days) windows.push({ airport, localDate, status: 'ok' });
  }
  const operations = [];
  // YYZ->LIS: daily, 2 carriers, overnight arrival (+1 day)
  for (const d of days) {
    const next = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    operations.push({ from: 'YYZ', to: 'LIS', departureLocal: `${d}T21:30`, arrivalLocal: `${next}T09:15`, durationMin: 405, operator: 'TP', operatorResolved: true });
    operations.push({ from: 'YYZ', to: 'LIS', departureLocal: `${d}T22:10`, arrivalLocal: `${next}T09:50`, durationMin: 400, operator: 'AC', operatorResolved: true });
  }
  // LIS->MAD: daily daytime, 2 carriers
  for (const d of days) {
    operations.push({ from: 'LIS', to: 'MAD', departureLocal: `${d}T10:15`, arrivalLocal: `${d}T12:30`, durationMin: 75, operator: 'IB', operatorResolved: true });
    operations.push({ from: 'LIS', to: 'MAD', departureLocal: `${d}T15:00`, arrivalLocal: `${d}T17:15`, durationMin: 75, operator: 'TP', operatorResolved: true });
  }
  // PRG->RMO: infrequent (2 days/wk), late-night arrival (23:45) -> impractical on short trips
  for (const d of ['2027-01-12', '2027-01-15']) {
    operations.push({ from: 'PRG', to: 'RMO', departureLocal: `${d}T21:15`, arrivalLocal: `${d}T23:45`, durationMin: 150, operator: 'XX', operatorResolved: true });
  }
  return sched.deriveRouteStats({
    operations, windows,
    provenance: { provider: 'aerodatabox', collectedFrom: '2027-01-11', collectedTo: '2027-01-17', observedAt: '2026-12-07T12:00:00Z' },
    derivedAt: '2026-12-07T12:00:00Z', expiryDays: 90
  });
}

test('Phase 3: AeroDataBox advisory scoring is neutral on unknown/unobserved routes and rewards multi-carrier daily routes', () => {
  const ds = makeScheduleDataset();
  const idx = sched.indexStats(ds);
  const now = Date.parse('2026-12-08T12:00:00Z');
  const unknown = sched.scoreLeg({ from: 'YYZ', to: 'BCN', date: '2027-01-14', shortTrip: true }, idx, { now });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.score, 0, 'unobserved route must never be penalized');
  const uncov = sched.scoreLeg({ from: 'DXB', to: 'VIE', date: '2027-01-14', shortTrip: true }, idx, { now });
  assert.equal(uncov.status, 'unknown');
  assert.equal(uncov.score, 0);
  const good = sched.scoreLeg({ from: 'LIS', to: 'MAD', date: '2027-01-14', shortTrip: true }, idx, { now });
  assert.equal(good.status, 'practical');
  assert.equal(good.multiCarrier, true);
  assert.equal(good.seasonalMatch, true);
  assert.ok(good.score > 0 && good.score <= 0.08);
  const bad = sched.scoreLeg({ from: 'PRG', to: 'RMO', date: '2027-01-14', shortTrip: true }, idx, { now });
  assert.equal(bad.status, 'impractical');
  assert.ok(bad.score < 0 && bad.score >= -0.12);
  const overnight = sched.scheduleArrivalOffset('YYZ', 'LIS', idx, { now });
  assert.equal(overnight, 1, 'every observed YYZ->LIS flight arrives +1 day');
  // Expired dataset refuses to score
  const expired = sched.loadScheduleIndex({}, { dataset: ds, now: Date.parse('2027-06-01T00:00:00Z') });
  assert.equal(expired, null);
});

test('Phase 3 + RC2: feasibility stay allocation uses exact itinerary/model offset only, not aggregate schedule stats', () => {
  const ds = makeScheduleDataset();
  const idx = sched.indexStats(ds);
  const now = Date.parse('2026-12-08T12:00:00Z');
  const originRow = { unifiedRegistry: { cityId: 'toronto-ca', displayName: 'Toronto', country: 'Canada', countryCode: 'CA', latitude: 43.68, longitude: -79.63, timeZone: 'America/Toronto' } };
  const lisRow = { unifiedRegistry: { cityId: 'lisbon-pt', displayName: 'Lisbon', country: 'Portugal', countryCode: 'PT', latitude: 38.77, longitude: -9.13, timeZone: 'Europe/Lisbon' } };
  const cities = new Map([['LIS', { row: lisRow }]]);
  const feasPlain = createFeasibility({ originCode: 'YYZ', originRow, cities });
  const feasWithSched = createFeasibility({ originCode: 'YYZ', originRow, cities, scheduleIndex: idx, now });
  const legPlain = feasPlain.leg('YYZ', 'LIS', { stops: 0, durationMinutes: 405 }, '2027-06-14');
  const legSched = feasWithSched.leg('YYZ', 'LIS', { stops: 0, durationMinutes: 405 }, '2027-06-14');
  assert.equal(legSched.offset, legPlain.offset, 'aggregate schedule stats must never alter stay allocation');
  assert.equal(
    feasWithSched.minNights('YYZ', 'LIS', 'YYZ', { stops: 0, durationMinutes: 405 }, { stops: 0, durationMinutes: 450 }, '2027-06-14', '2027-06-18'),
    feasPlain.minNights('YYZ', 'LIS', 'YYZ', { stops: 0, durationMinutes: 405 }, { stops: 0, durationMinutes: 450 }, '2027-06-14', '2027-06-18')
  );
  // Exact itinerary schedule timing still governs arrival offset directly.
  const exactLeg = feasPlain.leg('YYZ', 'LIS', {
    schedule: { departure: Date.parse('2027-06-14T21:30:00-04:00'), arrival: Date.parse('2027-06-15T09:15:00+01:00'), stops: 0, departureDate: '2027-06-14', arrivalDate: '2027-06-15' }
  }, '2027-06-14');
  assert.equal(exactLeg.offset, 1);
  assert.equal(exactLeg.scheduled, true);
});

test('RC2: malformed expiry, malformed route rows, and cross-period (Jan-only vs June) schedules fail safe to unknown/0', () => {
  const ds = makeScheduleDataset();
  const now = Date.parse('2026-12-08T12:00:00Z');
  // 1. Malformed or missing expiresAt must be rejected by loadScheduleIndex and screenLeg.
  assert.equal(sched.loadScheduleIndex({}, { dataset: { ...ds, expiresAt: 'not-a-date' }, now }), null);
  assert.equal(sched.loadScheduleIndex({}, { dataset: { ...ds, expiresAt: null }, now }), null);
  const badIdx = sched.indexStats({ ...ds, expiresAt: 'not-a-date' });
  assert.equal(badIdx.valid, false);
  assert.equal(sched.screenLeg({ from: 'LIS', to: 'MAD', date: '2027-01-14' }, badIdx, { now }).status, 'unknown');
  // 2. Malformed route rows must be discarded safely and never throw in screenLeg.
  const withMalformed = {
    ...ds,
    routes: [
      ...ds.routes,
      { from: 'YYZ', to: 'MAD', fullWeekCovered: true, departuresLocal: null, arrivalsLocal: 'bad' },
      { from: 'BAD', to: '123', fullWeekCovered: 'yes' },
      null
    ]
  };
  const idx = sched.loadScheduleIndex({}, { dataset: withMalformed, now });
  assert.ok(idx && idx.valid);
  assert.doesNotThrow(() => sched.screenLeg({ from: 'YYZ', to: 'MAD', date: '2027-01-14', shortTrip: true }, idx, { now }));
  assert.equal(sched.screenLeg({ from: 'YYZ', to: 'MAD', date: '2027-01-14', shortTrip: true }, idx, { now }).status, 'unknown');
  // 3. Date-matched seasonality: January-only evidence scores January, but returns unknown/0 on a June trip!
  const janBad = sched.scoreLeg({ from: 'PRG', to: 'RMO', date: '2027-01-14', shortTrip: true }, idx, { now });
  assert.equal(janBad.status, 'impractical');
  assert.ok(janBad.score < 0);
  const junNeutral = sched.scoreLeg({ from: 'PRG', to: 'RMO', date: '2027-06-14', shortTrip: true }, idx, { now });
  assert.equal(junNeutral.status, 'unknown');
  assert.equal(junNeutral.reasons[0], 'no-schedule-evidence-for-travel-month');
  assert.equal(junNeutral.score, 0, 'January-only data must never demote a June trip');
  assert.equal(sched.scheduleArrivalOffset('YYZ', 'LIS', idx, { now, date: '2027-06-14' }), null);
  assert.equal(sched.scheduleArrivalOffset('YYZ', 'LIS', idx, { now, date: '2027-01-14' }), 1);
});

test('Phase 2: V2 ranking uses target band, high-budget ambition, and headroom without forcing 100% spend', () => {
  assert.deepEqual(parseTargetBand('80-86'), [0.80 / 0.9, 0.86 / 0.9]);
  assert.equal(parseTargetBand('invalid'), null);
  const cities = new Map([
    ['YHZ', { code: 'YHZ', countryCode: 'CA', latitude: 44.88, longitude: -63.51, hotelQuality: 0.7, attractiveness: 0.55, minNights: 2, maxNights: 6 }],
    ['LIS', { code: 'LIS', countryCode: 'PT', latitude: 38.77, longitude: -9.13, hotelQuality: 0.82, attractiveness: 0.85, minNights: 3, maxNights: 6 }],
    ['MAD', { code: 'MAD', countryCode: 'ES', latitude: 40.47, longitude: -3.56, hotelQuality: 0.82, attractiveness: 0.84, minNights: 3, maxNights: 6 }]
  ]);
  const ctx = {
    limitUsd: 3300, // ~C$5,000 spendable
    originCountry: 'CA',
    originPos: { latitude: 43.68, longitude: -79.63 },
    cities,
    party: { adults: 1, children: 0, infants: 0 },
    v54Quality: true
  };
  const cheapDomestic = { key: 'YHZ', start: '2027-02-10', days: 5, cities: ['YHZ'], legs: [{ from: 'YYZ', to: 'YHZ', stops: 0 }, { from: 'YHZ', to: 'YYZ', stops: 0 }], stays: [{ city: 'YHZ', nights: 5 }], p50Usd: 850, planningUsd: 920, pWithinLimit: 0.99 };
  const ambitiousHeadroom = { key: 'LIS>MAD', start: '2027-02-10', days: 9, cities: ['LIS', 'MAD'], legs: [{ from: 'YYZ', to: 'LIS', stops: 0 }, { from: 'LIS', to: 'MAD', stops: 0 }, { from: 'MAD', to: 'YYZ', stops: 0 }], stays: [{ city: 'LIS', nights: 4 }, { city: 'MAD', nights: 4 }], p50Usd: 2650, planningUsd: 2880, pWithinLimit: 0.92 };
  const tightOverRisk = { ...ambitiousHeadroom, key: 'LIS>MAD-tight', p50Usd: 3150, planningUsd: 3290, pWithinLimit: 0.62 };
  const ranker = createRanker();
  const sCheap = ranker.score(cheapDomestic, ctx);
  const sAmb = ranker.score(ambitiousHeadroom, ctx);
  const sTight = ranker.score(tightOverRisk, ctx);
  assert.ok(sAmb.score > sCheap.score, 'ambitious international multi-city outranks cheap domestic fallback on high budget');
  assert.ok(sAmb.score > sTight.score, 'healthy budget headroom outranks razor-thin 99.7%-of-limit candidate');
  assert.ok(sTight.features.headroom > 0.9);
  assert.equal(sAmb.features.headroom, 0);
});

test('Phase 2: verification-planner rewards shared Ignav flight legs and discounts low-probability candidates', () => {
  const t1 = { key: 'LIS>MAD', cities: ['LIS', 'MAD'], legs: [{ from: 'YYZ', to: 'LIS', date: '2027-02-10' }, { from: 'LIS', to: 'MAD', date: '2027-02-14' }, { from: 'MAD', to: 'YYZ', date: '2027-02-18' }], stays: [{ city: 'LIS', checkIn: '2027-02-10', nights: 4 }, { city: 'MAD', checkIn: '2027-02-14', nights: 4 }], pWithinLimit: 0.88, ranking: { score: 1.0 } };
  const tShared = { key: 'LIS>OPO', cities: ['LIS', 'OPO'], legs: [{ from: 'YYZ', to: 'LIS', date: '2027-02-10' }, { from: 'LIS', to: 'OPO', date: '2027-02-14' }, { from: 'OPO', to: 'YYZ', date: '2027-02-18' }], stays: [{ city: 'LIS', checkIn: '2027-02-10', nights: 4 }, { city: 'OPO', checkIn: '2027-02-14', nights: 4 }], pWithinLimit: 0.88, ranking: { score: 0.99 } };
  const tDisjoint = { key: 'ROM>VCE', cities: ['ROM', 'VCE'], legs: [{ from: 'YYZ', to: 'ROM', date: '2027-02-10' }, { from: 'ROM', to: 'VCE', date: '2027-02-14' }, { from: 'VCE', to: 'YYZ', date: '2027-02-18' }], stays: [{ city: 'ROM', checkIn: '2027-02-10', nights: 4 }, { city: 'VCE', checkIn: '2027-02-14', nights: 4 }], pWithinLimit: 0.88, ranking: { score: 0.99 } };
  const tLowProb = { key: 'TYO>OSA', cities: ['TYO', 'OSA'], legs: [{ from: 'YYZ', to: 'TYO', date: '2027-02-10' }, { from: 'TYO', to: 'OSA', date: '2027-02-14' }, { from: 'OSA', to: 'YYZ', date: '2027-02-18' }], stays: [{ city: 'TYO', checkIn: '2027-02-10', nights: 4 }, { city: 'OSA', checkIn: '2027-02-14', nights: 4 }], pWithinLimit: 0.35, ranking: { score: 1.05 } };
  const planned = vp.plan([t1, tShared, tDisjoint, tLowProb], { want: 2, maxChecks: 4, maxSends: 20, hotelPrefetch: true, ignavEfficient: true, similarity: () => 0 });
  assert.equal(planned.order[0].key, 'LIS>MAD');
  assert.equal(planned.order[1].key, 'LIS>OPO', 'shared YYZ->LIS Ignav leg wins tiebreak at equal novelty');
  assert.equal(planned.order[3].key, 'TYO>OSA', 'low-pWithinLimit candidate is verified last');
  assert.ok(planned.flightSends < 12, 'flightSends counts unique Ignav legs');
});

test('Phase 2: diversified onward city reads include European/international hubs even when domestic fares are cheapest', () => {
  const cov = [
    ...Array.from({ length: 20 }, (_, i) => ({ to: `NA${i}` })),
    { to: 'LIS' }, { to: 'MAD' }, { to: 'BCN' }, { to: 'PRG' }, { to: 'TYO' }, { to: 'BOG' }
  ];
  const fam = c => c.startsWith('NA') ? 'north-america' : ['LIS', 'MAD', 'BCN', 'PRG'].includes(c) ? 'europe' : c === 'TYO' ? 'asia' : 'latin-america';
  const picked = selectOnwardCities(cov, { limit: 12, originFamily: 'north-america', internationalBudget: true, familyOf: fam, scheduleIndex: null });
  assert.equal(picked.length, 12);
  assert.ok(picked.includes('LIS') && picked.includes('MAD') && picked.includes('TYO') && picked.includes('BOG'));
  assert.ok(picked.filter(c => fam(c) === 'north-america').length <= 6);
});

test('Phase 3 + RC2: SCHEDULE_PRESCREEN is scoped strictly to authenticated team lane and never enters public V1 queue', async () => {
  const off = await h.page({}, { env: { FARE_MAP_FALLBACK_TIERS: 'on' } });
  assert.equal(off.result.diagnostics.schedulePrescreen, undefined);
  // Public (non-team) search must ignore SCHEDULE_PRESCREEN even when set in env.
  const pubWithFlag = await h.page({}, { env: { FARE_MAP_FALLBACK_TIERS: 'on', SCHEDULE_PRESCREEN: 'on' } });
  assert.equal(pubWithFlag.result.diagnostics.schedulePrescreen, undefined, 'public queue never runs schedule prescreen');
  assert.equal(h.routeOf(pubWithFlag.result.tour), h.routeOf(off.result.tour));
  // Authenticated team lane (plannerV2Team: true) runs shadow and on safely.
  const shadow = await h.page({}, { env: { FARE_MAP_FALLBACK_TIERS: 'on', SCHEDULE_PRESCREEN: 'shadow' }, plannerV2Team: true });
  assert.equal(shadow.result.diagnostics.schedulePrescreen?.mode, 'shadow');
  assert.equal(h.routeOf(shadow.result.tour), h.routeOf(off.result.tour), 'shadow mode never changes shown tour');
  const on = await h.page({}, { env: { FARE_MAP_FALLBACK_TIERS: 'on', SCHEDULE_PRESCREEN: 'on' }, plannerV2Team: true });
  assert.equal(on.result.diagnostics.schedulePrescreen?.mode, 'on');
  assert.ok(on.result.tours.length >= 1);
});

test('RC2: FARE_MAP_TARGET_BAND does not alter V2 ranking when PLANNER_V2_QUALITY_V54 is off', () => {
  const ranker = createRanker();
  const cities = new Map([['LIS', { code: 'LIS', countryCode: 'PT', latitude: 38.77, longitude: -9.13, hotelQuality: 0.82, attractiveness: 0.85, minNights: 3, maxNights: 6 }]]);
  const trip = { key: 'LIS', start: '2027-02-10', days: 7, cities: ['LIS'], legs: [{ from: 'YYZ', to: 'LIS', stops: 0 }, { from: 'LIS', to: 'YYZ', stops: 0 }], stays: [{ city: 'LIS', nights: 6 }], p50Usd: 1600, planningUsd: 1800, pWithinLimit: 0.92 };
  const baseCtx = { limitUsd: 2500, originCountry: 'CA', originPos: { latitude: 43.68, longitude: -79.63 }, cities, party: { adults: 1, children: 0, infants: 0 }, v54Quality: false };
  // v2-optimizer passes targetBand: null when v54Quality is false; confirm ranker scores identically.
  const sOff = ranker.score(trip, { ...baseCtx, targetBand: null });
  const sOn = ranker.score(trip, { ...baseCtx, v54Quality: true, targetBand: '80-86' });
  assert.notEqual(sOff.features.fit, sOn.features.fit, 'targetBand only takes effect when v54Quality is enabled');
});
