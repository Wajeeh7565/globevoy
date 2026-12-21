'use strict';
// GV-REC-RELIABILITY-005. Offline regressions for the multi-city failures measured in production on 9-21 December 2026.
// Every fix is behind its own flag; with the flags unset the engine must behave exactly as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { evaluateTour } = require('../../backend/services/domain/routing/route-feasibility');
const I = optimizer._internal;

const NOW = Date.parse('2026-12-21T12:00:00Z');
const fare = (origin, destination, departureDate, priceUsd, extra = {}) => ({ origin, destination, month: departureDate.slice(0, 7), departureDate, priceUsd,
  source: 'travelpayouts-cached', observedAt: '2026-12-21T02:00:00Z', stops: 0, durationMinutes: null, ...extra });
const BASE = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'offline', FARE_MAP_EXPERIENCE: 'on', FARE_MAP_DESTINATION_DISCOVERY: 'on',
  FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_STRICT_MULTI_CITY: 'on' };
function run(fares, env = {}, query = {}, options = {}) {
  const map = new Map(); for (const f of fares) { const k = f.origin + '#' + f.month; map.set(k, [...(map.get(k) || []), f]); }
  return optimizer.search({ origin: 'Toronto (YYZ)', budget: 3000, currency: 'CAD', adults: 1, ...query },
    { env: { ...BASE, ...env }, now: NOW, clock: () => NOW, readRoutes: async (o, m) => map.get(o + '#' + m) || [], routeDates: () => [], hotelRatios: new Map(), verificationPool: true, allowCityExpansion: true, ...options });
}
const codes = t => t.stops.map(s => s.airportCode || s.code).join('>');
const multi = r => (r.pool || []).filter(t => t.stops.length > 1);
// The live check rebuilds a stay from the real landing date: an evening flight to Europe lands the next day.
function afterOvernightArrival(t) {
  const stops = t.stops.map((s, i) => ({ ...s, nights: s.nights - (t.legs[i].distanceKm >= 5500 ? 1 : 0) }));
  return evaluateTour({ ...t, stops, totalNights: stops.reduce((n, s) => n + s.nights, 0) }, {});
}
const FRANKFURT_SHORT = [fare('YTO', 'FRA', '2027-01-20', 330), fare('FRA', 'DUB', '2027-01-23', 35), fare('DUB', 'YTO', '2027-01-28', 230)];

test('overnight arrival: a stop that loses its required night on landing is not proposed', async () => {
  const before = await run(FRANKFURT_SHORT);
  assert.equal(multi(before).map(codes)[0], 'FRA>DUB', 'today the planner proposes it');
  assert.equal(afterOvernightArrival(multi(before)[0]).accepted, false, 'and the existing final guard rejects it after paying for live flights');
  const after = await run(FRANKFURT_SHORT, { FARE_MAP_ARRIVAL_AWARE: 'on' });
  assert.deepEqual(multi(after).map(codes), []);
});

test('overnight arrival: the workable date for the same two cities is kept instead', async () => {
  const fares = [...FRANKFURT_SHORT, fare('YTO', 'FRA', '2027-01-18', 350)];
  const after = await run(fares, { FARE_MAP_ARRIVAL_AWARE: 'on' }), trip = multi(after).find(t => codes(t) === 'FRA>DUB');
  assert.ok(trip); assert.equal(trip.legs[0].departureDate, '2027-01-18');
  assert.equal(afterOvernightArrival(trip).accepted, true);
});

test('overnight arrival: an estimated flight home is moved later when the last stop needs the night', async () => {
  // Lisbon last, reached on a short hop; the long flight home still requires the long-haul stay.
  const fares = [fare('YTO', 'LIS', '2027-01-10', 300), fare('LIS', 'YTO', '2027-01-29', 240)];
  const after = await run(fares, { FARE_MAP_ARRIVAL_AWARE: 'on' }, { budget: 2500 });
  for (const t of [...(after.pool || []), ...(after.rescueBackups || [])]) assert.equal(afterOvernightArrival(t).accepted, true, codes(t));
});

test('onward date estimates: two linked cities are not lost only because the stored onward date is on another day', async () => {
  const fares = [fare('YTO', 'LIS', '2027-01-08', 280), fare('LIS', 'MAD', '2027-01-29', 30), fare('MAD', 'YTO', '2027-01-20', 230)];
  assert.equal(multi(await run(fares, { FARE_MAP_ARRIVAL_AWARE: 'on' })).length, 0);
  const r = await run(fares, { FARE_MAP_ARRIVAL_AWARE: 'on', FARE_MAP_ONWARD_ESTIMATES: 'on' }), trip = multi(r).find(t => codes(t) === 'LIS>MAD');
  assert.ok(trip, 'the pair is proposed on workable dates');
  assert.equal(trip.legs[1].providerDateEvidence.dateEstimated, true, 'and the changed date is marked as an estimate');
  assert.ok(trip.legs[1].estimatedTransportUsd > 30, 'with a price buffer');
  assert.equal(trip.providerVerificationRequired, true);
  assert.equal(afterOvernightArrival(trip).accepted, true);
});

test('flags unset: the pool is byte-for-byte the pool of today', async () => {
  const fares = [...FRANKFURT_SHORT, fare('YTO', 'LIS', '2027-01-10', 300), fare('LIS', 'OPO', '2027-01-16', 25), fare('OPO', 'YTO', '2027-01-22', 230)];
  const a = await run(fares), b = await run(fares, { FARE_MAP_ARRIVAL_AWARE: 'off', FARE_MAP_ONWARD_ESTIMATES: 'off', FARE_MAP_MULTI_FIRST_CHECKS: 'off' });
  assert.deepEqual(a.pool, b.pool);
});

// Live-check allocation, through the real trip builder with stand-in providers (no network).
const { applyTravellerPricingToTour, priceTransportLeg } = require('../../backend/services/domain/pricing/traveller-pricing');
async function quoteFlights(tour, query, amount, partial = false) {
  const legs = tour.legs.map((leg, index) => {
    if (partial && index > 0) return leg;
    const evidence = { ...leg.providerDateEvidence, sourceType: 'LIVE', productionEligible: true,
      exactDateMatch: true, departureDate: leg.departureDate, providerCurrency: 'CAD', providerPartyTotalAmount: amount,
      segments: [{ arriveLocal: `${leg.departureDate}T15:00:00` }] };
    return priceTransportLeg({ ...leg, liveFareVerified: true, providerDateEvidence: evidence,
      cheapestOneWay: evidence }, query, { amountBasis: 'party-total', partyTotalAmountUsd: amount * 0.735 });
  });
  return { tour: applyTravellerPricingToTour({ ...tour, legs }, query), summary: { applied: true, partial } };
}

async function quoteHotels(tour, query, amount, fees = 0, privateRoom = true) {
  const stops = tour.stops.map(stop => ({ ...stop, hotel: { ...stop.hotel, name: 'Private hotel', provider: 'nuitee',
    livePriceVerified: true, estimatedStayUsd: (amount + fees) * 0.735, totalStayUsd: (amount + fees) * 0.735,
    nuiteeLiveRate: { sourceType: 'LIVE', privateRoom, amount, currency: 'CAD', totalUsd: (amount + fees) * 0.735,
      checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: fees } } }));
  return { tour: applyTravellerPricingToTour({ ...tour, stops }, query), summary: { applied: true } };
}
async function pageOf(fares, env, failRoute) {
  const map = new Map(); for (const f of fares) { const k = f.origin + '#' + f.month; map.set(k, [...(map.get(k) || []), f]); }
  const all = { ...BASE, ...env, FARE_MAP_REQUIRE_LIVE: 'true', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline' };
  const old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true'; const checked = [];
  try {
    const r = await require('../../backend/services/domain/tours/generated-tour').getGeneratedTour({ origin: 'Toronto (YYZ)', budget: 3000, currency: 'CAD', adults: 1, pool: '1', poolShow: '3', visitorId: 'v1' },
      { env: all, dynamo: { async send() { return {}; } }, fareMap: { env: all, now: NOW, readRoutes: async (o, m) => map.get(o + '#' + m) || [], routeDates: () => [], hotelRatios: new Map() },
        applyIgnavLiveFares: async (t, q) => { checked.push(codes(t)); return codes(t) === failRoute ? { tour: t, summary: { applied: false, reason: 'provider-unavailable' } } : quoteFlights(t, q, 180); }, applyNuiteeLiveStays: (t, q) => quoteHotels(t, q, 300) });
    return { r, checked };
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
}
const PAGE = [fare('YTO', 'YHZ', '2027-01-12', 60), fare('YHZ', 'YTO', '2027-01-17', 60), fare('YTO', 'CUN', '2027-01-10', 190), fare('CUN', 'YTO', '2027-01-16', 190),
  fare('YTO', 'LIS', '2027-01-10', 260), fare('LIS', 'OPO', '2027-01-16', 25), fare('OPO', 'YTO', '2027-01-21', 210),
  fare('YTO', 'BCN', '2027-02-10', 280), fare('BCN', 'ROM', '2027-02-16', 30), fare('ROM', 'YTO', '2027-02-22', 240)];

test('check allocation: the safe slot goes to a trip abroad before a trip at home', async () => {
  const before = await pageOf(PAGE, {}), after = await pageOf(PAGE, { FARE_MAP_MULTI_FIRST_CHECKS: 'on' });
  assert.ok(before.checked.slice(0, 3).includes('YHZ'), 'today Halifax takes the slot: ' + before.checked);
  assert.ok(!after.checked.slice(0, 3).includes('YHZ'), after.checked.join());
  assert.ok(before.r.tours.length > 0 && after.r.tours.length >= before.r.tours.length);
  assert.ok(after.checked.length <= 8);
  assert.ok(after.r.tours.every(t => t.estimatedTotalUsd <= t.usableTripBudgetUsd));
});

test('check allocation: a trip at home is still offered when it is the only one that fits', async () => {
  const only = await pageOf(PAGE.slice(0, 2), { FARE_MAP_MULTI_FIRST_CHECKS: 'on' });
  assert.deepEqual(only.r.tours.map(t => t.stops.map(s => s.cityId).join()), ['halifax-ca']);
});

test('check allocation: a failed multi-city check is replaced although another trip passed', async () => {
  const fail = 'LIS>OPO', { r, checked } = await pageOf(PAGE, { FARE_MAP_MULTI_FIRST_CHECKS: 'on' }, fail);
  assert.ok(checked.includes(fail)); assert.ok(checked.length > 3, checked.join());
  assert.equal(r.tours.length, 3);
});
module.exports = { run, fare };
