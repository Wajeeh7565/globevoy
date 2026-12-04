'use strict';
// GV-REC-V2-V48: flight-quality correction. In V47's controlled validation the live check for a Planner V2 trip chose
// Porto->Madrid for C$77 with a 16 h 45 min connection in Lisbon (19 h 05 min in all), because the agreed layover
// rule (FARE_MAP_LAYOVER_RULE, 30 Nov 2026) was never switched on in production and the live check takes the cheapest
// itinerary. The same response held a C$85 nonstop. V2's live checks now apply the rule by default; the current
// engine is unchanged unless the global setting is on. Synthetic fixtures shaped like that response; no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { layoverRule, applyRule, keepForSelection, _internal } = require('../../backend/services/domain/live-fares/flight-quality-rule');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const { applyIgnavLiveFares: applyRaw } = require('../../backend/services/domain/live-fares/ignav-live-fares');

const seg = (from, to, dep, arr, durationMinutes) => ({ from, to, departLocal: dep, arriveLocal: arr, durationMinutes });
const fare = (amount, segments, extra = {}) => ({ usableFare: true, partyTotalAmount: amount, currency: 'CAD', stops: segments.length - 1, segments, ...extra });
const D = '2027-02-07';
// Shaped like the V47 response for OPO->MAD on 7 February 2027 (prices in CAD, minutes; not supplier rows).
const longViaLis = fare(77, [seg('OPO', 'LIS', `${D}T06:00`, `${D}T07:00`, 60), seg('LIS', 'MAD', `${D}T23:45`, `${D}T02:05`, 80)], { durationMinutes: 1145, carrier: 'TP' });
const nonstop = fare(85, [seg('OPO', 'MAD', `${D}T09:00`, `${D}T11:10`, 70)], { durationMinutes: 70, carrier: 'UX' });
const shortViaLis = fare(93, [seg('OPO', 'LIS', `${D}T06:00`, `${D}T07:00`, 60), seg('LIS', 'MAD', `${D}T08:05`, `${D}T10:20`, 75)], { durationMinutes: 200, carrier: 'TP' });
const v47Response = [longViaLis, nonstop, shortViaLis];

test('scope: off for the current engine by default, on for Planner V2 live checks, with two off switches', () => {
  assert.equal(layoverRule({}), null, 'current engine unchanged without the global setting');
  assert.deepEqual(layoverRule({}, { defaultOn: true }), { maxStops: 1, maxConnectionMin: 240, directPremiumPct: 15 });
  assert.equal(layoverRule({ PLANNER_V2_FLIGHT_QUALITY: 'off' }, { defaultOn: true }), null);
  assert.equal(layoverRule({ FARE_MAP_LAYOVER_RULE: 'off' }, { defaultOn: true }), null);
  assert.ok(layoverRule({ FARE_MAP_LAYOVER_RULE: 'on', PLANNER_V2_FLIGHT_QUALITY: 'off' }), 'the global setting still applies everywhere');
});

test('V47 Porto->Madrid: the 16 h 45 min Lisbon connection is rejected and the nonstop (+C$8, within 15%) is chosen', () => {
  assert.equal(_internal.check(longViaLis, layoverRule({}, { defaultOn: true })), 'long-layover');
  const out = applyRule({ ok: true, cheapest: longViaLis, itineraries: v47Response }, layoverRule({}, { defaultOn: true }));
  assert.equal(out.cheapest, nonstop);
  const a = out.layoverRule.alternatives;
  assert.deepEqual(a.cheapestAny, { amount: 77, currency: 'CAD', stops: 1, durationMinutes: 1145, carrier: 'TP', longestConnectionMinutes: 1005, verdict: 'long-layover' });
  assert.equal(a.chosen.amount, 85);
  assert.equal(a.cheapestNonstop.amount, 85);
  assert.equal(a.qualityPremium, 8);
  assert.equal(a.considered, 3);
  assert.deepEqual(a.shorterAcceptable.map(x => x.amount), [93], 'acceptable alternatives kept for the Comfort Upgrade');
  assert.deepEqual(out.layoverRule.rejected, { 'too-many-stops': 0, 'long-layover': 1, stopover: 0 });
});

test('no suitable offer: the leg has no fare (rejected), never the long connection', () => {
  const out = applyRule({ ok: true, itineraries: [longViaLis] }, layoverRule({}, { defaultOn: true }));
  assert.equal(out.cheapest, null);
  assert.equal(out.layoverRule.alternatives.cheapestAny.verdict, 'long-layover');
});

test('cache retention: a nonstop beyond the first 12 itineraries in provider order is still kept', () => {
  const filler = Array.from({ length: 30 }, (_, i) => fare(60 + i, [seg('OPO', 'LIS', `${D}T06:00`, `${D}T07:00`, 60), seg('LIS', 'MAD', `${D}T20:00`, `${D}T22:20`, 80)], { durationMinutes: 900 }));
  const late = fare(120, [seg('OPO', 'MAD', `${D}T09:00`, `${D}T11:10`, 70)], { durationMinutes: 70 });
  const kept = keepForSelection([...filler, late], 12);
  assert.equal(kept.length, 12);
  assert.ok(kept.includes(late), 'the cheapest acceptable itinerary survives trimming');
  assert.equal(kept.filter(f => f !== late).length, 11);
  assert.deepEqual(kept.map(f => f.partyTotalAmount), [...kept.map(f => f.partyTotalAmount)].sort((x, y) => x - y), 'stored by price');
});

// --- through applyIgnavLiveFares, offline fetch ------------------------------------------------------------------------------
const ENV = { ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline-test-key' };
const QUERY = { currency: 'CAD', budget: '3000', adults: '1', origin: 'OPO' };
const applyIgnavLiveFares = (tour, query, options) => applyRaw(tour, query, { ...options, requestGuard: ignav._internal.createGuard() });
const tour = () => ({ legs: [{ mode: 'flight', from: { airportCode: 'OPO' }, to: { airportCode: 'MAD' }, departureDate: D }], stops: [], estimatedTotalUsd: 100 });
const s = (from, to, dep, arr) => ({ marketing_carrier_code: 'XX', flight_number: '1', departure: { airport: from, local_time: `${dep}:00` }, arrival: { airport: to, local_time: `${arr}:00` } });
const it = (id, amount, segs) => ({ ignav_id: id, price: { amount, currency: 'CAD', status: 'verified' }, outbound: { carrier: 'X', segments: segs } });
const fetchFn = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ observed_at: new Date().toISOString(), itineraries: [
  it('long', 77, [s('OPO', 'LIS', `${D}T06:00`, `${D}T07:00`), s('LIS', 'MAD', `${D}T23:45`, `${D}T23:59`)]),
  it('nonstop', 85, [s('OPO', 'MAD', `${D}T09:00`, `${D}T11:10`)])
] }) });

test('applyIgnavLiveFares: a V2 check picks the nonstop and logs the choice; the current engine still takes the cheapest', async () => {
  const v2 = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn, flightQuality: 'planner-v2' });
  assert.equal(v2.summary.applied, true, JSON.stringify(v2.summary));
  assert.equal(v2.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 85);
  assert.equal(v2.summary.flightQuality.scope, 'planner-v2');
  assert.equal(v2.summary.flightQuality.legs[0].qualityPremium, 8);
  assert.equal(v2.summary.flightQuality.legs[0].cheapestAny.verdict, 'long-layover');
  const current = await applyIgnavLiveFares(tour(), QUERY, { env: ENV, fetchFn });
  assert.equal(current.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 77, 'current engine unchanged');
  assert.equal(current.summary.flightQuality, undefined);
  const rollback = await applyIgnavLiveFares(tour(), QUERY, { env: { ...ENV, PLANNER_V2_FLIGHT_QUALITY: 'off' }, fetchFn, flightQuality: 'planner-v2' });
  assert.equal(rollback.tour.legs[0].providerDateEvidence.providerPartyTotalAmount, 77, 'PLANNER_V2_FLIGHT_QUALITY=off restores V47');
});

test('generated-tour: Planner V2 candidates are live-checked with the flight-quality scope; current-engine candidates are not', async () => {
  const { fixture } = require('./fare-map-fixtures.cjs');
  const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  const f = fixture(), old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const seen = [];
  const live = async (t, q, o) => { seen.push([t.selectionSource === 'planner-v2', o?.flightQuality || null]);
    const out = structuredClone(t); out.legs.forEach(l => { l.liveFareVerified = true; l.providerDateEvidence = { ...l.providerDateEvidence, provider: 'ignav', sourceType: 'LIVE', productionEligible: true, segments: [{ arriveLocal: I.plus(l.departureDate, 0) + 'T15:00:00' }] }; });
    return { tour: out, summary: { applied: true, providerRequests: out.legs.length } }; };
  const gt = require('../../backend/services/domain/tours/generated-tour');
  const run = mode => { const env = { ...f.options.env, ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ...(mode ? { PLANNER_V2: mode } : {}) };
    return gt.getGeneratedTour({ ...f.query }, { env, fareMap: { ...f.options, env, rows: f.rows, plannerV2Log: () => {} }, applyIgnavLiveFares: live, applyNuiteeLiveStays: async t => ({ tour: t, summary: { applied: false } }) }); };
  try {
    await run(null);
    assert.ok(seen.length > 0 && seen.every(([isV2, scope]) => !isV2 && scope === null), JSON.stringify(seen));
    seen.length = 0;
    const on = await run('on');
    assert.equal(on.tour.selectionSource, 'planner-v2');
    assert.ok(seen.some(([isV2]) => isV2));
    assert.ok(seen.every(([isV2, scope]) => (isV2 ? scope === 'planner-v2' : scope === null)), JSON.stringify(seen));
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
});
