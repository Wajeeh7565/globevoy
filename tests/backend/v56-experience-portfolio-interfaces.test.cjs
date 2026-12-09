'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PORTFOLIO_ROLES,
  portfolioMode,
  portfolioFlexEnabled,
  parseBudgetFlexConsent,
  verifyComfortUpgradeProof,
  verifyAdventureUpgradeProof,
  buildSharedVerificationPlan,
  assembleExperiencePortfolio
} = require('../../backend/services/domain/portfolio/experience-portfolio-contract');
const {
  CATALOGUE_SCHEMA,
  gatewayDiscoveryMode,
  createDestinationCatalogueAdapter,
  classifyGroup1Gateways,
  discoverGroup2Destinations
} = require('../../backend/services/domain/schedules/gateway-connectivity-interface');
const { deriveRouteStats, validateDerivedDataset, indexStats } = require('../../backend/services/domain/schedules/schedule-intelligence');
const unifiedRegistry = require('../../backend/data/unified-city-registry-1000-668b.json');
const destinationMeta = require('../../backend/data/destination-meta');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { applyTravellerPricingToTour } = require('../../backend/services/domain/pricing/traveller-pricing');
const h = require('./v54-shuffle-harness.cjs');

function makeLiveTour({
  id,
  exactTotal,
  currency = 'CAD',
  stops,
  legs,
  experienceScore = 0.78,
  verified = true,
  originalVerifiedBaseline = null,
  upgradeEvidence = null
}) {
  return {
    id,
    verified,
    liveVerified: verified,
    flightsVerified: verified,
    hotelsVerified: verified,
    experienceScore,
    displayBudget: { exactTotal, currency },
    estimatedTotalUsd: Math.round((exactTotal / 1.38) * 100) / 100,
    stops: stops.map(s => ({
      cityId: s.cityId,
      city: s.city || s.cityId,
      country: s.country || 'PT',
      nights: s.nights ?? 4,
      usefulNights: s.usefulNights ?? s.nights ?? 4,
      themes: s.themes || ['culture'],
      hotel: {
        name: s.hotelName || `${s.cityId} Hotel`,
        verified,
        rating: s.rating ?? 7.8,
        liveRate: {
          verified,
          checkin: s.checkin || '2027-05-11',
          checkout: s.checkout || '2027-05-15',
          rating: s.rating ?? 7.8,
          refundableTag: s.refundable === true ? 'RFN' : 'NRFN',
          boardName: s.boardName || 'Room Only',
          totalUsd: s.hotelUsd ?? 400
        }
      }
    })),
    legs: legs.map(l => ({
      from: { airportCode: l.from },
      to: { airportCode: l.to },
      departureDate: l.departureDate || '2027-05-10',
      stops: l.stops ?? 0,
      verified,
      cheapestOneWay: { live: verified, durationMinutes: l.durationMin ?? 420, priceUsd: l.priceUsd ?? 350 }
    })),
    ...(originalVerifiedBaseline ? { originalVerifiedBaseline } : {}),
    ...(upgradeEvidence ? { upgradeEvidence } : {})
  };
}

function makeDerivedScheduleFixture() {
  const days = ['2027-05-10', '2027-05-11', '2027-05-12', '2027-05-13', '2027-05-14', '2027-05-15', '2027-05-16'];
  const windows = [];
  for (const airport of ['YYZ', 'LIS', 'MAD']) {
    for (const localDate of days) windows.push({ airport, localDate, status: 'ok' });
  }
  const operations = [];
  for (const d of days) {
    const nextDay = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    operations.push(
      { from: 'YYZ', to: 'LIS', departureLocal: `${d}T21:15`, arrivalLocal: `${nextDay}T09:15`, durationMin: 420, operator: 'TP', operatorResolved: true },
      { from: 'YYZ', to: 'LIS', departureLocal: `${d}T22:00`, arrivalLocal: `${nextDay}T10:05`, durationMin: 425, operator: 'AC', operatorResolved: true }
    );
    operations.push(
      { from: 'LIS', to: 'MAD', departureLocal: `${d}T09:30`, arrivalLocal: `${d}T11:50`, durationMin: 80, operator: 'IB', operatorResolved: true },
      { from: 'LIS', to: 'MAD', departureLocal: `${d}T15:00`, arrivalLocal: `${d}T17:20`, durationMin: 80, operator: 'TP', operatorResolved: true }
    );
    operations.push(
      { from: 'LIS', to: 'BCN', departureLocal: `${d}T11:10`, arrivalLocal: `${d}T14:00`, durationMin: 110, operator: 'VY', operatorResolved: true }
    );
    operations.push(
      { from: 'MAD', to: 'YYZ', departureLocal: `${d}T12:30`, arrivalLocal: `${d}T15:05`, durationMin: 515, operator: 'AC', operatorResolved: true }
    );
  }
  return deriveRouteStats({
    operations,
    windows,
    provenance: { provider: 'aerodatabox', collectedFrom: days[0], collectedTo: days[6], observedAt: '2026-12-09T06:00:00Z' },
    derivedAt: '2026-12-09T06:05:00Z',
    expiryDays: 90
  });
}

test('V56 feature flags default strictly off', () => {
  assert.equal(portfolioMode({}), 'off');
  assert.equal(portfolioFlexEnabled({}), false);
  assert.equal(gatewayDiscoveryMode({}), 'off');
});

test('parseBudgetFlexConsent is strictly fail-closed without flag and explicit customer opt-in', () => {
  const noFlag = parseBudgetFlexConsent(
    { budget: 2500, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    {}
  );
  assert.equal(noFlag.allowed, false);
  assert.equal(noFlag.maxExtraDisplay, 0);
  assert.equal(noFlag.reason, 'flex-flag-disabled');

  const noOptIn = parseBudgetFlexConsent(
    { budget: 2500, currency: 'CAD', budgetFlexOptIn: false, budgetFlexAmount: 200 },
    { EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  );
  assert.equal(noOptIn.allowed, false);
  assert.equal(noOptIn.maxExtraDisplay, 0);
  assert.equal(noOptIn.reason, 'no-explicit-customer-opt-in');

  const smallBudget = parseBudgetFlexConsent(
    { budget: 1000, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    { EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  );
  assert.equal(smallBudget.allowed, true);
  assert.equal(smallBudget.maxExtraDisplay, 150);
  assert.equal(smallBudget.effectiveCeilingDisplay, 1150);

  const standardBudget = parseBudgetFlexConsent(
    { budget: 2500, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    { EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  );
  assert.equal(standardBudget.allowed, true);
  assert.equal(standardBudget.maxExtraDisplay, 200);
  assert.equal(standardBudget.effectiveCeilingDisplay, 2700);
});

test('assembleExperiencePortfolio builds all 4 roles from one shared pool with strict invariants and explicit flex consent', () => {
  const savings = makeLiveTour({
    id: 'savings-lis-opo',
    exactTotal: 1950,
    experienceScore: 0.74,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 7.7, themes: ['history', 'coast'] },
      { cityId: 'OPO', country: 'PT', nights: 3, rating: 7.8, themes: ['architecture'] }
    ],
    legs: [
      { from: 'YYZ', to: 'LIS', stops: 0, durationMin: 420 },
      { from: 'OPO', to: 'YYZ', stops: 1, durationMin: 560 }
    ]
  });
  const balanced = makeLiveTour({
    id: 'balanced-lis-mad',
    exactTotal: 2420,
    experienceScore: 0.86,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 8.0, refundable: false, boardName: 'Room Only', themes: ['history', 'coast'] },
      { cityId: 'MAD', country: 'ES', nights: 4, rating: 8.1, refundable: false, boardName: 'Room Only', themes: ['architecture', 'culture'] }
    ],
    legs: [
      { from: 'YYZ', to: 'LIS', stops: 1, durationMin: 540 },
      { from: 'LIS', to: 'MAD', stops: 0, durationMin: 80 },
      { from: 'MAD', to: 'YYZ', stops: 1, durationMin: 600 }
    ]
  });
  const comfortFlex = makeLiveTour({
    id: 'comfort-lis-mad',
    exactTotal: 2590,
    experienceScore: 0.89,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 8.9, refundable: true, boardName: 'Bed and Breakfast', themes: ['history', 'coast'] },
      { cityId: 'MAD', country: 'ES', nights: 4, rating: 8.8, refundable: true, boardName: 'Bed and Breakfast', themes: ['architecture', 'culture'] }
    ],
    legs: [
      { from: 'YYZ', to: 'LIS', stops: 0, durationMin: 420 },
      { from: 'LIS', to: 'MAD', stops: 0, durationMin: 80 },
      { from: 'MAD', to: 'YYZ', stops: 0, durationMin: 500 }
    ]
  });
  const adventureFlex = makeLiveTour({
    id: 'adventure-lis-mad-bcn',
    exactTotal: 2680,
    experienceScore: 0.93,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 8.0, themes: ['history', 'coast'] },
      { cityId: 'MAD', country: 'ES', nights: 3, rating: 8.0, themes: ['architecture'] },
      { cityId: 'BCN', country: 'ES', nights: 3, rating: 8.2, themes: ['art', 'beach'] }
    ],
    legs: [
      { from: 'YYZ', to: 'LIS', stops: 0, durationMin: 420 },
      { from: 'LIS', to: 'MAD', stops: 0, durationMin: 80 },
      { from: 'MAD', to: 'BCN', stops: 0, durationMin: 75 },
      { from: 'BCN', to: 'YYZ', stops: 0, durationMin: 510 }
    ]
  });
  const unverifiedBait = makeLiveTour({
    id: 'unverified-cheap',
    exactTotal: 900,
    verified: false,
    stops: [{ cityId: 'FLL', country: 'US', nights: 3 }],
    legs: [{ from: 'YYZ', to: 'FLL' }, { from: 'FLL', to: 'YYZ' }]
  });

  // Never surface a bare baseline snapshot as an independently bookable live offer
  const baselineSnapshot = {
    isBaselineSnapshot: true,
    exactTotal: 1750,
    currency: 'CAD',
    stops: [{ cityId: 'LIS', hotelName: 'Old Snapshot Hotel', rating: 7.5 }],
    flights: { legs: 2, totalStops: 0, totalDurationMin: 840 }
  };

  const defaultRes = assembleExperiencePortfolio({
    verifiedPool: [savings, balanced, comfortFlex, adventureFlex, unverifiedBait, baselineSnapshot],
    query: { budget: 2500, currency: 'CAD', budgetFlexOptIn: false },
    budget: { enteredBudgetDisplay: 2500, protectedBudgetDisplay: 2500, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  });
  assert.equal(defaultRes.rejectedUnverifiedCount, 2);
  assert.equal(defaultRes.invariants.zeroUnconsentedBudgetOverruns, true);
  assert.equal(defaultRes.invariants.cheapestIsMaximumSavings, true);
  assert.equal(defaultRes.options.every(o => o.exactTotalDisplay <= 2500), true);
  assert.deepEqual(defaultRes.options.map(o => o.role), [PORTFOLIO_ROLES.MAXIMUM_SAVINGS, PORTFOLIO_ROLES.BALANCED_EXPERIENCE]);

  const flexRes = assembleExperiencePortfolio({
    verifiedPool: [savings, balanced, comfortFlex, adventureFlex, unverifiedBait, baselineSnapshot],
    query: { budget: 2500, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    budget: { enteredBudgetDisplay: 2500, protectedBudgetDisplay: 2500, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  });
  assert.deepEqual(flexRes.options.map(o => o.role), [
    PORTFOLIO_ROLES.MAXIMUM_SAVINGS,
    PORTFOLIO_ROLES.BALANCED_EXPERIENCE,
    PORTFOLIO_ROLES.COMFORT_UPGRADE,
    PORTFOLIO_ROLES.MAXIMUM_ADVENTURE
  ]);
  assert.equal(flexRes.invariants.allLiveVerified, true);
  assert.equal(flexRes.invariants.cheapestIsMaximumSavings, true);
  assert.equal(flexRes.invariants.zeroUnconsentedBudgetOverruns, true);
  assert.equal(flexRes.invariants.allUpgradesHaveProof, true);

  const comfortOpt = flexRes.options.find(o => o.role === PORTFOLIO_ROLES.COMFORT_UPGRADE);
  assert.equal(comfortOpt.requiresBudgetFlexConsent, true);
  assert.equal(comfortOpt.aboveEnteredBudgetDisplay, 90);
  assert.ok(comfortOpt.originalVerifiedBaseline);
  assert.ok(comfortOpt.upgradeEvidence);
  assert.equal(comfortOpt.proof.improvements.gainedRefundableStays, 2);
  assert.equal(comfortOpt.proof.improvements.gainedBreakfastStays, 2);
  assert.equal(comfortOpt.proof.improvements.stopsReduced, 2);

  const advOpt = flexRes.options.find(o => o.role === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
  assert.equal(advOpt.requiresBudgetFlexConsent, true);
  assert.equal(advOpt.aboveEnteredBudgetDisplay, 180);
  assert.equal(advOpt.proof.expansion.extraCities, 1);
  assert.deepEqual(advOpt.proof.expansion.newCityIds, ['BCN']);
});

test('verifyComfortUpgradeProof rejects price-only upgrades with zero measurable comfort gain', () => {
  const base = makeLiveTour({
    id: 'base',
    exactTotal: 2200,
    stops: [{ cityId: 'LIS', nights: 5, rating: 8.1, refundable: false, boardName: 'Room Only' }],
    legs: [{ from: 'YYZ', to: 'LIS', stops: 0, durationMin: 420 }, { from: 'LIS', to: 'YYZ', stops: 0, durationMin: 450 }]
  });
  const priceOnly = makeLiveTour({
    id: 'price-only',
    exactTotal: 2450,
    stops: [{ cityId: 'LIS', nights: 5, rating: 8.2, refundable: false, boardName: 'Room Only' }],
    legs: [{ from: 'YYZ', to: 'LIS', stops: 0, durationMin: 410 }, { from: 'LIS', to: 'YYZ', stops: 0, durationMin: 450 }]
  });
  const proof = verifyComfortUpgradeProof(base, priceOnly);
  assert.equal(proof.ok, false);
  assert.ok(proof.reasons.includes('no-measurable-comfort-improvement'));

  const badAdv = verifyAdventureUpgradeProof(base, priceOnly);
  assert.equal(badAdv.ok, false);
});

test('buildSharedVerificationPlan prioritizes shared outbound legs in one unified pool', () => {
  const plan = buildSharedVerificationPlan({
    protectedBudgetDisplay: 2500,
    budgetFlex: { allowed: true, maxExtraDisplay: 200 },
    candidateArchive: [
      { id: 'c1', cityIds: ['LIS', 'MAD'], estimatedTotalDisplay: 2400, experienceScore: 0.85, legs: [{ from: { airportCode: 'YYZ' }, to: { airportCode: 'LIS' }, departureDate: '2027-05-10' }] },
      { id: 'c2', cityIds: ['LIS', 'OPO'], estimatedTotalDisplay: 1950, experienceScore: 0.78, legs: [{ from: { airportCode: 'YYZ' }, to: { airportCode: 'LIS' }, departureDate: '2027-05-10' }] },
      { id: 'c3', cityIds: ['LIS', 'MAD', 'BCN'], estimatedTotalDisplay: 2650, experienceScore: 0.92, legs: [{ from: { airportCode: 'YYZ' }, to: { airportCode: 'LIS' }, departureDate: '2027-05-10' }] },
      { id: 'c4', cityIds: ['FCO'], estimatedTotalDisplay: 2300, experienceScore: 0.80, legs: [{ from: { airportCode: 'YYZ' }, to: { airportCode: 'FCO' }, departureDate: '2027-05-12' }] }
    ]
  });
  assert.equal(plan.sharedPool, true);
  assert.equal(plan.uniqueOutboundKeys, 2);
  assert.equal(plan.estimatedLegReuseCount, 2);
  assert.equal(plan.queue[0].sharedOutboundKey, 'YYZ>LIS:2027-05-10');
});

test('destination catalogue adapter consumes unified 1,000-city registry plus optional enrichment and 500-city schema', () => {
  // 1. Unified 1,000-city registry (not limited to legacy 250-city destination-meta.js)
  const unifiedAdapter = createDestinationCatalogueAdapter(unifiedRegistry, { enrichmentSource: destinationMeta });
  assert.equal(unifiedAdapter.size, 1000);
  // Airports present in unified 1,000-city registry even if absent from legacy 250-city destination-meta.js
  const lis = unifiedAdapter.getByAirport('LIS');
  assert.equal(lis.city, 'Lisbon');
  assert.equal(lis.countryCode, 'PT');
  assert.equal(lis.minStayNights, 3);
  assert.ok(lis.themes.includes('coast'), 'enrichmentSource attaches themes without restricting registry size');
  const fnc = unifiedAdapter.getByAirport('FNC');
  assert.ok(fnc && fnc.city, 'resolves Funchal (FNC) from unified 1,000-city registry');
  const yyt = unifiedAdapter.getByAirport('YYT');
  assert.ok(yyt && yyt.city, 'resolves St. John\'s (YYT) from unified 1,000-city registry');

  // 2. Pluggable compatibility with upcoming research-curated 500-city catalogue format (without inventing contents)
  const ds = makeDerivedScheduleFixture();
  const val = validateDerivedDataset(ds, { now: Date.parse('2026-12-09T06:10:00Z'), requirePeriodStats: true });
  assert.equal(val.ok, true);
  const idx = indexStats(ds);

  const research500Mock = createDestinationCatalogueAdapter({
    schema: CATALOGUE_SCHEMA,
    version: 'contract-fixture',
    cities: [
      { cityId: 'toronto-ca', airportCodes: ['YYZ'], city: 'Toronto', country: 'Canada', countryCode: 'CA', lat: 43.68, lng: -79.63, themes: ['urban'] },
      {
        cityId: 'lisbon-pt', airportCodes: ['LIS'], city: 'Lisbon', country: 'Portugal', countryCode: 'PT', lat: 38.77, lng: -9.13,
        themes: ['history', 'architecture', 'coast'], seasonalScores: { '05': 0.95, '01': 0.65 },
        groundLinks: [{ toCityId: 'porto-pt', toAirport: 'OPO', mode: 'rail', durationMin: 185, dailyFrequency: 12 }]
      },
      { cityId: 'porto-pt', airportCodes: ['OPO'], city: 'Porto', country: 'Portugal', countryCode: 'PT', lat: 41.24, lng: -8.68, themes: ['history', 'architecture', 'wine'], seasonalScores: { '05': 0.90 } },
      { cityId: 'madrid-es', airportCodes: ['MAD'], city: 'Madrid', country: 'Spain', countryCode: 'ES', lat: 40.49, lng: -3.57, themes: ['history', 'architecture', 'culture'], seasonalScores: { '05': 0.92 } },
      { cityId: 'barcelona-es', airportCodes: ['BCN'], city: 'Barcelona', country: 'Spain', countryCode: 'ES', lat: 41.30, lng: 2.08, themes: ['architecture', 'coast', 'art'], seasonalScores: { '05': 0.94 } }
    ]
  });
  const g1May = classifyGroup1Gateways({ originCode: 'YYZ', travelMonth: '2027-05', scheduleIndex: idx, catalogueAdapter: research500Mock, now: Date.parse('2026-12-09T06:10:00Z') });
  assert.equal(g1May.evidenceStatus, 'date-matched');
  assert.equal(g1May.impliesLowPrice, false);
  assert.equal(g1May.gateways[0].gatewayCode, 'LIS');
  assert.equal(g1May.gateways[0].onwardDirectCount, 2);
  assert.equal(g1May.gateways[0].onwardGroundCount, 1);

  const g1Jun = classifyGroup1Gateways({ originCode: 'YYZ', travelMonth: '2027-06', scheduleIndex: idx, catalogueAdapter: research500Mock, now: Date.parse('2026-12-09T06:10:00Z') });
  assert.equal(g1Jun.evidenceStatus, 'unknown');
  assert.equal(g1Jun.gateways.length, 0);

  const g2May = discoverGroup2Destinations({ gatewayCode: 'LIS', originCode: 'YYZ', travelMonth: '2027-05', interests: ['history', 'architecture'], scheduleIndex: idx, catalogueAdapter: research500Mock, now: Date.parse('2026-12-09T06:10:00Z') });
  assert.equal(g2May.scheduleEvidenceStatus, 'date-matched');
  assert.ok(g2May.destinations.map(d => d.destinationCode).includes('OPO'));
  assert.ok(g2May.destinations.map(d => d.destinationCode).includes('MAD'));
});

test('V56.1 serving-path integration: shared pool builds 4 verified options with zero extra sends for Comfort Upgrade, preserves disabled/shadow parity, and enforces consent + limited-inventory honesty', async () => {
  const realSearch = optimizer.search;
  try {
    // Prepare a deterministic 3-candidate pool (1 cheap single, 1 balanced 2-city, 1 adventure 3-city or longer 2-city)
    // where live hotel rates also include a higher-rated breakfast/refundable hotel in the same cached response.
    const installPool = ({ includeThird = true, adventureExceedsByFlex = false } = {}) => {
      optimizer.search = async (q, o) => {
        const base = await realSearch(q, o);
        const allTours = [...(base.pool || []), ...(base.singleCityBackups || [])];
        const singles = allTours.filter(t => (t.stops || []).length === 1);
        const multis = allTours.filter(t => (t.stops || []).length >= 2);
        assert.ok(singles.length >= 1 && multis.length >= 2);

        const cSavings = structuredClone(singles[0]);
        cSavings.selectionSource = 'planner-v2';
        cSavings.plannerV2 = { v2Rank: 1, rankingScore: 1.05 };
        cSavings._v56Tag = 'savings';

        const cBalanced = structuredClone(multis[0]);
        cBalanced.selectionSource = 'planner-v2';
        cBalanced.plannerV2 = { v2Rank: 2, rankingScore: 1.25 };
        cBalanced._v56Tag = 'balanced';

        const cAdventure = structuredClone(multis[1]);
        cAdventure.selectionSource = 'fare-map-beam';
        cAdventure.poolRank = 1;
        cAdventure.poolScore = 1.28;
        cAdventure._v56Tag = adventureExceedsByFlex ? 'adventure-flex' : 'adventure';
        // Shift return leg +3 days so live-recalculated useful nights are genuinely +3 nights longer than Balanced
        const shiftIso = (iso, d) => new Date(Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
        const lastLegIdx = cAdventure.legs.length - 1;
        cAdventure.legs[lastLegIdx] = { ...cAdventure.legs[lastLegIdx], departureDate: shiftIso(cAdventure.legs[lastLegIdx].departureDate, 3) };
        const lastStopIdx = cAdventure.stops.length - 1;
        cAdventure.stops[lastStopIdx] = {
          ...cAdventure.stops[lastStopIdx],
          departureDate: cAdventure.legs[lastLegIdx].departureDate,
          nights: (Number(cAdventure.stops[lastStopIdx].nights) || 4) + 3
        };
        cAdventure.totalNights = cAdventure.stops.reduce((s, st) => s + (Number(st.nights) || 0), 0);

        const pool = includeThird ? [cBalanced, cSavings, cAdventure] : [cBalanced, cSavings];
        return { ...base, plannerV2Served: true, pool, tours: pool, singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
      };
    };

    const makeProviders = ({ comfortAvailable = true, adventureExceedsByFlex = false } = {}) => {
      let ignavSends = 0;
      let nuiteeSends = 0;
      const keyOf = t => (t.stops || []).map(s => String(s.cityId || '').toLowerCase()).join('>');
      const flights = async (tour, q) => {
        const isSingle = (tour.stops || []).length === 1;
        const isAdv = (Number(tour.totalNights) || 0) >= 9 || tour._v56Tag === 'adventure-flex' || tour._v56Tag === 'adventure';
        const perLeg = isSingle ? 250 : isAdv ? (adventureExceedsByFlex ? 520 : 350) : 310;
        ignavSends += (tour.legs || []).length;
        return h.quoteFlights(tour, q, perLeg);
      };
      const hotels = async (tour, q, opts = {}) => {
        const isCacheOnly = opts.cacheOnly === true;
        if (!isCacheOnly) nuiteeSends += (tour.stops || []).length;
        const observedAt = new Date().toISOString();
        const isSingle = (tour.stops || []).length === 1;
        const isAdv = (tour.stops || []).reduce((s, st) => s + (Number(st.nights) || 0), 0) >= 9;
        const upgradeRequested = Boolean(opts.upgradePolicy && comfortAvailable);
        const basePerStop = isSingle ? 220 : isAdv ? (adventureExceedsByFlex ? 440 : 290) : 260;
        const perStop = upgradeRequested ? basePerStop + 130 : basePerStop;
        const stops = (tour.stops || []).map(stop => ({
          ...stop,
          hotel: {
            ...stop.hotel,
            name: upgradeRequested ? 'Comfort Boutique Hotel' : 'Standard Private Hotel',
            provider: 'nuitee',
            livePriceVerified: true,
            rating: upgradeRequested ? 9.0 : 7.8,
            estimatedStayUsd: perStop * 0.735,
            totalStayUsd: perStop * 0.735,
            ...(upgradeRequested ? { budgetUpgrade: { fromHotelId: 'std-1', fromRating: 7.8, extraUsd: Math.round(130 * 0.735), role: 'best-balance', ratingGain: 1.2 } } : {}),
            nuiteeLiveRate: {
              sourceType: 'LIVE',
              privateRoom: true,
              amount: perStop,
              currency: 'CAD',
              totalUsd: perStop * 0.735,
              rating: upgradeRequested ? 9.0 : 7.8,
              refundableTag: upgradeRequested ? 'RFN' : 'NRFN',
              boardName: upgradeRequested ? 'Bed and Breakfast' : 'Room Only',
              observedAt,
              checkin: stop.arrivalDate,
              checkout: stop.departureDate,
              payAtHotelAmount: 0
            }
          }
        }));
        return { tour: applyTravellerPricingToTour({ ...tour, stops }, q), summary: { applied: true } };
      };
      return { flights, hotels, counts: () => ({ ignavSends, nuiteeSends, total: ignavSends + nuiteeSends }), keyOf };
    };

    // A. Disabled baseline (EXPERIENCE_PORTFOLIO_V56=off): exact existing 3-option V55 behavior
    installPool({ includeThird: true });
    const pOff = makeProviders();
    const resOff = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20' },
      flights: pOff.flights,
      hotels: pOff.hotels
    });
    assert.equal(resOff.result.tours.length, 3);
    assert.equal(resOff.result.diagnostics.experiencePortfolio, undefined);
    assert.deepEqual(resOff.result.tours.map(t => t.tourRole), ['best-balance', 'lowest-cost', 'most-memorable']);

    // B. Shadow mode: displayed tours unchanged from 3-option baseline, shadow diagnostics recorded
    const pShadow = makeProviders();
    const resShadow = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'shadow' },
      flights: pShadow.flights,
      hotels: pShadow.hotels
    });
    assert.equal(resShadow.result.tours.length, 3);
    assert.deepEqual(resShadow.result.tours.map(t => t.tourRole), ['best-balance', 'lowest-cost', 'most-memorable']);
    assert.equal(resShadow.result.diagnostics.experiencePortfolio.mode, 'shadow');
    assert.equal(resShadow.result.diagnostics.experiencePortfolio.optionCount, 4);
    assert.equal(resShadow.result.diagnostics.experiencePortfolio.zeroExtraSendComfortBuilt, true);
    assert.deepEqual(pShadow.counts(), pOff.counts(), 'Shadow mode + cache-only Comfort Upgrade incurs ZERO extra provider sends');

    // C. On mode (In-Budget): 4 distinct live-verified options from ONE shared pool, ZERO extra sends for Comfort Upgrade
    const pOn = makeProviders();
    const resOn = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on' },
      flights: pOn.flights,
      hotels: pOn.hotels
    });
    assert.equal(resOn.result.tours.length, 4);
    assert.deepEqual(resOn.result.tours.map(t => t.portfolioRole), [
      PORTFOLIO_ROLES.BALANCED_EXPERIENCE,
      PORTFOLIO_ROLES.MAXIMUM_SAVINGS,
      PORTFOLIO_ROLES.COMFORT_UPGRADE,
      PORTFOLIO_ROLES.MAXIMUM_ADVENTURE
    ]);
    assert.equal(resOn.result.diagnostics.experiencePortfolio.invariants.allLiveVerified, true);
    assert.equal(resOn.result.diagnostics.experiencePortfolio.invariants.cheapestIsMaximumSavings, true);
    assert.equal(resOn.result.diagnostics.experiencePortfolio.invariants.zeroUnconsentedBudgetOverruns, true);
    assert.equal(resOn.result.diagnostics.experiencePortfolio.invariants.allUpgradesHaveProof, true);
    assert.ok(pOn.counts().total <= 20, `Combined sends ${pOn.counts().total} must stay <= 20`);
    assert.deepEqual(pOn.counts(), pOff.counts(), '4-option portfolio uses IDENTICAL provider sends as 3-option baseline via shared cache');

    const comfortCard = resOn.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.COMFORT_UPGRADE);
    const balancedCard = resOn.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.BALANCED_EXPERIENCE);
    assert.ok(comfortCard.originalVerifiedBaseline && comfortCard.upgradeEvidence);
    assert.equal(comfortCard.stops[0].hotel.nuiteeLiveRate.rating, 9.0);
    assert.equal(balancedCard.stops[0].hotel.nuiteeLiveRate.rating, 7.8, 'Balanced remains untouched as its own live-verified bookable offer');

    // D. Limited inventory + no measurable comfort gain: NEVER forces 4 recommendations
    installPool({ includeThird: false });
    const pLimited = makeProviders({ comfortAvailable: false });
    const resLimited = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on' },
      flights: pLimited.flights,
      hotels: pLimited.hotels
    });
    assert.equal(resLimited.result.tours.length, 2, 'Does not force 4 options when only 2 distinct live-verified trips qualify');
    assert.deepEqual(resLimited.result.tours.map(t => t.portfolioRole), [PORTFOLIO_ROLES.BALANCED_EXPERIENCE, PORTFOLIO_ROLES.MAXIMUM_SAVINGS]);

    // E. Above-budget Adventure option: blocked by default (0 silent overruns), surfaced ONLY with explicit customer opt-in
    installPool({ includeThird: true, adventureExceedsByFlex: true });
    // Budget 2800 -> protected ~2520; adventureExceedsByFlex = 3*520 + 2*440 = 2440? Let's use budget 2600 (protected 2340) vs adventure 2440 (+100 over protected)
    const pNoFlex = makeProviders({ adventureExceedsByFlex: true });
    const resNoFlex = await h.page({ budget: 2600, poolShow: '3', budgetFlexOptIn: false }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' },
      flights: pNoFlex.flights,
      hotels: pNoFlex.hotels
    });
    assert.equal(resNoFlex.result.tours.some(t => t.portfolioRole === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE), false, 'Above-budget Adventure must NOT surface without opt-in');
    assert.equal(resNoFlex.result.diagnostics.experiencePortfolio.invariants.zeroUnconsentedBudgetOverruns, true);

    const pWithFlex = makeProviders({ adventureExceedsByFlex: true });
    const resWithFlex = await h.page({ budget: 2600, poolShow: '3', budgetFlexOptIn: true, budgetFlexAmount: 200 }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' },
      flights: pWithFlex.flights,
      hotels: pWithFlex.hotels
    });
    const flexAdv = resWithFlex.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
    assert.ok(flexAdv, 'Above-budget Adventure surfaces when customer explicitly opts in within +C$200');
    assert.equal(flexAdv.portfolioOption.requiresBudgetFlexConsent, true);
    assert.equal(resWithFlex.result.diagnostics.experiencePortfolio.invariants.zeroUnconsentedBudgetOverruns, true);
  } finally {
    optimizer.search = realSearch;
  }
});
