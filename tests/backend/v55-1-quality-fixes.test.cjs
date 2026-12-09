'use strict';
// GV-V55.1: Focused offline regression tests for all 6 targeted quality fixes AND
// offline reproductions of the 3 latest website searches (C$2,000, C$2,500, C$3,000)
// plus the C$5,000 overnight-prefetch budget exhaustion incident (s_3b1db23c...).
// 100% offline mocked; zero network or paid API requests.

const test = require('node:test');
const assert = require('node:assert/strict');

const { toTour } = require('../../backend/services/domain/planner-v2/tour-mapper');
const analyticsV1 = require('../../backend/services/analytics/analytics-v1');
const nuiteeStays = require('../../backend/services/domain/live-fares/nuitee-live-stays');
const { createVerificationSession } = require('../../backend/services/domain/live-fares/verification-session');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { fixture } = require('./fare-map-fixtures.cjs');
const h = require('./v54-shuffle-harness.cjs');

const { prefetchArrivalOffset } = nuiteeStays._internal;

// ---------------------------------------------------------------------------
// 1. tour-mapper.js + analytics-v1.js (Reproduces C$3,000 Porto-Madrid case)
// ---------------------------------------------------------------------------
test('V55.1-1: tour-mapper preserves V2 PI/MEM hotel estimates & provenance, and analytics separates pre- vs post-upgrade live prices (C$3,000 Porto-Madrid)', () => {
  const f = fixture(10);
  const byAirport = new Map();
  for (const row of f.all) {
    const code = row.unifiedRegistry?.airportCode || row.unifiedRegistry?.gatewayAirportCode;
    if (code) byAirport.set(code, { row });
  }
  const destRows = f.dest.slice(0, 2);
  const c1 = destRows[0].unifiedRegistry.airportCode;
  const c2 = destRows[1].unifiedRegistry.airportCode;
  const cities = new Map([
    [c1, { row: destRows[0] }],
    [c2, { row: destRows[1] }]
  ]);

  // Simulate C$3,000 Porto-Madrid where regional constants would estimate ~$600 ($75/n x 8),
  // whereas V2 AWS PI#city + MEM#hotel estimates $440 + $512 = $952 total hotel median.
  const trip = {
    key: `${c1}>${c2}|2027-01-15|4+4`,
    cities: [c1, c2],
    legs: [
      { from: 'YYZ', to: c1, date: '2027-01-15', medianUsd: 320, perPassengerUsd: 320, calibrated: true, source: 'ignav-calendar', stops: 0, durationMinutes: 410 },
      { from: c1, to: c2, date: '2027-01-19', medianUsd: 76, perPassengerUsd: 76, calibrated: true, source: 'ignav-calendar', stops: 0, durationMinutes: 75 },
      { from: c2, to: 'YYZ', date: '2027-01-23', medianUsd: 320, perPassengerUsd: 320, calibrated: true, source: 'ignav-calendar', stops: 1, durationMinutes: 540 }
    ],
    stays: [
      {
        city: c1, nights: 4, medianUsd: 440, nightlyUsd: 110, tier: 'standard',
        source: 'pi-city-and-mem', priorLevel: 'city', currency: 'USD',
        occupancyBasis: 'per-room', taxBasis: 'all-in', evidenceAgeDays: { pi: 5, mem: 3 },
        assumptions: ['pi-city-blend']
      },
      {
        city: c2, nights: 4, medianUsd: 512, nightlyUsd: 128, tier: 'standard',
        source: 'pi-city', priorLevel: 'city', currency: 'USD',
        occupancyBasis: 'per-room', taxBasis: 'all-in', evidenceAgeDays: { pi: 4 },
        assumptions: ['pi-city-exact']
      }
    ],
    p10Usd: 1480,
    p50Usd: 1639.22,
    p90Usd: 1850,
    planningUsd: 1804.06,
    pWithinLimit: 0.9534,
    utility: 6.4,
    ranking: { score: 1.32 },
    feasibility: { nights: [3, 4], offsets: [1, 0] }
  };

  const query = { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 3000, adults: 1, month: '2027-01' };
  const mapped = toTour(trip, { cities, query });
  assert.equal(mapped.reason, null);
  assert.ok(mapped.tour);

  // V2's accurate hotel estimate ($952) MUST survive conversion (not overwritten by bare ~$600 regional constant)
  assert.equal(mapped.tour.totalHotelEstimateUsd, 952);
  assert.equal(mapped.tour.estimatedTotalUsd, mapped.tour.totalFlightEstimateUsd + 952);
  assert.equal(mapped.tour.affordabilityStatus, 'within-protected-budget');
  assert.deepEqual(mapped.tour.plannerV2.expectedOffsets, [1, 0]);
  assert.equal(mapped.tour.plannerV2.planned.hotelsUsd, 952);
  assert.equal(mapped.tour.plannerV2.planned.p50Usd, 1639.22);
  assert.equal(mapped.tour.plannerV2.planned.planningUsd, 1804.06);
  assert.equal(mapped.tour.plannerV2.hotelProvenance.length, 2);
  assert.equal(mapped.tour.plannerV2.hotelProvenance[0].source, 'pi-city-and-mem');
  assert.equal(mapped.tour.plannerV2.hotelProvenance[1].source, 'pi-city');

  // Verify analytics-v1 preserves v2MedianUsd, hotelSources, AND separates pre-topup live vs upgraded live
  const upgradedTour = {
    ...mapped.tour,
    tourRole: 'best-balance',
    selectionEngine: 'planner-v2',
    estimatedTotalUsd: 1917,
    totalFlightEstimateUsd: 780,
    totalHotelEstimateUsd: 1137,
    displayBudget: {
      currency: 'CAD',
      tripEstimate: 2608,
      flightEstimate: 1061,
      accommodationEstimate: 1547,
      lineItems: { exactTotal: 2607.75, flights: [460, 120, 481], stays: [{ room: 720, mandatoryFees: 0 }, { room: 827, mandatoryFees: 0 }] }
    },
    originalVerifiedBaseline: {
      exactTotal: 2314.8,
      currency: 'CAD',
      totalUsd: 1701,
      hotelsUsd: 921
    },
    upgradeEvidence: {
      kind: 'best-use-topup',
      originalLive: { exactTotal: 2314.8, currency: 'CAD', totalUsd: 1701, hotelsUsd: 921 },
      upgradedLive: { exactTotal: 2607.75, currency: 'CAD', totalUsd: 1917, hotelsUsd: 1137 },
      priceDeltaDisplay: 292.95,
      priceDeltaUsd: 216,
      improvements: { ratingDelta: 0.9, gainedRefundableStays: 1, gainedBreakfastStays: 1 }
    }
  };
  const rec = analyticsV1._internal.recommendation(upgradedTour, 's_c3007ab8', 1);
  assert.equal(rec.planned.hotelsUsd, 952);
  assert.equal(rec.planned.v2MedianUsd, 1639.22);
  assert.equal(rec.planned.v2PlanningUsd, 1804.06);
  assert.deepEqual(rec.planned.hotelSources, ['pi-city-and-mem', 'pi-city']);
  assert.equal(rec.verified.originalLiveTotal, 2314.8);
  assert.equal(rec.verified.originalLiveTotalUsd, 1701);
  assert.equal(rec.verified.total, 2607.75);
  assert.equal(rec.verified.upgraded, true);
  assert.equal(rec.verified.upgradeKind, 'best-use-topup');
  assert.equal(rec.verified.upgradeDeltaDisplay, 292.95);
  assert.equal(rec.verified.upgradeDeltaUsd, 216);
  assert.equal(rec.verified.upgradeRatingDelta, 0.9);
  assert.equal(rec.verified.upgradeGainedRefundable, 1);
  assert.equal(rec.verified.upgradeGainedBreakfast, 1);
});

// ---------------------------------------------------------------------------
// 2. Arrival-aware hotel prefetch (Reproduces C$3,000 OPO>MAD & C$5,000 exhaustion)
// ---------------------------------------------------------------------------
test('V55.1-2: arrival-aware prefetch shifts reliable overnight arrivals (+1) without blindly shifting same-day/westbound flights, and prevents C$5,000 Stop-0 budget exhaustion', async () => {
  const toronto = { airportCode: 'YYZ', latitude: 43.6777, longitude: -79.6248, timezone: 'America/Toronto' };
  const lisbon = { cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT', airportCode: 'LIS', latitude: 38.7742, longitude: -9.1342, timezone: 'Europe/Lisbon', arrivalDate: '2027-01-14', departureDate: '2027-01-20', nights: 6 };
  const prague = { cityId: 'prague-cz', city: 'Prague', countryCode: 'CZ', airportCode: 'PRG', latitude: 50.1008, longitude: 14.26, timezone: 'Europe/Prague', arrivalDate: '2027-01-20', departureDate: '2027-01-26', nights: 6 };
  const fll = { cityId: 'fort-lauderdale-us', city: 'Fort Lauderdale', countryCode: 'US', airportCode: 'FLL', latitude: 26.0726, longitude: -80.1527, timezone: 'America/New_York', arrivalDate: '2027-02-08', departureDate: '2027-02-12', nights: 4 };
  const london = { airportCode: 'LHR', latitude: 51.47, longitude: -0.4543, timezone: 'Europe/London' };
  const nyc = { cityId: 'new-york-us', city: 'New York', countryCode: 'US', airportCode: 'JFK', latitude: 40.6413, longitude: -73.7781, timezone: 'America/New_York', arrivalDate: '2027-02-01', departureDate: '2027-02-06', nights: 5 };

  // 2a. Evidence-based offset classification
  assert.equal(prefetchArrivalOffset({ origin: toronto, stops: [lisbon, prague], legs: [{ from: toronto, to: lisbon, departureDate: '2027-01-14' }] }, lisbon, 0), 1, 'eastbound YYZ->LIS overnight = +1');
  assert.equal(prefetchArrivalOffset({ origin: toronto, stops: [lisbon, prague], legs: [{ from: toronto, to: lisbon, departureDate: '2027-01-14' }, { from: lisbon, to: prague, departureDate: '2027-01-20' }] }, prague, 1), 0, 'intra-Europe LIS->PRG daytime = 0');
  assert.equal(prefetchArrivalOffset({ origin: toronto, stops: [fll], legs: [{ from: toronto, to: fll, departureDate: '2027-02-08' }] }, fll, 0), 0, 'same-day YYZ->FLL = 0 (never blindly +1)');
  assert.equal(prefetchArrivalOffset({ origin: london, stops: [nyc], legs: [{ from: london, to: nyc, departureDate: '2027-02-01' }] }, nyc, 0), 0, 'westbound LHR->JFK daytime = 0 (never blindly +1)');
  assert.equal(prefetchArrivalOffset({ origin: toronto, stops: [lisbon], legs: [{ from: toronto, to: lisbon, departureDate: '2027-01-14', arrivalDate: '2027-01-14' }] }, lisbon, 0), 0, 'explicit same-day leg arrival overrides geometry');

  // 2b. Reproduces the C$5,000 incident (s_3b1db23c679575dfc6ce15a1):
  // 3 transatlantic European trips (LIS>PRG, LIS>OTP>FCO, VIE>MAD) + FLL share a 20-send budget (12 flight + 8 hotel = 20).
  // Without arrivalAwarePrefetch (V55 prod), all 3 Stop-0 prefetches use offset 0, miss when live flights land +1,
  // and die with verification-provider-budget; WITH arrivalAwarePrefetch (V55.1), all 3 hit cache with 0 extra sends!
  const vienna = { cityId: 'vienna-at', city: 'Vienna', countryCode: 'AT', airportCode: 'VIE', latitude: 48.1103, longitude: 16.5697, timezone: 'Europe/Vienna', arrivalDate: '2027-01-14', departureDate: '2027-01-19', nights: 5 };
  const madrid = { cityId: 'madrid-es', city: 'Madrid', countryCode: 'ES', airportCode: 'MAD', latitude: 40.4983, longitude: -3.5676, timezone: 'Europe/Madrid', arrivalDate: '2027-01-19', departureDate: '2027-01-24', nights: 5 };
  const bucharest = { cityId: 'bucharest-ro', city: 'Bucharest', countryCode: 'RO', airportCode: 'OTP', latitude: 44.5711, longitude: 26.085, timezone: 'Europe/Bucharest', arrivalDate: '2027-01-20', departureDate: '2027-01-25', nights: 5 };
  const rome = { cityId: 'rome-it', city: 'Rome', countryCode: 'IT', airportCode: 'FCO', latitude: 41.8003, longitude: 12.2389, timezone: 'Europe/Rome', arrivalDate: '2027-01-25', departureDate: '2027-01-30', nights: 5 };

  const nuiteeEnv = {
    ENABLE_NUITEE_LIVE_STAYS: 'true',
    NUITEE_SECRET_ID: 'globevoy/production/nuitee'
  };
  const prodSecret = async () => JSON.stringify({ apiKey: 'prod_live_key_offline_test' });
  const makeFetch = (seen = []) => async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    const cityName = body.cityName || 'City';
    const id = 'h_' + cityName.toLowerCase().replace(/\s+/g, '_');
    const amount = 420;
    const payload = {
      hotels: [{ id, hotelId: id, name: `${cityName} Central Hotel`, rating: 8.4 }],
      data: [{
        hotelId: id,
        roomTypes: [{
          offerId: 'offer_' + id,
          offerRetailRate: { amount, currency: 'CAD' },
          rates: [{
            name: 'Standard Double Private Room',
            boardName: 'Room Only',
            cancellationPolicies: { refundableTag: 'RFN', cancelPolicyInfos: [] },
            retailRate: { total: [{ amount, currency: 'CAD' }], taxesAndFees: [{ included: true }] }
          }]
        }]
      }]
    };
    return { status: 200, text: async () => JSON.stringify(payload) };
  };

  async function runC5000Simulation(arrivalAware) {
    const rateCache = new Map();
    const seen = [];
    const fetch = makeFetch(seen);
    const mkTour = (stops, depDates) => ({
      origin: toronto,
      totalBudgetUsd: 3676,
      usableTripBudgetUsd: 3308,
      totalFlightEstimateUsd: 800,
      estimatedTotalUsd: 1600,
      stops: stops.map(s => ({ ...s, hotel: { estimatedStayUsd: 400, totalStayUsd: 400 } })),
      legs: depDates.map((d, i) => ({
        from: i === 0 ? toronto : stops[i - 1],
        to: i < stops.length ? stops[i] : toronto,
        departureDate: d,
        liveFareVerified: true,
        estimatedTransportUsd: 300
      }))
    });
    const trips = [
      { planned: mkTour([lisbon, prague], ['2027-01-14', '2027-01-20', '2027-01-26']), overnight: true },
      { planned: mkTour([fll], ['2027-02-08', '2027-02-12']), overnight: false },
      { planned: mkTour([lisbon, bucharest, rome], ['2027-01-14', '2027-01-20', '2027-01-25', '2027-01-30']), overnight: true },
      { planned: mkTour([vienna, madrid], ['2027-01-14', '2027-01-19', '2027-01-24']), overnight: true }
    ];
    const query = { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 5000, adults: 1, rooms: 1 };
    const verifiedCount = { euro: 0, fll: 0 };
    let used = 0;
    const metered = {
      remainingMs: () => 20000,
      signal: new AbortController().signal,
      beginSend: () => {
        if (used >= 20) return { blocked: 'verification-provider-budget' };
        used++;
        return { headers: () => {}, finish: () => {} };
      },
      cache: () => {}
    };
    // 1. All 4 trips start prefetch in parallel (8 distinct stays across 4 trips = 8 sends)
    trips[2].planned = mkTour(
      [
        { ...lisbon, arrivalDate: '2027-01-15', departureDate: '2027-01-21', nights: 6 },
        { ...bucharest, arrivalDate: '2027-01-21', departureDate: '2027-01-26', nights: 5 },
        { ...rome, arrivalDate: '2027-01-26', departureDate: '2027-01-31', nights: 5 }
      ],
      ['2027-01-15', '2027-01-21', '2027-01-26', '2027-01-31']
    );
    for (const tr of trips) {
      await nuiteeStays.prefetchNuiteeStays(tr.planned, query, {
        env: nuiteeEnv, getSecretValue: prodSecret, rateCache, verification: metered, arrivalAwarePrefetch: arrivalAware, fetch
      });
    }
    // 2. All 12 Ignav flight legs consume 12 sends (total = 8 + 12 = 20/20!)
    for (let i = 0; i < 12; i++) assert.equal(metered.beginSend('ignav').blocked, undefined);
    assert.equal(used, 20, `Expected 8 prefetches + 12 flight sends = 20 (seen nuitee=${seen.length}, used=${used})`);

    // 3. Live flights land: transatlantic Stop 0 arrives +1 day; FLL arrives same day
    for (let idx = 0; idx < trips.length; idx++) {
      const tr = trips[idx];
      const liveTour = structuredClone(tr.planned);
      if (tr.overnight) {
        liveTour.stops[0].arrivalDate = idx === 2 ? '2027-01-16' : '2027-01-15';
        liveTour.stops[0].nights -= 1;
      }
      const res = await nuiteeStays.applyNuiteeLiveStays(liveTour, query, {
        env: nuiteeEnv, getSecretValue: prodSecret, rateCache, verification: metered, fetch
      });
      if (res.summary.applied && res.summary.appliedCount === res.summary.stopCount) {
        if (tr.overnight) verifiedCount.euro++; else verifiedCount.fll++;
      }
    }
    return { verifiedCount, nuiteeSends: seen.length };
  }

  const before = await runC5000Simulation(false);
  assert.equal(before.verifiedCount.euro, 0, 'Without V55.1 arrival-aware prefetch, all 3 European multi-city trips fail Stop 0 on 20-send cap');
  assert.equal(before.verifiedCount.fll, 1, 'Only Fort Lauderdale survives without arrival-aware prefetch');

  const after = await runC5000Simulation(true);
  assert.equal(after.verifiedCount.euro, 3, 'With V55.1 arrival-aware prefetch, ALL 3 European multi-city trips verify inside the exact same 20 sends');
  assert.equal(after.verifiedCount.fll, 1);

  // 2c. Safety check: if a transatlantic flight unexpectedly lands SAME DAY despite +1 prefetch,
  // priceStop still re-quotes the exact live check-in date (never reuses mismatched hotel dates!)
  const safetyCache = new Map();
  const safetySeen = [];
  const safetyFetch = makeFetch(safetySeen);
  const lisTour = {
    origin: toronto, totalBudgetUsd: 2500, usableTripBudgetUsd: 2250, totalFlightEstimateUsd: 600, estimatedTotalUsd: 1000,
    stops: [{ ...lisbon, hotel: { estimatedStayUsd: 400, totalStayUsd: 400 } }],
    legs: [{ from: toronto, to: lisbon, departureDate: '2027-01-14', liveFareVerified: true }, { from: lisbon, to: toronto, departureDate: '2027-01-20', liveFareVerified: true }]
  };
  const q = { origin: 'Toronto (YYZ)', currency: 'CAD', budget: 2500, adults: 1, rooms: 1 };
  await nuiteeStays.prefetchNuiteeStays(lisTour, q, { env: nuiteeEnv, getSecretValue: prodSecret, rateCache: safetyCache, arrivalAwarePrefetch: true, fetch: safetyFetch });
  assert.deepEqual(safetySeen.map(b => b.checkin), ['2027-01-15'], 'prefetched expected overnight arrival 2027-01-15');
  const liveSameDay = await nuiteeStays.applyNuiteeLiveStays(lisTour, q, { env: nuiteeEnv, getSecretValue: prodSecret, rateCache: safetyCache, fetch: safetyFetch });
  assert.equal(liveSameDay.summary.applied, true);
  assert.deepEqual(safetySeen.map(b => b.checkin), ['2027-01-15', '2027-01-14'], 'unexpected same-day live arrival re-quotes exact live check-in 2027-01-14');
  assert.equal(liveSameDay.tour.stops[0].hotel.nuiteeLiveRate.checkin, '2027-01-14');

  // A connecting itinerary may already carry the destination-local arrival date in the plan.
  // The last segment wins over an earlier segment and any model offset.
  const connected = structuredClone(lisTour);
  Object.assign(connected.stops[0], { arrivalDate: '2027-01-15', nights: 5 });
  connected.legs[0].providerDateEvidence = { sourceType: 'LIVE', segments: [
    { arriveLocal: '2027-01-14T22:15:00' }, { arriveLocal: '2027-01-15T08:30:00' }
  ] };
  connected.plannerV2 = { expectedOffsets: [2] };
  assert.equal(prefetchArrivalOffset(connected, connected.stops[0], 0), 1);
  const connectedBodies = [];
  await nuiteeStays.prefetchNuiteeStays(connected, q, { env: nuiteeEnv, getSecretValue: prodSecret, rateCache: new Map(),
    arrivalAwarePrefetch: true, fetch: makeFetch(connectedBodies) });
  assert.deepEqual(connectedBodies.map(b => [b.checkin, b.checkout]), [['2027-01-15', '2027-01-20']]);

});

// ---------------------------------------------------------------------------
// 3. Cross-engine destination diversity (Reproduces C$2,500 Lisbon + Lisbon-Malaga overlap)
// ---------------------------------------------------------------------------
test('V55.1-3: cross-engine destination diversity avoids Lisbon + Lisbon-Malaga overlap when a non-overlapping V1 alternative exists, and preserves overlap when inventory is limited', async () => {
  const realSearch = optimizer.search;
  try {
    // 3a. Non-overlapping alternative exists in V1 pool -> V55.1 promotes it to avoid duplicating Lisbon
    optimizer.search = async (q, o) => {
      const base = await realSearch(q, o);
      const allTours = [...(base.pool || []), ...(base.singleCityBackups || [])];
      const singles = allTours.filter(t => (t.stops || []).length === 1);
      const multis = allTours.filter(t => (t.stops || []).length >= 2);
      assert.ok(singles.length >= 2 && multis.length >= 2, 'fixture provides >=2 singles and >=2 multis');
      const v2Lisbon = structuredClone(singles[0]);
      v2Lisbon.selectionSource = 'planner-v2';
      v2Lisbon.plannerV2 = { v2Rank: 1, rankingScore: 1.2 };
      const sharedCity = v2Lisbon.stops[0].cityId;

      const v2Atlanta = structuredClone(singles.find(t => t.stops[0].cityId !== sharedCity) || singles[1]);
      v2Atlanta.selectionSource = 'planner-v2';
      v2Atlanta.plannerV2 = { v2Rank: 2, rankingScore: 1.15 };
      const atlCity = v2Atlanta.stops[0].cityId;

      const v1Overlap = structuredClone(multis[0]);
      v1Overlap.selectionSource = 'fare-map-beam';
      v1Overlap.poolRank = 1;
      v1Overlap.poolScore = 1.04;
      v1Overlap.stops[0].cityId = sharedCity;

      const v1Fresh = structuredClone(multis[1]);
      v1Fresh.selectionSource = 'fare-map-beam';
      v1Fresh.poolRank = 2;
      v1Fresh.poolScore = 1.01;
      v1Fresh.stops[0].cityId = 'porto-pt';
      v1Fresh.stops[1].cityId = 'malaga-es';
      if (v1Fresh.stops[0].cityId === sharedCity || v1Fresh.stops[0].cityId === atlCity) v1Fresh.stops[0].cityId = 'valencia-es';

      return { ...base, plannerV2Served: true, pool: [v2Lisbon, v2Atlanta, v1Overlap, v1Fresh], tours: [v2Lisbon, v2Atlanta, v1Overlap], singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
    };

    const diverseRes = await h.page({ budget: 2500, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on' },
      flights: (tour, q) => h.quoteFlights(tour, q, 260),
      hotels: (tour, q) => h.quoteHotels(tour, q, 200)
    });
    assert.equal(diverseRes.result.tours.length, 3);
    const shownCityLists = diverseRes.result.tours.map(t => (t.stops || []).map(s => s.cityId));
    const flatCities = shownCityLists.flat();
    assert.equal(new Set(flatCities).size, flatCities.length, `Expected zero cross-engine city overlap across 3 cards, got ${JSON.stringify(shownCityLists)}`);
    assert.ok((diverseRes.result.diagnostics.crossEngineDiversityPromoted || 0) >= 1 || (diverseRes.result.diagnostics.crossEngineOverlapDeferred || 0) >= 1);

    // 3b. Limited inventory (ONLY overlapping V1 candidate available) -> still shows all 3 verified trips!
    optimizer.search = async (q, o) => {
      const base = await realSearch(q, o);
      const allTours = [...(base.pool || []), ...(base.singleCityBackups || [])];
      const singles = allTours.filter(t => (t.stops || []).length === 1);
      const multis = allTours.filter(t => (t.stops || []).length >= 2);
      const v2Lisbon = structuredClone(singles[0]);
      v2Lisbon.selectionSource = 'planner-v2';
      v2Lisbon.plannerV2 = { v2Rank: 1, rankingScore: 1.2 };
      const sharedCity = v2Lisbon.stops[0].cityId;

      const v2Atlanta = structuredClone(singles.find(t => t.stops[0].cityId !== sharedCity) || singles[1]);
      v2Atlanta.selectionSource = 'planner-v2';
      v2Atlanta.plannerV2 = { v2Rank: 2, rankingScore: 1.15 };

      const v1OnlyOverlap = structuredClone(multis[0]);
      v1OnlyOverlap.selectionSource = 'fare-map-beam';
      v1OnlyOverlap.poolRank = 1;
      v1OnlyOverlap.poolScore = 1.04;
      v1OnlyOverlap.stops[0].cityId = sharedCity;

      return { ...base, plannerV2Served: true, pool: [v2Lisbon, v2Atlanta, v1OnlyOverlap], tours: [v2Lisbon, v2Atlanta, v1OnlyOverlap], singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
    };

    const limitedRes = await h.page({ budget: 2500, poolShow: '3' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_LIVE_SLOTS: '2', PLANNER_V2_QUALITY_V55: 'on' },
      flights: (tour, q) => h.quoteFlights(tour, q, 260),
      hotels: (tour, q) => h.quoteHotels(tour, q, 200)
    });
    assert.equal(limitedRes.result.tours.length, 3, 'Overlapping V1 trip is preserved when inventory is limited');
  } finally {
    optimizer.search = realSearch;
  }
});

// ---------------------------------------------------------------------------
// 4. V1 pre-verification screen (Reproduces C$2,000 CMN>LIS & C$3,000 lisbon-pt 4n)
// ---------------------------------------------------------------------------
test('V55.1-4: V1 pre-screen leaves possible same-day candidates eligible and preserves a valid fallback', async () => {
  const realSearch = optimizer.search;
  try {
    const toronto = { airportCode: 'YYZ', latitude: 43.6777, longitude: -79.6248, timezone: 'America/Toronto', countryCode: 'CA' };
    optimizer.search = async (q, o) => {
      const base = await realSearch(q, o);
      const allTours = [...(base.pool || []), ...(base.singleCityBackups || [])];
      const multis = allTours.filter(t => (t.stops || []).length >= 2);
      const singles = allTours.filter(t => (t.stops || []).length === 1);

      // Doomed V1 #1 (C$2,000 CMN>LIS): overnight YYZ->CMN with only 2 planned nights leaves 1 usable night (<2)
      const doomedCmnLis = structuredClone(multis[0]);
      doomedCmnLis.selectionSource = 'fare-map-beam';
      doomedCmnLis.origin = toronto;
      doomedCmnLis.stops[0] = { ...doomedCmnLis.stops[0], cityId: 'casablanca-ma', city: 'Casablanca', countryCode: 'MA', airportCode: 'CMN', latitude: 33.3675, longitude: -7.5899, timezone: 'Africa/Casablanca', nights: 2, arrivalDate: '2027-03-01', departureDate: '2027-03-03' };
      doomedCmnLis.stops[1] = { ...doomedCmnLis.stops[1], cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT', airportCode: 'LIS', latitude: 38.7742, longitude: -9.1342, timezone: 'Europe/Lisbon', nights: 3, arrivalDate: '2027-03-03', departureDate: '2027-03-06' };
      doomedCmnLis.legs[0] = { ...doomedCmnLis.legs[0], from: toronto, to: doomedCmnLis.stops[0], departureDate: '2027-03-01', distanceKm: 6040 };
      doomedCmnLis.legs[1] = { ...doomedCmnLis.legs[1], from: doomedCmnLis.stops[0], to: doomedCmnLis.stops[1], departureDate: '2027-03-03', distanceKm: 590 };
      doomedCmnLis.legs[2] = { ...doomedCmnLis.legs[2], from: doomedCmnLis.stops[1], to: toronto, departureDate: '2027-03-06', distanceKm: 5740 };
      doomedCmnLis.totalNights = 5;

      // Doomed V1 #2 (C$3,000 lisbon-pt 4n): 4 planned nights with overnight transatlantic flight leaves 3n -> excessive transit burden
      const doomedLis4n = structuredClone(singles[0]);
      doomedLis4n.selectionSource = 'fare-map-beam';
      doomedLis4n.origin = toronto;
      doomedLis4n.stops[0] = { ...doomedLis4n.stops[0], cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT', airportCode: 'LIS', latitude: 38.7742, longitude: -9.1342, timezone: 'Europe/Lisbon', nights: 4, arrivalDate: '2027-03-01', departureDate: '2027-03-05' };
      doomedLis4n.legs[0] = { ...doomedLis4n.legs[0], from: toronto, to: doomedLis4n.stops[0], departureDate: '2027-03-01', distanceKm: 5740, durationMinutes: 540 };
      doomedLis4n.legs[1] = { ...doomedLis4n.legs[1], from: doomedLis4n.stops[0], to: toronto, departureDate: '2027-03-05', distanceKm: 5740, durationMinutes: 560 };
      doomedLis4n.totalNights = 4;

      // Healthy V1 #3: valid 9-night European multi-city (Lisbon 5n + Malaga 4n -> 4n + 4n = 8n usable)
      const validV1 = structuredClone(multis[1] || multis[0]);
      validV1.selectionSource = 'fare-map-beam';
      validV1.origin = toronto;
      validV1.stops[0] = { ...validV1.stops[0], cityId: 'lisbon-pt', city: 'Lisbon', countryCode: 'PT', airportCode: 'LIS', latitude: 38.7742, longitude: -9.1342, timezone: 'Europe/Lisbon', nights: 5, arrivalDate: '2027-03-01', departureDate: '2027-03-06' };
      validV1.stops[1] = { ...validV1.stops[1], cityId: 'malaga-es', city: 'Malaga', countryCode: 'ES', airportCode: 'AGP', latitude: 36.6749, longitude: -4.4991, timezone: 'Europe/Madrid', nights: 4, arrivalDate: '2027-03-06', departureDate: '2027-03-10' };
      validV1.legs[0] = { ...validV1.legs[0], from: toronto, to: validV1.stops[0], departureDate: '2027-03-01', distanceKm: 5740, durationMinutes: 430, stops: 0 };
      validV1.legs[1] = { ...validV1.legs[1], from: validV1.stops[0], to: validV1.stops[1], departureDate: '2027-03-06', distanceKm: 470, durationMinutes: 85, stops: 0 };
      validV1.legs[2] = { ...validV1.legs[2], from: validV1.stops[1], to: toronto, departureDate: '2027-03-10', distanceKm: 6150, durationMinutes: 510, stops: 1 };
      validV1.totalNights = 9;

      return { ...base, plannerV2Served: true, pool: [doomedCmnLis, doomedLis4n, validV1], tours: [doomedCmnLis, validV1], singleCityBackups: [], fallbackBackups: [], rescueBackups: [] };
    };

    const checkedRoutes = [];
    const res = await h.page({ budget: 3000, poolShow: '1' }, {
      plannerV2Team: 'offline-team-fixture',
      env: { FARE_MAP_FALLBACK_TIERS: 'on', PLANNER_V2_QUALITY_V55: 'on' },
      flights: (tour, q) => {
        checkedRoutes.push((tour.stops || []).map(s => s.cityId).join('>'));
        return h.quoteFlights(tour, q, 250);
      },
      hotels: (tour, q) => h.quoteHotels(tour, q, 180)
    });
    assert.equal(res.result.diagnostics.v1PreScreened?.skipped, undefined);
    assert.ok(checkedRoutes.includes('casablanca-ma>lisbon-pt') || checkedRoutes.includes('lisbon-pt'),
      'Geometry-only overnight prediction must not exclude both alternatives before live evidence');
    assert.equal(res.result.tours.length, 1, 'Valid V1 multi-city alternative verified and returned');
  } finally {
    optimizer.search = realSearch;
  }
});

// ---------------------------------------------------------------------------
// 5. Team-scoped FARE_MAP_DEADLINE_SCHEDULER (Reproduces C$2,000 TIA>FRA late start)
// ---------------------------------------------------------------------------
test('V55.1-5: FARE_MAP_DEADLINE_SCHEDULER is strictly scoped to authenticated team lane and skips late 2-city Round 2 checks', async () => {
  const runCase = async (plannerV2Team) => {
    let attempts = 0;
    return h.page({ budget: 2000, poolShow: '1' }, {
      plannerV2Team,
      env: { FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_DEADLINE_SCHEDULER: 'on', FARE_MAP_VERIFICATION_BUDGET: '20/9000' },
      flights: async (tour, q) => {
        attempts++;
        if (attempts <= 3) {
          await new Promise(r => setTimeout(r, 35));
          return { tour, summary: { applied: false, reason: 'ignav-no-fares' } };
        }
        return h.quoteFlights(tour, q, 260);
      },
      hotels: (tour, q) => h.quoteHotels(tour, q, 150)
    });
  };
  const pub = await runCase(undefined);
  assert.equal(pub.result.diagnostics.deadlineSchedulerSkipped || 0, 0, 'Public search ignores FARE_MAP_DEADLINE_SCHEDULER');

  const team = await runCase('offline-team-fixture');
  assert.ok((team.result.diagnostics.deadlineSchedulerSkipped || 0) >= 1, 'Authenticated team search skips doomed late 2-city Round 2 candidates');
});

// ---------------------------------------------------------------------------
// 6. Pre-upgrade verified baseline + measurable improvement proof
// ---------------------------------------------------------------------------
test('V55.1-6: topUpBestUse preserves originalVerifiedBaseline and records measurable hotel improvement evidence', async () => {
  const res = await h.page({ budget: 3000, poolShow: '1' }, {
    plannerV2Team: 'offline-team-fixture',
    env: {
      FARE_MAP_FALLBACK_TIERS: 'on',
      FARE_MAP_BEST_USE_TOPUP: 'on',
      FARE_MAP_ADAPTIVE_UPGRADE: 'on'
    },
    flights: (tour, q) => h.quoteFlights(tour, q, 260),
    hotels: (tour, q, opts) => {
      const upgraded = Boolean(opts?.upgradePolicy);
      const amount = upgraded ? 520 : 320;
      const observedAt = new Date().toISOString();
      const stops = tour.stops.map(stop => {
        const stayUsd = Math.round(amount * 0.735);
        const nightlyUsd = stayUsd / Math.max(1, Number(stop.nights) || 1);
        const { pricingIntegrity: _oldPi, ...restHotel } = stop.hotel || {};
        return {
          ...stop,
          hotel: {
            ...restHotel,
            name: upgraded ? 'Grand Boutique Hotel' : 'Budget Inn',
            provider: 'nuitee',
            rating: upgraded ? 8.8 : 7.7,
            livePriceVerified: true,
            estimatedStayUsd: stayUsd,
            totalStayUsd: stayUsd,
            estimatedNightlyUsd: nightlyUsd,
            ...(upgraded ? { budgetUpgrade: { extraUsd: Math.round((520 - 320) * 0.735) } } : {}),
            nuiteeLiveRate: {
              sourceType: 'LIVE',
              privateRoom: true,
              amount,
              currency: 'CAD',
              totalUsd: stayUsd,
              rating: upgraded ? 8.8 : 7.7,
              refundableTag: upgraded ? 'RFN' : 'NRFN',
              boardName: upgraded ? 'Breakfast Included' : 'Room Only',
              observedAt,
              checkin: stop.arrivalDate,
              checkout: stop.departureDate,
              payAtHotelAmount: 0
            }
          }
        };
      });
      const { applyTravellerPricingToTour } = require('../../backend/services/domain/pricing/traveller-pricing');
      return { tour: applyTravellerPricingToTour({ ...tour, stops }, q), summary: { applied: true } };
    }
  });

  assert.equal(res.result.tours.length, 1);
  const tour = res.result.tours[0];
  assert.ok(tour.originalVerifiedBaseline, 'originalVerifiedBaseline preserved before topUpBestUse');
  assert.ok(tour.upgradeEvidence, 'upgradeEvidence attached after topUpBestUse');
  assert.equal(tour.upgradeEvidence.kind, 'best-use-topup');
  assert.ok(tour.upgradeEvidence.priceDeltaDisplay > 0, 'positive price delta recorded in display currency');
  assert.ok(tour.upgradeEvidence.priceDeltaUsd > 0, 'positive price delta recorded in USD');
  assert.ok(tour.upgradeEvidence.improvements.ratingDelta >= 1.0, `rating delta >= 1.0 (got ${tour.upgradeEvidence.improvements.ratingDelta})`);
  assert.ok(tour.upgradeEvidence.improvements.gainedRefundableStays >= 1, 'gained refundable stays counted');
  assert.ok(tour.upgradeEvidence.improvements.gainedBreakfastStays >= 1, 'gained breakfast stays counted');
  assert.ok(tour.originalVerifiedBaseline.exactTotal < tour.displayBudget.lineItems.exactTotal, 'baseline exactTotal strictly below upgraded exactTotal');

  // Verify analytics-v1 exports the preserved baseline + upgrade deltas
  const rec = analyticsV1._internal.recommendation(tour, 's_v55_1_upg', 1);
  assert.equal(rec.verified.upgraded, true);
  assert.equal(rec.verified.originalLiveTotal, tour.originalVerifiedBaseline.exactTotal);
  assert.equal(rec.verified.upgradeDeltaDisplay, tour.upgradeEvidence.priceDeltaDisplay);
  assert.equal(rec.verified.upgradeRatingDelta, tour.upgradeEvidence.improvements.ratingDelta);
  assert.equal(rec.verified.upgradeGainedRefundable, tour.upgradeEvidence.improvements.gainedRefundableStays);
  assert.equal(rec.verified.upgradeGainedBreakfast, tour.upgradeEvidence.improvements.gainedBreakfastStays);
});

test('budget hardening keeps Toronto safeguards continuous without enabling them for public traffic', async () => {
  const { torontoPolicy, budgetHardeningOn } = require('../../backend/services/domain/live-fares/verification-session');
  const env = { FARE_MAP_BUDGET_HARDENING: 'on', FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_VERIFICATION_BUDGET: '20' };
  for (const budget of [1000,2500,3000,3999,4000,4001,5000,7500,10000]) {
    const query = { origin: 'Toronto (YYZ)', currency: 'CAD', budget };
    assert.equal(torontoPolicy(query, null, env, true).protectedMinor, budget * 90);
    assert.equal(Boolean(torontoPolicy(query, null, env)), budget <= 4000);
  }
  assert.equal(budgetHardeningOn(env, ''), false);
  const wrongRooms = await h.page({ budget: 5000, poolShow: '3' }, {
    env, plannerV2Team: 'offline-team',
    hotels(tour, q, options) {
      assert.equal(options.requirePrivateRoom, true);
      assert.equal(options.requireRepairEvidence, true);
      const quote = h.quoteHotels(tour, q);
      for (const stop of quote.tour.stops) stop.hotel.nuiteeLiveRate.privateRoom = false;
      return quote;
    }
  });
  assert.equal(wrongRooms.result.tours.length, 0);
  const fixed = await h.page({ budget: 5000, departureDate: '2027-03-22', returnDate: '2027-03-29' }, {
    env, plannerV2Team: 'offline-team',
    flights() { assert.fail('a displaced fixed-date candidate must never reach transport'); }
  });
  assert.equal(fixed.result.tours.length, 0);
  const publicPage = await h.page({ budget: 5000 }, {
    env, hotels(tour, q, options) {
      assert.equal(options.requirePrivateRoom, false);
      return h.quoteHotels(tour, q);
    }
  });
  assert.equal(publicPage.result.diagnostics.budgetHardening, undefined);
});

test('concurrent candidates retain the complete allowance for an exact-date hotel correction', async () => {
  const session = createVerificationSession({ maxSends: 7, deadlineMs: 3000 });
  const complete = count => ({ verifyFlights: async (_, v) => {
    for (let i=0; i<count; i++) v.beginSend('ignav').finish('response');
    return { ready: true };
  }, verifyStays: async (_, result, v) => {
    const corrected = v.beginSend('nuitee');
    if (corrected.blocked) return { reason: corrected.blocked };
    corrected.finish('response');
    return { ok: true };
  } });
  try {
    const first = session.verify({}, { ...complete(4), maxCandidateSends: 4 });
    const fallback = session.verify({}, { ...complete(2), maxCandidateSends: 3 });
    assert.equal((await first).reason, 'verification-provider-budget');
    assert.equal((await fallback).ok, true);
    assert.equal(session.remainingSends(), 0);
  } finally { session.close(); }
});
