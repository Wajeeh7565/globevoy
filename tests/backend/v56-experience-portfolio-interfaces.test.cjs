'use strict';

const fs = require('node:fs');
const path = require('node:path');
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
  discoverGroup2Destinations,
  gatewayDiscoveryShadow,
  recommendationIntelligence
} = require('../../backend/services/domain/schedules/gateway-connectivity-interface');
const {
  DERIVED_SCHEMA,
  DERIVED_SCHEMA_VERSION,
  deriveRouteStats,
  validateDerivedDataset,
  migrateDerivedDatasetToV2,
  indexStats
} = require('../../backend/services/domain/schedules/schedule-intelligence');
const nuiteeStays = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const unifiedRegistry = require('../../backend/data/unified-city-registry-1000-668b.json');
const destinationMeta = require('../../backend/data/destination-meta');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { attachTourPresentation, currencyToUsdRate, verifiedLineItems } = require('../../backend/services/domain/pricing/budget-presentation');
const { applyTravellerPricingToTour, priceTransportLeg } = require('../../backend/services/domain/pricing/traveller-pricing');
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
  const observedAt = new Date().toISOString();
  const usdRate = currencyToUsdRate(currency);
  const addDays = (value, days) => new Date(Date.parse(value) + days * 86400000).toISOString().slice(0, 10);
  const flightPrices = legs.map(l => l.partyAmount ?? 200);
  const hotelMinor = Math.round((exactTotal - flightPrices.reduce((sum, price) => sum + price, 0)) * 100);
  const offers = [];
  for (const [i, s] of stops.entries()) {
    const checkin = s.checkin || offers.at(-1)?.departureDate || '2027-05-11';
    const checkout = s.checkout || addDays(checkin, s.nights ?? 4);
    const countryCode = s.country || 'PT';
    const city = s.city || s.cityId;
    const hotelId = id + '-' + s.cityId;
    const fees = s.payAtHotelAmount ?? 0;
    const perHotelMinor = Math.floor(hotelMinor / stops.length) + (i === 0 ? hotelMinor % stops.length : 0);
    const amount = perHotelMinor / 100 - fees;
    const refundableTag = s.refundableTag !== undefined ? s.refundableTag : s.refundable ? 'RFN' : 'NRFN';
    offers.push({
      cityId: s.cityId, city, country: countryCode, countryCode, arrivalDate: checkin, departureDate: checkout,
      nights: s.nights ?? 4, usefulNights: s.usefulNights ?? s.nights ?? 4, themes: s.themes || ['culture'],
      hotel: {
        name: s.hotelName || s.cityId + ' Hotel',
        nuiteeHotelId: hotelId,
        livePriceVerified: verified,
        rating: s.rating ?? 7.8,
        nuiteeLiveRate: {
          hotelId, requestMarket: { city, country: countryCode },
          sourceType: verified ? (s.sourceType || 'LIVE') : 'CACHED',
          checkin, checkout, amount, rating: s.rating ?? 7.8, refundableTag,
          boardName: s.boardName || 'Room Only', privateRoom: s.privateRoom ?? true,
          feesVerified: s.feesVerified === undefined ? true : s.feesVerified,
          payAtHotelAmount: s.payAtHotelAmount === undefined ? 0 : s.payAtHotelAmount,
          currency: s.currency || currency,
          verifiedOccupancy: s.verifiedOccupancy === undefined ? { adults: 1, children: 0, rooms: 1 } : s.verifiedOccupancy,
          verifiedRoomOccupancies: [{ adults: 1, children: [] }],
          totalUsd: Math.round((amount + fees) * usdRate),
          observedAt: s.observedAt === undefined ? observedAt : s.observedAt
        }
      }
    });
  }
  const flightLegs = legs.map((l, i) => {
    const departureDate = l.departureDate || offers[i - 1]?.departureDate || '2027-05-10';
    const arrivalDate = offers[i]?.arrivalDate || departureDate;
    const amount = flightPrices[i];
    const ev = {
      origin: l.from, destination: l.to, sourceType: verified ? (l.sourceType || 'LIVE') : 'CACHED',
      exactDateMatch: l.exactDateMatch ?? true, productionEligible: verified,
      departureDate: l.evidenceDepartureDate || departureDate, arrivalDate,
      passengers: l.passengers ?? 1, providerCurrency: l.currency || currency,
      providerPartyTotalAmount: amount, fareAmountBasis: 'party-total', ignavId: l.from + '-' + l.to + '-' + departureDate,
      segments: [{ arriveLocal: arrivalDate + 'T15:00:00' }], observedAt: l.observedAt === undefined ? observedAt : l.observedAt
    };
    return priceTransportLeg({ from: { airportCode: l.from }, to: { airportCode: l.to }, departureDate, arrivalDate,
      stops: l.stops ?? 0, liveFareVerified: verified, providerDateEvidence: ev,
      cheapestOneWay: { ...ev, durationMinutes: l.durationMin ?? 420 } },
    { adults: 1, currency }, { amountBasis: 'party-total', partyTotalAmountUsd: amount * usdRate });
  });
  const tour = {
    id, verified, liveVerified: verified, flightsVerified: verified, hotelsVerified: verified, experienceScore,
    fareMap: { arrivalDatesVerified: true }, legs: flightLegs, stops: offers,
    estimatedTotalUsd: Math.round(exactTotal * usdRate),
    ...(originalVerifiedBaseline ? { originalVerifiedBaseline } : {}),
    ...(upgradeEvidence ? { upgradeEvidence } : {})
  };
  return { ...tour, displayBudget: { currency, lineItems: verifiedLineItems(tour, currency) } };
}

function makeDerivedScheduleFixture(months = ['2027-05']) {
  const windows = [];
  const operations = [];
  const weeksByMonth = {
    '2027-01': ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-17'],
    '2027-02': ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13', '2027-02-14'],
    '2027-03': ['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14'],
    '2027-04': ['2027-04-12', '2027-04-13', '2027-04-14', '2027-04-15', '2027-04-16', '2027-04-17', '2027-04-18'],
    '2027-05': ['2027-05-10', '2027-05-11', '2027-05-12', '2027-05-13', '2027-05-14', '2027-05-15', '2027-05-16']
  };
  for (const m of months) {
    const days = weeksByMonth[m];
    for (const airport of ['YYZ', 'LIS', 'MAD']) {
      for (const localDate of days) windows.push({ airport, localDate, status: 'ok' });
    }
    for (const d of days) {
      const nextDay = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
      operations.push(
        { from: 'YYZ', to: 'LIS', departureLocal: `${d}T21:15`, arrivalLocal: `${nextDay}T09:15`, durationMin: 420, operator: 'TP', operatorResolved: true },
        { from: 'YYZ', to: 'LIS', departureLocal: `${d}T22:00`, arrivalLocal: `${nextDay}T10:05`, durationMin: 425, operator: 'AC', operatorResolved: true },
        { from: 'LIS', to: 'MAD', departureLocal: `${d}T09:30`, arrivalLocal: `${d}T11:50`, durationMin: 80, operator: 'IB', operatorResolved: true },
        { from: 'LIS', to: 'MAD', departureLocal: `${d}T15:00`, arrivalLocal: `${d}T17:20`, durationMin: 80, operator: 'TP', operatorResolved: true },
        { from: 'LIS', to: 'BCN', departureLocal: `${d}T11:10`, arrivalLocal: `${d}T14:00`, durationMin: 110, operator: 'VY', operatorResolved: true },
        { from: 'MAD', to: 'YYZ', departureLocal: `${d}T12:30`, arrivalLocal: `${d}T15:05`, durationMin: 515, operator: 'AC', operatorResolved: true }
      );
    }
  }
  const allDays = windows.map(w => w.localDate).sort();
  return deriveRouteStats({
    operations,
    windows,
    provenance: { provider: 'aerodatabox', collectedFrom: allDays[0], collectedTo: allDays.at(-1), observedAt: '2026-12-09T06:00:00Z' },
    derivedAt: '2026-12-09T06:05:00Z',
    expiryDays: 90
  });
}

test('V56 feature flags default strictly off', () => {
  assert.equal(portfolioMode({}), 'off');
  assert.equal(portfolioFlexEnabled({}), false);
  assert.equal(gatewayDiscoveryMode({}), 'off');
});

test('release gateway shadow uses month-matched evidence and C2, with neutral missing coverage', () => {
  const options = {
    env: { GATEWAY_DISCOVERY_V56: 'shadow', CATALOGUE_OVERLAY_C2_V56: 'on' },
    originCode: 'YYZ', travelMonth: '2027-05', interests: ['history'],
    scheduleDataset: makeDerivedScheduleFixture(), now: Date.parse('2026-12-09T12:00:00Z')
  };
  const matched = gatewayDiscoveryShadow(options);
  assert.equal(matched.c2Applied, true);
  assert.equal(matched.evidenceStatus, 'date-matched');
  assert.equal(matched.gateways[0].code, 'LIS');
  assert.equal(matched.gateways[0].onwardEvidence, 'date-matched');
  assert.ok(matched.gateways[0].destinations.some(destination => destination.cityId === 'madrid-es'));
  for (const changes of [{ travelMonth: '2027-06' }, { originCode: 'LHR' }, { now: Date.parse('2027-05-01T00:00:00Z') }]) {
    const unknown = gatewayDiscoveryShadow({ ...options, ...changes });
    assert.equal(unknown.evidenceStatus, 'unknown');
    assert.deepEqual(unknown.gateways, []);
  }
  assert.equal(gatewayDiscoveryShadow({ ...options, env: {} }), null);
  assert.equal(gatewayDiscoveryShadow({ ...options, env: { GATEWAY_DISCOVERY_V56: 'on' } }), null);
});

test('release gateway serving shadow preserves results and provider sends and excludes the public lane', async () => {
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const fixture = buildCases().find(c => c.id === 'YYZ|5000|CAD|solo');
  const scheduleDataset = makeDerivedScheduleFixture(['2027-01']);
  async function run(arm, mode) {
    let diagnostics;
    const { rows: [row] } = await runArm({
      ...arm, env: { ...arm.env, FARE_MAP_VERIFICATION_STAGE1: 'off',
        GATEWAY_DISCOVERY_V56: mode, CATALOGUE_OVERLAY_C2_V56: 'on' }
    }, [fixture], 3, async (query, options) => {
      const result = await getGeneratedTour(query, { ...options, scheduleDataset });
      diagnostics = result.diagnostics?.gatewayDiscovery;
      return result;
    });
    return { diagnostics, cards: row.shownCards, ignav: row.ignavHttpCalls, nuitee: row.nuiteeHttpCalls };
  }
  const off = await run(ARMS[3], 'off');
  const { diagnostics, ...shadow } = await run(ARMS[3], 'shadow');
  assert.ok(off.cards.length);
  assert.equal(diagnostics?.evidenceStatus, 'date-matched');
  assert.equal(diagnostics?.c2Applied, true);
  assert.deepEqual({ ...shadow, diagnostics: undefined }, off);
  assert.deepEqual(await run(ARMS[0], 'shadow'), await run(ARMS[0], 'off'));
});

test('public ranking uses date-matched onward connections and neutral missing evidence', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const gateway = recommendationIntelligence({ env: { GATEWAY_DISCOVERY_V56: 'on' }, originCode: 'YYZ',
    interests: [], scheduleDataset: makeDerivedScheduleFixture(), now });
  const { createRanker } = require('../../backend/services/domain/planner-v2/ranking');
  const ranker = createRanker();
  const cities = new Map([['LIS', { cityId: 'lisbon-pt' }], ['MAD', { cityId: 'madrid-es' }]]);
  const trip = { key: 'fixture', start: '2027-05-10', cities: ['LIS', 'MAD'], p50Usd: 1800, days: 8,
    stays: [{ city: 'LIS', nights: 4 }, { city: 'MAD', nights: 4 }],
    legs: [{ from: 'YYZ', to: 'LIS', date: '2027-05-10' }, { from: 'LIS', to: 'MAD', date: '2027-05-14' }] };
  const base = ranker.score(trip, { cities, limitUsd: 2200 });
  const ranked = ranker.score(trip, { cities, limitUsd: 2200, intelligence: gateway });
  assert.ok(ranked.features.destinationIntelligence > 0.025);
  assert.ok(ranked.score > base.score);
  const unmatched = { ...trip, legs: trip.legs.map(leg => ({ ...leg, date: leg.date.replace('-05-', '-06-') })) };
  assert.equal(gateway.score(unmatched, cities), 0);
  const partial = { ...trip, legs: [trip.legs[0], { ...trip.legs[1], date: '2027-06-01' }] };
  assert.equal(Math.round((gateway.score(trip, cities) - gateway.score(partial, cities)) * 1000), 25);
});

test('public guest and member verification share the guarded pool and never honor budget flex', async t => {
  // January 2027 inventory was designed against the December 2026 fixture release.
  // Freeze the calendar only. Keep the network timers and all original assertions.
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-10T04:31:12Z')});
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const sample = buildCases().find(c => c.id === 'LHR|4000|GBP|couple');
  const portfolios = [];
  for (const audience of ['guest', 'member']) {
    let result, verification;
    const arm = { ...ARMS[3], plannerV2Team: false, env: { ...ARMS[3].env,
      FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on',
      PLANNER_V2_GUEST_LIVE_SLOTS: '0'
    } };
    const { rows: [row] } = await runArm(arm, [sample], 4, async (query, options) => {
      result = await getGeneratedTour({ ...query, budgetFlexOptIn: true, budgetFlexAmount: 100 }, {
        ...options, publicV2: { audience, portfolio: true }, liveCheckMaxSends: 20,
        onVerification: telemetry => { verification = telemetry; options.onVerification(telemetry); }
      });
      return result;
    });
    assert.equal(result.poolMode, true);
    assert.equal(result.diagnostics.experiencePortfolio?.mode, 'on');
    assert.equal(result.tours.length, 4);
    assert.ok(verification.attempts.length <= 8);
    assert.ok(row.ignavHttpCalls + row.nuiteeHttpCalls <= 20);
    assert.notEqual(result.diagnostics.guestLowestSlotLast, true);
    for (const tour of result.tours) {
      assert.ok(tour.displayBudget.lineItems.exactTotal <= 3600);
      assert.notEqual(tour.portfolioOption?.requiresBudgetFlexConsent, true);
      assert.ok(tour.stops.every(stop => stop.hotel.nuiteeLiveRate.privateRoom === true &&
        stop.hotel.nuiteeLiveRate.feesVerified === true));
    }
    portfolios.push(result.tours.map(tour => [tour.portfolioRole, tour.displayBudget.lineItems.exactTotal]));
  }
  assert.deepEqual(portfolios[0], portfolios[1]);
});

test('non-Toronto public V2 shows no shared-room or over-budget substitute when all live hotels fail', async () => {
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const sample = buildCases().find(c => c.id === 'LHR|4000|GBP|couple');
  const arm = { ...ARMS[3], plannerV2Team: false, env: { ...ARMS[3].env,
    FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on' } };
  for (const fault of ['shared room', 'over budget']) {
    let result;
    const { rows: [row] } = await runArm(arm, [sample], 4, async (query, options) => {
      result = await getGeneratedTour(query, { ...options, liveCheckMaxSends: 20, publicV2: { audience: 'guest', portfolio: true },
        async fetch(...args) {
          const reply = await options.fetch(...args);
          const body = JSON.parse(await reply.text());
          for (const hotel of body?.data || []) for (const room of hotel.roomTypes || []) {
            if (fault === 'over budget') room.offerRetailRate.amount *= 20;
            for (const rate of room.rates || []) {
              if (fault === 'shared room') rate.name = 'Shared Dormitory Bed';
              else rate.retailRate.total[0].amount *= 20;
            }
          }
          return { ...reply, text: async () => JSON.stringify(body) };
        }
      });
      return result;
    });
    assert.equal(result.tours.length, 0, fault);
    assert.ok(row.nuiteeHttpCalls > 0 && row.ignavHttpCalls + row.nuiteeHttpCalls <= 20, fault);
    assert.ok(result.diagnostics.poolChecks <= 8, fault);
  }
});

test('Toronto C$5,000 portfolio preserves unupgraded Savings and the same-route cache-only Comfort in all lanes', async () => {
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const sample = buildCases().find(c => c.id === 'YYZ|5000|CAD|solo');
  const optionsEnv = { ...ARMS[3].env, FARE_MAP_BUDGET_HARDENING: 'on', FARE_MAP_VERIFICATION_BUDGET: '20',
    EXPERIENCE_PORTFOLIO_V56: 'on', PLANNER_V2_GUEST_LIVE_SLOTS: '0' };
  const rows = [];
  for (const lane of ['team', 'guest', 'member']) {
    let result, verification;
    const { rows: [row] } = await runArm({ ...ARMS[3], plannerV2Team: lane === 'team', env: optionsEnv }, [sample], 4,
      async (query, options) => {
        result = await getGeneratedTour(query, {
          ...options, ...(lane === 'team' ? {} : { publicV2: { audience: lane, portfolio: true }, liveCheckMaxSends: 20 }),
          onVerification: value => { verification = value; options.onVerification(value); }
        });
        return result;
      });
    rows.push({ lane, result, verification, row });
  }
  for (const { lane, result, verification, row } of rows) {
    const offers = Object.fromEntries(result.tours.map(t => [t.portfolioRole, t]));
    const cards = result.tours.map(t => [t.portfolioRole, t.displayBudget.lineItems.exactTotal]);
    console.log(JSON.stringify({ lane, cards, ignav: row.ignavHttpCalls, nuitee: row.nuiteeHttpCalls, checks: verification.attempts.length }));
    assert.ok(result.diagnostics.budgetHardening?.active, lane);
    assert.equal(Object.keys(offers).length, 4, lane);
    assert.ok(offers['maximum-savings'].stops.every(stop => !stop.hotel.budgetUpgrade), lane);
    const balanced = offers['balanced-experience'], comfort = offers['comfort-upgrade'];
    assert.deepEqual(balanced.stops.map(stop => stop.cityId), comfort.stops.map(stop => stop.cityId), lane);
    assert.equal(result.diagnostics.experiencePortfolio.zeroExtraSendComfortBuilt, true, lane);
    assert.ok(verification.attempts.length <= 8 && row.ignavHttpCalls + row.nuiteeHttpCalls <= 20, lane);
    assert.equal(new Set(verification.attempts.map(attempt => attempt.cities.join('>'))).size, verification.attempts.length, lane);
    assert.ok(result.tours.every(t => t.displayBudget.lineItems.exactTotal <= 4500), lane);
  }
  const cardPrices = result => Object.fromEntries(result.tours.map(t => [t.portfolioRole, t.displayBudget.lineItems.exactTotal]));
  assert.deepEqual(cardPrices(rows[1].result), cardPrices(rows[2].result));
  assert.equal(cardPrices(rows[1].result)['maximum-savings'], cardPrices(rows[0].result)['maximum-savings']);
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

test('Blocker C: C$2,600 entered / C$2,340 protected / C$2,440 verified trip preserves reserve by default and never produces negative disclosure', () => {
  const balanced = makeLiveTour({
    id: 'bal',
    exactTotal: 1850,
    stops: [{ cityId: 'LIS', country: 'PT', nights: 4, rating: 7.9 }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const adventure2440 = makeLiveTour({
    id: 'adv-2440',
    exactTotal: 2440,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 8.0 },
      { cityId: 'MAD', country: 'ES', nights: 4, rating: 8.0 }
    ],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'MAD' }, { from: 'MAD', to: 'YYZ' }]
  });
  const adventure2690 = makeLiveTour({
    id: 'adv-2690',
    exactTotal: 2690,
    stops: [
      { cityId: 'LIS', country: 'PT', nights: 4, rating: 8.0 },
      { cityId: 'MAD', country: 'ES', nights: 4, rating: 8.0 },
      { cityId: 'BCN', country: 'ES', nights: 3, rating: 8.1 }
    ],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'MAD' }, { from: 'MAD', to: 'BCN' }, { from: 'BCN', to: 'YYZ' }]
  });

  // 1. Default (EXPERIENCE_PORTFOLIO_FLEX_V56 off): C$2,440 MUST NOT silently eat into the C$260 spending reserve
  const noFlex = assembleExperiencePortfolio({
    verifiedPool: [balanced, adventure2440],
    query: { budget: 2600, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on' }
  });
  assert.equal(noFlex.options.some(o => o.role === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE), false);
  assert.equal(noFlex.invariants.zeroUnconsentedBudgetOverruns, true);

  // 2. Opted in (+C$200 flex): C$2,440 sits between C$2,340 protected and C$2,600 entered -> accurate reserve disclosure, NO negative amounts!
  const flexReserve = assembleExperiencePortfolio({
    verifiedPool: [balanced, adventure2440],
    query: { budget: 2600, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  });
  const opt2440 = flexReserve.options.find(o => o.role === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
  assert.ok(opt2440);
  assert.equal(opt2440.enteredBudgetDisplay, 2600);
  assert.equal(opt2440.protectedBudgetDisplay, 2340);
  assert.equal(opt2440.plannedSpendingReserveDisplay, 260);
  assert.equal(opt2440.exactTotalDisplay, 2440);
  assert.equal(opt2440.remainingSpendingReserveDisplay, 160);
  assert.equal(opt2440.spendingReserveUsedDisplay, 100);
  assert.equal(opt2440.aboveProtectedBudgetDisplay, 100);
  assert.equal(opt2440.aboveEnteredBudgetDisplay, 0);
  assert.equal(opt2440.approvedAdditionalSpendingDisplay, 200);
  assert.ok(opt2440.flexDisclosure && !/-\d/.test(opt2440.flexDisclosure), `Disclosure must never contain negative numbers: ${opt2440.flexDisclosure}`);
  assert.match(opt2440.flexDisclosure, /100 of your CAD 260 spending reserve/);
  assert.match(opt2440.flexDisclosure, /CAD 160 reserve remaining/);

  // 3. Truly above entered budget (C$2,690 on C$2,600 entered / C$2,540 protected with +C$200 flex) -> positive above-entered disclosure
  const flexOverEntered = assembleExperiencePortfolio({
    verifiedPool: [balanced, adventure2690],
    query: { budget: 2600, currency: 'CAD', budgetFlexOptIn: true, budgetFlexAmount: 200 },
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2540, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' }
  });
  const opt2690 = flexOverEntered.options.find(o => o.role === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
  assert.ok(opt2690);
  assert.equal(opt2690.aboveEnteredBudgetDisplay, 90);
  assert.equal(opt2690.aboveProtectedBudgetDisplay, 150);
  assert.equal(opt2690.remainingSpendingReserveDisplay, 0);
  assert.equal(opt2690.additionalUnspentTripAllowanceDisplay, 0);
  assert.equal(opt2690.totalMoneyRemainingDisplay, 0);
  assert.match(opt2690.flexDisclosure, /\+CAD 90 above your CAD 2600 entered budget/);

  // 4. R2-C exact reserve accounting with flex disabled: C$2,600 entered / C$2,340 protected / C$260 reserve / C$1,450 verified trip
  const cheap1450 = makeLiveTour({
    id: 'cheap-1450',
    exactTotal: 1450,
    stops: [{ cityId: 'LIS', country: 'PT', nights: 4, rating: 7.9 }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const reserveCheck = assembleExperiencePortfolio({
    verifiedPool: [cheap1450],
    query: { budget: 2600, currency: 'CAD' },
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on' }
  });
  const cheapOpt = reserveCheck.options[0];
  assert.equal(cheapOpt.enteredBudgetDisplay, 2600);
  assert.equal(cheapOpt.protectedBudgetDisplay, 2340);
  assert.equal(cheapOpt.plannedSpendingReserveDisplay, 260);
  assert.equal(cheapOpt.exactTotalDisplay, 1450);
  assert.equal(cheapOpt.remainingSpendingReserveDisplay, 260, 'Remaining protected reserve must never exceed planned reserve');
  assert.equal(cheapOpt.additionalUnspentTripAllowanceDisplay, 890);
  assert.equal(cheapOpt.totalMoneyRemainingDisplay, 1150);
  assert.equal(cheapOpt.spendingReserveUsedDisplay, 0);
  assert.equal(cheapOpt.remainingSpendingReserveDisplay + cheapOpt.additionalUnspentTripAllowanceDisplay, cheapOpt.totalMoneyRemainingDisplay);

  // 5. R2-C rounding boundary & multi-currency arithmetic consistency (EUR 1999.99 entered / 1799.99 protected / 1333.33 verified)
  const eurTour = makeLiveTour({
    id: 'eur-round',
    exactTotal: 1333.33,
    currency: 'EUR',
    stops: [{ cityId: 'LIS', country: 'PT', nights: 4, rating: 8.0, currency: 'EUR' }],
    legs: [{ from: 'YYZ', to: 'LIS', currency: 'EUR' }, { from: 'LIS', to: 'YYZ', currency: 'EUR' }]
  });
  const eurRes = assembleExperiencePortfolio({
    verifiedPool: [eurTour],
    query: { budget: 1999.99, currency: 'EUR' },
    budget: { enteredBudgetDisplay: 1999.99, protectedBudgetDisplay: 1799.99, currency: 'EUR' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on' }
  });
  const eurOpt = eurRes.options[0];
  assert.equal(eurOpt.plannedSpendingReserveDisplay, 200);
  assert.equal(eurOpt.remainingSpendingReserveDisplay, 200);
  assert.equal(eurOpt.additionalUnspentTripAllowanceDisplay, 466.66);
  assert.equal(eurOpt.totalMoneyRemainingDisplay, 666.66);
  assert.equal(eurOpt.spendingReserveUsedDisplay, 0);
});

test('R2-B: positive canonical live verification at portfolio boundary rejects cached, numeric-only, malformed, missing-evidence, and unknown-cancellation fixtures', () => {
  const { isLiveVerifiedTour } = require('../../backend/services/domain/portfolio/experience-portfolio-contract');

  // 1. Cached flight + numeric-only hotel price MUST be rejected
  const cachedFlightNumericHotel = {
    displayBudget: { exactTotal: 1800, currency: 'CAD' },
    estimatedTotalUsd: 1300,
    stops: [{ cityId: 'LIS', nights: 4, hotel: { liveRate: { totalUsd: 400 } } }],
    legs: [
      { from: { airportCode: 'YYZ' }, to: { airportCode: 'LIS' }, departureDate: '2027-05-10', providerDateEvidence: { sourceType: 'CACHED' }, cheapestOneWay: { priceUsd: 350 } },
      { from: { airportCode: 'LIS' }, to: { airportCode: 'YYZ' }, departureDate: '2027-05-15', providerDateEvidence: { sourceType: 'CACHED' }, cheapestOneWay: { priceUsd: 350 } }
    ]
  };
  assert.equal(isLiveVerifiedTour(cachedFlightNumericHotel), false);

  // 2. Boolean top-level flags without canonical leg/hotel LIVE records MUST be rejected
  const booleanOnlyTour = {
    verified: true, liveVerified: true, flightsVerified: true, hotelsVerified: true,
    displayBudget: { exactTotal: 1900, currency: 'CAD' },
    stops: [{ cityId: 'LIS', nights: 4, hotel: { verified: true, liveRate: { verified: true, totalUsd: 400 } } }],
    legs: [{ from: { airportCode: 'YYZ' }, to: { airportCode: 'LIS' }, departureDate: '2027-05-10', verified: true }]
  };
  assert.equal(isLiveVerifiedTour(booleanOnlyTour), false);

  // 3. Incomplete flight evidence (exactDateMatch=false or missing observedAt) MUST be rejected
  const badFlightDate = makeLiveTour({
    id: 'bad-flight-date',
    exactTotal: 1900,
    stops: [{ cityId: 'LIS', nights: 4 }],
    legs: [{ from: 'YYZ', to: 'LIS', exactDateMatch: false }, { from: 'LIS', to: 'YYZ' }]
  });
  assert.equal(isLiveVerifiedTour(badFlightDate), false);

  const missingFlightObservedAt = makeLiveTour({
    id: 'no-obs',
    exactTotal: 1900,
    stops: [{ cityId: 'LIS', nights: 4 }],
    legs: [{ from: 'YYZ', to: 'LIS', observedAt: null }, { from: 'LIS', to: 'YYZ' }]
  });
  assert.equal(isLiveVerifiedTour(missingFlightObservedAt), false);

  // 4. Incomplete hotel evidence (cached nuiteeLiveRate or missing observedAt) MUST be rejected
  const cachedHotel = makeLiveTour({
    id: 'cached-hotel',
    exactTotal: 1900,
    stops: [{ cityId: 'LIS', nights: 4, sourceType: 'CACHED' }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  assert.equal(isLiveVerifiedTour(cachedHotel), false);

  // 5. Assembler rejects ALL non-live fixtures and keeps ONLY canonical live-verified offers
  const validLive = makeLiveTour({
    id: 'valid-live',
    exactTotal: 1950,
    stops: [{ cityId: 'LIS', nights: 4, rating: 8.0 }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const assembled = assembleExperiencePortfolio({
    verifiedPool: [cachedFlightNumericHotel, booleanOnlyTour, badFlightDate, missingFlightObservedAt, cachedHotel, validLive],
    query: { budget: 2500, currency: 'CAD' },
    budget: { enteredBudgetDisplay: 2500, protectedBudgetDisplay: 2250, currency: 'CAD' },
    env: { EXPERIENCE_PORTFOLIO_V56: 'on' }
  });
  assert.equal(assembled.liveVerifiedPoolSize, 1);
  assert.equal(assembled.rejectedUnverifiedCount, 5);
  assert.equal(assembled.options.length, 1);
  assert.equal(assembled.options[0].tour.id, 'valid-live');

  // 6. Comfort Upgrade rejects missing occupancy, missing feesVerified, and unknown cancellation terms
  const validBase = makeLiveTour({
    id: 'cu-base',
    exactTotal: 2000,
    stops: [{ cityId: 'LIS', nights: 4, rating: 7.8, refundableTag: 'NRFN', feesVerified: true, verifiedOccupancy: { adults: 1, children: 0, rooms: 1 } }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const missingOcc = makeLiveTour({
    id: 'cu-no-occ',
    exactTotal: 2150,
    stops: [{ cityId: 'LIS', nights: 4, rating: 9.0, refundableTag: 'RFN', feesVerified: true, verifiedOccupancy: null }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const missingOccProof = verifyComfortUpgradeProof(validBase, missingOcc);
  assert.equal(missingOccProof.ok, false);
  assert.ok(missingOccProof.reasons.includes('missing-hotel-occupancy-evidence:0'));

  const missingFees = makeLiveTour({
    id: 'cu-no-fees',
    exactTotal: 2150,
    stops: [{ cityId: 'LIS', nights: 4, rating: 9.0, refundableTag: 'RFN', feesVerified: null, verifiedOccupancy: { adults: 1, children: 0, rooms: 1 } }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const missingFeesProof = verifyComfortUpgradeProof(validBase, missingFees);
  assert.equal(missingFeesProof.ok, false);
  assert.ok(missingFeesProof.reasons.includes('mandatory-fees-not-verified:0'));

  const unknownCancel = makeLiveTour({
    id: 'cu-unknown-cancel',
    exactTotal: 2150,
    stops: [{ cityId: 'LIS', nights: 4, rating: 9.0, refundableTag: null, feesVerified: true, verifiedOccupancy: { adults: 1, children: 0, rooms: 1 } }],
    legs: [{ from: 'YYZ', to: 'LIS' }, { from: 'LIS', to: 'YYZ' }]
  });
  const unknownCancelProof = verifyComfortUpgradeProof(validBase, unknownCancel);
  assert.equal(unknownCancelProof.ok, false);
  assert.ok(unknownCancelProof.reasons.includes('unknown-cancellation-conditions:0'));
});

test('Blocker B: Comfort Upgrade enforces strict cache-only termination before provider admission and requires exact matching-request relationship', async () => {
  // B1: nuitee-live-stays cacheOnly miss MUST terminate before verification.beginSend, verification.cache, rateCache mutation, or fetch
  let beginSendCalls = 0;
  let cacheEventCalls = 0;
  let fetchCalls = 0;
  const mockVerification = {
    signal: new AbortController().signal,
    remainingMs: () => 15000,
    beginSend: () => { beginSendCalls++; return { headers: () => {}, finish: () => {} }; },
    cache: () => { cacheEventCalls++; }
  };
  const fakeTour = {
    origin: { code: 'YYZ', city: 'Toronto', countryCode: 'CA' },
    totalBudgetUsd: 2000, usableTripBudgetUsd: 1800, estimatedTotalUsd: 1000, totalFlightEstimateUsd: 600,
    stops: [{ cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT', arrivalDate: '2027-05-11', departureDate: '2027-05-15', nights: 4, hotel: { estimatedStayUsd: 400 } }],
    legs: [{ from: { code: 'YYZ' }, to: { code: 'LIS' }, departureDate: '2027-05-10' }, { from: { code: 'LIS' }, to: { code: 'YYZ' }, departureDate: '2027-05-15' }]
  };
  const emptyCache = new Map();
  const missRes = await nuiteeStays.applyNuiteeLiveStays(fakeTour, { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 2500, adults: 1, rooms: 1 }, {
    env: { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline' },
    getSecretValue: async () => JSON.stringify({ apiKey: 'prod_live_key_1234567890' }),
    rateCache: emptyCache,
    cacheOnly: true,
    shadowCacheRead: true,
    fetch: async () => { fetchCalls++; throw new Error('should-not-call-fetch'); },
    verification: mockVerification
  });
  assert.equal(missRes.summary.applied, false);
  assert.equal(missRes.summary.rows[0].reason, 'cache-only-miss');
  assert.equal(beginSendCalls, 0, 'cacheOnly miss MUST NOT call verification.beginSend');
  assert.equal(cacheEventCalls, 0, 'cacheOnly miss MUST NOT mutate verification.cache');
  assert.equal(fetchCalls, 0, 'cacheOnly miss MUST NOT call fetch');
  assert.equal(emptyCache.size, 0, 'cacheOnly miss MUST NOT mutate rateCache');

  // B2: Matching-request relationship guards on verifyComfortUpgradeProof
  const balanced = makeLiveTour({
    id: 'bal-lis-mad',
    exactTotal: 2200,
    stops: [
      { cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 7.8, refundable: true, boardName: 'Room Only', privateRoom: true, feesVerified: true, verifiedOccupancy: { adults: 1, children: 0, rooms: 1 } }
    ],
    legs: [
      { from: 'YYZ', to: 'LIS', departureDate: '2027-05-10', stops: 0, durationMin: 420, passengers: 1 },
      { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15', stops: 0, durationMin: 450, passengers: 1 }
    ]
  });

  // Unrelated route with higher hotel rating -> REJECTED!
  const unrelatedHigherRated = makeLiveTour({
    id: 'unrelated-yyc',
    exactTotal: 2350,
    stops: [{ cityId: 'YYC', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.2, refundable: true, boardName: 'Bed and Breakfast' }],
    legs: [{ from: 'YYZ', to: 'YYC', departureDate: '2027-05-10' }, { from: 'YYC', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  const unrelatedProof = verifyComfortUpgradeProof(balanced, unrelatedHigherRated);
  assert.equal(unrelatedProof.ok, false);
  assert.ok(unrelatedProof.reasons.includes('mismatched-itinerary-route'));

  // Same route, mismatched stay dates -> REJECTED!
  const wrongDates = makeLiveTour({
    id: 'wrong-dates',
    exactTotal: 2350,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-12', checkout: '2027-05-16', rating: 9.0, refundable: true }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, wrongDates).ok, false);

  // Same route, mismatched occupancy -> REJECTED!
  const wrongOcc = makeLiveTour({
    id: 'wrong-occ',
    exactTotal: 2350,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.0, refundable: true, verifiedOccupancy: { adults: 2, children: 0, rooms: 1 } }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, wrongOcc).ok, false);

  // Same route, shared dorm (privateRoom: false) -> REJECTED!
  const nonPrivate = makeLiveTour({
    id: 'non-private',
    exactTotal: 2350,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.0, refundable: true, privateRoom: false }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, nonPrivate, { requirePrivateRoom: true }).ok, false);

  // Same route, unverified mandatory fees -> REJECTED!
  const unverifiedFees = makeLiveTour({
    id: 'unverified-fees',
    exactTotal: 2350,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.0, refundable: true, feesVerified: false }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, unverifiedFees).ok, false);

  // Same route, lost refundable cancellation (RFN -> NRFN) -> REJECTED!
  const lostRefundable = makeLiveTour({
    id: 'lost-rfn',
    exactTotal: 2350,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.0, refundable: false }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, lostRefundable).ok, false);

  // Same route, matching request parameters, genuine +1.2 rating + breakfast -> ACCEPTED!
  const validComfort = makeLiveTour({
    id: 'valid-comfort',
    exactTotal: 2380,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 9.0, refundable: true, boardName: 'Bed and Breakfast', privateRoom: true, feesVerified: true, verifiedOccupancy: { adults: 1, children: 0, rooms: 1 } }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10', stops: 0, durationMin: 420, passengers: 1 }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15', stops: 0, durationMin: 450, passengers: 1 }]
  });
  const rateCache = new Map();
  const query = { currency: 'CAD', budget: 3000, adults: 1, rooms: 1 };
  const policy = { env: { ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'offline' }, rateCache,
    getSecretValue: async () => JSON.stringify({ apiKey: 'prod_test_not_real' }), capturePortfolioEvidence: true,
    requireRepairEvidence: true, requirePrivateRoom: true };
  const payload = { hotels: [], data: [] };
  for (const offer of [balanced, validComfort]) {
    const { hotel } = offer.stops[0];
    const { amount, refundableTag, boardName, rating } = hotel.nuiteeLiveRate;
    const hotelId = hotel.nuiteeHotelId;
    payload.hotels.push({ id: hotelId, name: hotel.name, rating });
    payload.data.push({ hotelId, roomTypes: [{ offerId: 'offer-' + hotelId, offerRetailRate: { amount, currency: 'CAD' },
      rates: [{ name: 'Private Double Room', adultCount: 1, childCount: 0, childrenAges: [], boardName,
        retailRate: { total: [{ amount, currency: 'CAD' }], taxesAndFees: [] }, cancellationPolicies: { refundableTag } }] }] });
  }
  let providerSends = 0;
  const pricedBaseline = await nuiteeStays.applyNuiteeLiveStays(balanced, query, { ...policy, fetch: async () => {
    providerSends++;
    return { status: 200, text: async () => JSON.stringify(payload) };
  } });
  const original = structuredClone(pricedBaseline.tour);
  const repriced = await nuiteeStays.applyNuiteeLiveStays(balanced, query, { ...policy,
    cacheOnly: true, hotelBudgetUsd: 2000, upgradePolicy: { perStayPct: 0.5, minGain: 0.5 },
    fetch: async () => { providerSends++; throw new Error('cache-only'); } });
  const quotedBaseline = attachTourPresentation(pricedBaseline.tour, query);
  const quotedUpgrade = attachTourPresentation(repriced.tour, query);
  const proof = verifyComfortUpgradeProof(quotedBaseline, quotedUpgrade, { query, rateCache, requirePrivateRoom: true });
  assert.equal(proof.ok, true, proof.reasons.join(', '));
  assert.equal(proof.improvements.ratingDelta, 1.2);
  assert.equal(proof.improvements.gainedBreakfastStays, 1);
  assert.equal(providerSends, 1);
  assert.deepEqual(pricedBaseline.tour, original);

  // Price-only upgrade with zero comfort gain -> REJECTED!
  const priceOnly = makeLiveTour({
    id: 'price-only',
    exactTotal: 2450,
    stops: [{ cityId: 'LIS', nights: 4, checkin: '2027-05-11', checkout: '2027-05-15', rating: 7.9, refundable: true, boardName: 'Room Only' }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10', stops: 0, durationMin: 420 }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15', stops: 0, durationMin: 450 }]
  });
  assert.equal(verifyComfortUpgradeProof(balanced, priceOnly).ok, false);
  assert.equal(verifyAdventureUpgradeProof(balanced, priceOnly).ok, false);
});

test('Blocker D: destination catalogue overlay preserves all 1,000 canonical identities, hub precedence, shared airports, and satellites', () => {
  const baseOnly = createDestinationCatalogueAdapter(unifiedRegistry);
  assert.equal(baseOnly.size, 1000);
  assert.equal(baseOnly.getByAirport('YYC').cityId, 'calgary-ca');
  assert.ok(baseOnly.getAllByAirport('YYC').map(r => r.cityId).includes('banff-ca'));
  assert.ok(baseOnly.getAllByAirport('YYC').map(r => r.cityId).includes('calgary-ca'));

  // 1. Enriching gateway-transfer satellites MUST NOT hijack hub airport mappings or alter canonical identity/eligibility
  const withSatelliteOverlay = createDestinationCatalogueAdapter(unifiedRegistry, {
    enrichmentSource: [
      { cityId: 'banff-ca', city: 'Corrupted Name', country: 'Nowhere', code: 'ZZZ', airportCodes: ['YYC', 'YVR'], lat: 0, lng: 0, destinationEligible: false, themes: ['mountains', 'nature'] },
      { cityId: 'antigua-guatemala-gt', themes: ['history', 'volcanoes'] },
      { cityId: 'bath-gb', themes: ['heritage', 'spa'] }
    ]
  });
  assert.equal(withSatelliteOverlay.size, 1000);
  assert.equal(withSatelliteOverlay.getByAirport('YYC').cityId, 'calgary-ca', 'Banff enrichment must NOT hijack YYC from Calgary');
  assert.equal(withSatelliteOverlay.getByAirport('YVR').cityId, 'vancouver-ca', 'Banff extra airport must NOT hijack YVR from Vancouver');
  assert.equal(withSatelliteOverlay.getByAirport('GUA').cityId, 'guatemala-city-gt', 'Antigua enrichment must NOT hijack GUA');
  assert.equal(withSatelliteOverlay.getByAirport('BRS').cityId, 'bristol-gb', 'Bath enrichment must NOT hijack BRS');

  const banff = withSatelliteOverlay.getByCityId('banff-ca');
  assert.equal(banff.city, 'Banff', 'Canonical city name preserved');
  assert.equal(banff.countryCode, 'CA', 'Canonical countryCode preserved');
  assert.deepEqual(banff.airportCodes, baseOnly.getByCityId('banff-ca').airportCodes, 'Canonical airportCodes preserved');
  assert.equal(banff.destinationEligible, baseOnly.getByCityId('banff-ca').destinationEligible, 'Canonical eligibility preserved');
  assert.ok(banff.themes.includes('mountains'), 'Optional descriptive themes enriched');
  assert.equal(withSatelliteOverlay.getAllByAirport('YYC').find(r => r.cityId === 'banff-ca').themes.includes('mountains'), true);

  // 2. Partial destination-meta overlay over full 1,000-city registry changes ZERO canonical identities or hub airport mappings
  const withDm = createDestinationCatalogueAdapter(unifiedRegistry, { enrichmentSource: destinationMeta });
  assert.equal(withDm.size, 1000);
  for (const baseRec of baseOnly.list()) {
    const merged = withDm.getByCityId(baseRec.cityId);
    assert.ok(merged, `Missing registry city ${baseRec.cityId}`);
    assert.equal(merged.city, baseRec.city);
    assert.equal(merged.countryCode, baseRec.countryCode);
    assert.equal(merged.code, baseRec.code);
    assert.deepEqual(merged.airportCodes, baseRec.airportCodes);
    assert.equal(merged.destinationEligible, baseRec.destinationEligible);
    assert.equal(merged.requiresGatewayTransfer, baseRec.requiresGatewayTransfer);
  }
  const allAirports = new Set(baseOnly.list().flatMap(r => r.airportCodes));
  for (const ap of allAirports) {
    assert.equal(withDm.getByAirport(ap)?.cityId, baseOnly.getByAirport(ap)?.cityId, `Hub mapping changed for ${ap}`);
  }
  // Missing metadata remains neutral without dropping cities
  const fnc = withDm.getByAirport('FNC');
  assert.ok(fnc && fnc.city);
  assert.equal(withDm.matchInterests(fnc, ['history']).score, 0);
  assert.equal(withDm.seasonSuitability(fnc, '2027-05').known, false);
});

test('Blocker E: backward-compatible AeroDataBox derived schema v2 validation, migration, and 5-vs-6 month honesty', () => {
  const ds5 = makeDerivedScheduleFixture(['2027-01', '2027-02', '2027-03', '2027-04', '2027-05']);
  const nowMs = Date.parse('2026-12-09T06:10:00Z');
  assert.equal(ds5.schema, DERIVED_SCHEMA);
  assert.equal(ds5.schemaVersion, DERIVED_SCHEMA_VERSION);
  assert.equal(validateDerivedDataset(ds5, { now: nowMs, requirePeriodStats: true, requireSchemaVersion: true }).ok, true);

  // Legacy v1 dataset without numeric schemaVersion remains backward-compatible unless requireSchemaVersion=true
  const legacyV1 = structuredClone(ds5);
  delete legacyV1.schemaVersion;
  assert.equal(validateDerivedDataset(legacyV1, { now: nowMs, requirePeriodStats: true }).ok, true);
  assert.equal(validateDerivedDataset(legacyV1, { now: nowMs, requirePeriodStats: true, requireSchemaVersion: true }).ok, false);

  // Invalid numeric/string schemaVersion or v2 missing monthStats is strictly rejected
  assert.equal(validateDerivedDataset({ ...legacyV1, schemaVersion: '2' }, { now: nowMs }).ok, false);
  assert.equal(validateDerivedDataset({ ...legacyV1, schemaVersion: 99 }, { now: nowMs }).ok, false);
  const brokenV2 = structuredClone(ds5);
  delete brokenV2.routes[0].monthStats;
  assert.equal(validateDerivedDataset(brokenV2, { now: nowMs }).ok, false);

  // Pure migration validates compatibility before adding schemaVersion=2 and reports 5/6 sampled months honestly
  const migrated = migrateDerivedDatasetToV2(legacyV1, { now: nowMs, expectedMonths: 6 });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.dataset.schemaVersion, 2);
  assert.equal(migrated.dataset.schemaMigratedFrom, 1);
  assert.equal(legacyV1.schemaVersion, undefined, 'Migration must never mutate source object');
  assert.equal(migrated.coverageSummary.sampledMonthsCount, 5);
  assert.equal(migrated.coverageSummary.meetsExpectedMonths, false);
  assert.ok(migrated.warnings.includes('sampled-months-below-target:5/6'));

  // Migration refuses invalid/period-less artifacts (never blindly relabels as v2)
  const invalidLegacy = structuredClone(legacyV1);
  delete invalidLegacy.routes[0].monthStats;
  const badMig = migrateDerivedDatasetToV2(invalidLegacy, { now: nowMs });
  assert.equal(badMig.ok, false);
  assert.equal(badMig.dataset, null);

  // Read-only check against preserved Stage 1 dataset if present on disk
  const stage1Path = path.resolve(__dirname, '../../.cache/schedules/stage1-route-stats.json');
  if (fs.existsSync(stage1Path)) {
    const stage1 = JSON.parse(fs.readFileSync(stage1Path, 'utf8'));
    assert.equal(stage1.schema, 'gv-schedule-route-stats-v1');
    assert.equal(stage1.schemaVersion, undefined, 'Preserved Stage 1 artifact remains untouched on disk');
    assert.equal(stage1.routes.length, 321);
    const s1Mig = migrateDerivedDatasetToV2(stage1, { now: nowMs, expectedMonths: 6 });
    assert.equal(s1Mig.ok, true);
    assert.equal(s1Mig.coverageSummary.sampledMonthsCount, 5);
    assert.equal(s1Mig.coverageSummary.meetsExpectedMonths, false);
  }
});

test('Blocker A + B + C serving-path integration: mandatory <=20 metering gate, shadow-mode isolation, zero-send Comfort Upgrade, and explicit consent', async () => {
  const realSearch = optimizer.search;
  try {
    const shiftIso = (iso, d) => new Date(Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
    const installPool = ({ includeThird = true } = {}) => {
      optimizer.search = async (q, o) => {
        const base = await realSearch(q, o);
        const allTours = [...(base.pool || []), ...(base.singleCityBackups || []), ...Object.values(base.roleCandidates || {}).flat()];
        const singles = allTours.filter(t => (t.stops || []).length === 1);
        const multis = allTours.filter(t => (t.stops || []).length >= 2);
        assert.ok(singles.length >= 1 && multis.length >= 2);

        const cSavings = structuredClone(singles[0]);
        cSavings.selectionSource = 'planner-v2';
        cSavings.plannerV2 = { v2Rank: 1, rankingScore: 1.05 };

        const cBalanced = structuredClone(multis[0]);
        cBalanced.selectionSource = 'planner-v2';
        cBalanced.plannerV2 = { v2Rank: 2, rankingScore: 1.25 };

        const cAdventure = structuredClone(multis[1]);
        cAdventure.selectionSource = 'fare-map-beam';
        cAdventure.poolRank = 1;
        cAdventure.poolScore = 1.28;
        const lastLegIdx = cAdventure.legs.length - 1;
        cAdventure.legs[lastLegIdx] = { ...cAdventure.legs[lastLegIdx], departureDate: shiftIso(cAdventure.legs[lastLegIdx].departureDate, 3) };
        const lastStopIdx = cAdventure.stops.length - 1;
        cAdventure.stops[lastStopIdx] = { ...cAdventure.stops[lastStopIdx], departureDate: cAdventure.legs[lastLegIdx].departureDate, nights: (Number(cAdventure.stops[lastStopIdx].nights) || 4) + 3 };
        cAdventure.totalNights = cAdventure.stops.reduce((s, st) => s + (Number(st.nights) || 0), 0);

        const pool = includeThird ? [cBalanced, cSavings, cAdventure] : [cBalanced, cSavings];
        return { ...base, plannerV2Served: true, pool, tours: pool, singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
      };
    };

    const makeProviders = ({ comfortAvailable = true, adventureExceedsByFlex = false } = {}) => {
      let ignavSends = 0;
      let nuiteeSends = 0;
      const flights = async (tour, q) => {
        const isSingle = tour.stops.length === 1;
        const isAdv = Number(tour.totalNights) >= 9;
        const scale = q.currency === 'USD' ? 0.735 : 1;
        const perLeg = Math.round(scale * (isSingle ? 250 : isAdv ? (adventureExceedsByFlex ? 520 : 350) : 310));
        ignavSends += tour.legs.length;
        const quoted = await h.quoteFlights(tour, q, perLeg);
        const cur = String(q.currency || 'CAD').toUpperCase();
        const legs = quoted.tour.legs.map(leg => {
          const origin = leg.from.airportCode || leg.from.code, destination = leg.to.airportCode || leg.to.code;
          const evidence = { ...leg.providerDateEvidence, origin, destination, providerCurrency: cur,
            fareAmountBasis: 'party-total', ignavId: origin + '-' + destination + '-' + leg.departureDate };
          return priceTransportLeg({ ...leg, providerDateEvidence: evidence, cheapestOneWay: evidence }, q,
            { amountBasis: 'party-total', partyTotalAmountUsd: perLeg * currencyToUsdRate(cur) });
        });
        return { ...quoted, tour: applyTravellerPricingToTour({ ...quoted.tour, legs }, q) };
      };
      const hotels = async (tour, q, opts = {}) => {
        const isSingle = tour.stops.length === 1;
        const isAdv = tour.stops.reduce((sum, stop) => sum + stop.nights, 0) >= 9;
        const scale = q.currency === 'USD' ? 0.735 : 1;
        const basePerStop = Math.round(scale * (isSingle ? 220 : isAdv ? (adventureExceedsByFlex ? 440 : 290) : 260));
        return nuiteeStays.applyNuiteeLiveStays(tour, q, { ...opts,
          getSecretValue: async () => JSON.stringify({ apiKey: 'prod_test_not_real' }),
          fetch: async (_url, init) => {
            assert.equal(opts.cacheOnly, undefined, 'Cache-only repricing must never call fetch');
            nuiteeSends++;
            const request = JSON.parse(init.body);
            const fixtures = [
              ['standard', 'Standard Private Hotel', 7.8, basePerStop, 'NRFN', 'Room Only'],
              ...(comfortAvailable ? [['comfort', 'Comfort Boutique Hotel', 9.0, basePerStop + Math.round(130 * scale), 'RFN', 'Bed and Breakfast']] : [])
            ];
            const payload = { hotels: [], data: [] };
            for (const [id, name, rating, amount, refundableTag, boardName] of fixtures) {
              payload.hotels.push({ id, name, rating, starRating: 3 });
              payload.data.push({ hotelId: id, roomTypes: [{
                offerId: 'offer-' + id,
                offerRetailRate: { amount, currency: request.currency },
                rates: request.occupancies.map(occupancy => ({
                  name: 'Private Double Room', boardName, adultCount: occupancy.adults,
                  childCount: occupancy.children.length, childrenAges: occupancy.children,
                  cancellationPolicies: { refundableTag },
                  retailRate: { total: [{ amount, currency: request.currency }], taxesAndFees: [] }
                }))
              }] });
            }
            return { status: 200, text: async () => JSON.stringify(payload) };
          }
        });
      };
      return { flights, hotels, counts: () => ({ ignavSends, nuiteeSends, total: ignavSends + nuiteeSends }) };
    };

    installPool({ includeThird: true });

    // A0 (R2-A). Toronto pilot with explicit FARE_MAP_VERIFICATION_BUDGET UNSET in both on and shadow modes:
    // MUST NOT crash, MUST preserve legitimate pilot 20-send metering, and MUST preserve off/shadow parity!
    const pPilotOff = makeProviders();
    const resPilotOff = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on' },
      flights: pPilotOff.flights,
      hotels: pPilotOff.hotels
    });
    const pPilotShadow = makeProviders();
    const resPilotShadow = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', EXPERIENCE_PORTFOLIO_V56: 'shadow' },
      flights: pPilotShadow.flights,
      hotels: pPilotShadow.hotels
    });
    assert.deepEqual(resPilotShadow.result.tours.map(t => t.tourRole), resPilotOff.result.tours.map(t => t.tourRole));
    assert.deepEqual(pPilotShadow.counts(), pPilotOff.counts());
    assert.deepEqual(resPilotShadow.telemetry[0].usage, resPilotOff.telemetry[0].usage);
    assert.equal(resPilotShadow.result.diagnostics.experiencePortfolio.mode, 'shadow');
    assert.equal(resPilotShadow.result.diagnostics.experiencePortfolio.optionCount, 4);

    const pPilotOn = makeProviders();
    const resPilotOn = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', EXPERIENCE_PORTFOLIO_V56: 'on' },
      flights: pPilotOn.flights,
      hotels: pPilotOn.hotels
    });
    assert.equal(resPilotOn.result.tours.length, 4);
    assert.ok(pPilotOn.counts().total <= 20);
    assert.equal(resPilotOn.result.diagnostics.experiencePortfolioFallback, undefined);
    const liveBalanced = resPilotOn.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.BALANCED_EXPERIENCE);
    const liveComfort = resPilotOn.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.COMFORT_UPGRADE);
    assert.ok(resPilotOn.result.diagnostics.experiencePortfolio.zeroExtraSendComfortBuilt);
    assert.deepEqual(liveComfort.legs.map(l => l.providerDateEvidence), liveBalanced.legs.map(l => l.providerDateEvidence));
    assert.equal(liveComfort.originalVerifiedBaseline.exactTotal, liveBalanced.displayBudget.lineItems.exactTotal);
    assert.ok(liveComfort.portfolioOption.proof.improvements.ratingDelta >= 0.5);
    // Verify R2-C reserve fields on serving path with flex disabled (budget 3000 -> protected 2700 -> reserve 300)
    const pilotBalOpt = resPilotOn.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.BALANCED_EXPERIENCE).portfolioOption;
    assert.equal(pilotBalOpt.plannedSpendingReserveDisplay, 300);
    assert.equal(pilotBalOpt.remainingSpendingReserveDisplay, 300);
    assert.equal(pilotBalOpt.additionalUnspentTripAllowanceDisplay, Number((2700 - pilotBalOpt.exactTotalDisplay).toFixed(2)));
    assert.equal(pilotBalOpt.totalMoneyRemainingDisplay, Number((3000 - pilotBalOpt.exactTotalDisplay).toFixed(2)));
    assert.equal(pilotBalOpt.spendingReserveUsedDisplay, 0);

    // A1. Invalid / disabled / over-20 FARE_MAP_VERIFICATION_BUDGET MUST fail closed to unchanged V55 path (no unmetered V56!)
    for (const [badVal, expectedReason] of [
      ['off', 'invalid-or-disabled-verification-budget'],
      ['0', 'invalid-or-disabled-verification-budget'],
      ['invalid', 'invalid-or-disabled-verification-budget'],
      ['25', 'verification-budget-exceeds-v56-max-20']
    ]) {
      const pBad = makeProviders();
      const resBad = await h.page({ budget: 3000, poolShow: '3' }, {
        plannerV2Team: 'offline-team-fixture',
        env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: badVal, EXPERIENCE_PORTFOLIO_V56: 'on' },
        flights: pBad.flights,
        hotels: pBad.hotels
      });
      assert.equal(resBad.result.diagnostics.experiencePortfolio, undefined, `V56 must fail closed when FARE_MAP_VERIFICATION_BUDGET=${badVal}`);
      assert.equal(resBad.result.diagnostics.experiencePortfolioFallback?.reason, expectedReason);
      assert.deepEqual(resBad.result.tours.map(t => t.tourRole), ['best-balance', 'lowest-cost', 'most-memorable']);
    }

    // A2. Non-pilot search (USD currency -> pilot === null) with MISSING FARE_MAP_VERIFICATION_BUDGET -> fail closed!
    const pNonPilotUnmetered = makeProviders();
    const resNonPilotUnmetered = await h.page({ budget: 2200, currency: 'USD', poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', EXPERIENCE_PORTFOLIO_V56: 'on' },
      flights: pNonPilotUnmetered.flights,
      hotels: pNonPilotUnmetered.hotels
    });
    assert.equal(resNonPilotUnmetered.result.diagnostics.experiencePortfolio, undefined, 'Non-pilot unmetered search must fail closed');
    assert.equal(resNonPilotUnmetered.result.diagnostics.experiencePortfolioFallback?.reason, 'missing-mandatory-verification-budget');

    // A3. Non-pilot search (USD) WITH valid FARE_MAP_VERIFICATION_BUDGET=20 -> runs metered AND preserves 90% protected allowance ($1,980 on $2,200, NOT $2,200!)
    const pNonPilotMetered = makeProviders();
    const resNonPilotMetered = await h.page({ budget: 2200, currency: 'USD', poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on' },
      flights: pNonPilotMetered.flights,
      hotels: pNonPilotMetered.hotels
    });
    assert.equal(resNonPilotMetered.result.tours.length, 4, JSON.stringify({ portfolio: resNonPilotMetered.result.diagnostics.experiencePortfolio, cards: resNonPilotMetered.result.tours.map(t => [t.tourRole, t.displayBudget.lineItems]) }));
    assert.equal(resNonPilotMetered.result.tours[0].portfolioOption.enteredBudgetDisplay, 2200);
    assert.equal(resNonPilotMetered.result.tours[0].portfolioOption.protectedBudgetDisplay, 1980, 'Non-pilot path must preserve 10% spending reserve');
    assert.equal(resNonPilotMetered.result.tours[0].portfolioOption.plannedSpendingReserveDisplay, 220);

    // B + Shadow isolation: Off vs Shadow have identical displayed tours AND identical verification send/cache accounting
    const pOff = makeProviders();
    const resOff = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20' },
      flights: pOff.flights,
      hotels: pOff.hotels
    });
    const pShadow = makeProviders();
    const resShadow = await h.page({ budget: 3000, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'shadow' },
      flights: pShadow.flights,
      hotels: pShadow.hotels
    });
    assert.deepEqual(resShadow.result.tours.map(t => t.tourRole), resOff.result.tours.map(t => t.tourRole));
    assert.deepEqual(pShadow.counts(), pOff.counts());
    assert.deepEqual(resShadow.telemetry[0].usage, resOff.telemetry[0].usage, 'Shadow mode must not mutate verification telemetry usage');
    assert.equal(resShadow.result.diagnostics.experiencePortfolio.optionCount, 4);

    // C serving-path regression: C$2,600 entered / C$2,340 protected / C$2,440 Adventure
    const pNoFlex = makeProviders({ adventureExceedsByFlex: true });
    const resNoFlex = await h.page({ budget: 2600, poolShow: '3', budgetFlexOptIn: false }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' },
      flights: pNoFlex.flights,
      hotels: pNoFlex.hotels
    });
    assert.equal(resNoFlex.result.tours.some(t => t.portfolioRole === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE), false);

    const pWithFlex = makeProviders({ adventureExceedsByFlex: true });
    const resWithFlex = await h.page({ budget: 2600, poolShow: '3', budgetFlexOptIn: true, budgetFlexAmount: 200 }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', EXPERIENCE_PORTFOLIO_V56: 'on', EXPERIENCE_PORTFOLIO_FLEX_V56: 'on' },
      flights: pWithFlex.flights,
      hotels: pWithFlex.hotels
    });
    const flexAdv = resWithFlex.result.tours.find(t => t.portfolioRole === PORTFOLIO_ROLES.MAXIMUM_ADVENTURE);
    assert.ok(flexAdv);
    assert.equal(flexAdv.portfolioOption.enteredBudgetDisplay, 2600);
    assert.equal(flexAdv.portfolioOption.protectedBudgetDisplay, 2340);
    assert.equal(flexAdv.portfolioOption.exactTotalDisplay, 2440);
    assert.equal(flexAdv.portfolioOption.remainingSpendingReserveDisplay, 160);
    assert.equal(flexAdv.portfolioOption.aboveProtectedBudgetDisplay, 100);
    assert.equal(flexAdv.portfolioOption.aboveEnteredBudgetDisplay, 0);
    assert.ok(!/-\d/.test(flexAdv.portfolioOption.flexDisclosure), 'Disclosure must never be negative');
  } finally {
    optimizer.search = realSearch;
  }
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


test('R3-A: shadow leaves V55 cards, verification and Nuitée request bodies unchanged with incomplete or complete room evidence', async t => {
  // January 2027 inventory was designed against the December 2026 fixture release.
  // Freeze the calendar only. Keep the network timers and all original assertions.
  t.mock.timers.enable({apis:['Date'], now:Date.parse('2026-12-10T04:31:12Z')});
  const { ARMS, buildCases, runArm } = require('../performance/v55-quality-benchmark.cjs');
  const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
  const fixture = buildCases().find(c => c.id.startsWith('LHR|4000'));
  async function replay(mode, omitOccupancy) {
    const arm = { ...ARMS[3], env: { ...ARMS[3].env, FARE_MAP_VERIFICATION_STAGE1: 'off',
      FARE_MAP_BUDGET_HARDENING: 'off', EXPERIENCE_PORTFOLIO_V56: mode } };
    let response, telemetry;
    const requests = [];
    const { rows: [row] } = await runArm(arm, [fixture], 3, async (query, options) => {
      response = await getGeneratedTour(query, { ...options, onVerification: data => {
        telemetry = data;
        options.onVerification(data);
      }, fetch: async (url, init) => {
        requests.push(init.body);
        const reply = await options.fetch(url, init);
        if (!omitOccupancy || reply.status !== 200) return reply;
        return { ...reply, text: async () => {
          const payload = JSON.parse(await reply.text());
          for (const hotel of payload.data) for (const room of hotel.roomTypes) for (const rate of room.rates) {
            delete rate.adultCount;
            delete rate.childCount;
            delete rate.childrenAges;
          }
          return JSON.stringify(payload);
        } };
      } });
      return response;
    });
    return { cards: row.shownCards, ignav: row.ignavHttpCalls, nuitee: row.nuiteeHttpCalls, requests: requests.sort(),
      usage: telemetry.usage, checks: response.diagnostics.poolChecks,
      shadow: response.diagnostics.experiencePortfolio };
  }

  for (const incomplete of [true, false]) {
    const { shadow: _, ...off } = await replay('off', incomplete);
    const { shadow, ...observed } = await replay('shadow', incomplete);
    assert.equal(off.cards.length, 3, 'V55 control must serve three real adapter quotes');
    assert.deepEqual(observed, off, 'Shadow must preserve the V55 cards, sends, request bodies and meter');
    if (incomplete) assert.equal(shadow.rejectedUnverifiedCount, 3);
    else assert.equal(shadow.liveVerifiedPoolSize, 3);
  }
});

test('R3-B: live evidence binds the flight, stay, party, currency, age and reconciled price', async t => {
  const fixture = makeLiveTour({ id: 'exact', exactTotal: 1450,
    stops: [{ cityId: 'LIS', checkin: '2027-05-11', checkout: '2027-05-15' }],
    legs: [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }] });
  const verify = tour => assembleExperiencePortfolio({ verifiedPool: [tour], query: { currency: 'CAD', adults: 1, rooms: 1 },
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340 }, env: { EXPERIENCE_PORTFOLIO_V56: 'on' } });
  assert.equal(verify(fixture).options[0].exactTotalDisplay, 1450);
  const mutations = {
    'wrong flight origin': x => { x.legs[0].providerDateEvidence.origin = 'YUL'; },
    'wrong flight destination': x => { x.legs[0].providerDateEvidence.destination = 'OPO'; },
    'wrong flight arrival': x => { x.legs[0].providerDateEvidence.arrivalDate = '2027-05-12'; },
    'wrong flight party': x => { x.legs[0].providerDateEvidence.passengers = 2; },
    'wrong flight currency': x => { x.legs[0].providerDateEvidence.providerCurrency = 'USD'; },
    'wrong flight party composition': x => { x.legs[0].pricingIntegrity.children = 1; },
    'wrong flight party price': x => { x.legs[0].providerDateEvidence.providerPartyTotalAmount += 100; },
    'wrong hotel currency': x => { x.stops[0].hotel.nuiteeLiveRate.currency = 'EUR'; },
    'wrong hotel occupancy': x => { x.stops[0].hotel.nuiteeLiveRate.verifiedOccupancy = { adults: 2, children: 0, rooms: 1 }; },
    'wrong room count': x => { x.stops[0].hotel.nuiteeLiveRate.verifiedOccupancy.rooms = 2; },
    'wrong hotel city': x => { x.stops[0].hotel.nuiteeLiveRate.requestMarket.city = 'OPO'; },
    'wrong hotel property': x => { x.stops[0].hotel.nuiteeLiveRate.hotelId = 'different-property'; },
    'wrong verified hotel USD total': x => { x.stops[0].hotel.nuiteeLiveRate.totalUsd += 100; },
    'null hotel fees': x => { x.stops[0].hotel.nuiteeLiveRate.payAtHotelAmount = null; },
    'stale flight': x => { x.legs[0].providerDateEvidence.observedAt = '2020-01-01T00:00:00.000Z'; },
    'future hotel': x => { x.stops[0].hotel.nuiteeLiveRate.observedAt = '2099-01-01T00:00:00.000Z'; },
    'missing itinerary stay dates': x => { delete x.stops[0].arrivalDate; delete x.stops[0].departureDate; },
    'unreconciled displayed total': x => { x.displayBudget.exactTotal = 1; if (x.displayBudget.lineItems) x.displayBudget.lineItems.exactTotal = 1; }
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, () => {
      const offer = structuredClone(fixture);
      mutate(offer);
      assert.deepEqual(verify(offer).options, []);
    });
  }
});

test('GV-REC-RELIABILITY-007: hotel evidence must carry exactly the town name that was requested', t => {
  const saved = process.env.NUITEE_MARKET_NAMES; t.after(() => { if (saved === undefined) delete process.env.NUITEE_MARKET_NAMES; else process.env.NUITEE_MARKET_NAMES = saved; });
  const shown = town => { const tour = makeLiveTour({ id: 'aruba', exactTotal: 1450, experienceScore: 1, legs: [{ from: 'YYZ', to: 'AUA' }, { from: 'AUA', to: 'YYZ' }],
    stops: [{ cityId: 'aruba-aw', city: 'Aruba', country: 'AW' }] }); tour.stops[0].hotel.nuiteeLiveRate.requestMarket.city = town;
  return assembleExperiencePortfolio({ verifiedPool: [tour], budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340 }, env: { EXPERIENCE_PORTFOLIO_V56: 'on' } }).options.length; };
  delete process.env.NUITEE_MARKET_NAMES;
  assert.deepEqual([shown('Aruba'), shown('Oranjestad')], [1, 0]);
  process.env.NUITEE_MARKET_NAMES = 'on';
  assert.deepEqual([shown('Aruba'), shown('Oranjestad'), shown('Willemstad')], [0, 1, 0]);
});

test('R3-C: Comfort cannot come from an ordinary pool row or replace the verified flight', () => {
  const legs = [{ from: 'YYZ', to: 'LIS', departureDate: '2027-05-10' }, { from: 'LIS', to: 'YYZ', departureDate: '2027-05-15' }];
  const baseline = makeLiveTour({ id: 'balanced', exactTotal: 1450, experienceScore: 1, legs,
    stops: [{ cityId: 'LIS', rating: 8, refundable: true }] });
  const better = makeLiveTour({ id: 'higher-rated', exactTotal: 1550, experienceScore: 0.1, legs,
    stops: [{ cityId: 'LIS', rating: 9.4, refundable: true }] });
  const savings = makeLiveTour({ id: 'savings', exactTotal: 950, experienceScore: 0.1,
    legs: [{ from: 'YYZ', to: 'OPO' }, { from: 'OPO', to: 'YYZ' }], stops: [{ cityId: 'OPO', rating: 7 }] });
  const assemble = (extra = {}) => assembleExperiencePortfolio({ verifiedPool: [baseline, better, savings],
    ...extra,
    budget: { enteredBudgetDisplay: 2600, protectedBudgetDisplay: 2340 }, env: { EXPERIENCE_PORTFOLIO_V56: 'on' } });
  const original = structuredClone(baseline);
  assert.deepEqual(assemble().options.map(x => x.role), ['maximum-savings', 'balanced-experience']);
  assert.deepEqual(assemble({ comfortUpgrade: { baseline, tour: better }, rateCache: new Map() }).options.map(x => x.role),
    ['maximum-savings', 'balanced-experience'], 'The caller must also prove reuse of the same real session cache entry');
  assert.deepEqual(baseline, original);
  better.legs[0].providerDateEvidence.ignavId = 'different-offer';
  assert.ok(verifyComfortUpgradeProof(baseline, better).reasons.includes('mismatched-flight-offer:0'),
    'same route and date do not identify the same flight');
  const unprovedFees = structuredClone(baseline);
  delete unprovedFees.stops[0].hotel.nuiteeLiveRate.feesVerified;
  assert.equal(verifyComfortUpgradeProof(unprovedFees, makeLiveTour({ id: 'higher-rated', exactTotal: 1550, legs,
    stops: [{ cityId: 'LIS', rating: 9.4, refundable: true }] })).ok, false);
});
