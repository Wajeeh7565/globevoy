'use strict';
// GV-REC-V2-V52: NUITEE_EARLY_STAYS and NUITEE_STAY_GRACE_MS apply to verified team searches only, unless
// NUITEE_RELIABILITY_SCOPE=all (an owner decision after the team experiment). Guests and members are unchanged by default.
// GV-V54: cohort===true is a verified account on NUITEE_V1_COHORT_SUBS (planner-v2/team-access.js), kept on V1.
function nuiteeReliabilityScoped(env,team,cohort){return String(env.NUITEE_RELIABILITY_SCOPE||'').trim().toLowerCase()==='all'||team===true||cohort===true;}
// GV-FLIGHT-650A / GV-FLOW-651A: backend source for the generated tour visualizer.
// Uses the existing route planner, then optionally enriches flight legs with cheap
// one-way date observations from Travelpayouts/Aviasales.

const priceIndexStore = require('../pricing/hotel-price-index/store');
const { getMultiCityTours } = require('../routing/multicity-routes');
const { selectBestUsableObservation, smartFlightDateSelection677BEnabled, SMART_FLIGHT_DATE_SELECTION_VERSION_677B, smartFlightQualityGuardrails677BR2Enabled, SMART_FLIGHT_QUALITY_GUARDRAIL_VERSION_677B_R2, smartRouteRelativeFlightQuality677BR3Enabled, SMART_FLIGHT_ROUTE_RELATIVE_QUALITY_VERSION_677B_R3 } = require('../../providers/flights/cheap-one-way-flights');
const { FLIGHT_PROVIDER_CONTRACT_VERSION_683C, fetchFlightDates683C, fetchFlightAcrossMonths683C, adapterSummary683C } = require('../../providers/flights/flight-provider-router-683c');
const { attachTourPresentation, currencyToUsdRate, normalizeCurrency } = require('../pricing/budget-presentation');
const { findBestGlobalTour, GLOBAL_FALLBACK_VERSION } = require('./global-generated-tour-fallback');
const { curateCandidateTours } = require('../routing/route-curator');
const { VERSION: AI_ROUTE_DIVERSITY_VERSION_687B, enabled: aiRouteDiversity687BEnabled, selectDiverseRoleCandidate: selectDiverseRoleCandidate687B } = require('../routing/route-diversity-687b');
const { enrichFlightLeg, enrichStay, summarizePriceProvenance } = require('../../providers/links/partner-links');
const { GUARD_VERSION, guardEnabled, maxStopsForTrip, normalizeAirportIntegrity, evaluateTour, guardCandidateTours, _internal: routeFeasibilityInternal } = require('../routing/route-feasibility');
const { GLOBAL_ROUTE_GRAPH_VERSION, globalRouteGraphEnabled, generateProviderDrivenGlobalRouteCandidates } = require('../routing/global-route-graph');
const { PRICING_INTEGRITY_VERSION, normalizeParty, providerFarePartyTotalUsd, priceTransportLeg, applyTravellerPricingToTour } = require('../pricing/traveller-pricing');
const { LIVE_PROVIDER_VERIFICATION_VERSION, enabled: liveProviderVerificationEnabled, verifyTourWithLiveProviders } = require('../live-fares/live-provider-verification');
const { verificationStage1Enabled, verificationBudget, budgetHardeningOn, torontoPolicy, fallbackTiersOn, availabilityFirstOn, projectedUse, rescueConfidence, confirmedFlightFloorMinor, liveStayCosts, createVerificationSession,
  DEFAULT_DEADLINE_MS,
  DEFAULT_MAX_SENDS } = require('../live-fares/verification-session');
const { VERSION_684A, applyPublicLiveFarePilot684A, status684A } = require('../live-fares/public-live-fare-pilot-684a');
const { preferSelectedExactFlights } = require('../live-fares/selected-flight-policy-005');
const { applyIgnavLiveFares, status: ignavLiveFareStatus } = require('../live-fares/ignav-live-fares');
const { applyNuiteeLiveStays, status: nuiteeLiveStaysStatus } = require('../live-fares/nuitee-live-stays');
const { VERSION_684B, discoverAffordableFlightTour684B, status684B } = require('../live-fares/affordable-flight-discovery-684b');
const { enabled: verifiedActivationEnabled, liveRecommendationEligible } = require('../../cities/registry/verified-city-activation');
const { ENTRY_ELIGIBILITY_VERSION, recommendationEligibility } = require('../eligibility/travel-entry-eligibility');
const { WHOLE_TRIP_ROUTE_OPTIMIZATION_VERSION_677C, enabled: wholeTripRouteOptimization677CEnabled, optimizeTourOrder: optimizeTourOrder677C, candidateAdjustment: wholeTripCandidateAdjustment677C } = require('../routing/whole-trip-route-optimizer');
const { DESTINATION_VALUE_PROXIMITY_VERSION_677D, enabled: destinationValueProximity677DEnabled, candidateAdjustment: destinationValueCandidateAdjustment677D, annotateTour: annotateDestinationValue677D } = require('../routing/destination-value-proximity');
const { getDestination } = require('../../../data/destination-meta');
const { WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2, candidateStartDates: candidateStartDates681BP2, evaluateCandidate: evaluateWholeTripDateCandidate681BP2, selectCandidate: selectWholeTripDateCandidate681BP2 } = require('../routing/whole-trip-date-optimizer-681b-p2');
const { STAY22_EVIDENCE_VERSION_682B, enabled: stay22EvidenceEnabled682B, productionApproved: stay22ProductionApproved682B, fetchStay22Evidence } = require('../../providers/stays/stay22/stay22-evidence-682b');
const { PROPERTY_IDENTITY_VERSION_682C, buildPropertyIdentity } = require('../../providers/stays/shared/property-identity-682c');
const { VERSION_683H, enabled683H: duffelP2Enabled683H, status683H: duffelP2Status683H, seedCandidateStarts683H, buildLiveProviderResults683H, applyResolvedAirports683H, liveSelectionFailClosedReason683JR1: classifyLiveSelectionFailClosed683JR1 } = require('../../providers/flights/duffel/duffel-p2-staging-683h');

const GENERATED_TOUR_VERSION = '2.18.3-gv-rec-684b-r3-strict-currency-budget-fit';
const FLEXIBLE_DATE_ENGINE_VERSION_681B_P1 = 'GV-TRUST-681B-P1';
const SMART_DURATION_VERSION_677A = 'GV-REC-677A';
const TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1 = 'GV-REC-677A-R1';
const SMART_FLIGHT_DATE_INTEGRITY_VERSION_677B_R1 = 'GV-REC-677B-R1';
const MAX_SCANNED_LEGS = 4;

function scannerEnabled() {
  return String(process.env.ENABLE_PROVIDER_CHEAP_DATE_SCANNER_650B || process.env.ENABLE_CHEAP_ONE_WAY_SCANNER_650A || '').trim().toLowerCase() === 'true';
}

function scanner650BEnabled() {
  return String(process.env.ENABLE_PROVIDER_CHEAP_DATE_SCANNER_650B || '').trim().toLowerCase() === 'true';
}


function automaticCheapDateTourBuilderEnabled() {
  const explicit = String(process.env.ENABLE_AUTOMATIC_CHEAP_DATE_TOUR_BUILDER_657B || process.env.ENABLE_CHEAP_ONE_WAY_TOUR_BUILDER_657B || '').trim().toLowerCase();
  if (explicit) return explicit === 'true';
  // GV-FLIGHT-657B makes the six-month scanner part of the automatic generated-tour flow.
  // If the six-month scanner is enabled, keep the automatic builder active by default.
  return String(process.env.ENABLE_CHEAP_ONE_WAY_MONTH_SCAN_657A || '').trim().toLowerCase() === 'true';
}

function generatedTourEnabled() {
  return String(process.env.ENABLE_GENERATED_TOUR_651A || '').trim().toLowerCase() === 'true';
}

function transportModeIntegrity677AR1Enabled() {
  return String(process.env.ENABLE_TRANSPORT_MODE_INTEGRITY_677A_R1 || '').trim().toLowerCase() === 'true';
}

function smartFlightDateIntegrity677BR1Enabled() {
  return String(process.env.ENABLE_ITINERARY_DATE_INTEGRITY_677B_R1 || '').trim().toLowerCase() === 'true';
}

function wholeTripDateOptimizer681BP2Enabled() {
  const explicit = String(process.env.ENABLE_WHOLE_TRIP_DATE_OPTIMIZER_681B_P2 || '').trim().toLowerCase();
  if (explicit) return explicit === 'true';
  // P2 is a conservative extension of P1: it only runs when the automatic flexible
  // builder and date-integrity protections are already active. Exact-date requests
  // remain outside this optimizer.
  return automaticCheapDateTourBuilderEnabled() && smartFlightDateIntegrity677BR1Enabled() && smartFlightDateSelection677BEnabled();
}


function stay22P2DatePricingEnabled682B() {
  const explicit = String(process.env.ENABLE_STAY22_P2_DATE_PRICING_682B || '').trim().toLowerCase();
  return explicit === 'true';
}

function stay22P2OptimizerEligible682B() {
  return stay22EvidenceEnabled682B()
    && stay22P2DatePricingEnabled682B()
    && stay22ProductionApproved682B()
    && Boolean(String(process.env.STAY22_API_KEY || '').trim());
}

function stay22P2MaxRequests682B() {
  const parsed = Number(process.env.GV_STAY22_P2_MAX_REQUESTS);
  const value = Number.isFinite(parsed) ? Math.round(parsed) : 60;
  return Math.max(2, Math.min(120, value));
}

function transportModeText677AR1(leg = {}) {
  return `${String(leg.mode || '').toLowerCase()} ${String(leg.transportType || '').toLowerCase()}`.trim();
}

function legHasFlightComponent677AR1(leg = {}) {
  const raw = transportModeText677AR1(leg);
  if (raw.includes('flight')) return true;
  return (Array.isArray(leg.segments) ? leg.segments : []).some((segment) => {
    const segmentMode = `${String(segment?.mode || '').toLowerCase()} ${String(segment?.transportType || '').toLowerCase()}`;
    return segmentMode.includes('flight');
  });
}

function legHasGroundComponent677AR1(leg = {}) {
  const raw = transportModeText677AR1(leg);
  if (/(ground|rail|bus|train|shuttle|transfer)/.test(raw)) return true;
  return (Array.isArray(leg.segments) ? leg.segments : []).some((segment) => {
    const segmentMode = `${String(segment?.mode || '').toLowerCase()} ${String(segment?.transportType || '').toLowerCase()}`;
    return /(ground|rail|bus|train|shuttle|transfer)/.test(segmentMode);
  });
}

function pureGroundLeg677AR1(leg = {}) {
  return legHasGroundComponent677AR1(leg) && !legHasFlightComponent677AR1(leg);
}

function endpointCountryCode677AR1(node = {}) {
  return String(node.countryCode || '').trim().toUpperCase();
}

function endpointAirportCode677AR1(node = {}) {
  const code = String(node.airportCode || node.code || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function normalizeTransportModeIntegrity677AR1(leg = {}) {
  if (!transportModeIntegrity677AR1Enabled()) return leg;
  const flightComponent = legHasFlightComponent677AR1(leg);
  const groundComponent = legHasGroundComponent677AR1(leg);
  const distanceKm = Number(leg.distanceKm || 0);
  const fromCountry = endpointCountryCode677AR1(leg.from || {});
  const toCountry = endpointCountryCode677AR1(leg.to || {});
  const airportCapable = Boolean(endpointAirportCode677AR1(leg.from || {}) && endpointAirportCode677AR1(leg.to || {}));

  if (flightComponent) {
    return {
      ...leg,
      transportModeIntegrity: {
        version: TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1,
        status: 'flight-component-preserved',
        repaired: false,
        flightComponent: true,
        groundComponent
      }
    };
  }

  const claimedGround = groundComponent;
  const impossibleByDistance = claimedGround && Number.isFinite(distanceKm) && distanceKm > 900;
  const implausibleCrossBorder = claimedGround && fromCountry && toCountry && fromCountry !== toCountry && Number.isFinite(distanceKm) && distanceKm > 700;
  if (claimedGround && airportCapable && (impossibleByDistance || implausibleCrossBorder)) {
    const amount = Number(leg.estimatedTransportUsd || leg.estimatedFlightUsd || leg.amountUsd || 0) || 0;
    return {
      ...leg,
      mode: 'flight',
      transportType: 'flight',
      estimatedTransportUsd: amount || leg.estimatedTransportUsd,
      estimatedFlightUsd: amount || leg.estimatedFlightUsd || leg.estimatedTransportUsd,
      estimateSource: 'transport-mode-integrity-flight-repair-677a-r1',
      operator: 'Estimated flight option',
      transportModeIntegrity: {
        version: TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1,
        status: 'repaired-impossible-ground-to-flight',
        repaired: true,
        previousMode: leg.mode || null,
        previousTransportType: leg.transportType || null,
        distanceKm: Number.isFinite(distanceKm) ? distanceKm : null,
        fromCountry: fromCountry || null,
        toCountry: toCountry || null
      }
    };
  }

  return {
    ...leg,
    transportModeIntegrity: {
      version: TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1,
      status: claimedGround ? 'ground-leg-preserved' : 'mode-preserved',
      repaired: false,
      flightComponent: false,
      groundComponent: claimedGround
    }
  };
}

function repairDateConstraints(query) {
  const modes = [query.dateMode, query.dates].map(value => String(value ?? '').trim().toLowerCase());
  const length = String(query.tripLength ?? '').trim().toLowerCase();
  const flags = [query.flexible, query.flexibleDates, query.adaptiveDuration]
    .map(value => String(value ?? '').trim().toLowerCase());
  const fixed = flags.some(flag => flag && flag !== 'true') || String(query.exactNights).trim().toLowerCase() === 'true' ||
    modes.includes('exact') || length === 'exact' ||
    [query.returnDate, query.endDate, query.toDate].some(Boolean) ||
    [query.totalNights, query.nights, query.tripNights, query.durationNights, length].some(value => Number(value) > 0);
  const departures = [query.departureDate, query.startDate, query.fromDate].filter(Boolean).map(safeIsoDate);
  return {
    allowed: !fixed && (flags.includes('true') || length === 'auto') &&
      departures.every(date => date && date === departures[0]),
    departure: departures[0]
  };
}

function explicitTripNights674A(query = {}) {
  const dateMode = String(query.dateMode || '').trim().toLowerCase();
  const tripLength = String(query.tripLength || '').trim().toLowerCase();
  const adaptive = String(query.adaptiveDuration || '').trim().toLowerCase() === 'true' || tripLength === 'auto';
  const raw = query.totalNights ?? query.nights ?? query.tripNights ?? query.durationNights;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  // Exact dates and an explicit trip-length choice always win. Older clients may
  // still send nights=5 with tripLength=auto; adaptive mode intentionally ignores it.
  if (dateMode === 'exact' || tripLength === 'exact' || !adaptive) return Math.max(4, Math.min(21, Math.round(parsed)));
  return null;
}

function resolveAdaptiveDuration674A(query = {}) {
  if (smartDurationFlightSelection677AEnabled() && query.__smartDurationDecision677A && typeof query.__smartDurationDecision677A === 'object') {
    const pinned = Number(query.__smartDurationDecision677A.nights);
    if (Number.isFinite(pinned) && pinned >= 4 && pinned <= 21) {
      return { ...query.__smartDurationDecision677A, version: SMART_DURATION_VERSION_677A, mode: 'adaptive', nights: Math.round(pinned), smartEnabled: true };
    }
  }
  const explicit = explicitTripNights674A(query);
  if (explicit) {
    return {
      version: 'GV-UX-674A',
      mode: String(query.dateMode || '').toLowerCase() === 'exact' ? 'exact-dates' : 'user-selected',
      nights: explicit,
      reason: 'The traveller selected the trip length or exact dates.'
    };
  }
  const party = normalizeParty(query);
  const currency = normalizeCurrency(query.currency || 'USD');
  const displayedBudget = Math.max(1, Number(query.budget || query.totalBudget || 0));
  const budgetUsd = query.budgetUsd !== undefined && String(query.budgetUsd).trim() !== ''
    ? Math.max(1, Number(query.budgetUsd))
    : displayedBudget * currencyToUsdRate(currency);
  const perTravellerUsd = budgetUsd / Math.max(1, party.travellers);
  let nights = 4;
  if (perTravellerUsd >= 700) nights = 6;
  if (perTravellerUsd >= 1100) nights = 8;
  if (perTravellerUsd >= 1700) nights = 10;
  if (perTravellerUsd >= 2400) nights = 12;
  // Keep very small total-group budgets conservative even when the party parser is incomplete.
  if (budgetUsd < 650) nights = 4;
  return {
    version: 'GV-UX-674A',
    mode: 'adaptive',
    nights,
    budgetUsd: Math.round(budgetUsd),
    perTravellerBudgetUsd: Math.round(perTravellerUsd),
    travellers: party.travellers,
    reason: 'Duration was selected from the total-group budget and traveller count, then route comfort checks limited the number of stops.'
  };
}


function smartDurationFlightSelection677AEnabled() {
  const raw = String(process.env.ENABLE_SMART_DURATION_FLIGHT_SELECTION_677A || '').trim().toLowerCase();
  return raw ? raw === 'true' : false;
}

function clamp677A(value, min, max) {
  const n = Number(value);
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : min));
}

function smartStopBounds677A(stop = {}, shortRegionalOverride = false) {
  const appliedMin = Number(stop.appliedNightMinimum || 0);
  const appliedMax = Number(stop.appliedNightMaximum || 0);
  const recommendedMin = Number(stop.recommendedMinNights || stop.minimumSuggestedNights || stop?.multiCitySuitability?.recommendedMinNights || 0);
  const recommendedMax = Number(stop.recommendedMaxNights || stop.maximumSuggestedNights || stop?.multiCitySuitability?.recommendedMaxNights || 0);
  const min = shortRegionalOverride && appliedMin > 0
    ? clamp677A(Math.round(appliedMin), 2, 6)
    : clamp677A(Math.round(recommendedMin || appliedMin || 2), 2, 6);
  const max = shortRegionalOverride && appliedMax > 0
    ? clamp677A(Math.round(appliedMax), min, 10)
    : clamp677A(Math.round(recommendedMax || appliedMax || Math.max(min, 6)), min, 12);
  return { min, max };
}

function routeTravelHours677A(tour = {}) {
  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  return legs.reduce((sum, leg) => {
    let distanceKm = Number(leg.distanceKm || 0);
    if ((!Number.isFinite(distanceKm) || distanceKm <= 0) && leg.from && leg.to && routeFeasibilityInternal?.haversineKm) {
      distanceKm = routeFeasibilityInternal.haversineKm(leg.from, leg.to);
    }
    const hours = routeFeasibilityInternal?.estimateLegTravelHours
      ? routeFeasibilityInternal.estimateLegTravelHours(leg, distanceKm || 0)
      : Math.max(1, (distanceKm || 0) / 750 + 3.5);
    return sum + (Number.isFinite(Number(hours)) ? Number(hours) : 0);
  }, 0);
}

function smartBudgetCapacity677A(tour = {}, query = {}) {
  const party = normalizeParty(query);
  const budgetUsdDirect = Number(tour.usableTripBudgetUsd || 0);
  const totalBudgetUsd = Number(tour.totalBudgetUsd || query.budgetUsd || 0)
    || Math.max(0, Number(query.budget || 0)) * currencyToUsdRate(normalizeCurrency(query.currency || 'USD'));
  const usableBudgetUsd = budgetUsdDirect > 0 ? budgetUsdDirect : totalBudgetUsd * 0.90;
  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  const transportUsd = Number(tour.totalTransportEstimateUsd || tour.totalFlightEstimateUsd || 0)
    || legs.reduce((sum, leg) => sum + Number(leg.estimatedTransportUsd || leg.estimatedFlightUsd || leg.amountUsd || 0), 0);
  const currentNights = Math.max(1, Number(tour.totalNights || 0)
    || (Array.isArray(tour.stops) ? tour.stops.reduce((sum, stop) => sum + Number(stop.nights || 0), 0) : 0));
  const hotelTotalUsd = Number(tour.totalHotelEstimateUsd || 0)
    || (Array.isArray(tour.stops) ? tour.stops.reduce((sum, stop) => sum + Number(stop?.hotel?.estimatedStayUsd || 0), 0) : 0);
  let nightlyTripCostUsd = hotelTotalUsd > 0 ? hotelTotalUsd / currentNights : 0;
  if (!(nightlyTripCostUsd > 0) && Array.isArray(tour.stops) && tour.stops.length) {
    const average = tour.stops.reduce((sum, stop) => sum + Number(stop?.hotel?.estimatedNightlyUsd || stop?.hotel?.averageNightlyUsd || 95), 0) / tour.stops.length;
    nightlyTripCostUsd = average * Math.max(1, party.rooms || 1);
  }
  if (!(nightlyTripCostUsd > 0)) nightlyTripCostUsd = 100 * Math.max(1, party.rooms || 1);
  // Leave a small operational cushion inside the already-protected trip budget so
  // smart duration does not spend every last planning dollar on extra hotel nights.
  const stayBudgetUsd = Math.max(0, (usableBudgetUsd - transportUsd) * 0.94);
  const maxAffordableNights = Math.max(0, Math.floor(stayBudgetUsd / nightlyTripCostUsd));
  return {
    totalBudgetUsd: Math.round(totalBudgetUsd),
    usableBudgetUsd: Math.round(usableBudgetUsd),
    transportUsd: Math.round(transportUsd),
    nightlyTripCostUsd: Math.round(nightlyTripCostUsd),
    maxAffordableNights
  };
}

function resolveSmartDuration677A(tour = {}, query = {}, baseDecision = {}) {
  if (!smartDurationFlightSelection677AEnabled() || baseDecision.mode !== 'adaptive') {
    return {
      ...baseDecision,
      smartEnabled: false,
      smartVersion: SMART_DURATION_VERSION_677A
    };
  }
  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  if (!stops.length) {
    return {
      ...baseDecision,
      smartEnabled: true,
      smartVersion: SMART_DURATION_VERSION_677A,
      reason: 'No route stops were available for route-specific duration refinement.'
    };
  }
  const shortRegionalOverride = tour?.budgetAdaptivePolicy?.shortRegionalNightOverride === true;
  const bounds = stops.map(stop => smartStopBounds677A(stop, shortRegionalOverride));
  const routeMinimumNights = bounds.reduce((sum, item) => sum + item.min, 0);
  const routeMaximumNights = bounds.reduce((sum, item) => sum + item.max, 0);
  const estimatedTravelHours = routeTravelHours677A(tour);
  let travelRecoveryNights = estimatedTravelHours >= 34 ? 2 : estimatedTravelHours >= 20 ? 1 : 0;
  if (stops.length === 1) travelRecoveryNights = Math.min(1, travelRecoveryNights);
  const comfortMinimumNights = Math.min(21, routeMinimumNights + travelRecoveryNights);
  const budget = smartBudgetCapacity677A(tour, query);
  const baseNights = clamp677A(Math.round(Number(baseDecision.nights || 6)), 4, 21);
  let desiredNights = Math.max(baseNights, comfortMinimumNights);
  desiredNights = Math.min(desiredNights, Math.max(routeMinimumNights, routeMaximumNights), 21);
  const affordabilityRisk = budget.maxAffordableNights > 0 && budget.maxAffordableNights < routeMinimumNights;
  if (!affordabilityRisk && budget.maxAffordableNights >= routeMinimumNights) {
    desiredNights = Math.min(desiredNights, Math.max(routeMinimumNights, budget.maxAffordableNights));
  }
  desiredNights = clamp677A(Math.round(desiredNights), 4, 21);
  return {
    version: SMART_DURATION_VERSION_677A,
    mode: 'adaptive',
    nights: desiredNights,
    baseBudgetNights: baseNights,
    routeMinimumNights,
    routeMaximumNights,
    travelRecoveryNights,
    estimatedTravelHours: Number(estimatedTravelHours.toFixed(1)),
    stopCount: stops.length,
    stopNightBounds: stops.map((stop, index) => ({
      city: stop.city || stop.displayCity || `Stop ${index + 1}`,
      minimum: bounds[index].min,
      maximum: bounds[index].max
    })),
    budgetCapacity: budget,
    affordabilityRisk,
    smartEnabled: true,
    smartVersion: SMART_DURATION_VERSION_677A,
    reason: affordabilityRisk
      ? `The route needs about ${routeMinimumNights} destination nights, but the current planning budget may not support that comfortably. Globevoy will prefer a simpler route rather than compressing the stays.`
      : `Duration combines the cities' useful minimum stays, about ${Math.round(estimatedTravelHours)} hours of route travel, the traveller count, and the protected trip budget.`
  };
}

function mvpValidationRepairs669bEnabled() {
  return String(process.env.ENABLE_MVP_VALIDATION_REPAIRS_669B || '').trim().toLowerCase() === 'true';
}

function budgetSafeRouteRecovery669cEnabled() {
  return String(process.env.ENABLE_BUDGET_SAFE_ROUTE_RECOVERY_669C || '').trim().toLowerCase() === 'true';
}

function exactDateFamilyOccupancy669dEnabled() {
  return String(process.env.ENABLE_EXACT_DATE_FAMILY_OCCUPANCY_669D || '').trim().toLowerCase() === 'true';
}

function mapFirstThreePicks670aEnabled() {
  return String(process.env.ENABLE_MAP_FIRST_THREE_PICKS_670A || '').trim().toLowerCase() === 'true';
}

const MAP_FIRST_PICK_ROLES_670A = Object.freeze(['lowest-cost', 'best-balance', 'most-memorable', 'something-different', 'hidden-gem']);

function normalizePickRole670a(value) {
  const raw = String(value || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (raw.includes('lowest') || raw === 'cost') return 'lowest-cost';
  if (raw.includes('memorable') || raw.includes('inspiring') || raw.includes('discover')) return 'most-memorable';
  if (raw.includes('different') || raw.includes('surprise') || raw.includes('wildcard')) return 'something-different';
  if (raw.includes('hidden') || raw.includes('gem') || raw.includes('under-the-radar')) return 'hidden-gem';
  if (raw.includes('balance') || raw.includes('recommended') || raw.includes('overall')) return 'best-balance';
  return MAP_FIRST_PICK_ROLES_670A.includes(raw) ? raw : '';
}

function requestedPickRole670a(query = {}) {
  if (!mapFirstThreePicks670aEnabled()) return '';
  return normalizePickRole670a(query.routeRole || query.tourRole || query.pickRole);
}

function tourRole670a(tour = {}) {
  return normalizePickRole670a(tour.tourRole || tour.tourRoleLabel || tour.recommendationLabel);
}

function routeKey670aR2(tour = {}) {
  const stops = Array.isArray(tour.stops) ? tour.stops : (Array.isArray(tour.cities) ? tour.cities : []);
  const key = stops.map(stop => String(stop?.cityId || stop?.id || stop?.airportCode || stop?.code || stop?.city || '').trim().toLowerCase()).filter(Boolean).join('>');
  return key || String(tour.routeId || tour.tourId || tour.id || tour.title || '').trim().toLowerCase();
}

function routeStopKeys680A(tour = {}) {
  const stops = Array.isArray(tour.stops) ? tour.stops : (Array.isArray(tour.cities) ? tour.cities : []);
  return new Set(stops.map(stop => String(stop?.cityId || stop?.id || stop?.airportCode || stop?.code || stop?.city || '').trim().toLowerCase()).filter(Boolean));
}

function routeOverlap680A(tour = {}, selectedTours = []) {
  const keys = routeStopKeys680A(tour);
  if (!keys.size || !selectedTours.length) return { count: 0, ratio: 0 };
  let largestCount = 0;
  let largestRatio = 0;
  for (const selected of selectedTours) {
    const selectedKeys = routeStopKeys680A(selected);
    const count = [...keys].filter(key => selectedKeys.has(key)).length;
    const ratio = count / Math.max(1, Math.min(keys.size, selectedKeys.size));
    if (count > largestCount) largestCount = count;
    if (ratio > largestRatio) largestRatio = ratio;
  }
  return { count: largestCount, ratio: largestRatio };
}

function normalizeTravelPace680BR1(query = {}) {
  const value = String(query.travelPace || '').trim().toLowerCase();
  if (value === 'relaxed') return 'relaxed';
  if (value === 'see more' || value === 'see-more' || value === 'faster') return 'see-more';
  return 'balanced';
}

function normalizeFlightPreference680BR1(query = {}) {
  const value = String(query.flightPreference || '').trim().toLowerCase();
  if (value.includes('nonstop')) return 'nonstop-preferred';
  if (value.includes('maximum one stop') || value.includes('max one stop')) return 'max-one-stop';
  if (value.includes('lowest fare') || value.includes('cheapest')) return 'lowest-fare';
  return 'best-overall';
}

function preferenceKeys680BR1(query = {}) {
  const raw = [];
  const priorities = String(query.priorities || '').split(',').map(v => v.trim()).filter(Boolean);
  raw.push(...priorities);
  if (query.interests) raw.push(String(query.interests));
  const keys = new Set();
  for (const value of raw) {
    const text = String(value).toLowerCase();
    if (text.includes('food') || text.includes('culture')) keys.add('food-culture');
    if (text.includes('beach')) keys.add('beach');
    if (text.includes('nature') || text.includes('outdoor')) keys.add('nature');
    if (text.includes('nightlife')) keys.add('nightlife');
    if (text.includes('wellness') || text.includes('relax')) keys.add('wellness');
    if (text.includes('family')) keys.add('family');
  }
  return [...keys];
}

function destinationPreferenceText680BR1(stop = {}) {
  const meta = getDestination(stop?.airportCode || stop?.code || stop?.cityId || stop?.city || stop?.displayCity) || {};
  return [stop?.city, stop?.country, stop?.theme, meta?.theme, meta?.region, meta?.seasonInsight, meta?.travelTime]
    .filter(Boolean).join(' ').toLowerCase();
}

function preferenceMatchAdjustment680BR1(tour = {}, query = {}) {
  const keys = preferenceKeys680BR1(query);
  if (!keys.length) return 0;
  const patterns = {
    'food-culture': /(food|culture|museum|heritage|historic|art|design|wine|culinary|city break|hub city)/,
    beach: /(beach|coast|island|resort|caribbean|seaside|shore)/,
    nature: /(nature|outdoor|mountain|safari|scenic|fjord|park|alpine|lake)/,
    nightlife: /(nightlife|party|entertainment|music|club)/,
    wellness: /(wellness|spa|relax|resort|retreat)/,
    family: /(family|theme park|beach|resort|zoo)/
  };
  const stops = Array.isArray(tour?.stops) ? tour.stops : [];
  let matches = 0;
  for (const key of keys) {
    const pattern = patterns[key];
    if (pattern && stops.some(stop => pattern.test(destinationPreferenceText680BR1(stop)))) matches += 1;
  }
  // Preferences are a soft ranking signal only. Budget, entry safety, provider quality,
  // route feasibility and destination-value rules stay authoritative.
  return matches * 55 - Math.max(0, keys.length - matches) * 8;
}

function observedTransfers680BR1(leg = {}) {
  const evidence = leg?.cheapestOneWay || leg?.providerDateEvidence || leg?.providerObservation || {};
  const direct = Number(evidence?.transfers);
  if (Number.isFinite(direct) && direct >= 0) return direct;
  const segments = Array.isArray(evidence?.segments) ? evidence.segments : (Array.isArray(leg?.segments) ? leg.segments : []);
  if (segments.length > 0) return Math.max(0, segments.filter(segment => String(segment?.mode || segment?.transportType || 'flight').toLowerCase().includes('flight')).length - 1);
  return null;
}

function flightPreferenceAdjustment680BR1(tour = {}, query = {}) {
  const preference = normalizeFlightPreference680BR1(query);
  if (preference === 'best-overall') return 0;
  if (preference === 'lowest-fare') {
    const total = totalEstimateUsdFromTour(tour, query);
    return Number.isFinite(total) ? -Math.min(60000, total * 60) : 0;
  }
  let known = 0;
  let penalty = 0;
  for (const leg of (Array.isArray(tour?.legs) ? tour.legs : [])) {
    if (!legHasFlightComponent677AR1(leg)) continue;
    const transfers = observedTransfers680BR1(leg);
    if (!Number.isFinite(transfers)) continue;
    known += 1;
    if (preference === 'nonstop-preferred') penalty += transfers * 18000;
    if (preference === 'max-one-stop' && transfers > 1) penalty += (transfers - 1) * 24000;
  }
  return known ? -penalty : 0;
}

function effectiveFlexibleMonth680BR1(requestedMonth, today = todayIsoUtc(), leadDays = 14) {
  const requested = /^\d{4}-\d{2}$/.test(String(requestedMonth || '').trim()) ? String(requestedMonth).trim() : null;
  const floorDate = addDaysIso(today, leadDays);
  const floorMonth = floorDate.slice(0, 7);
  if (!requested) return { requestedMonth: null, effectiveMonth: floorMonth, adjusted: false, minimumDate: floorDate };
  return { requestedMonth: requested, effectiveMonth: requested < floorMonth ? floorMonth : requested, adjusted: requested < floorMonth, minimumDate: floorDate };
}

function prepareFlexibleLeadTimeQuery680BR1(query = {}) {
  if (isExactDateRequest680B(query)) return { ...query, __leadTime680BR1: { adjusted: false, exactDatePreserved: true } };
  const leadDays = automaticMinimumLeadDays680B(query);
  const requestedMonth = query.preferredMonth || query.month || null;
  const month = effectiveFlexibleMonth680BR1(requestedMonth, todayIsoUtc(), leadDays);
  const next = { ...query, __leadTime680BR1: { ...month, leadDays, version: 'GV-QUALITY-680B-R1' } };
  if (month.adjusted) {
    next.preferredMonth = month.effectiveMonth;
    next.month = month.effectiveMonth;
  }
  return next;
}

function preferenceTheme680BR1(query = {}) {
  const keys = preferenceKeys680BR1(query);
  const preferred = keys[0] || '';
  return ({ 'food-culture': 'food', beach: 'beach', nature: 'nature', nightlife: 'nightlife', wellness: 'relaxation' })[preferred] || null;
}

function threePickBalanceScore670aR2(tour = {}, query = {}) {
  const total = totalEstimateUsdFromTour(tour, query);
  const ceiling = budgetCeilingUsd(tour, query);
  const utilisation = Number.isFinite(ceiling) && ceiling > 0 ? total / ceiling : 0.78;
  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  const countries = new Set(stops.map(countryKeyFromNode).filter(Boolean));
  const budgetFit = 1000 - Math.abs(0.80 - utilisation) * 1200;
  const destinationValueAdjustment = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(tour, query).adjustment : 0;
  const multiCityPreference = String(query.recommendationScope || '').toLowerCase().includes('multicity')
    ? (stops.length >= 2 ? 220 : -280)
    : 0;
  return budgetFit + countries.size * 90 + stops.length * 55 + Math.min(180, Number(tour.totalDistanceKm || 0) / 80) + destinationValueAdjustment + multiCityPreference + preferenceMatchAdjustment680BR1(tour, query);
}

function threePickMemorableScore670aR2(tour = {}, query = {}) {
  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  const originCountry = countryKeyFromNode(tour.origin);
  const countries = new Set(stops.map(countryKeyFromNode).filter(Boolean));
  const outsideOrigin = originCountry ? stops.filter(stop => countryKeyFromNode(stop) && countryKeyFromNode(stop) !== originCountry).length : 0;
  const hiddenGem = stops.reduce((sum, stop) => {
    const group = String(stop?.group || stop?.cityGroup || stop?.classification?.group || '').toLowerCase();
    const explicit = Number(stop?.hiddenGemStrength || stop?.hiddenGemScore || stop?.classification?.hiddenGemStrength || 0);
    return sum + (Number.isFinite(explicit) ? explicit : 0) + (group.includes('2') ? 45 : 0);
  }, 0);
  const destinationValueAdjustment = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(tour, query).adjustment : 0;
  return countries.size * 360 + outsideOrigin * 180 + stops.length * 90 + Math.min(360, Number(tour.totalDistanceKm || 0) / 35) + hiddenGem + destinationValueAdjustment + preferenceMatchAdjustment680BR1(tour, query);
}

function threePickRoleAssignments670aR2(tours = [], query = {}) {
  const raw = Array.isArray(tours) ? tours.filter(Boolean) : [];
  const byRoute = new Map();
  raw.forEach((tour, index) => {
    const key = routeKey670aR2(tour) || `candidate-${index}`;
    const prior = byRoute.get(key);
    if (!prior || (!tourRole670a(prior) && tourRole670a(tour))) byRoute.set(key, tour);
  });
  const list = Array.from(byRoute.values());
  const assignments = {};
  const used = new Set();
  const selectedTours = [];

  const available = () => list.filter(tour => !used.has(routeKey670aR2(tour)));
  const choose = role => {
    const pool = available();
    if (!pool.length) return null;
    if (role === 'lowest-cost') {
      return pool.slice().sort((a, b) => totalEstimateUsdFromTour(a, query) - totalEstimateUsdFromTour(b, query))[0] || null;
    }
    if (role === 'most-memorable') {
      return pool.slice().sort((a, b) => {
        const aOverlap = routeOverlap680A(a, selectedTours);
        const bOverlap = routeOverlap680A(b, selectedTours);
        const aScore = threePickMemorableScore670aR2(a, query) - aOverlap.ratio * 520 - aOverlap.count * 80 + (tourRole670a(a) === role ? 1 : 0);
        const bScore = threePickMemorableScore670aR2(b, query) - bOverlap.ratio * 520 - bOverlap.count * 80 + (tourRole670a(b) === role ? 1 : 0);
        return bScore - aScore;
      })[0] || null;
    }
    return pool.slice().sort((a, b) => {
      const aOverlap = routeOverlap680A(a, selectedTours);
      const bOverlap = routeOverlap680A(b, selectedTours);
      const aScore = threePickBalanceScore670aR2(a, query) - aOverlap.ratio * 300 - aOverlap.count * 45 + (tourRole670a(a) === role ? 1 : 0);
      const bScore = threePickBalanceScore670aR2(b, query) - bOverlap.ratio * 300 - bOverlap.count * 45 + (tourRole670a(b) === role ? 1 : 0);
      return bScore - aScore;
    })[0] || null;
  };

  // Recompute all labels from the final safe, priced pool. Explicit labels from
  // upstream planners are hints only; "Lowest cost" must always be the true minimum.
  for (const role of ['lowest-cost', 'best-balance', 'most-memorable']) {
    const candidate = choose(role);
    if (!candidate) continue;
    const overlap = routeOverlap680A(candidate, selectedTours);
    assignments[role] = {
      ...candidate,
      sourceTourRole670aR2: tourRole670a(candidate) || null,
      tourRole: role,
      tourRoleLabel: pickRoleLabel670a(role),
      recommendationLabel: pickRoleLabel670a(role),
      mapFirstRoleAssignment: {
        version: 'GV-UX-674A',
        role,
        derivedFromSafeCandidatePool: true,
        thresholdsRelaxed: false,
        recommendationDiversityVersion: 'GV-QUALITY-680A',
        maxStopOverlapWithEarlierPick: overlap.count,
        maxStopOverlapRatioWithEarlierPick: Number(overlap.ratio.toFixed(3))
      }
    };
    used.add(routeKey670aR2(candidate));
    selectedTours.push(candidate);
  }
  return assignments;
}

function roleScopedCandidatePool670a(tours = [], query = {}) {
  const list = Array.isArray(tours) ? tours.filter(Boolean) : [];
  const requested = requestedPickRole670a(query);
  if (!requested || !list.length) return list;
  const assignments = threePickRoleAssignments670aR2(list, query);
  return assignments[requested] ? [assignments[requested]] : [];
}

function pickRoleLabel670a(role) {
  if (role === 'lowest-cost') return 'Lowest cost';
  if (role === 'most-memorable') return 'Most memorable';
  if (role === 'something-different') return 'Something different';
  if (role === 'hidden-gem') return 'Hidden gem';
  return 'Best balance';
}

function decoratePickTour670a(tour = {}, query = {}) {
  const requested = requestedPickRole670a(query);
  if (!requested || !tour) return tour;
  const actual = tourRole670a(tour);
  return {
    ...tour,
    pickRole: requested,
    pickRoleLabel: pickRoleLabel670a(requested),
    pickRoleMatched: actual === requested,
    mapFirstThreePicks: {
      enabled: true,
      version: 'GV-UX-670A-R2',
      requestedRole: requested,
      actualRole: actual || null,
      roleMatched: actual === requested
    }
  };
}

function budgetRecoveryAttempt669c(query = {}) {
  const raw = Number(query.__budgetRecoveryAttempt669c || 0);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

function allTourStopsProductionActive(tour = {}) {
  if (!mvpValidationRepairs669bEnabled() || !verifiedActivationEnabled()) return true;
  const stops = Array.isArray(tour.stops) ? tour.stops : (Array.isArray(tour.cities) ? tour.cities : []);
  return stops.length > 0 && stops.every(stop => liveRecommendationEligible(stop));
}

function safeMonth(value) {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + 1, 1);
  return d.toISOString().slice(0, 7);
}

function defaultScanStartMonth(value) {
  const explicit = String(value || '').trim();
  if (/^\d{4}-\d{2}$/.test(explicit)) return explicit;
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function cheapDateScanMonths(query = {}) {
  const raw = Number(query.flightScanMonths || query.scanMonths || process.env.GV_FLIGHT_657A_SCAN_MONTHS || 6);
  return Math.max(1, Math.min(Number.isFinite(raw) ? Math.round(raw) : 6, 6));
}


function isoDateFromMonth(month, offsetDays) {
  const safe = safeMonth(month);
  const d = new Date(`${safe}-01T12:00:00Z`);
  d.setUTCDate(8 + Number(offsetDays || 0));
  return d.toISOString().slice(0, 10);
}


function todayIsoUtc() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

function automaticMinimumLeadDays680B(query = {}) {
  const raw = Number(query.minimumLeadDays || query.automaticLeadDays || process.env.GV_AUTOMATIC_MIN_LEAD_DAYS || 14);
  return Math.max(7, Math.min(Number.isFinite(raw) ? Math.round(raw) : 14, 60));
}

function isExactDateRequest680B(query = {}) {
  return String(query.dateMode || '').trim().toLowerCase() === 'exact'
    || String(query.flexible ?? '').trim().toLowerCase() === 'false';
}

function safeIsoDate(value) {
  const s = String(value || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function monthFromIsoDate(value) {
  const s = safeIsoDate(value);
  return s ? s.slice(0, 7) : defaultScanStartMonth();
}

function addDaysIso(value, days) {
  const s = safeIsoDate(value) || todayIsoUtc();
  const d = new Date(`${s}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

function daysBetweenIso(start, end) {
  const a = safeIsoDate(start);
  const b = safeIsoDate(end);
  if (!a || !b) return null;
  const diff = (Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000;
  return Number.isFinite(diff) ? Math.round(diff) : null;
}

function exactDateWindow669d(query = {}) {
  if (!exactDateFamilyOccupancy669dEnabled()) return null;
  const mode = String(query.dateMode || query.dates || '').trim().toLowerCase();
  const flexible = String(query.flexible ?? '').trim().toLowerCase();
  const departureDate = safeIsoDate(query.departureDate || query.startDate || query.fromDate);
  const returnDate = safeIsoDate(query.returnDate || query.endDate || query.toDate);
  const explicitExact = mode === 'exact' || flexible === 'false';
  const nights = daysBetweenIso(departureDate, returnDate);
  if (!explicitExact || !departureDate || !returnDate || !Number.isFinite(nights) || nights < 1) return null;
  return { departureDate, returnDate, nights };
}

function allocateExactNights669d(stops = [], totalNights = 0) {
  const count = Array.isArray(stops) ? stops.length : 0;
  const total = Math.max(0, Math.round(Number(totalNights || 0)));
  if (!count || total < count) return null;
  const minimum = total >= count * 2 ? 2 : 1;
  const requested = stops.map((stop) => Math.max(minimum, Math.round(Number(stop?.nights || stop?.minimumSuggestedNights || minimum))));
  if (requested.reduce((sum, value) => sum + value, 0) === total) return requested;

  const allocations = Array(count).fill(minimum);
  let remaining = total - minimum * count;
  const weights = requested.map((value) => Math.max(0, value - minimum));
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  if (remaining > 0 && weightTotal > 0) {
    const fractions = weights.map((weight, index) => {
      const exact = remaining * weight / weightTotal;
      const whole = Math.floor(exact);
      allocations[index] += whole;
      return { index, fraction: exact - whole };
    });
    remaining = total - allocations.reduce((sum, value) => sum + value, 0);
    fractions.sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let index = 0; index < remaining; index += 1) allocations[fractions[index % fractions.length].index] += 1;
  } else {
    for (let index = 0; index < remaining; index += 1) allocations[index % count] += 1;
  }
  return allocations;
}

function stripStaleExactDateEvidence669d(leg = {}, targetDate) {
  const target = safeIsoDate(targetDate);
  const next = { ...leg };
  const evidenceDate = safeIsoDate((leg.cheapestOneWay || leg.providerDateEvidence || {}).departureDate);
  if (evidenceDate && target && evidenceDate !== target) {
    delete next.cheapestOneWay;
    delete next.providerDateEvidence;
    delete next.providerObservation;
    delete next.liveFareVerified;
    delete next.providerVerification;
    delete next.booking;
    delete next.bookingUrl;
    delete next.providerUrl;
    next.airline = null;
  }
  return next;
}

function applyExactDateWindow669d(tour = {}, query = {}) {
  const window = exactDateWindow669d(query);
  if (!window) return tour;
  const sourceStops = Array.isArray(tour.stops) ? tour.stops : [];
  const sourceLegs = Array.isArray(tour.legs) ? tour.legs : [];
  if (!sourceStops.length || sourceLegs.length < sourceStops.length + 1) return tour;
  const allocations = allocateExactNights669d(sourceStops, window.nights);
  if (!allocations) return tour;

  const stops = sourceStops.map((stop) => ({ ...stop }));
  const legs = sourceLegs.map((leg) => ({ ...leg }));
  let current = window.departureDate;
  for (let index = 0; index < stops.length; index += 1) {
    const nights = allocations[index];
    const preparedLeg = stripStaleExactDateEvidence669d(legs[index], current);
    legs[index] = {
      ...preparedLeg,
      departureDate: current,
      dateLabel: current,
      dateSource: 'user-requested-exact-date-669d',
      automaticTourDate: {
        departureDate: current,
        source: 'user-requested-exact-date-669d',
        providerBacked: false,
        exactDateRequested: true
      }
    };
    const departure = addDaysIso(current, nights);
    stops[index] = {
      ...stops[index],
      nights,
      arrivalDate: current,
      departureDate: departure,
      dateSource: 'user-requested-exact-date-669d'
    };
    current = departure;
  }
  const finalIndex = stops.length;
  const finalDate = window.returnDate;
  const finalLeg = stripStaleExactDateEvidence669d(legs[finalIndex], finalDate);
  legs[finalIndex] = {
    ...finalLeg,
    departureDate: finalDate,
    dateLabel: finalDate,
    dateSource: 'user-requested-exact-date-669d',
    automaticTourDate: {
      departureDate: finalDate,
      source: 'user-requested-exact-date-669d',
      providerBacked: false,
      exactDateRequested: true
    }
  };

  return {
    ...tour,
    legs,
    stops,
    totalNights: window.nights,
    requestedExactDateWindow: {
      version: 'GV-PROD-669D',
      departureDate: window.departureDate,
      returnDate: window.returnDate,
      nights: window.nights,
      preserved: true,
      providerEvidenceStillRequiredForExactFare: true
    }
  };
}

function exactObservationForDate669d(result = {}, targetDate) {
  const target = safeIsoDate(targetDate);
  if (!target) return null;
  return (Array.isArray(result?.observations) ? result.observations : []).find((row) => safeIsoDate(row?.departureDate) === target) || null;
}

function providerDateOptionsForExactDate669d(result = {}, targetDate) {
  const exact = exactObservationForDate669d(result, targetDate);
  return exact ? providerDateOptions({ ...(result || {}), observations: [exact] }) : [];
}

function maxIsoDate(a, b) {
  const aa = safeIsoDate(a);
  const bb = safeIsoDate(b);
  if (!aa) return bb;
  if (!bb) return aa;
  return aa >= bb ? aa : bb;
}

function initialAutomaticStartDate(query = {}) {
  const explicit = safeIsoDate(query.departureDate || query.startDate || query.fromDate);
  if (explicit && isExactDateRequest680B(query)) return explicit;
  const minimumAutomaticDate = addDaysIso(todayIsoUtc(), automaticMinimumLeadDays680B(query));
  if (explicit && String(query.preserveDates || '').trim().toLowerCase() === 'true') {
    return maxIsoDate(explicit, minimumAutomaticDate);
  }
  const month = defaultScanStartMonth(query.month || query.preferredMonth);
  return maxIsoDate(`${month}-01`, minimumAutomaticDate);
}

function stopNightsForLeg(stops, legIndex) {
  const stop = Array.isArray(stops) ? stops[legIndex] : null;
  const nights = Number(stop?.nights || stop?.minimumSuggestedNights || 0);
  if (Number.isFinite(nights) && nights > 0) return Math.max(1, Math.round(nights));
  return 2;
}

function filterObservationsFromDate(result, minDate) {
  const min = safeIsoDate(minDate);
  const rows = Array.isArray(result?.observations) ? result.observations : [];
  if (!min) return rows;
  return rows.filter((row) => safeIsoDate(row?.departureDate) && safeIsoDate(row.departureDate) >= min);
}

function selectionContext677B(tour, query = {}, targetDate = null, legIndex = 0, leg = {}) {
  const ceiling = budgetCeilingUsd(tour || {}, query);
  const total = totalEstimateUsdFromTour(tour || {}, query);
  const distanceKm = Number(leg?.distanceKm || 0);
  return {
    targetDate: safeIsoDate(targetDate) || null,
    maxDateShiftDays: automaticLegWindowDays(query, legIndex),
    budgetPressure: Number.isFinite(ceiling) && ceiling > 0 ? Math.max(0, Math.min(1.25, total / ceiling)) : 0,
    distanceKm: Number.isFinite(distanceKm) && distanceKm > 0 ? distanceKm : null,
    pickRole: requestedPickRole670a(query) || tourRole670a(tour) || null
  };
}

function selectObservationFromDate(result, minDate, query = {}, context = {}, legIndex = 0) {
  const filtered = smartFlightDateSelection677BEnabled()
    ? filterObservationsWithinDateWindow(result, minDate, query, legIndex)
    : filterObservationsFromDate(result, minDate);
  return selectBestUsableObservation(filtered, { ...context, targetDate: minDate, maxDateShiftDays: automaticLegWindowDays(query, legIndex) }) || filtered[0] || null;
}

function providerDateOptionsFromDate(result, minDate, query = {}, legIndex = 0) {
  const observations = smartFlightDateSelection677BEnabled()
    ? filterObservationsWithinDateWindow(result, minDate, query, legIndex)
    : filterObservationsFromDate(result, minDate);
  return providerDateOptions({ ...(result || {}), observations });
}


// GV-FLIGHT-658C: city-night date alignment.
// The automatic builder may scan up to six months to find the first useful
// departure, but after the tour starts each next leg must align to the
// planned nights in the current city. A cheap provider observation that is
// days later than the itinerary cadence is rejected so a 6-night / 3-stop
// tour remains a real 6-night tour.
function automaticFirstLegWindowDays681BP1(query = {}) {
  const queryValue = query.firstLegFlexibleWindowDays ?? query.flexibleDateWindowDays;
  const envValue = process.env.GV_TRUST_681B_FIRST_LEG_WINDOW_DAYS;
  const raw = queryValue !== undefined && queryValue !== null && String(queryValue).trim() !== ''
    ? Number(queryValue)
    : (String(envValue || '').trim() !== '' ? Number(envValue) : 14);
  return Math.max(3, Math.min(Number.isFinite(raw) ? Math.round(raw) : 14, 30));
}

function automaticLegWindowDays(query = {}, legIndex = null) {
  const normalizedLegIndex = Number.isInteger(Number(legIndex)) ? Number(legIndex) : null;
  // GV-TRUST-681B-P1: the initial flexible departure can search beyond the old
  // three-day window. Downstream legs remain locked to the established city-night
  // cadence until date-specific stay inventory is available for route-wide repricing.
  if (smartFlightDateIntegrity677BR1Enabled() && normalizedLegIndex !== null) {
    if (normalizedLegIndex > 0) return 0;
    if (smartFlightDateSelection677BEnabled()) return automaticFirstLegWindowDays681BP1(query);
  }
  const explicitQuery = query.legDateAlignmentDays !== undefined && query.legDateAlignmentDays !== null && String(query.legDateAlignmentDays).trim() !== '';
  const explicitEnv = String(process.env.GV_FLIGHT_658C_LEG_ALIGNMENT_DAYS || '').trim() !== '';
  const raw = explicitQuery ? Number(query.legDateAlignmentDays) : (explicitEnv ? Number(process.env.GV_FLIGHT_658C_LEG_ALIGNMENT_DAYS) : (smartFlightDateSelection677BEnabled() ? 3 : 0));
  return Math.max(0, Math.min(Number.isFinite(raw) ? Math.round(raw) : 0, 3));
}

function maxAllowedDepartureDate(minDate, query = {}, legIndex = null) {
  const min = safeIsoDate(minDate);
  if (!min) return null;
  return addDaysIso(min, automaticLegWindowDays(query, legIndex));
}

function filterObservationsWithinDateWindow(result, minDate, query = {}, legIndex = null) {
  const min = safeIsoDate(minDate);
  const max = maxAllowedDepartureDate(minDate, query, legIndex);
  const rows = Array.isArray(result?.observations) ? result.observations : [];
  return rows.filter((row) => {
    const d = safeIsoDate(row?.departureDate);
    if (!d) return false;
    if (min && d < min) return false;
    if (max && d > max) return false;
    return true;
  });
}

function selectObservationWithinDateWindow(result, minDate, query = {}, context = {}, legIndex = null) {
  const filtered = filterObservationsWithinDateWindow(result, minDate, query, legIndex);
  return selectBestUsableObservation(filtered, { ...context, targetDate: minDate, maxDateShiftDays: automaticLegWindowDays(query, legIndex) }) || filtered[0] || null;
}

function providerDateOptionsWithinDateWindow(result, minDate, query = {}, legIndex = null) {
  return providerDateOptions({ ...(result || {}), observations: filterObservationsWithinDateWindow(result, minDate, query, legIndex) });
}

function automaticAlignedLegDate(leg, minDate, query = {}, legIndex = 0) {
  const min = safeIsoDate(minDate);
  const existing = safeIsoDate(leg?.departureDate || leg?.dateLabel);
  if (!min) return existing;
  if (!existing) return min;
  if (legIndex === 0) return existing >= min ? existing : min;
  const max = maxAllowedDepartureDate(min, query, legIndex);
  if (existing >= min && (!max || existing <= max)) return existing;
  return min;
}


function synchronizeStopsWithLegDates(stops, legs) {
  const nextStops = (Array.isArray(stops) ? stops : []).map((stop) => ({ ...stop }));
  for (let index = 0; index < nextStops.length; index += 1) {
    const inboundLeg = Array.isArray(legs) ? legs[index] : null;
    const arrival = officialArrivalDateForLeg(inboundLeg || {});
    if (!arrival) continue;
    const nights = stopNightsForLeg(nextStops, index);
    nextStops[index].arrivalDate = arrival;
    nextStops[index].departureDate = addDaysIso(arrival, nights);
    nextStops[index].dateSource = inboundLeg?.liveFareVerified ? 'provider-cheap-one-way-date' : (inboundLeg?.dateSource || 'automatic-planning-date');
  }
  return nextStops;
}

function providerEvidenceForLeg(leg = {}) {
  return leg.cheapestOneWay || leg.providerDateEvidence || {};
}

function providerFareAppliedForLeg(leg = {}) {
  const evidence = providerEvidenceForLeg(leg);
  if (evidence.appliedToEstimate === false) return false;
  return !!(leg.liveFareVerified || evidence.providerBacked);
}

function officialDepartureDateForLeg(leg = {}, fallbackDate = null) {
  const evidence = providerEvidenceForLeg(leg);
  const automatic = leg.automaticTourDate || {};
  if (providerFareAppliedForLeg(leg)) {
    return safeIsoDate(evidence.departureDate)
      || safeIsoDate(leg.departureDate)
      || safeIsoDate(leg.dateLabel)
      || safeIsoDate(fallbackDate);
  }
  return safeIsoDate(automatic.departureDate)
    || safeIsoDate(leg.departureDate)
    || safeIsoDate(leg.dateLabel)
    || safeIsoDate(fallbackDate);
}

function officialArrivalDateForLeg(leg = {}) {
  // Hotel check-in follows destination-local arrival, not the previous day's
  // takeoff. Never move the following priced leg to hide a shorter stay.
  const evidence = providerEvidenceForLeg(leg);
  return (providerFareAppliedForLeg(leg) ? safeIsoDate(evidence.arrivalDate || leg.arrivalDate) : null)
    || officialDepartureDateForLeg(leg);
}

function itineraryDateConsistency(stops = [], legs = []) {
  const issues = [];
  const safeStops = Array.isArray(stops) ? stops : [];
  const safeLegs = Array.isArray(legs) ? legs : [];
  for (let index = 0; index < safeStops.length; index += 1) {
    const legDate = officialArrivalDateForLeg(safeLegs[index]);
    const arrival = safeIsoDate(safeStops[index]?.arrivalDate);
    const departure = safeIsoDate(safeStops[index]?.departureDate);
    const expectedDeparture = arrival ? addDaysIso(arrival, stopNightsForLeg(safeStops, index)) : null;
    if (legDate && arrival && legDate !== arrival) issues.push({ code: 'arrival-leg-mismatch', stopIndex: index, legDate, arrival });
    if (expectedDeparture && departure && expectedDeparture !== departure) issues.push({ code: 'stay-night-mismatch', stopIndex: index, expectedDeparture, departure });
    const nextLegDate = officialDepartureDateForLeg(safeLegs[index + 1]);
    if (departure && nextLegDate && departure !== nextLegDate) issues.push({ code: 'next-leg-mismatch', stopIndex: index, departure, nextLegDate });
  }
  return { consistent: issues.length === 0, issues };
}

function airlineForLeg(leg, index) {
  if (!legHasFlightComponent677AR1(leg)) return null;
  if (!providerFareAppliedForLeg(leg)) return null;
  const evidence = providerEvidenceForLeg(leg);
  return evidence.airline || leg?.airline || null;
}

function hotelFallbackForStop(stop, index) {
  const city = stop?.city || 'City';
  const sourceHotel = stop?.hotel || {};
  const baseRating = [8.6, 8.3, 8.8, 8.1][index % 4];
  const reviews = [1240, 862, 1740, 640][index % 4];
  return {
    ...sourceHotel,
    name: sourceHotel.name || sourceHotel.hotelName || `${city} central value stay`,
    hotelName: sourceHotel.hotelName || sourceHotel.name || null,
    provider: sourceHotel.provider || sourceHotel.source || 'Agoda',
    source: sourceHotel.source || sourceHotel.estimateSource || 'planning-estimate',
    rating: Number(sourceHotel.rating || sourceHotel.reviewScore || baseRating),
    reviews: Number(sourceHotel.reviews || sourceHotel.reviewCount || reviews),
    reviewSummary: sourceHotel.reviewSummary || 'Guest review estimate pending partner confirmation.',
    bookingUrl: sourceHotel.bookingUrl || sourceHotel.providerUrl || sourceHotel.hotelUrl || sourceHotel.url || null,
    providerUrl: sourceHotel.providerUrl || sourceHotel.bookingUrl || sourceHotel.hotelUrl || sourceHotel.url || null,
    hotelUrl: sourceHotel.hotelUrl || sourceHotel.bookingUrl || sourceHotel.providerUrl || sourceHotel.url || null,
    agodaCityId: sourceHotel.agodaCityId || stop?.agodaCityId || null,
    sampleSize: Number(sourceHotel.sampleSize || 0),
    estimatedStayUsd: Number(sourceHotel.estimatedStayUsd || sourceHotel.totalStayUsd || 0),
    totalStayUsd: Number(sourceHotel.totalStayUsd || sourceHotel.estimatedStayUsd || 0),
    estimatedNightlyUsd: Number(sourceHotel.estimatedNightlyUsd || sourceHotel.averageNightlyUsd || 0),
    averageNightlyUsd: Number(sourceHotel.averageNightlyUsd || sourceHotel.estimatedNightlyUsd || 0)
  };
}

function enrichStopsForPresentation(stops, query) {
  const month = safeMonth(query.month || query.preferredMonth);
  return (Array.isArray(stops) ? stops : []).map((stop, index) => ({
    ...stop,
    arrivalDate: stop.arrivalDate || isoDateFromMonth(month, index * 2),
    departureDate: stop.departureDate || isoDateFromMonth(month, index * 2 + Math.max(1, Number(stop.nights || 2))),
    hotel: hotelFallbackForStop(stop, index)
  }));
}

function enrichLegsForPresentation(legs, query, stops = []) {
  const month = safeMonth(query.month || query.preferredMonth);
  // Only synthesize missing planning dates. Fixed/provider-observed dates retain
  // precedence and still fail the unchanged consistency guard if incompatible.
  let nextPlanningDate = isoDateFromMonth(month, 0);
  return (Array.isArray(legs) ? legs : []).map((leg, index) => {
    const explicitFlight = legHasFlightComponent677AR1(leg);
    const legacyFlightEstimate = !transportModeText677AR1(leg) && !legHasGroundComponent677AR1(leg) && Number(leg.estimatedFlightUsd) > 0;
    const isFlight = explicitFlight || legacyFlightEstimate;
    // GV-DATE-666B: rejected provider evidence is evidence only. It must never
    // overwrite the official route date shown on cards, calendars, or links.
    const departureDate = officialDepartureDateForLeg(leg, nextPlanningDate);
    if (index < stops.length) nextPlanningDate = addDaysIso(departureDate, stopNightsForLeg(stops, index));
    const verifiedAirline = isFlight ? airlineForLeg(leg, index) : null;
    return {
      ...leg,
      ...(legacyFlightEstimate ? { mode: 'flight', transportType: 'flight' } : {}),
      departureDate,
      dateLabel: departureDate,
      airline: verifiedAirline,
      operator: isFlight ? (verifiedAirline || (providerFareAppliedForLeg(leg) ? 'Flight partner option' : 'Estimated flight option')) : (leg.operator || 'Rail or bus partner options'),
      bookingStatus: providerFareAppliedForLeg(leg) ? 'provider-cache-observed' : 'partner-confirmation-required',
      providerVerificationRequired: true
    };
  });
}

function legCode(node) {
  const code = String(node?.airportCode || node?.code || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function displayCurrency(query) {
  return normalizeCurrency(query.currency || 'CAD');
}

function convertProviderPriceToUsd(price, currency) {
  return Number(price || 0) * currencyToUsdRate(currency);
}


function primaryAirportForDisplay(node = {}) {
  const city = String(node.city || node.displayCity || '').trim().toLowerCase();
  const code = String(node.code || '').trim().toUpperCase();
  const airportCode = String(node.airportCode || '').trim().toUpperCase();
  const airports = Array.isArray(node.airportCodes) ? node.airportCodes.map(item => String(item || '').toUpperCase()) : [];
  if ((city === 'montreal' || city === 'montréal' || code === 'YMQ') && (airportCode === 'YUL' || airports.includes('YUL') || code === 'YMQ')) return 'YUL';
  if ((city === 'new york' || city === 'new york city' || code === 'NYC') && (airportCode === 'JFK' || airports.includes('JFK') || code === 'NYC')) return 'JFK';
  if ((city === 'london' || code === 'LON') && (airportCode === 'LHR' || airports.includes('LHR') || code === 'LON')) return 'LHR';
  if ((city === 'paris' || code === 'PAR') && (airportCode === 'CDG' || airports.includes('CDG') || code === 'PAR' || airportCode === 'BVA')) return airportCode === 'ORY' ? 'ORY' : 'CDG';
  return airportCode || code || null;
}

function canonicalizeOriginForDisplay(origin = {}) {
  const primary = primaryAirportForDisplay(origin);
  if (!primary) return origin;
  return { ...origin, code: primary, airportCode: primary, displayCode: primary };
}

function canonicalizeLegEndpoint(node = {}) {
  const primary = primaryAirportForDisplay(node);
  if (!primary) return node;
  return { ...node, code: primary, airportCode: primary, displayCode: primary };
}

function canonicalizeLegsForDisplay(legs = []) {
  return (Array.isArray(legs) ? legs : []).map(leg => ({
    ...leg,
    from: canonicalizeLegEndpoint(leg.from || {}),
    to: canonicalizeLegEndpoint(leg.to || {})
  }));
}

function routeCitiesFromStops(stops) {
  return (Array.isArray(stops) ? stops : []).map((stop) => ({
    id: stop.cityId || stop.id || null,
    city: stop.city,
    country: stop.country || '',
    airportCode: (Array.isArray(stop.airportCodes) && stop.airportCodes[0]) || stop.code || null,
    code: stop.code || (Array.isArray(stop.airportCodes) && stop.airportCodes[0]) || null,
    latitude: stop.latitude,
    longitude: stop.longitude,
    lat: stop.latitude,
    lng: stop.longitude,
    nights: stop.nights,
    hotel: stop.hotel || null,
    gatewayAirport: stop.gatewayAirport || null,
    gatewayAirportCode: stop.gatewayAirport?.airportCode || null,
    localAirportCode: stop.localAirportCode || null,
    destinationAccess: stop.destinationAccess || null,
    destinationAccessEstimateUsd: Number(stop.destinationAccessEstimateUsd || stop?.destinationAccess?.roundTripPartyUsd || 0),
    image: stop.img || stop.image || ''
  }));
}

function buildVisualizerTour(tour, query = {}, enrichment = {}) {
  const displayBudget = tour.displayBudget || {};
  const currency = displayCurrency(query);
  const displayOrigin = canonicalizeOriginForDisplay(tour.origin || {});
  const integrityLegs = canonicalizeLegsForDisplay(Array.isArray(tour.legs) ? tour.legs : []).map(normalizeTransportModeIntegrity677AR1);
  const presentationLegs = enrichLegsForPresentation(integrityLegs, query, Array.isArray(tour.stops) ? tour.stops : []);
  const dateAlignedStops = synchronizeStopsWithLegDates(Array.isArray(tour.stops) ? tour.stops : [], presentationLegs);
  const presentationStops = enrichStopsForPresentation(dateAlignedStops, query);
  const stops = presentationStops.map(stop => enrichStay(stop, query));
  const cities = routeCitiesFromStops(stops);
  const stays = stops.map((stop, index) => ({
    id: stop.cityId || stop.id || cities[index]?.id || null,
    city: stop.city || cities[index]?.city,
    country: stop.country || cities[index]?.country || '',
    nights: Number(stop.nights || cities[index]?.nights || 0),
    dateLabel: stop.arrivalDate && stop.departureDate ? `${stop.arrivalDate} to ${stop.departureDate}` : 'Flexible timing',
    hotel: stop.hotel || cities[index]?.hotel || null,
    gatewayAirport: stop.gatewayAirport || cities[index]?.gatewayAirport || null,
    destinationAccess: stop.destinationAccess || cities[index]?.destinationAccess || null,
    destinationAccessEstimateUsd: Number(stop.destinationAccessEstimateUsd || cities[index]?.destinationAccessEstimateUsd || 0),
    selectionReason: stop.selectionReason || stop.reason || null
  }));
  const title = tour.title || cities.map((city) => city.city).filter(Boolean).join(' + ') || 'Generated tour';
  const simpleFallback = tour.simpleRouteFallback || null;
  const explanation = Array.isArray(tour.routeExplanation)
    ? tour.routeExplanation.join(' ')
    : (tour.recommendationExplanation || tour.whyCitiesWork || 'Generated from your origin, budget and route evidence.');
  const backendLegs = presentationLegs.map(leg => enrichFlightLeg(leg, query));
  const priceProvenance = {
    ...summarizePriceProvenance(backendLegs, stops),
    liveProviderVerification: tour.liveProviderVerification || enrichment.liveProviderVerification || null
  };
  const dateConsistency = itineraryDateConsistency(stops, backendLegs);
  const scanStartMonth = safeMonth(enrichment?.summary?.month || query.month || query.preferredMonth || defaultScanStartMonth());
  const canonicalDepartureDate = officialDepartureDateForLeg(backendLegs[0]);
  const canonicalReturnDate = officialDepartureDateForLeg(backendLegs[backendLegs.length - 1]);

  return {
    ...tour,
    routeId: tour.tourId || tour.routeId || `generated-${Date.now()}`,
    title,
    cities,
    stays,
    origin: displayOrigin,
    backendLegs,
    recommendationLabel: simpleFallback ? 'Budget-fit simple route' : (tour.tourRoleLabel || tour.recommendationLabel || 'Generated route'),
    recommendationExplanation: explanation,
    whyCitiesWork: explanation,
    generatedTour: {
      enabled: true,
      version: GENERATED_TOUR_VERSION,
      output: 'final-tour-package-visualizer',
      userInputs: ['origin', 'budget', 'passengers'],
      hidesRawFlightSearchFromUser: true,
      partnerLinks: 'prefilled-flight-comparison-and-agoda-stay-links',
      exactDateWindow: exactDateWindow669d(query)
    },
    priceProvenance,
    itineraryDatePlan: {
      version: 'GV-DATE-666B',
      canonicalDepartureDate,
      canonicalReturnDate,
      scanStartMonth,
      scanMonths: cheapDateScanMonths(query),
      consistent: dateConsistency.consistent,
      issues: dateConsistency.issues
    },
    simpleRouteFallback: simpleFallback,
    cheapFlightScanner: enrichment.summary || {
      enabled: scannerEnabled(),
      scannedLegCount: 0,
      liveProviderCallsMade: 0,
      source: scannerEnabled() ? 'not-run' : 'feature-disabled'
    },
    budget: {
      total: { amount: Number(displayBudget.totalBudget || query.budget || 0), currency },
      personalReserve: { amount: Number(displayBudget.reserveAmount || 0), currency },
      personalExpenseReserve: { amount: Number(displayBudget.reserveAmount || 0), currency },
      usableCoreBudget: { amount: Number(displayBudget.usableTripBudget || 0), currency },
      flightRange: {
        minimum: Number(tour?.canonicalPricing?.transportDisplayTotal ?? displayBudget.flightEstimate ?? 0),
        midpoint: Number(tour?.canonicalPricing?.transportDisplayTotal ?? displayBudget.flightEstimate ?? 0),
        maximum: Number(tour?.canonicalPricing?.transportDisplayTotal ?? displayBudget.flightEstimate ?? 0),
        currency
      },
      accommodation: { amount: Number(tour?.canonicalPricing?.stayDisplayTotal ?? displayBudget.accommodationEstimate ?? 0), currency },
      intercity: { amount: 0, currency },
      estimatedCoreTotal: { amount: Number(tour?.canonicalPricing?.canonicalDisplayTotal ?? displayBudget.tripEstimate ?? 0), currency },
      remainingCoreRoom: { amount: Number(displayBudget.amountLeft || 0), currency }
    }
  };
}

function priceTourForParty(tour, query = {}) {
  return attachTourPresentation(applyTravellerPricingToTour(tour, query), query);
}

function transportUsdForLeg(leg) {
  return Number(leg?.estimatedTransportUsd || leg?.estimatedFlightUsd || leg?.amountUsd || 0);
}

function hotelTotalUsdForStops(stops) {
  return (Array.isArray(stops) ? stops : []).reduce((sum, stop) => {
    const direct = Number(stop?.hotel?.estimatedStayUsd || 0);
    if (direct) return sum + direct;
    return sum + Number(stop?.hotel?.estimatedNightlyUsd || 0) * Number(stop?.nights || 0);
  }, 0);
}


function stopHotelEstimateUsd682B(stop = {}) {
  const direct = Number(stop?.hotel?.estimatedStayUsd || stop?.hotel?.totalStayUsd || 0);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const nightly = Number(stop?.hotel?.estimatedNightlyUsd || stop?.hotel?.averageNightlyUsd || 0);
  const nights = Number(stop?.nights || 0);
  return Number.isFinite(nightly) && Number.isFinite(nights) && nightly > 0 && nights > 0 ? nightly * nights : 0;
}

function selectedHotelName682B(stop = {}) {
  const identity = buildPropertyIdentity(stop?.hotel || {}, { city: stop.city || stop?.destination?.city, country: stop.country || stop?.destination?.country });
  return identity.safeForTargetedProviderSearch ? identity.canonicalName : null;
}

function selectedHotelIdentity682C(stop = {}) {
  return buildPropertyIdentity(stop?.hotel || {}, { city: stop.city || stop?.destination?.city, country: stop.country || stop?.destination?.country });
}

async function stay22HotelPricingForCandidate682B({ candidate, stops = [], query = {}, currency } = {}) {
  const schedule = Array.isArray(candidate?.schedule) ? candidate.schedule : [];
  const party = normalizeParty(query);
  const evidence = [];
  let totalUsd = 0;
  let exactMatchedStayCount = 0;
  let requiredStayCount = 0;
  let attemptedRequestCount = 0;

  for (let index = 0; index < stops.length; index += 1) {
    const stop = stops[index] || {};
    const estimateUsd = stopHotelEstimateUsd682B(stop);
    const checkIn = schedule[index] || null;
    const checkOut = schedule[index + 1] || null;
    const targetIdentity = selectedHotelIdentity682C(stop);
    const targetProperty = targetIdentity.safeForTargetedProviderSearch ? targetIdentity.canonicalName : null;
    const city = stop.city || stop?.destination?.city || null;
    const country = stop.country || stop?.destination?.country || null;
    requiredStayCount += 1;

    if (!checkIn || !checkOut || !city || !targetIdentity.safeForTargetedProviderSearch) {
      totalUsd += estimateUsd;
      evidence.push({ index, city, checkIn, checkOut, targetProperty, applied: false, reason: !targetProperty ? 'missing-selected-property' : 'selected-property-not-specific-enough', estimateUsd: Math.round(estimateUsd) });
      continue;
    }

    attemptedRequestCount += 1;
    let result;
    try {
      result = await fetchStay22Evidence({
        address: [city, country].filter(Boolean).join(', '),
        city,
        country,
        checkIn,
        checkOut,
        adults: party.adults,
        children: party.children,
        rooms: party.rooms,
        currency,
        targetProperty,
        targetIdentity
      });
    } catch (error) {
      result = { status: 'provider-error', productionEligible: false, error: error.message };
    }
    const match = result?.exactPropertyMatch || null;
    const canApply = Boolean(
      result?.productionEligible === true
      && result?.exactStayDates === true
      && match
      && Number(match.totalUsd || 0) > 0
      && result?.propertyMatchDecision?.matched === true
      && Number(result?.propertyMatchDecision?.score || 0) >= Number(result?.matchThreshold || 0.9)
    );
    if (canApply) {
      const rateUsd = Number(match.totalUsd);
      totalUsd += rateUsd;
      exactMatchedStayCount += 1;
      evidence.push({
        index, city, checkIn, checkOut, targetProperty, applied: true,
        rateProvider: 'Stay22', supplier: match.supplier || null,
        propertyName: match.propertyName || null, totalUsd: Number(rateUsd.toFixed(2)),
        originalEstimateUsd: Math.round(estimateUsd), propertyMatchScore: Number(result?.propertyMatchDecision?.score || 0),
        propertyMatchBasis: result?.propertyMatchDecision?.basis || null, propertyIdentityVersion: PROPERTY_IDENTITY_VERSION_682C,
        observedAt: match.observedAt || result.observedAt || null,
        sourceClass: result.sourceClass || 'LIVE_ACCOMMODATION_QUOTE_CANDIDATE'
      });
    } else {
      totalUsd += estimateUsd;
      evidence.push({
        index, city, checkIn, checkOut, targetProperty, applied: false,
        reason: result?.status || 'no-confident-same-property-rate', estimateUsd: Math.round(estimateUsd),
        cityBenchmarkAvailable: Boolean(result?.cityBenchmark), productionEligible: result?.productionEligible === true
      });
    }
  }

  return {
    totalUsd,
    exactMatchedStayCount,
    requiredStayCount,
    attemptedRequestCount,
    evidence,
    basis: exactMatchedStayCount > 0
      ? 'stay22-same-property-exact-stay-rates-plus-unmatched-planning-estimates'
      : 'existing-planning-estimates-not-date-specific'
  };
}

function totalEstimateUsdForState(tour, legsOverride, query = {}) {
  const legs = Array.isArray(legsOverride) ? legsOverride : (Array.isArray(tour?.legs) ? tour.legs : []);
  const stops = enrichStopsForPresentation(Array.isArray(tour?.stops) ? tour.stops : [], query);
  const transport = legs.reduce((sum, leg) => sum + transportUsdForLeg(leg), 0);
  const originAccess = Number(tour?.originAccessEstimateUsd || tour?.passengerPricing?.originAccessEstimateUsd || 0);
  const hotels = hotelTotalUsdForStops(stops) || Number(tour?.totalHotelEstimateUsd || 0);
  const total = Math.round(transport + originAccess + hotels);
  return total || Number(tour?.estimatedTotalUsd || 0);
}

function recomputeTourTotals(tour, query) {
  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  const stops = enrichStopsForPresentation(Array.isArray(tour.stops) ? tour.stops : [], query);
  return priceTourForParty({ ...tour, legs, stops }, query);
}


function totalEstimateUsdFromTour(tour, query = {}) {
  return totalEstimateUsdForState(tour, null, query);
}

function budgetCeilingUsd(tour, query = {}) {
  const direct = Number(tour?.totalBudgetUsd || query.budgetUsd || 0);
  if (Number.isFinite(direct) && direct > 0) return direct + Math.max(5, direct * 0.005);
  const amount = Number(query.budget || 0);
  if (!Number.isFinite(amount) || amount <= 0) return Infinity;
  const rate = currencyToUsdRate(displayCurrency(query));
  const usd = amount * rate;
  return usd + Math.max(5, usd * 0.005);
}

function isOverUserBudget(tour, query = {}) {
  return totalEstimateUsdFromTour(tour, query) > budgetCeilingUsd(tour, query);
}

// GV-REC-684B-R3: final public budget-fit decisions must agree with the
// traveller's entered/displayed currency. The older generic planning guard adds
// a small USD tolerance so planning candidates are not discarded on rounding
// noise. That tolerance is useful during planning but is not allowed to make a
// visibly over-budget live-priced route (for example C$1,505 against C$1,500)
// claim that it fits. Prefer the entered display budget when present so the
// backend decision and UI-visible whole-currency total use the same unit/rounding.
function strictBudgetFit684BR3(tour, query = {}) {
  const totalUsd = Number(totalEstimateUsdFromTour(tour, query) || 0);
  const currency = normalizeCurrency(displayCurrency(query));
  const rateToUsd = currencyToUsdRate(currency);
  const rawEnteredBudget = Number(query.budget ?? query.totalBudget ?? 0);
  if (Number.isFinite(rawEnteredBudget) && rawEnteredBudget > 0) {
    const totalDisplay = Math.round(totalUsd / Math.max(0.000001, rateToUsd));
    const budgetDisplay = Math.round(rawEnteredBudget);
    return {
      version: 'GV-REC-684B-R3',
      source: 'entered-display-budget',
      currency,
      totalUsd,
      budgetUsd: rawEnteredBudget * rateToUsd,
      totalDisplay,
      budgetDisplay,
      overBudget: totalDisplay > budgetDisplay
    };
  }
  const explicitBudgetUsd = Number(query.budgetUsd || 0);
  const tourBudgetUsd = Number(tour?.totalBudgetUsd || 0);
  const budgetUsd = Number.isFinite(explicitBudgetUsd) && explicitBudgetUsd > 0
    ? explicitBudgetUsd
    : (Number.isFinite(tourBudgetUsd) && tourBudgetUsd > 0 ? tourBudgetUsd : Infinity);
  return {
    version: 'GV-REC-684B-R3',
    source: Number.isFinite(explicitBudgetUsd) && explicitBudgetUsd > 0 ? 'explicit-budget-usd' : 'tour-budget-usd',
    currency: 'USD',
    totalUsd,
    budgetUsd,
    totalDisplay: Math.round(totalUsd),
    budgetDisplay: Number.isFinite(budgetUsd) ? Math.round(budgetUsd) : null,
    overBudget: Number.isFinite(budgetUsd) ? totalUsd > budgetUsd : false
  };
}

function isOverUserBudgetStrict684BR3(tour, query = {}) {
  return strictBudgetFit684BR3(tour, query).overBudget === true;
}

function rolePriorityForFinalTour(role) {
  const text = String(role || '').toLowerCase();
  if (text.includes('most-memorable')) return 360;
  if (text.includes('best-balance')) return 345;
  if (text.includes('lowest-cost')) return 285;
  return 300;
}

function countryKeyFromNode(node) {
  return String(node?.country || node?.countryName || node?.countryCode || '').trim().toLowerCase();
}

function automaticTourCandidateScore(tour, query = {}) {
  const stops = Array.isArray(tour?.stops) ? tour.stops : [];
  const originCountry = countryKeyFromNode(tour?.origin);
  const stopCountries = new Set(stops.map(countryKeyFromNode).filter(Boolean));
  const outsideOrigin = originCountry ? stops.filter(stop => countryKeyFromNode(stop) && countryKeyFromNode(stop) !== originCountry).length : 0;
  const total = totalEstimateUsdFromTour(tour, query);
  const ceiling = budgetCeilingUsd(tour, query);
  const utilisation = Number.isFinite(ceiling) && ceiling > 0 ? total / ceiling : 0.75;
  const budgetFit = Math.max(0, 120 - Math.abs(0.78 - utilisation) * 140);
  const stopCountScore = Math.min(120, stops.length * 32);
  const countryScore = Math.min(180, stopCountries.size * 45 + outsideOrigin * 36);
  const distanceScore = Math.min(120, Math.max(0, Number(tour?.totalDistanceKm || 0) / 55));
  const allSameCountryPenalty = outsideOrigin === 0 && ceiling > 900 ? 130 : 0;
  const lowVarietyPenalty = stops.length >= 2 && stopCountries.size <= 1 && ceiling > 1100 ? 80 : 0;
  const multiCityPreference = String(query.recommendationScope || '').toLowerCase().includes('multicity')
    ? (stops.length >= 2 ? 220 : -280)
    : 0;
  return rolePriorityForFinalTour(tour?.tourRole || tour?.recommendationLabel)
    + budgetFit
    + stopCountScore
    + countryScore
    + distanceScore
    + multiCityPreference
    + preferenceMatchAdjustment680BR1(tour, query)
    - allSameCountryPenalty
    - lowVarietyPenalty
    - Math.max(0, utilisation - 0.95) * 120;
}

function affordableFlightDiscoveryCandidateScore684B(tour = {}, query = {}) {
  const requested = requestedPickRole670a(query);
  const destinationValueAdjustment = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(tour, query).adjustment : 0;
  if (requested === 'most-memorable') return threePickMemorableScore670aR2(tour, query) + destinationValueAdjustment;
  if (requested === 'best-balance') return threePickBalanceScore670aR2(tour, query) + destinationValueAdjustment;
  return automaticTourCandidateScore(tour, query) + destinationValueAdjustment;
}

function selectBudgetSafeTour(tours = [], query = {}) {
  const list = Array.isArray(tours) ? tours.filter(Boolean) : [];
  if (!list.length) return null;
  const feasible = list.filter(tour => !isOverUserBudget(tour, query));
  if (!feasible.length) return null;
  const requestedRole = String(query.routeRole || query.tourRole || '').trim().toLowerCase();
  if (requestedRole) {
    const requested = feasible.filter(t => String(t.tourRole || '').toLowerCase().includes(requestedRole));
    if (requested.length) {
      return requested.slice().sort((a, b) => automaticTourCandidateScore(b, query) - automaticTourCandidateScore(a, query)
        || totalEstimateUsdFromTour(a, query) - totalEstimateUsdFromTour(b, query))[0];
    }
  }
  // GV-FLIGHT-657C: the public generated-tour page should feel like one useful
  // automatic tour, not merely the closest/cheapest route. Preserve budget safety,
  // then gently prefer routes with more memorable role, more stops, and more
  // country/region variety when the budget can support it.
  return feasible.slice().sort((a, b) => {
    const aWhole = wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(a, query).adjustment : 0;
    const bWhole = wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(b, query).adjustment : 0;
    const aDestinationValue = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(a, query).adjustment : 0;
    const bDestinationValue = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(b, query).adjustment : 0;
    const score = (automaticTourCandidateScore(b, query) + bWhole + bDestinationValue) - (automaticTourCandidateScore(a, query) + aWhole + aDestinationValue);
    if (score) return score;
    return totalEstimateUsdFromTour(a, query) - totalEstimateUsdFromTour(b, query);
  })[0] || null;
}

function canApplyProviderPrice({ tour, query, currentLeg, providerUsd, legs }) {
  const currentTransport = transportUsdForLeg(currentLeg);
  const providerPartyUsd = providerFarePartyTotalUsd(providerUsd, query);
  const currentTotal = totalEstimateUsdForState(tour, legs, query);
  const nextTotal = currentTotal - currentTransport + providerPartyUsd;
  return {
    providerPerPassengerUsd: Math.round(Number(providerUsd || 0)),
    providerPartyUsd,
    nextTotalUsd: Math.round(nextTotal),
    currentTotalUsd: Math.round(currentTotal),
    ceilingUsd: Math.round(budgetCeilingUsd(tour, query)),
    apply: nextTotal <= budgetCeilingUsd(tour, query)
  };
}


function providerDateOptions(result) {
  const rows = Array.isArray(result?.observations) ? result.observations : [];
  return rows.slice(0, 12).map((row) => ({
    departureDate: row.departureDate,
    departureTime: row.departureTime || null,
    arrivalTime: row.arrivalTime || null,
    price: row.price,
    currency: row.currency,
    airline: row.airline || null,
    transfers: row.transfers,
    durationMinutes: row.durationMinutes,
    durationLabel: row.durationLabel || null,
    timingQuality: row.timingQuality,
    timingLabel: row.timingLabel || null,
    smartFlightDateSelectionVersion: row.smartFlightDateSelectionVersion || null,
    smartFlightScore: Number.isFinite(Number(row.smartFlightScore)) ? Number(row.smartFlightScore) : null,
    dateShiftDays: Number.isFinite(Number(row.dateShiftDays)) ? Number(row.dateShiftDays) : null,
    usefulTimeWarnings: Array.isArray(row.usefulTimeWarnings) ? row.usefulTimeWarnings : [],
    bookingLink: row.bookingLink || null,
    source: row.source || 'travelpayouts-provider-cache'
  }));
}


function monthsCoveringDateRange681BP2(startDate, endDate) {
  const start = safeIsoDate(startDate);
  const end = safeIsoDate(endDate);
  if (!start || !end || end < start) return [];
  const startMonth = new Date(`${start.slice(0, 7)}-01T12:00:00Z`);
  const endMonth = end.slice(0, 7);
  const out = [];
  for (let i = 0; i < 3; i += 1) {
    const key = startMonth.toISOString().slice(0, 7);
    out.push(key);
    if (key === endMonth) break;
    startMonth.setUTCMonth(startMonth.getUTCMonth() + 1);
  }
  return out;
}

function mergeMonthlyProviderResults681BP2(results = [], metadata = {}) {
  const byDate = new Map();
  let supported = false;
  let cacheHitCount = 0;
  let providerContract = null;
  let endpointUsed = null;
  const months = [];
  for (const item of results) {
    const result = item?.result || item || {};
    const month = item?.month || result.month || null;
    if (month) months.push(month);
    if (result.supported) supported = true;
    if (result.cacheHit) cacheHitCount += 1;
    if (!providerContract && result.providerContract) providerContract = result.providerContract;
    if (!endpointUsed && result.endpointUsed) endpointUsed = result.endpointUsed;
    for (const row of (Array.isArray(result.observations) ? result.observations : [])) {
      const d = safeIsoDate(row?.departureDate);
      if (!d || Number(row?.price) <= 0) continue;
      const current = byDate.get(d);
      if (!current || Number(row.price) < Number(current.price)) byDate.set(d, row);
    }
  }
  const observations = [...byDate.values()].sort((a, b) => String(a.departureDate).localeCompare(String(b.departureDate)) || Number(a.price) - Number(b.price));
  return {
    supported: supported && observations.length > 0,
    reason: observations.length ? null : 'no-exact-date-observations-in-p2-window',
    origin: metadata.origin || null,
    destination: metadata.destination || null,
    currency: metadata.currency || null,
    observations,
    endpointUsed: endpointUsed || 'provider-neutral-month-window-681b-p2',
    providerContract,
    fetchedAt: observations[0]?.providerFetchedAt || null,
    cacheHit: cacheHitCount === results.length && results.length > 0,
    months: months.length,
    scannedMonths: months.map(month => ({ month })),
    p2WindowMonths: months
  };
}

async function buildWholeTripDatePlan681BP2({ tour, legs = [], stops = [], query = {}, currency } = {}) {
  const disabled = !wholeTripDateOptimizer681BP2Enabled()
    || isExactDateRequest680B(query)
    || !automaticCheapDateTourBuilderEnabled()
    || !Array.isArray(legs)
    || legs.length < 2
    || !legHasFlightComponent677AR1(legs[0]);
  if (disabled) return null;

  const minimumDate = initialAutomaticStartDate(query);
  const maximumShiftDays = automaticFirstLegWindowDays681BP1(query);
  const latestStartDate = addDaysIso(minimumDate, maximumShiftDays);
  const totalStayNights = (Array.isArray(stops) ? stops : []).reduce((sum, stop) => sum + stopNightsForLeg([stop], 0), 0);
  const latestRequiredDate = addDaysIso(latestStartDate, totalStayNights);
  const months = monthsCoveringDateRange681BP2(minimumDate, latestRequiredDate);
  if (!months.length) return null;

  const requestCache = new Map();
  let providerFetchRequests = 0;
  const providerResults = [];
  for (let index = 0; index < legs.length; index += 1) {
    const leg = legs[index];
    if (pureGroundLeg677AR1(leg) || !legHasFlightComponent677AR1(leg)) {
      providerResults[index] = { supported: false, reason: 'non-flight-leg', observations: [] };
      continue;
    }
    const origin = legCode(leg.from);
    const destination = legCode(leg.to);
    if (!origin || !destination) {
      providerResults[index] = { supported: false, reason: 'missing-provider-airport-code', observations: [] };
      continue;
    }
    const monthly = [];
    for (const month of months) {
      const key = `${origin}:${destination}:${currency}:${month}`;
      let promise = requestCache.get(key);
      if (!promise) {
        providerFetchRequests += 1;
        promise = fetchFlightDates683C({ origin, destination, currency, month, limit: 31 });
        requestCache.set(key, promise);
      }
      monthly.push({ month, result: await promise });
    }
    const merged = mergeMonthlyProviderResults681BP2(monthly, { origin, destination, currency });
    merged.observations = merged.observations.map((row) => selectBestUsableObservation([row], {
      ...selectionContext677B(tour, query, row.departureDate, index, leg),
      targetDate: row.departureDate,
      maxDateShiftDays: 0
    }) || row);
    providerResults[index] = merged;
  }

  const starts = candidateStartDates681BP2({
    firstLegResult: providerResults[0] || {},
    minimumDate,
    maximumShiftDays
  });
  const seededStarts683H = duffelP2Enabled683H(process.env, query)
    ? seedCandidateStarts683H(starts, minimumDate, maximumShiftDays, duffelP2Status683H(process.env, query).candidateCap)
    : starts;
  if (!starts.length && !duffelP2Enabled683H(process.env, query)) {
    return {
      applied: false,
      providerResults,
      selected: null,
      summary: {
        enabled: true,
        version: WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2,
        applied: false,
        reason: 'no-provider-backed-first-leg-candidates',
        minimumDate,
        maximumShiftDays,
        providerFetchRequests,
        candidateCount: 0,
        completeCandidateCount: 0,
        fullyPricedCandidateCount: 0,
        incompleteCandidateCount: 0,
        missingFlightObservationCount: 0,
        missingFlightObservationDiagnostics: [],
        budgetFitCandidateCount: 0,
        truthfulnessRepairVersion: 'GV-TRUST-681B-P2-R2',
        hotelPricingBasis: 'existing-planning-estimates-not-date-specific',
        flightPricingBasis: providerResults[0]?.providerContract?.provider?.evidenceClass === 'LIVE_PROVIDER' ? 'live-exact-date-provider-observations' : 'cached-exact-date-provider-observations',
        flightProviderContract: adapterSummary683C()
      }
    };
  }

  const party = normalizeParty(query);
  const hotelEstimateUsd = hotelTotalUsdForStops(stops) || Number(tour?.totalHotelEstimateUsd || 0);
  const originAccessEstimateUsd = Number(tour?.originAccessEstimateUsd || tour?.passengerPricing?.originAccessEstimateUsd || 0);
  const destinationAccessEstimateUsd = (Array.isArray(stops) ? stops : []).reduce((sum, stop) => sum + Number(stop?.destinationAccessEstimateUsd || stop?.destinationAccess?.roundTripPartyUsd || 0), 0);

  let activeProviderResults681BP2 = providerResults;
  let activeStarts681BP2 = starts;
  let duffelP2Staging683H = {
    version: VERSION_683H,
    attempted: false,
    appliedToP2Ranking: false,
    status: duffelP2Status683H(process.env, query),
    reason: duffelP2Enabled683H(process.env, query) ? 'not-attempted' : '683h-normal-flow-disabled'
  };

  // 683H is an explicit staging-only promotion gate. The legacy provider still
  // discovers the flexible candidate dates, then Duffel must independently
  // provide live exact-date evidence for every flight leg in at least two full
  // schedules before it is allowed to replace the P2 ranking evidence.
  if (duffelP2Enabled683H(process.env, query)) {
    const live683H = await buildLiveProviderResults683H({
      candidateStarts: seededStarts683H,
      baselineFirstLegResult: providerResults[0] || {},
      legs,
      stops,
      query,
      displayCurrency: currency
    });
    duffelP2Staging683H = {
      version: VERSION_683H,
      attempted: true,
      appliedToP2Ranking: Boolean(live683H?.supported),
      reason: live683H?.reason || null,
      status: duffelP2Status683H(process.env, query),
      candidateStarts: live683H?.candidateStarts || [],
      completeLiveScheduleCount: Number(live683H?.completeScheduleCount || 0),
      providerRequests: Number(live683H?.state?.requests || 0),
      exactRequests: Number(live683H?.state?.exactRequests || 0),
      metroRequests: Number(live683H?.state?.metroRequests || 0),
      fxFailures: Number(live683H?.state?.fxFailures || 0),
      providerAbortEvents: Number(live683H?.state?.providerAbortEvents || 0),
      providerAbortReason: live683H?.state?.abortReason || null,
      requestBudgetPlan: live683H?.requestBudgetPlan || null,
      latencyOptimization683M: live683H?.latency683M || null,
      rateLimitRecovery683MR3: live683H?.latency683M?.rateLimitRecovery683MR3 || null,
      proactiveQuotaScheduling683MR3: live683H?.latency683M?.proactiveQuotaScheduling683MR3 || null,
      quotaReservationScheduling683MR4: live683H?.latency683M?.quotaReservationScheduling683MR4 || null,
      quotaAwareFailClosed683MR3: live683H?.state?.proactiveQuotaFailClosed683MR3 === true,
      quotaAwareFailClosedReason683MR3: live683H?.state?.proactiveQuotaFailClosedReason683MR3 || null,
      providerConcurrencyPeak683M: Number(live683H?.state?.providerConcurrencyPeak683M || 0),
      deduplicatedRequests683M: Number(live683H?.state?.deduplicatedRequests683M || 0),
      candidateDiagnostics: Array.isArray(live683H?.candidateDiagnostics) ? live683H.candidateDiagnostics : []
    };
    if (live683H?.supported) {
      activeProviderResults681BP2 = live683H.providerResults;
      activeStarts681BP2 = live683H.candidateStarts;
    }
  }

  const convertForActiveP2681B = (price, observedCurrency, observation) => {
    if (duffelP2Staging683H.appliedToP2Ranking && Number(observation?.rankingPriceUsd) > 0) return Number(observation.rankingPriceUsd);
    return convertProviderPriceToUsd(price, observedCurrency || currency);
  };

  let candidates = activeStarts681BP2.map(startDate => evaluateWholeTripDateCandidate681BP2({
    startDate,
    stops,
    legs,
    providerResults: activeProviderResults681BP2,
    isFlightLeg: legHasFlightComponent677AR1,
    isGroundLeg: pureGroundLeg677AR1,
    convertProviderPriceToUsd: convertForActiveP2681B,
    flightFareUnits: party.flightFareUnits,
    originAccessEstimateUsd,
    destinationAccessEstimateUsd,
    hotelEstimateUsd
  })).filter(Boolean);

  const stay22Pricing = {
    enabled: stay22EvidenceEnabled682B(),
    version: STAY22_EVIDENCE_VERSION_682B,
    optimizerFlagEnabled: stay22P2DatePricingEnabled682B(),
    eligibleForOptimizer: stay22P2OptimizerEligible682B(),
    callCap: stay22P2MaxRequests682B(),
    attemptedRequestCount: 0,
    exactMatchedStayCount: 0,
    unmatchedStayCount: 0,
    candidateCountPriced: 0,
    reason: null
  };

  // 682B never lets a partial Stay22 scan bias P2. Only candidates that already have
  // complete provider-backed flight coverage can win. If pricing every specific selected
  // property across those candidates would exceed the configured cap, no candidate gets
  // Stay22 pricing and all candidates retain the same P2 hotel-estimate basis.
  const completeForStay22 = candidates.filter(candidate => candidate.completeProviderFlightCoverage === true);
  const usefulStayTargets = (Array.isArray(stops) ? stops : []).filter(stop => selectedHotelIdentity682C(stop).safeForTargetedProviderSearch).length;
  const requiredStay22Requests = completeForStay22.length * usefulStayTargets;
  stay22Pricing.requiredRequestCount = requiredStay22Requests;

  if (!stay22Pricing.eligibleForOptimizer) {
    stay22Pricing.reason = !stay22Pricing.enabled
      ? 'stay22-evidence-disabled'
      : (!stay22Pricing.optimizerFlagEnabled
        ? 'stay22-p2-date-pricing-disabled'
        : (!String(process.env.STAY22_API_KEY || '').trim()
          ? 'stay22-api-key-missing'
          : 'stay22-production-approval-not-confirmed'));
  } else if (!completeForStay22.length) {
    stay22Pricing.reason = 'no-complete-provider-flight-candidates-to-price';
  } else if (!usefulStayTargets) {
    stay22Pricing.reason = 'no-specific-selected-hotel-targets';
  } else if (requiredStay22Requests > stay22Pricing.callCap) {
    stay22Pricing.reason = 'stay22-candidate-request-cap-would-be-exceeded';
  } else {
    const pricedByStart = new Map();
    for (const baseline of completeForStay22) {
      const hotelPricing = await stay22HotelPricingForCandidate682B({ candidate: baseline, stops, query, currency });
      stay22Pricing.attemptedRequestCount += Number(hotelPricing.attemptedRequestCount || 0);
      stay22Pricing.exactMatchedStayCount += Number(hotelPricing.exactMatchedStayCount || 0);
      stay22Pricing.unmatchedStayCount += Math.max(0, Number(hotelPricing.requiredStayCount || 0) - Number(hotelPricing.exactMatchedStayCount || 0));
      stay22Pricing.candidateCountPriced += 1;
      pricedByStart.set(baseline.startDate, hotelPricing);
    }
    candidates = candidates.map((baseline) => {
      const hotelPricing = pricedByStart.get(baseline.startDate);
      if (!hotelPricing) return baseline;
      return evaluateWholeTripDateCandidate681BP2({
        startDate: baseline.startDate,
        stops,
        legs,
        providerResults: activeProviderResults681BP2,
        isFlightLeg: legHasFlightComponent677AR1,
        isGroundLeg: pureGroundLeg677AR1,
        convertProviderPriceToUsd: convertForActiveP2681B,
        flightFareUnits: party.flightFareUnits,
        originAccessEstimateUsd,
        destinationAccessEstimateUsd,
        hotelEstimateUsd,
        hotelPricing
      });
    }).filter(Boolean);
    stay22Pricing.reason = stay22Pricing.exactMatchedStayCount > 0
      ? 'same-property-exact-stay-rates-applied-to-eligible-candidates'
      : 'no-confident-same-property-rates-matched';
  }

  const selection = selectWholeTripDateCandidate681BP2(candidates, { budgetCeilingUsd: budgetCeilingUsd(tour, query) });
  // One complete schedule is evidence, not optimization. P2 changes the itinerary
  // only when at least two complete exact-date flight schedules can actually be compared.
  const applied = Boolean(selection.selected && selection.completeCandidateCount >= 2 && selection.budgetFitCandidateCount >= 1 && selection.selected.budgetFit !== false);
  const selected = applied ? selection.selected : null;
  const quotaAwareFailClosedReason683MR3 = duffelP2Staging683H.quotaAwareFailClosed683MR3 === true
    ? '683m-r4-provider-quota-window-fail-closed'
    : null;
  const liveSelectionFailClosedReason683JR1 = quotaAwareFailClosedReason683MR3 || classifyLiveSelectionFailClosed683JR1({
    applied,
    duffelAppliedToRanking: duffelP2Staging683H.appliedToP2Ranking === true,
    selection
  });
  const liveSelectionFailClosed683JR1 = Boolean(liveSelectionFailClosedReason683JR1);
  if (liveSelectionFailClosed683JR1) {
    duffelP2Staging683H.selectionFailClosed683JR1 = true;
    duffelP2Staging683H.selectionFailClosedReason683JR1 = liveSelectionFailClosedReason683JR1;
    if (quotaAwareFailClosedReason683MR3) {
      duffelP2Staging683H.selectionFailClosed683MR3 = true;
      duffelP2Staging683H.selectionFailClosedReason683MR3 = quotaAwareFailClosedReason683MR3;
    }
  }
  const candidateDigest = candidates.map(candidate => ({
    startDate: candidate.startDate,
    schedule: candidate.schedule,
    completeProviderFlightCoverage: candidate.completeProviderFlightCoverage,
    missingFlightLegCount: candidate.missingFlightLegs.length,
    missingFlightLegs: candidate.missingFlightLegs.map((missing) => {
      const leg = legs[missing.index] || {};
      const from = leg?.from || {};
      const to = leg?.to || {};
      return {
        index: missing.index,
        targetDate: missing.targetDate,
        fromCode: String(from.airportCode || from.code || '').toUpperCase() || null,
        toCode: String(to.airportCode || to.code || '').toUpperCase() || null,
        fromCity: from.city || null,
        toCity: to.city || null
      };
    }),
    mixedEvidenceTotalUsd: candidate.mixedEvidenceTotalUsd,
    providerFlightTotalUsd: candidate.providerFlightTotalUsd,
    hotelEstimateUsd: candidate.hotelEstimateUsd,
    hotelPricingBasis: candidate.hotelPricingBasis || 'existing-planning-estimates-not-date-specific',
    stay22ExactMatchedStayCount: Number(candidate.stay22ExactMatchedStayCount || 0),
    stay22RequiredStayCount: Number(candidate.stay22RequiredStayCount || 0),
    stay22HotelEvidence: Array.isArray(candidate.stay22HotelEvidence) ? candidate.stay22HotelEvidence : [],
    totalDurationMinutes: candidate.totalDurationMinutes,
    totalTransfers: candidate.totalTransfers,
    limitedProviderLegs: candidate.limitedProviderLegs,
    cautionProviderLegs: candidate.cautionProviderLegs,
    qualityEligible: candidate.qualityEligible
  }));
  const missingFlightObservationDiagnostics = [];
  const seenMissingFlightObservations = new Set();
  for (const candidate of candidateDigest) {
    for (const missing of candidate.missingFlightLegs || []) {
      const key = `${missing.fromCode || missing.fromCity || '?'}:${missing.toCode || missing.toCity || '?'}:${missing.targetDate || '?'}`;
      if (seenMissingFlightObservations.has(key)) continue;
      seenMissingFlightObservations.add(key);
      missingFlightObservationDiagnostics.push({
        startDate: candidate.startDate,
        ...missing
      });
    }
  }
  return {
    applied,
    // 683J-R1 fail-closed: live schedules may be evaluated, but if no live
    // schedule is actually selected, do not leak candidate Duffel observations
    // into the later per-leg fallback path. Fall back to the baseline provider
    // result set and keep the live rejection visible in diagnostics.
    providerResults: liveSelectionFailClosed683JR1 ? providerResults : activeProviderResults681BP2,
    selected,
    summary: {
      enabled: true,
      version: WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2,
      applied,
      reason: applied ? 'lowest-mixed-evidence-complete-flight-schedule-selected' : (liveSelectionFailClosedReason683JR1 || (selection.completeCandidateCount < 2 ? 'fewer-than-two-complete-provider-backed-flight-schedules' : (Number(selection.qualityEligibleCandidateCount || 0) === 0 ? 'all-complete-schedules-have-limited-flight-evidence' : 'no-budget-fit-complete-schedule'))) ,
      liveSelectionFailClosed683JR1,
      liveSelectionFailClosedReason683JR1,
      liveSelectionFailClosed683MR3: Boolean(quotaAwareFailClosedReason683MR3),
      liveSelectionFailClosedReason683MR3: quotaAwareFailClosedReason683MR3,
      minimumDate,
      maximumShiftDays,
      windowMonths: months,
      providerFetchRequests,
      duffelP2Staging683H,
      liveProviderFetchRequests683H: Number(duffelP2Staging683H.providerRequests || 0),
      candidateCount: candidates.length,
      completeCandidateCount: selection.completeCandidateCount,
      fullyPricedCandidateCount: selection.completeCandidateCount,
      incompleteCandidateCount: Math.max(0, candidates.length - Number(selection.completeCandidateCount || 0)),
      missingFlightObservationCount: missingFlightObservationDiagnostics.length,
      missingFlightObservationDiagnostics,
      budgetFitCandidateCount: selection.budgetFitCandidateCount,
      qualityEligibleCandidateCount: Number(selection.qualityEligibleCandidateCount || 0),
      truthfulnessRepairVersion: 'GV-TRUST-681B-P2-R2',
      selectedStartDate: selected?.startDate || null,
      selectedSchedule: selected?.schedule || null,
      selectedMixedEvidenceTotalUsd: selected?.mixedEvidenceTotalUsd || null,
      selectedProviderFlightTotalUsd: selected?.providerFlightTotalUsd || null,
      hotelPricingBasis: selected?.hotelPricingBasis || (stay22Pricing.exactMatchedStayCount > 0 ? 'stay22-same-property-exact-stay-rates-plus-unmatched-planning-estimates' : 'existing-planning-estimates-not-date-specific'),
      selectedStay22ExactMatchedStayCount: Number(selected?.stay22ExactMatchedStayCount || 0),
      selectedStay22RequiredStayCount: Number(selected?.stay22RequiredStayCount || 0),
      stay22Pricing,
      flightPricingBasis: (duffelP2Staging683H.appliedToP2Ranking && applied)
        ? (duffelP2Staging683H?.status?.productionCanary683KAuthorized === true
          ? 'duffel-live-exact-date-production-canary-evidence-683m-r4'
          : 'duffel-live-exact-date-staging-evidence-683h')
        : (liveSelectionFailClosed683JR1
          ? 'baseline-provider-evidence-live-selection-fail-closed-683j-r1'
          : (activeProviderResults681BP2[0]?.providerContract?.provider?.evidenceClass === 'LIVE_PROVIDER' ? 'live-exact-date-provider-observations' : 'cached-exact-date-provider-observations')),
      flightProviderContract: adapterSummary683C(),
      rankingPolicy: liveSelectionFailClosed683JR1
        ? `683J-R1 fail-closed: Duffel live schedules were evaluated but no safe live schedule was selected (${liveSelectionFailClosedReason683JR1}); candidate live observations are not reused for per-leg fallback; baseline evidence remains explicitly non-live unless independently proven`
        : (duffelP2Staging683H.appliedToP2Ranking
          ? (duffelP2Staging683H?.status?.productionCanary683KAuthorized === true
            ? '683M-R4 production canary: bounded concurrency<=2 with request-scoped dedupe and quota-reservation scheduling; each independent-leg batch is sized as min(2, provider remaining quota, outstanding legs), so remaining=2 may reserve a pair, remaining=1 runs serial, and remaining=0 uses the bounded provider-reset gate or fails closed without a provider launch; one provider-reset-aware 429 recovery attempt remains available and retries consume the existing request budget; compare at least two complete synchronized schedules; every selected flight leg keeps canonical Duffel LIVE exact-date evidence through the final tour boundary; exact airport is tried first and same-city metro fallback is explicitly labelled; fresh 683G FX normalizes provider currency to USD for ranking; unmatched hotel, ground and access amounts remain planning estimates; never let an incomplete schedule win; normal production requests remain unchanged'
            : '683J-R1 staging only: compare at least two complete synchronized schedules; every selected flight leg keeps canonical Duffel LIVE exact-date evidence through the final tour boundary; exact airport is tried first and same-city metro fallback is explicitly labelled; fresh 683G FX normalizes provider currency to USD for staging ranking; unmatched hotel, ground and access amounts remain planning estimates; never let an incomplete schedule win')
          : 'compare complete route schedules; every flight leg must have an exact-date provider observation; exact-date same-property production-approved Stay22 rates may replace only the matching selected stay estimate; city-wide alternatives never affect ranking; unmatched stays, ground and access remain planning estimates; never label an incomplete schedule cheapest'),
      candidates: candidateDigest
    }
  };
}

async function fetchCheapDateEvidenceForLeg({ origin, destination, currency, query, startMonth } = {}) {
  if (scanner650BEnabled() || String(process.env.ENABLE_CHEAP_ONE_WAY_MONTH_SCAN_657A || '').trim().toLowerCase() === 'true') {
    return fetchFlightAcrossMonths683C({
      origin,
      destination,
      currency,
      startMonth: defaultScanStartMonth(startMonth || query.month || query.preferredMonth),
      months: cheapDateScanMonths(query),
      limitPerMonth: 8,
      limit: 12
    });
  }
  return fetchFlightDates683C({ origin, destination, currency, month: safeMonth(startMonth || query.month || query.preferredMonth), limit: 8 });
}

async function enrichFinalSelectedSchedule(tour, query, priorEnrichment = null) {
  const exactDates = Boolean(exactDateWindow669d(query));
  return preferSelectedExactFlights(exactDates ? applyExactDateWindow669d(tour, query) : tour, query, {
    exactDates,
    fallback: priorEnrichment ? async () => priorEnrichment : enrichTourWithCheapFlights
  });
}

async function enrichTourWithCheapFlights(tour, query = {}) {
  if (!scannerEnabled()) {
    const exactTour = exactDateWindow669d(query) ? applyExactDateWindow669d(tour, query) : tour;
    return { tour: exactTour, summary: { enabled: false, scannedLegCount: 0, liveProviderCallsMade: 0, source: 'feature-disabled', exactDateWindowPreserved: Boolean(exactDateWindow669d(query)) } };
  }
  const month = defaultScanStartMonth(query.month || query.preferredMonth);
  const currency = displayCurrency(query);
  const exactWindow = exactDateWindow669d(query);
  const exactAlignedTour = exactWindow ? applyExactDateWindow669d(tour, query) : tour;
  const legs = Array.isArray(exactAlignedTour.legs) ? exactAlignedTour.legs.map(leg => normalizeTransportModeIntegrity677AR1({ ...leg })) : [];
  const stops = Array.isArray(exactAlignedTour.stops) ? exactAlignedTour.stops.map(stop => ({ ...stop })) : [];
  let workingTour = { ...exactAlignedTour, legs, stops };
  let liveProviderCallsMade = 0;
  let supportedObservations = 0;
  let appliedObservationCount = 0;
  let skippedOverBudgetCount = 0;
  let selectedProviderDateCount = 0;
  let estimatedDateFallbackCount = 0;
  const scanned = [];

  const automaticBuilder = automaticCheapDateTourBuilderEnabled();
  let nextEarliestDate = automaticBuilder ? initialAutomaticStartDate(query) : null;
  const wholeTripDatePlan681BP2 = automaticBuilder && !exactWindow
    ? await buildWholeTripDatePlan681BP2({ tour: workingTour, legs, stops, query, currency })
    : null;
  if (wholeTripDatePlan681BP2?.applied && wholeTripDatePlan681BP2?.selected?.startDate) {
    nextEarliestDate = wholeTripDatePlan681BP2.selected.startDate;
  }

  for (let index = 0; index < legs.length && scanned.length < MAX_SCANNED_LEGS; index += 1) {
    const leg = legs[index];
    const exactTargetDate = exactWindow ? safeIsoDate(leg?.departureDate) : null;
    const origin = legCode(leg.from);
    const destination = legCode(leg.to);
    const mode = transportModeText677AR1(leg);
    if (!origin || !destination) {
      if (automaticBuilder && (nextEarliestDate || initialAutomaticStartDate(query))) {
        const minDepartureDate = nextEarliestDate || initialAutomaticStartDate(query);
        const fallbackDate = exactTargetDate || automaticAlignedLegDate(leg, minDepartureDate, query, index);
        legs[index] = {
          ...leg,
          departureDate: fallbackDate,
          dateLabel: fallbackDate,
          dateSource: 'automatic-estimated-date-missing-provider-airport-code',
          automaticTourDate: {
            departureDate: fallbackDate,
            source: 'automatic-estimated-date-missing-provider-airport-code',
            providerBacked: false,
            minDepartureDate
          }
        };
        if (index < stops.length) nextEarliestDate = addDaysIso(fallbackDate, stopNightsForLeg(stops, index));
        estimatedDateFallbackCount += 1;
        scanned.push({ origin, destination, supported: false, reason: 'missing-provider-airport-code', bestObservation: null, applied: false, minDepartureDate, automaticTourDate: automaticBuilder, fallbackDate });
      }
      continue;
    }
    const isGroundLeg = pureGroundLeg677AR1(leg);
    const minDepartureDate = automaticBuilder ? (nextEarliestDate || initialAutomaticStartDate(query)) : null;

    // Keep regional ground routes honest unless explicitly enabled for flight comparison.
    if (isGroundLeg && String(process.env.ENABLE_650B_SCAN_GROUND_LEGS || '').trim().toLowerCase() !== 'true') {
      if (automaticBuilder && minDepartureDate) {
        legs[index] = {
          ...leg,
          departureDate: exactTargetDate || automaticAlignedLegDate(leg, minDepartureDate, query, index),
          dateLabel: exactTargetDate || automaticAlignedLegDate(leg, minDepartureDate, query, index),
          dateSource: 'automatic-ground-leg-after-previous-stay',
          automaticTourDate: {
            departureDate: exactTargetDate || automaticAlignedLegDate(leg, minDepartureDate, query, index),
            source: exactTargetDate ? 'user-requested-exact-date-669d' : 'automatic-ground-leg-after-previous-stay',
            providerBacked: false
          }
        };
        if (index < stops.length) nextEarliestDate = addDaysIso(legs[index].departureDate, stopNightsForLeg(stops, index));
        estimatedDateFallbackCount += 1;
      }
      scanned.push({ origin, destination, supported: false, reason: 'ground-leg-not-scanned', bestObservation: null, applied: false, minDepartureDate, automaticTourDate: automaticBuilder });
      continue;
    }

    const result = wholeTripDatePlan681BP2?.providerResults?.[index]?.observations
      ? wholeTripDatePlan681BP2.providerResults[index]
      : await fetchCheapDateEvidenceForLeg({
        origin,
        destination,
        currency,
        query,
        startMonth: automaticBuilder && minDepartureDate ? monthFromIsoDate(minDepartureDate) : undefined
      });
    if (result.supported) liveProviderCallsMade += 1;
    const flightSelectionContext = selectionContext677B(workingTour, query, minDepartureDate, index, leg);
    const p2Observation = wholeTripDatePlan681BP2?.applied ? wholeTripDatePlan681BP2?.selected?.legObservations?.[index] : null;
    const selectedBase = exactTargetDate
      ? exactObservationForDate669d(result, exactTargetDate)
      : (p2Observation
        ? p2Observation
        : (automaticBuilder
          ? (index === 0 ? selectObservationFromDate(result, minDepartureDate, query, flightSelectionContext, index) : selectObservationWithinDateWindow(result, minDepartureDate, query, flightSelectionContext, index))
          : (smartFlightDateSelection677BEnabled()
            ? selectBestUsableObservation(Array.isArray(result.observations) ? result.observations : [], flightSelectionContext)
            : (result.selectedObservation || result.bestObservation || (Array.isArray(result.observations) ? result.observations[0] : null)))));
    const selected = p2Observation && selectedBase
      ? {
          ...selectedBase,
          selectionReason: 'whole-trip-date-optimizer-681b-p2',
          smartFlightDateSelectionVersion: WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2,
          dateShiftDays: daysBetweenIso(minDepartureDate, selectedBase.departureDate)
        }
      : selectedBase;
    const cheapest = result.cheapestObservation || (Array.isArray(result.observations) ? result.observations[0] : null);
    const dateOptions = exactTargetDate
      ? providerDateOptionsForExactDate669d(result, exactTargetDate)
      : (automaticBuilder ? (index === 0 ? providerDateOptionsFromDate(result, minDepartureDate, query, index) : providerDateOptionsWithinDateWindow(result, minDepartureDate, query, index)) : providerDateOptions(result));
    const scannedEntry = {
      origin,
      destination,
      supported: result.supported,
      reason: result.reason || null,
      bestObservation: selected || null,
      cheapestObservation: cheapest || null,
      applied: false,
      scannedMonths: result.scannedMonths || null,
      scanWindowMonths: result.months || 1,
      minDepartureDate,
      maxDepartureDate: automaticBuilder && index > 0 ? maxAllowedDepartureDate(minDepartureDate, query, index) : null,
      legDateWindowDays: automaticBuilder && index > 0 ? automaticLegWindowDays(query, index) : null,
      automaticTourDate: automaticBuilder
    };
    scanned.push(scannedEntry);

    if (!selected) {
      if (automaticBuilder && minDepartureDate) {
        const fallbackDate = exactTargetDate || automaticAlignedLegDate(leg, minDepartureDate, query, index);
        legs[index] = {
          ...leg,
          departureDate: fallbackDate,
          dateLabel: fallbackDate,
          dateSource: exactTargetDate ? 'user-requested-exact-date-669d' : (result.reason ? `automatic-estimated-date-provider-${result.reason}` : 'automatic-estimated-date-no-provider-observation'),
          automaticTourDate: {
            departureDate: fallbackDate,
            source: exactTargetDate ? 'user-requested-exact-date-669d' : (result.reason ? `automatic-estimated-date-provider-${result.reason}` : 'automatic-estimated-date-no-provider-observation'),
            providerBacked: false,
            minDepartureDate
          }
        };
        if (index < stops.length) nextEarliestDate = addDaysIso(fallbackDate, stopNightsForLeg(stops, index));
        estimatedDateFallbackCount += 1;
        scannedEntry.applied = false;
        scannedEntry.fallbackDate = fallbackDate;
        scannedEntry.fallbackReason = result.reason || 'no-provider-observation-inside-trip-window';
      }
      continue;
    }

    supportedObservations += 1;
    const usd = Number(selected?.rankingPriceUsd) > 0
      ? Number(selected.rankingPriceUsd)
      : convertProviderPriceToUsd(selected.price, selected.currency || currency);
    const p2CandidateApplied = Boolean(wholeTripDatePlan681BP2?.applied && p2Observation);
    const applyDecision = p2CandidateApplied
      ? {
          providerPerPassengerUsd: usd,
          providerPartyUsd: providerFarePartyTotalUsd(usd, query),
          currentTotalUsd: totalEstimateUsdFromTour(workingTour, query),
          nextTotalUsd: wholeTripDatePlan681BP2.selected.mixedEvidenceTotalUsd,
          ceilingUsd: budgetCeilingUsd(workingTour, query),
          apply: true
        }
      : canApplyProviderPrice({ tour: workingTour, query, currentLeg: leg, providerUsd: usd, legs });
    const commonEvidence = {
      departureDate: selected.departureDate,
      origin: selected.resolvedOrigin || selected.origin || origin,
      destination: selected.resolvedDestination || selected.destination || destination,
      requestedOrigin: selected.requestedOrigin || origin,
      requestedDestination: selected.requestedDestination || destination,
      departureTime: selected.departureTime,
      arrivalTime: selected.arrivalTime,
      price: selected.price,
      currency: selected.currency || currency,
      providerAmount: selected.providerAmount || selected.totalPrice || selected.price,
      providerCurrency: selected.providerCurrency || selected.currency || currency,
      displayPrice: Number.isFinite(Number(selected.displayPrice)) ? Number(selected.displayPrice) : null,
      displayCurrency: selected.displayCurrency || currency,
      rankingPriceUsd683H: Number.isFinite(Number(selected.rankingPriceUsd)) ? Number(selected.rankingPriceUsd) : null,
      fxNormalization683G: selected.fxNormalization683G || null,
      airportMode683H: selected.airportMode683H || null,
      metroAirportFallback683H: selected.metroAirportFallback683H || null,
      airline: selected.airline,
      transfers: selected.transfers,
      durationMinutes: selected.durationMinutes,
      durationLabel: selected.durationLabel || null,
      timingQuality: selected.timingQuality,
      timingLabel: selected.timingLabel,
      source: selected.source,
      sourceType: selected.sourceType || selected.priceEvidence?.sourceType || 'CACHED',
      priceEvidence: selected.priceEvidence || null,
      evidenceId: selected.evidenceId || selected.priceEvidence?.evidenceId || null,
      providerEvidenceClass: selected.providerEvidenceClass || null,
      providerRankingGrade: selected.providerRankingGrade || null,
      productionEligible: selected.productionEligible !== false,
      requestedCurrency: selected.requestedCurrency || currency,
      canonicalLiveEvidence683JR1: selected.canonicalLiveEvidence683JR1 || null,
      canonicalLiveEvidence683JR2: selected.canonicalLiveEvidence683JR2 || null,
      rankingFx683H: selected.rankingFx683H || null,
      observedAt: selected.observedAt || null,
      retrievedAt: selected.providerFetchedAt || result.fetchedAt || null,
      providerFetchedAt: selected.providerFetchedAt || result.fetchedAt || null,
      endpointUsed: selected.providerEndpoint || result.endpointUsed || null,
      cacheHit: Boolean(result.cacheHit),
      scanWindowMonths: result.months || 1,
      scannedMonths: result.scannedMonths || null,
      minDepartureDate,
      bookingLink: selected.bookingLink || null,
      selectionReason: selected.selectionReason || (automaticBuilder ? 'automatic-tour-builder-cheap-one-way-date' : 'provider-cheap-date'),
      smartFlightSelectionVersion: selected.smartFlightSelectionVersion || null,
      smartFlightDateSelectionVersion: selected.smartFlightDateSelectionVersion || null,
      smartFlightScore: Number.isFinite(Number(selected.smartFlightScore)) ? Number(selected.smartFlightScore) : null,
      alternativesConsidered: Number(selected.alternativesConsidered || 0) || null,
      dateShiftDays: Number.isFinite(Number(selected.dateShiftDays)) ? Number(selected.dateShiftDays) : null,
      durationMinutesSavedVsCheapest: Number(selected.durationMinutesSavedVsCheapest || 0) || 0,
      connectionsSavedVsCheapest: Number(selected.connectionsSavedVsCheapest || 0) || 0,
      usefulTimeWarnings: Array.isArray(selected.usefulTimeWarnings) ? selected.usefulTimeWarnings : [],
      smartFlightTradeoff: selected.smartFlightTradeoff || null,
      flightQualityGuardrailVersion: selected.flightQualityGuardrailVersion || null,
      flightQualityStatus: selected.flightQualityStatus || null,
      flightQualityWarnings: Array.isArray(selected.flightQualityWarnings) ? selected.flightQualityWarnings : [],
      expectedJourneyMinutes: Number.isFinite(Number(selected.expectedJourneyMinutes)) ? Number(selected.expectedJourneyMinutes) : null,
      cautionDurationThresholdMinutes: Number.isFinite(Number(selected.cautionDurationThresholdMinutes)) ? Number(selected.cautionDurationThresholdMinutes) : null,
      severeDurationThresholdMinutes: Number.isFinite(Number(selected.severeDurationThresholdMinutes)) ? Number(selected.severeDurationThresholdMinutes) : null,
      durationRatioVsExpected: Number.isFinite(Number(selected.durationRatioVsExpected)) ? Number(selected.durationRatioVsExpected) : null,
      routeRelativeExpectedFlightMinutes: Number.isFinite(Number(selected.routeRelativeExpectedFlightMinutes)) ? Number(selected.routeRelativeExpectedFlightMinutes) : null,
      routeRelativeCautionThresholdMinutes: Number.isFinite(Number(selected.routeRelativeCautionThresholdMinutes)) ? Number(selected.routeRelativeCautionThresholdMinutes) : null,
      routeRelativeSevereThresholdMinutes: Number.isFinite(Number(selected.routeRelativeSevereThresholdMinutes)) ? Number(selected.routeRelativeSevereThresholdMinutes) : null,
      routeDistanceBand: selected.routeDistanceBand || null,
      pricePremiumVsCheapest: Number.isFinite(Number(selected.pricePremiumVsCheapest)) ? Number(selected.pricePremiumVsCheapest) : 0,
      cheapestPrice: selected.cheapestPrice || cheapest?.price || selected.price,
      choiceEvidence: {
        version: p2CandidateApplied ? WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2 : FLEXIBLE_DATE_ENGINE_VERSION_681B_P1,
        cheapestSuitable: cheapest ? { evidenceId: cheapest.evidenceId || cheapest.priceEvidence?.evidenceId || null, departureDate: cheapest.departureDate, amount: cheapest.price, currency: cheapest.currency || currency } : null,
        bestBalance: { evidenceId: selected.evidenceId || selected.priceEvidence?.evidenceId || null, departureDate: selected.departureDate, amount: selected.price, currency: selected.currency || currency },
        selectedRole: Number(selected.price) === Number(cheapest?.price) && selected.departureDate === cheapest?.departureDate ? 'cheapest-suitable' : 'best-balance',
        premiumAmount: Math.max(0, Number(selected.price || 0) - Number(cheapest?.price || selected.price || 0)),
        rationale: selected.selectionReason || null
      },
      dateOptions,
      providerBacked: true,
      appliedToEstimate: applyDecision.apply,
      perPassengerAmountUsd: applyDecision.providerPerPassengerUsd,
      partyTotalAmountUsd: applyDecision.providerPartyUsd,
      passengerPricingVersion: PRICING_INTEGRITY_VERSION,
      budgetGuardrail: applyDecision.apply ? null : {
        reason: 'provider-price-would-exceed-budget',
        currentTotalUsd: applyDecision.currentTotalUsd,
        nextTotalUsd: applyDecision.nextTotalUsd,
        ceilingUsd: applyDecision.ceilingUsd
      }
    };

    if (!applyDecision.apply) {
      skippedOverBudgetCount += 1;
      const fallbackDate = exactTargetDate || (automaticBuilder ? automaticAlignedLegDate(leg, minDepartureDate, query, index) : (safeIsoDate(leg.departureDate) || null));
      legs[index] = {
        ...leg,
        departureDate: fallbackDate || leg.departureDate,
        dateLabel: fallbackDate || leg.dateLabel || leg.departureDate,
        providerVerificationRequired: true,
        airline: null,
        operator: String(leg?.mode || leg?.transportType || '').toLowerCase().includes('flight') ? 'Estimated flight option' : (leg.operator || 'Rail or bus options'),
        providerDateEvidence: commonEvidence,
        cheapestOneWay: commonEvidence,
        automaticTourDate: automaticBuilder ? {
          departureDate: fallbackDate,
          source: 'automatic-estimated-date-provider-price-held-back-by-budget',
          providerBacked: false,
          providerObservedDate: selected.departureDate,
          minDepartureDate
        } : undefined,
        estimateSource: `${leg.estimateSource || 'planning-estimate'}+provider-date-observed-not-applied`
      };
      if (automaticBuilder && index < stops.length) nextEarliestDate = addDaysIso(fallbackDate, stopNightsForLeg(stops, index));
      estimatedDateFallbackCount += automaticBuilder ? 1 : 0;
      scannedEntry.applied = false;
      scannedEntry.skipReason = 'provider-price-would-exceed-budget';
      scannedEntry.fallbackDate = fallbackDate;
      continue;
    }

    appliedObservationCount += 1;
    selectedProviderDateCount += 1;
    scannedEntry.applied = true;
    const resolvedLegFor683H = applyResolvedAirports683H(leg, selected);
    legs[index] = priceTransportLeg({
      ...resolvedLegFor683H,
      mode: 'flight',
      transportType: 'flight',
      departureDate: selected.departureDate,
      dateLabel: selected.departureDate,
      dateSource: p2CandidateApplied ? 'whole-trip-date-optimizer-681b-p2' : (selected.smartFlightDateSelectionVersion ? 'automatic-smart-flight-date-selection-677b' : 'automatic-provider-cheap-one-way-date'),
      estimateSource: (result.months && result.months > 1) ? 'travelpayouts-provider-six-month-cheapest-date-scan-657b-automatic-tour-builder' : 'travelpayouts-provider-cheapest-date-scan-650b',
      liveFareVerified: false,
      providerFareObserved: true,
      providerVerificationRequired: true,
      airline: selected.airline || null,
      providerDateEvidence: commonEvidence,
      cheapestOneWay: commonEvidence,
      automaticTourDate: {
        departureDate: selected.departureDate,
        source: p2CandidateApplied ? 'whole-trip-date-optimizer-681b-p2' : (selected.smartFlightDateSelectionVersion ? 'automatic-smart-flight-date-selection-677b' : 'automatic-provider-cheap-one-way-date'),
        providerBacked: true,
        minDepartureDate
      }
    }, query, { unitAmountUsd: usd });
    if (automaticBuilder && index < stops.length) nextEarliestDate = addDaysIso(selected.departureDate, stopNightsForLeg(stops, index));
    workingTour = recomputeTourTotals({ ...workingTour, legs, stops: synchronizeStopsWithLegDates(stops, legs) }, query);
  }

  const synchronizedStops = automaticBuilder ? synchronizeStopsWithLegDates(stops, legs) : stops;
  const patched = recomputeTourTotals({ ...tour, legs, stops: synchronizedStops }, query);
  return {
    tour: patched,
    summary: {
      enabled: true,
      version: automaticBuilder ? 'GV-RANK-659A' : ((scanner650BEnabled() || String(process.env.ENABLE_CHEAP_ONE_WAY_MONTH_SCAN_657A || '').trim().toLowerCase() === 'true') ? 'GV-FLIGHT-657A' : 'GV-FLIGHT-650B'),
      month,
      automaticTourBuilder: automaticBuilder,
      chronologicalDatePlan: automaticBuilder,
      exactDateWindowPreserved: Boolean(exactWindow),
      requestedExactDepartureDate: exactWindow?.departureDate || null,
      requestedExactReturnDate: exactWindow?.returnDate || null,
      selectedProviderDateCount,
      estimatedDateFallbackCount,
      scannedLegCount: scanned.length,
      supportedObservationCount: supportedObservations,
      appliedObservationCount,
      skippedOverBudgetCount,
      liveProviderCallsMade,
      source: automaticBuilder ? 'automatic-generated-tour-cheap-one-way-date-builder-with-route-ambition-659a' : ((scanner650BEnabled() || String(process.env.ENABLE_CHEAP_ONE_WAY_MONTH_SCAN_657A || '').trim().toLowerCase() === 'true') ? 'travelpayouts-aviasales-provider-six-month-cheapest-date' : 'travelpayouts-aviasales-provider-cheapest-date'),
      wholeTripDateOptimization: wholeTripDatePlan681BP2?.summary || { enabled: wholeTripDateOptimizer681BP2Enabled(), version: WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2, applied: false, reason: exactWindow ? 'exact-date-request-preserved' : 'not-run' },
      selectionPolicy: wholeTripDatePlan681BP2?.applied ? 'compare complete route schedules across the flexible first-departure window; require an exact-date provider observation for every flight leg; include current hotel, ground and access planning estimates in the whole-trip total; choose the lowest budget-fit complete schedule; never let an incomplete schedule win cheapest' : (smartFlightDateSelection677BEnabled() ? ((smartRouteRelativeFlightQuality677BR3Enabled() || smartFlightQualityGuardrails677BR2Enabled()) ? 'scan provider-backed one-way options in sequence; preserve R1 date integrity; rank modest-premium options by total-trip budget pressure, fare, duration, connections and useful time; apply route-relative flight-duration thresholds; exclude clearly inefficient short/medium-haul observations from confident smart-choice ranking and label limited provider evidence honestly' : 'scan provider-backed one-way options in sequence; allow up to a three-day route-cadence shift; rank modest-premium options by total-trip budget pressure, fare, duration, connections and useful departure/arrival time; preserve exact user dates and never apply a fare that breaks the full-trip budget') : (smartDurationFlightSelection677AEnabled() ? 'scan provider-backed one-way options in sequence; keep the itinerary cadence; rank reasonably priced options by fare, duration, connection count and timing; never apply a fare that breaks the user budget' : (automaticBuilder ? 'automatically build the final tour by scanning one-way legs in sequence; first useful departure may come from the six-month scan, later legs must match the planned city-night cadence, and medium/high budgets may prefer more memorable international value routes when feasible; hide raw flight search from the user; preserve budget guardrail' : ((scanner650BEnabled() || String(process.env.ENABLE_CHEAP_ONE_WAY_MONTH_SCAN_657A || '').trim().toLowerCase() === 'true') ? 'scan the next six months for each one-way leg; choose cheapest usable date; prefer better timing within 18 percent of cheapest; do not apply provider fare if it breaks budget guardrail' : 'choose cheapest usable date; prefer better timing within 18 percent of cheapest; do not apply provider fare if it breaks budget guardrail')))),
      rawFlightSearchHiddenFromUser: true,
      flightProviderContract: adapterSummary683C(),
      scannedLegs: scanned
    }
  };
}


async function globalFallbackResponse(routeQuery, reason, details = {}) {
  const durationDecision674A = routeQuery.durationDecision674A || resolveAdaptiveDuration674A(routeQuery);
  const fallback = findBestGlobalTour(routeQuery);
  if (!fallback || !fallback.tour) return null;
  fallback.tour = priceTourForParty(fallback.tour, routeQuery);
  fallback.tours = [fallback.tour];
  const fallbackGuard = evaluateTour(fallback.tour, routeQuery);
  if (!fallbackGuard.accepted) return null;
  fallback.tour = fallbackGuard.tour;
  fallback.tours = [fallbackGuard.tour];
  const fallbackEntryEligibility = recommendationEligibility(fallbackGuard.tour, routeQuery);
  if (fallbackEntryEligibility.hardBlocked) {
    return {
      ok: true,
      supported: false,
      reason: 'no-entry-eligible-route',
      message: 'The fallback route conflicts with a current authoritative entry restriction for the saved passport profile. Choose another route or update the travel profile.',
      tour: null,
      tours: [],
      entryEligibility: fallbackEntryEligibility,
      diagnostics: { generatedTourSelected: false, entryEligibilityVersion: ENTRY_ELIGIBILITY_VERSION, entryRestrictedFallback: true }
    };
  }
  let enrichment = await enrichFinalSelectedSchedule(fallbackGuard.tour, routeQuery);
  if (isOverUserBudget(enrichment.tour, routeQuery) && !enrichment.selectedScheduleLiveFare?.summary?.applied) {
    enrichment = {
      selectedScheduleLiveFare: enrichment.selectedScheduleLiveFare ? { ...enrichment.selectedScheduleLiveFare, tour: fallback.tour } : null,
      tour: fallback.tour,
      summary: {
        enabled: scannerEnabled(),
        version: 'GV-TOUR-653A-R1',
        scannedLegCount: enrichment.summary?.scannedLegCount || 0,
        liveProviderCallsMade: enrichment.summary?.liveProviderCallsMade || 0,
        skippedOverBudgetCount: (enrichment.summary?.skippedOverBudgetCount || 0) + 1,
        source: 'budget-safe-global-fallback-with-provider-prices-held-back',
        rawFlightSearchHiddenFromUser: true,
        budgetGuardrail: 'provider prices were not applied because the combined route would exceed the user budget'
      }
    };
  }
  const publicLiveFare684A = enrichment.selectedScheduleLiveFare || await applyPublicLiveFarePilot684A(enrichment.tour, routeQuery);
  const liveVerification = await verifyTourWithLiveProviders(publicLiveFare684A.tour, routeQuery);
  enrichment = {
    ...enrichment,
    tour: liveVerification.tour,
    liveProviderVerification: liveVerification.summary,
    publicLiveFarePilot684A: publicLiveFare684A.summary
  };
  if (liveVerification.summary?.overBudget || publicLiveFare684A.summary?.overBudget) return null;
  const exactPreservedTour = exactDateWindow669d(routeQuery)
    ? recomputeTourTotals(applyExactDateWindow669d(enrichment.tour, routeQuery), routeQuery)
    : enrichment.tour;
  const visualizerTour = buildVisualizerTour(guardEnabled() ? normalizeAirportIntegrity(exactPreservedTour, routeQuery) : exactPreservedTour, routeQuery, enrichment);
  const finalGuard = evaluateTour(visualizerTour, routeQuery);
  if (!finalGuard.accepted) {
    return {
      ok: true,
      supported: false,
      reason: 'no-route-passed-feasibility-guard',
      message: 'No route passed the trip-length, geographic, and airport checks. Try fewer stops or a longer trip.',
      tour: null,
      tours: [],
      noFeasibleTour: { reason: 'no-route-passed-feasibility-guard' },
      diagnostics: {
        generatedTourSelected: false,
        routeFeasibilityGuard: {
          enabled: true,
          version: GUARD_VERSION,
          accepted: false,
          reasons: finalGuard.reasons,
          metrics: finalGuard.metrics,
          warnings: finalGuard.warnings
        }
      }
    };
  }
  const guardedVisualizerTour = decoratePickTour670a(finalGuard.tour, routeQuery);
  guardedVisualizerTour.adaptiveDurationDecision = durationDecision674A;
  guardedVisualizerTour.entryEligibility = recommendationEligibility(guardedVisualizerTour, routeQuery);
  if (!allTourStopsProductionActive(guardedVisualizerTour)) {
    return {
      ok: true,
      supported: false,
      reason: 'inactive-destination-blocked',
      message: 'The generated route included a destination that is not on the verified production-active allowlist. Please regenerate the tour.',
      tour: null,
      tours: [],
      diagnostics: {
        generatedTourSelected: false,
        verifiedActivationEnabled: verifiedActivationEnabled(),
        repairVersion: 'GV-PROD-669B'
      }
    };
  }
  if (guardedVisualizerTour?.itineraryDatePlan?.consistent === false) {
    return {
      ok: true,
      supported: false,
      reason: 'stale-or-mixed-itinerary-dates',
      message: 'The route dates could not be synchronized safely. Please regenerate the tour.',
      tour: null,
      tours: [],
      diagnostics: {
        generatedTourSelected: false,
        itineraryDatePlan: guardedVisualizerTour.itineraryDatePlan
      }
    };
  }
  const strictFinalBudgetFit684BR3 = strictBudgetFit684BR3(guardedVisualizerTour, routeQuery);
  const strictPilotGuardRequired684BR3 = Boolean(
    enrichment?.publicLiveFarePilot684A?.applied === true
  );
  if ((strictPilotGuardRequired684BR3 && strictFinalBudgetFit684BR3.overBudget === true) || isOverUserBudget(guardedVisualizerTour, routeQuery)) {
    return {
      ok: true,
      supported: false,
      reason: 'no-generated-tour-within-budget',
      message: 'No strong route found within this budget. Try increasing the budget, reducing stops, or choosing a shorter trip.',
      tour: null,
      tours: [],
      noFeasibleTour: { reason: 'no-generated-tour-within-budget' },
      diagnostics: {
        generatedTourSelected: false,
        globalFallbackUsed: true,
        globalFallbackReason: 'final-budget-guardrail',
        budgetGuardrail: 'generated-route-exceeded-user-budget',
        overBudgetEstimateUsd: totalEstimateUsdFromTour(guardedVisualizerTour, routeQuery),
        budgetCeilingUsd: budgetCeilingUsd(visualizerTour, routeQuery),
        strictCurrencyBudgetFit684BR3: strictFinalBudgetFit684BR3
      }
    };
  }
  return {
    ...fallback,
    version: GENERATED_TOUR_VERSION,
    mode: 'generated-tour-visualizer',
    pricingPolicy: {
      aiRouteCurator: null,
      source: scannerEnabled()
        ? (automaticCheapDateTourBuilderEnabled() ? 'automatic-cheap-one-way-tour-builder-with-global-estimated-fallback-657b' : (scanner650BEnabled() ? 'provider-backed-when-available-with-global-estimated-fallback' : 'cheap-one-way-scanner-with-global-estimated-fallback'))
        : 'global-estimated-route-fallback-scanner-disabled',
      userVisibleRawFlightSearch: false,
      providerVerificationRequiredBeforeBooking: true,
      publicLiveFarePilot684A: {
        version: VERSION_684A,
        status: status684A(),
        policy: 'final selected schedule only; exact airport/date Duffel LIVE evidence; single-adult pilot; all flight legs must resolve live or none are applied; affiliate purchase handoff remains unchanged'
      },
      affordableFlightDiscovery684B: {
        version: VERSION_684B,
        status: status684B(),
        policy: 'when a non-lowest-cost lane would otherwise have no flight route or only a ground route, inspect at most two plausible flight candidates; select one only after complete exact-date 684A LIVE evidence proves it remains within the user budget'
      }
    },
    tour: guardedVisualizerTour,
    tours: [guardedVisualizerTour],
    entryEligibility: guardedVisualizerTour.entryEligibility,
    globalGeneratedTourFallback: {
      enabled: true,
      version: GLOBAL_FALLBACK_VERSION,
      reason,
      details
    },
    diagnostics: {
      ...(fallback.diagnostics || {}),
      generatedTourSelected: true,
      entryEligibilityVersion: ENTRY_ELIGIBILITY_VERSION,
      globalFallbackUsed: true,
      globalFallbackReason: reason,
      adaptiveDuration: durationDecision674A,
      liveProviderCallsMade: enrichment.summary.liveProviderCallsMade || 0,
      liveProviderVerification: enrichment.liveProviderVerification || null,
      publicLiveFarePilot684A: enrichment.publicLiveFarePilot684A || { ...status684A(), attempted: false, applied: false, reason: 'not-run' },
      ignavLiveFares: enrichment.ignavLiveFares || { ...ignavLiveFareStatus(), attempted: false, applied: false, reason: 'not-run' },
      nuiteeLiveStays: enrichment.nuiteeLiveStays || { ...nuiteeLiveStaysStatus(), attempted: false, applied: false, reason: 'not-run' },
      affordableFlightDiscovery684B: enrichment.affordableFlightDiscovery684B || { ...status684B(), attempted: false, applied: false, reason: 'not-run' },
      scannedLegCount: enrichment.summary.scannedLegCount || 0,
      routeFeasibilityGuard: {
        enabled: guardEnabled(),
        version: GUARD_VERSION,
        accepted: true,
        metrics: fallbackGuard.metrics,
        warnings: fallbackGuard.warnings
      }
    }
  };
}


function routeProviderEvidenceScore(enrichment, query = {}) {
  const tour = enrichment?.tour;
  const summary = enrichment?.summary || {};
  const applied = Number(summary.appliedObservationCount || 0);
  const supported = Number(summary.supportedObservationCount || 0);
  const total = totalEstimateUsdFromTour(tour, query);
  const ceiling = budgetCeilingUsd(tour, query);
  const budgetRoom = Math.max(0, ceiling - total);
  return applied * 100000 + supported * 10000 - total + Math.min(500, budgetRoom) + flightPreferenceAdjustment680BR1(tour, query);
}

function routeRankingEnabled() {
  return String(process.env.ENABLE_PROVIDER_CHEAP_DATE_ROUTE_RANKING_657A || '').trim().toLowerCase() === 'true';
}

async function selectTourWithOptionalProviderRanking(tours = [], query = {}) {
  const budgetSafe = (Array.isArray(tours) ? tours : []).filter(tour => !isOverUserBudget(tour, query));
  if (!budgetSafe.length) return null;
  const guarded = guardCandidateTours(budgetSafe, query);
  const requestedDiversityRole687B = requestedPickRole670a(query);
  let diversitySelection687B = null;
  let feasibleTours;
  if (aiRouteDiversity687BEnabled(query) && requestedDiversityRole687B) {
    diversitySelection687B = await selectDiverseRoleCandidate687B(guarded.tours, query);
    feasibleTours = diversitySelection687B?.tour ? [diversitySelection687B.tour] : [];
  } else {
    feasibleTours = roleScopedCandidatePool670a(guarded.tours, query);
  }
  const diversityDiagnostics687B = diversitySelection687B?.diagnostics || {
    enabled: aiRouteDiversity687BEnabled(query),
    version: AI_ROUTE_DIVERSITY_VERSION_687B,
    requestedRole: requestedDiversityRole687B || null,
    selectedBy: aiRouteDiversity687BEnabled(query) ? 'no-role-selection' : 'feature-disabled'
  };
  if (!feasibleTours.length) {
    return {
      tour: null,
      enrichment: null,
      routeRanking: { enabled: false, aiRouteDiversity687B: diversityDiagnostics687B, routeFeasibilityGuard: guarded.diagnostics }
    };
  }

  // GV-REC-677C: optimize the complete stop sequence before provider/date enrichment.
  // Saved/manual route orders and gateway-dependent routes are preserved. The
  // existing role assignment remains authoritative; 677C only improves feasible
  // candidates inside that already-safe pool.
  const orderOptimizationRows = feasibleTours.map((tour) => optimizeTourOrder677C(tour, query));
  const orderOptimizedTours = orderOptimizationRows.map(row => row.tour);
  const destinationValueRows = orderOptimizedTours.map((tour) => {
    const evaluation = destinationValueCandidateAdjustment677D(tour, query);
    return { tour: annotateDestinationValue677D(tour, query), evaluation };
  });
  const destinationOptimizedTours = destinationValueRows.map(row => row.tour);
  const destinationValueSummary = {
    enabled: destinationValueProximity677DEnabled(),
    version: DESTINATION_VALUE_PROXIMITY_VERSION_677D,
    candidateSetOptimization: destinationValueProximity677DEnabled(),
    candidateCount: destinationValueRows.length,
    weakCandidateCount: destinationValueRows.filter(row => row.evaluation?.qualityBand === 'weak-destination-value' || row.evaluation?.qualityBand === 'low-destination-value').length,
    candidates: destinationValueRows.slice(0, 8).map(row => ({
      route: (row.tour?.stops || []).map(stop => stop.city || stop.displayCity || stop.cityId),
      adjustment: row.evaluation?.adjustment || 0,
      qualityBand: row.evaluation?.qualityBand || null,
      reasons: row.evaluation?.reasons || [],
      originAdjacentStops: row.evaluation?.metrics?.originAdjacentStops || 0,
      dayTripRangeStops: row.evaluation?.metrics?.dayTripRangeStops || 0,
      closePairCount: row.evaluation?.metrics?.closePairCount || 0
    }))
  };
  const wholeTripOptimizationSummary = {
    enabled: wholeTripRouteOptimization677CEnabled(),
    version: WHOLE_TRIP_ROUTE_OPTIMIZATION_VERSION_677C,
    candidateSetOptimization: wholeTripRouteOptimization677CEnabled(),
    routeOrderOptimization: wholeTripRouteOptimization677CEnabled(),
    candidateCount: orderOptimizationRows.length,
    reorderedCandidateCount: orderOptimizationRows.filter(row => row.diagnostics?.changed).length,
    candidates: orderOptimizationRows.slice(0, 8).map(row => row.diagnostics)
  };

  // GV-AI-662A: route curator runs only on already budget-safe and route-feasible backend candidates.
  // An optional LLM endpoint can reorder candidates by wow/story value, but it cannot
  // invent cities, prices, dates, airports, or hotels. If no endpoint is configured,
  // the deterministic wow-curator safely improves ordering and keeps the old fallback.
  const curated = await curateCandidateTours(destinationOptimizedTours, query);
  const curatedTours = curated.tours && curated.tours.length ? curated.tours : destinationOptimizedTours;

  if (!scannerEnabled() || !routeRankingEnabled()) {
    return {
      tour: selectBudgetSafeTour(curatedTours, query),
      enrichment: null,
      routeRanking: { enabled: false, aiRouteDiversity687B: diversityDiagnostics687B, aiRouteCurator: curated.diagnostics || { enabled: false }, routeFeasibilityGuard: guarded.diagnostics, wholeTripRouteOptimization: wholeTripOptimizationSummary, destinationValueProximity: destinationValueSummary }
    };
  }
  const candidateLimit = Math.max(1, Math.min(Number(query.routeRankingCandidateLimit || 2) || 2, 3));
  const candidates = curatedTours.slice().sort((a, b) => {
    const aWhole = wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(a, query).adjustment : 0;
    const bWhole = wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(b, query).adjustment : 0;
    const aDestinationValue = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(a, query).adjustment : 0;
    const bDestinationValue = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(b, query).adjustment : 0;
    return (automaticTourCandidateScore(b, query) + bWhole + bDestinationValue) - (automaticTourCandidateScore(a, query) + aWhole + aDestinationValue);
  }).slice(0, candidateLimit);
  const enriched = [];
  for (const candidate of candidates) {
    const enrichment = await enrichTourWithCheapFlights(candidate, query);
    if (!isOverUserBudget(enrichment.tour, query)) {
      const wholeTripAdjustment = wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(enrichment.tour, query).adjustment : 0;
      const destinationValueAdjustment = destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(enrichment.tour, query).adjustment : 0;
      enriched.push({ candidate, enrichment, wholeTripAdjustment, destinationValueAdjustment, score: routeProviderEvidenceScore(enrichment, query) + wholeTripAdjustment * 100 + destinationValueAdjustment * 100 });
    }
  }
  if (!enriched.length) {
    return {
      tour: selectBudgetSafeTour(curatedTours, query),
      enrichment: null,
      routeRanking: { enabled: true, evaluatedCandidates: candidates.length, selectedWithProviderEvidence: false, aiRouteDiversity687B: diversityDiagnostics687B, aiRouteCurator: curated.diagnostics || { enabled: false }, routeFeasibilityGuard: guarded.diagnostics, wholeTripRouteOptimization: wholeTripOptimizationSummary, destinationValueProximity: destinationValueSummary }
    };
  }
  enriched.sort((a, b) => b.score - a.score || totalEstimateUsdFromTour(a.enrichment.tour, query) - totalEstimateUsdFromTour(b.enrichment.tour, query));
  return {
    tour: enriched[0].candidate,
    enrichment: enriched[0].enrichment,
    routeRanking: {
      enabled: true,
      evaluatedCandidates: candidates.length,
      selectedWithProviderEvidence: true,
      selectedScore: Math.round(enriched[0].score),
      selectedWholeTripAdjustment: Number(enriched[0].wholeTripAdjustment || 0),
      selectedDestinationValueAdjustment: Number(enriched[0].destinationValueAdjustment || 0),
      aiRouteDiversity687B: diversityDiagnostics687B,
      aiRouteCurator: curated.diagnostics || { enabled: false },
      routeFeasibilityGuard: guarded.diagnostics,
      wholeTripRouteOptimization: wholeTripOptimizationSummary,
      destinationValueProximity: destinationValueSummary
    }
  };
}

async function attemptBudgetSafeRouteRecovery669c(routeQuery = {}, liveVerification = {}) {
  if (!budgetSafeRouteRecovery669cEnabled()) return null;
  const currentStopCap = Math.max(1, maxStopsForTrip(routeQuery, liveVerification?.tour || {}));
  const attempt = budgetRecoveryAttempt669c(routeQuery);
  if (currentStopCap <= 1 || attempt >= 3) return null;

  const nextStopCap = currentStopCap - 1;
  const recovered = await getGeneratedTour({
    ...routeQuery,
    maxStops: String(nextStopCap),
    __budgetRecoveryAttempt669c: String(attempt + 1),
    __budgetRecoveryOriginalStopCap669c: String(routeQuery.__budgetRecoveryOriginalStopCap669c || currentStopCap)
  });

  if (!recovered || recovered.supported !== true || !recovered.tour) return null;
  return {
    ...recovered,
    diagnostics: {
      ...(recovered.diagnostics || {}),
      budgetSafeRouteRecovery: {
        enabled: true,
        version: 'GV-PROD-669C',
        reason: 'provider-verified-route-over-budget',
        originalStopCap: Number(routeQuery.__budgetRecoveryOriginalStopCap669c || currentStopCap),
        recoveredStopCap: nextStopCap,
        attempts: attempt + 1,
        thresholdsRelaxed: false,
        originalProviderVerification: liveVerification?.summary || null
      }
    }
  };
}

async function getGeneratedTourCore(query = {}) {
  // GV-PERF-R3: request-local response diagnostics only. Stage durations are
  // monotonic wall time; selection may already include provider/date enrichment.
  const startedR3 = process.hrtime.bigint();
  const elapsedR3 = start => Number(process.hrtime.bigint() - start) / 1e6;
  const performanceR3 = {
    version: 'GV-PERF-R3',
    globalRouteGraphMs: 0,
    legacyRouteEngineMs: 0,
    candidatePreparationMs: 0,
    routeSelectionMs: 0,
    initial684BMs: 0,
    cheapFlightEnrichmentMs: 0,
    cheapFlightEnrichmentReused: false,
    publicLiveFare684AMs: 0,
    liveProviderVerificationMs: 0,
    finalizationMs: 0,
    totalMs: 0
  };
  // GV-PERF-R4 narrows the two broad R3 hotspots without changing behavior.
  const performanceR4 = {
    version: 'GV-PERF-R4',
    firstProviderScanMs: 0,
    secondProviderScansMs: 0,
    secondProviderScanCount: 0,
    providerCandidateBuildMs: 0,
    deterministicFallbackMs: 0,
    postLive684BRescueMs: 0,
    rescueProviderRequests: 0,
    budgetRecoveryMs: 0,
    visualizerMs: 0,
    finalGuardMs: 0,
    responseAssemblyMs: 0
  };
  let candidatePreparationStartedR3 = null;
  let finalizationStartedR3 = null;
  // Keep early returns and exceptions inside the existing orchestration. The
  // outer response decoration also measures fallback/recursive wall time in totalMs.
  const resultR3 = await (async () => {
  if (!generatedTourEnabled()) {
    return { ok: true, supported: false, reason: 'feature-disabled', requiredFlag: 'ENABLE_GENERATED_TOUR_651A=true' };
  }
  query = prepareFlexibleLeadTimeQuery680BR1(query);
  let durationDecision674A = resolveAdaptiveDuration674A(query);
  const pace680BR1 = normalizeTravelPace680BR1(query);
  if (durationDecision674A.mode === 'adaptive' && pace680BR1 === 'relaxed') {
    durationDecision674A = { ...durationDecision674A, nights: Math.min(21, durationDecision674A.nights + 2), preferenceAdjustment: 'relaxed-pace-added-two-nights' };
  }
  const durationQuery = {
    ...query,
    totalNights: String(durationDecision674A.nights),
    nights: String(durationDecision674A.nights),
    adaptiveDuration: durationDecision674A.mode === 'adaptive' ? 'true' : 'false'
  };
  const stopCap = maxStopsForTrip(durationQuery);
  const requestedMaxStops = Number(query.maxStops ?? query.stops);
  let preferenceStopCap = stopCap;
  if (pace680BR1 === 'relaxed') preferenceStopCap = Math.max(2, stopCap - 1);
  if (pace680BR1 === 'see-more') preferenceStopCap = stopCap;
  const inferredTheme680BR1 = preferenceTheme680BR1(query);
  const routeQuery = {
    ...durationQuery,
    ...(inferredTheme680BR1 && !query.theme ? { theme: inferredTheme680BR1 } : {}),
    ...(guardEnabled() ? {
      maxStops: Number.isFinite(requestedMaxStops) && requestedMaxStops > 0
        ? String(Math.min(preferenceStopCap, Math.round(requestedMaxStops)))
        : String(preferenceStopCap)
    } : {}),
    durationDecision674A,
    recommendationScope: query.recommendationScope || 'generated-tour',
    mode: 'generated-tour'
  };
  const party = normalizeParty(routeQuery);
  routeQuery.adults = String(party.adults);
  routeQuery.children = String(party.children);
  routeQuery.infants = String(party.infants);
  routeQuery.passengers = String(party.travellers);
  routeQuery.rooms = String(party.rooms);

  // GV-GLOBAL-665B generates provider-informed candidate routes on demand from the unified global
  // city/airport graph for every origin. The legacy curated route engine remains
  // available and both candidate sets are validated before AI ranking.
  const graphEnabledR3 = globalRouteGraphEnabled();
  const graphStartedR3 = process.hrtime.bigint();
  const graph = graphEnabledR3
    ? await generateProviderDrivenGlobalRouteCandidates(routeQuery)
    : { tours: [], diagnostics: { enabled: false, version: GLOBAL_ROUTE_GRAPH_VERSION } };

  performanceR3.globalRouteGraphMs = graphEnabledR3 ? elapsedR3(graphStartedR3) : 0;
  const graphPerformanceR4 = graph?.diagnostics?.performanceR4 || {};
  performanceR4.firstProviderScanMs = Number(graphPerformanceR4.firstProviderScanMs || 0);
  performanceR4.secondProviderScansMs = Number(graphPerformanceR4.secondProviderScansMs || 0);
  performanceR4.secondProviderScanCount = Number(graphPerformanceR4.secondProviderScanCount || 0);
  performanceR4.providerCandidateBuildMs = Number(graphPerformanceR4.providerCandidateBuildMs || 0);
  performanceR4.deterministicFallbackMs = Number(graphPerformanceR4.deterministicFallbackMs || 0);

  let base;
  const legacyStartedR3 = process.hrtime.bigint();
  try {
    base = await getMultiCityTours(routeQuery);
    performanceR3.legacyRouteEngineMs = elapsedR3(legacyStartedR3);
  } catch (error) {
    performanceR3.legacyRouteEngineMs = elapsedR3(legacyStartedR3);
    if (Array.isArray(graph.tours) && graph.tours.length) {
      base = {
        ok: true,
        supported: true,
        requested: { origin: graph.origin || null },
        tours: [],
        diagnostics: {
          legacyRouteEngineError: { code: error.code || error.name || 'ROUTE_ENGINE_ERROR', message: error.message || 'Base route engine could not build this origin.' }
        }
      };
    } else {
      const fallback = await globalFallbackResponse(routeQuery, 'base-route-engine-error', {
        code: error.code || error.name || 'ROUTE_ENGINE_ERROR',
        message: error.message || 'Base route engine could not build this origin.'
      });
      if (fallback) return fallback;
      throw error;
    }
  }

  candidatePreparationStartedR3 = process.hrtime.bigint();
  const legacyTours = Array.isArray(base.tours) ? base.tours : [];
  const graphTours = Array.isArray(graph.tours) ? graph.tours : [];
  const combined = [];
  const entryBlockedCandidates = [];
  const seenRoutes = new Set();
  for (const candidate of [...graphTours, ...legacyTours]) {
    if (!candidate) continue;
    if (!allTourStopsProductionActive(candidate)) continue;
    const stops = Array.isArray(candidate.stops) ? candidate.stops : [];
    const key = stops.map(stop => String(stop.airportCode || stop.code || stop.cityId || stop.city || '').toUpperCase()).join('>');
    if (key && seenRoutes.has(key)) continue;
    if (key) seenRoutes.add(key);
    const candidateEntryEligibility = recommendationEligibility(candidate, routeQuery);
    if (candidateEntryEligibility.hardBlocked) {
      entryBlockedCandidates.push({ routeKey: key, summary: candidateEntryEligibility.summary, checks: candidateEntryEligibility.checks.filter(check => check.hardBlock) });
      continue;
    }
    combined.push(priceTourForParty({ ...candidate, entryEligibility: candidateEntryEligibility }, routeQuery));
  }

  if (!combined.length && entryBlockedCandidates.length) {
    return {
      ok: true,
      supported: false,
      reason: 'no-entry-eligible-route',
      message: 'Available routes conflict with a current authoritative entry restriction for the saved passport profile. Try another region, update the profile, or choose a different passport where legally applicable.',
      tour: null,
      tours: [],
      entryEligibility: { version: ENTRY_ELIGIBILITY_VERSION, overallStatus: 'blocked', hardBlocked: true, blockedCandidates: entryBlockedCandidates.slice(0, 8) },
      diagnostics: { generatedTourSelected: false, entryEligibilityVersion: ENTRY_ELIGIBILITY_VERSION, entryBlockedCandidateCount: entryBlockedCandidates.length }
    };
  }

  let smartDurationDecision677A = durationDecision674A?.version === SMART_DURATION_VERSION_677A ? durationDecision674A : null;
  if (smartDurationFlightSelection677AEnabled() && durationDecision674A.mode === 'adaptive' && combined.length && !query.__smartDurationDecision677A) {
    const previewSafe = combined.filter(tour => !isOverUserBudget(tour, routeQuery));
    const previewGuard = guardCandidateTours(previewSafe, routeQuery);
    const previewPool = roleScopedCandidatePool670a(previewGuard.tours, routeQuery);
    const previewTour = selectBudgetSafeTour(previewPool, routeQuery);
    if (previewTour) {
      smartDurationDecision677A = resolveSmartDuration677A(previewTour, routeQuery, durationDecision674A);
      if (smartDurationDecision677A.nights !== durationDecision674A.nights) {
        performanceR3.candidatePreparationMs = elapsedR3(candidatePreparationStartedR3);
        candidatePreparationStartedR3 = null;
        const refinedResponseR3 = await getGeneratedTour({
          ...query,
          __smartDurationDecision677A: smartDurationDecision677A,
          __smartDurationRefinementPass677A: '1'
        });
        const refinedTimingR3 = refinedResponseR3.diagnostics?.performanceR3;
        if (refinedTimingR3) {
          // The refinement runs before selection. Preserve the selected pass's
          // timings and include both sequential route-generation/preparation passes.
          Object.assign(performanceR3, refinedTimingR3, {
            globalRouteGraphMs: performanceR3.globalRouteGraphMs + refinedTimingR3.globalRouteGraphMs,
            legacyRouteEngineMs: performanceR3.legacyRouteEngineMs + refinedTimingR3.legacyRouteEngineMs,
            candidatePreparationMs: performanceR3.candidatePreparationMs + refinedTimingR3.candidatePreparationMs
          });
        }
        const refinedTimingR4 = refinedResponseR3.diagnostics?.performanceR4;
        if (refinedTimingR4) {
          Object.assign(performanceR4, refinedTimingR4, {
            firstProviderScanMs: performanceR4.firstProviderScanMs + refinedTimingR4.firstProviderScanMs,
            secondProviderScansMs: performanceR4.secondProviderScansMs + refinedTimingR4.secondProviderScansMs,
            secondProviderScanCount: performanceR4.secondProviderScanCount + refinedTimingR4.secondProviderScanCount,
            providerCandidateBuildMs: performanceR4.providerCandidateBuildMs + refinedTimingR4.providerCandidateBuildMs,
            deterministicFallbackMs: performanceR4.deterministicFallbackMs + refinedTimingR4.deterministicFallbackMs
          });
        }
        return refinedResponseR3;
      }
      routeQuery.smartDurationDecision677A = smartDurationDecision677A;
    }
  }

  performanceR3.candidatePreparationMs = elapsedR3(candidatePreparationStartedR3);
  candidatePreparationStartedR3 = null;
  const selectionStartedR3 = process.hrtime.bigint();
  let selection = await selectTourWithOptionalProviderRanking(combined, routeQuery);
  performanceR3.routeSelectionMs = elapsedR3(selectionStartedR3);
  let selectedTour = selection?.tour ? (guardEnabled() ? normalizeAirportIntegrity(selection.tour, routeQuery) : selection.tour) : null;

  // GV-REC-684B: planning-only role assignment can accidentally hide a genuinely
  // affordable flight trip (for example, returning only a regional ground route).
  // For default / balance / memorable lanes, inspect at most two plausible flight
  // candidates and require complete 684A exact-date LIVE evidence before rescuing
  // one into the result. Lowest-cost is intentionally left alone so a cheaper ground
  // trip can remain the true lowest-cost option.
  const discoveryStartedR3 = process.hrtime.bigint();
  let affordableFlightDiscovery684B = await discoverAffordableFlightTour684B(
    combined,
    selectedTour,
    routeQuery,
    {
      enrichTour: enrichTourWithCheapFlights,
      applyLiveFare: (tour, q) => applyPublicLiveFarePilot684A(tour, q),
      isOverBudget: isOverUserBudgetStrict684BR3,
      normalizeTour: (tour, q) => guardEnabled() ? normalizeAirportIntegrity(tour, q) : tour,
      totalUsd: totalEstimateUsdFromTour,
      budgetCeiling: budgetCeilingUsd,
      scoreCandidate: affordableFlightDiscoveryCandidateScore684B
    }
  );
  performanceR3.initial684BMs = elapsedR3(discoveryStartedR3);
  if (affordableFlightDiscovery684B.summary?.applied && affordableFlightDiscovery684B.tour) {
    const requestedDiscoveryRole684B = requestedPickRole670a(routeQuery);
    selectedTour = requestedDiscoveryRole684B
      ? {
          ...affordableFlightDiscovery684B.tour,
          sourceTourRole684B: tourRole670a(affordableFlightDiscovery684B.tour) || null,
          tourRole: requestedDiscoveryRole684B,
          tourRoleLabel: pickRoleLabel670a(requestedDiscoveryRole684B),
          recommendationLabel: pickRoleLabel670a(requestedDiscoveryRole684B)
        }
      : affordableFlightDiscovery684B.tour;
    selection = {
      ...(selection || {}),
      tour: selectedTour,
      enrichment: { ...(affordableFlightDiscovery684B.enrichment || {}), tour: selectedTour },
      routeRanking: {
        ...(selection?.routeRanking || {}),
        affordableFlightDiscovery684B: affordableFlightDiscovery684B.summary
      }
    };
  }

  if (!selectedTour) {
    const fallback = await globalFallbackResponse(routeQuery, 'base-routes-exceeded-user-budget', {
      noFeasibleTour: base.noFeasibleTour || { reason: 'base-routes-exceeded-user-budget' },
      diagnostics: base.diagnostics || null
    });
    if (fallback) {
      return {
        ...fallback,
        diagnostics: {
          ...(fallback.diagnostics || {}),
          affordableFlightDiscovery684B: affordableFlightDiscovery684B.summary || { ...status684B(), attempted: false, applied: false, reason: 'not-run' }
        }
      };
    }
    return {
      ok: true,
      supported: true,
      version: GENERATED_TOUR_VERSION,
      mode: 'generated-tour',
      requested: base.requested || {},
      tour: null,
      tours: [],
      noFeasibleTour: base.noFeasibleTour || { reason: 'no-generated-tour' },
      diagnostics: { ...(base.diagnostics || {}), generatedTourSelected: false, affordableFlightDiscovery684B: affordableFlightDiscovery684B.summary || { ...status684B(), attempted: false, applied: false, reason: 'not-run' } }
    };
  }

  let enrichment = selection?.enrichment;
  performanceR3.cheapFlightEnrichmentReused = Boolean(enrichment);
  if (enrichment && exactDateWindow669d(routeQuery)) {
    enrichment = await enrichFinalSelectedSchedule(enrichment.tour, routeQuery, enrichment);
  }
  if (!enrichment) {
    const enrichmentStartedR3 = process.hrtime.bigint();
    enrichment = await enrichFinalSelectedSchedule(selectedTour, routeQuery);
    performanceR3.cheapFlightEnrichmentMs = elapsedR3(enrichmentStartedR3);
  }
  if (isOverUserBudget(enrichment.tour, routeQuery) && !enrichment.selectedScheduleLiveFare?.summary?.applied) {
    enrichment = {
      selectedScheduleLiveFare: enrichment.selectedScheduleLiveFare ? { ...enrichment.selectedScheduleLiveFare,
        tour: exactDateWindow669d(routeQuery) ? applyExactDateWindow669d(selectedTour, routeQuery) : selectedTour } : null,
      tour: exactDateWindow669d(routeQuery) ? applyExactDateWindow669d(selectedTour, routeQuery) : selectedTour,
      summary: {
        enabled: scannerEnabled(),
        version: 'GV-TOUR-653A-R1',
        scannedLegCount: enrichment.summary?.scannedLegCount || 0,
        liveProviderCallsMade: enrichment.summary?.liveProviderCallsMade || 0,
        skippedOverBudgetCount: (enrichment.summary?.skippedOverBudgetCount || 0) + 1,
        source: 'budget-safe-base-route-with-provider-prices-held-back',
        rawFlightSearchHiddenFromUser: true,
        budgetGuardrail: 'provider prices were not applied because the combined route would exceed the user budget'
      }
    };
  }
  const publicLiveFareStartedR3 = process.hrtime.bigint();
  const publicLiveFare684A = enrichment.selectedScheduleLiveFare || await applyPublicLiveFarePilot684A(enrichment.tour, routeQuery);
  performanceR3.publicLiveFare684AMs = elapsedR3(publicLiveFareStartedR3);
  // GV-FLIGHT-IGNAV-002: when Duffel 684A did not price the final schedule
  // (e.g. a non-pilot origin), try atomic Ignav live fares before verification.
  let ignavLiveFares = { tour: publicLiveFare684A.tour, summary: { ...ignavLiveFareStatus(), attempted: false, applied: false, reason: 'duffel-684a-applied-or-ignav-disabled' } };
  if (publicLiveFare684A.summary?.applied !== true && ignavLiveFareStatus().enabled) {
    try { ignavLiveFares = await applyIgnavLiveFares(publicLiveFare684A.tour, routeQuery); }
    catch (_) { ignavLiveFares = { tour: publicLiveFare684A.tour, summary: { ...ignavLiveFareStatus(), attempted: true, applied: false, reason: 'ignav-unexpected-error-fail-closed' } }; }
  }
  const verificationStartedR3 = process.hrtime.bigint();
  const liveVerification = await verifyTourWithLiveProviders(ignavLiveFares.tour, routeQuery);
  // GV-HOTEL-NUITEE-WL-001: live Nuitee hotel rates + White Label hand-off,
  // applied per stop after Agoda verification; failures keep prior stays.
  let nuiteeLiveStays = { tour: liveVerification.tour, summary: { ...nuiteeLiveStaysStatus(), attempted: false, applied: false, reason: 'disabled' } };
  if (nuiteeLiveStaysStatus().enabled) {
    try { nuiteeLiveStays = await applyNuiteeLiveStays(liveVerification.tour, routeQuery); }
    catch (_) { nuiteeLiveStays = { tour: liveVerification.tour, summary: { ...nuiteeLiveStaysStatus(), attempted: true, applied: false, reason: 'nuitee-unexpected-error' } }; }
  }
  performanceR3.liveProviderVerificationMs = elapsedR3(verificationStartedR3);
  // Includes existing post-verification rescue/recovery, when taken, as well as
  // budget checks, visualizer, guard, entry decoration and response assembly.
  finalizationStartedR3 = process.hrtime.bigint();
  enrichment = {
    ...enrichment,
    tour: nuiteeLiveStays.tour,
    liveProviderVerification: liveVerification.summary,
    publicLiveFarePilot684A: publicLiveFare684A.summary,
    ignavLiveFares: ignavLiveFares.summary,
    nuiteeLiveStays: nuiteeLiveStays.summary
  };
  const strictLiveBudgetFit684BR3 = strictBudgetFit684BR3(enrichment.tour, routeQuery);
  let routeStillOverBudgetAfterLive684B = Boolean(
    liveVerification.summary?.overBudget
      || publicLiveFare684A.summary?.overBudget
      || (publicLiveFare684A.summary?.applied === true && strictLiveBudgetFit684BR3.overBudget === true)
      || (ignavLiveFares.summary?.applied === true && strictLiveBudgetFit684BR3.overBudget === true)
      || (nuiteeLiveStays.summary?.applied === true && strictLiveBudgetFit684BR3.overBudget === true)
  );
  if (routeStillOverBudgetAfterLive684B && affordableFlightDiscovery684B.summary?.reason === '684b-selected-route-already-has-flight') {
    const postLive684BRescueStartedR4 = process.hrtime.bigint();
    // GV-REC-684B-R3 preserves R2 rescue: the selected planning route may already contain flights, so
    // R1 intentionally skipped discovery. If 684A then proves that selected route
    // is over budget, give the bounded shortlist one chance to rescue a DIFFERENT
    // flight-bearing route using complete exact-date live evidence. This is the
    // Toronto C$1,500 failure mode: do not stop at the first flight route merely
    // because it had flights before its real fare was known.
    const overBudgetFlightRescue684B = await discoverAffordableFlightTour684B(
      combined,
      selectedTour,
      routeQuery,
      {
        enrichTour: enrichTourWithCheapFlights,
        applyLiveFare: (tour, q) => applyPublicLiveFarePilot684A(tour, q),
        isOverBudget: isOverUserBudgetStrict684BR3,
        normalizeTour: (tour, q) => guardEnabled() ? normalizeAirportIntegrity(tour, q) : tour,
        totalUsd: totalEstimateUsdFromTour,
        budgetCeiling: budgetCeilingUsd,
        scoreCandidate: affordableFlightDiscoveryCandidateScore684B,
        allowSelectedFlightFallback: true
      }
    );
    affordableFlightDiscovery684B = overBudgetFlightRescue684B;
    performanceR4.rescueProviderRequests = Number(overBudgetFlightRescue684B.summary?.providerRequests || 0);
    if (overBudgetFlightRescue684B.summary?.applied && overBudgetFlightRescue684B.tour) {
      const requestedDiscoveryRole684B = requestedPickRole670a(routeQuery);
      const rescuedSelectedTour684B = requestedDiscoveryRole684B
        ? {
            ...overBudgetFlightRescue684B.tour,
            sourceTourRole684B: tourRole670a(overBudgetFlightRescue684B.tour) || null,
            tourRole: requestedDiscoveryRole684B,
            tourRoleLabel: pickRoleLabel670a(requestedDiscoveryRole684B),
            recommendationLabel: pickRoleLabel670a(requestedDiscoveryRole684B)
          }
        : overBudgetFlightRescue684B.tour;
      const rescuedVerification684B = await verifyTourWithLiveProviders(rescuedSelectedTour684B, routeQuery);
      const rescuedOverBudget684B = Boolean(rescuedVerification684B.summary?.overBudget || isOverUserBudgetStrict684BR3(rescuedVerification684B.tour, routeQuery));
      if (!rescuedOverBudget684B) {
        selectedTour = rescuedSelectedTour684B;
        enrichment = {
          ...(overBudgetFlightRescue684B.enrichment || {}),
          tour: rescuedVerification684B.tour,
          liveProviderVerification: rescuedVerification684B.summary,
          publicLiveFarePilot684A: overBudgetFlightRescue684B.enrichment?.publicLiveFarePilot684A || null,
          affordableFlightDiscovery684B: overBudgetFlightRescue684B.summary
        };
        selection = {
          ...(selection || {}),
          tour: selectedTour,
          enrichment,
          routeRanking: {
            ...(selection?.routeRanking || {}),
            affordableFlightDiscovery684B: overBudgetFlightRescue684B.summary
          }
        };
        routeStillOverBudgetAfterLive684B = false;
      }
    }
    performanceR4.postLive684BRescueMs = elapsedR3(postLive684BRescueStartedR4);
  }
  if (routeStillOverBudgetAfterLive684B) {
    const budgetVerification = publicLiveFare684A.summary?.overBudget && !liveVerification.summary?.overBudget
      ? { ...liveVerification, summary: { ...liveVerification.summary, overBudget: true, budgetClaim: 'over-budget-after-684a-live-fare', publicLiveFarePilot684A: publicLiveFare684A.summary } }
      : liveVerification;
    const budgetRecoveryStartedR4 = process.hrtime.bigint();
    const recovered = await attemptBudgetSafeRouteRecovery669c(routeQuery, budgetVerification);
    performanceR4.budgetRecoveryMs = elapsedR3(budgetRecoveryStartedR4);
    if (recovered) return recovered;
    return {
      ok: true,
      supported: false,
      reason: 'provider-verified-route-over-budget',
      message: 'Provider evidence increased the route above the entered budget. Please regenerate or increase the budget.',
      tour: null,
      tours: [],
      noFeasibleTour: { reason: 'provider-verified-route-over-budget' },
      diagnostics: {
        generatedTourSelected: false,
        liveProviderVerification: liveVerification.summary,
        publicLiveFarePilot684A: publicLiveFare684A.summary,
        affordableFlightDiscovery684B: affordableFlightDiscovery684B.summary || { ...status684B(), attempted: false, applied: false, reason: 'not-run' }
      }
    };
  }
  const visualizerStartedR4 = process.hrtime.bigint();
  const exactPreservedTour = exactDateWindow669d(routeQuery)
    ? recomputeTourTotals(applyExactDateWindow669d(enrichment.tour, routeQuery), routeQuery)
    : enrichment.tour;
  const visualizerTour = buildVisualizerTour(guardEnabled() ? normalizeAirportIntegrity(exactPreservedTour, routeQuery) : exactPreservedTour, routeQuery, enrichment);
  performanceR4.visualizerMs = elapsedR3(visualizerStartedR4);
  const finalGuardStartedR4 = process.hrtime.bigint();
  const finalGuard = evaluateTour(visualizerTour, routeQuery);
  performanceR4.finalGuardMs = elapsedR3(finalGuardStartedR4);
  if (!finalGuard.accepted) {
    return {
      ok: true,
      supported: false,
      reason: 'no-route-passed-feasibility-guard',
      message: 'No route passed the trip-length, geographic, and airport checks. Try fewer stops or a longer trip.',
      tour: null,
      tours: [],
      noFeasibleTour: { reason: 'no-route-passed-feasibility-guard' },
      diagnostics: {
        generatedTourSelected: false,
        routeFeasibilityGuard: {
          enabled: true,
          version: GUARD_VERSION,
          accepted: false,
          reasons: finalGuard.reasons,
          metrics: finalGuard.metrics,
          warnings: finalGuard.warnings
        }
      }
    };
  }
  const guardedVisualizerTour = decoratePickTour670a(finalGuard.tour, routeQuery);
  const finalDurationDecision677A = smartDurationDecision677A || durationDecision674A;
  guardedVisualizerTour.adaptiveDurationDecision = finalDurationDecision677A;
  guardedVisualizerTour.smartDurationDecision = smartDurationDecision677A || null;
  guardedVisualizerTour.entryEligibility = recommendationEligibility(guardedVisualizerTour, routeQuery);
  if (guardedVisualizerTour?.itineraryDatePlan?.consistent === false) {
    return {
      ok: true,
      supported: false,
      reason: 'stale-or-mixed-itinerary-dates',
      message: 'The route dates could not be synchronized safely. Please regenerate the tour.',
      tour: null,
      tours: [],
      diagnostics: {
        generatedTourSelected: false,
        itineraryDatePlan: guardedVisualizerTour.itineraryDatePlan
      }
    };
  }
  const strictFinalBudgetFitMain684BR3 = strictBudgetFit684BR3(guardedVisualizerTour, routeQuery);
  const strictPilotGuardRequiredMain684BR3 = Boolean(
    enrichment?.publicLiveFarePilot684A?.applied === true
      || affordableFlightDiscovery684B?.summary?.applied === true
  );
  if ((strictPilotGuardRequiredMain684BR3 && strictFinalBudgetFitMain684BR3.overBudget === true) || isOverUserBudget(guardedVisualizerTour, routeQuery)) {
    return {
      ok: true,
      supported: false,
      reason: 'no-generated-tour-within-budget',
      message: 'No strong route found within this budget. Try increasing the budget, reducing stops, or choosing a shorter trip.',
      tour: null,
      tours: [],
      noFeasibleTour: { reason: 'no-generated-tour-within-budget' },
      diagnostics: {
        generatedTourSelected: false,
        globalFallbackUsed: false,
        globalFallbackReason: 'final-generated-route-budget-guardrail',
        budgetGuardrail: 'generated-route-exceeded-user-budget',
        overBudgetEstimateUsd: totalEstimateUsdFromTour(guardedVisualizerTour, routeQuery),
        budgetCeilingUsd: budgetCeilingUsd(guardedVisualizerTour, routeQuery),
        strictCurrencyBudgetFit684BR3: strictFinalBudgetFitMain684BR3
      }
    };
  }
  const responseAssemblyStartedR4 = process.hrtime.bigint();
  const finalResponseR4 = {
    ok: true,
    supported: true,
    version: GENERATED_TOUR_VERSION,
    mode: 'generated-tour-visualizer',
    requested: base.requested || {},
    pricingPolicy: {
      aiRouteDiversity687B: selection?.routeRanking?.aiRouteDiversity687B ? { enabled: selection.routeRanking.aiRouteDiversity687B.enabled, version: selection.routeRanking.aiRouteDiversity687B.version, selectedBy: selection.routeRanking.aiRouteDiversity687B.selectedBy } : null,
      aiRouteCurator: selection?.routeRanking?.aiRouteCurator ? { enabled: selection.routeRanking.aiRouteCurator.enabled, selectedBy: selection.routeRanking.aiRouteCurator.selectedBy } : null,
      source: scannerEnabled() ? (automaticCheapDateTourBuilderEnabled() ? 'automatic-provider-cheap-date-tour-builder+provider-driven-global-route-graph-665b' : (scanner650BEnabled() ? 'provider-backed-six-month-cheapest-one-way-date-scanner-657a' : 'cheap-one-way-scanner-with-planning-fallback')) : 'planning-fallback-scanner-disabled',
      userVisibleRawFlightSearch: false,
      providerVerificationRequiredBeforeBooking: true,
      liveProviderVerification: { enabled: liveProviderVerificationEnabled(), version: LIVE_PROVIDER_VERIFICATION_VERSION, summary: enrichment.liveProviderVerification || null },
      publicLiveFarePilot684A: { version: VERSION_684A, status: status684A(), summary: enrichment.publicLiveFarePilot684A || null },
      affordableFlightDiscovery684B: { version: VERSION_684B, status: status684B(), summary: enrichment.affordableFlightDiscovery684B || affordableFlightDiscovery684B?.summary || null },
      passengerRoomPricing: {
        enabled: true,
        version: PRICING_INTEGRITY_VERSION,
        party: normalizeParty(routeQuery),
        rule: 'flight and public-transfer amounts scale by travellers; stay estimates scale by required room count'
      }
    },
    bookingPolicy: {
      version: 'GV-LINK-663A+GV-GLOBAL-665B+GV-MVP-666A+GV-DATE-666B+GV-LIVE-667B',
      flightLinks: 'provider ticket link when available; otherwise prefilled Aviasales one-way comparison',
      hotelLinks: 'specific Agoda hotel when available; otherwise prefilled Agoda city search',
      exactBookablePriceClaimedOnlyWithProviderEvidence: true,
      finalPriceRequiresPartnerConfirmation: true
    },
    tour: guardedVisualizerTour,
    tours: [guardedVisualizerTour],
    entryEligibility: guardedVisualizerTour.entryEligibility,
    diagnostics: {
      ...(base.diagnostics || {}),
      globalRouteGraph: graph.diagnostics || { enabled: false, version: GLOBAL_ROUTE_GRAPH_VERSION },
      generatedTourSelected: true,
      entryEligibilityVersion: ENTRY_ELIGIBILITY_VERSION,
      entryBlockedCandidateCount: entryBlockedCandidates.length,
      globalFallbackUsed: false,
      mapFirstThreePicks: {
        enabled: mapFirstThreePicks670aEnabled(),
        version: 'GV-UX-670A',
        requestedRole: requestedPickRole670a(routeQuery) || null,
        roleMatched: guardedVisualizerTour?.pickRoleMatched !== false
      },
      aiAssistedRouteDiversity687B: {
        enabled: aiRouteDiversity687BEnabled(routeQuery),
        version: AI_ROUTE_DIVERSITY_VERSION_687B,
        requestedRole: requestedPickRole670a(routeQuery) || null,
        selection: selection?.routeRanking?.aiRouteDiversity687B || guardedVisualizerTour?.aiAssistedRouteDiversity687B || null,
        safetyBoundary: 'AI may rank only already-valid candidate IDs; deterministic budget, route, entry and provider evidence remain authoritative'
      },
      quality680BR1: {
        version: 'GV-QUALITY-680B-R1',
        recommendationScopePreserved: routeQuery.recommendationScope,
        automaticLeadTime: routeQuery.__leadTime680BR1 || null,
        preferences: {
          travelPace: normalizeTravelPace680BR1(routeQuery),
          flightPreference: normalizeFlightPreference680BR1(routeQuery),
          priorities: preferenceKeys680BR1(routeQuery),
          inferredTheme: routeQuery.theme || null,
          maxStopsAfterPace: Number(routeQuery.maxStops || 0) || null
        }
      },
      adaptiveDuration: finalDurationDecision677A,
      smartDuration: smartDurationDecision677A || null,
      smartFlightSelection: {
        enabled: smartFlightDateSelection677BEnabled() || smartDurationFlightSelection677AEnabled(),
        version: smartFlightDateIntegrity677BR1Enabled() && smartFlightDateSelection677BEnabled() ? SMART_FLIGHT_DATE_INTEGRITY_VERSION_677B_R1 : (smartFlightDateSelection677BEnabled() ? SMART_FLIGHT_DATE_SELECTION_VERSION_677B : SMART_DURATION_VERSION_677A),
        policy: smartFlightDateSelection677BEnabled()
          ? (enrichment?.summary?.wholeTripDateOptimization?.applied
            ? `681B-P2 compares complete synchronized schedules within the ${automaticLegWindowDays(routeQuery, 0)}-day flexible window; every flight leg must have exact-date provider evidence, while hotel, ground and access amounts remain planning estimates`
            : (smartFlightDateIntegrity677BR1Enabled()
              ? `provider-backed options balance fare, duration, connections, useful travel time and full-trip budget pressure; the first trip departure may shift within the ${automaticLegWindowDays(routeQuery, 0)}-day flexible window, while downstream legs remain on the canonical stay cadence`
              : 'provider-backed options may shift route cadence by up to three days and balance fare, duration, connections, useful travel time and full-trip budget pressure; exact user dates remain protected'))
          : 'provider-backed flight observations balance fare, duration, connection count and timing while preserving budget guardrails'
      },
      smartFlightQualityGuardrails: {
        enabled: smartRouteRelativeFlightQuality677BR3Enabled() || smartFlightQualityGuardrails677BR2Enabled(),
        version: smartRouteRelativeFlightQuality677BR3Enabled() ? SMART_FLIGHT_ROUTE_RELATIVE_QUALITY_VERSION_677B_R3 : (smartFlightQualityGuardrails677BR2Enabled() ? SMART_FLIGHT_QUALITY_GUARDRAIL_VERSION_677B_R2 : null),
        policy: smartRouteRelativeFlightQuality677BR3Enabled()
          ? 'route-relative flight quality thresholds compare observed journey duration against a direct-ish distance baseline; inefficient short/medium-haul observations are excluded from confident smart ranking or labelled as limited provider evidence; R2 budget and honesty guardrails remain preserved'
          : (smartFlightQualityGuardrails677BR2Enabled() ? 'avoid presenting severely inefficient provider observations as smart choices; use route-distance and observed-duration guardrails; preserve canonical date when all observed options are poor; label limited provider evidence honestly' : null)
      },
      smartFlightDateSelection: {
        enabled: smartFlightDateSelection677BEnabled(),
        version: smartFlightDateIntegrity677BR1Enabled() && smartFlightDateSelection677BEnabled() ? SMART_FLIGHT_DATE_INTEGRITY_VERSION_677B_R1 : SMART_FLIGHT_DATE_SELECTION_VERSION_677B,
        maxAutomaticDateShiftDays: automaticLegWindowDays(routeQuery, 0),
        firstLegMaxAutomaticDateShiftDays: automaticLegWindowDays(routeQuery, 0),
        downstreamLegMaxAutomaticDateShiftDays: automaticLegWindowDays(routeQuery, 1),
        independentDownstreamDateShifts: !(smartFlightDateIntegrity677BR1Enabled() && smartFlightDateSelection677BEnabled()),
        routeOrderOptimization: wholeTripRouteOptimization677CEnabled(),
        policy: enrichment?.summary?.wholeTripDateOptimization?.applied
          ? `681B-P2 moves the complete synchronized schedule together: the first departure may shift within ${automaticLegWindowDays(routeQuery, 0)} days, and every downstream flight date is derived from the preserved city-night cadence rather than shifted independently`
          : (wholeTripRouteOptimization677CEnabled()
            ? `677C compares the complete feasible route and stop order before provider/date enrichment; 681B-P1 permits provider-backed movement only on the first departure within a ${automaticLegWindowDays(routeQuery, 0)}-day window so downstream city-night cadence remains intact`
            : (smartFlightDateIntegrity677BR1Enabled() && smartFlightDateSelection677BEnabled()
              ? `681B-P1 permits provider-backed date movement only on the initial departure within a ${automaticLegWindowDays(routeQuery, 0)}-day window; all later legs stay on the established city-night cadence so optimization cannot silently add nights or create mixed itinerary dates`
              : 'V1 optimizes each flight/date within the current route sequence and full-trip budget guardrail; route permutation is intentionally deferred'))
      },
      wholeTripDateOptimization681BP2: enrichment?.summary?.wholeTripDateOptimization || { enabled: wholeTripDateOptimizer681BP2Enabled(), version: WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2, applied: false, reason: 'not-run' },
      wholeTripRouteOptimization: {
        enabled: wholeTripRouteOptimization677CEnabled(),
        version: WHOLE_TRIP_ROUTE_OPTIMIZATION_VERSION_677C,
        routeOrderOptimization: wholeTripRouteOptimization677CEnabled(),
        candidateSetOptimization: wholeTripRouteOptimization677CEnabled(),
        selectedCandidate: selection?.routeRanking?.wholeTripRouteOptimization || null,
        selectedTourOrder: guardedVisualizerTour?.routeOrderOptimization || null,
        selectedCandidateQuality: wholeTripRouteOptimization677CEnabled() ? wholeTripCandidateAdjustment677C(guardedVisualizerTour, routeQuery) : null,
        policy: 'compare the whole itinerary using travel burden, backtracking, total-group budget pressure, route-relative provider quality and destination redundancy; preserve saved/manual order and gateway dependencies'
      },
      destinationValueProximity: {
        enabled: destinationValueProximity677DEnabled(),
        version: DESTINATION_VALUE_PROXIMITY_VERSION_677D,
        candidateSetOptimization: destinationValueProximity677DEnabled(),
        selectedCandidate: selection?.routeRanking?.destinationValueProximity || null,
        selectedTourQuality: destinationValueProximity677DEnabled() ? destinationValueCandidateAdjustment677D(guardedVisualizerTour, routeQuery) : null,
        policy: 'protect scarce overnight stops from origin-adjacent/day-trip-range redundancy, reward familiar-anchor + discovery mix modestly, and allow a stronger single destination to beat a forced weak multi-stop route'
      },
      transportModeIntegrity: {
        enabled: transportModeIntegrity677AR1Enabled(),
        version: TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1,
        policy: 'pure ground legs are preserved only when geographically plausible; composite flight+ground legs remain flight-bearing'
      },
      routeProviderRanking: selection?.routeRanking || { enabled: false },
      aiRouteCurator: selection?.routeRanking?.aiRouteCurator || null,
      liveProviderCallsMade: enrichment.summary.liveProviderCallsMade || 0,
      liveProviderVerification: enrichment.liveProviderVerification || null,
      publicLiveFarePilot684A: enrichment.publicLiveFarePilot684A || { ...status684A(), attempted: false, applied: false, reason: 'not-run' },
      ignavLiveFares: enrichment.ignavLiveFares || { ...ignavLiveFareStatus(), attempted: false, applied: false, reason: 'not-run' },
      nuiteeLiveStays: enrichment.nuiteeLiveStays || { ...nuiteeLiveStaysStatus(), attempted: false, applied: false, reason: 'not-run' },
      affordableFlightDiscovery684B: enrichment.affordableFlightDiscovery684B || affordableFlightDiscovery684B?.summary || { ...status684B(), attempted: false, applied: false, reason: 'not-run' },
      scannedLegCount: enrichment.summary.scannedLegCount || 0,
      routeFeasibilityGuard: {
        enabled: guardEnabled(),
        version: GUARD_VERSION,
        accepted: true,
        metrics: finalGuard.metrics,
        warnings: finalGuard.warnings,
        candidateDiagnostics: selection?.routeRanking?.routeFeasibilityGuard || null
      }
    }
  };
  performanceR4.responseAssemblyMs = elapsedR3(responseAssemblyStartedR4);
  return finalResponseR4;
  })();
  const responseR3 = {
    ...resultR3,
    diagnostics: { ...(resultR3.diagnostics || {}), performanceR3, performanceR4 }
  };
  const finishedR3 = process.hrtime.bigint();
  if (candidatePreparationStartedR3 !== null) {
    performanceR3.candidatePreparationMs = Number(finishedR3 - candidatePreparationStartedR3) / 1e6;
  }
  if (finalizationStartedR3 !== null) {
    performanceR3.finalizationMs = Number(finishedR3 - finalizationStartedR3) / 1e6;
  }
  performanceR3.totalMs = Number(finishedR3 - startedR3) / 1e6;
  return responseR3;
}


// GV-HOTEL-NUITEE-WL-001-R1: the trip the user actually sees can come from a
// rescue, budget recovery or fallback path that never ran the in-pipeline
// Nuitee step. Price the FINAL returned tour here, once, and keep the live
// rates only when the trip still fits the user's budget (otherwise keep the
// estimate + Agoda link, unchanged).
function hasNuiteeRates(tour) {
  return Boolean((tour?.stops || []).some(stop => stop?.hotel?.nuiteeLiveRate));
}


// The visualizer/booking pages read tour.cities / stays / legs, which on the
// final (already assembled) tour are separate copies of each stop's hotel.
function syncNuiteeHotelsIntoViews(tour) {
  const stops = Array.isArray(tour?.stops) ? tour.stops : [];
  stops.forEach((stop, index) => {
    const hotel = stop?.hotel;
    if (!hotel?.nuiteeLiveRate) return;
    for (const key of ['cities', 'stays']) {
      const row = Array.isArray(tour[key]) ? tour[key][index] : null;
      if (row && typeof row === 'object') row.hotel = hotel;
    }
    for (const key of ['legs', 'backendLegs']) {
      const legs = Array.isArray(tour[key]) ? tour[key] : [];
      if (legs[index]?.to && typeof legs[index].to === 'object') legs[index].to.hotel = hotel;
      if (legs[index + 1]?.from && typeof legs[index + 1].from === 'object') legs[index + 1].from.hotel = hotel;
    }
  });
  return tour;
}

async function priceFinalTourWithNuitee(result, query = {}, options = {}) {
  if (!result || result.ok !== true || !result.tour || !nuiteeLiveStaysStatus(options.env).enabled) return result;
  if (hasNuiteeRates(result.tour)) return result;
  let live;
  try { live = await (options.applyNuiteeLiveStays || applyNuiteeLiveStays)(result.tour, query, options); }
  catch (_) { live = { tour: result.tour, summary: { ...nuiteeLiveStaysStatus(options.env), attempted: true, applied: false, reason: 'nuitee-unexpected-error' } }; }
  const summary = { ...(live?.summary || {}), finalTourPass: true };
  const diagnostics = { ...(result.diagnostics || {}) };
  if (!summary.applied || !live.tour) {
    diagnostics.nuiteeLiveStays = summary;
    return { ...result, diagnostics };
  }
  // Keep live rates when the trip still fits the budget, or when the live
  // hotels are no more expensive than the estimates they replace (the trip's
  // budget status then doesn't get worse, and real prices beat guesses).
  const hotelUsd = tour => (tour?.stops || []).reduce((sum, stop) => sum + (Number(stop?.hotel?.estimatedStayUsd ?? stop?.hotel?.totalStayUsd) || 0), 0);
  // What each live hotel cost against the model, for the hotel price memory.
  // Hotel memory learns the all-in (taxes and fees paid at the hotel included) price of the
  // cheap-but-good room: a budget upgrade's extra is taken off, or big-budget searches
  // would teach the city a higher price than most trips can expect.
  diagnostics.nuiteeHotelObservations = (live.tour.stops || []).map((stop, i) => ({ cityId: stop?.cityId, estimateUsd: Number(result.tour.stops?.[i]?.hotel?.estimatedStayUsd) || 0, liveUsd: stop?.hotel?.nuiteeLiveRate ? (Number(stop.hotel.nuiteeLiveRate.totalUsd) || Number(stop.hotel.estimatedStayUsd ?? stop.hotel.totalStayUsd) || 0) - (Number(stop.hotel.budgetUpgrade?.extraUsd) || 0) : 0 })).filter(o => o.cityId && o.estimateUsd > 0 && o.liveUsd > 0);
  const liveHotelsNotPricier = hotelUsd(live.tour) <= hotelUsd(result.tour) + 1;
  if (!options.verification && isOverUserBudgetStrict684BR3(live.tour, query) && !liveHotelsNotPricier) {
    diagnostics.nuiteeLiveStays = { ...summary, applied: false, appliedCount: 0, reason: 'nuitee-final-tour-over-budget-kept-estimate' };
    return { ...result, diagnostics };
  }
  diagnostics.nuiteeLiveStays = summary;
  syncNuiteeHotelsIntoViews(live.tour);
  // The page's total (displayBudget) was built from the hotel estimates; rebuild it
  // from the live rates so the trip page matches the booking page's line items.
  const repriced = live.tour.displayBudget ? attachTourPresentation(live.tour, query) : live.tour;
  const original = result.tour;
  const tours = Array.isArray(result.tours) ? result.tours.map(t => (t === original ? repriced : t)) : result.tours;
  return { ...result, tour: repriced, tours, diagnostics };
}

// Carry the trip's reason and city character onto the page tour (GV-CITY-VIBES-001).
function tripWords(visual,source){
  if(!visual||!source)return visual;
  if(source.tripStory){visual.tripStory=source.tripStory;visual.recommendationExplanation=source.tripStory;}
  visual.cityCount=source.cityCount||source.stops?.length||visual.cityCount;
  if(source.stretchExtraUsd)visual.stretchExtraUsd=source.stretchExtraUsd;
  (visual.cities||[]).forEach((c,i)=>{const st=source.stops?.[i];if(st?.vibes)c.vibes=st.vibes;if(st?.regionFamily)c.regionFamily=st.regionFamily;});
  return visual;
}

function vulnerableFirstStay(tour) {
  const first = tour.legs?.[0];
  const distance = Number(first?.distanceKm);
  if (!Number.isFinite(distance) || distance < 4500) return false;
  const deltaLongitude = Number(first?.to?.longitude) - Number(first?.from?.longitude);
  const eastward = ((deltaLongitude + 540) % 360) - 180;
  if (distance < 8500 && !(eastward >= 20)) return false;
  const profile = routeFeasibilityInternal.stopTravelProfiles(tour, tour.legs.map(l => l.distanceKm))[0];
  return !!profile && (profile.nights - 1 < profile.minimumNights || profile.usableHours - 24 < profile.minimumUsefulHours);
}

function preferSaferGuestStart(queue) {
  if (!queue.length || !vulnerableFirstStay(queue[0])) return false;
  // Only move a comparable nearby candidate. The original stays available as a backup.
  const alternative = queue.slice(1, 3).find(t => t.stops.length === queue[0].stops.length && !vulnerableFirstStay(t));
  if (!alternative) return false;
  queue.splice(queue.indexOf(alternative), 1);
  queue.unshift(alternative);
  return true;
}

function poolSpareCount(strategy, want, need, queue) {
  if (want === 1) return 0;
  if (strategy !== 'adaptive') return /^[012]$/.test(String(strategy)) ? Number(strategy) : 2;
  // One speculative check when multiple likely failures would otherwise leave a sparse first round.
  const risk = queue.slice(0, need).filter(t => t.fareMap?.mirroredReturn || Number(t.budgetUse) >= .90 || vulnerableFirstStay(t)).length;
  return need >= 2 && risk >= 1 ? 1 : 0;
}

// A definitive no-offer for this exact flight affects every trip sharing it in this
// request. Transient failures do not rule out another route or departure date.
function verificationBackups(queue, summaries) {
  const {endpointCode} = require('../live-fares/ignav-live-fares');
  const key = (from, to, date) => [from, to, date].join('|');
  const unavailable = new Set(summaries.flatMap(s => (s?.failedLegs || [])
    .filter(l => l.reason === 'no-verified-fare')
    .map(l => key(l.origin, l.destination, l.departureDate))));
  const viable = queue.filter(t => !t.legs.some(l => unavailable.has(key(endpointCode(l.from), endpointCode(l.to), l.departureDate))));
  const risk = t => Number(!!t.fareMap?.mirroredReturn) + Number(!!t.legs.at(-1)?.providerDateEvidence?.dateEstimated)
    + Number(t.budgetUse >= .90) + Number(vulnerableFirstStay(t));
  // Prefer a comparable, lower-risk spare after a rejection. Preserve later
  // portfolio order for the rest of the queue and for equally safe backups.
  const safest = viable.slice().sort((a,b) => risk(a) - risk(b))[0];
  if (!safest || risk(safest) >= risk(viable[0])) return viable;
  return [safest, ...viable.filter(t => t !== safest)];
}

// GV-FLIGHT-MEM-002: the search runs as before; flight observations recorded during its live
// checks are flushed (at most 300 ms, writes already in flight) and counted in diagnostics.
async function getFareMapGeneratedTour(query,options) {
  const flightRecorder=require('../live-fares/flight-price-memory').createRecorder({...(options||{}),env:(options&&options.env)||process.env});
  let verificationTelemetry;
  // GV-TRIP-BANK-PROD-002: what this search's live checks teach the trip bank, and one log line. Absent while the bank is off.
  const bankEnv=options?.env||process.env,bankSearch=require('../trip-bank/search'),bankOn=bankSearch.enabled(bankEnv),bankStarted=Date.now();
  const bankTrace=bankOn&&!options?.selectedDiscovery?{}:null,bankMemory=bankOn?require('../trip-bank/memory').recorder({query,options:{env:bankEnv,dynamo:options?.dynamo}}):null;
  const capture=options?.onVerification||(bankTrace?()=>{}:undefined);
  let result, stats;
  try {
    result=await getFareMapGeneratedTourCore(query,{...options,flightRecorder,...(bankMemory?{bankMemory}:{}),...(bankTrace?{bankTrace}:{}),
      ...(capture?{onVerification:telemetry=>{verificationTelemetry=telemetry;}}:{})});
  } finally {
    stats=await flightRecorder.flush().catch(()=>undefined);
    if(verificationTelemetry){
      try { capture({...verificationTelemetry,flightMemory:stats}); } catch (_) { /* Telemetry is best effort. */ }
    }
  }
  if(bankTrace&&'reason' in bankTrace){try{const sum=bankSearch.summary({trace:bankTrace,query,result,telemetry:verificationTelemetry,ms:Date.now()-bankStarted});bankMemory.asked(sum);(options?.bankLog||console.info)(JSON.stringify(sum.line));}catch(_){/* best effort */}}
  await bankMemory?.flush();
  if(stats?.observed&&result&&typeof result==='object')result.diagnostics={...(result.diagnostics||{}),flightMemory:stats};
  return result;
}
// The calendar matrix is stored per origin airport code. The site sends a plain city ("Toronto"), so the code is
// resolved the way the planners resolve the origin (the fare map's code for that city, e.g. YTO for Toronto); a code
// in brackets is used only when the origin does not resolve to a fare-map city.
// GV-CALENDAR-ORIGIN-KEY (V45 validation, 4 Dec 2026): the calendar job stores a matrix under the fare map's city code
// (storeOrigin, YTO for Toronto). The search form sends "Toronto (YYZ)", and the bracketed airport used to win, so
// production read YYZ/matrix.json.gz, found nothing and planned every team search with no calendar cells.
function calendarOriginCode(query={}){
  const given=String(query.origin||'').match(/\(([A-Z]{3})\)/)?.[1]||'';
  try{const opt=require('../fare-map/fare-map-optimizer');const origin=require('../routing/global-route-graph').resolveAnyOrigin(query.origin||query.originCode);
    if(!origin)return given;return opt._internal.code(opt._originRegistryRow(opt._internal.rows(),origin))||given||origin.airportCode||'';}catch(_){return given;}
}
// GV-IGNAV-CALENDAR: one cached matrix loader per bucket and prefix in each Lambda instance.
const calendarLoaders=new Map();
function calendarLoaderFor(env){const calStore=require('../calendar/calendar-store');const store=calStore.storeFromEnv(env);if(!store)return null;
  const key=String(env.IGNAV_CALENDAR_BUCKET)+'/'+String(env.IGNAV_CALENDAR_PREFIX||'');if(!calendarLoaders.has(key))calendarLoaders.set(key,calStore.cachedLoader(store,{ttlMs:Number(env.IGNAV_CALENDAR_CACHE_MS)||600000}));
  const load=calendarLoaders.get(key);return origin=>/^[A-Z]{3}$/.test(origin)?load(origin):null;}
// GV-REC-V2-023 (PLANNER_V2=shadow|on, off by default): the V2 planner behind the current engine's interface. Off: the
// current engine is called exactly as before. Shadow: the current result is served; V2's summary is attached to the
// diagnostics. On (owner approval only): V2 tours lead the pool, the current engine's pool follows as the fallback, and
// live verification below is unchanged. The same path serves guests and signed-in customers.
// options.plannerV2Mode is set only by the Lambda for a verified team account (planner-v2/team-access.js).
// PLANNER_V2_TEAM_HYBRID=on: a verified team account's V2 search reads SerpApi discovery and the Ignav calendar as if
// SERPAPI_DISCOVERY=on and IGNAV_CALENDAR_READ=on. Any other search gets the environment unchanged (same object).
function hybridInputEnv(env,options={}){
  const on=String(env?.PLANNER_V2_TEAM_HYBRID||'').trim().toLowerCase()==='on'&&options.plannerV2Mode==='on'&&!!options.plannerV2Team;
  return on?{...env,SERPAPI_DISCOVERY:'on',IGNAV_CALENDAR_READ:'on'}:env;
}
function currentOrPlannerV2(optimizer,query,optimizerOptions,env,teamMode,teamHash){
  const v2=require('../planner-v2/planner');
  const effective=teamMode?{...env,PLANNER_V2:teamMode}:env;
  if(v2.mode(effective)==='off')return optimizer.search(query,optimizerOptions);
  return require('../planner-v2/v2-optimizer').search(query,{...optimizerOptions,env:effective,currentEngine:optimizer.search,plannerV2Team:teamHash||null});
}
// PR #300 review (B): the exclusions a Shuffle applies, read once per request and used by every path that can show a
// trip (pool queue, member fill, verified spare reuse). Same semantics as the pool: an ordered route the page has shown
// (seenRoutes, diversityExcludedRoutes; unordered too with FARE_MAP_DESTINATION_DISCOVERY), and a failed check: the
// exact dated candidate key (FARE_MAP_EXACT_FAILURE_SCOPE) or the route group (failedRoutes). exclude(t, check) takes
// the source candidate's stored key for a spare. Counts are per distinct dated candidate, so a candidate excluded on
// two paths is counted once.
function shuffleExclusionRule(query,{scopedFailures,failureScope,count,visitedUnordered}){
  const tripKey=t=>(t?.stops||[]).map(st=>String(st.cityId||st.city||'').toLowerCase()).join('>');
  const unordered=k=>String(k).split('>').sort().join('>');
  const shown=new Set();
  for(const raw of [query.diversityExcludedRoutes,query.seenRoutes]){try{for(const x of (Array.isArray(raw)?raw:JSON.parse(raw||'[]')))shown.add(String(x).toLowerCase());}catch{}}
  const visited=visitedUnordered?new Set([...shown].map(unordered)):null;
  const opportunities=require('../opportunities/opportunity-candidate-source');
  const failedGroups=new Set(opportunities.history({failedRoutes:query.failedRoutes}).failed);
  const failedChecks=failureScope?failureScope.readExact(query.failedChecks):new Set();
  const counted={seen:new Set(),failed:new Set()};
  const dated=t=>JSON.stringify([tripKey(t),(t?.legs||[]).map(l=>l?.departureDate??null)]);
  const reasonOf=(t,check)=>{
    const k=tripKey(t);
    if(shown.has(k)||(visited&&visited.has(unordered(k))))return 'seen';
    if(scopedFailures)return failedChecks.size&&failedChecks.has(check??failureScope.candidateKey(t,query))?'failed':null;
    return failedGroups.size&&failedGroups.has(opportunities.groupIdOfRoute(k))?'failed':null;
  };
  const note=(reason,t)=>{if(count&&reason)counted[reason].add(dated(t));return reason;};
  return {tripKey,reasonOf,note,exclude:(t,check)=>note(reasonOf(t,check),t),
    summary:()=>count?{seen:counted.seen.size,failed:counted.failed.size,scope:scopedFailures?'exact':'route'}:undefined};
}
async function getFareMapGeneratedTourCore(query,options) {
  const flagOn=value=>String(value||'').trim().toLowerCase()==='on';
  const scopedFailures=flagOn((options.env||process.env).FARE_MAP_EXACT_FAILURE_SCOPE);
  const failureScope=scopedFailures?require('../opportunities/verification-failure-scope'):null;
  if(scopedFailures&&query.failedRoutes)query={...query,failedRoutes:undefined};
  const optimizer=require('../fare-map/fare-map-optimizer');
  if(!generatedTourEnabled())return {ok:true,supported:false,reason:'feature-disabled',tour:null,tours:[]};
  // GV-V54 verified spare reuse (FARE_MAP_VERIFIED_ALTERNATIVES=on, default off), after the kill switch above.
  const altEnabled=flagOn((options.env||process.env).FARE_MAP_VERIFIED_ALTERNATIVES)&&!options.plannerV2Team&&!options.publicV2;
  const alternativeStore=altEnabled?require('./verified-alternatives'):null;
  const sessionKey=options.verifiedAlternativeSession;
  // PR #300 review (B): one Shuffle exclusion rule for the pool, member fill and spare reuse; each excluded candidate
  // is counted once (diagnostics.shuffleExclusions, only when one of these features is on).
  const shuffle=shuffleExclusionRule(query,{scopedFailures,failureScope,count:scopedFailures||altEnabled,
    visitedUnordered:(options.env||process.env).FARE_MAP_DESTINATION_DISCOVERY==='on'});
  const reused=alternativeStore?.take(query,sessionKey,options.verifiedAlternativeToken,(t,meta)=>
    !shuffle.exclude(t,meta?.check)&&evaluateTour(t,query).accepted&&!recommendationEligibility(t,query).hardBlocked);
  if(reused){
    // PR #300 review (C1): the stored spare is already the finished page trip; one minimal verification record.
    const session=createVerificationSession();
    const telemetry=session.snapshot(1+reused.remaining,1);
    session.close();
    telemetry.verifiedAlternativeReused=true;
    options.onVerification?.(telemetry);
    return {...(reused.extra||{}),ok:true,supported:true,poolMode:true,tour:reused.tour,tours:[reused.tour],poolSize:1+reused.remaining,
      poolRemaining:reused.remaining,poolShownRoutes:[reused.route||shuffle.tripKey(reused.tour)],poolFailedRoutes:[],
      ...(scopedFailures?{poolFailedChecks:[]}:{}),verifiedAlternativeToken:reused.token,
      diagnostics:{verifiedAlternativeReused:true,ignavCalls:0,shuffleExclusions:shuffle.summary()}};
  }
  // Learned real-vs-model hotel prices per city (GV-HOTEL-MEMORY-001); empty on any error.
  const hotelMemory=require('../live-fares/hotel-price-memory');
  const searchOptions=options.fareMap||options;
  const memEnv=searchOptions.env||options.env;
  // Price Index summaries (GV-HOTEL-PLAN-002) load in parallel with hotel memory; both
  // are off or empty unless configured, and neither can delay the search past ~1 s.
  const flightMemory=require('../live-fares/flight-price-memory');
  const [hotelRatios,priceIndex,flightRatios]=await Promise.all([
    hotelMemory.load({...searchOptions,env:memEnv}).catch(()=>new Map()),
    priceIndexStore.loadAll({...searchOptions,env:memEnv||process.env}).catch(()=>new Map()),
    flightMemory.mode(memEnv||process.env)==='on'?flightMemory.load({...searchOptions,env:memEnv||process.env}).catch(()=>new Map()):new Map()]);
  const stage1=!!options.publicV2||verificationStage1Enabled(options.env);
  // Opportunity Engine (FARE_MAP_OPPORTUNITY_CATALOGUE=on, off by default): the precomputed
  // catalogue chooses which destination groups are planned; tours are still built by the
  // optimizer and verified below exactly as before (Stage 1 limits included). Off: the
  // original call, unchanged.
  const optimizerOptions={...searchOptions,hotelRatios,priceIndex,flightRatios,allowCityExpansion:true,verificationPool:stage1};
  const opportunitySource=require('../opportunities/opportunity-candidate-source');
  const opportunityEnv=searchOptions.env||options.env||process.env;
  // GV-QUALITY-V55: wire already-loaded runtime hotel evidence (PI#city + MEM#hotel) into Planner V2 via its
  // existing options.hotelPrior interface (keeping planner-v2/ strictly decoupled from Price Index storage).
  // Gated behind PLANNER_V2_HOTEL_EVIDENCE=on or PLANNER_V2_QUALITY_V55=on (both default off).
  const v55HotelEvOn=String(opportunityEnv.PLANNER_V2_HOTEL_EVIDENCE||'').trim().toLowerCase()==='on'||String(opportunityEnv.PLANNER_V2_QUALITY_V55||'').trim().toLowerCase()==='on';
  if(v55HotelEvOn&&!optimizerOptions.hotelPrior){
    const effectivePi=searchOptions.priceIndex instanceof Map&&searchOptions.priceIndex.size?searchOptions.priceIndex:(priceIndex instanceof Map&&priceIndex.size?priceIndex:null);
    const effectiveMem=searchOptions.hotelRatios instanceof Map&&searchOptions.hotelRatios.size?searchOptions.hotelRatios:(hotelRatios instanceof Map&&hotelRatios.size?hotelRatios:null);
    if(effectivePi||effectiveMem){
      const { createHotelPrior }=require('../pricing/hotel-prior');
      const { createV2HotelEvidencePrior }=require('../pricing/v2-hotel-evidence');
      const piSum=require('../pricing/hotel-price-index/summary');
      const routeGraph=require('../routing/global-route-graph');
      const baseNightly=c=>routeGraph._internal.nightlyUsd(c.row);
      const evClock=options.clock||Date.now;
      optimizerOptions.hotelPrior=createV2HotelEvidencePrior({
        basePrior:createHotelPrior({baseNightly,v55Calibration:true}),
        baseNightly,
        priceIndex:effectivePi,
        hotelRatios:effectiveMem,
        dailySeasonality:piSum.seasonality,
        holidayCalibration:true,
        clock:evClock
      });
    }
  }
  // GV-QUALITY-V55-R2: enforceable pre-dispatch experiment spending guard (when caller supplies options.experimentBudget).
  // Fails closed BEFORE any live provider verification or search dispatch once aggregate allowance is exhausted.
  if(options.experimentBudget&&typeof options.experimentBudget.canStartSearch==='function'){
    const preCheck=options.experimentBudget.canStartSearch(options.experimentSearchReserve||{});
    if(!preCheck.ok){
      return {ok:false,supported:true,tour:null,tours:[],reason:preCheck.reason,
        diagnostics:{experimentBudget:options.experimentBudget.summary?.()||null,experimentBlockedPreDispatch:true}};
    }
  }
  // GV-SERPAPI-DISCOVERY (SERPAPI_DISCOVERY=on with SERPAPI_EXPLORE and/or SERPAPI_DEALS, all off by default):
  // estimated Explore/Deals fares join the optimizer's reads; verification below is unchanged. Off: not called.
  // GV-REC-V2 hybrid team test (PLANNER_V2_TEAM_HYBRID=on, off by default): for a verified team account's V2 search only,
  // SerpApi discovery and calendar reading are switched on as if SERPAPI_DISCOVERY=on and IGNAV_CALENDAR_READ=on, so
  // the complete hybrid V2 can be tested while every other search is unchanged. The sources, key, bucket, quota and
  // per-search spending caps must still be configured; nothing is enabled without them.
  const hybridEnv=hybridInputEnv(opportunityEnv,options),hybridTeam=hybridEnv!==opportunityEnv;
  const inputEnv=options.publicV2?{...hybridEnv,SERPAPI_DISCOVERY:'off',IGNAV_CALENDAR_READ:'on'}:hybridEnv;
  const serpDiscovery=require('../discovery/serpapi-discovery');let discoveryInfo=null;
  const serpTeamPilot=serpDiscovery.teamPilotEnabled(inputEnv,options);
  if(serpTeamPilot)optimizerOptions.startSerpDiscovery=state=>serpDiscovery.forQuery(query,{
    ...state,state:{...state.state,...options.serpapiState},env:inputEnv,spendLedger:options.spendLedger,client:options.serpapiClient
  }).then(r=>{discoveryInfo=r;return r.rows;});
  // GV-IGNAV-CALENDAR (IGNAV_CALENDAR_READ=on, off by default): calendar cells from a loaded matrix join the same
  // estimated reads. Without options.calendarMatrix the matrix is read from IGNAV_CALENDAR_BUCKET (cached per instance)
  // as a promise, so like discovery it never blocks the search. No bucket is configured in production yet: inert there.
  const fareCalendar=require('../calendar/calendar-collector');const calendarMatrix=options.calendarMatrix||searchOptions.calendarMatrix;
  if(options.publicV2&&calendarMatrix)optimizerOptions.calendarMatrix=calendarMatrix;
  if(fareCalendar.enabledRead(inputEnv)){const loadMatrix=calendarMatrix?Promise.resolve(calendarMatrix):calendarLoaderFor(inputEnv)?.(calendarOriginCode(query));
    if(loadMatrix){const nowMs=Date.now();const months=fareCalendar._internal.monthsFrom(nowMs,7);
      optimizerOptions.calendarDiscoveryRows=loadMatrix.catch(()=>null).then(m=>m?fareCalendar.calendarRows(m,[],months,nowMs):null);
      optimizerOptions.discoveryRows=optimizerOptions.calendarDiscoveryRows;}}
  // The current engine (with the Opportunity Engine when that is on) is also V2's fallback.
  const v55Search=(q,o,using=optimizer)=>opportunitySource.enabled(opportunityEnv)
    ?opportunitySource.search(q,o,{optimizer:using,env:opportunityEnv,liveCheckMaxSends:options.liveCheckMaxSends,loadCatalogue:options.opportunityCatalogueLoader||searchOptions.opportunityCatalogueLoader||opportunitySource.defaultLoader(opportunityEnv)})
    :using.search(q,o);
  // GV-TRIP-BANK-PROD-002 (FARE_MAP_TRIP_BANK=on, off by default): V55's complete answer, with trips that passed a live check
  // lately added to it. Every fault, and every search the bank has nothing for, is v55Search above exactly as before.
  const currentEngine=!options.bankTrace||options.applyNuiteeLiveStays?{search:v55Search}:{search:(q,o)=>require('../trip-bank/search').search(q,o,{env:options.env||process.env,trace:options.bankTrace,own:options.bankMemory.seen,v55Search,dynamo:options.dynamo,
    ...((options.tripBankLoad||searchOptions.tripBankLoad)?{load:options.tripBankLoad||searchOptions.tripBankLoad}:{})})};
  const result=await currentOrPlannerV2(currentEngine,query,{...optimizerOptions,publicV2:options.publicV2},opportunityEnv,options.plannerV2Mode,options.plannerV2Team);
  if(hybridTeam&&result&&typeof result==='object')result.diagnostics={...(result.diagnostics||{}),plannerV2Hybrid:{serpapi:serpTeamPilot,calendar:!!(calendarMatrix||calendarLoaderFor(inputEnv))}};
  if(discoveryInfo&&result&&typeof result==='object'){result.diagnostics={...(result.diagnostics||{}),serpapiDiscovery:{plan:discoveryInfo.plan,stats:discoveryInfo.stats}};}
  const searchEnv=options.env||process.env;
  const publicServing=!!options.publicV2&&!options.nuiteeV1Cohort;
  const qualityEligible=Boolean(options.plannerV2Team)||publicServing;
  const hardened=budgetHardeningOn(searchEnv,qualityEligible)&&!!torontoPolicy(query,result.requested?.origin,searchEnv,true);
  const pilot=(stage1||hardened)&&torontoPolicy(query,result.requested?.origin,searchEnv,hardened);
  const poolRequested=/^(1|true|yes)$/i.test(String(query.pool||''));
  // GV-AVAILABILITY-001 (FARE_MAP_FALLBACK_TIERS=on): the optimizer's lower-tier backups
  // (international single, domestic multi, domestic single) join the verification queue.
  const tiersOn=hardened||fallbackTiersOn(options.env||process.env);
  // GV-AVAILABILITY-002 (FARE_MAP_AVAILABILITY_FIRST=on): the optimizer's rescue trips (any tier,
  // projected to fit at live-like prices) join the queue too.
  const availOn=availabilityFirstOn(options.env||process.env);
  let {singleCityBackups=[],fallbackBackups=[],rescueBackups=[],explorePool=[],tripBank=null,...exposedResult}=result;
  if(tiersOn){const key=t=>(t?.stops||[]).map(st=>String(st.cityId||st.city||'').toLowerCase()).join('>');const seen=new Set((result.pool||[]).map(key));
    singleCityBackups=[...singleCityBackups,...fallbackBackups,...(availOn?rescueBackups:[])].filter(t=>{const k=key(t);if(seen.has(k))return false;seen.add(k);return true;});}
  // GV-FLIGHT-MEM-002: one recorder per search. After each live flight check the legs' live prices
  // are recorded against their original cached fares (FARE_MAP_FLIGHT_CALIBRATION=learn|on),
  // including checks that then fail the budget; writes run in parallel with the rest of the live
  // step and are flushed (at most 300 ms) before the page is returned. No extra provider request.
  const flightRecorder=options.flightRecorder;
  const flightParty=normalizeParty(query);
  const needsExpansionVerification=tour=>tour?.fareMap?.expansionCandidate===true;
  const overWithProtectedDisplayBudget=tour=>!!tour?.displayBudget?.lineItems&&tour.displayBudget.affordabilityStatus==='over-protected-budget';
  const withinPilotBudget=tour=>{
    const total=tour?.displayBudget?.lineItems?.exactTotal;
    return Number.isFinite(total)&&Math.round(total*100)<=pilot.protectedMinor&&!overWithProtectedDisplayBudget(tour);
  };
  const verifiedStays=(tour, source, strictEvidence=hardened||publicServing)=>{
    const stops=tour?.stops||[];
    return stops.length>0&&stops.every(st=>{
      const rate=st.hotel?.nuiteeLiveRate;
      return rate&&(!(pilot||options.publicV2)||rate.privateRoom===true)&&
        (!needsExpansionVerification(source)||rate.marketVerified===true)&&
        (!strictEvidence||(st.hotel.livePriceVerified===true&&rate.sourceType==='LIVE'&&rate.feesVerified===true&&
          rate.checkin===st.arrivalDate&&rate.checkout===st.departureDate&&rate.currency===String(query.currency).toUpperCase()&&
          Number.isFinite(rate.totalUsd)&&rate.totalUsd>0&&Number.isFinite(rate.payAtHotelAmount)&&rate.payAtHotelAmount>=0&&
          rate.verifiedOccupancy?.adults===flightParty.adults&&rate.verifiedOccupancy.rooms===flightParty.rooms&&
          rate.verifiedOccupancy.children===flightParty.children+flightParty.infants&&
          (!Number(query.hotelMinStars)||Number(rate.starRating)>=Number(query.hotelMinStars))&&
          (!Number(query.hotelMinReviewScore)||Number(rate.rating)>=Number(query.hotelMinReviewScore))));
    });
  };
  const legacyCandidates=tours=>tours.filter(t=>!needsExpansionVerification(t));
  // Expansion planning candidates are private to the verification queue.
  const publicResult=pilot?{...exposedResult,pool:undefined,roleCandidates:undefined}:result.diagnostics?.expansionEligibleCities ? {
    ...exposedResult,
    ...(result.pool ? {pool:legacyCandidates(result.pool)} : {}),
    ...(result.roleCandidates ? {roleCandidates:Object.fromEntries(
      Object.entries(result.roleCandidates).map(([role,tours])=>[role,legacyCandidates(tours)]))} : {})
  } : exposedResult;
  const empty=reason=>({...publicResult,tour:null,tours:[],reason});
  if(!result.tours.length&&(!pilot||!(result.pool?.length||singleCityBackups.length))&&!(tiersOn&&poolRequested&&(result.pool?.length||singleCityBackups.length))){
    if(!pilot)return {...publicResult,tour:null};
    const session=createVerificationSession();
    const telemetry=session.snapshot(0,0);
    session.close();
    options.onVerification?.(telemetry);
    return {...empty(result.reason),diagnostics:{...result.diagnostics,verification:{estimatedPoolSize:0,verifiedShownCount:0}},
      ...(poolRequested?{poolMode:true,poolSize:0,poolRemaining:0,poolShownRoutes:[]}:{})};
  }
  let selected=result.tours[0],arrivalVerified=false;
  const diagnostics={...result.diagnostics};
  const {record:recordIgnav}=require('../../providers/flights/ignav/ignav-usage');
  const legacyWant=Math.min(3,Math.max(1,Math.trunc(Number(query.poolShow)||3)));
  const audience=options.publicV2?.audience||(poolRequested?(legacyWant===1?'guest':'member'):'single');
  const usageOptions={...options,ignavAudience:options.anonymousWeb ? 'guest' : audience};
  // Shared verification budget (FARE_MAP_VERIFICATION_BUDGET, unset by default): the Stage 1
  // send meter and deadline for pool pages outside the Toronto pilot too, and the cap of the
  // pilot itself. Only sends and time are limited outside the pilot; its other rules are not.
  const v56Env=options.env||process.env;
  const sharedBudget=verificationBudget(v56Env);
  const portfolioContract=require('../portfolio/experience-portfolio-contract');
  const portfolioEligible=options.publicV2
    ? options.publicV2.portfolio&&!options.nuiteeV1Cohort
    : Boolean(options.plannerV2Team)||options.portfolioAllowOfflineTest===true;
  const v56PortfolioRequested=portfolioEligible&&poolRequested&&(options.publicV2||legacyWant>1)?portfolioContract.portfolioMode(v56Env):'off';
  // GV-V56.1-R1: Mandatory provider budget enforcement for every V56 execution path.
  // Fails closed to the unchanged V55 path whenever FARE_MAP_VERIFICATION_BUDGET is missing (non-pilot),
  // disabled, invalid, or exceeds the maximum 20 combined Ignav + Nuitee send cap.
  const V56_MAX_COMBINED_SENDS=20;
  const v56MeteringGate=(()=>{
    if(v56PortfolioRequested==='off')return {ok:false,reason:'portfolio-off',maxSends:null};
    const rawBudgetStr=String(v56Env.FARE_MAP_VERIFICATION_BUDGET??'').trim();
    if(rawBudgetStr!==''){
      if(!sharedBudget)return {ok:false,reason:'invalid-or-disabled-verification-budget',maxSends:null};
      if(sharedBudget.sends>V56_MAX_COMBINED_SENDS)return {ok:false,reason:'verification-budget-exceeds-v56-max-20',maxSends:null};
    }
    if(options.liveCheckMaxSends!==undefined&&options.liveCheckMaxSends!==null){
      const optCap=Number(options.liveCheckMaxSends);
      if(!Number.isInteger(optCap)||optCap<1||optCap>V56_MAX_COMBINED_SENDS){
        return {ok:false,reason:'invalid-live-check-max-sends',maxSends:null};
      }
    }
    const resolvedCap=options.liveCheckMaxSends??sharedBudget?.sends??(pilot?DEFAULT_MAX_SENDS:null);
    if(!Number.isInteger(resolvedCap)||resolvedCap<1||resolvedCap>V56_MAX_COMBINED_SENDS){
      return {ok:false,reason:'missing-mandatory-verification-budget',maxSends:null};
    }
    return {ok:true,reason:'metered',maxSends:Math.min(V56_MAX_COMBINED_SENDS,resolvedCap)};
  })();
  const metered=!!options.experimentBudget||!!pilot||!!(sharedBudget&&poolRequested);
  const availableMs=metered?options.getRemainingTimeInMillis?.():undefined;
  // GV-REC-V2 team testing: a V2 search (V2 trips lead the pool, team accounts only) may use a longer live-check
  // deadline (PLANNER_V2_LIVE_DEADLINE_MS, 15-25 s; unset: unchanged). The send cap, quota and budget rules are unchanged.
  const v2Team=result?.plannerV2Served===true;
  const v2DeadlineMs=(()=>{const n=Number((options.env||process.env).PLANNER_V2_LIVE_DEADLINE_MS);return v2Team&&n>=15000&&n<=25000?n:null;})();
  if(v2DeadlineMs)diagnostics.v2LiveDeadlineMs=v2DeadlineMs;
  const hotelRecovery=require('../discovery/hotel-recovery'),stayRetry=options.selectedDiscovery&&!options.applyNuiteeLiveStays&&hotelRecovery.on(options.env||process.env)?hotelRecovery.createRetry():null;
  const session=metered?createVerificationSession({deadlineMs:Math.min(options.liveCheckDeadlineMs??v2DeadlineMs??sharedBudget?.deadlineMs??(pilot?DEFAULT_DEADLINE_MS:25000),
    Number.isFinite(availableMs)?Math.max(0,availableMs-700):Infinity),maxSends:v56MeteringGate.ok?v56MeteringGate.maxSends:(options.liveCheckMaxSends??sharedBudget?.sends),
    // GV-REC-V2-V52 (NUITEE_STAY_GRACE_MS, default 0): pending hotel quotes of a candidate whose flights passed may finish
    // after the deadline, within the search's remaining time; no new send starts during the grace.
    graceMs:stayRetry?hotelRecovery.GRACE_MS:nuiteeReliabilityScoped(options.env||process.env,v2Team,options.nuiteeV1Cohort===true)?require('../live-fares/verification-session').staysGraceMs(options.env||process.env):0,hardLimitMs:Number.isFinite(availableMs)?Math.max(0,availableMs-700):Infinity}):null;
  // GV-EXPLORE-HOTELS-001: one retry policy per Explore check; null for every other search and while the setting is off.
  if(stayRetry)options={...options,stayRetry};
  const sessionMeteredForV56=Boolean(session&&session.remainingSends()>0&&session.remainingSends()<=V56_MAX_COMBINED_SENDS);
  const v56PortfolioMode=(v56PortfolioRequested!=='off'&&v56MeteringGate.ok&&sessionMeteredForV56)?v56PortfolioRequested:'off';
  if(v56PortfolioRequested!=='off'&&v56PortfolioMode==='off'){
    diagnostics.experiencePortfolioFallback={requestedMode:v56PortfolioRequested,reason:v56MeteringGate.ok?'missing-verification-session':v56MeteringGate.reason};
  }
  const want=v56PortfolioMode==='on'?4:legacyWant;
  const verificationSummaries=[];
  const reliabilityArm={earlyStays:0,earlyStaysUsed:0};// GV-V54: logged with the verification record
  let verificationChecks=0;
  let reportedVerification=false;
  let estimatedPoolSize=(result.pool||[]).length;
  function finishVerification(tours,rounds,unusedSpares,strategy,sparesStarted=0){
    let meteredIgnav;
    if(session){
      const telemetry=session.snapshot(estimatedPoolSize,tours.length);
      if(options.nuiteeV1Cohort===true&&!v2Team)telemetry.cohort='nuitee-v1';
      if(reliabilityArm.earlyStays>0){telemetry.earlyStays=reliabilityArm.earlyStays;telemetry.earlyStaysUsed=reliabilityArm.earlyStaysUsed;}
      meteredIgnav=telemetry.usage.ignav;
      diagnostics.verification={estimatedPoolSize:telemetry.estimatedPoolSize,verifiedShownCount:tours.length,stopReason:telemetry.stopReason};
      options.onVerification?.(telemetry);
      reportedVerification=true;
    }
    const usage={};
    for(const summary of verificationSummaries){
      for(const [key,count] of Object.entries(summary?.usage||{}))usage[key]=(usage[key]||0)+count;
    }
    if(meteredIgnav){
      // A candidate interrupted by the shared deadline may never return its provider summary.
      usage.fareRequests=meteredIgnav.sends;
      usage.timeouts=meteredIgnav.timedOut;
      usage.cancelledRequests=meteredIgnav.cancelled;
    }
    diagnostics.ignavUsage=usage;
    diagnostics.ignavCalls=meteredIgnav?.sends??verificationSummaries.reduce((n,s)=>n+(Number(s?.providerRequests)||0),0);
    diagnostics.ignavCacheHits=verificationSummaries.reduce((n,s)=>n+(Number(s?.cacheHits)||0),0);
    if(verificationSummaries.length)diagnostics.ignavLiveFares=verificationSummaries.find(Boolean);
    diagnostics.verificationLatencyMs=Date.now()-started;
    recordIgnav(usageOptions,'verification',{...usage,fareRequests:diagnostics.ignavCalls,checks:verificationChecks,
      rounds,unusedSpares,strategy,sparesStarted,shown:tours.length,latencyMs:diagnostics.verificationLatencyMs,
      flightRejected:liveAttempts.filter(x=>/flight|arrival|live-evidence|live-itinerary/.test(x)).length,
      hotelRejected:liveAttempts.filter(x=>/hotel/.test(x)&&!x.includes('budget')).length,
      budgetRejected:liveAttempts.filter(x=>x.includes('protected-budget')).length,
      guardRejected:liveAttempts.filter(x=>x.includes('business-or-date-guard')).length});
  }
  // Live-check the cheapest trip; if live prices or dates rule it out, try the next
  // fare-map trip once before giving up (each check is a few provider calls).
  const matchesOriginalDates=candidate=>{
    const start=safeIsoDate(query.departureDate||query.startDate||query.fromDate);
    const end=safeIsoDate(query.returnDate||query.endDate||query.toDate);
    const nights=Number(query.totalNights??query.nights??query.tripNights??query.durationNights)||0;
    const departure=candidate.legs?.[0]?.departureDate,returnDate=candidate.legs?.at(-1)?.departureDate;
    return (!start||departure===start)&&(!end||returnDate===end)&&
      (!nights||optimizer._internal.days(departure,returnDate)===nights);
  };
  const attempt=async(candidateTour,verification)=>{
  const attemptIndex=verificationChecks++;
  let selected=candidateTour,arrivalVerified=false,ignavSummary;const fail=(reason,stage='flights')=>({reason,stage});
  // Reuse the existing gated adapter ONCE, on the selected itinerary, never during expansion.
  const ignav=require('../../providers/flights/ignav/ignav');
  if(hardened&&!matchesOriginalDates(selected))return fail('fare-map-original-date-constraint','itinerary');
  if(ignav.configured(options.env||process.env)){
    let checked;
    try{checked=await (options.applyIgnavLiveFares||applyIgnavLiveFares)(selected,query,{...usageOptions,verification,...(candidateTour?.selectionSource==='planner-v2'?{flightQuality:'planner-v2'}:{})})}
    catch{checked={summary:{applied:false,reason:'provider-unavailable'}}}
    ignavSummary=checked?.summary||{applied:false,reason:'provider-invalid-response'};
    verificationSummaries[attemptIndex]=ignavSummary;
    if(checked?.summary?.applied&&!verification?.signal.aborted)flightRecorder.observe(candidateTour,checked.tour,flightParty);
    if(checked?.summary?.applied)options.discoveryFares?.(checked.tour);
    options.bankMemory?.legs(candidateTour,checked?.summary?.applied?checked.tour:null,checked?.summary);
    if(verification){
      const currency=String(query.currency).toUpperCase();
      const floor=confirmedFlightFloorMinor(candidateTour,checked?.tour,currency);
      verification.attempt.live.confirmedFlightMinor=floor;
      verification.attempt.live.currency=currency;
      verification.attempt.flightOutcome=ignavSummary.reason||'ok';
      verification.attempt.flightOutcomes=ignavSummary.failedLegs?.map(leg=>leg.reason);
      // GV-REC-V2-V48: per leg, what the flight-quality rule chose against the cheapest itinerary of any shape.
      if(ignavSummary.flightQuality)verification.attempt.flightQuality=ignavSummary.flightQuality.legs.map(l=>({leg:l.origin+'>'+l.destination,
        chosen:l.chosen?[l.chosen.amount,l.chosen.stops,l.chosen.durationMinutes]:null,cheapestAny:l.cheapestAny?[l.cheapestAny.amount,l.cheapestAny.stops,l.cheapestAny.durationMinutes,l.cheapestAny.verdict]:null,
        premium:l.qualityPremium,rejected:l.rejected}));
      // Pilot: its protected amount. Shared budget elsewhere: 90% of the entered budget in the
      // query currency (confirmed flights alone above it can never fit; skips hotel sends).
      const protectedMinor=pilot?pilot.protectedMinor:Math.floor((require('../live-fares/verification-session').budgetMinor(query)||Infinity)*9/10);
      if(floor>protectedMinor)return {reason:'fare-map-confirmed-flights-exceed-protected-budget',stage:'flight-budget'};
    }
    if(checked?.summary?.applied&&checked.summary.partial){
      // Some legs live, some estimated: keep the live legs, but without every arrival
      // time the hotel nights cannot be re-dated, so stays remain planning estimates.
      const repriced=checked.tour;
      if(repriced?.legs?.length===selected.legs.length&&repriced.legs.every((l,i)=>l.departureDate===selected.legs[i].departureDate)){
        selected=attachTourPresentation(repriced,query);
        if(!pilot&&selected.estimatedTotalUsd>selected.usableTripBudgetUsd)return fail('fare-map-live-total-exceeds-protected-budget');
      }
    } else if(checked?.summary?.applied){
      const candidate=checked.tour,stops=[],legs=candidate?.legs||[];
      const stopCount=candidate?.stops?.length||0;
      if(stopCount<1||legs.length!==stopCount+1)return fail('fare-map-incomplete-live-itinerary');
      const airport=node=>node?.airportCode||node?.code;
      if(!legs.every((leg,i)=>leg.liveFareVerified===true&&leg.providerDateEvidence?.sourceType==='LIVE'
        &&(!hardened||(leg.providerDateEvidence.productionEligible===true&&leg.providerDateEvidence.exactDateMatch===true&&
          leg.providerDateEvidence.departureDate===leg.departureDate&&leg.providerDateEvidence.providerCurrency===String(query.currency).toUpperCase()&&
          Number(leg.providerDateEvidence.passengers)===flightParty.travellers&&
          Number.isFinite(leg.providerDateEvidence.providerPartyTotalAmount)&&leg.providerDateEvidence.providerPartyTotalAmount>0))
        &&leg.departureDate===selected.legs[i].departureDate&&airport(leg.from)===airport(selected.legs[i].from)&&airport(leg.to)===airport(selected.legs[i].to)))return fail('fare-map-incomplete-or-mismatched-live-evidence');
      for(let i=0;i<stopCount;i++){
        const evidence=legs[i].providerDateEvidence||{},segments=evidence.segments||[];
        const arrival=optimizer._internal.date(segments.at(-1)?.arriveLocal),departure=optimizer._internal.date(legs[i+1].departureDate);
        const firstDate=optimizer._internal.date(legs[i].departureDate);
        if(!arrival||!departure||!firstDate||arrival<firstDate||optimizer._internal.days(arrival,departure)<2)return fail('fare-map-live-arrival-or-stay-conflict','itinerary');
        legs[i]={...legs[i],arrivalDate:arrival,providerDateEvidence:{...evidence,arrivalDate:arrival}};
        if(legs[i].cheapestOneWay)legs[i].cheapestOneWay={...legs[i].cheapestOneWay,arrivalDate:arrival};
        const prior=candidate.stops[i],rooms=normalizeParty(query).rooms;
        const hotelCost=require('../fare-map/accommodation-cost-map').quote({cityId:prior.cityId,checkIn:arrival,checkOut:departure,rooms,quality:prior.hotel.costEvidence?.quality?.requested||{}},
          {provider:options.fareMap?.accommodationProvider,regionalNightlyUsd:prior.hotel.costEvidence?.nightlyPerRoomUsd||prior.hotel.estimatedNightlyUsd,now:options.fareMap?.now});
        if(!hotelCost&&!pilot)return fail('fare-map-hotel-cost-unavailable-for-verified-dates');
        const nightly=hotelCost?hotelCost.nightlyPerRoomUsd+(hotelCost.taxesAndFeesUsd||0)/(rooms*hotelCost.nights):Number(prior.hotel?.estimatedNightlyUsd)||0;
        const priced=require('../pricing/traveller-pricing').priceStopStay({...prior,arrivalDate:arrival,departureDate:departure,nights:optimizer._internal.days(arrival,departure),arrivalDateVerified:true},query,
          {nightlyPerRoomUsd:nightly});
        priced.hotel.costEvidence=hotelCost;stops.push(priced);
      }
      selected=require('../pricing/traveller-pricing').applyTravellerPricingToTour({...candidate,legs,stops,totalNights:stops.reduce((s,t)=>s+t.nights,0)},query);
      arrivalVerified=true;
      // Only a signed Explore selection may price actual rooms past a forecast miss.
      // Confirmed flight floor, session limits and final verified budget checks remain mandatory.
      const checkActualRooms=options.selectedDiscovery && verification &&
        require('../discovery/selective').canQuoteStays(verification.attempt.live,query);
      if(!pilot&&!checkActualRooms&&selected.estimatedTotalUsd>selected.usableTripBudgetUsd)return fail('fare-map-live-total-exceeds-protected-budget');
      if(verification)verification.attempt.projectedOver=selected.estimatedTotalUsd>selected.usableTripBudgetUsd;
      selected=attachTourPresentation(selected,query);
    }
  }
  return {selected,arrivalVerified,source:candidateTour,ignavSummary};
  };
  // Live-only (on by default; FARE_MAP_REQUIRE_LIVE=false turns it off): a trip is shown only
  // when every flight and every hotel came back live. Up to 3 trips are checked,
  // stopping after ~35 s so the page stays inside the site's 55 s wait.
  const env=options.env||process.env,liveSetting=String(env.FARE_MAP_REQUIRE_LIVE||'').trim().toLowerCase();
  const requireLive=!!(pilot||options.publicV2)||liveSetting!=='false';
  const requirePrivateRoom=!!(pilot||options.publicV2);
  const party=normalizeParty(query),pricingQuery={...query,adults:party.adults,children:party.children,infants:party.infants,rooms:party.rooms,passengers:party.travellers};delete pricingQuery.travellers;
  const started=Date.now(),deadlineMs=Number(options.liveCheckDeadlineMs)||25000;
  const liveCount=t=>(t?.legs||[]).filter(l=>l?.providerDateEvidence?.sourceType==='LIVE').length+(t?.stops||[]).filter(st=>st?.hotel?.nuiteeLiveRate).length;
  // GV-V56.1-R1: Canonical protected trip allowance across both pilot and non-pilot paths (always preserves
  // the 10% customer spending reserve; never falls back to 100% of enteredDisplayBudget).
  const enteredDisplayBudget=Number(query.budget);
  const rawQueryBudgetMinor=require('../live-fares/verification-session').budgetMinor(query);
  const protectedDisplayBudget=pilot?.protectedMinor
    ? pilot.protectedMinor/100
    : Number.isFinite(Number(result?.requested?.displayBudget?.lineItems?.spendableTotal))
      ? Number(result.requested.displayBudget.lineItems.spendableTotal)
      : Number.isFinite(rawQueryBudgetMinor)
        ? Math.floor((rawQueryBudgetMinor*9)/10)/100
        : NaN;
  const v56BudgetFlex=v56PortfolioMode!=='off'&&!options.publicV2?portfolioContract.parseBudgetFlexConsent(query,env,{
    currency:pricingQuery.currency||query.currency||'CAD',
    enteredBudgetDisplay:enteredDisplayBudget,protectedBudgetDisplay:protectedDisplayBudget
  }):{allowed:false,optedIn:false,maxExtraDisplay:0,effectiveCeilingDisplay:protectedDisplayBudget,reason:'portfolio-disabled'};
  const flexVerifiedPool=[];
  // Turn one flight-checked candidate into a page tour; with strict=true hotels must also come back live.
  const build=async(candidateTour,flights,strict,verification)=>{
    const chosen=flights.selected;
    const visual=buildVisualizerTour(chosen,{...query,month:chosen.legs[0].departureDate.slice(0,7)},{summary:{enabled:true,source:'fare-map-cached',liveProviderCallsMade:flights.ignavSummary?.providerRequests||0}});
    visual.fareMap={...(chosen.fareMap||{}),arrivalDatesVerified:flights.arrivalVerified,hotelDatesRequireVerification:!flights.arrivalVerified};
    tripWords(visual,candidateTour);
    const guard=evaluateTour(visual,query);
    const hardBlocked=recommendationEligibility(guard.tour,query).hardBlocked;
    if(!guard.accepted||hardBlocked||visual.itineraryDatePlan?.consistent===false){
      // GV-REC-V2-FIX-4: record which part failed (guard rules and per-stop nights, eligibility, date plan); V46 logs did not.
      const guardDiagnostics={...require('../routing/route-feasibility').diagnose(guard),eligibilityBlocked:!!hardBlocked,dateConsistent:visual.itineraryDatePlan?.consistent??null};
      if(verification)verification.attempt.guard=guardDiagnostics;
      return {stage:'itinerary',reason:'fare-map-final-business-or-date-guard',guardReasons:guard.reasons||[],dateConsistent:visual.itineraryDatePlan?.consistent,guard:guardDiagnostics};
    }
    let tour=guard.tour;
    if(strict||needsExpansionVerification(candidateTour)){
      if(!flights.arrivalVerified){
        if(options.selectedDiscovery && /quota|rate-limit/.test(flights.ignavSummary?.reason))return {reason:'verification-provider-budget'};
        if(options.selectedDiscovery && /timeout|deadline/.test(flights.ignavSummary?.reason))return {reason:'verification-deadline'};
        if(options.selectedDiscovery && /^provider-/.test(flights.ignavSummary?.reason))return {reason:'provider-unavailable'};
        return {reason:'fare-map-flights-not-all-live',tour};
      }
      if(verification)verification.attempt.stage='stays';
      const hotelUsd=(tour.stops||[]).reduce((sum,st)=>sum+(Number(st?.hotel?.estimatedStayUsd??st?.hotel?.totalStayUsd)||0),0);
      // Legacy: up to 97% of the spendable budget: the rest absorbs price changes before booking.
      // Role policy (HOTEL_UPGRADE_POLICY=roles, GV-HOTEL-UPGRADE-002): pool trips are priced
      // without upgrades here; roles are given on those real prices and upgrades follow.
      const legacyBudget=!options.publicV2&&v56PortfolioMode!=='on'&&!pilot&&!rolePolicy&&(useBudget||candidateTour?.poolUpgrade===true);
      const policy=rolePolicy&&!poolMode&&Number(tour.estimatedTotalUsd)/Math.max(1,Number(tour.usableTripBudgetUsd))<UPGRADE_USE_BELOW?upgradePolicyFor(role):null;
      const hotelBudgetUsd=(legacyBudget||policy)&&Number(tour.usableTripBudgetUsd)>0&&Number(tour.estimatedTotalUsd)>0?upgradeRoom(tour,hotelUsd,legacyBudget?.97:1):null;
      const pricingOptions={...options,rateCache,verification,requirePrivateRoom,
        requireRepairEvidence:hardened||!!options.publicV2||v56PortfolioMode==='on',capturePortfolioEvidence:v56PortfolioMode!=='off'};
      let priced=await priceFinalTourWithNuitee({ok:true,tour,tours:[tour],diagnostics:{}},pricingQuery,hotelBudgetUsd>0?{...pricingOptions,hotelBudgetUsd,...(policy?{upgradePolicy:policy}:{})}:pricingOptions);
      const overWithRealHotels=p=>pilot?verifiedStays(p?.tour,candidateTour)&&!!p.tour.displayBudget?.lineItems&&!withinPilotBudget(p.tour):p?.diagnostics?.nuiteeLiveStays?.reason==='nuitee-final-tour-over-budget-kept-estimate'||
        ((p?.tour?.stops||[]).length>0&&p.tour.stops.every(st=>st?.hotel?.nuiteeLiveRate)&&
          (Number(p.tour.estimatedTotalUsd)>Number(p.tour.usableTripBudgetUsd)||
           overWithProtectedDisplayBudget(p.tour)));
      // Real hotels push it over: try the cheapest real rooms once. If it still does not
      // fit, the trip does not fit; never show it with the cheaper estimate (GV-HOTEL-HONEST-001).
      // GV-HOTEL-MEM-003: the "cheapest room, any rating" retry would teach memory a lower
      // price than the well-rated rooms trips are planned with (a downward bias); with
      // HOTEL_MEMORY_SKIP_FALLBACK=on memory learns from the first, well-rated pass only.
      const firstObserved=priced?.diagnostics?.nuiteeHotelObservations||[];
      if(verification){
        verification.attempt.firstLiveHotelsUsd=liveStayCosts(priced?.tour).hotelsUsd;
        // Each stay response is classified once per attempt. Cheapest and upgrade passes can reuse it.
        verification.attempt.privateRoomRejections=(priced?.diagnostics?.nuiteeLiveStays?.rows||[])
          .filter(row=>row.roomRejections&&Object.keys(row.roomRejections).length)
          .map(row=>({stop:row.index, counts:row.roomRejections}));
        verification.attempt.stayRateFailures=(priced?.diagnostics?.nuiteeLiveStays?.rows||[])
          .filter(row=>row.rateFailure).map(row=>({stop:row.index,...row.rateFailure}));
        if(stayRetry)verification.attempt.stayFailures=hotelRecovery.failuresOf(priced?.diagnostics?.nuiteeLiveStays?.rows);
      }
      if(overWithRealHotels(priced))priced=await priceFinalTourWithNuitee({ok:true,tour,tours:[tour],diagnostics:{}},pricingQuery,{...pricingOptions,hotelChoice:'cheapest'});
      const spendableMinor=pilot?pilot.protectedMinor:Math.floor((rawQueryBudgetMinor||0)*9/10);
      if(options.selectedDiscovery&&session&&hotelRecovery.alternativesOn(env)&&overWithRealHotels(priced)&&verifiedStays(priced?.tour,candidateTour)){
        const moreHotels=session.stopReason()?null:hotelRecovery.otherHotels(priced.tour,{limitMinor:spendableMinor});
        const other=moreHotels&&await priceFinalTourWithNuitee({ok:true,tour,tours:[tour],diagnostics:{}},pricingQuery,{...pricingOptions,hotelChoice:'cheapest',moreHotels});
        if(other&&hotelRecovery.meets(other.tour,query))priced=other;
      }
      // GV-QUALITY-V55-R2 (FARE_MAP_ADAPTIVE_REPAIR=on, default off): when live flights pass and live hotels exceed
      // the protected budget by a small, 1-night-recoverable margin (e.g. Porto+Madrid C$2,322.80 vs C$2,250 = +3.2%),
      // trim 1 night from the last stop ONLY when dates/duration are explicitly flexible (never alters fixed returnDate
      // or fixed nights), re-verify shifted return flight + modified stay live, and revalidate ALL original user
      // constraints (departureDate, destinationCount, party, minStars/review, live legs/stays, guard, budget).
      const repairDates=repairDateConstraints(query);
      const adaptiveRepairOn=Boolean(options.plannerV2Team)&&String(env.FARE_MAP_ADAPTIVE_REPAIR||'').trim().toLowerCase()==='on';
      if(adaptiveRepairOn&&repairDates.allowed&&!adaptiveRepairUsed&&!candidateTour?._v55Repaired&&overWithRealHotels(priced)&&verifiedStays(priced?.tour,candidateTour)){
        const stopsLive=priced.tour.stops||[];
        const lastStop=stopsLive.at(-1);
        const minTrimFloor=stopsLive.length>1?4:5;
        const protectedTotal=pilot?pilot.protectedMinor/100:Number(priced.tour.usableTripBudgetUsd);
        const liveTotal=pilot?Number(priced.tour.displayBudget?.lineItems?.exactTotal):Number(priced.tour.estimatedTotalUsd);
        const overage=Number.isFinite(liveTotal)&&Number.isFinite(protectedTotal)?liveTotal-protectedTotal:Infinity;
        const lastStayLive=Number(lastStop?.hotel?.nuiteeLiveRate?.totalUsd??lastStop?.hotel?.estimatedStayUsd)||0;
        const lastNightlyEst=lastStop?.nights>0?lastStayLive/lastStop.nights:0;
        const rateRatio=pilot&&Number(priced.tour.estimatedTotalUsd)>0&&Number.isFinite(liveTotal)?liveTotal/Number(priced.tour.estimatedTotalUsd):1;
        const lastNightlyBudgetUnit=lastNightlyEst*rateRatio;
        const enoughCapacity=!session||(session.remainingSends()>=2&&session.remainingMs()>=6000);
        if(enoughCapacity&&lastStop&&Number(lastStop.nights)>=minTrimFloor&&overage>0&&overage<=Math.min(protectedTotal*0.14,lastNightlyBudgetUnit*1.18)){
          const shiftIso=(isoDate,deltaDays)=>{const ms=Date.parse(String(isoDate||'').slice(0,10)+'T00:00:00Z');return Number.isFinite(ms)?new Date(ms+deltaDays*86400000).toISOString().slice(0,10):null;};
          const origStops=candidateTour.stops||[],origLegs=candidateTour.legs||[];
          const newReturnDate=shiftIso(origLegs.at(-1)?.departureDate,-1);
          const newCheckOut=shiftIso(origStops.at(-1)?.departureDate,-1)||newReturnDate;
          if(newReturnDate&&newCheckOut&&origStops.length&&origLegs.length===origStops.length+1){
            adaptiveRepairUsed=true;
            const trimmedStops=origStops.map((st,idx)=>idx===origStops.length-1?{...st,nights:Math.max(2,Number(st.nights)-1),departureDate:newCheckOut}:st);
            const trimmedLegs=origLegs.map((lg,idx)=>idx===origLegs.length-1?{...lg,departureDate:newReturnDate,dateLabel:newReturnDate,providerDateEvidence:lg.providerDateEvidence?{...lg.providerDateEvidence,departureDate:newReturnDate}:lg.providerDateEvidence}:lg);
            const trimmedCandidate={...candidateTour,_v55Repaired:true,stops:trimmedStops,legs:trimmedLegs,totalNights:trimmedStops.reduce((s,st)=>s+(Number(st.nights)||0),0),tripDurationNights:Math.max(2,(Number(candidateTour.tripDurationNights)||0)-1)};
            const repairEntry={route:tripKey(candidateTour),fromNights:Number(candidateTour.totalNights)||null,toNights:trimmedCandidate.totalNights,overage:Math.round(overage*100)/100,outcome:'rejected'};
            try{
              const repFlights=await attempt(trimmedCandidate,verification);
              if(!repFlights.reason&&repFlights.arrivalVerified){
                const repVisual=buildVisualizerTour(repFlights.selected,{...query,month:repFlights.selected.legs[0].departureDate.slice(0,7)},{summary:{enabled:true,source:'fare-map-cached',liveProviderCallsMade:repFlights.ignavSummary?.providerRequests||0}});
                repVisual.fareMap={...(repFlights.selected.fareMap||{}),arrivalDatesVerified:true,hotelDatesRequireVerification:false};
                tripWords(repVisual,trimmedCandidate);
                const repGuard=evaluateTour(repVisual,query);
                const repBlocked=recommendationEligibility(repGuard.tour,query).hardBlocked;
                if(repGuard.accepted&&!repBlocked&&repVisual.itineraryDatePlan?.consistent!==false){
                  const repairPricing={...pricingOptions,requireRepairEvidence:true};
                  let repPriced=await priceFinalTourWithNuitee({ok:true,tour:repGuard.tour,tours:[repGuard.tour],diagnostics:{}},pricingQuery,repairPricing);
                  if(overWithRealHotels(repPriced))repPriced=await priceFinalTourWithNuitee({ok:true,tour:repGuard.tour,tours:[repGuard.tour],diagnostics:{}},pricingQuery,{...repairPricing,hotelChoice:'cheapest'});
                  const rt=repPriced?.tour;
                  const reqDestCount=Number(query.destinationCount)||null;
                  const reqMinStars=Number(query.hotelMinStars)||null;
                  const reqMinRev=Number(query.hotelMinReviewScore)||null;
                  const currency=String(pricingQuery.currency||'CAD').toUpperCase();
                  const legsVerified=rt?.legs?.length===trimmedCandidate.legs.length&&rt.legs.every((l,idx)=>{
                    const proof=l.providerDateEvidence;
                    return l.liveFareVerified===true&&proof?.sourceType==='LIVE'&&proof.exactDateMatch===true&&
                      l.departureDate===trimmedCandidate.legs[idx].departureDate&&proof.departureDate===l.departureDate&&
                      proof.providerCurrency===currency&&Number.isFinite(proof.providerPartyTotalAmount)&&proof.providerPartyTotalAmount>0&&
                      Number(proof.passengers)===party.travellers&&Number.isFinite(Date.parse(proof.observedAt));
                  });
                  const staysVerified=rt?.stops?.length===trimmedCandidate.stops.length&&rt.stops.every((st,idx)=>{
                    const lr=st.hotel?.nuiteeLiveRate;
                    const occupancy=lr?.verifiedOccupancy;
                    const sourceStop=trimmedCandidate.stops[idx];
                    return st.cityId===sourceStop.cityId&&daysBetweenIso(st.arrivalDate,st.departureDate)===st.nights&&
                      st.hotel?.livePriceVerified===true&&lr?.sourceType==='LIVE'&&lr.checkin===st.arrivalDate&&lr.checkout===st.departureDate&&
                      lr.currency===currency&&Number.isFinite(lr.totalUsd)&&lr.totalUsd>0&&lr.feesVerified===true&&
                      Number.isFinite(lr.payAtHotelAmount)&&lr.payAtHotelAmount>=0&&Number.isFinite(Date.parse(lr.observedAt))&&
                      occupancy?.adults===party.adults&&occupancy.children===party.children+party.infants&&occupancy.rooms===party.rooms&&
                      (!reqMinStars||Number(lr.starRating)>=reqMinStars)&&(!reqMinRev||Number(lr.rating)>=reqMinRev);
                  });
                  const constraintsOk=(!repairDates.departure||rt?.legs?.[0]?.departureDate===repairDates.departure)&&
                    (!reqDestCount||rt?.stops?.length===reqDestCount)&&
                    rt?.stops?.reduce((sum,st)=>sum+st.nights,0)===trimmedCandidate.totalNights;
                  if(legsVerified&&staysVerified&&constraintsOk&&!overWithRealHotels(repPriced)&&verifiedStays(rt,trimmedCandidate)&&(!pilot||withinPilotBudget(rt))&&(pilot||Number(rt.estimatedTotalUsd)<=Number(rt.usableTripBudgetUsd))){
                    priced=repPriced;
                    tour=repGuard.tour;
                    repairEntry.outcome='repaired';
                    repairEntry.repairedTotal=pilot?Number(rt.displayBudget?.lineItems?.exactTotal):Number(rt.estimatedTotalUsd);
                    diagnostics.adaptiveRepairs=(diagnostics.adaptiveRepairs||[]).concat([repairEntry]);
                    return {tour:priced.tour,unpriced:tour,arrivalVerified:true,source:trimmedCandidate,repairedFrom:candidateTour};
                  }
                }
              }
            }catch(_){repairEntry.outcome='error';}
            diagnostics.adaptiveRepairs=(diagnostics.adaptiveRepairs||[]).concat([repairEntry]);
          }
        }
      }
      diagnostics.nuiteeLiveStays=priced?.diagnostics?.nuiteeLiveStays||diagnostics.nuiteeLiveStays;
      if(verification){
        Object.assign(verification.attempt.live,liveStayCosts(priced?.tour));
        const total=priced?.tour?.displayBudget?.lineItems?.exactTotal;
        verification.attempt.live.totalMinor=Number.isFinite(total)?Math.round(total*100):null;
        verification.attempt.stayOutcomes=(priced?.diagnostics?.nuiteeLiveStays?.rows||[]).map(row=>row.reason||'ok');
        // V49 rate-deadline experiment: hotel and offer counts per stay (counts only).
        verification.attempt.stayAvailability=(priced?.diagnostics?.nuiteeLiveStays?.rows||[]).map(row=>({hotels:row.hotelsReturned??null,offers:row.offersReturned??null,usable:row.usableOffers??null,providerTimeoutS:row.providerTimeoutS??null}));
      }
      const observed=String(env.HOTEL_MEMORY_SKIP_FALLBACK||'').trim().toLowerCase()==='on'?firstObserved:(priced?.diagnostics?.nuiteeHotelObservations||[]);
      if(observed.length&&!verification?.signal.aborted){diagnostics.hotelObservations=(diagnostics.hotelObservations||0)+observed.length;try{await hotelMemory.record(observed,{...searchOptions,env:searchOptions.env||options.env});}catch(_){}}
      if(overWithRealHotels(priced)){
        if(v56PortfolioMode!=='off'&&v56BudgetFlex.allowed&&verifiedStays(priced?.tour,candidateTour)){
          const liveDisp=Number(priced?.tour?.displayBudget?.lineItems?.exactTotal??priced?.tour?.displayBudget?.exactTotal);
          if(Number.isFinite(liveDisp)&&liveDisp>protectedDisplayBudget&&liveDisp<=v56BudgetFlex.effectiveCeilingDisplay+1e-6){
            flexVerifiedPool.push({tour:priced.tour,unpriced:tour,arrivalVerified:flights.arrivalVerified,source:candidateTour,verification,flexOnly:true});
          }
        }
        const verified=stayRetry&&flights.arrivalVerified&&verifiedStays(priced?.tour,candidateTour)?hotelRecovery.overBudget(priced.tour,{currency:String(pricingQuery.currency||'CAD').toUpperCase(),limitMinor:spendableMinor}):null;
        return {stage:'final-budget',reason:'fare-map-live-hotels-exceed-protected-budget',...(verified?{verified}:{})};
      }
      if(!verifiedStays(priced?.tour,candidateTour))return {reason:'fare-map-hotels-not-all-live',tour:priced?.tour||tour};
      if(options.publicV2){
        const total=priced?.tour?.displayBudget?.lineItems?.exactTotal;
        if(!Number.isFinite(total)||total<=0||!(total<=protectedDisplayBudget))return {stage:'final-budget',reason:'fare-map-live-total-exceeds-protected-budget'};
      }
      if(pilot&&!withinPilotBudget(priced.tour))return {stage:'final-evidence',reason:'fare-map-missing-verified-budget-evidence'};
      // Live hotel prices can push the total over; the spendable budget is a hard line.
      if(!pilot&&!(Number(priced.tour.estimatedTotalUsd)<=Number(priced.tour.usableTripBudgetUsd)))return {stage:'final-budget',reason:'fare-map-live-total-exceeds-protected-budget'};
      return {tour:priced.tour,unpriced:tour,arrivalVerified:flights.arrivalVerified,source:candidateTour};
    }
    return {tour,arrivalVerified:flights.arrivalVerified,source:candidateTour};
  };
  // GV-HOTEL-UPGRADE-002: hotel upgrades by trip role, limits fixed by the product owner.
  //   Lowest cost: none (the cheapest well-rated room, 7.0+, is kept).
  //   Best use: up to +50% per stay; Something different: up to +25% per stay.
  //   Only when the trip, after the search has tried more nights and more cities, still
  //   uses under 75% of the budget (never forced), and the whole trip stays within the
  //   spendable budget: 90% of what the user entered, the 10% reserve counted once.
  const rolePolicy=String(env.HOTEL_UPGRADE_POLICY||'').trim().toLowerCase()==='roles';
  const poolMode=poolRequested;
  const rateCache=new Map();
  let adaptiveRepairUsed=false;
  const UPGRADE_USE_BELOW=.75;
  const upgradePolicyFor=r=>r==='best-balance'?{role:r,perStayPct:.5,minGain:.5}:r==='most-memorable'?{role:r,perStayPct:.25,minGain:.5}:null;
  const upgradeRoom=(t,hotelUsd,share)=>Math.floor(Number(t.usableTripBudgetUsd)*share-(Number(t.estimatedTotalUsd)-hotelUsd));
  // GV-V55.1: preserve original verified baseline before optional accommodation upgrades and record measurable delta.
  function snapshotVerifiedBaseline(tour) {
    if (!tour) return null;
    const exact = Number(tour.displayBudget?.lineItems?.exactTotal);
    const totalUsd = Number(tour.estimatedTotalUsd);
    const flightsUsd = Number(tour.totalFlightEstimateUsd);
    const hotelsUsd = Number(tour.totalHotelEstimateUsd);
    const stops = (tour.stops || []).map(st => {
      const h = st?.hotel || {}, lr = h.nuiteeLiveRate || {};
      const r = Number(h.rating ?? lr.rating ?? h.reviewScore);
      const stars = Number(h.stars ?? lr.starRating);
      return {
        cityId: st.cityId || st.id || null,
        nights: Number(st.nights) || 0,
        hotelId: lr.hotelId || h.nuiteeHotelId || null,
        checkin: lr.checkin || null, checkout: lr.checkout || null,
        hotelName: h.name || h.hotelName || null,
        rating: Number.isFinite(r) && r > 0 ? Math.round(r * 10) / 10 : null,
        stars: Number.isFinite(stars) && stars > 0 ? stars : null,
        boardName: lr.boardName || null,
        refundable: lr.refundableTag==='RFN'?true:lr.refundableTag==='NRFN'?false:null,
        amountUsd: Number.isFinite(Number(lr.totalUsd ?? h.estimatedStayUsd)) ? Math.round(Number(lr.totalUsd ?? h.estimatedStayUsd) * 100) / 100 : null
      };
    });
    const legs = tour.legs || [];
    const totalStops = legs.reduce((s, l) => s + Math.max(0, Number(l.stops ?? l.transfers ?? 0)), 0);
    const totalDurationMin = legs.reduce((s, l) => s + Math.max(0, Number(l.cheapestOneWay?.durationMinutes ?? l.durationMinutes ?? 0)), 0);
    return {
      exactTotal: Number.isFinite(exact) ? Math.round(exact * 100) / 100 : null,
      travelDates: legs.map(leg=>({
        from: leg.from?.airportCode||leg.from?.code||null,
        to: leg.to?.airportCode||leg.to?.code||null,
        departureDate: leg.departureDate||null,
        arrivalDate: leg.providerDateEvidence?.arrivalDate||leg.arrivalDate||null
      })),
      currency: String(tour.displayBudget?.currency || pricingQuery.currency || 'CAD').toUpperCase(),
      totalUsd: Number.isFinite(totalUsd) ? Math.round(totalUsd * 100) / 100 : null,
      flightsUsd: Number.isFinite(flightsUsd) ? Math.round(flightsUsd * 100) / 100 : null,
      hotelsUsd: Number.isFinite(hotelsUsd) ? Math.round(hotelsUsd * 100) / 100 : null,
      stops,
      flights: { legs: legs.length, totalStops, totalDurationMin }
    };
  }
  function attachUpgradeEvidence(prevTour, upgradedTour, kind) {
    const baseline = prevTour?.originalVerifiedBaseline || snapshotVerifiedBaseline(prevTour);
    const after = snapshotVerifiedBaseline(upgradedTour);
    if (!baseline || !after) return upgradedTour;
    const avgOf = (list, key) => {
      const vals = list.map(x => x[key]).filter(Number.isFinite);
      return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
    };
    const isBreakfast = b => /breakfast|half.?board|full.?board|all.?inclusive/i.test(String(b || ''));
    const stopDiffs = after.stops.map((st, idx) => {
      const original = baseline.stops[idx];
      const pre = original?.cityId===st.cityId&&original.checkin===st.checkin&&original.checkout===st.checkout ? original : {};
      return {
        cityId: st.cityId,
        fromHotel: pre.hotelName || null,
        toHotel: st.hotelName || null,
        fromRating: pre.rating ?? null,
        toRating: st.rating ?? null,
        ratingDelta: Number.isFinite(st.rating) && Number.isFinite(pre.rating) ? Math.round((st.rating - pre.rating) * 10) / 10 : null,
        fromRefundable: pre.refundable ?? null,
        toRefundable: st.refundable ?? null,
        fromBoard: pre.boardName || null,
        toBoard: st.boardName || null,
        extraUsd: Number.isFinite(st.amountUsd) && Number.isFinite(pre.amountUsd) ? Math.round((st.amountUsd - pre.amountUsd) * 100) / 100 : null
      };
    });
    const comparableRatings = stopDiffs.filter(s=>Number.isFinite(s.fromRating)&&Number.isFinite(s.toRating));
    const avgRatingBefore = avgOf(comparableRatings, 'fromRating');
    const avgRatingAfter = avgOf(comparableRatings, 'toRating');
    const gainedRefundableStays = stopDiffs.filter(s => s.toRefundable === true && s.fromRefundable === false).length;
    const gainedBreakfastStays = stopDiffs.filter(s => isBreakfast(s.toBoard) && /^(?:room only|ro|self catering)$/i.test(String(s.fromBoard||''))).length;
    const upgradedStaysCount = (upgradedTour.stops || []).filter(st => st?.hotel?.budgetUpgrade).length;
    const evidence = {
      kind,
      originalLive: { exactTotal: baseline.exactTotal, currency: baseline.currency, totalUsd: baseline.totalUsd, hotelsUsd: baseline.hotelsUsd },
      upgradedLive: { exactTotal: after.exactTotal, currency: after.currency, totalUsd: after.totalUsd, hotelsUsd: after.hotelsUsd },
      priceDeltaDisplay: Number.isFinite(after.exactTotal) && Number.isFinite(baseline.exactTotal) ? Math.round((after.exactTotal - baseline.exactTotal) * 100) / 100 : null,
      priceDeltaUsd: Number.isFinite(after.totalUsd) && Number.isFinite(baseline.totalUsd) ? Math.round((after.totalUsd - baseline.totalUsd) * 100) / 100 : null,
      improvements: {
        upgradedStaysCount,
        avgRatingBefore,
        avgRatingAfter,
        ratingDelta: Number.isFinite(avgRatingAfter) && Number.isFinite(avgRatingBefore) ? Math.round((avgRatingAfter - avgRatingBefore) * 100) / 100 : null,
        gainedRefundableStays,
        gainedBreakfastStays,
        stopsReduced: Math.max(0, (baseline.flights?.totalStops || 0) - (after.flights?.totalStops || 0)),
        durationSavedMin: Math.max(0, (baseline.flights?.totalDurationMin || 0) - (after.flights?.totalDurationMin || 0)),
        stops: stopDiffs
      }
    };
    return { ...upgradedTour, originalVerifiedBaseline: baseline, upgradeEvidence: evidence };
  }
  async function upgradeForRole(r){
    const policy=upgradePolicyFor(r.role);
    if(!policy||!r.unpriced)return r;
    const use=Number(r.tour.estimatedTotalUsd)/Math.max(1,Number(r.tour.usableTripBudgetUsd));
    if(!(use<UPGRADE_USE_BELOW))return r;
    const liveHotelUsd=(r.tour.stops||[]).reduce((sum,st)=>sum+(Number(st?.hotel?.estimatedStayUsd??st?.hotel?.totalStayUsd)||0),0);
    const hotelBudgetUsd=upgradeRoom(r.tour,liveHotelUsd,1);
    if(!(hotelBudgetUsd>liveHotelUsd))return r;
    let priced;
    try{priced=await priceFinalTourWithNuitee({ok:true,tour:r.unpriced,tours:[r.unpriced],diagnostics:{}},pricingQuery,{...options,rateCache,hotelBudgetUsd,upgradePolicy:policy,verification:r.verification,requirePrivateRoom,requireRepairEvidence:hardened,capturePortfolioEvidence:v56PortfolioMode==='shadow'});}catch(_){return r;}
    const t=priced?.tour,stops=t?.stops||[];
    if(!verifiedStays(t,r.source)||(pilot?!withinPilotBudget(t):overWithProtectedDisplayBudget(t)||!(Number(t.estimatedTotalUsd)<=Number(t.usableTripBudgetUsd))))return r;
    if(!stops.some(st=>st?.hotel?.budgetUpgrade))return r;
    const withEvidence=attachUpgradeEvidence(r.tour,t,'role-upgrade');
    diagnostics.roleUpgrades=(diagnostics.roleUpgrades||[]).concat([{role:r.role,upgraded:stops.filter(st=>st?.hotel?.budgetUpgrade).length,extraUsd:stops.reduce((x,st)=>x+(Number(st?.hotel?.budgetUpgrade?.extraUsd)||0),0),priceDeltaDisplay:withEvidence.upgradeEvidence?.priceDeltaDisplay??null,ratingDelta:withEvidence.upgradeEvidence?.improvements?.ratingDelta??null}]);
    return {...r,tour:withEvidence};
  }
  const topUpOn=String(env.FARE_MAP_BEST_USE_TOPUP||'').trim().toLowerCase()==='on';
  const TOPUP_FROM=.85/.9,TOPUP_TO=.97;
  async function topUpBestUse(r){
    // The pool's Lowest Cost slot stays cheap on a signed-in page; a guest who is shown it sees it as Best Use.
    if(!r?.unpriced||(!pilot&&r.source?.lowestCostSlot&&want>1))return r;
    const spendable=Number(r.tour.usableTripBudgetUsd),use=Number(r.tour.estimatedTotalUsd)/Math.max(1,spendable);
    if(!(spendable>0)||!(use<TOPUP_FROM))return r;
    const liveHotelUsd=(r.tour.stops||[]).reduce((sum,st)=>sum+(Number(st?.hotel?.estimatedStayUsd??st?.hotel?.totalStayUsd)||0),0);
    const hotelBudgetUsd=upgradeRoom(r.tour,liveHotelUsd,TOPUP_TO);
    if(!(hotelBudgetUsd>liveHotelUsd))return r;
    const lux=String(env.FARE_MAP_LUXURY_TIERS||'').trim().toLowerCase()==='on'&&Number(r.tour.totalBudgetUsd)>=9000;
    const policy={role:'best-balance',perStayPct:lux?2.5:Number(r.tour.totalBudgetUsd)>=5000?1.5:.5,minGain:.5};
    let priced;
    try{priced=await priceFinalTourWithNuitee({ok:true,tour:r.unpriced,tours:[r.unpriced],diagnostics:{}},pricingQuery,{...options,rateCache,hotelBudgetUsd,upgradePolicy:policy,verification:r.verification,requirePrivateRoom,requireRepairEvidence:hardened,capturePortfolioEvidence:v56PortfolioMode==='shadow'});}catch(_){return r;}
    const t=priced?.tour,stops=t?.stops||[];
    if(!verifiedStays(t,r.source)||(pilot?!withinPilotBudget(t):overWithProtectedDisplayBudget(t)||!(Number(t.estimatedTotalUsd)<=spendable)))return r;
    if(!stops.some(st=>st?.hotel?.budgetUpgrade)||!(Number(t.estimatedTotalUsd)>Number(r.tour.estimatedTotalUsd)))return r;
    const withEvidence=attachUpgradeEvidence(r.tour,t,'best-use-topup');
    diagnostics.bestUseTopUp={fromUse:Number(use.toFixed(3)),toUse:Number((Number(t.estimatedTotalUsd)/spendable).toFixed(3)),upgraded:stops.filter(st=>st?.hotel?.budgetUpgrade).length,priceDeltaDisplay:withEvidence.upgradeEvidence?.priceDeltaDisplay??null,ratingDelta:withEvidence.upgradeEvidence?.improvements?.ratingDelta??null};
    return {...r,tour:withEvidence};
  }
  // The page asks for each trip role separately (best overall, lowest cost, most
  // inspiring) in parallel; give each role its own route so three different trips come back.
  const rawRole=String(query.routeRole||query.tourRole||query.pickRole||'').trim().toLowerCase();
  const role=rawRole==='stretch'?'stretch':normalizePickRole670a(rawRole);
  const roleList=role&&Array.isArray(result.roleCandidates?.[role])&&result.roleCandidates[role].length?result.roleCandidates[role]:null;
  // The page asks again with diversityExcludedRoutes when two options came back the same
  // (parallel searches can differ slightly); skip those trips, using any role's backups.
  let excluded=new Set();
  for(const raw of [query.diversityExcludedRoutes,query.seenRoutes]){try{for(const x of (Array.isArray(raw)?raw:JSON.parse(raw||'[]')))excluded.add(String(x).toLowerCase());}catch{}}
  const tripKey=t=>(t?.stops||[]).map(st=>String(st.cityId||st.city||'').toLowerCase()).join('>');
  // GV-REC-V2: which engine produced a trip, and the V2 lane of the live check. In a V2 search (team accounts only)
  // PLANNER_V2_LIVE_SLOTS (0-3, default 2) of the page are reserved for V2's trips: they are checked first, in V2's own
  // order (its verification planner, kept as poolRank), alongside the current engine's lead trip as the fallback, and
  // when one fails the next V2 trip takes its slot. Passing V2 trips fill the page first. The current engine's order
  // and fallback rules apply to every other slot. Budget protection, the send cap and the deadline are unchanged.
  const engineOf=t=>t?.selectionSource==='planner-v2'?'planner-v2':'current';
  const isV2=t=>engineOf(t)==='planner-v2';
  const v55QualityOn=qualityEligible&&(String(env.PLANNER_V2_QUALITY_V55||'').trim().toLowerCase()==='on'||options.v55Quality===true);
  const v2Slots=v2Team?(()=>{const e=options.env||process.env;const raw=(want===1&&e.PLANNER_V2_GUEST_LIVE_SLOTS!==undefined&&e.PLANNER_V2_GUEST_LIVE_SLOTS!=='')?e.PLANNER_V2_GUEST_LIVE_SLOTS:e.PLANNER_V2_LIVE_SLOTS;const n=raw===undefined||raw===''?2:Math.trunc(Number(raw));return Number.isFinite(n)?Math.max(0,Math.min(3,n)):2;})():0;
  // GV-V55.1: scope FARE_MAP_DEADLINE_SCHEDULER strictly to the authenticated team lane (never alters public V1 traffic).
  const deadlineSchedulerOn=qualityEligible&&(String(env.FARE_MAP_DEADLINE_SCHEDULER||'').trim().toLowerCase()==='on'||options.deadlineScheduler===true);
  const adaptiveUpgradeOn=Boolean(options.plannerV2Team)&&String(env.FARE_MAP_ADAPTIVE_UPGRADE||'').trim().toLowerCase()==='on';
  const minRequiredMsFor=t=>{
    const baseMin=Math.max(2000,Number(env.FARE_MAP_MIN_CHECK_MS)||6000);
    if(!deadlineSchedulerOn)return baseMin;
    const stops=(t?.stops||[]).length;
    const shapeMs=stops>=3?(hotelPrefetch?11500:14500):stops===2?(hotelPrefetch?9500:12000):(hotelPrefetch?5500:7500);
    return Math.max(baseMin,shapeMs);
  };
  const byV2=(a,b)=>(Number(a.plannerV2?.v2Rank)||99)-(Number(b.plannerV2?.v2Rank)||99);
  const verifiedLog=[];
  const failedGroups=new Set(opportunitySource.history({failedRoutes:query.failedRoutes}).failed);
  const failedChecks=failureScope?.readExact(query.failedChecks);
  const notFailed=t=>scopedFailures?(!failedChecks.size||!failedChecks.has(failureScope.candidateKey(t,query))):
    !failedGroups.size||!failedGroups.has(opportunitySource.groupIdOfRoute(tripKey(t)));
  const single=t=>t.stops?.length===1;
  // GV-AVAILABILITY-001: home is the departure country (any origin), not a fixed country.
  const homeCC=String(query.originCountry||result?.requested?.origin?.countryCode||'').toUpperCase();
  const touchesHome=t=>!!homeCC&&(t.stops||[]).some(st=>String(st.countryCode||'').toUpperCase()===homeCC);
  const internationalSingle=t=>single(t)&&!!t.stops[0].countryCode&&(tiersOn?!touchesHome(t):t.stops[0].countryCode!=='CA');
  // Tier 1 international multi-city, 2 international single, 3 domestic multi, 4 domestic single.
  const tierOf=t=>(touchesHome(t)?3:1)+(single(t)?1:0);
  // Realistic fit: planned flights with a live-price margin (FARE_MAP_FIT_FLIGHT_MARGIN, 1-2) plus
  // planned hotels within the protected budget. Only orders checks within a tier; never a verdict.
  // Default 1 (pool order kept): offline, 1.25 traded one solo multi-city card for a couple card.
  const fitMargin=Math.max(1,Math.min(2,Number(env.FARE_MAP_FIT_FLIGHT_MARGIN)||1));
  // Availability first: realistic means the projected live price (projectedUse) fits.
  const projectedFit=t=>{const u=projectedUse(t,env);return u==null||u<=1;};
  const realisticFit=t=>{
    const f=Number(t?.totalFlightEstimateUsd),h=Number(t?.totalHotelEstimateUsd),p=Number(t?.usableTripBudgetUsd);
    return !(Number.isFinite(f)&&Number.isFinite(h)&&p>0)||f*fitMargin+h<=p;};
  const confidenceOf=t=>rescueConfidence(t,env)??-1;
  const eligibleShape=t=>tiersOn||!pilot||(pilot.requireMulti?t.stops?.length>=2:
    !single(t)||Number(query.budget)<1500||internationalSingle(t));
  // GV-REC-V2 team testing (PLANNER_V2_HOTEL_PREFETCH=on, V2 searches only, off by default): each stay's hotel quote
  // starts with the planned dates while the flights are checked. When the live flights keep those dates the stay
  // check reuses the reply already in flight (rateCache); when they move a check-in, the stay is quoted again as
  // before. Prefetches are metered by the same send cap and stopped by the same deadline.
  const v2HotelPrefetch=v2Team&&String((options.env||process.env).PLANNER_V2_HOTEL_PREFETCH||'').trim().toLowerCase()==='on'&&!options.applyNuiteeLiveStays;
  // GV-REC-V2-V52 (NUITEE_EARLY_STAYS=on, default off; every audience): the same prefetch for the first
  // NUITEE_EARLY_STAYS_MAX candidates checked (default 2, 1-4), so their hotel quotes run alongside their flights
  // instead of starting after them. Same send cap, deadline, budget rules and request bodies; a candidate whose live
  // flights move a check-in is quoted again for that stay, exactly as before (the extra send is bounded by the max).
  const earlyStays=(()=>{const env=options.env||process.env;if(String(env.NUITEE_EARLY_STAYS||'').trim().toLowerCase()!=='on'||options.applyNuiteeLiveStays||!nuiteeReliabilityScoped(env,v2Team,options.nuiteeV1Cohort===true))return 0;
    const n=Math.round(Number(env.NUITEE_EARLY_STAYS_MAX));return Number.isFinite(n)?Math.max(1,Math.min(4,n)):2;})();
  let earlyStaysUsed=0;
  reliabilityArm.earlyStays=earlyStays;
  // Trip bank: landing days are known, so stays can be asked together with the flights. Only for a search that holds banked trips.
  const compete=options.bankMemory?require('../trip-bank/compete'):null,banked=t=>!!compete?.banked(t);
  const bankOn=!!compete&&!options.applyNuiteeLiveStays&&((result.pool||[]).some(banked)||banked(options.discoveryPlan));
  const hotelPrefetch=v2HotelPrefetch||earlyStays>0||bankOn||!!stayRetry;
  // V53: with PLANNER_V2_HOTEL_PREFETCH=on, a V2 team search already prefetches every candidate's stays, so
  // NUITEE_EARLY_STAYS adds nothing there; recorded so a team experiment is not read as its effect.
  if(earlyStays>0&&v2HotelPrefetch)diagnostics.earlyStaysCoveredByV2Prefetch=true;
  const arrivalAwarePrefetch=!!options.publicV2||!!stayRetry||
    (Boolean(options.plannerV2Team)&&(hardened||v55QualityOn||String(env.NUITEE_ARRIVAL_AWARE_PREFETCH||'').trim().toLowerCase()==='on'));
  const withPrefetch=fn=>hotelPrefetch?(t,verification)=>{
    const early=!v2HotelPrefetch;
    const known=!!stayRetry||(bankOn&&banked(t));
    if(!early||known||earlyStaysUsed<earlyStays){
      if(early&&!known){earlyStaysUsed++;reliabilityArm.earlyStaysUsed=earlyStaysUsed;}
      try{require('../live-fares/nuitee-live-stays').prefetchNuiteeStays(t,pricingQuery,{...options,rateCache,verification,requirePrivateRoom,requireRepairEvidence:hardened,arrivalAwarePrefetch,...(hardened?{prefetchLimit:2}:{})});
        if(early)diagnostics.earlyStays=(diagnostics.earlyStays||0)+1;else diagnostics.v2HotelPrefetch=(diagnostics.v2HotelPrefetch||0)+1;}catch(_){}
    }
    return fn(t,verification);}:fn;
  const shareVerification=async(t,reservedSends=0,maxCandidateSends=Infinity)=>{
    if((hardened||options.publicV2)&&!matchesOriginalDates(t))return {reason:'fare-map-original-date-constraint',stage:'itinerary'};
    const wrapExp=v=>options.experimentBudget&&typeof options.experimentBudget.wrapVerification==='function'
      ?options.experimentBudget.wrapVerification(v,options.experimentSearchTag||tripKey(t)):v;
    if(session)return session.verify(t,{verifyFlights:(src,v)=>withPrefetch(attempt)(src,wrapExp(v)),verifyStays:(source,flights,verification)=>build(source,flights,true,wrapExp(verification)),reservedSends,maxCandidateSends});
    const flights=await attempt(t);
    return flights.reason?flights:build(t,flights,requireLive);
  };
  const verificationStop=()=>{
    const reason=session?.stopReason();
    if(reason==='verification-provider-budget')return 'stopped-live-check-provider-budget';
    return reason||(liveAttempts.length&&Date.now()-started>deadlineMs) ? 'stopped-live-check-time-limit' : null;
  };
  const finishShown=(row,tour)=>{
    if(!row.verification)return;
    row.verification.attempt.shown=true;
    const exact=Number(tour?.displayBudget?.lineItems?.exactTotal);row.verification.attempt.finalLive={...liveStayCosts(tour),totalMinor:Number.isFinite(exact)?Math.round(exact*100):null};
  };
  const optionalUpgrade=async(fn,row)=>{
    if(row?.repairedFrom||options.experimentBudget||options.publicV2)return row;
    if(!session)return fn(row);
    if(session.stopReason()==='verification-deadline')return row;
    const upgraded=await session.run(()=>fn(row));
    return upgraded.tour?upgraded:row;
  };
  let candidates=roleList||result.tours.slice(0,2);
  if(excluded.size){const fresh=candidates.filter(t=>!excluded.has(tripKey(t)));const others=Object.values(result.roleCandidates||{}).flat().filter(t=>!excluded.has(tripKey(t))&&!fresh.includes(t));candidates=[...fresh,...others].filter((t,i,a)=>a.findIndex(x=>tripKey(x)===tripKey(t))===i).slice(0,3);diagnostics.excludedRoutes=excluded.size;}
  // The main pick never gives up early: after its own trips, it tries the cheaper
  // lowest-cost trips (at most 5 checks in all, still inside the time limit).
  // ...then the cheapest unused trips (domestic or one city) before giving up: at most
  // 7 checks, still inside the time limit. Failures here are mostly hotel prices
  // (Nuitee, no Ignav cost); each extra flight check is 2-3 Ignav calls.
  if(role==='best-balance'&&roleList&&!excluded.size){const extra=[...(result.roleCandidates['lowest-cost']||[]).slice(0,2),...(result.roleCandidates.fallback||[])].filter((t,i,a)=>!candidates.some(c=>tripKey(c)===tripKey(t))&&a.findIndex(x=>tripKey(x)===tripKey(t))===i);candidates=[...candidates,...extra].slice(0,7);}
  if(pilot)candidates=[...candidates,...singleCityBackups.filter(t=>!candidates.some(c=>tripKey(c)===tripKey(t)))].filter(t=>eligibleShape(t)&&!excluded.has(tripKey(t))).sort((a,b)=>Number(single(a))-Number(single(b)));
  const earlyMode=String(env.FARE_MAP_EARLY_TRAVEL_BURDEN||'').trim().toLowerCase();
  // PR #300 review (A): the screen applies only where a trip must pass the live check and the final guard (no
  // estimate fallback), and each distinct dated candidate is screened and counted once, whichever path meets it.
  const earlyVerdicts=new Map();
  const estimatesAllowed=String(env.FARE_MAP_SHOW_ESTIMATES||'').trim().toLowerCase()==='true';
  const earlyFilter=earlyMode==='on'||earlyMode==='shadow' ? t=>{
    if(!requireLive||estimatesAllowed||t.selectionSource==='planner-v2')return true;
    const key=JSON.stringify([tripKey(t),(t.legs||[]).map(l=>l?.departureDate??null)]);
    if(earlyVerdicts.has(key))return earlyVerdicts.get(key);
    const rules=require('../routing/early-travel-burden').earlyBurden(t,query,options.earlyScheduleEvidence);
    earlyVerdicts.set(key,!rules.length||earlyMode!=='on');
    if(!rules.length)return true;
    const stats=diagnostics.earlyTravelBurden??={mode:earlyMode, flagged:0, reasons:{}};
    stats.flagged++;
    for(const rule of rules)stats.reasons[rule]=(stats.reasons[rule]||0)+1;
    return earlyMode!=='on';
  }:null;
  if(!poolMode)for(const t of candidates)if(!notFailed(t))shuffle.note('failed',t);
  candidates=candidates.filter(notFailed);
  if(roleList)diagnostics.fareMapRole=role;
  // Best use of budget: hotels may be upgraded with the money the route leaves unspent.
  const useBudget=role==='best-balance'&&!!roleList;
  let outcome=null;const liveAttempts=[],checked=[];
  // Pool mode (GV-POOL-001): one request returns up to three live-checked trips from the
  // search's varied pool, skipping trips the page has already shown (seenRoutes), so
  // refreshing rotates through the pool. Trips are checked a few at a time in parallel;
  // labels are given after live prices are known, so "Lowest cost" is the real cheapest.
  try {
  if(poolMode){
    const strategy=env.FARE_MAP_POOL_SPARE_STRATEGY||(query.poolSpare??2);
    // GV-REC-AVAILABILITY-004 (FARE_MAP_MEMBER_FILL, off by default; member pages only, guests unchanged):
    //   initial: the Toronto policy's lead round (head, most confident affordable trip, third pick; no
    //            spares) is widened on member pages to want + 2 with the next most confident trips
    //            projected to fit. (Plain tier order was measured worse: GV_REC_AVAILABILITY_004.md.)
    //   refill:  when a member check finishes, the next trip starts while the trips passed so far plus
    //            the checks still running are fewer than want (guests still stop at the first pass).
    //   on:      both. The request cap, deadline, late-start guard, 8-check limit and 90% gate are
    //            unchanged. Checks member fill adds (the extra first-round trips, refills) start only when
    //            every trip in flight still fits at its maximum sends (each flight leg plus two hotel quotes
    //            per stay: the strict pass and its cheapest-room retry); the original picks are admitted
    //            exactly as before.
    const memberFill=String(env.FARE_MAP_MEMBER_FILL||'').trim().toLowerCase();
    const memberWide=want>1&&tiersOn&&!!session&&(memberFill==='on'||memberFill==='initial');
    const memberRefill=want>1&&availOn&&!!session&&(memberFill==='on'||memberFill==='refill');
    const maxSendsOf=t=>(t?.legs||[]).length+2*(t?.stops||[]).length;
    // GV-TRIP-BANK-PROD-002: with the bank's memory at hand, the next checks are the best trips of both systems together
    // (trip-bank/compete.js): how likely each is to pass, what it offers, and few places in common with trips already chosen.
    // As soon as a check fails, the best remaining trip takes its place. Caps, deadline, 8-check limit and 90% gate unchanged.
    const bankLane=!!tripBank&&!v2Team&&!hardened&&availOn&&!!session&&!options.selectedDiscovery;
    const bankPicks=(n,taken,left)=>{
      const floor=taken.length?compete.MIN_CHANCE:0,cost=t=>(t?.legs||[]).length+(t?.stops||[]).length;
      return compete.first(queue.filter(t=>tripBank.chance(t)>=floor),n,{home:tripBank.home,chance:tripBank.chance,value:tripBank.value,shown:taken,
        fits:(t,chosen)=>chosen.reduce((m,x)=>m-cost(x),left)>=cost(t)});};
    if(memberWide||memberRefill)diagnostics.memberFill=memberFill;
    // GV-RECS-ROTATE-001: with FARE_MAP_REFRESH_ROTATION=on, the unseen trips are ordered to
    // repeat the fewest cities, countries and months already shown on this page.
    const sourcePool=[...(result.pool||[]),...singleCityBackups.filter(t=>!(result.pool||[]).some(c=>tripKey(c)===tripKey(t)))].filter(eligibleShape);
    // A selection is an authenticated, exact dated plan, not a new ranking request.
    // Apply the same exclusions, schedule, fare, stay and final budget checks below.
    const estimatedPool=options.selectedDiscovery?
      require('../discovery/selective').selectedQueue(sourcePool,options.selectedDiscovery,options.discoveryPlan).filter(eligibleShape):sourcePool;
    estimatedPoolSize=estimatedPool.length;
    const queue=String(env.FARE_MAP_REFRESH_ROTATION||'').trim().toLowerCase()==='on'&&excluded.size?optimizer.rotateQueue(estimatedPool,excluded):estimatedPool.filter(t=>!excluded.has(tripKey(t)));
    for(const t of estimatedPool)if(excluded.has(tripKey(t)))shuffle.note('seen',t);
    const citiesOf=t=>new Set((t?.stops||[]).map(st=>String(st.cityId||st.city||'').toLowerCase()).filter(Boolean));
    const sharesAnyCity=(a,b)=>{const ca=citiesOf(a);for(const c of citiesOf(b))if(ca.has(c))return true;return false;};
    // GV-V55.1: evidence-aware V1 pre-verification screen (transit burden + minimum useful stay under reliable arrival offset).
    // Preserves valid V1 alternatives (never empties V1 fallback pool) while dropping doomed checks like 4n transatlantic singles
    // or CMN>LIS 2n stays before burning Ignav/Nuitee sends.
    const v1PreScreenReason=t=>{
      if(isV2(t)||!requireLive||estimatesAllowed)return null;
      return require('../routing/early-travel-burden').earlyBurden(t,query,options.earlyScheduleEvidence)[0]||null;
    };
    if(v55QualityOn&&v2Team){
      const deferred=queue.filter(v1PreScreenReason);
      if(deferred.length&&deferred.length<queue.length){
        const set=new Set(deferred);
        queue.splice(0,queue.length,...queue.filter(t=>!set.has(t)),...deferred);
        diagnostics.v1PreScreened={deferred:deferred.length};
      }
    }
    for(let i=queue.length-1;i>=0;i--){if(!notFailed(queue[i])){shuffle.note('failed',queue[i]);queue.splice(i,1);}else if(earlyFilter&&!earlyFilter(queue[i]))queue.splice(i,1);}
    // Member fill: the pool can hold the same route twice (same cities and dates, e.g. a single-city trip that is
    // also the Lowest Cost slot); a member page checks and shows each route once.
    // GV-REC-WEEK1 (FARE_MAP_DEDUPE_ROUTES=on, off by default): the same for every page, guests included.
    const dedupeRoutes=v56PortfolioMode==='on'||memberWide||memberRefill||String(env.FARE_MAP_DEDUPE_ROUTES||'').trim().toLowerCase()==='on';
    if(dedupeRoutes){const seen=new Set();for(let i=0;i<queue.length;){const k=tripKey(queue[i]);if(seen.has(k)){queue.splice(i,1);diagnostics.routeDuplicatesRemoved=(diagnostics.routeDuplicatesRemoved||0)+1;}else{seen.add(k);i++;}}}
    const intelligence=env.FARE_MAP_DESTINATION_DISCOVERY==='on';
    if(intelligence&&excluded.size){
      const unordered=k=>k.split('>').sort().join('>');
      const visited=new Set([...excluded].map(unordered));
      for(let i=queue.length-1;i>=0;i--)if(visited.has(unordered(tripKey(queue[i])))){shuffle.note('seen',queue[i]);queue.splice(i,1);}
    }
    // Only a server-authenticated Explore selection enters this branch.
    if (options.selectedDiscovery) {
      if (!session || options.publicV2 || v2Team) return {ok:false};
      // Await here so the enclosing finally does not close the supplier session mid-check.
      return await require('../discovery/selective').verifyOne(queue, options.selectedDiscovery, async source => {
        const checked = await shareVerification(source);
        if (checked.reason) { options.bankMemory?.keep(source,checked); return checked; }
        if (!checked.tour || !verifiedStays(checked.tour, source)) return {reason:'fare-map-hotels-not-all-live'};
        if (pilot ? !withinPilotBudget(checked.tour) : overWithProtectedDisplayBudget(checked.tour)) {
          options.bankMemory?.failed(source,'fare-map-live-total-exceeds-protected-budget');
          return {reason:'fare-map-live-total-exceeds-protected-budget'};
        }
        options.bankMemory?.keep(source,checked);
        return checked;
      });
    }
    if (options.discoverySnapshot && !options.publicV2 && !v2Team) {
      // GV-TRIP-BANK-PROD-002: explorePool exists only with a trip bank. Same exclusions as the queue; a click still runs the full live check.
      const more=explorePool.filter(t=>eligibleShape(t)&&!excluded.has(tripKey(t))&&notFailed(t)&&(!earlyFilter||earlyFilter(t)));
      options.discoverySnapshot([...queue,...more],{bank:tripBank});
    }
    if((pilot||want===1)&&env.FARE_MAP_GUEST_ARRIVAL_RISK==='on'&&preferSaferGuestStart(queue))diagnostics.guestArrivalRiskReordered=true;
    // GV-RECS-GUEST-002 (FARE_MAP_GUEST_ORDER=on, off by default): a guest sees one trip, labelled
    // Best Use, so the pool's Lowest Cost slot is checked last for guests, and after a failed
    // check the next of the following three viable trips is the one planned to use the most of
    // the budget (pool score within 0.1 and no more live-check risk than the next one). Only the
    // order changes: the guest page still stops at the first trip that passes (no extra checks).
    const guestOrder=v56PortfolioMode!=='on'&&(pilot||want===1)&&String(env.FARE_MAP_GUEST_ORDER||'').trim().toLowerCase()==='on';
    if(guestOrder){const i=queue.findIndex(t=>t.lowestCostSlot);if(i>=0&&i<queue.length-1){queue.push(...queue.splice(i,1));diagnostics.guestLowestSlotLast=true;}}
    // GV-V54 Phase 3 (SCHEDULE_PRESCREEN=off|shadow|on, default off): advisory AeroDataBox schedule screen on the
    // verification queue. Scoped strictly to the authenticated team lane (options.plannerV2Team) so public V1/guest
    // searches are never affected even if the flag is set.
    const schedIntel=require('../schedules/schedule-intelligence');
    const schedEligible=!!options.plannerV2Team||options.scheduleAllowOfflineTest===true;
    const schedMode=schedEligible?schedIntel.prescreenMode(env):'off';
    if(schedMode!=='off'){
      const {scheduleIndex:schedIdx}=require('../schedules/gateway-connectivity-interface').receiveRecommendationEvidence({
        env,now:options.now||Date.now(),scheduleIndex:options.scheduleIndex,scheduleDataset:options.scheduleDataset,includeSchedule:true
      });
      const summary={mode:schedMode,loaded:!!schedIdx,screened:queue.length,practical:0,caution:0,impractical:0,unknown:0,demoted:0,multiCarrierLegs:0,overnightLegs:0};
      if(schedIdx&&queue.length){
        const impracticalSet=new Set();
        for(const t of queue){
          const shortTrip=(Number(t.totalNights||t.tripDurationNights)||0)<=5;
          const legSpecs=(t.legs||[]).map(l=>({from:l.fromCode||l.from?.airportCode||l.from?.code,to:l.toCode||l.to?.airportCode||l.to?.code,date:l.departureDate,shortTrip}));
          const s=schedIntel.screenItinerary(legSpecs,schedIdx,{now:options.now||Date.now()});
          summary[s.status]=(summary[s.status]||0)+1;
          summary.multiCarrierLegs+=s.multiCarrierLegs;
          summary.overnightLegs+=s.overnightLegs;
          if(s.status==='impractical')impracticalSet.add(t);
        }
        if(schedMode==='on'&&impracticalSet.size&&impracticalSet.size<queue.length){
          const keep=queue.filter(t=>!impracticalSet.has(t)),demoted=queue.filter(t=>impracticalSet.has(t));
          queue.splice(0,queue.length,...keep,...demoted);
          summary.demoted=demoted.length;
        }
      }
      diagnostics.schedulePrescreen=summary;
    }
    const abroadBackups=String(env.FARE_MAP_ABROAD_BACKUPS||'').trim().toLowerCase()==='on'&&Number(result?.requested?.budgetUsd)>=1100;
    // Compare verified experience before price utilization; this score is independent of price.
    const indepQuality=row=>{
      const tr=row?.tour,sts=tr?.stops||[],lgs=tr?.legs||[];
      if(!sts.length)return 0;
      const totalN=sts.reduce((s,st)=>s+Math.max(0,Number(st.nights)||0),0);
      const minN=Math.min(...sts.map(st=>Math.max(0,Number(st.nights)||0)));
      const nonstop=lgs.length?lgs.filter(l=>Number(l.stops??l.transfers??0)===0).length/lgs.length:0;
      const avgRat=sts.reduce((s,st)=>s+Number(st.hotel?.rating||st.hotel?.nuiteeLiveRate?.rating||7.5),0)/sts.length;
      const tRank=row.source?Math.max(0,4-tierOf(row.source))/3:0.5;
      return 0.30*tRank+0.25*(sts.length>=2?1:0.35)+0.25*(Math.min(1,totalN/8)*0.6+Math.min(1,minN/3)*0.4)+0.10*nonstop+0.10*Math.max(0,Math.min(1,(avgRat-6)/3.5));
    };
    const shown=[], retainedSpares=[];let checks=0,rounds=0,spareOk=0,sparesStarted=0;
    const checkedReason=new Map(), exactFailures=new Map();
    const sessionBudgetMs=session?.remainingMs?.()||deadlineMs;
    // GV-AVAILABILITY-001: a lower-tier trip that passes while higher-tier trips are still unchecked
    // is held here; checking continues on higher tiers only (time and sends permitting), and it is
    // shown only if none of them passes. International multi-city stays the preferred result.
    let provisional=null,provisionalLowCost=false,adaptiveUpgradeTried=false;const triedTiers=new Set();
    while(shown.length<want&&queue.length&&checks<8){
      if(provisional&&!shown.length){
        const better=provisionalLowCost
          ?queue.filter(t=>tierOf(t)<tierOf(provisional.source)||(t.stops?.length||0)>(provisional.source?.stops?.length||0)||Number(t.poolScore||0)>Number(provisional.source?.poolScore||0)+0.03)
          :queue.filter(t=>tierOf(t)<tierOf(provisional.source));
        if(!better.length||(provisionalLowCost&&adaptiveUpgradeTried))break;
        if(provisionalLowCost)adaptiveUpgradeTried=true;
        queue.splice(0,queue.length,...better);
      }
      const stopped=verificationStop();
      if(stopped){liveAttempts.push(stopped);break;}
      const sendsOf=t=>(t?.legs||[]).length+(t?.stops||[]).length;
      if(tiersOn){
        // Tier order, then trips that realistically fit before those likely over budget live.
        // Tier order, then trips that realistically fit. Availability first keeps this head (the
        // preferred trip still leads) and adds a confident affordable trip beside it (below).
        // Availability first: within a tier, trips projected to fit at live-like prices come first.
        queue.sort((a,b)=>tierOf(a)-tierOf(b)||(availOn?Number(!projectedFit(a))-Number(!projectedFit(b)):0)||Number(!realisticFit(a))-Number(!realisticFit(b)));
        // Member pages (several cards per round): with availability first, the first batch holds at
        // least one trip projected to fit at live-like prices, the most confident one.
        if(availOn&&want>1&&!shown.length&&rounds===0){const surest=queue.filter(t=>confidenceOf(t)>=0).sort((a,b)=>confidenceOf(b)-confidenceOf(a))[0];
          const w=Math.max(1,want);if(surest&&queue.indexOf(surest)>=w&&!queue.slice(0,w).some(projectedFit)){queue.splice(queue.indexOf(surest),1);queue.splice(w-1,0,surest);diagnostics.availabilityMemberSlot=true;}}
        // Reserve capacity for a fallback: before the first card, if the sends left after the head
        // would not cover the best lower-tier trip, or half the deadline is gone after a failed
        // round, check the lower tier now instead of spending the rest on the head's tier.
        if(!shown.length&&session&&(want===1||pilot)&&queue.length>1){
          const lower=queue.findIndex(t=>tierOf(t)>tierOf(queue[0]));
          if(lower>0&&(session.remainingSends()-sendsOf(queue[0])<sendsOf(queue[lower])||(rounds>0&&session.remainingMs()<sessionBudgetMs/2))){
            queue.unshift(...queue.splice(lower,1));diagnostics.fallbackTierPromoted=(diagnostics.fallbackTierPromoted||0)+1;}
        }
        // The last check slots (of 8) go to tiers not tried yet, best first, so failed checks in one
        // tier never use the whole allowance before the fallbacks get a turn.
        if(!shown.length&&!provisional&&queue.length>1&&8-checks<=2){
          const untried=queue.findIndex(t=>!triedTiers.has(tierOf(t)));
          if(untried>0&&triedTiers.has(tierOf(queue[0]))){queue.unshift(...queue.splice(untried,1));diagnostics.fallbackTierReserved=(diagnostics.fallbackTierReserved||0)+1;}
        }
      }else if(pilot){
        queue.sort((a,b)=>Number(single(a))-Number(single(b)));
        if(!shown.length&&(session.remainingSends()<=3||checks===7)){
          const fallback=queue.findIndex(internationalSingle);
          if(fallback>0)queue.unshift(...queue.splice(fallback,1));
        }
      }
      // GV-POOL-002: about 1 in 5 trips fails its live check, and each round of checks
      // takes ~10-15 s, so a page that needs 3 trips checks 2 spare trips in the same
      // round instead of waiting for another one. Still at most 8 checks per search.
      // GV-AVAILABILITY-001: do not start provider requests unlikely to finish before the deadline
      // (FARE_MAP_MIN_CHECK_MS, default 6 s: flights about 3 s, then stays).
      if(tiersOn&&session&&session.remainingMs()<Math.max(2000,Number(env.FARE_MAP_MIN_CHECK_MS)||6000)){liveAttempts.push('stopped-live-check-time-limit');diagnostics.verificationLateStartSkipped=true;break;}
      // GV-QUALITY-V55 (FARE_MAP_DEADLINE_SCHEDULER=on, default off): on Round 2+, skip candidates whose shape
      // (e.g. 2-city needing 3 flights + 2 stays >= 9.5 s) cannot realistically complete inside remainingMs(),
      // preferring fast 1-city candidates that can finish or stopping cleanly to avoid wasted cancelled sends.
      if(deadlineSchedulerOn&&rounds>0&&session&&queue.length){
        const remMs=session.remainingMs();
        const feasibleByTime=queue.filter(t=>remMs>=minRequiredMsFor(t));
        const skippedCount=queue.length-feasibleByTime.length;
        if(skippedCount>0){
          diagnostics.deadlineSchedulerSkipped=(diagnostics.deadlineSchedulerSkipped||0)+skippedCount;
          queue.splice(0,queue.length,...feasibleByTime);
        }
        if(!queue.length){liveAttempts.push('stopped-live-check-time-limit');diagnostics.verificationLateStartSkipped=true;break;}
      }
      const lead=(pilot||tiersOn&&!!session&&want===1)&&shown.length===0;
      // Bounded parallel lead (tiers on): the head and the best lower-tier backup are checked
      // together, so a failed international check does not use the whole deadline alone.
      // planned = how many trips the first round checks together (1 = no planned parallel round).
      let planned=1;
      // First round only: later rounds follow tier order, and the reserve rule above switches tier
      // when the sends or time left would not cover a fallback.
      // Up to FARE_MAP_GUEST_FIRST_ROUND trips (default 3, 2-3; member pages already run up to 5
      // checks in one batch): the head, the best realistic lower-tier fallback, and a third
      // promising trip. When international multi-city looks weak (the head is not a realistic
      // fit, or it is the only realistic one in its tier), the third is a second realistic
      // fallback from another tier; otherwise it is, of the next three realistic trips in the head's
      // tier, the one planned to use the most of the budget (as the guest order picks after a failure).
      if(tiersOn&&lead&&!provisional&&rounds===0&&queue.length>1){
        const adaptiveGuestRound=want===1&&String(env.FARE_MAP_GUEST_ADAPTIVE_ROUND||'').trim().toLowerCase()==='on';
        const configuredWidth=Math.max(2,Math.min(3,Math.round(Number(env.FARE_MAP_GUEST_FIRST_ROUND))||3));
        const head=queue[0],ht=tierOf(head),picks=[head];
        const width=adaptiveGuestRound&&confidenceOf(head)>=0.12?2:configuredWidth;
        if(adaptiveGuestRound&&width<configuredWidth)diagnostics.guestAdaptiveRoundWidth=width;
        const pickFirst=(pred,prefer=realisticFit)=>queue.find(t=>!picks.includes(t)&&pred(t)&&prefer(t))||queue.find(t=>!picks.includes(t)&&pred(t));
        // Availability first: the second slot is reserved for the most confident affordable trip
        // (any tier or shape); the third follows the rules below.
        const surest=availOn?queue.filter(t=>t!==head&&confidenceOf(t)>=0).sort((a,b)=>confidenceOf(b)-confidenceOf(a))[0]:null;
        const fallback=surest||pickFirst(t=>tierOf(t)>ht);
        if(surest)diagnostics.availabilitySlot={tier:tierOf(surest),projectedUse:Number(projectedUse(surest,env).toFixed(3)),cities:(surest.stops||[]).length};
        let left=session?session.remainingSends():Infinity;const fits=t=>t&&sendsOf(t)<=left;
        left-=sendsOf(head);
        if(fits(fallback)){picks.push(fallback);left-=sendsOf(fallback);
          if(width>=3){
            const sameTier=queue.filter(t=>tierOf(t)===ht&&realisticFit(t));
            const weak=!realisticFit(head)||sameTier.length<2;
            const third=availOn?(tierOf(fallback)>ht?queue.filter(t=>!picks.includes(t)&&tierOf(t)===ht&&realisticFit(t)).sort((a,b)=>Number(projectedFit(b))-Number(projectedFit(a))||confidenceOf(b)-confidenceOf(a)||a.poolRank-b.poolRank)[0]:null)
                ||queue.filter(t=>!picks.includes(t)&&tierOf(t)>ht&&projectedFit(t)).sort((a,b)=>confidenceOf(b)-confidenceOf(a))[0]
                ||queue.find(t=>!picks.includes(t)&&realisticFit(t))
              :weak?queue.find(t=>!picks.includes(t)&&tierOf(t)>ht&&tierOf(t)!==tierOf(fallback)&&realisticFit(t))||queue.find(t=>!picks.includes(t)&&tierOf(t)>ht&&realisticFit(t))
              :queue.filter(t=>!picks.includes(t)&&tierOf(t)===ht&&realisticFit(t)).slice(0,3).sort((a,b)=>Number(b.budgetUse)-Number(a.budgetUse)||a.poolRank-b.poolRank)[0];
            if(fits(third)){picks.push(third);left-=sendsOf(third);diagnostics.firstRoundWeakMulti=weak;}
          }
          // Member fill (initial): after the lead's own picks, a member page adds the most confident trips
          // projected to fit (then realistic fits), up to want + 2 in the first round, while their maximum
          // sends still fit.
          if(memberWide){
            const extra=queue.filter(t=>!picks.includes(t)&&(projectedFit(t)||realisticFit(t)))
              .sort((a,b)=>Number(!projectedFit(a))-Number(!projectedFit(b))||confidenceOf(b)-confidenceOf(a)||a.poolRank-b.poolRank);
            // The added trips count at their maximum sends, and so do the picks before them.
            let maxLeft=(session?session.remainingSends():Infinity)-picks.reduce((n,x)=>n+maxSendsOf(x),0);
            for(const t of extra){if(picks.length>=want+2)break;if(maxSendsOf(t)<=maxLeft){picks.push(t);maxLeft-=maxSendsOf(t);left-=sendsOf(t);}}
            diagnostics.memberFirstRound=picks.length;
          }
          queue.splice(0,queue.length,...picks,...queue.filter(t=>!picks.includes(t)));planned=picks.length;
        }
      }
      let bankPicked=false;
      if(bankLane&&!provisional){
        const picks=bankPicks(Math.min(8-checks,Math.max(rounds===0?planned:1,want-shown.length)),shown.map(r=>r.source||r.tour),session.remainingSends());
        if(!picks.length&&shown.length){liveAttempts.push('stopped-no-likely-trip-left');break;}
        if(picks.length){queue.splice(0,queue.length,...picks,...queue.filter(t=>!picks.includes(t)));planned=picks.length;bankPicked=true;
          (diagnostics.tripBankRounds||=[]).push([picks.length,picks.filter(banked).length]);}
      }
      // V2 lane: the V2 trips still needed go to the front in V2's order; in the first round the current engine's
      // lead trip (the head its own rules chose) is checked alongside them as the fallback.
      // GV-V55.1: cross-engine destination diversity — when V55 quality is active on multi-card pages, prefer a
      // non-overlapping V1 lead within the top same-tier V1 candidates (score within 0.12) instead of duplicating
      // a city already in V2's lead slots (e.g. Lisbon + Lisbon-Malaga), falling back when inventory is limited.
      if(v2Slots&&!provisional){
        const needV2=v2Slots-shown.filter(r=>isV2(r.source)).length;
        const v2Next=needV2>0?queue.filter(isV2).sort(byV2).slice(0,needV2):[];
        if(v2Next.length){
          const v1Pool=queue.filter(t=>!isV2(t));
          let v1Lead=rounds===0?v1Pool.slice(0,1):[];
          if(v55QualityOn&&want>1&&rounds===0&&v1Pool.length>1){
            const topV1=v1Pool[0];
            if(v2Next.some(v2=>sharesAnyCity(v2,topV1))){
              const topTier=tierOf(topV1),topScore=Number(topV1.poolScore)||0;
              const alt=v1Pool.slice(1,5).find(c=>tierOf(c)<=topTier&&(Number(c.poolScore)||0)>=topScore-0.12&&!v2Next.some(v2=>sharesAnyCity(v2,c)));
              if(alt){v1Lead=[alt];diagnostics.crossEngineDiversityPromoted=(diagnostics.crossEngineDiversityPromoted||0)+1;}
            }
          }
          const front=[...v2Next,...v1Lead];
          queue.splice(0,queue.length,...front,...queue.filter(t=>!front.includes(t)));
          planned=Math.max(lead?front.length:planned,front.length);diagnostics.v2LaneRounds=(diagnostics.v2LaneRounds||0)+1;
        }
      }
      const parallelFallback=planned>1;
      const need=lead||bankPicked?planned:want-shown.length,spare=lead||bankPicked?0:poolSpareCount(strategy,want,need,queue);
      // Shared budget only (FARE_MAP_VERIFICATION_BUDGET): admit a check only when the sends left
      // cover all its flight legs and stays, so no check buys flights and is then cut off before
      // its hotels; candidates that fit move forward, the rest wait for a later page. Off: as before.
      const sendsFor=t=>(t?.legs||[]).length+(t?.stops||[]).length;
      const hardCost=t=>sendsFor(t)+(hotelPrefetch?Math.min(2,t.stops.length):0);
      let admittedCount=null;
      if(hardened&&session){
        const width=Math.min(3,Math.max(need+spare,rounds===0&&queue.length>1?2:1),8-checks);
        let left=session.remainingSends();
        const fallback=rounds===0&&!shown.length&&width>1
          ?queue.filter(t=>single(t)&&hardCost(t)<=left).sort((a,b)=>confidenceOf(b)-confidenceOf(a))[0]:null;
        if(fallback)left-=hardCost(fallback);
        const admitted=[];
        for(const t of queue){
          if(t===fallback||admitted.length>=width-Number(!!fallback)||hardCost(t)>left)continue;
          admitted.push(t);
          left-=hardCost(t);
        }
        if(fallback)admitted.push(fallback);
        if(!admitted.length){liveAttempts.push('stopped-live-check-provider-budget');break;}
        const picks=new Set(admitted);
        queue.splice(0,queue.length,...admitted,...queue.filter(t=>!picks.has(t)));
        admittedCount=admitted.length;
        diagnostics.budgetHardening={...(diagnostics.budgetHardening||{}),active:true,
          fallbackReserved:diagnostics.budgetHardening?.fallbackReserved||!!fallback,
          firstWidth:diagnostics.budgetHardening?.firstWidth||admitted.length};
      }else if(sharedBudget&&session){
        let left=session.remainingSends();const admitted=[];
        // Tiers on: slots take the best remaining tier first (a cheaper lower-tier trip never uses
        // the sends an international multi-city check needs); lower tiers only when nothing in the
        // best tier fits, or as the head the scheduler chose (reserve rule) or the guest page's planned
        // parallel fallback (second in the batch).
        const minTier=tiersOn&&queue.length?Math.min(...queue.map(tierOf)):0;
        const admit=pass=>{for(let i=0;i<queue.length&&admitted.length<Math.min(need+spare,8-checks);){const t=queue[i];
          const ok=sendsFor(t)<=left&&(pass>0||!tiersOn||tierOf(t)===minTier||(i===0&&admitted.length<planned));
          if(ok){left-=sendsFor(t);admitted.push(...queue.splice(i,1));}else i++;}};
        admit(0);if(tiersOn&&!admitted.length)admit(1);
        if(!admitted.length){liveAttempts.push('stopped-live-check-provider-budget');diagnostics.verificationAdmissionStopped=true;break;}
        queue.unshift(...admitted);admittedCount=admitted.length;
        diagnostics.verificationAdmissionDeferred=(diagnostics.verificationAdmissionDeferred||0)+Math.max(0,Math.min(need+spare,8-checks)-admitted.length);
      }
      const batch=queue.splice(0,admittedCount??Math.min(need+spare,8-checks));checks+=batch.length;rounds++;
      if(tiersOn)for(const t of batch)triedTiers.add(tierOf(t));
      sparesStarted+=Math.max(0,batch.length-need);
      const reserve=tiersOn?0:lead&&batch.some(t=>!single(t))&&queue.some(internationalSingle)?3:0;
      if(parallelFallback){diagnostics.parallelFallbackRounds=(diagnostics.parallelFallbackRounds||0)+1;diagnostics.firstRoundWidth=batch.length;}
      // GV-AVAILABILITY-002 refill (availability first, shared budget): a check that fails while
      // others in the round are still running frees its slot at once; the most confident trip
      // that realistically fits, whose flights and stays the sends left still cover, starts if
      // the late-start guard allows and no trip of the round has passed yet. Still 8 checks at most.
      const results=[];
      if(availOn&&session&&!hardened){
        const minMs=Math.max(2000,Number(env.FARE_MAP_MIN_CHECK_MS)||6000);
        let passed=false,passedCount=0;
        const inFlight=new Set();
        await new Promise(resolve=>{let active=0;
          const launch=(t,i)=>{active++;inFlight.add(t);shareVerification(t,reserve).then(r=>r,e=>({reason:'verification-error',error:e})).then(r=>{results[i]=r;active--;inFlight.delete(t);
            if(!r.reason&&r.tour){passed=true;passedCount++;}
            // V2 lane: a failed V2 check while V2 slots are still open is replaced by the next V2 trip even when another
            // trip of the round has passed (same send, check-count and late-start guards).
            const baseRefill=(memberRefill||bankLane?shown.length+passedCount+active<want:!passed&&(r.reason||!r.tour))&&active>0;
            const v2Refill=v2Slots>0&&isV2(t)&&!!(r.reason||!r.tour);
            if((baseRefill||v2Refill)&&checks<8&&session.remainingMs()>=minMs){
              const cost=memberRefill?maxSendsOf:sendsFor,left=session.remainingSends()-[...inFlight].reduce((n,x)=>n+cost(x),0);
              const v2Open=v2Slots>0&&shown.filter(x=>isV2(x.source)).length+results.filter((x,k)=>x&&!x.reason&&x.tour&&isV2(batch[k])).length<v2Slots;
              const v2Fit=v2Open?queue.filter(x=>isV2(x)&&cost(x)<=left&&(!deadlineSchedulerOn||session.remainingMs()>=minRequiredMsFor(x))).sort(byV2):[];
              const fit=v2Fit.length?v2Fit:!baseRefill?[]:queue.filter(x=>(projectedFit(x)||memberRefill&&realisticFit(x))&&cost(x)<=left&&(!deadlineSchedulerOn||session.remainingMs()>=minRequiredMsFor(x))).sort((x,y)=>(memberRefill?Number(!projectedFit(x))-Number(!projectedFit(y)):0)||confidenceOf(y)-confidenceOf(x)||tierOf(x)-tierOf(y));
              // As in the main loop, the last two of the 8 checks go to tiers not tried yet.
              const next=bankLane?bankPicks(1,[...shown.map(r=>r.source||r.tour),...batch.filter((x,k)=>inFlight.has(x)||results[k]&&!results[k].reason&&results[k].tour)],left)[0]
                :(8-checks<=2&&!shown.length&&fit.find(x=>!triedTiers.has(tierOf(x))))||fit[0];
              if(next){queue.splice(queue.indexOf(next),1);checks++;triedTiers.add(tierOf(next));batch.push(next);
                diagnostics.verificationRefills=(diagnostics.verificationRefills||0)+1;launch(next,batch.length-1);}
            }
            if(!active)resolve();});};
          batch.forEach((t,i)=>launch(t,i));
        });
        for(const r of results)if(r?.reason==='verification-error')throw r.error;
      }else results.push(...await Promise.all(batch.map(t=>shareVerification(t,reserve,hardened?hardCost(t):Infinity))));
      // A spare that passes but is not needed is not marked as shown, so the next
      // "Show other trips" can still show it.
      batch.forEach((t,i)=>{checkedReason.set(tripKey(t),require('../opportunities/verification-failure-scope').routeReason(results[i]));
        options.discoveryOutcome?.(t,results[i]);options.bankMemory?.keep(t,results[i]);
        const exact=failureScope?.exactFailure(t,query,results[i]);if(exact)exactFailures.set(exact.check,exact);
        {const a=results[i]?.verification?.attempt;verifiedLog.push({route:tripKey(t),engine:engineOf(t),...(isV2(t)?{v2Rank:t.plannerV2?.v2Rank??null}:{poolRank:t.poolRank??null}),
          outcome:results[i]?.reason||'ok',plannedUsd:Math.round(Number(t.estimatedTotalUsd)||0)||null,liveTotalMinor:a?.live?.totalMinor??null,liveCurrency:a?.live?.currency||null,
          ...(a?.guard?{guard:a.guard}:{}),...(a?.flightQuality?{flightQuality:a.flightQuality}:{}),...(isV2(t)&&t.plannerV2?.nights?{plannedNights:t.plannerV2.nights}:{})});}
        // GV-AVAILABILITY-002 recovery: the cheapest trip whose flights and every stay were priced
        // live but came in over the protected limit (informational only; never shown as a trip).
        const live=results[i]?.verification?.attempt?.live;
        if(availOn&&/exceed-protected-budget/.test(String(results[i]?.reason||''))&&live?.allStaysQuoted&&Number(live.totalMinor)>0&&live.currency){
          const prev=diagnostics.availabilityRecovery?.overBudget;
          if(!prev||Number(live.totalMinor)<prev.liveTotalMinor)diagnostics.availabilityRecovery={overBudget:{liveTotalMinor:Number(live.totalMinor),currency:live.currency,
            cities:(t.stops||[]).map(st=>st.city||st.name||st.cityId).filter(Boolean),nights:Number(t.totalNights)||null}};
        }});
      // Tiers on: a batch's passing trips fill the page in tier order (a fallback checked alongside
      // never takes a slot from an international multi-city trip that passed in the same batch).
      // Availability first: within a tier, the passing trip that uses more of the budget comes first.
      const liveUse=r=>Number(r?.tour?.estimatedTotalUsd)/Math.max(1,Number(r?.tour?.usableTripBudgetUsd))||0;
      const ordered0=tiersOn?results.slice().sort((x,y)=>(x.source?tierOf(x.source):9)-(y.source?tierOf(y.source):9)||(availOn?liveUse(y)-liveUse(x):0)):results;
      const orderedBase=v2Slots?[...ordered0.filter(r=>isV2(r.source)).sort((x,y)=>byV2(x.source,y.source)).slice(0,Math.max(0,v2Slots-shown.filter(r=>isV2(r.source)).length)),...ordered0].filter((r,k,a)=>a.indexOf(r)===k):ordered0;
      // GV-V55.1: cross-engine destination diversity on multi-card pages — pick non-overlapping verified winners first
      // when equally strong alternatives passed in the same batch, while preserving overlapping winners if inventory is limited.
      const ordered=(()=>{
        if(!v55QualityOn||want<=1)return orderedBase;
        const passing=orderedBase.filter(r=>!r.reason&&r.tour);
        if(passing.length<=1)return orderedBase;
        const failedOrErr=orderedBase.filter(r=>r.reason||!r.tour);
        const primary=[], deferred=[];
        const picked=[...shown];
        for(const r of passing){
          const overlaps=picked.some(p=>sharesAnyCity(p.tour||p.source,r.tour||r.source));
          const comparable=passing.some(other=>other!==r&&!picked.some(p=>sharesAnyCity(p.tour||p.source,other.tour||other.source))&&
            tierOf(other.source)<=tierOf(r.source)&&Number(other.source.poolScore||0)>=Number(r.source.poolScore||0)-0.12);
          if(!overlaps||!comparable){primary.push(r);picked.push(r);}
          else deferred.push(r);
        }
        if(deferred.length&&primary.length)diagnostics.crossEngineOverlapDeferred=(diagnostics.crossEngineOverlapDeferred||0)+deferred.length;
        return [...primary,...deferred,...failedOrErr];
      })();
      for(const r of ordered){
        if(r.guardReasons)options.onFareMapRejection?.(r);
        liveAttempts.push(r.reason||'ok');
        if(r.reason||!r.tour)continue;
        if((hardened||v56PortfolioMode==='on')&&want>1&&shown.some(existing=>tripKey(existing.source)===tripKey(r.source)))continue;
        if(shown.length>=want){spareOk++;if(alternativeStore&&want===1)retainedSpares.push(r);continue;}
        if(tiersOn&&want===1&&!shown.length&&r.source&&queue.some(t=>tierOf(t)<tierOf(r.source))&&
          !results.some(x=>x!==r&&!x.reason&&x.tour&&x.source&&tierOf(x.source)<tierOf(r.source))){
          if(!provisional||tierOf(r.source)<tierOf(provisional.source)){if(provisional)spareOk++;provisional=r;provisionalLowCost=false;diagnostics.fallbackProvisional=(diagnostics.fallbackProvisional||0)+1;}else spareOk++;
          continue;
        }
        // GV-QUALITY-V55-R2: independent verified trip quality (excludes price/spend!) so a preserved affordable
        // fallback is replaced ONLY when a live-verified candidate delivers genuinely higher independent quality.
        if(provisional&&provisionalLowCost&&want===1&&!shown.length){
          if(!(indepQuality(r)>indepQuality(provisional)+0.01)){
            spareOk++;
            continue;
          }
          diagnostics.adaptiveLowCostUpgraded=true;
        }
        // GV-QUALITY-V55 (FARE_MAP_ADAPTIVE_UPGRADE=on, default off): when a single-card search verifies a very
        // low-cost trip (<55% of protected budget, e.g. Kingston C$1,178 or Guadalajara C$946), preserve it as a
        // guaranteed verified fallback and use remaining verification capacity (>=4 sends and >=9s) for at most one
        // higher-experience candidate; never show an unverified upgrade.
        if(adaptiveUpgradeOn&&want===1&&!shown.length&&!adaptiveUpgradeTried&&r.source&&liveUse(r)<0.55&&
          (!session||(session.remainingSends()>=4&&session.remainingMs()>=9000))&&
          queue.some(t=>tierOf(t)<tierOf(r.source)||(t.stops?.length||0)>(r.source?.stops?.length||0)||Number(t.poolScore||0)>Number(r.source?.poolScore||0)+0.03)){
          if(!provisional||indepQuality(r)>indepQuality(provisional)){provisional=r;provisionalLowCost=true;diagnostics.adaptiveLowCostPreserved=(diagnostics.adaptiveLowCostPreserved||0)+1;}
          continue;
        }
        let pick=r;
        if(lead&&!shown.length&&v56PortfolioMode!=='on'){
          pick={...r,role:'best-balance'};
          if(topUpOn)pick=await optionalUpgrade(topUpBestUse,pick);
          if(rolePolicy)pick=await optionalUpgrade(upgradeForRole,pick);
        }
        shown.push(pick);
      }
      if(intelligence&&requireLive&&shown.length<want&&results.some(r=>r.reason)){
        const viable=verificationBackups(queue,verificationSummaries);
        diagnostics.poolKnownUnavailable=(diagnostics.poolKnownUnavailable||0)+queue.length-viable.length;
        queue.splice(0,queue.length,...viable);
      }
      // GV-RECS-ABROAD-003 (FARE_MAP_ABROAD_BACKUPS=on, off by default): after a failed check the
      // safest backup was moved forward, often a short trip at home (replay: Toronto C$1,500 guest
      // got Halifax after Warsaw failed). From about C$1,500, a trip that touches the home country
      // is never checked before a trip abroad still in the queue.
      if(abroadBackups&&shown.length<want&&results.some(r=>r.reason)&&queue.length>1){
        const home=String(query.originCountry||result?.requested?.origin?.countryCode||'').toUpperCase(),touchesHome=t=>(t.stops||[]).some(st=>String(st.countryCode||'').toUpperCase()===home);
        if(home&&touchesHome(queue[0])){const i=queue.findIndex(t=>!touchesHome(t));if(i>0){queue.unshift(...queue.splice(i,1));diagnostics.abroadBackupMoved=(diagnostics.abroadBackupMoved||0)+1;}}
      }
      if(guestOrder&&shown.length<want&&results.some(r=>r.reason)&&queue.length>1){
        const risk=t=>Number(!!t.fareMap?.mirroredReturn)+Number(!!t.legs?.at(-1)?.providerDateEvidence?.dateEstimated)+Number(vulnerableFirstStay(t));
        const head=queue[0],near=queue.slice(0,3).filter(t=>!t.lowestCostSlot&&Number(t.poolScore)>=Number(head.poolScore)-.1&&risk(t)<=risk(head));
        const pick=near.sort((a,b)=>Number(b.budgetUse)-Number(a.budgetUse)||a.poolRank-b.poolRank)[0];
        if(pick&&pick!==head){queue.splice(queue.indexOf(pick),1);queue.unshift(pick);diagnostics.guestReordered=(diagnostics.guestReordered||0)+1;}
      }
    }
    if(provisional&&shown.length<want){
      let pick=provisional;
      if(!shown.length&&v56PortfolioMode!=='on'){pick={...provisional,role:'best-balance'};if(topUpOn)pick=await optionalUpgrade(topUpBestUse,pick);if(rolePolicy)pick=await optionalUpgrade(upgradeForRole,pick);}
      shown.push(pick);diagnostics.fallbackProvisionalShown=true;
    }else if(provisional){spareOk++;if(alternativeStore&&want===1)retainedSpares.push(provisional);}
    if(tiersOn)shown.sort((a,b)=>tierOf(a.source||a.tour)-tierOf(b.source||b.tour));
    const useOf=r=>Number(r.tour.estimatedTotalUsd)/Math.max(1,Number(r.tour.usableTripBudgetUsd));
    const exactTotalOf=r=>{const v=Number(r?.tour?.displayBudget?.lineItems?.exactTotal);return Number.isFinite(v)?v:Number(r?.tour?.estimatedTotalUsd)||Infinity;};
    const labelled=shown.map(r=>({...r,role:'most-memorable'}));
    if(labelled.length){
      if(pilot){
        if(labelled.length===1){
          labelled[0].role='best-balance';
        }else{
          // GV-QUALITY-V55 P0 fix: Lowest cost MUST always reflect the strictly cheapest verified card on the page
          // (fixes Atlanta C$1,568 labelled Lowest cost when Guadalajara C$946 was cheaper). Best use then goes to
          // the strongest remaining verified option (lowest tier, then highest quality/budget utilization).
          const cheapest=labelled.slice().sort((a,b)=>exactTotalOf(a)-exactTotalOf(b)||(Number(b.source?.poolRank)||0)-(Number(a.source?.poolRank)||0))[0];
          cheapest.role='lowest-cost';
          const best=labelled.filter(r=>r!==cheapest).sort((a,b)=>(hardened?indepQuality(b)-indepQuality(a):0)||
            (tiersOn?tierOf(a.source||a.tour)-tierOf(b.source||b.tour):0)||(Number(b.source?.poolScore)||0)-(Number(a.source?.poolScore)||0)||
            (hardened?exactTotalOf(a)-exactTotalOf(b):exactTotalOf(b)-exactTotalOf(a)))[0];
          if(best)best.role='best-balance';
        }
      }else if(intelligence&&labelled.length>1){
        // Assign roles on verified prices. Retain the planner's route quality
        // and discount any price increase instead of rewarding extra spending.
        const cheapest=labelled.slice().sort((a,b)=>a.tour.estimatedTotalUsd-b.tour.estimatedTotalUsd
          || b.source.poolRank-a.source.poolRank)[0];
        cheapest.role='lowest-cost';
        const verifiedScore=r=>r.source.poolScore-Math.max(0,useOf(r)-r.source.budgetUse);
        const best=labelled.filter(r=>r!==cheapest).sort((a,b)=>verifiedScore(b)-verifiedScore(a)
          || a.source.poolRank-b.source.poolRank)[0];
        best.role='best-balance';
      }else{
        const byUse=labelled.slice().sort((a,b)=>useOf(b)-useOf(a))[0];byUse.role='best-balance';
        if(labelled.length>1){const cheap=labelled.filter(r=>r!==byUse).sort((a,b)=>Number(a.tour.estimatedTotalUsd)-Number(b.tour.estimatedTotalUsd))[0];cheap.role='lowest-cost';}
      }
    }
    // GV-RECS-ROLES-002 (FARE_MAP_ROLE_RULES=on): from about C$2,000, "Best use" goes to an
    // international multi-country trip when one passed, and "Lowest cost" to the pool's
    // Lowest Cost slot when it passed (it is never hotel-upgraded), PROVIDED it is not pricier
    // than the actual cheapest verified card on the page.
    if(!pilot&&String(env.FARE_MAP_ROLE_RULES||'').trim().toLowerCase()==='on'&&labelled.length>1){
      const home=String(labelled[0].tour.origin?.countryCode||labelled[0].tour.legs?.[0]?.from?.countryCode||'').toUpperCase();
      const cc=r=>(r.tour.stops||[]).map(st=>String(st.countryCode||String(st.cityId||'').split('-').pop()||'').toUpperCase());
      const multi=Number(labelled[0].tour.totalBudgetUsd)>=1470,good=r=>{const c=cc(r);return !c.includes(home)&&(!multi||new Set(c).size>=2);};
      const slot=labelled.find(r=>r.source?.lowestCostSlot);
      if(slot&&slot.role!=='lowest-cost'){const cur=labelled.find(r=>r.role==='lowest-cost');if(cur&&exactTotalOf(slot)<=exactTotalOf(cur)){cur.role=slot.role;slot.role='lowest-cost';}}
      const best=labelled.find(r=>r.role==='best-balance');
      if(Number(labelled[0].tour.totalBudgetUsd)>=1100&&best&&!good(best)){const alt=labelled.filter(r=>r.role!=='lowest-cost'&&r!==best&&good(r)).sort((a,b)=>b.source.poolScore-a.source.poolScore)[0];if(alt){best.role=alt.role;alt.role='best-balance';}}
    }
    // GV-RECS-BESTUSE-001 (FARE_MAP_BEST_USE_TOPUP=on, off by default): live hotels often come in
    // below the plan (the plan prices well-reviewed 3-4 star medians and comfort tiers; the live
    // step books the cheapest well-rated room), so Best Use lost its planned quality and landed
    // far under the 85-90% target (C$7,500: 64% live). After roles are known, a Best Use trip
    // (also the guest's single trip) under 85% of the entered budget re-prices its hotels from
    // the same rate replies (rateCache: no new provider requests), buying better-rated hotels
    // (+0.5 review points or breakfast) aiming at ~87% of the entered budget, never past the
    // spendable budget. Per stay at most +50%, or +150% from US$5,000 entered (the planned
    // comfort ladder), +250% with FARE_MAP_LUXURY_TIERS from US$9,000 entered. Lowest Cost is
    // never touched.
    if(v56PortfolioMode!=='on'){
      if((!pilot||adaptiveUpgradeOn)&&topUpOn){const i=labelled.findIndex(r=>r.role==='best-balance');if(i>=0)labelled[i]=await optionalUpgrade(topUpBestUse,labelled[i]);}
      if(rolePolicy){const up=await Promise.all(labelled.map(r=>pilot&&r.role==='best-balance'?r:optionalUpgrade(upgradeForRole,r)));up.forEach((r,i)=>{labelled[i]=r;});}
    }
    // GV-QUALITY-V55-R2: re-verify Lowest cost role invariant AFTER all upgrades and repricing so the displayed
    // Lowest cost card is ALWAYS the strictly cheapest final verified total on any multi-card page.
    if(labelled.length>1){
      const finalCheapest=labelled.slice().sort((a,b)=>exactTotalOf(a)-exactTotalOf(b))[0];
      const curLow=labelled.find(r=>r.role==='lowest-cost');
      if(finalCheapest&&curLow&&finalCheapest!==curLow&&exactTotalOf(finalCheapest)<exactTotalOf(curLow)-1e-6){
        const prevRole=finalCheapest.role;
        finalCheapest.role='lowest-cost';
        curLow.role=prevRole;
      }
    }
    const LABEL={'best-balance':'Best use of your budget','lowest-cost':'Lowest cost','most-memorable':'Something different'};
    const onlyFallback=(hardened||options.publicV2)&&labelled.length===1&&exactTotalOf(labelled[0])<Number(query.budget)*0.45;
    if(onlyFallback)diagnostics.onlyVerifiedBudgetFallback=true;
    const order=['best-balance','lowest-cost','most-memorable'];
    labelled.sort((a,b)=>order.indexOf(a.role)-order.indexOf(b.role));
    const pageTour=r=>({...r.tour,tourRole:r.role,tourRoleLabel:onlyFallback?'Verified trip within budget':LABEL[r.role],...(onlyFallback?{verifiedBudgetFallback:true}:{}),fareMapRole:r.role,budgetUse:Number(useOf(r).toFixed(3)),poolRank:r.source.poolRank,poolScore:r.source.poolScore,
      selectionEngine:engineOf(r.source),...(r.source.plannerV2?{plannerV2:r.source.plannerV2}:{}),
      plannedTotals:{totalUsd:Math.round(Number(r.source.estimatedTotalUsd)||0)||null,flightsUsd:Math.round(Number(r.source.totalFlightEstimateUsd)||0)||null,hotelsUsd:Math.round(Number(r.source.totalHotelEstimateUsd)||0)||null}});
    let tours=labelled.map(pageTour);
    let shownRows=labelled;
    // GV-V56.1 Experience Portfolio assembly over the single shared live-verified pool.
    // Zero extra provider sends: Comfort Upgrade synthesizes exclusively from existing current-session rateCache
    // replies via a strict cache-only Nuitee guard, preserving the original Balanced offer untouched.
    if(v56PortfolioMode!=='off'&&labelled.length){
      const portfolioBudget={enteredBudgetDisplay:enteredDisplayBudget,protectedBudgetDisplay:protectedDisplayBudget,
        currency:pricingQuery.currency||query.currency||'CAD',requirePrivateRoom};
      // Choose the Comfort Upgrade anchor from the contract's own Balanced Experience anchor so Comfort Upgrade
      // always upgrades the actual Balanced Experience itinerary (exact same route & matching originalVerifiedBaseline).
      const preAnchor=portfolioContract.assembleExperiencePortfolio({
        verifiedPool:labelled.map(r=>r.tour),
        query:pricingQuery,
        budget:portfolioBudget,
        env
      });
      const preBalancedTour=preAnchor.options.find(o=>o.role===portfolioContract.PORTFOLIO_ROLES.BALANCED_EXPERIENCE)?.tour||null;
      const balancedRow=preBalancedTour&&labelled.find(r=>r.tour===preBalancedTour);
      let comfortCandidateRow=null;
      if(balancedRow?.unpriced&&rateCache.size>0){
        const baseHotelUsd=(balancedRow.tour.stops||[]).reduce((sum,st)=>sum+(Number(st?.hotel?.estimatedStayUsd??st?.hotel?.totalStayUsd)||0),0);
        const baseFlightsUsd=Math.max(0,Number(balancedRow.tour.estimatedTotalUsd)-baseHotelUsd);
        const spendableUsd=Number(balancedRow.tour.usableTripBudgetUsd)||0;
        const fxRate=Number(balancedRow.tour.displayBudget?.exchangeRateFromUsd)||1;
        const flexUsd=v56BudgetFlex.allowed&&fxRate>0?v56BudgetFlex.maxExtraDisplay/fxRate:0;
        const ceilingsUsd=[
          spendableUsd>0?Math.max(0,spendableUsd-baseFlightsUsd):0,
          ...(flexUsd>0&&spendableUsd>0?[Math.max(0,spendableUsd+flexUsd-baseFlightsUsd)]:[])
        ].filter(c=>c>baseHotelUsd);
        const cacheOnlyFetch=async()=>{throw new Error('v56-comfort-cache-only');};
        // Non-mutating verification stub: blocks any provider admission (beginSend) and avoids mutating
        // live/shadow cache-event telemetry during cache-only Comfort Upgrade synthesis.
        const cacheOnlyVerify=balancedRow.verification?{
          signal:balancedRow.verification.signal,
          remainingMs:()=>balancedRow.verification.remainingMs?.()??0,
          stopReason:()=>'cache-only',
          beginSend:()=>({blocked:'cache-only'}),
          cache:()=>{}
        }:undefined;
        for(let ci=0;ci<ceilingsUsd.length;ci++){
          const isFlexPass=ci>0;
          try{
            // Pricing synchronizes the hotel into nested page views. Keep those writes on a copy.
            const unpriced=structuredClone(balancedRow.unpriced);
            const priced=await priceFinalTourWithNuitee(
              {ok:true,tour:unpriced,tours:[unpriced],diagnostics:{}},
              pricingQuery,
              {...options,fetch:cacheOnlyFetch,cacheOnly:true,shadowCacheRead:true,rateCache,hotelBudgetUsd:ceilingsUsd[ci],
                upgradePolicy:{role:'best-balance',perStayPct:1.5,minGain:0.5},verification:cacheOnlyVerify,
                requirePrivateRoom,requireRepairEvidence:true,capturePortfolioEvidence:true}
            );
            const ct=priced?.tour;
            const liveDisp=Number(ct?.displayBudget?.lineItems?.exactTotal??ct?.displayBudget?.exactTotal);
            const ceilingDisp=isFlexPass?v56BudgetFlex.effectiveCeilingDisplay:protectedDisplayBudget;
            if(ct&&verifiedStays(ct,balancedRow.source)&&(ct.stops||[]).some(st=>st?.hotel?.budgetUpgrade)&&Number.isFinite(liveDisp)&&liveDisp<=ceilingDisp+1e-6){
              const proof=portfolioContract.verifyComfortUpgradeProof(balancedRow.tour,ct,{query:pricingQuery,requirePrivateRoom,rateCache});
              if(proof.ok){
                const withEvidence={...ct,originalVerifiedBaseline:proof.originalVerifiedBaseline,upgradeEvidence:proof.upgradeEvidence};
                comfortCandidateRow={...balancedRow,tour:withEvidence,role:portfolioContract.PORTFOLIO_ROLES.COMFORT_UPGRADE};
                break;
              }
            }
          }catch(_){}
        }
      }
      const rowByTour=new Map();
      for(const r of labelled)rowByTour.set(r.tour,r);
      if(comfortCandidateRow)rowByTour.set(comfortCandidateRow.tour,comfortCandidateRow);
      if(v56BudgetFlex.allowed)for(const fr of flexVerifiedPool)rowByTour.set(fr.tour,fr);
      const sharedVerifiedPool=[
        ...labelled.map(r=>r.tour),
        ...(v56BudgetFlex.allowed?flexVerifiedPool.map(fr=>fr.tour):[])
      ];
      const portfolio=portfolioContract.assembleExperiencePortfolio({
        verifiedPool:sharedVerifiedPool,
        comfortUpgrade:comfortCandidateRow?{baseline:balancedRow.tour,tour:comfortCandidateRow.tour}:null,
        rateCache,
        query:pricingQuery,
        budget:portfolioBudget,
        env
      });
      diagnostics.experiencePortfolio={
        mode:v56PortfolioMode,
        sharedPoolSize:portfolio.sharedPoolSize,
        liveVerifiedPoolSize:portfolio.liveVerifiedPoolSize,
        rejectedUnverifiedCount:portfolio.rejectedUnverifiedCount,
        optionCount:portfolio.options.length,
        roles:portfolio.options.map(o=>o.role),
        zeroExtraSendComfortBuilt:portfolio.options.some(o=>o.role===portfolioContract.PORTFOLIO_ROLES.COMFORT_UPGRADE),
        flexPoolCandidates:flexVerifiedPool.length,
        budgetFlex:portfolio.budgetFlex,
        invariants:portfolio.invariants,
        rejectedOffersCount:portfolio.rejectedOffers.length
      };
      if(v56PortfolioMode==='on'&&portfolio.options.length){
        const singleFallback=(hardened||options.publicV2)&&portfolio.options.length===1&&portfolio.options[0].lowUtilizationFallback;
        const portfolioOrder=[
          portfolioContract.PORTFOLIO_ROLES.BALANCED_EXPERIENCE,
          portfolioContract.PORTFOLIO_ROLES.MAXIMUM_SAVINGS,
          portfolioContract.PORTFOLIO_ROLES.COMFORT_UPGRADE,
          portfolioContract.PORTFOLIO_ROLES.MAXIMUM_ADVENTURE
        ];
        const sortedOptions=portfolio.options.slice().sort((a,b)=>portfolioOrder.indexOf(a.role)-portfolioOrder.indexOf(b.role));
        shownRows=sortedOptions.map(opt=>({...(rowByTour.get(opt.tour)||labelled[0]),tour:opt.tour,role:opt.role}));
        tours=sortedOptions.map(opt=>{
          const srcRow=rowByTour.get(opt.tour)||labelled[0];
          const baseMapped=pageTour({...srcRow,tour:opt.tour,role:opt.role});
          return {
            ...baseMapped,
            tourRole:opt.role,
            tourRoleLabel:singleFallback?'Verified trip within budget':opt.label,
            portfolioRole:opt.role,
            ...(singleFallback?{verifiedBudgetFallback:true}:{}),
            portfolioOption:{
              role:opt.role,
              label:opt.label,
              exactTotalDisplay:opt.exactTotalDisplay,
              enteredBudgetDisplay:opt.enteredBudgetDisplay,
              protectedBudgetDisplay:opt.protectedBudgetDisplay,
              plannedSpendingReserveDisplay:opt.plannedSpendingReserveDisplay,
              remainingSpendingReserveDisplay:opt.remainingSpendingReserveDisplay,
              additionalUnspentTripAllowanceDisplay:opt.additionalUnspentTripAllowanceDisplay,
              totalMoneyRemainingDisplay:opt.totalMoneyRemainingDisplay,
              spendingReserveUsedDisplay:opt.spendingReserveUsedDisplay,
              aboveProtectedBudgetDisplay:opt.aboveProtectedBudgetDisplay,
              aboveEnteredBudgetDisplay:opt.aboveEnteredBudgetDisplay,
              approvedAdditionalSpendingDisplay:opt.approvedAdditionalSpendingDisplay,
              budgetStatus:opt.budgetStatus,
              requiresBudgetFlexConsent:opt.requiresBudgetFlexConsent,
              budgetDeltaDisplay:opt.budgetDeltaDisplay,
              budgetUtilization:opt.budgetUtilization,
              flexDisclosure:opt.flexDisclosure,
              proof:opt.proof
            }
          };
        });
      }
    }
    shownRows.forEach((row,index)=>finishShown(row,tours[index]));
    // GV-ANALYTICS-V1.1: the planner's whole pool, compact, with each live check's outcome.
    // Read-only summary of data already in memory: no extra provider requests.
    // GV-REC-V2 hands-on fix: which engine produced each candidate and each trip finally shown (planner-v2 or the
    // current engine), so a team test can tell V2's trips from the current engine's after live checks and roles.
    diagnostics.displayedTrips=shownRows.map((r,i)=>({route:tripKey(r.source),role:r.role,engine:engineOf(r.source),liveUsd:Math.round(Number(tours[i]?.estimatedTotalUsd)||0)||null}));
    diagnostics.poolCandidates=(result.pool||[]).slice(0,20).map(t=>({poolRank:t.poolRank,route:tripKey(t),engine:engineOf(t),
      plannedFlightsUsd:Math.round(Number(t.totalFlightEstimateUsd)||0)||null,plannedHotelsUsd:Math.round(Number(t.totalHotelEstimateUsd)||0)||null,
      ...(isV2(t)?{rankingScore:t.plannerV2?.rankingScore??null,pWithinLimit:t.plannerV2?.pWithinLimit??null}:{}),nights:t.totalNights??null,plannedUsd:Math.round(Number(t.fareMap?.scoreEvidence?.costUsd??t.estimatedTotalUsd)||0),poolScore:Number.isFinite(Number(t.poolScore))?Number(Number(t.poolScore).toFixed(4)):null,...(t.poolPropensity!=null?{propensity:t.poolPropensity}:{}),budgetUse:t.budgetUse??null,checked:checkedReason.get(tripKey(t))||null}));
    diagnostics.fareMapLiveAttempts=liveAttempts;diagnostics.fareMapRequireLive=requireLive;diagnostics.poolChecks=checks;diagnostics.poolRounds=rounds;diagnostics.poolSpareUnused=spareOk;diagnostics.poolSparesStarted=sparesStarted;
    const name=strategy==='adaptive'?'adaptive':poolSpareCount(strategy,3,3,[])===0?'zero':poolSpareCount(strategy,3,3,[])===1?'one':'two';
    if(shuffle.summary())diagnostics.shuffleExclusions=shuffle.summary();
    finishVerification(tours,rounds,spareOk,name,sparesStarted);
    // V2 searches only (diagnostics.plannerV2 present): one log line in three stages, routes and engines only (no
    // identities): planned = V2's trips in its live-check order as they entered the pool; verified = every trip checked
    // live (engine, rank, outcome, planned and live totals); displayed = the trips on the page with their roles.
    if(result.diagnostics?.plannerV2)try{console.log(JSON.stringify({component:'planner-v2-live',mode:result.diagnostics.plannerV2.mode,team:!!result.diagnostics.plannerV2.team,
      v2Slots,deadlineMs:v2DeadlineMs||null,hotelPrefetch:hotelPrefetch||false,
      planned:(result.pool||[]).filter(isV2).sort(byV2).map(t=>({route:tripKey(t),v2Rank:t.plannerV2?.v2Rank??null,plannedUsd:Math.round(Number(t.estimatedTotalUsd)||0)||null,pWithinLimit:t.plannerV2?.pWithinLimit??null})),
      verified:verifiedLog,displayed:diagnostics.displayedTrips,
      verification:diagnostics.verification||null,ignavCalls:diagnostics.ignavCalls??null,ignavUsage:diagnostics.ignavUsage||null,verificationLatencyMs:diagnostics.verificationLatencyMs??null}));}catch(_){}
    const poolInfo={poolMode:true,poolSize:estimatedPool.length,poolRemaining:queue.length,poolShownRoutes:shownRows.map(r=>tripKey(r.source)),
      poolFailedRoutes:scopedFailures?[]:require('../opportunities/verification-failure-scope').failedRoutes(checkedReason),
      ...(scopedFailures?{poolFailedChecks:[...exactFailures.values()]}:{})};
    // Temporary failed routes apply to either candidate source.
    if(diagnostics.opportunityCatalogue?.used){
      diagnostics.opportunityCatalogue={...diagnostics.opportunityCatalogue,failedRoutes:poolInfo.poolFailedRoutes.map(x=>x.route),checkedRoutes:checkedReason.size};
    }
    if(tiersOn){
      // Safe tier diagnostics: counts only (no prices, no identities).
      const count=list=>list.reduce((o,t)=>{const k='t'+tierOf(t);o[k]=(o[k]||0)+1;return o;},{});
      diagnostics.fallbackTiers={candidates:count(estimatedPool),checked:count([...checkedReason.keys()].map(k=>estimatedPool.find(t=>tripKey(t)===k)).filter(Boolean)),
        shown:shownRows.map(r=>tierOf(r.source))};
      tours.forEach((t,i)=>{t.fallbackTier=tierOf(shownRows[i].source);});
    }
    // Advisory only, after the serving decision and provider accounting are complete.
    if (options.plannerV2Team && String(env.GATEWAY_DISCOVERY_V56 || '').trim().toLowerCase() === 'shadow') {
      try {
        const origin = result.requested?.origin;
        const departure = safeIsoDate(query.departureDate || query.startDate || query.fromDate);
        const discovery = require('../schedules/gateway-connectivity-interface').gatewayDiscoveryShadow({
          env,
          originCode: origin?.airportCode || origin?.code,
          travelMonth: departure?.slice(0, 7) || query.preferredMonth || query.month,
          interests: String(query.interests || query.priorities || '').split(','),
          scheduleDataset: options.scheduleDataset,
          scheduleIndex: options.scheduleIndex,
          now: options.now || Date.now()
        });
        if (discovery) diagnostics.gatewayDiscovery = discovery;
      } catch (_) { /* A broken advisory input cannot affect served recommendations. */ }
    }
    if(!tours.length)return {...empty(liveAttempts.at(-1)||'fare-map-no-route'),...poolInfo,diagnostics:{...result.diagnostics,...diagnostics}};
    // GV-RECS-FALLBACK-001: a single-city fallback still says what a two-city trip needs.
    const multiUsd=Number(result?.requested?.suggestedMultiCityBudgetUsd)||null;
    const multiCityHint=multiUsd&&result?.diagnostics?.singleCityFallback?(()=>{const rate=Number(result?.requested?.displayBudget?.exchangeRateFromUsd)||null,cur=String(query.currency||'USD').toUpperCase(),shown=rate&&cur!=='USD'?Math.ceil(multiUsd*rate/50)*50:Math.ceil(multiUsd/50)*50;return {suggestedBudget:shown,currency:cur,message:'A two-city trip from '+(result?.requested?.origin?.city||'here')+' starts at about '+cur+' '+shown.toLocaleString('en-US')+'.'};})():null;
    // PR #300 review (C1): a spare is kept as the page would show it alone (the guest's lead trip): Best use role, the
    // same lead upgrades (same rate replies, deadline-bound), planned totals and tier, with its source candidate's
    // dated failure key and the page's public search fields.
    let altToken=null;
    if(pilot&&want===1&&alternativeStore&&retainedSpares.length){
      const spares=[];
      for(const r of retainedSpares.slice(0,4)){
        let pick={...r,role:'best-balance'};
        if(topUpOn)pick=await optionalUpgrade(topUpBestUse,pick);
        if(rolePolicy)pick=await optionalUpgrade(upgradeForRole,pick);
        const tour=pageTour(pick);
        if(tiersOn)tour.fallbackTier=tierOf(r.source);
        spares.push({tour,check:failureScope?failureScope.candidateKey(r.source,query):null,route:tripKey(r.source)});
      }
      const {tour:_tour,tours:_tours,pool:_pool,roleCandidates:_roles,diagnostics:_diagnostics,...publicFields}=publicResult;
      altToken=alternativeStore.retain(query,sessionKey,spares,tours,Date.now(),publicFields);
    }
    return {...publicResult,...poolInfo,tour:tours[0],tours,...(altToken?{verifiedAlternativeToken:altToken}:{}),...(multiCityHint?{multiCityHint}:{}),diagnostics};
  }
  for(const candidateTour of candidates){
    if(earlyFilter&&!earlyFilter(candidateTour))continue;
    const stopped=verificationStop();
    if(stopped){liveAttempts.push(stopped);break;}
    const flights=session?null:await attempt(candidateTour);
    if(flights?.reason){liveAttempts.push(flights.reason);continue;}
    outcome=session?await shareVerification(candidateTour):await build(candidateTour,flights,requireLive);liveAttempts.push(outcome.reason||'ok');
    if(!outcome.reason)break;
    if(outcome.tour)checked.push({candidateTour,flights,partial:outcome.tour});
    outcome=null;
  }
  // Only the main pick (the one signed-out visitors see) may fall back to estimated
  // prices; an extra option that cannot be live-checked is left out instead, so the
  // page shows two real trips rather than one with estimates (GV-LIVE-ONLY-002).
  // Real prices said these trips do not fit: say so rather than show a cheaper estimate.
  const allOverBudget=liveAttempts.length>0&&liveAttempts.every(a=>/exceeds?-protected-budget|stopped-live-check/.test(a))&&liveAttempts.some(a=>/exceeds?-protected-budget/.test(a));
  // The page shows only fully live trips, so a trip with estimated prices is never
  // returned unless FARE_MAP_SHOW_ESTIMATES=true (GV-LIVE-ONLY-003); the main pick
  // keeps trying other trips instead.
  const showEstimates=String(env.FARE_MAP_SHOW_ESTIMATES||'').trim().toLowerCase()==='true';
  const mayShowEstimate=!pilot&&showEstimates&&(!roleList||role==='best-balance')&&!allOverBudget;
  if(allOverBudget)diagnostics.fareMapLivePricesOverBudget=true;
  // A trip whose way home was only a stand-in (no cached fare back) is shown only once
  // the live check has confirmed that return flight.
  const lastLeg=t=>(t?.backendLegs||t?.legs||[]).at(-1);
  const returnUnconfirmed=(t,src)=>(src?.fareMap?.mirroredReturn||t?.fareMap?.mirroredReturn)&&lastLeg(t)?.providerDateEvidence?.sourceType!=='LIVE';
  if(!outcome&&requireLive&&checked.length&&mayShowEstimate){
    // None came back fully live: show the checked trip with the most live prices (its
    // estimates stay labelled) instead of a slow second search. No extra provider calls.
    const best=checked.filter(c=>!needsExpansionVerification(c.candidateTour)&&!returnUnconfirmed(c.partial,c.candidateTour)).sort((x,y)=>liveCount(y.partial)-liveCount(x.partial))[0];
    if(best)outcome={tour:best.partial,arrivalVerified:best.flights.arrivalVerified,source:best.candidateTour};
    if(best){diagnostics.fareMapLiveOnlyUnmet=true;liveAttempts.push('shown-most-live-trip');}
  }
  if(!outcome&&requireLive&&liveAttempts.length&&candidates.length&&mayShowEstimate){
    // Every check failed before hotels: show the first trip with its estimates labelled
    // (what the old fallback search ended up showing), without another round of calls.
    const first=candidates.find(c=>!needsExpansionVerification(c)&&!c?.fareMap?.mirroredReturn),shown=first?await build(first,{selected:first,arrivalVerified:false},false):{reason:'fare-map-return-flight-unconfirmed'};
    if(!shown.reason){outcome=shown;diagnostics.fareMapLiveOnlyUnmet=true;liveAttempts.push('shown-estimate-no-live-trip');}
  }
  diagnostics.fareMapLiveAttempts=liveAttempts;diagnostics.fareMapRequireLive=requireLive;
  if(outcome?.tour)finishShown(outcome,outcome.tour);
  if(shuffle.summary())diagnostics.shuffleExclusions=shuffle.summary();
  finishVerification(outcome?.tour?[outcome.tour]:[],verificationChecks,0,'single');
  if(!outcome||outcome.reason)return {...empty(outcome?.reason||liveAttempts.at(-1)||'fare-map-no-route'),diagnostics:{...result.diagnostics,...diagnostics}};
  diagnostics.arrivalDatesVerified=outcome.arrivalVerified;
  if(roleList)outcome.tour={...outcome.tour,tourRole:outcome.source.tourRole,tourRoleLabel:outcome.source.tourRoleLabel,fareMapRole:role,budgetUse:outcome.source.budgetUse};
  if(roleList)outcome.tour.stretchExtraUsd=outcome.source.stretchExtraUsd||undefined;
  const tours=pilot?[outcome.tour]:[outcome.tour,...legacyCandidates(result.tours).filter(t=>t!==outcome.source).map(t=>tripWords(buildVisualizerTour(t,{...query,month:t.legs[0].departureDate.slice(0,7)}),t))];
  return {...publicResult,tour:outcome.tour,tours,diagnostics};
  } finally {
    if(session){
      try {
        if(!reportedVerification)options.onVerification?.(session.snapshot(estimatedPoolSize,0));
      } finally {
        session.close();
      }
    }
  }
}

// One website (GV-ONE-SITE-001): the fare-map trip builder serves every search when
// ENABLE_FARE_MAP_OPTIMIZER or ENABLE_FARE_MAP_OPTIMIZER_PREVIEW is true; ?farePreview=1
// is no longer needed. The old engine (ground legs, estimates) runs only when the fare
// map is off, or when FARE_MAP_OLD_ENGINE_FALLBACK=true asks for it as a fallback.
function fareMapPreviewRequested(query = {}, env = process.env) {
  return String(env.ENABLE_FARE_MAP_OPTIMIZER_PREVIEW || '').trim().toLowerCase() === 'true';
}
function fareMapForEveryone(env = process.env) {
  const truthy = v => String(v || '').trim().toLowerCase() === 'true';
  return truthy(env.ENABLE_FARE_MAP_OPTIMIZER) || truthy(env.ENABLE_FARE_MAP_OPTIMIZER_PREVIEW);
}
// What the page shows when no trip fits: plain words and a next step, never a code.
function noTripMessage(result = {}, query = {}) {
  // GV-AVAILABILITY-002 (availability first): every trip checked came in over the protected limit at
  // live prices. Name the closest one priced live in full (flights and every stay) and the budget
  // that would cover it with the 10% reserve; it is not shown as a verified trip.
  const over = result?.diagnostics?.availabilityRecovery?.overBudget;
  const askedMinor = Math.round((Number(query.budget) || 0) * 100), qc = String(query.currency || '').toUpperCase();
  if (over && askedMinor > 0 && over.currency === qc) {
    const total = over.liveTotalMinor / 100, protectedAmount = askedMinor * 0.9 / 100, overBy = Math.ceil(total - protectedAmount);
    const suggested = Math.ceil(total / 0.9 / 50) * 50, where = over.cities.join(' + ') || 'one trip', fmt = n => qc + ' ' + Math.round(n).toLocaleString('en-US');
    return { title: overBy <= protectedAmount * 0.15 ? 'Today’s live prices came in just over your budget' : 'Today’s live prices came in over your budget',
      message: 'The closest trip we priced live, ' + where + (over.nights ? ' (' + over.nights + ' nights)' : '') + ', costs ' + fmt(total) + ' with flights and hotels, ' + fmt(overBy) +
        ' more than the 90% of your budget we keep for the trip. Search with ' + fmt(suggested) + ' to see trips like it, or try another month.',
      suggestedBudget: suggested, currency: qc, liveOverBudget: { cities: over.cities, nights: over.nights, liveTotal: Math.round(total * 100) / 100, overBy, currency: qc } };
  }
  // Live prices came in above the budget for every trip checked: suggest about 15% more.
  if (result?.diagnostics?.fareMapLivePricesOverBudget) {
    const asked = Number(query.budget ?? query.budgetUsd) || 0, currency = String(query.currency || 'USD').toUpperCase();
    const more = asked ? Math.ceil(asked * 1.15 / 50) * 50 : null;
    const from = result?.requested?.origin?.city || result?.requested?.origin?.name || 'this city';
    return { title: 'Live prices came in just above your budget', message: 'Today\u2019s real flight and hotel prices from ' + from + ' are a little higher than your budget.' + (more ? ' Try ' + currency + ' ' + more.toLocaleString('en-US') + ', or a later month.' : ' Try a slightly higher budget or a later month.'), suggestedBudget: more, currency };
  }
  const min = Number(result?.requested?.suggestedMinimumBudgetUsd) || null;
  const rate = Number(result?.requested?.displayBudget?.exchangeRateFromUsd) || null;
  const currency = String(query.currency || 'USD').toUpperCase();
  // GV-RECS-STRICT-002: from about C$2,000 only trips with 2+ cities are shown; when none fits,
  // say what a 2-city trip needs (set by the search only with FARE_MAP_MULTI_CITY_HINT=on).
  const multi = Number(result?.requested?.suggestedMultiCityBudgetUsd) || null;
  if (multi) {
    const shownMulti = rate && currency !== 'USD' ? Math.ceil(multi * rate / 50) * 50 : Math.ceil(multi / 50) * 50;
    const from = result?.requested?.origin?.city || result?.requested?.origin?.name || 'this city';
    return { title: 'Two-city trips from ' + from + ' start a little higher', message: 'At this budget we show trips with at least two cities. From ' + from + ', a two-city trip with flights and hotels starts at about ' + currency + ' ' + shownMulti.toLocaleString('en-US') + '. Try that budget, or a later month.', suggestedBudget: shownMulti, currency, multiCity: true };
  }
  const shown = min ? (rate && currency !== 'USD' ? Math.ceil(min * rate / 50) * 50 : Math.ceil(min / 50) * 50) : null;
  const origin = result?.requested?.origin?.city || result?.requested?.origin?.name || 'this city';
  if (shown) return { title: 'Your budget is a little tight from ' + origin, message: 'Trips from ' + origin + ' start at about ' + currency + ' ' + shown.toLocaleString('en-US') + ' with flights and hotels. Try that budget, or a later month.', suggestedBudget: shown, currency };
  // Every trip found had no bookable live flight (Tehran: providers do not sell these).
  const attempts = result?.diagnostics?.fareMapLiveAttempts || [];
  if (attempts.length && attempts.every(x => /flights-not-all-live|mismatched-live|incomplete-live|return-flight-unconfirmed/.test(x))) {
    const from = result?.requested?.origin?.city || 'this city';
    return { title: 'No bookable flights from ' + from + ' right now', message: 'Our booking partners do not currently sell flights for the trips we found from ' + from + '. Try a nearby city as your starting point.' };
  }
  if (attempts.length && attempts.every(x => /hotels-not-all-live|flights-not-all-live|stopped-live-check/.test(x))) {
    return { title: 'We could not confirm live prices just now', message: 'Live flight or hotel prices for the trips we found could not be confirmed. Please try again in a few minutes, or pick another month.', retry: true };
  }
  if (/read-unavailable|not-configured/.test(String(result?.reason || ''))) return { title: 'We could not load prices just now', message: 'Please try again in a minute.', retry: true };
  if (result?.diagnostics?.availability) return { title: 'No trip passed every live price check today', message: 'We only show trips whose flights and hotels were all confirmed live, and none were this time. Prices change often: search again, or try another month.', retry: true };
  return { title: 'No trip found for these choices', message: 'Try a different month, a longer trip or a slightly higher budget.' };
}

async function getGeneratedTour(query = {}, options = {}) {
  if (options.includeChoices) {
    const {includeChoices, ...ordinary}=options;
    return require('../discovery/selective').run(query,getGeneratedTour,ordinary);
  }
  const fareMap=require('../fare-map/fare-map-optimizer');
  const baseEnv=options.env||process.env;
  const preview=!fareMap.enabled(baseEnv)&&fareMapPreviewRequested(query,baseEnv);
  if(fareMapForEveryone(baseEnv))options={...options,fareMapPreview:preview,env:{...baseEnv,ENABLE_FARE_MAP_OPTIMIZER:'true'}};
  let mapEnabled=fareMap.enabled(options.env);
  if(options.selectedDiscovery) {
    if(!mapEnabled || options.publicV2 || !verificationBudget(baseEnv)) return {ok:false};
    return getFareMapGeneratedTour(query,options);
  }
  if(options.publicV2){
    const max=options.liveCheckMaxSends, budget=verificationBudget(baseEnv);
    if(!mapEnabled||!budget||budget.sends>20||!Number.isInteger(max)||max<1||max>budget.sends){
      return {ok:true,poolMode:true,tour:null,tours:[],reason:'public-search-unavailable',
        noTrip:{title:'Trip search is temporarily unavailable',message:'Please try again in a minute.',retry:true}};
    }
    const result=await getFareMapGeneratedTour({...query,pool:'1',poolShow:'3'},options);
    return result.tour||result.tours?.length?result:{...result,poolMode:true,noTrip:noTripMessage(result,query)};
  }
  if(options.experimentBudget&&(!mapEnabled||!options.plannerV2Team||
      typeof options.experimentBudget.canStartSearch!=='function'||typeof options.experimentBudget.wrapVerification!=='function')){
    return {ok:false,tour:null,tours:[],reason:'experiment-requires-metered-team-search'};
  }
  let result=mapEnabled?await getFareMapGeneratedTour(query,options):await getGeneratedTourCore(query);
  if(options.experimentBudget)return result; // never enter legacy fallback or unmetered final hotel pricing
  const noTours=!(Array.isArray(result?.tours)&&result.tours.length)&&!result?.tour;
  if(mapEnabled&&noTours){
    const hardened=budgetHardeningOn(baseEnv,options.plannerV2Team);
    const pilot=(verificationStage1Enabled(baseEnv)||hardened)&&torontoPolicy(query,result?.requested?.origin,baseEnv,hardened);
    if(!pilot){
      if(String(baseEnv.FARE_MAP_OLD_ENGINE_FALLBACK||'').trim().toLowerCase()==='true'){
        const reason=result?.reason||'fare-map-no-route',fareMapDiagnostics=result?.diagnostics||null;
        result=await getGeneratedTourCore(query);mapEnabled=false;
        if(result&&typeof result==='object'){result.fareMapFallback=reason;result.fareMapDiagnostics=fareMapDiagnostics;}
      }
    }
    if(mapEnabled&&result&&typeof result==='object'){
      result={...result,noTrip:noTripMessage(result,query)};
    }
  }
  if(preview&&result&&typeof result==='object')result.fareMapPreview=true;

  // Same party normalisation the pipeline uses (string counts, rooms default).
  const party = normalizeParty(query);
  const pricingQuery = { ...query, adults: party.adults, children: party.children, infants: party.infants, rooms: party.rooms, passengers: party.travellers };
  delete pricingQuery.travellers;
  // Hotel rates need live-confirmed arrival dates (overnight flights shift check-in).
  if(mapEnabled&&!result.diagnostics?.arrivalDatesVerified)return result;
  return priceFinalTourWithNuitee(result, pricingQuery, options);
}

module.exports = {
  nuiteeReliabilityScoped,
  GENERATED_TOUR_VERSION,
  FLEXIBLE_DATE_ENGINE_VERSION_681B_P1,
  WHOLE_TRIP_DATE_OPTIMIZER_VERSION_681B_P2,
  STAY22_EVIDENCE_VERSION_682B,
  PROPERTY_IDENTITY_VERSION_682C,
  VERSION_683H,
  VERSION_684A,
  VERSION_684B,
  SMART_DURATION_VERSION_677A,
  TRANSPORT_MODE_INTEGRITY_VERSION_677A_R1,
  SMART_FLIGHT_DATE_SELECTION_VERSION_677B,
  SMART_FLIGHT_DATE_INTEGRITY_VERSION_677B_R1,
  SMART_FLIGHT_QUALITY_GUARDRAIL_VERSION_677B_R2,
  SMART_FLIGHT_ROUTE_RELATIVE_QUALITY_VERSION_677B_R3,
  WHOLE_TRIP_ROUTE_OPTIMIZATION_VERSION_677C,
  DESTINATION_VALUE_PROXIMITY_VERSION_677D,
  scannerEnabled,
  scanner650BEnabled,
  automaticCheapDateTourBuilderEnabled,
  generatedTourEnabled,
  getGeneratedTour,
  _fareMapPreviewRequested: fareMapPreviewRequested,
  _priceFinalTourWithNuitee: priceFinalTourWithNuitee,
  _hybridInputEnv: hybridInputEnv,
  _calendarOriginCode: calendarOriginCode,
  buildVisualizerTour,
  enrichTourWithCheapFlights,
  automaticMinimumLeadDays680B,
  initialAutomaticStartDate,
  automaticTourCandidateScore,
  selectBudgetSafeTour,
  effectiveFlexibleMonth680BR1,
  prepareFlexibleLeadTimeQuery680BR1,
  preferenceMatchAdjustment680BR1,
  flightPreferenceAdjustment680BR1,
  _internal: { vulnerableFirstStay, preferSaferGuestStart, verificationBackups, safeMonth, defaultScanStartMonth, cheapDateScanMonths, legCode, convertProviderPriceToUsd, routeRankingEnabled, priceTourForParty, automaticCheapDateTourBuilderEnabled, initialAutomaticStartDate, synchronizeStopsWithLegDates, automaticFirstLegWindowDays681BP1, automaticLegWindowDays, maxAllowedDepartureDate, filterObservationsWithinDateWindow, selectObservationWithinDateWindow, automaticAlignedLegDate, maxStopsForTrip, evaluateTour, officialDepartureDateForLeg, enrichLegsForPresentation, itineraryDateConsistency, allTourStopsProductionActive, mvpValidationRepairs669bEnabled, budgetSafeRouteRecovery669cEnabled, budgetRecoveryAttempt669c, exactDateFamilyOccupancy669dEnabled, exactDateWindow669d, allocateExactNights669d, applyExactDateWindow669d, exactObservationForDate669d, mapFirstThreePicks670aEnabled, normalizePickRole670a, requestedPickRole670a, tourRole670a, routeKey670aR2, threePickBalanceScore670aR2, threePickMemorableScore670aR2, threePickRoleAssignments670aR2, roleScopedCandidatePool670a, decoratePickTour670a, explicitTripNights674A, resolveAdaptiveDuration674A, smartDurationFlightSelection677AEnabled, smartStopBounds677A, routeTravelHours677A, smartBudgetCapacity677A, resolveSmartDuration677A, smartFlightDateSelection677BEnabled, smartFlightQualityGuardrails677BR2Enabled, smartRouteRelativeFlightQuality677BR3Enabled, wholeTripRouteOptimization677CEnabled, optimizeTourOrder677C, wholeTripCandidateAdjustment677C, destinationValueProximity677DEnabled, destinationValueCandidateAdjustment677D, selectionContext677B, transportModeIntegrity677AR1Enabled, smartFlightDateIntegrity677BR1Enabled, wholeTripDateOptimizer681BP2Enabled, duffelP2Enabled683H, duffelP2Status683H, stay22P2DatePricingEnabled682B, stay22P2OptimizerEligible682B, stay22P2MaxRequests682B, stopHotelEstimateUsd682B, selectedHotelName682B, selectedHotelIdentity682C, stay22HotelPricingForCandidate682B, monthsCoveringDateRange681BP2, mergeMonthlyProviderResults681BP2, buildWholeTripDatePlan681BP2, legHasFlightComponent677AR1, legHasGroundComponent677AR1, pureGroundLeg677AR1, normalizeTransportModeIntegrity677AR1, strictBudgetFit684BR3, isOverUserBudgetStrict684BR3 }
};
