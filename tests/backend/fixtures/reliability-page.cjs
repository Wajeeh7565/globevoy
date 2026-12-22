'use strict';
// One generated page through the real trip builder, with stand-in providers (no network).
const NOW = Date.parse('2026-12-21T12:00:00Z');
const fare = (origin, destination, departureDate, priceUsd, extra = {}) => ({ origin, destination, month: departureDate.slice(0, 7), departureDate, priceUsd,
  source: 'travelpayouts-cached', observedAt: '2026-12-21T02:00:00Z', stops: 0, durationMinutes: null, ...extra });
const BASE = { ENABLE_FARE_MAP_OPTIMIZER: 'true', FARE_MAP_TABLE: 'offline', FARE_MAP_EXPERIENCE: 'on', FARE_MAP_DESTINATION_DISCOVERY: 'on',
  FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_STRICT_MULTI_CITY: 'on' };
const codes = t => t.stops.map(s => s.airportCode || s.code).join('>');
const { applyTravellerPricingToTour, priceTransportLeg } = require('../../../backend/services/domain/pricing/traveller-pricing');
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
async function pageOf(fares, env, { dynamo = { async send() { return {}; } }, query = {}, options = {} } = {}) {
  const map = new Map(); for (const f of fares) { const k = f.origin + '#' + f.month; map.set(k, [...(map.get(k) || []), f]); }
  const all = { ...BASE, ...env, FARE_MAP_REQUIRE_LIVE: 'true', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'offline', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline' };
  const old = process.env.ENABLE_GENERATED_TOUR_651A; process.env.ENABLE_GENERATED_TOUR_651A = 'true'; const checked = [];
  try {
    const r = await require('../../../backend/services/domain/tours/generated-tour').getGeneratedTour({ origin: 'Toronto (YYZ)', budget: 3000, currency: 'CAD', adults: 1, pool: '1', poolShow: '3', visitorId: 'v1', ...query },
      { ...options, env: all, dynamo, fareMap: { env: all, dynamo, now: NOW, readRoutes: async (o, m) => map.get(o + '#' + m) || [], routeDates: () => [], hotelRatios: new Map() },
        applyIgnavLiveFares: async (t, q) => { checked.push(codes(t)); return quoteFlights(t, q, 180); }, applyNuiteeLiveStays: (t, q) => quoteHotels(t, q, 300) });
    return { r, checked };
  } finally { if (old === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A; else process.env.ENABLE_GENERATED_TOUR_651A = old; }
}
module.exports = { pageOf, fare, codes, BASE };
