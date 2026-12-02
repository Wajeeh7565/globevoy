'use strict';
// Offline: hotel upgrades by trip role (GV-HOTEL-UPGRADE-002, HOTEL_UPGRADE_POLICY=roles).
// Lowest cost: none. Best use: up to +50% per stay. Something different: up to +25%.
// Upgrades must be meaningful, never forced, and keep the trip within 90% of the
// entered budget (the reserve counted once). Off by default: the legacy rule is unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const hotels = require('../../backend/services/domain/live-fares/nuitee-live-stays')._internal;
const { applyNuiteeLiveStays } = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { fixture } = require('./fare-map-fixtures.cjs');
const { plus } = optimizer._internal;

const offer = (id, rating, amount, boardName = 'Room only') => ({ hotelId: id, rating, amount, boardName });
const rows = () => [
  { applied: true, stayWindow: { nights: 5 }, offer: offer('a1', 7.4, 400), pool: [offer('a1', 7.4, 400), offer('a2', 7.6, 420), offer('a3', 8.6, 580), offer('a4', 9.3, 700)] },
  { applied: true, stayWindow: { nights: 3 }, offer: offer('b1', 7.8, 300), pool: [offer('b1', 7.8, 300), offer('b2', 7.8, 330, 'Breakfast included'), offer('b3', 9.0, 420)] }
];

test('Best use policy: at most +50% per stay, meaningful gains only', () => {
  const r = rows(), out = hotels.upgradeHotels(r, 5000, 1, { role: 'best-balance', perStayPct: 0.5, minGain: 0.5 });
  assert.equal(r[0].offer.hotelId, 'a3', '+45% for 8.6; the 9.3 at +75% is over the per-stay limit');
  assert.equal(r[1].offer.hotelId, 'b3', '+40% for 9.0');
  assert.ok(r[0].upgraded.extraUsd <= 200 && r[1].upgraded.extraUsd <= 150);
  assert.equal(out.upgradedCount, 2); assert.equal(out.policy.role, 'best-balance');
});

test('Something different policy: at most +25% per stay; +0.2 is not an upgrade; breakfast at the same score is', () => {
  const r = rows(); hotels.upgradeHotels(r, 5000, 1, { role: 'most-memorable', perStayPct: 0.25, minGain: 0.5 });
  assert.equal(r[0].offer.hotelId, 'a1', '7.6 (+0.2) is not meaningful; 8.6 is +45%, over +25%');
  assert.equal(r[1].offer.hotelId, 'b2', 'breakfast added at the same score, +10%');
  assert.equal(hotels.meaningful(offer('x', 7.4, 1), offer('y', 7.9, 1), 0.5), true);
  assert.equal(hotels.meaningful(offer('x', 7.4, 1), offer('y', 7.6, 1), 0.5), false);
});

test('the whole-trip hotel budget still binds under a policy', () => {
  const r = rows(); const out = hotels.upgradeHotels(r, 400 + 300 + 100, 1, { role: 'best-balance', perStayPct: 0.5, minGain: 0.5 });
  assert.ok(r.reduce((s, x) => s + x.offer.amount, 0) <= 800, JSON.stringify(out));
  assert.equal(hotels.upgradeHotels(rows(), 650, 1, { perStayPct: 0.5 }).upgradedCount, 0, 'no money left: nothing changes');
});

// Pool request with fake live checks: record every hotel pricing call.
const LIVE_ENV = { FARE_MAP_REQUIRE_LIVE: 'true', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline-reference' };
const liveFlights = async t => { const tour = structuredClone(t); tour.legs.forEach(l => { l.liveFareVerified = true; l.providerDateEvidence = { ...l.providerDateEvidence, provider: 'ignav', sourceType: 'LIVE', productionEligible: true, segments: [{ arriveLocal: plus(l.departureDate, 0) + 'T15:00:00' }] }; }); return { tour, summary: { applied: true, providerRequests: tour.legs.length } }; };
function hotelHook(calls) {
  const pricing = require('../../backend/services/domain/pricing/traveller-pricing');
  return async (t, q, options) => {
    calls.push({ budget: options.hotelBudgetUsd ?? null, policy: options.upgradePolicy || null, cache: options.rateCache instanceof Map, key: t.stops.map(s => s.cityId).join('>') });
    let tour = structuredClone(t);
    let left = options.hotelBudgetUsd ? options.hotelBudgetUsd - tour.stops.reduce((s, st) => s + (Number(st.hotel?.estimatedStayUsd) || 100), 0) : 0;
    tour.stops.forEach(st => {
      let usd = Number(st.hotel?.estimatedStayUsd) || 100, extra = 0;
      if (options.upgradePolicy) { extra = Math.min(Math.floor(usd * options.upgradePolicy.perStayPct), left); left -= extra; }
      usd += extra;
      st.hotel = { ...st.hotel, estimatedStayUsd: usd, totalStayUsd: usd, nuiteeLiveRate: { amount: usd, currency: 'USD', totalUsd: usd }, ...(extra > 0 ? { budgetUpgrade: { extraUsd: extra } } : {}) };
    });
    tour = pricing.applyTravellerPricingToTour(tour, q);
    return { tour, summary: { applied: true, appliedCount: tour.stops.length, stopCount: tour.stops.length } };
  };
}
async function poolRequest(f, env, calls) {
  const old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const q = { ...f.query }; delete q.destinationCount; delete q.nights;
  try {
    return await require('../../backend/services/domain/tours/generated-tour').getGeneratedTour({ ...q, budget: String(Number(q.budget) * 3), pool: '1' },
      { env: { ...f.options.env, ...LIVE_ENV, ...env }, fareMap: { ...f.options, rows: f.rows }, applyIgnavLiveFares: liveFlights, applyNuiteeLiveStays: hotelHook(calls) });
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
}

test('legacy (policy unset): unchanged, no second pricing pass', async () => {
  const f = fixture(), calls = [];
  await poolRequest(f, {}, calls);
  assert.ok(calls.every(c => !c.policy), 'no role policy without HOTEL_UPGRADE_POLICY=roles');
});
