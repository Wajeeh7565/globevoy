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
const { attachTourPresentation } = require('../pricing/budget-presentation');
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
  // GV-V55.1: carry Planner V2's accurate per-stop hotel estimates (PI#city / MEM#hotel evidence),
  // median cost, uncertainty-adjusted cost, and pricing provenance into the mapped tour so
  // tour.totalHotelEstimateUsd / tour.estimatedTotalUsd are not overwritten by bare regional constants.
  const v2Stays = Array.isArray(trip.stays) ? trip.stays : [];
  const hotelProvenance = [];
  if (Array.isArray(tour.stops) && v2Stays.length === tour.stops.length) {
    let patchedHotels = false;
    const nextStops = tour.stops.map((st, idx) => {
      const vs = v2Stays[idx];
      const stayUsd = Number(vs?.medianUsd);
      const nights = Math.max(1, Number(st.nights || vs?.nights) || 1);
      const prov = {
        city: vs?.city || st.airportCode || st.cityId || null,
        nights: Number(vs?.nights) || nights,
        checkIn: vs?.checkIn || null,
        medianUsd: Number.isFinite(stayUsd) && stayUsd > 0 ? Math.round(stayUsd * 100) / 100 : null,
        nightlyUsd: vs?.nightlyUsd != null && Number.isFinite(Number(vs.nightlyUsd)) ? Math.round(Number(vs.nightlyUsd) * 100) / 100 : (Number.isFinite(stayUsd) && stayUsd > 0 ? Math.round((stayUsd / nights) * 100) / 100 : null),
        tier: vs?.tier || null,
        source: vs?.source || null,
        priorLevel: vs?.priorLevel || null,
        currency: vs?.currency || 'USD',
        occupancyBasis: vs?.occupancyBasis || null,
        taxBasis: vs?.taxBasis || null,
        ...(vs?.evidenceAgeDays ? { evidenceAgeDays: vs.evidenceAgeDays } : {}),
        ...(Array.isArray(vs?.assumptions) && vs.assumptions.length ? { assumptions: vs.assumptions } : {})
      };
      hotelProvenance.push(prov);
      if (Number.isFinite(stayUsd) && stayUsd > 0 && vs?.currency === 'USD' &&
          vs.city === trip.cities[idx] && Number(vs.nights) === nights &&
          (!vs.checkIn || vs.checkIn === st.arrivalDate) && vs.source && vs.source !== 'regional-constant') {
        patchedHotels = true;
        const roundedStayUsd = Math.round(stayUsd);
        const perRoomNight = Math.round((roundedStayUsd / (nights * Math.max(1, party.rooms))) * 100) / 100;
        return {
          ...st,
          hotel: {
            ...(st.hotel || {}),
            estimatedStayUsd: roundedStayUsd,
            totalStayUsd: roundedStayUsd,
            estimatedNightlyUsd: perRoomNight,
            estimateSource: vs.source,
            v2HotelProvenance: prov,
            costEvidence: st.hotel?.costEvidence
              ? { ...st.hotel.costEvidence, nightlyPerRoomUsd: perRoomNight, totalStayUsd: roundedStayUsd, source: vs.source }
              : { nightlyPerRoomUsd: perRoomNight, totalStayUsd: roundedStayUsd, source: vs.source },
            pricingIntegrity: {
              ...(st.hotel?.pricingIntegrity || {}),
              nightlyPerRoomUsd: perRoomNight,
              partyStayTotalUsd: roundedStayUsd,
              source: vs.source
            }
          }
        };
      }
      return { ...st, hotel: { ...st.hotel, v2HotelProvenance: prov } };
    });
    tour = { ...tour, stops: nextStops };
    if (patchedHotels) {
      const flightsUsd = Math.round(Number(tour.totalFlightEstimateUsd ?? tour.totalTransportEstimateUsd) || 0);
      const hotelsUsd = Math.round(nextStops.reduce((s, st) => s + (Number(st?.hotel?.estimatedStayUsd) || 0), 0));
      const totalUsd = flightsUsd + hotelsUsd;
      const usableUsd = Number(tour.usableTripBudgetUsd) || 0;
      tour = attachTourPresentation({
        ...tour,
        stops: nextStops,
        totalHotelEstimateUsd: hotelsUsd,
        estimatedTotalUsd: totalUsd,
        amountLeftUsd: usableUsd ? usableUsd - totalUsd : tour.amountLeftUsd,
        usableBudgetRoomUsd: usableUsd ? usableUsd - totalUsd : tour.usableBudgetRoomUsd,
        affordabilityStatus: usableUsd > 0 && totalUsd <= usableUsd ? 'within-protected-budget' : 'over-protected-budget',
        passengerPricing: tour.passengerPricing
          ? { ...tour.passengerPricing, totalHotelEstimateUsd: hotelsUsd, estimatedTotalUsd: totalUsd }
          : tour.passengerPricing
      }, query);
    }
  }
  tour.selectionSource = 'planner-v2';
  tour.plannerV2 = { key: trip.key, utility: trip.utility, p10Usd: trip.p10Usd, p50Usd: trip.p50Usd, p90Usd: trip.p90Usd, planningUsd: trip.planningUsd,
    pWithinLimit: trip.pWithinLimit, rankingScore: trip.ranking?.score ?? null, foundBy: trip.foundBy || null, estimateOnly: true,
    nights: v2Stays.map(s => s.nights),
    ...(trip.feasibility ? { expectedLiveNights: trip.feasibility.nights, expectedOffsets: trip.feasibility.offsets } : {}),
    ...(hotelProvenance.length ? { hotelProvenance } : {}),
    // Every flight leg already priced at the calibrated live/plan ratio (PLANNER_V2_FLIGHT_CALIBRATION): the live-check
    // ordering must not add its own flight margin on top (verification-session projectedLive).
    flightsCalibrated: trip.legs.length > 0 && trip.legs.every(l => l.calibrated === true),
    // The planned prices as mapped, kept for analytics after the live check replaces the tour's own totals.
    planned: {
      totalUsd: Math.round(Number(tour.estimatedTotalUsd) || 0) || null,
      flightsUsd: Math.round(Number(tour.totalFlightEstimateUsd) || 0) || null,
      hotelsUsd: Math.round(Number(tour.totalHotelEstimateUsd) || 0) || null,
      p50Usd: Number.isFinite(Number(trip.p50Usd)) ? Math.round(Number(trip.p50Usd) * 100) / 100 : null,
      planningUsd: Number.isFinite(Number(trip.planningUsd)) ? Math.round(Number(trip.planningUsd) * 100) / 100 : null
    } };
  return { tour, reason: null };
}

module.exports = { toTour, stateFor };
