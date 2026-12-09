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
    // YYZ -> LIS daily multi-carrier overnight (+1 arrival day offset)
    const nextDay = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    operations.push(
      { from: 'YYZ', to: 'LIS', departureLocal: `${d}T21:15`, arrivalLocal: `${nextDay}T09:15`, durationMin: 420, operator: 'TP', operatorResolved: true },
      { from: 'YYZ', to: 'LIS', departureLocal: `${d}T22:00`, arrivalLocal: `${nextDay}T10:05`, durationMin: 425, operator: 'AC', operatorResolved: true }
    );
    // LIS -> MAD daily multi-carrier short onward
    operations.push(
      { from: 'LIS', to: 'MAD', departureLocal: `${d}T09:30`, arrivalLocal: `${d}T11:50`, durationMin: 80, operator: 'IB', operatorResolved: true },
      { from: 'LIS', to: 'MAD', departureLocal: `${d}T15:00`, arrivalLocal: `${d}T17:20`, durationMin: 80, operator: 'TP', operatorResolved: true }
    );
    // LIS -> BCN daily onward
    operations.push(
      { from: 'LIS', to: 'BCN', departureLocal: `${d}T11:10`, arrivalLocal: `${d}T14:00`, durationMin: 110, operator: 'VY', operatorResolved: true }
    );
    // MAD -> YYZ return direct
    operations.push(
      { from: 'MAD', to: 'YYZ', departureLocal: `${d}T12:30`, arrivalLocal: `${d}T15:05`, durationMin: 515, operator: 'AC', operatorResolved: true }
    );
  }
  const ds = deriveRouteStats({
    operations,
    windows,
    provenance: { provider: 'aerodatabox', collectedFrom: days[0], collectedTo: days[6], observedAt: '2026-12-09T06:00:00Z' },
    derivedAt: '2026-12-09T06:05:00Z',
    expiryDays: 90
  });
  return ds;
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

  // Explicit opt-in bounded by both currency cap and 15% of entered budget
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

  // Without explicit opt-in: NEVER silently exceed C$2,500 budget
  const defaultRes = assembleExperiencePortfolio({
    verifiedPool: [savings, balanced, comfortFlex, adventureFlex, unverifiedBait],
    query: { budget: 2500, currency: 'CAD', budgetFlexOptIn: false },
    budget: { enteredBudgetDisplay: 2500, protectedBudgetDisplay: 2500, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  });
  assert.equal(defaultRes.rejectedUnverifiedCount, 1);
  assert.equal(defaultRes.invariants.zeroUnconsentedBudgetOverruns, true);
  assert.equal(defaultRes.invariants.cheapestIsMaximumSavings, true);
  assert.equal(defaultRes.options.every(o => o.exactTotalDisplay <= 2500), true);
  assert.deepEqual(defaultRes.options.map(o => o.role), [PORTFOLIO_ROLES.MAXIMUM_SAVINGS, PORTFOLIO_ROLES.BALANCED_EXPERIENCE]);

  // With explicit +C$200 opt-in: all 4 verified options surface with proof and disclosure
  const flexRes = assembleExperiencePortfolio({
    verifiedPool: [savings, balanced, comfortFlex, adventureFlex, unverifiedBait],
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

test('dynamic Group 1 gateway + Group 2 discovery uses date-matched schedules and pluggable 500-city catalogue with unknown-month neutrality', () => {
  const ds = makeDerivedScheduleFixture();
  const val = validateDerivedDataset(ds, { now: Date.parse('2026-12-09T06:10:00Z'), requirePeriodStats: true });
  assert.equal(val.ok, true);
  const idx = indexStats(ds);

  // Simulated research-curated 500-city destination intelligence catalogue shape
  const catalogue = createDestinationCatalogueAdapter({
    schema: CATALOGUE_SCHEMA,
    version: '2026.12-research-500',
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
  assert.equal(catalogue.size, 5);

  // Date-matched May 2027 discovers LIS dynamically as Group 1 gateway with multi-carrier + onward connectivity
  const g1May = classifyGroup1Gateways({
    originCode: 'YYZ',
    travelMonth: '2027-05',
    scheduleIndex: idx,
    catalogueAdapter: catalogue,
    now: Date.parse('2026-12-09T06:10:00Z')
  });
  assert.equal(g1May.evidenceStatus, 'date-matched');
  assert.equal(g1May.impliesLowPrice, false);
  assert.equal(g1May.gateways[0].gatewayCode, 'LIS');
  assert.equal(g1May.gateways[0].multiCarrier, true);
  assert.equal(g1May.gateways[0].onwardDirectCount, 2);
  assert.equal(g1May.gateways[0].onwardGroundCount, 1);
  assert.equal(g1May.gateways[0].minArrivalDayOffset, 1);

  // Unobserved month (2027-06) MUST remain strictly 'unknown' (no cross-month leakage!)
  const g1Jun = classifyGroup1Gateways({
    originCode: 'YYZ',
    travelMonth: '2027-06',
    scheduleIndex: idx,
    catalogueAdapter: catalogue,
    now: Date.parse('2026-12-09T06:10:00Z')
  });
  assert.equal(g1Jun.evidenceStatus, 'unknown');
  assert.equal(g1Jun.gateways.length, 0);

  // Dynamic Group 2 discovery from LIS combines onward direct flights (MAD, BCN) + rail (OPO)
  const g2May = discoverGroup2Destinations({
    gatewayCode: 'LIS',
    originCode: 'YYZ',
    travelMonth: '2027-05',
    interests: ['history', 'architecture'],
    scheduleIndex: idx,
    catalogueAdapter: catalogue,
    now: Date.parse('2026-12-09T06:10:00Z')
  });
  assert.equal(g2May.scheduleEvidenceStatus, 'date-matched');
  assert.equal(g2May.impliesLowPrice, false);
  const codes = g2May.destinations.map(d => d.destinationCode);
  assert.ok(codes.includes('MAD'));
  assert.ok(codes.includes('BCN'));
  assert.ok(codes.includes('OPO'));
  const mad = g2May.destinations.find(d => d.destinationCode === 'MAD');
  assert.equal(mad.returnDirectObserved, true);
  assert.equal(mad.interestScore, 1);

  // Unobserved month on Group 2 stays neutral (scheduleEvidence: 'unknown') rather than treating routes as unavailable
  const g2Jun = discoverGroup2Destinations({
    gatewayCode: 'LIS',
    originCode: 'YYZ',
    travelMonth: '2027-06',
    interests: ['history', 'architecture'],
    scheduleIndex: idx,
    catalogueAdapter: catalogue,
    now: Date.parse('2026-12-09T06:10:00Z')
  });
  assert.equal(g2Jun.scheduleEvidenceStatus, 'unknown');
  assert.ok(g2Jun.destinations.length >= 2);
  assert.equal(g2Jun.destinations.every(d => d.scheduleEvidence === 'unknown'), true);
});
