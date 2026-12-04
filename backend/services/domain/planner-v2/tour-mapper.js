'use strict';
// GV-REC-V2-023: a V2 trip as a current-engine tour. The trip is turned into the optimizer's own state
// ({ cities: registry rows, edges: per-passenger fares }) and built by the optimizer's makeTour, so the tour has
// exactly the shape, pricing (traveller rules, accommodation cost map, protected reserve) and presentation of a
// current-engine tour, and goes through the same live verification (Ignav flights, Nuitee hotels) unchanged.
// Edge prices are the planner's per-passenger planning figures: the calibrated median divided by the party's fare
// units when the leg was calibrated, otherwise the source's own per-passenger price.
const opt = require('../fare-map/fare-map-optimizer');
const graph = require('../routing/global-route-graph');
const legacy = require('../routing/multicity-routes');
const { normalizeParty } = require('../pricing/traveller-pricing');
const I = opt._internal;

function stateFor(trip, cities, party) {
  const rows = trip.cities.map(c => cities.get(c)?.row);
  if (rows.some(r => !r)) return null;
  const edges = trip.legs.map(l => ({ departureDate: l.date, origin: l.from, destination: l.to, stops: l.stops, durationMinutes: l.durationMinutes ?? null,
    priceUsd: Math.round(((l.calibrated || l.perPassengerUsd == null) ? l.medianUsd / Math.max(1, party.flightFareUnits) : l.perPassengerUsd) * 100) / 100,
    source: l.source || 'travelpayouts-cached', observedAt: l.observedAt || null, ...(l.dateEstimated ? { dateEstimated: true, monthCheapestUsd: l.monthCheapestUsd } : {}), ...(l.mirrored ? { mirrored: true } : {}),
    ...(l.freshness ? { freshness: l.freshness, observedPriceUsd: l.observedPriceUsd } : {}) }));
  return { cities: rows, edges, key: 'v2-' + trip.key };
}

// Returns the tour (or null with a reason). `trip.v2` keeps the planner's distribution and ranking on the tour.
function toTour(trip, { cities, query, accommodationProvider = null, now = Date.now() }) {
  const party = normalizeParty(query);
  const state = stateFor(trip, cities, party);
  if (!state) return { tour: null, reason: 'city-not-in-registry' };
  const origin = graph.resolveAnyOrigin(query.origin || query.originCode);
  if (!origin) return { tour: null, reason: 'origin-not-resolved' };
  let tour = null;
  try { tour = I.makeTour(state, origin, legacy._internal.normalizeBudgetUsd(query), query, { accommodationProvider, now }); }
  catch (e) { return { tour: null, reason: 'make-tour-error:' + (e?.message || e) }; }
  if (!tour) return { tour: null, reason: 'no-accommodation-estimate' };
  tour.selectionSource = 'planner-v2';
  tour.plannerV2 = { key: trip.key, utility: trip.utility, p10Usd: trip.p10Usd, p50Usd: trip.p50Usd, p90Usd: trip.p90Usd, planningUsd: trip.planningUsd,
    pWithinLimit: trip.pWithinLimit, rankingScore: trip.ranking?.score ?? null, foundBy: trip.foundBy || null, estimateOnly: true,
    nights: (trip.stays || []).map(s => s.nights), ...(trip.feasibility ? { expectedLiveNights: trip.feasibility.nights } : {}),
    // Every flight leg already priced at the calibrated live/plan ratio (PLANNER_V2_FLIGHT_CALIBRATION): the live-check
    // ordering must not add its own flight margin on top (verification-session projectedLive).
    flightsCalibrated: trip.legs.length > 0 && trip.legs.every(l => l.calibrated === true),
    // The planned prices as mapped, kept for analytics after the live check replaces the tour's own totals.
    planned: { totalUsd: Math.round(Number(tour.estimatedTotalUsd) || 0) || null, flightsUsd: Math.round(Number(tour.totalFlightEstimateUsd) || 0) || null,
      hotelsUsd: Math.round(Number(tour.totalHotelEstimateUsd) || 0) || null } };
  return { tour, reason: null };
}

module.exports = { toTour, stateFor };
