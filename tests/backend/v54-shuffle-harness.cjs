'use strict';
// Offline harness for the V54 Shuffle checks (no provider calls): the Toronto pilot fixture of
// verification-stage1.test.cjs with live quotes stamped as just observed, so verified spares are fresh.
const { fixture } = require('./fare-map-fixtures.cjs');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { applyTravellerPricingToTour, priceTransportLeg } = require('../../backend/services/domain/pricing/traveller-pricing');

const BASE_ENV = { ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline',
  ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline', FARE_MAP_VISITOR_VARIETY: 'on',
  FARE_MAP_VERIFICATION_STAGE1: 'on' };
const SESSION = '0123456789abcdef'.repeat(3);

function torontoFixture(env) {
  const f = fixture(14);
  const origin = f.all.find(row => row.unifiedRegistry.cityId === 'toronto-ca');
  const home = optimizer._internal.code(origin);
  const rename = code => code === f.originCode ? home : code;
  const map = new Map();
  for (const fares of f.map.values()) {
    const values = fares.map(fare => ({ ...fare, origin: rename(fare.origin), destination: rename(fare.destination) }));
    map.set(`${values[0].origin}#2027-03`, values);
    for (const fare of [...values]) if (fare.destination === home) values.push({ ...fare, departureDate: '2027-03-05' });
  }
  return { ...f.options, env, rows: [origin, ...f.dest], readRoutes: async (code, month) => map.get(`${code}#${month}`) || [] };
}

async function quoteFlights(tour, query, amount = 430) {
  const observedAt = new Date().toISOString();
  const legs = tour.legs.map(leg => {
    const evidence = { ...leg.providerDateEvidence, sourceType: 'LIVE', productionEligible: true, observedAt,
      exactDateMatch: true, passengers: Number(query.passengers ?? query.adults ?? 1), departureDate: leg.departureDate, providerCurrency: 'CAD', providerPartyTotalAmount: amount,
      segments: [{ arriveLocal: `${leg.departureDate}T15:00:00` }] };
    return priceTransportLeg({ ...leg, liveFareVerified: true, providerDateEvidence: evidence, cheapestOneWay: evidence },
      query, { amountBasis: 'party-total', partyTotalAmountUsd: amount * 0.735 });
  });
  return { tour: applyTravellerPricingToTour({ ...tour, legs }, query), summary: { applied: true, providerRequests: legs.length } };
}

async function quoteHotels(tour, query, amount = 180) {
  const observedAt = new Date().toISOString();
  const stops = tour.stops.map(stop => ({ ...stop, hotel: { ...stop.hotel, name: 'Private hotel', provider: 'nuitee',
    livePriceVerified: true, estimatedStayUsd: amount * 0.735, totalStayUsd: amount * 0.735,
    nuiteeLiveRate: { sourceType: 'LIVE', privateRoom: true, amount, currency: 'CAD', totalUsd: amount * 0.735, observedAt,
      checkin: stop.arrivalDate, checkout: stop.departureDate, payAtHotelAmount: 0 } } }));
  return { tour: applyTravellerPricingToTour({ ...tour, stops }, query), summary: { applied: true } };
}

const QUERY = { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 2000, adults: 1, month: '2027-03', gid: 'stable-fixture-visitor', pool: '1', poolShow: '1' };

// One guest page. Returns the result and every verification telemetry record emitted.
async function page(overrides = {}, hooks = {}) {
  const old = process.env.ENABLE_GENERATED_TOUR_651A;
  if (hooks.killSwitch) process.env.ENABLE_GENERATED_TOUR_651A = 'false'; else process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const env = { ...BASE_ENV, ...hooks.env };
  const telemetry = [];
  try {
    const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
    const result = await getGeneratedTour({ ...QUERY, ...overrides }, {
      env, fareMap: { ...torontoFixture(env), env },
      plannerV2Team: hooks.plannerV2Team,
      verifiedAlternativeSession: hooks.session, verifiedAlternativeToken: hooks.token,
      applyIgnavLiveFares: hooks.flights || ((tour, query) => quoteFlights(tour, query)),
      applyNuiteeLiveStays: hooks.hotels || ((tour, query, opts) => quoteHotels(tour, query, 180, opts)),
      onVerification(data) { telemetry.push(data); }
    });
    return { result, telemetry };
  } finally {
    if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old;
  }
}
const routeOf = t => (t?.stops || []).map(s => String(s.cityId || s.city || '').toLowerCase()).join('>');
module.exports = { page, quoteFlights, quoteHotels, SESSION, QUERY, BASE_ENV, routeOf };
