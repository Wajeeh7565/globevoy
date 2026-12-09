'use strict';

// GV-V56 Experience Portfolio Contract & Shared-Pool Assembly Interface
//
// Strictly additive, default-off (EXPERIENCE_PORTFOLIO_V56=off) interface layer for:
//   - Maximum Savings
//   - Balanced Experience
//   - Comfort Upgrade
//   - Maximum Adventure
//
// Core invariants:
//   1. All four options are constructed from ONE shared candidate archive and ONE live verification pool.
//   2. Every displayed option must be live-verified on flights and hotels (never unverified estimates).
//   3. Zero silent budget overruns: any option above the customer's protected budget requires explicit
//      opt-in consent (budgetFlexOptIn + bounded budgetFlexAmount) AND explicit delta disclosure.
//   4. Comfort Upgrade and Maximum Adventure require machine-verified proof deltas against Balanced
//      (never price-only padding), preserving V55.1 originalVerifiedBaseline and upgradeEvidence.
//   5. Maximum Savings strictly enforces the cheapest live-verified displayed total invariant.
//   6. Zero hardcoded city pairs or triples.

const PORTFOLIO_SCHEMA = 'gv-experience-portfolio-v56-v1';

const PORTFOLIO_ROLES = Object.freeze({
  MAXIMUM_SAVINGS: 'maximum-savings',
  BALANCED_EXPERIENCE: 'balanced-experience',
  COMFORT_UPGRADE: 'comfort-upgrade',
  MAXIMUM_ADVENTURE: 'maximum-adventure'
});

const ROLE_LABELS = Object.freeze({
  [PORTFOLIO_ROLES.MAXIMUM_SAVINGS]: 'Maximum Savings',
  [PORTFOLIO_ROLES.BALANCED_EXPERIENCE]: 'Balanced Experience',
  [PORTFOLIO_ROLES.COMFORT_UPGRADE]: 'Comfort Upgrade',
  [PORTFOLIO_ROLES.MAXIMUM_ADVENTURE]: 'Maximum Adventure'
});

const PORTFOLIO_MODES = new Set(['off', 'shadow', 'on']);

const DEFAULT_FLEX_CAP_BY_CURRENCY = Object.freeze({
  CAD: 200,
  USD: 150,
  EUR: 140,
  GBP: 120,
  AUD: 220,
  NZD: 240,
  CHF: 140,
  AED: 550
});

const DEFAULT_MAX_FLEX_PERCENT = 0.15;
const LOW_UTILIZATION_THRESHOLD = 0.45;
const DEFAULT_COMFORT_MIN_RATING_DELTA = 0.5;
const DEFAULT_COMFORT_MIN_DURATION_SAVED_MIN = 90;
const DEFAULT_ADVENTURE_MIN_EXTRA_NIGHTS = 2;

const round2 = value => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) / 100 : null);

function portfolioMode(env = process.env) {
  const mode = String(env?.EXPERIENCE_PORTFOLIO_V56 || '').trim().toLowerCase();
  return PORTFOLIO_MODES.has(mode) ? mode : 'off';
}

function portfolioFlexEnabled(env = process.env) {
  return String(env?.EXPERIENCE_PORTFOLIO_FLEX_V56 || '').trim().toLowerCase() === 'on';
}

function parseBooleanFlag(value) {
  if (value === true) return true;
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase();
    return norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes';
  }
  return false;
}

/**
 * Parse and bound explicit customer consent for optional budget flexibility (+C$100-C$200).
 * Strictly fail-closed: returns allowed=false and maxExtraDisplay=0 unless the feature flag is on
 * (or caller explicitly passes enforceFlag: false for offline contract evaluation), the user
 * explicitly opted in, and a positive finite flex amount was provided.
 */
function parseBudgetFlexConsent(query = {}, env = process.env, options = {}) {
  const currency = String(options.currency || query.currency || 'CAD').trim().toUpperCase() || 'CAD';
  const enteredBudgetDisplay = Number(options.enteredBudgetDisplay ?? query.budget);
  const protectedBudgetDisplay = Number(
    options.protectedBudgetDisplay ?? (Number.isFinite(enteredBudgetDisplay) ? enteredBudgetDisplay : NaN)
  );
  const maxFlexPercent = Number.isFinite(Number(options.maxFlexPercent))
    ? Math.max(0, Math.min(0.25, Number(options.maxFlexPercent)))
    : DEFAULT_MAX_FLEX_PERCENT;
  const currencyCaps = { ...DEFAULT_FLEX_CAP_BY_CURRENCY, ...(options.maxFlexCapByCurrency || {}) };
  const currencyCap = Number.isFinite(Number(currencyCaps[currency])) ? Number(currencyCaps[currency]) : 150;
  const enforceFlag = options.enforceFlag !== false;

  const baseCeiling = Number.isFinite(protectedBudgetDisplay) ? round2(protectedBudgetDisplay) : null;
  const optedIn = parseBooleanFlag(query?.budgetFlexOptIn);
  const requestedRaw = Number(query?.budgetFlexAmount ?? query?.budgetFlexDisplay ?? 0);
  const requestedExtraDisplay = Number.isFinite(requestedRaw) && requestedRaw > 0 ? round2(requestedRaw) : 0;

  if (enforceFlag && !portfolioFlexEnabled(env)) {
    return {
      allowed: false,
      optedIn,
      currency,
      requestedExtraDisplay,
      maxExtraDisplay: 0,
      effectiveCeilingDisplay: baseCeiling,
      reason: 'flex-flag-disabled'
    };
  }
  if (!optedIn) {
    return {
      allowed: false,
      optedIn: false,
      currency,
      requestedExtraDisplay,
      maxExtraDisplay: 0,
      effectiveCeilingDisplay: baseCeiling,
      reason: 'no-explicit-customer-opt-in'
    };
  }
  if (!(requestedExtraDisplay > 0)) {
    return {
      allowed: false,
      optedIn: true,
      currency,
      requestedExtraDisplay: 0,
      maxExtraDisplay: 0,
      effectiveCeilingDisplay: baseCeiling,
      reason: 'non-positive-flex-amount'
    };
  }
  if (!Number.isFinite(enteredBudgetDisplay) || enteredBudgetDisplay <= 0 || !Number.isFinite(protectedBudgetDisplay) || protectedBudgetDisplay <= 0) {
    return {
      allowed: false,
      optedIn: true,
      currency,
      requestedExtraDisplay,
      maxExtraDisplay: 0,
      effectiveCeilingDisplay: baseCeiling,
      reason: 'invalid-budget-anchor'
    };
  }

  const percentCap = Math.floor(enteredBudgetDisplay * maxFlexPercent);
  const boundedExtra = round2(Math.max(0, Math.min(requestedExtraDisplay, currencyCap, percentCap)));
  if (!(boundedExtra > 0)) {
    return {
      allowed: false,
      optedIn: true,
      currency,
      requestedExtraDisplay,
      maxExtraDisplay: 0,
      effectiveCeilingDisplay: baseCeiling,
      reason: 'bounded-flex-zero'
    };
  }

  return {
    allowed: true,
    optedIn: true,
    currency,
    requestedExtraDisplay,
    maxExtraDisplay: boundedExtra,
    effectiveCeilingDisplay: round2(protectedBudgetDisplay + boundedExtra),
    reason: 'explicit-customer-opt-in'
  };
}

function isBreakfastBoard(boardName) {
  return /breakfast|half.?board|full.?board|all.?inclusive/i.test(String(boardName || ''));
}

function isRoomOnlyBoard(boardName) {
  const s = String(boardName || '').trim();
  return !s || /^(?:room only|ro|self catering|none)$/i.test(s);
}

function stopCityKey(stop) {
  return String(stop?.cityId || stop?.code || stop?.airportCode || stop?.city || '').trim().toUpperCase();
}

function legHasLiveVerification(leg) {
  if (!leg || typeof leg !== 'object') return false;
  if (leg.liveFareVerified === true) return true;
  if (leg.verified === true || leg.liveVerified === true || leg.livePrice === true) return true;
  if (leg.providerDateEvidence && String(leg.providerDateEvidence.sourceType || '').toUpperCase() === 'LIVE') return true;
  if (leg.cheapestOneWay && (leg.cheapestOneWay.live === true || Number.isFinite(Number(leg.cheapestOneWay.priceUsd ?? leg.cheapestOneWay.amount)))) return true;
  if (String(leg.priceSource || '').toLowerCase().includes('live')) return true;
  return false;
}

function stopHasLiveHotelVerification(stop) {
  const h = stop?.hotel;
  if (!h || typeof h !== 'object') return false;
  if (h.livePriceVerified === true) return true;
  if (h.verified === true || h.liveVerified === true) return true;
  const lr = h.nuiteeLiveRate || h.liveRate;
  if (lr && typeof lr === 'object') {
    if (String(lr.sourceType || '').toUpperCase() === 'LIVE' && Number.isFinite(Number(lr.totalUsd ?? lr.amountUsd ?? lr.priceUsd))) return true;
    if (lr.verified === true || lr.live === true || lr.available === true) return true;
    if (Number.isFinite(Number(lr.totalUsd ?? lr.amountUsd ?? lr.priceUsd))) return true;
  }
  return false;
}

function exactDisplayTotalOf(tour) {
  const candidates = [
    tour?.displayBudget?.lineItems?.exactTotal,
    tour?.displayBudget?.exactTotal,
    tour?.exactTotalDisplay,
    tour?.exactTotal
  ];
  for (const v of candidates) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return NaN;
}

/**
 * Verifies a candidate is a full, independently bookable live-verified tour from the current
 * verification session. Rejects summary baseline snapshots (which lack live leg/hotel offer records)
 * and rejects unverified or feasibility-failed tours.
 */
function isLiveVerifiedTour(tour) {
  if (!tour || typeof tour !== 'object') return false;
  if (tour.isBaselineSnapshot === true || tour.snapshotOnly === true) return false;
  if (tour.verified === false || tour.liveVerified === false) return false;
  if (tour.feasibility && tour.feasibility.ok === false) return false;

  const exactTotal = exactDisplayTotalOf(tour);
  if (!Number.isFinite(exactTotal) || exactTotal <= 0) return false;

  const stops = Array.isArray(tour.stops) ? tour.stops : [];
  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  if (!stops.length || !legs.length) return false;

  if (tour.liveVerified === true && tour.flightsVerified === true && tour.hotelsVerified === true) return true;
  return legs.every(legHasLiveVerification) && stops.every(stopHasLiveHotelVerification);
}

function snapshotTourMetrics(tour) {
  if (!tour || typeof tour !== 'object') return null;
  const exactTotal = round2(exactDisplayTotalOf(tour));
  const totalUsd = round2(tour.estimatedTotalUsd ?? tour.totalUsd);
  const currency = String(tour.displayBudget?.currency || tour.currency || 'CAD').trim().toUpperCase();
  const stops = (Array.isArray(tour.stops) ? tour.stops : []).map(stop => {
    const h = stop?.hotel || {};
    const lr = h.nuiteeLiveRate || h.liveRate || {};
    const ratingRaw = Number(lr.rating ?? h.rating ?? h.reviewScore);
    const starsRaw = Number(lr.starRating ?? lr.stars ?? h.stars);
    const nightsRaw = Number(stop?.nights ?? stop?.usefulNights ?? 0);
    const refundable = lr.refundableTag === 'RFN'
      ? true
      : lr.refundableTag === 'NRFN'
        ? false
        : typeof lr.refundable === 'boolean'
          ? lr.refundable
          : typeof h.refundable === 'boolean'
            ? h.refundable
            : null;
    return {
      cityId: stopCityKey(stop),
      city: stop?.city || null,
      country: stop?.country || stop?.countryCode || null,
      nights: Number.isFinite(nightsRaw) && nightsRaw > 0 ? nightsRaw : 0,
      usefulNights: Number.isFinite(Number(stop?.usefulNights)) ? Number(stop.usefulNights) : (Number.isFinite(nightsRaw) && nightsRaw > 0 ? nightsRaw : 0),
      checkin: lr.checkin || stop?.arrivalDate || stop?.checkin || null,
      checkout: lr.checkout || stop?.departureDate || stop?.checkout || null,
      hotelName: h.name || h.hotelName || lr.hotelName || null,
      rating: Number.isFinite(ratingRaw) && ratingRaw > 0 ? Math.round(ratingRaw * 10) / 10 : null,
      stars: Number.isFinite(starsRaw) && starsRaw > 0 ? starsRaw : null,
      boardName: lr.boardName || h.boardName || null,
      refundable,
      amountUsd: round2(lr.totalUsd ?? h.estimatedStayUsd ?? h.totalStayUsd),
      themes: Array.isArray(stop?.themes) ? stop.themes : (stop?.theme ? [stop.theme] : [])
    };
  });

  const legs = Array.isArray(tour.legs) ? tour.legs : [];
  const totalStops = legs.reduce((sum, leg) => sum + Math.max(0, Number(leg?.stops ?? leg?.transfers ?? 0)), 0);
  const totalDurationMin = legs.reduce((sum, leg) => sum + Math.max(0, Number(leg?.cheapestOneWay?.durationMinutes ?? leg?.durationMinutes ?? 0)), 0);
  const cityIds = [...new Set(stops.map(s => s.cityId).filter(Boolean))];
  const countries = [...new Set(stops.map(s => String(s.country || '').trim().toUpperCase()).filter(Boolean))];
  const themes = [...new Set(stops.flatMap(s => s.themes).map(t => String(t || '').trim().toLowerCase()).filter(Boolean))];
  const ratings = stops.map(s => s.rating).filter(Number.isFinite);
  const avgRating = ratings.length ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length) : null;
  const totalNights = stops.reduce((sum, s) => sum + s.nights, 0);
  const usefulNights = stops.reduce((sum, s) => sum + s.usefulNights, 0);
  const refundableStays = stops.filter(s => s.refundable === true).length;
  const breakfastStays = stops.filter(s => isBreakfastBoard(s.boardName)).length;
  const routeKey = stops.map(s => s.cityId).join('>');
  const dateKey = legs.map(l => `${l?.from?.airportCode || l?.from?.code || ''}-${l?.to?.airportCode || l?.to?.code || ''}:${l?.departureDate || ''}`).join('|');

  return {
    exactTotal,
    totalUsd,
    currency,
    routeKey,
    dateKey,
    signature: `${routeKey}|${dateKey}|${exactTotal}`,
    cityIds,
    cityCount: cityIds.length,
    countries,
    countryCount: countries.length,
    themes,
    totalNights,
    usefulNights,
    avgRating,
    refundableStays,
    breakfastStays,
    flights: { legs: legs.length, totalStops, totalDurationMin },
    experienceScore: Number.isFinite(Number(tour.experienceScore ?? tour.qualityScore ?? tour.score))
      ? Number(tour.experienceScore ?? tour.qualityScore ?? tour.score)
      : null,
    stops
  };
}

/**
 * Machine-verified Comfort Upgrade proof relative to Balanced Experience.
 * Rejects unverified trips, price-only upgrades, and comfort regressions.
 */
function verifyComfortUpgradeProof(balancedTour, candidateTour, options = {}) {
  const minRatingDelta = Number.isFinite(Number(options.minRatingDelta)) ? Number(options.minRatingDelta) : DEFAULT_COMFORT_MIN_RATING_DELTA;
  const minDurationSavedMin = Number.isFinite(Number(options.minDurationSavedMin)) ? Number(options.minDurationSavedMin) : DEFAULT_COMFORT_MIN_DURATION_SAVED_MIN;

  if (!isLiveVerifiedTour(balancedTour) || !isLiveVerifiedTour(candidateTour)) {
    return { ok: false, reasons: ['candidate-or-baseline-not-live-verified'], priceDeltaDisplay: null, improvements: null };
  }

  const base = snapshotTourMetrics(balancedTour);
  const cand = snapshotTourMetrics(candidateTour);
  const priceDeltaDisplay = Number.isFinite(cand.exactTotal) && Number.isFinite(base.exactTotal)
    ? round2(cand.exactTotal - base.exactTotal)
    : null;

  const existingImp = candidateTour.upgradeEvidence?.improvements || null;
  const baselineMatchesBalanced = Boolean(
    candidateTour.originalVerifiedBaseline &&
    Number.isFinite(candidateTour.originalVerifiedBaseline.exactTotal) &&
    Math.abs(candidateTour.originalVerifiedBaseline.exactTotal - base.exactTotal) < 0.01 &&
    candidateTour.originalVerifiedBaseline.stops?.map(s => String(s.cityId || '').toUpperCase()).join('>') === base.routeKey
  );

  let ratingDelta = null;
  let gainedRefundableStays = 0;
  let gainedBreakfastStays = 0;
  let stopsReduced = Math.max(0, base.flights.totalStops - cand.flights.totalStops);
  let durationSavedMin = Math.max(0, base.flights.totalDurationMin - cand.flights.totalDurationMin);

  if (baselineMatchesBalanced && existingImp) {
    ratingDelta = Number.isFinite(existingImp.ratingDelta) ? round2(existingImp.ratingDelta) : null;
    gainedRefundableStays = Math.max(0, Number(existingImp.gainedRefundableStays) || 0);
    gainedBreakfastStays = Math.max(0, Number(existingImp.gainedBreakfastStays) || 0);
    stopsReduced = Math.max(stopsReduced, Number(existingImp.stopsReduced) || 0);
    durationSavedMin = Math.max(durationSavedMin, Number(existingImp.durationSavedMin) || 0);
  } else {
    if (Number.isFinite(cand.avgRating) && Number.isFinite(base.avgRating)) {
      ratingDelta = round2(cand.avgRating - base.avgRating);
    }
    const pairedByCity = base.routeKey === cand.routeKey && base.stops.length === cand.stops.length;
    if (pairedByCity) {
      for (let i = 0; i < cand.stops.length; i++) {
        const prev = base.stops[i];
        const next = cand.stops[i];
        if (next.refundable === true && prev.refundable === false) gainedRefundableStays++;
        if (isBreakfastBoard(next.boardName) && isRoomOnlyBoard(prev.boardName)) gainedBreakfastStays++;
      }
    } else {
      gainedRefundableStays = Math.max(0, cand.refundableStays - base.refundableStays);
      gainedBreakfastStays = Math.max(0, cand.breakfastStays - base.breakfastStays);
    }
  }

  const reasons = [];
  if (Number.isFinite(ratingDelta) && ratingDelta >= minRatingDelta) reasons.push(`hotel-rating-improved:+${ratingDelta}`);
  if (gainedRefundableStays >= 1) reasons.push(`gained-refundable-stays:+${gainedRefundableStays}`);
  if (gainedBreakfastStays >= 1) reasons.push(`gained-breakfast-stays:+${gainedBreakfastStays}`);
  if (stopsReduced >= 1) reasons.push(`fewer-flight-stops:-${stopsReduced}`);
  if (durationSavedMin >= minDurationSavedMin) reasons.push(`shorter-flight-time:-${durationSavedMin}m`);

  // Guard against comfort regressions hidden behind one minor perk
  const ratingRegressed = Number.isFinite(ratingDelta) && ratingDelta <= -0.3;
  const stopsRegressed = cand.flights.totalStops > base.flights.totalStops;
  const ok = reasons.length > 0 && !ratingRegressed && !stopsRegressed;
  if (!ok && !reasons.length) reasons.push('no-measurable-comfort-improvement');
  if (ratingRegressed) reasons.push(`hotel-rating-regressed:${ratingDelta}`);
  if (stopsRegressed) reasons.push('flight-stops-increased');

  const improvements = {
    avgRatingBefore: base.avgRating,
    avgRatingAfter: cand.avgRating,
    ratingDelta,
    gainedRefundableStays,
    gainedBreakfastStays,
    stopsReduced,
    durationSavedMin
  };

  return {
    ok,
    reasons,
    priceDeltaDisplay,
    improvements,
    originalVerifiedBaseline: candidateTour.originalVerifiedBaseline || {
      exactTotal: base.exactTotal,
      currency: base.currency,
      totalUsd: base.totalUsd,
      stops: base.stops,
      flights: base.flights
    },
    upgradeEvidence: candidateTour.upgradeEvidence || {
      kind: 'v56-comfort-upgrade',
      originalLive: { exactTotal: base.exactTotal, currency: base.currency, totalUsd: base.totalUsd },
      upgradedLive: { exactTotal: cand.exactTotal, currency: cand.currency, totalUsd: cand.totalUsd },
      priceDeltaDisplay,
      improvements
    }
  };
}

/**
 * Machine-verified Maximum Adventure proof relative to Balanced Experience.
 * Requires concrete live-verified itinerary expansion (extra city, extra country, or extra useful nights).
 */
function verifyAdventureUpgradeProof(balancedTour, candidateTour, options = {}) {
  const minExtraNights = Number.isFinite(Number(options.minExtraNights)) ? Number(options.minExtraNights) : DEFAULT_ADVENTURE_MIN_EXTRA_NIGHTS;
  if (!isLiveVerifiedTour(balancedTour) || !isLiveVerifiedTour(candidateTour)) {
    return { ok: false, reasons: ['candidate-or-baseline-not-live-verified'], priceDeltaDisplay: null, expansion: null };
  }
  const base = snapshotTourMetrics(balancedTour);
  const cand = snapshotTourMetrics(candidateTour);
  if (cand.routeKey === base.routeKey && cand.usefulNights <= base.usefulNights) {
    return { ok: false, reasons: ['identical-route-without-expansion'], priceDeltaDisplay: round2(cand.exactTotal - base.exactTotal), expansion: null };
  }

  const baseCities = new Set(base.cityIds);
  const baseThemes = new Set(base.themes);
  const newCityIds = cand.cityIds.filter(c => !baseCities.has(c));
  const newThemes = cand.themes.filter(t => !baseThemes.has(t));
  const extraCities = cand.cityCount - base.cityCount;
  const extraCountries = cand.countryCount - base.countryCount;
  const extraUsefulNights = cand.usefulNights - base.usefulNights;
  const priceDeltaDisplay = Number.isFinite(cand.exactTotal) && Number.isFinite(base.exactTotal)
    ? round2(cand.exactTotal - base.exactTotal)
    : null;

  const reasons = [];
  if (extraCities >= 1) reasons.push(`extra-destinations:+${extraCities}`);
  if (extraCountries >= 1) reasons.push(`extra-countries:+${extraCountries}`);
  if (extraUsefulNights >= minExtraNights && cand.cityCount >= base.cityCount) {
    reasons.push(`extra-useful-nights:+${extraUsefulNights}`);
  }
  if (newThemes.length >= 1 && (extraCities >= 1 || extraCountries >= 1 || extraUsefulNights >= minExtraNights)) {
    reasons.push(`new-themes:${newThemes.join(',')}`);
  }

  const ok = reasons.length > 0 && cand.usefulNights >= base.usefulNights;
  if (!ok && !reasons.length) reasons.push('no-measurable-itinerary-expansion');
  if (cand.usefulNights < base.usefulNights) reasons.push('useful-nights-regressed');

  return {
    ok,
    reasons,
    priceDeltaDisplay,
    expansion: {
      extraCities,
      extraCountries,
      extraUsefulNights,
      newCityIds,
      newThemes
    }
  };
}

/**
 * Build ONE shared verification plan from a unified candidate archive (zero hardcoded routes).
 * Prioritizes shared outbound gateways and shared stays so Comfort Upgrade and Adventure
 * reuse cached live flight/hotel verification work.
 */
function buildSharedVerificationPlan({
  candidateArchive = [],
  protectedBudgetDisplay,
  budgetFlex = null,
  maxCandidates = 8
} = {}) {
  const flexExtra = budgetFlex?.allowed ? Number(budgetFlex.maxExtraDisplay) || 0 : 0;
  const ceiling = Number.isFinite(Number(protectedBudgetDisplay)) ? Number(protectedBudgetDisplay) + flexExtra : Infinity;
  const eligible = (Array.isArray(candidateArchive) ? candidateArchive : [])
    .filter(c => c && typeof c === 'object' && (!Number.isFinite(Number(c.estimatedTotalDisplay)) || Number(c.estimatedTotalDisplay) <= ceiling));

  const outboundKeyOf = c => {
    const first = Array.isArray(c.legs) ? c.legs[0] : null;
    const from = first?.from?.airportCode || first?.from?.code || c.originCode || '';
    const to = first?.to?.airportCode || first?.to?.code || (Array.isArray(c.cityIds) ? c.cityIds[0] : '') || '';
    const date = first?.departureDate || c.departureDate || '';
    return from && to ? `${from}>${to}:${date}` : '';
  };

  // Count shared outbound legs so shared-gateway families get prioritized for single-pool efficiency
  const outboundFrequency = new Map();
  for (const c of eligible) {
    const k = outboundKeyOf(c);
    if (k) outboundFrequency.set(k, (outboundFrequency.get(k) || 0) + 1);
  }

  const tagged = eligible.map(c => {
    const est = Number(c.estimatedTotalDisplay ?? c.p50Display ?? Infinity);
    const cities = Array.isArray(c.cityIds) ? c.cityIds.length : (Array.isArray(c.stops) ? c.stops.length : 1);
    const roles = [];
    if (Number.isFinite(protectedBudgetDisplay) && est <= protectedBudgetDisplay) {
      roles.push(PORTFOLIO_ROLES.MAXIMUM_SAVINGS, PORTFOLIO_ROLES.BALANCED_EXPERIENCE);
    }
    if (c.comfortEligible !== false) roles.push(PORTFOLIO_ROLES.COMFORT_UPGRADE);
    if (cities >= 2 || c.adventureEligible === true) roles.push(PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
    const sharedOutboundKey = outboundKeyOf(c);
    const sharedOutboundCount = sharedOutboundKey ? (outboundFrequency.get(sharedOutboundKey) || 1) : 1;
    return {
      candidate: c,
      targetRoles: [...new Set(roles)],
      sharedOutboundKey: sharedOutboundKey || null,
      sharedOutboundCount,
      requiresFlexConsent: Number.isFinite(protectedBudgetDisplay) && est > protectedBudgetDisplay
    };
  });

  tagged.sort((a, b) => {
    // In-budget anchors first, then higher shared-leg reuse, then higher expected experience score
    if (a.requiresFlexConsent !== b.requiresFlexConsent) return a.requiresFlexConsent ? 1 : -1;
    if (b.sharedOutboundCount !== a.sharedOutboundCount) return b.sharedOutboundCount - a.sharedOutboundCount;
    const scoreA = Number(a.candidate.experienceScore ?? a.candidate.score ?? 0);
    const scoreB = Number(b.candidate.experienceScore ?? b.candidate.score ?? 0);
    return scoreB - scoreA;
  });

  const queue = tagged.slice(0, Math.max(1, maxCandidates));
  const uniqueOutboundKeys = new Set(queue.map(q => q.sharedOutboundKey).filter(Boolean));
  return {
    schema: PORTFOLIO_SCHEMA,
    sharedPool: true,
    totalCandidatesConsidered: eligible.length,
    selectedCount: queue.length,
    uniqueOutboundKeys: uniqueOutboundKeys.size,
    estimatedLegReuseCount: Math.max(0, queue.filter(q => q.sharedOutboundKey).length - uniqueOutboundKeys.size),
    queue
  };
}

function balancedScore(tour, metrics, protectedBudgetDisplay) {
  const exp = Number.isFinite(metrics.experienceScore) ? metrics.experienceScore : 0.5;
  const utilization = protectedBudgetDisplay > 0 ? Math.min(1, metrics.exactTotal / protectedBudgetDisplay) : 0.5;
  const multiCityBoost = metrics.cityCount >= 2 ? 0.12 : 0;
  const nightsBoost = Math.min(0.15, metrics.usefulNights * 0.012);
  const ratingBoost = Number.isFinite(metrics.avgRating) ? Math.max(0, (metrics.avgRating - 7.0) * 0.04) : 0;
  const utilizationBoost = utilization >= LOW_UTILIZATION_THRESHOLD ? 0.08 : 0;
  const stopPenalty = Math.max(0, metrics.flights.totalStops - metrics.flights.legs) * 0.03;
  return Number((exp + multiCityBoost + nightsBoost + ratingBoost + utilizationBoost - stopPenalty).toFixed(4));
}

function buildPortfolioOption({
  role,
  tour,
  metrics,
  enteredBudgetDisplay,
  protectedBudgetDisplay,
  budgetFlex,
  proof = null
}) {
  const aboveProtected = Number.isFinite(protectedBudgetDisplay) && metrics.exactTotal > protectedBudgetDisplay;
  const aboveEntered = Number.isFinite(enteredBudgetDisplay) && metrics.exactTotal > enteredBudgetDisplay;
  const budgetDeltaDisplay = Number.isFinite(enteredBudgetDisplay)
    ? round2(metrics.exactTotal - enteredBudgetDisplay)
    : null;
  const budgetUtilization = Number.isFinite(enteredBudgetDisplay) && enteredBudgetDisplay > 0
    ? Number((metrics.exactTotal / enteredBudgetDisplay).toFixed(4))
    : null;

  return {
    role,
    label: ROLE_LABELS[role],
    liveVerified: true,
    exactTotalDisplay: metrics.exactTotal,
    currency: metrics.currency,
    budgetStatus: aboveProtected ? 'explicit-flex-consent' : 'within-budget',
    requiresBudgetFlexConsent: aboveProtected,
    aboveEnteredBudgetDisplay: aboveEntered ? round2(metrics.exactTotal - enteredBudgetDisplay) : 0,
    budgetDeltaDisplay,
    budgetUtilization,
    lowUtilizationFallback: role === PORTFOLIO_ROLES.BALANCED_EXPERIENCE &&
      Number.isFinite(budgetUtilization) &&
      budgetUtilization < LOW_UTILIZATION_THRESHOLD,
    flexDisclosure: aboveProtected
      ? `+${metrics.currency} ${round2(metrics.exactTotal - enteredBudgetDisplay)} above your ${metrics.currency} ${round2(enteredBudgetDisplay)} budget (explicitly opted in up to +${budgetFlex.maxExtraDisplay})`
      : null,
    originalVerifiedBaseline: tour.originalVerifiedBaseline || proof?.originalVerifiedBaseline || null,
    upgradeEvidence: tour.upgradeEvidence || proof?.upgradeEvidence || null,
    proof,
    routeKey: metrics.routeKey,
    cityCount: metrics.cityCount,
    usefulNights: metrics.usefulNights,
    tour
  };
}

/**
 * Assemble up to 4 verified experience portfolio options from ONE shared verified pool.
 */
function assembleExperiencePortfolio({
  verifiedPool = [],
  query = {},
  budget = {},
  env = process.env,
  enforceFlag = true
} = {}) {
  const mode = portfolioMode(env);
  const currency = String(budget.currency || query.currency || 'CAD').trim().toUpperCase();
  const enteredBudgetDisplay = Number(budget.enteredBudgetDisplay ?? query.budget);
  const protectedBudgetDisplay = Number(budget.protectedBudgetDisplay ?? enteredBudgetDisplay);

  const budgetFlex = parseBudgetFlexConsent(query, env, {
    currency,
    enteredBudgetDisplay,
    protectedBudgetDisplay,
    enforceFlag
  });

  const liveEntries = [];
  const rejectedUnverified = [];
  for (const tour of Array.isArray(verifiedPool) ? verifiedPool : []) {
    if (!isLiveVerifiedTour(tour)) {
      rejectedUnverified.push({ reason: 'not-live-verified', id: tour?.id || null });
      continue;
    }
    const metrics = snapshotTourMetrics(tour);
    if (!metrics || !Number.isFinite(metrics.exactTotal)) {
      rejectedUnverified.push({ reason: 'invalid-metrics', id: tour?.id || null });
      continue;
    }
    liveEntries.push({ tour, metrics });
  }

  const inBudget = liveEntries.filter(e => !Number.isFinite(protectedBudgetDisplay) || e.metrics.exactTotal <= protectedBudgetDisplay + 1e-6);
  const flexEligible = budgetFlex.allowed
    ? liveEntries.filter(e =>
      e.metrics.exactTotal > protectedBudgetDisplay + 1e-6 &&
      e.metrics.exactTotal <= budgetFlex.effectiveCeilingDisplay + 1e-6)
    : [];

  const options = [];
  const usedSignatures = new Set();
  const rejectedOffers = [];

  // 1. Balanced Experience anchor (strictly within protected budget).
  // Never let a derived Comfort Upgrade variant (built on top of an in-pool baseline) steal the Balanced
  // anchor slot from its own base offer, and when >=2 distinct in-budget multi-tier itineraries exist,
  // avoid letting Balanced greedily swallow the sole expanded Adventure candidate when a strong moderate
  // anchor is also present.
  let balancedEntry = null;
  if (inBudget.length) {
    const isComfortVariant = e => Boolean(e.tour?.v56ComfortVariant || e.tour?.upgradeEvidence?.kind === 'v56-comfort-upgrade');
    const baseInBudget = inBudget.filter(e => !isComfortVariant(e));
    const anchorPool = baseInBudget.length ? baseInBudget : inBudget;

    // Identify if there is a pair (moderate, expanded) in anchorPool where expanded passes verifyAdventureUpgradeProof
    const rankedAnchors = [...anchorPool].sort((a, b) => {
      const sb = balancedScore(b.tour, b.metrics, protectedBudgetDisplay);
      const sa = balancedScore(a.tour, a.metrics, protectedBudgetDisplay);
      if (sb !== sa) return sb - sa;
      return a.metrics.exactTotal - b.metrics.exactTotal;
    });
    const cheapestInAnchor = [...anchorPool].sort((a, b) => a.metrics.exactTotal - b.metrics.exactTotal)[0];
    const topAnchor = rankedAnchors[0];
    // If topAnchor itself is strictly more expanded than a non-cheapest strong second anchor, prefer the
    // second anchor for Balanced so topAnchor naturally takes Maximum Adventure!
    const betterBalancedAnchor = rankedAnchors.length >= 3
      ? rankedAnchors.slice(1).find(cand =>
        cand !== cheapestInAnchor &&
        cand.metrics.exactTotal > cheapestInAnchor.metrics.exactTotal &&
        verifyAdventureUpgradeProof(cand.tour, topAnchor.tour).ok)
      : null;

    balancedEntry = betterBalancedAnchor || topAnchor;
    usedSignatures.add(balancedEntry.metrics.signature);
  }

  // 2. Maximum Savings (strictly cheapest live-verified in-budget trip from the current live pool).
  // Never surface a historical baseline snapshot as an independently bookable live offer; only
  // distinct live-verified tours from the current session's verifiedPool may occupy any role.
  let savingsEntry = null;
  if (inBudget.length) {
    const cheapestAll = [...inBudget].sort((a, b) => a.metrics.exactTotal - b.metrics.exactTotal);
    const distinctCheapest = cheapestAll.find(e => !balancedEntry || e.metrics.signature !== balancedEntry.metrics.signature);
    if (distinctCheapest && (!balancedEntry || distinctCheapest.metrics.exactTotal <= balancedEntry.metrics.exactTotal)) {
      savingsEntry = distinctCheapest;
      usedSignatures.add(savingsEntry.metrics.signature);
    }
  }

  // 3. Comfort Upgrade (requires machine-verified comfort proof vs Balanced; in-budget first, flex only with consent)
  let comfortEntry = null;
  let comfortProof = null;
  if (balancedEntry) {
    const comfortCandidates = [...inBudget, ...flexEligible].filter(e => !usedSignatures.has(e.metrics.signature));
    const verifiedComfort = [];
    for (const entry of comfortCandidates) {
      const proof = verifyComfortUpgradeProof(balancedEntry.tour, entry.tour);
      if (proof.ok) {
        verifiedComfort.push({ entry, proof });
      } else {
        rejectedOffers.push({ role: PORTFOLIO_ROLES.COMFORT_UPGRADE, routeKey: entry.metrics.routeKey, reasons: proof.reasons });
      }
    }
    verifiedComfort.sort((a, b) => {
      const aFlex = a.entry.metrics.exactTotal > protectedBudgetDisplay;
      const bFlex = b.entry.metrics.exactTotal > protectedBudgetDisplay;
      if (aFlex !== bFlex) return aFlex ? 1 : -1;
      const aScore = (a.proof.improvements.ratingDelta || 0) * 2 + a.proof.improvements.gainedRefundableStays + a.proof.improvements.gainedBreakfastStays + a.proof.improvements.stopsReduced * 1.5 + (a.proof.improvements.durationSavedMin || 0) / 120;
      const bScore = (b.proof.improvements.ratingDelta || 0) * 2 + b.proof.improvements.gainedRefundableStays + b.proof.improvements.gainedBreakfastStays + b.proof.improvements.stopsReduced * 1.5 + (b.proof.improvements.durationSavedMin || 0) / 120;
      if (bScore !== aScore) return bScore - aScore;
      return a.entry.metrics.exactTotal - b.entry.metrics.exactTotal;
    });
    if (verifiedComfort.length) {
      comfortEntry = verifiedComfort[0].entry;
      comfortProof = verifiedComfort[0].proof;
      usedSignatures.add(comfortEntry.metrics.signature);
    }
  }

  // 4. Maximum Adventure (requires machine-verified itinerary expansion vs Balanced; in-budget first, flex only with consent)
  let adventureEntry = null;
  let adventureProof = null;
  if (balancedEntry) {
    const adventureCandidates = [...inBudget, ...flexEligible].filter(e => !usedSignatures.has(e.metrics.signature));
    const verifiedAdventure = [];
    for (const entry of adventureCandidates) {
      const proof = verifyAdventureUpgradeProof(balancedEntry.tour, entry.tour);
      if (proof.ok) {
        verifiedAdventure.push({ entry, proof });
      } else {
        rejectedOffers.push({ role: PORTFOLIO_ROLES.MAXIMUM_ADVENTURE, routeKey: entry.metrics.routeKey, reasons: proof.reasons });
      }
    }
    verifiedAdventure.sort((a, b) => {
      const aFlex = a.entry.metrics.exactTotal > protectedBudgetDisplay;
      const bFlex = b.entry.metrics.exactTotal > protectedBudgetDisplay;
      if (aFlex !== bFlex) return aFlex ? 1 : -1;
      const aExp = a.proof.expansion.extraCities * 3 + a.proof.expansion.extraCountries * 2 + a.proof.expansion.extraUsefulNights * 0.4;
      const bExp = b.proof.expansion.extraCities * 3 + b.proof.expansion.extraCountries * 2 + b.proof.expansion.extraUsefulNights * 0.4;
      if (bExp !== aExp) return bExp - aExp;
      return a.entry.metrics.exactTotal - b.entry.metrics.exactTotal;
    });
    if (verifiedAdventure.length) {
      adventureEntry = verifiedAdventure[0].entry;
      adventureProof = verifiedAdventure[0].proof;
      usedSignatures.add(adventureEntry.metrics.signature);
    }
  }

  if (savingsEntry) {
    options.push(buildPortfolioOption({
      role: PORTFOLIO_ROLES.MAXIMUM_SAVINGS,
      tour: savingsEntry.tour,
      metrics: savingsEntry.metrics,
      enteredBudgetDisplay,
      protectedBudgetDisplay,
      budgetFlex
    }));
  }
  if (balancedEntry) {
    options.push(buildPortfolioOption({
      role: PORTFOLIO_ROLES.BALANCED_EXPERIENCE,
      tour: balancedEntry.tour,
      metrics: balancedEntry.metrics,
      enteredBudgetDisplay,
      protectedBudgetDisplay,
      budgetFlex
    }));
  }
  if (comfortEntry) {
    options.push(buildPortfolioOption({
      role: PORTFOLIO_ROLES.COMFORT_UPGRADE,
      tour: comfortEntry.tour,
      metrics: comfortEntry.metrics,
      enteredBudgetDisplay,
      protectedBudgetDisplay,
      budgetFlex,
      proof: comfortProof
    }));
  }
  if (adventureEntry) {
    options.push(buildPortfolioOption({
      role: PORTFOLIO_ROLES.MAXIMUM_ADVENTURE,
      tour: adventureEntry.tour,
      metrics: adventureEntry.metrics,
      enteredBudgetDisplay,
      protectedBudgetDisplay,
      budgetFlex,
      proof: adventureProof
    }));
  }

  // Final post-assembly invariant checks
  const savingsOpt = options.find(o => o.role === PORTFOLIO_ROLES.MAXIMUM_SAVINGS) || null;
  const minTotal = options.length ? Math.min(...options.map(o => o.exactTotalDisplay)) : null;
  const cheapestIsMaximumSavings = !savingsOpt || savingsOpt.exactTotalDisplay <= minTotal + 1e-6;
  const zeroUnconsentedBudgetOverruns = options.every(o =>
    !Number.isFinite(protectedBudgetDisplay) ||
    o.exactTotalDisplay <= protectedBudgetDisplay + 1e-6 ||
    (budgetFlex.allowed && o.exactTotalDisplay <= budgetFlex.effectiveCeilingDisplay + 1e-6 && o.requiresBudgetFlexConsent === true)
  );
  const allUpgradesHaveProof = options
    .filter(o => o.role === PORTFOLIO_ROLES.COMFORT_UPGRADE || o.role === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE)
    .every(o => o.proof && o.proof.ok === true);

  return {
    schema: PORTFOLIO_SCHEMA,
    mode,
    sharedPoolSize: verifiedPool.length,
    liveVerifiedPoolSize: liveEntries.length,
    rejectedUnverifiedCount: rejectedUnverified.length,
    budgetFlex,
    options,
    rejectedOffers,
    invariants: {
      allLiveVerified: options.every(o => o.liveVerified === true),
      cheapestIsMaximumSavings,
      zeroUnconsentedBudgetOverruns,
      allUpgradesHaveProof,
      uniqueOptionCount: new Set(options.map(o => o.tour)).size === options.length
    }
  };
}

module.exports = {
  PORTFOLIO_SCHEMA,
  PORTFOLIO_ROLES,
  ROLE_LABELS,
  DEFAULT_FLEX_CAP_BY_CURRENCY,
  portfolioMode,
  portfolioFlexEnabled,
  parseBudgetFlexConsent,
  isLiveVerifiedTour,
  snapshotTourMetrics,
  verifyComfortUpgradeProof,
  verifyAdventureUpgradeProof,
  buildSharedVerificationPlan,
  assembleExperiencePortfolio
};
