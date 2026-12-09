'use strict';
// GV-V54-RC2: Realistic Serving-Path Offline Replay Benchmark.
//
// Calls the ACTUAL serving entry point (`getGeneratedTour` in generated-tour.js) with:
//   - Real V1 and Planner V2 + Hybrid V2 engines (`currentOrPlannerV2`, `v2-optimizer`, `verificationPlanner.plan`)
//   - Real `ignav-fare-cache.js` + `ignav-live-fares.js` (instrumented mock fetchFn: measures exact sends, hits, joins)
//   - Real `nuitee-live-stays.js` with `PLANNER_V2_HOTEL_PREFETCH=on` (instrumented mock fetch)
//   - Real `evaluateTour` final feasibility guard and protected-budget/currency/party guards
//   - Realistic latencies, deterministic price drift, and occasional injected provider failures/timeouts
//   - Independent experience-quality metric (STRICTLY excluding budget-utilization fit)
//   - Equal displayed-card-count comparisons (guest want=1, member want=3, and matched card-count subset)
//
// STRICT SEPARATION: 100% offline mocked providers. Zero network calls. Zero paid API requests.
//
// Usage: node tests/performance/v54-serving-path-replay.cjs [--save]
const fs = require('node:fs');
const path = require('node:path');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { applyIgnavLiveFares: realApplyIgnavLiveFares } = require('../../backend/services/domain/live-fares/ignav-live-fares');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const fareCache = require('../../backend/services/domain/live-fares/ignav-fare-cache');
const W = require('./v2-world.cjs');

const SAVE = process.argv.includes('--save');
const MONTH = '2027-01';
const FX = { CAD: 1.36, USD: 1.0, GBP: 0.79, EUR: 0.92 };

// Re-stamp synthetic world rows and calendar cells to "observed 1 hour ago" so generated-tour's live clock sees fresh priors.
function freshCalendar(world, freshIso) {
  const src = world.calendar().matrix;
  const dst = createCalendarMatrix();
  for (const pair of src.pairs()) {
    const [from, to] = pair.split('>');
    for (const c of src.datesFor(from, to)) dst.put({ ...c, observedAt: freshIso });
  }
  return dst;
}
function freshReadRoutes(world, freshIso) {
  const ttlSec = Math.floor(Date.now() / 1000) + 7 * 86400;
  return async (origin, month) => {
    const rows = await world.readRoutes(origin, month);
    return (rows || []).map(r => ({ ...r, observedAt: freshIso, ttl: ttlSec }));
  };
}

// Build a deterministic 12-case cohort covering guest & member, solo/couple/family, low/mid/high budgets,
// fixed dates, and 4 origins (YYZ, LHR, DXB, JFK), mirroring Dec 8 production traffic patterns.
function buildCases() {
  return [
    { id: 'YYZ|2200|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 2200, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'YYZ|3500|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'YYZ|5500|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 5500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'YYZ|8000|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 8000, currency: 'CAD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'YYZ|5000|CAD|couple', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 5000, currency: 'CAD', adults: 2, month: MONTH }, highBudget: true },
    { id: 'YYZ|7500|CAD|family', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 7500, currency: 'CAD', adults: 2, children: 2, month: MONTH }, highBudget: true },
    { id: 'LHR|1800|GBP|solo', origin: 'London (LHR)', query: { origin: 'London (LHR)', budget: 1800, currency: 'GBP', adults: 1, month: MONTH }, highBudget: false },
    { id: 'LHR|3500|GBP|couple', origin: 'London (LHR)', query: { origin: 'London (LHR)', budget: 3500, currency: 'GBP', adults: 2, month: MONTH }, highBudget: true },
    { id: 'JFK|1500|USD|solo', origin: 'New York (JFK)', query: { origin: 'New York (JFK)', budget: 1500, currency: 'USD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'JFK|4200|USD|solo', origin: 'New York (JFK)', query: { origin: 'New York (JFK)', budget: 4200, currency: 'USD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'DXB|5000|USD|solo', origin: 'Dubai (DXB)', query: { origin: 'Dubai (DXB)', budget: 5000, currency: 'USD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'YYZ|3200|CAD|fixed7d', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 3200, currency: 'CAD', adults: 1, departureDate: `${MONTH}-10`, nights: 7 }, highBudget: false }
  ];
}

// Deterministic hash in [0, 1) for repeatable price drift & fault injection.
function unitHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

// Build instrumented mock Ignav fetchFn + Nuitée fetch for one world, with realistic drift, latency, and faults.
function createMockProviders(world, { injectFaultRate = 0.08, delayMs = 4 } = {}) {
  const stats = { ignavHttpCalls: 0, ignavFailures: 0, nuiteeHttpCalls: 0, nuiteeFailures: 0 };
  const cityByName = new Map();
  for (const c of world.cities) {
    const name = String(c.name || c.row?.unifiedRegistry?.displayName || c.code).toLowerCase();
    cityByName.set(name, c);
  }
  const posByCode = new Map([[world.origin.code, world.origin.pos], ...world.cities.map(c => [c.code, { latitude: c.latitude, longitude: c.longitude }])]);

  const ignavFetch = async (url, init) => {
    stats.ignavHttpCalls++;
    if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
    const body = JSON.parse(init?.body || '{}');
    const seg = (body.segments || body.legs || [])[0] || {};
    const orig = seg.origin || body.origin || world.origin.code;
    const dest = seg.destination || body.destination || 'LIS';
    const date = seg.departure_date || body.departure_date || `${MONTH}-10`;
    const adults = Number(body.adults) || 1;
    const children = Array.isArray(body.children) ? body.children.length : (Number(body.children) || 0);
    const party = adults + children;
    const marketToCur = { CA: 'CAD', US: 'USD', GB: 'GBP', UK: 'GBP', EU: 'EUR', DE: 'EUR', FR: 'EUR', ES: 'EUR', PT: 'EUR', AE: 'AED' };
    const cur = String(body.currency || marketToCur[String(body.market || '').toUpperCase()] || 'CAD').toUpperCase();
    const fx = FX[cur] || 1.36;
    const seed = unitHash(`ignav|${orig}|${dest}|${date}`);
    if (seed < injectFaultRate) {
      stats.ignavFailures++;
      return { ok: false, status: 503, text: async () => JSON.stringify({ error: 'temporary_unavailable' }) };
    }
    const mapCode = c => (world.origin.homeCodes?.has?.(c) || c === world.origin.code ? world.origin.code : c);
    const wOrig = mapCode(orig), wDest = mapCode(dest);
    const hasCoords = c => c === world.origin.code || world.byCode?.has(c);
    const km = (hasCoords(wOrig) && hasCoords(wDest)) ? (world.dist(wOrig, wDest) || 2200) : 2200;
    const flightObj = (hasCoords(wOrig) && hasCoords(wDest)) ? world.flight(wOrig, wDest, date) : null;
    const rawUsd = typeof flightObj === 'number' ? flightObj : Number(flightObj?.priceUsd ?? flightObj?.usd ?? NaN);
    const drift = 0.94 + seed * 0.22;
    const perAdultUsd = Number.isFinite(rawUsd) && rawUsd > 0 ? rawUsd * drift : Math.round((130 + km * 0.075) * drift);
    const partyTotalAmount = Math.round(perAdultUsd * party * fx);
    const durMin = Math.max(70, (hasCoords(wOrig) && hasCoords(wDest) ? Number(world.duration(wOrig, wDest)) : 0) || Math.round(70 + km / 12.2));
    const stops = Math.min(1, Number((hasCoords(wOrig) && hasCoords(wDest) ? world.stops(wOrig, wDest) : null) ?? (km > 5200 ? 1 : 0)));
    const eastboundLong = km > 4500 && ((posByCode.get(wDest)?.longitude || 0) - (posByCode.get(wOrig)?.longitude || 0)) > 40;
    const depHour = eastboundLong ? 21 : 9;
    const depMs = Date.parse(`${date}T${String(depHour).padStart(2, '0')}:00:00Z`);
    const fmtLocal = ms => new Date(ms).toISOString().slice(0, 19);
    const depLocal = fmtLocal(depMs);
    const arrMs = eastboundLong ? Math.max(depMs + durMin * 60000, Date.parse(`${date}T00:00:00Z`) + 86400_000 + 8 * 3600_000) : depMs + durMin * 60000;
    const arrLocal = fmtLocal(arrMs);
    const mid1Ms = depMs + Math.round((arrMs - depMs) * 0.45);
    const mid2Ms = mid1Ms + 90 * 60000;
    const segs = stops === 0
      ? [{ marketing_carrier_code: 'AC', flight_number: '801', departure: { airport: orig, local_time: depLocal }, arrival: { airport: dest, local_time: arrLocal } }]
      : [
          { marketing_carrier_code: 'AC', flight_number: '801', departure: { airport: orig, local_time: depLocal }, arrival: { airport: 'LHR', local_time: fmtLocal(mid1Ms) } },
          { marketing_carrier_code: 'LH', flight_number: '402', departure: { airport: 'LHR', local_time: fmtLocal(mid2Ms) }, arrival: { airport: dest, local_time: arrLocal } }
        ];
    const resp = {
      observed_at: new Date().toISOString(),
      itineraries: [{
        ignav_id: `mock-${orig}-${dest}-${date}-${party}`,
        price: { amount: partyTotalAmount, currency: cur, status: 'verified' },
        outbound: { carrier: 'Air Canada', duration_minutes: durMin, stops, segments: segs }
      }]
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(resp) };
  };

  const nuiteeFetch = async (url, init) => {
    stats.nuiteeHttpCalls++;
    if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
    const body = JSON.parse(init?.body || '{}');
    const cityName = String(body.cityName || '').toLowerCase();
    const city = cityByName.get(cityName);
    const checkin = body.checkin || `${MONTH}-10`;
    const checkout = body.checkout || `${MONTH}-14`;
    const nights = Math.max(1, Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86400_000));
    const rooms = Math.max(1, Array.isArray(body.occupancies) ? body.occupancies.length : 1);
    const cur = String(body.currency || (body.market === 'GB' ? 'GBP' : body.market === 'US' ? 'USD' : 'CAD')).toUpperCase();
    const fx = FX[cur] || 1.36;
    const seed = unitHash(`nuitee|${cityName}|${checkin}`);
    if (seed < injectFaultRate * 0.5) {
      stats.nuiteeFailures++;
      return { ok: false, status: 502, text: async () => '{}' };
    }
    const worldNightly = city ? world.hotel(city.code, 'standard', checkin) : null;
    const baseNightlyUsd = Number.isFinite(worldNightly) ? worldNightly : 95;
    const stdTotal = Math.round(baseNightlyUsd * (0.95 + seed * 0.18) * nights * rooms * fx);
    const comfTotal = Math.round(stdTotal * 1.28);
    const makeHotel = (id, name, rating, amount) => ({
      hotel: { id, name, rating, starRating: rating >= 8.4 ? 4 : 3, main_photo: `https://example.com/${id}.jpg`, address: `${body.cityName} Centre` },
      rate: {
        hotelId: id,
        roomTypes: [{
          offerId: `offer-${id}-${checkin}`,
          offerRetailRate: { amount, currency: cur },
          rates: Array.from({ length: rooms }, () => ({
            name: 'Private Standard Room',
            boardName: rating >= 8.4 ? 'Breakfast Included' : 'Room Only',
            cancellationPolicies: { refundableTag: 'RFN' },
            retailRate: { total: [{ amount: Math.round(amount / rooms), currency: cur }], taxesAndFees: [] }
          }))
        }]
      }
    });
    const h1 = makeHotel(`h1-${city?.code || 'x'}`, `${body.cityName} Central Inn`, 7.9, stdTotal);
    const h2 = makeHotel(`h2-${city?.code || 'x'}`, `${body.cityName} Grand Hotel`, 8.7, comfTotal);
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: [h1.rate, h2.rate], hotels: [h1.hotel, h2.hotel] })
    };
  };

  return { ignavFetch, nuiteeFetch, stats };
}

// Independent experience-quality score (STRICTLY excludes budget utilization / budget-fit!).
// Combines: destination-local useful nights/hours, stop quality, connection cleanliness, multi-city richness,
// and hotel quality rating, returning both absolute value and marginal value per USD.
function independentValue(tour, world) {
  const stops = Array.isArray(tour?.stops) ? tour.stops : [];
  const legs = Array.isArray(tour?.legs) ? tour.legs : [];
  if (!stops.length) return { value: 0, usefulNights: 0, avgStopsPerLeg: 0, hotelRating: 0, valuePer1000Usd: 0 };
  const totalNights = stops.reduce((s, st) => s + Math.max(0, Number(st.nights) || 0), 0);
  const minStopNights = Math.min(...stops.map(st => Math.max(0, Number(st.nights) || 0)));
  const legStops = legs.map(l => Number(l.stops ?? l.transfers ?? 0));
  const avgStopsPerLeg = legStops.length ? legStops.reduce((a, b) => a + b, 0) / legStops.length : 0;
  const nonstopShare = legStops.length ? legStops.filter(s => s === 0).length / legStops.length : 0;
  const ratings = stops.map(st => Number(st.hotel?.rating || st.hotel?.nuiteeLiveRate?.rating || 7.8));
  const hotelRating = ratings.reduce((a, b) => a + b, 0) / ratings.length;
  const originCountry = String(world.origin.country || '').toUpperCase();
  const intl = stops.some(st => String(st.countryCode || '').toUpperCase() && String(st.countryCode || '').toUpperCase() !== originCountry);
  const multiCity = stops.length >= 2;

  // Independent quality components (0..1 scale each, zero budget-spend term):
  const stayAdequacy = Math.min(1, totalNights / 8) * 0.55 + Math.min(1, minStopNights / 3) * 0.45;
  const flightEase = 0.55 * nonstopShare + 0.45 * Math.max(0, 1 - avgStopsPerLeg * 0.5);
  const hotelScore = Math.max(0, Math.min(1, (hotelRating - 6.0) / 3.5));
  const breadth = (intl ? 0.55 : 0.20) + (multiCity ? 0.45 : 0.15);
  const value = Number((0.35 * stayAdequacy + 0.25 * flightEase + 0.20 * hotelScore + 0.20 * breadth).toFixed(4));
  const totalUsd = Number(tour?.estimatedTotalUsd) || Number(tour?.displayBudget?.lineItems?.exactTotal) / (FX[tour?.displayBudget?.currency] || 1) || 1;
  return {
    value,
    usefulNights: totalNights,
    minStopNights,
    avgStopsPerLeg: Number(avgStopsPerLeg.toFixed(2)),
    nonstopShare: Number(nonstopShare.toFixed(2)),
    hotelRating: Number(hotelRating.toFixed(2)),
    international: intl,
    multiCity,
    valuePer1000Usd: Number((value / Math.max(0.2, totalUsd / 1000)).toFixed(4))
  };
}

// Verify hard invariants on every returned tour: protected budget, currency match, party match, live-priced, feasible.
function verifyInvariants(tour, query) {
  const violations = [];
  const db = tour?.displayBudget;
  if (!db) { violations.push('missing-display-budget'); return violations; }
  if (String(db.currency || '').toUpperCase() !== String(query.currency || 'CAD').toUpperCase()) violations.push('currency-mismatch');
  if (db.affordabilityStatus === 'over-protected-budget') violations.push('over-protected-budget');
  const exactTotal = db.lineItems?.exactTotal;
  const protectedBudget = Number(query.budget) * 0.9;
  if (Number.isFinite(exactTotal) && exactTotal > protectedBudget + 1) violations.push(`exceeds-protected-budget:${exactTotal}>${protectedBudget}`);
  const legs = tour.legs || [];
  if (!legs.length || !legs.every(l => l.liveFareVerified === true)) violations.push('unverified-flight-leg');
  const stops = tour.stops || [];
  if (!stops.length || !stops.every(s => s.hotel?.livePriceVerified === true)) violations.push('unverified-hotel-stop');
  if (query.departureDate && legs[0]?.departureDate && legs[0].departureDate !== query.departureDate) violations.push('departure-date-mismatch');
  return violations;
}

const BASE_ENV = {
  ENABLE_GENERATED_TOUR_651A: 'true',
  ENABLE_FARE_MAP_OPTIMIZER: 'true',
  ENABLE_IGNAV_FLIGHTS: 'true',
  IGNAV_API_KEY: 'offline-replay-key',
  IGNAV_FARE_COALESCE: 'on',
  ENABLE_NUITEE_LIVE_STAYS: 'true',
  NUITEE_SECRET_ID: 'offline-replay-secret',
  NUITEE_WHITELABEL_DOMAIN: 'globevoy.nuitee.link',
  NUITEE_REQUIRE_FEE_EVIDENCE: 'on',
  FARE_MAP_VISITOR_VARIETY: 'on',
  FARE_MAP_VERIFICATION_STAGE1: 'on',
  FARE_MAP_FALLBACK_TIERS: 'on',
  FARE_MAP_AVAILABILITY_FIRST: 'on',
  FARE_MAP_GUEST_ORDER: 'on',
  FARE_MAP_ABROAD_BACKUPS: 'on',
  FARE_MAP_VERIFICATION_BUDGET: '20',
  PLANNER_V2_LIVE_SLOTS: '2',
  PLANNER_V2_HOTEL_PREFETCH: 'on',
  PLANNER_V2_DEADLINE_MS: '4000',
  PLANNER_V2_LIVE_DEADLINE_MS: '20000'
};

const ARMS = [
  { name: 'V1_prod_baseline', env: {}, plannerV2Mode: 'off', plannerV2Team: false },
  { name: 'V2_prev_hybrid', env: { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_HYBRID: 'on' }, plannerV2Mode: 'on', plannerV2Team: true },
  { name: 'V54_hybrid_v2', env: { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_HYBRID: 'on', PLANNER_V2_QUALITY_V54: 'on', FARE_MAP_TARGET_BAND: '80-86' }, plannerV2Mode: 'on', plannerV2Team: true },
  { name: 'V54_hybrid_adaptive_guest', env: { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_HYBRID: 'on', PLANNER_V2_QUALITY_V54: 'on', FARE_MAP_TARGET_BAND: '80-86', FARE_MAP_GUEST_ADAPTIVE_ROUND: 'on' }, plannerV2Mode: 'on', plannerV2Team: true }
];

async function runArm(arm, cases, want) {
  const prevFlag = process.env.ENABLE_GENERATED_TOUR_651A;
  process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const rows = [];
  const tArm0 = Date.now();
  try {
    for (const c of cases) {
      // Fresh world, fresh fare cache, fresh provider counters per case (zero cross-arm leakage).
      fareCache._internal.memory.clear();
      const nowMs = Date.now();
      const freshIso = new Date(nowMs - 3600_000).toISOString();
      const world = W.createWorld({ id: c.id, origin: c.origin, month: MONTH });
      const calMatrix = freshCalendar(world, freshIso);
      const readRoutes = freshReadRoutes(world, freshIso);
      const mock = createMockProviders(world, { injectFaultRate: 0.08, delayMs: 4 });
      const reqGuard = ignav._internal.createGuard();
      const env = { ...BASE_ENV, ...arm.env };
      const telemetry = [];
      const query = { ...c.query, pool: '1', poolShow: String(want), gid: `replay-${c.id}` };
      const t0 = Date.now();
      const res = await getGeneratedTour(query, {
        env,
        now: nowMs,
        plannerV2Mode: arm.plannerV2Mode,
        plannerV2Team: arm.plannerV2Team,
        calendarMatrix: calMatrix,
        fareMap: {
          env,
          now: nowMs,
          readRoutes,
          tableName: ''
        },
        // Real ignav-live-fares (with real ignav-fare-cache + ignav.js) & real nuitee-live-stays + PLANNER_V2_HOTEL_PREFETCH!
        applyIgnavLiveFares: (tour, q, o) => realApplyIgnavLiveFares(tour, q, { ...o, fetchFn: mock.ignavFetch, sharedCache: false, requestGuard: reqGuard }),
        fetch: mock.nuiteeFetch,
        getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_replay_key_0000' }),
        onVerification: d => telemetry.push(d)
      });
      const elapsedMs = Date.now() - t0;
      const tours = (Array.isArray(res?.tours) && res.tours.length ? res.tours : res?.tour ? [res.tour] : []).slice(0, want);
      const vals = tours.map(t => independentValue(t, world));
      const allViolations = tours.flatMap(t => verifyInvariants(t, query));
      const uniqueCities = new Set(tours.flatMap(t => (t.stops || []).map(s => s.cityId || s.city)));
      const head = tours[0] || null;
      const headSpendShare = head?.displayBudget?.lineItems?.exactTotal ? head.displayBudget.lineItems.exactTotal / (Number(c.query.budget) * 0.9) : 0;
      const distinctLegs = new Set(tours.flatMap(t => (t.legs || []).map(l => `${l.fromCode || l.from?.code}>${l.toCode || l.to?.code}|${l.departureDate}`))).size;
      const adaptiveUsed = res?.diagnostics?.guestAdaptiveRoundWidth === 2;
      const verif = telemetry.at(-1) || {};
      rows.push({
        id: c.id,
        highBudget: c.highBudget,
        shownCount: tours.length,
        headRoute: head ? (head.stops || []).map(s => s.cityId || s.city).join('>') : null,
        headMultiCity: head ? (head.stops || []).length >= 2 : false,
        anyMultiCity: tours.some(t => (t.stops || []).length >= 2),
        headSpendShare: Number(headSpendShare.toFixed(3)),
        avgIndepValue: vals.length ? Number((vals.reduce((a, v) => a + v.value, 0) / vals.length).toFixed(4)) : 0,
        headIndepValue: vals[0]?.value ?? 0,
        headValuePer1k: vals[0]?.valuePer1000Usd ?? 0,
        headUsefulNights: vals[0]?.usefulNights ?? 0,
        headNonstopShare: vals[0]?.nonstopShare ?? 0,
        ignavHttpCalls: mock.stats.ignavHttpCalls,
        ignavFailures: mock.stats.ignavFailures,
        nuiteeHttpCalls: mock.stats.nuiteeHttpCalls,
        nuiteeFailures: mock.stats.nuiteeFailures,
        distinctLegsShown: distinctLegs,
        uniqueDestinations: [...uniqueCities],
        cacheAttribution: verif.cache || null,
        adaptiveWidth2: adaptiveUsed,
        violations: allViolations,
        elapsedMs
      });
    }
  } finally {
    if (prevFlag === undefined) delete process.env.ENABLE_GENERATED_TOUR_651A;
    else process.env.ENABLE_GENERATED_TOUR_651A = prevFlag;
  }
  const n = rows.length;
  const withResult = rows.filter(r => r.shownCount > 0);
  const totalShown = rows.reduce((s, r) => s + r.shownCount, 0);
  const totalIgnav = rows.reduce((s, r) => s + r.ignavHttpCalls, 0);
  const totalNuitee = rows.reduce((s, r) => s + r.nuiteeHttpCalls, 0);
  const hb = withResult.filter(r => r.highBudget);
  const uniqueHeadRoutes = new Set(withResult.map(r => r.headRoute)).size;
  const totalViolations = rows.reduce((s, r) => s + r.violations.length, 0);
  const latencies = rows.map(r => r.elapsedMs).sort((a, b) => a - b);
  const p90Ms = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.9))] || 0;
  return {
    arm: arm.name,
    want,
    cases: n,
    successRate: `${withResult.length}/${n}`,
    totalDisplayedCards: totalShown,
    avgCardsPerSearch: Number((totalShown / n).toFixed(2)),
    headMultiCityRate: withResult.length ? Number((withResult.filter(r => r.headMultiCity).length / withResult.length * 100).toFixed(1)) : 0,
    anyMultiCityRate: withResult.length ? Number((withResult.filter(r => r.anyMultiCity).length / withResult.length * 100).toFixed(1)) : 0,
    uniqueHeadRoutes,
    highBudgetSpendSharePct: hb.length ? Number((hb.reduce((s, r) => s + r.headSpendShare, 0) / hb.length * 100).toFixed(1)) : 0,
    avgIndepExperience: withResult.length ? Number((withResult.reduce((s, r) => s + r.avgIndepValue, 0) / withResult.length).toFixed(4)) : 0,
    avgValuePer1kUsd: withResult.length ? Number((withResult.reduce((s, r) => s + r.headValuePer1k, 0) / withResult.length).toFixed(4)) : 0,
    avgUsefulNights: withResult.length ? Number((withResult.reduce((s, r) => s + r.headUsefulNights, 0) / withResult.length).toFixed(2)) : 0,
    ignavPerSearch: Number((totalIgnav / n).toFixed(2)),
    ignavPerDisplayedCard: totalShown ? Number((totalIgnav / totalShown).toFixed(2)) : 0,
    nuiteePerSearch: Number((totalNuitee / n).toFixed(2)),
    adaptiveWidth2Triggers: rows.filter(r => r.adaptiveWidth2).length,
    violations: totalViolations,
    p90Ms,
    armMs: Date.now() - tArm0,
    rows
  };
}

async function main() {
  const cases = buildCases();
  const results = { generatedAt: new Date().toISOString(), mode: 'offline-serving-path-replay', cases: cases.length, guest: [], member: [], equalCardComparison: {} };
  for (const arm of ARMS) results.guest.push(await runArm(arm, cases, 1));
  for (const arm of ARMS.slice(0, 3)) results.member.push(await runArm(arm, cases, 3));

  // Equal displayed-card comparison for member arm: filter to cases where V1 and V54 displayed the SAME number of cards.
  const v1m = results.member.find(x => x.arm === 'V1_prod_baseline');
  const v54m = results.member.find(x => x.arm === 'V54_hybrid_v2');
  if (v1m && v54m) {
    const matched = [];
    for (let i = 0; i < cases.length; i++) {
      const a = v1m.rows[i], b = v54m.rows[i];
      if (a.shownCount > 0 && a.shownCount === b.shownCount) matched.push({ id: a.id, cards: a.shownCount, v1Ignav: a.ignavHttpCalls, v54Ignav: b.ignavHttpCalls, v1Val: a.avgIndepValue, v54Val: b.avgIndepValue });
    }
    const cards = matched.reduce((s, m) => s + m.cards, 0);
    const v1Calls = matched.reduce((s, m) => s + m.v1Ignav, 0);
    const v54Calls = matched.reduce((s, m) => s + m.v54Ignav, 0);
    results.equalCardComparison = {
      matchedCases: matched.length,
      totalMatchedCards: cards,
      v1IgnavPerCard: cards ? Number((v1Calls / cards).toFixed(2)) : null,
      v54IgnavPerCard: cards ? Number((v54Calls / cards).toFixed(2)) : null,
      v1AvgIndepExp: matched.length ? Number((matched.reduce((s, m) => s + m.v1Val, 0) / matched.length).toFixed(4)) : null,
      v54AvgIndepExp: matched.length ? Number((matched.reduce((s, m) => s + m.v54Val, 0) / matched.length).toFixed(4)) : null
    };
  }

  const compact = xs => xs.map(({ rows, ...summary }) => summary);
  console.log(JSON.stringify({
    mode: results.mode,
    cases: results.cases,
    guest: compact(results.guest),
    member: compact(results.member),
    equalCardComparison: results.equalCardComparison
  }, null, 2));

  if (SAVE) {
    const outPath = path.join(__dirname, '..', '..', '.cache', 'v54-serving-path-replay.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  }
}

main().catch(err => { console.error(err); process.exit(1); });
