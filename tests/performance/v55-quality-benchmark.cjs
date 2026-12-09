'use strict';
// GV-QUALITY-V55: Cache-Enabled Serving-Path Replay Benchmark.
//
// Runs the ACTUAL serving path (`getGeneratedTour`) with:
//   - REAL `ignav-fare-cache.js` enabled (`fareCache: true, sharedCache: false`) so memory hits,
//     in-flight request coalescing, and detached `verification.signal` are genuinely exercised!
//   - REAL `nuitee-live-stays.js` + `PLANNER_V2_HOTEL_PREFETCH=on`
//   - Realistic AWS `PI#city` + `MEM#hotel` city-level price gaps (modeled directly on the audited
//     Dec 8 AWS ratios: BCN 2.52x, NYC 2.86x, MAD 2.14x, OPO 1.29x, GDL 0.77x, etc.) so V1,
//     existing Hybrid V2, V54, and V55 face the exact real-world hotel mismatch seen in production!
//   - Multi-origin cohort: Toronto C$1,500–C$10,000 + London (LHR), New York (JFK), Dubai (DXB)
//   - Independent experience quality (NO budget-fit term) + hard invariant verification (0 violations)
//
// 100% offline mocked providers. Zero network calls. Zero paid API requests.
//
// Usage: node tests/performance/v55-quality-benchmark.cjs [--save]

const fs = require('node:fs');
const path = require('node:path');
const { getGeneratedTour } = require('../../backend/services/domain/tours/generated-tour');
const { applyIgnavLiveFares: realApplyIgnavLiveFares } = require('../../backend/services/domain/live-fares/ignav-live-fares');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const ignav = require('../../backend/services/providers/flights/ignav/ignav');
const fareCache = require('../../backend/services/domain/live-fares/ignav-fare-cache');
const graph = require('../../backend/services/domain/routing/global-route-graph');
const hotelMemory = require('../../backend/services/domain/live-fares/hotel-price-memory');
const W = require('./v2-world.cjs');

const SAVE = process.argv.includes('--save');
const MONTH = '2027-01';
const FX = { CAD: 1.36, USD: 1.0, GBP: 0.79, EUR: 0.92 };

// Realistic city-level live/model hotel multipliers anchored on the audited AWS PI#city + MEM#hotel distribution.
const REALISTIC_HOTEL_LEVELS = {
  BCN: { pi: 2.52, mem: 2.48, n: 64 },
  NYC: { pi: 2.86, mem: 2.36, n: 18 },
  JFK: { pi: 2.86, mem: 2.36, n: 18 },
  MAD: { pi: 2.14, mem: 1.82, n: 21 },
  OPO: { pi: 1.29, mem: 1.09, n: 7 },
  LIS: { pi: 1.61, mem: 1.01, n: 124 },
  LON: { pi: 2.35, mem: 2.15, n: 40 },
  LHR: { pi: 2.35, mem: 2.15, n: 40 },
  PAR: { pi: 2.40, mem: 2.10, n: 35 },
  CDG: { pi: 2.40, mem: 2.10, n: 35 },
  AMS: { pi: 2.25, mem: 2.05, n: 22 },
  FCO: { pi: 1.95, mem: 1.65, n: 30 },
  ROM: { pi: 1.95, mem: 1.65, n: 30 },
  DUB: { pi: 2.10, mem: 1.90, n: 19 },
  VLC: { pi: 1.88, mem: 1.01, n: 21 },
  BLQ: { pi: 1.73, mem: 0.85, n: 6 },
  CUN: { pi: 2.15, mem: 1.85, n: 25 },
  CTG: { pi: 2.82, mem: 1.01, n: 8 },
  KIN: { pi: 1.85, mem: 0.92, n: 99 },
  GDL: { pi: 0.77, mem: 0.60, n: 11 },
  ATL: { pi: 1.71, mem: 0.92, n: 7 },
  MEX: { pi: 1.25, mem: 0.95, n: 45 },
  ATH: { pi: 1.45, mem: 1.12, n: 18 },
  PRG: { pi: 1.40, mem: 1.08, n: 15 },
  BER: { pi: 1.55, mem: 1.32, n: 14 },
  TYO: { pi: 1.90, mem: 1.72, n: 20 },
  DXB: { pi: 1.85, mem: 1.60, n: 16 }
};

function unitHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10000) / 10000;
}

function buildWorldHotelEvidence(world) {
  const priceIndex = new Map();
  const hotelRatios = new Map();
  for (const c of world.cities) {
    const cityId = c.row?.unifiedRegistry?.cityId;
    if (!cityId) continue;
    const baseUsd = graph._internal.nightlyUsd(c.row) || 80;
    const known = REALISTIC_HOTEL_LEVELS[c.code];
    const seed = unitHash(`pi|${c.code}`);
    const piRatio = known ? known.pi : Number((0.85 + seed * 1.15).toFixed(3));
    const memRatio = known ? known.mem : Number((piRatio * (0.78 + seed * 0.28)).toFixed(3));
    const goodMed = Math.round(baseUsd * piRatio * 10) / 10;
    priceIndex.set(cityId, {
      cityId,
      regionFamily: c.family || 'other',
      modelUsd: baseUsd,
      goodHotelMedianUsd: goodMed,
      medianUsd: goodMed,
      byStars: { '2': Math.round(goodMed * 0.68), '3': Math.round(goodMed * 0.88), '4': Math.round(goodMed * 1.12), '5': Math.round(goodMed * 1.75) },
      levelRatio: piRatio,
      source: 'nuitee-prices-hotels'
    });
    if (known || seed > 0.35) {
      hotelRatios.set(hotelMemory._internal.attr(cityId), { ratio: memRatio, n: known ? known.n : Math.max(3, Math.round(seed * 15)), at: Date.now() - 3600_000 });
    }
  }
  return { priceIndex, hotelRatios };
}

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

function buildCases() {
  return [
    { id: 'YYZ|1500|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 1500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'YYZ|2500|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 2500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'YYZ|3500|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 3500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'YYZ|5000|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 5000, currency: 'CAD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'YYZ|8000|CAD|solo', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 8000, currency: 'CAD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'YYZ|10000|CAD|couple', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 10000, currency: 'CAD', adults: 2, month: MONTH }, highBudget: true },
    { id: 'YYZ|7500|CAD|family', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 7500, currency: 'CAD', adults: 2, children: 2, month: MONTH }, highBudget: true },
    { id: 'YYZ|3200|CAD|fixed7d', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 3200, currency: 'CAD', adults: 1, departureDate: `${MONTH}-10`, nights: 7 }, highBudget: false },
    { id: 'LHR|2000|GBP|solo', origin: 'London (LHR)', query: { origin: 'London (LHR)', budget: 2000, currency: 'GBP', adults: 1, month: MONTH }, highBudget: false },
    { id: 'LHR|4000|GBP|couple', origin: 'London (LHR)', query: { origin: 'London (LHR)', budget: 4000, currency: 'GBP', adults: 2, month: MONTH }, highBudget: true },
    { id: 'JFK|2000|USD|solo', origin: 'New York (JFK)', query: { origin: 'New York (JFK)', budget: 2000, currency: 'USD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'JFK|4500|USD|solo', origin: 'New York (JFK)', query: { origin: 'New York (JFK)', budget: 4500, currency: 'USD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'DXB|4500|USD|solo', origin: 'Dubai (DXB)', query: { origin: 'Dubai (DXB)', budget: 4500, currency: 'USD', adults: 1, month: MONTH }, highBudget: true }
  ];
}

function buildHeldOutCases() {
  return [
    { id: 'HELD|YYZ|3600|CAD|fixedRet', origin: 'Toronto (YYZ)', query: { origin: 'Toronto (YYZ)', budget: 3600, currency: 'CAD', adults: 1, departureDate: `${MONTH}-08`, returnDate: `${MONTH}-15` }, highBudget: false },
    { id: 'HELD|YVR|4500|CAD|solo', origin: 'Vancouver (YVR)', query: { origin: 'Vancouver (YVR)', budget: 4500, currency: 'CAD', adults: 1, month: MONTH }, highBudget: true },
    { id: 'HELD|YUL|3200|CAD|solo', origin: 'Montreal (YUL)', query: { origin: 'Montreal (YUL)', budget: 3200, currency: 'CAD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'HELD|ORD|3400|USD|solo', origin: 'Chicago (ORD)', query: { origin: 'Chicago (ORD)', budget: 3400, currency: 'USD', adults: 1, month: MONTH }, highBudget: false },
    { id: 'HELD|FRA|3200|EUR|couple', origin: 'Frankfurt (FRA)', query: { origin: 'Frankfurt (FRA)', budget: 3200, currency: 'EUR', adults: 2, month: MONTH }, highBudget: true },
    { id: 'HELD|SYD|5200|USD|solo', origin: 'Sydney (SYD)', query: { origin: 'Sydney (SYD)', budget: 5200, currency: 'USD', adults: 1, month: MONTH }, highBudget: true }
  ];
}

function createMockProviders(world, hotelEvidence, { injectFaultRate = 0.06, delayMs = 3 } = {}) {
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
    const drift = 0.96 + seed * 0.24;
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
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        observed_at: new Date().toISOString(),
        itineraries: [{
          ignav_id: `mock-${orig}-${dest}-${date}-${party}`,
          price: { amount: partyTotalAmount, currency: cur, status: 'verified' },
          outbound: { carrier: 'Air Canada', duration_minutes: durMin, stops, segments: segs }
        }]
      })
    };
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
    if (seed < injectFaultRate * 0.4) {
      stats.nuiteeFailures++;
      return { ok: false, status: 502, text: async () => '{}' };
    }
    // Live hotel rate reflects realistic AWS city levels (BCN ~2.5x, NYC ~2.4x, MAD ~1.8x, OPO ~1.1x, GDL ~0.6x)
    const cityId = city?.row?.unifiedRegistry?.cityId;
    const baseUsd = city?.row ? (graph._internal.nightlyUsd(city.row) || 85) : 90;
    const mem = cityId ? hotelEvidence.hotelRatios.get(hotelMemory._internal.attr(cityId)) : null;
    const pi = cityId ? hotelEvidence.priceIndex.get(cityId) : null;
    const realisticMult = mem ? mem.ratio : pi ? pi.levelRatio * 0.85 : 1.15;
    const liveNightlyUsd = baseUsd * realisticMult * (0.94 + seed * 0.16);
    const stdTotal = Math.round(liveNightlyUsd * nights * rooms * fx);
    const comfTotal = Math.round(stdTotal * 1.28);
    const makeHotel = (id, name, rating, amount) => ({
      hotel: { id, name, rating, starRating: rating >= 8.4 ? 4 : 3, main_photo: `https://example.com/${id}.jpg`, address: `${body.cityName} Centre` },
      rate: {
        hotelId: id,
        roomTypes: [{
          offerId: `offer-${id}-${checkin}`,
          offerRetailRate: { amount, currency: cur },
          rates: Array.from({ length: rooms }, (_, index) => ({
            adultCount: body.occupancies[index].adults,
            childCount: body.occupancies[index].children.length,
            childrenAges: body.occupancies[index].children,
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
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [h1.rate, h2.rate], hotels: [h1.hotel, h2.hotel] }) };
  };

  return { ignavFetch, nuiteeFetch, stats };
}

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
  const stayAdequacy = Math.min(1, totalNights / 8) * 0.55 + Math.min(1, minStopNights / 3) * 0.45;
  const flightEase = 0.55 * nonstopShare + 0.45 * Math.max(0, 1 - avgStopsPerLeg * 0.5);
  const hotelScore = Math.max(0, Math.min(1, (hotelRating - 6.0) / 3.5));
  const breadth = (intl ? 0.55 : 0.20) + (multiCity ? 0.45 : 0.15);
  const value = Number((0.35 * stayAdequacy + 0.25 * flightEase + 0.20 * hotelScore + 0.20 * breadth).toFixed(4));
  const totalUsd = Number(tour?.estimatedTotalUsd) || Number(tour?.displayBudget?.lineItems?.exactTotal) / (FX[tour?.displayBudget?.currency] || 1) || 1;
  return { value, usefulNights: totalNights, multiCity, international: intl, valuePer1000Usd: Number((value / Math.max(0.2, totalUsd / 1000)).toFixed(4)) };
}

function verifyInvariants(tours, query) {
  const violations = [];
  for (const tour of tours) {
    const db = tour?.displayBudget;
    if (!db) { violations.push('missing-display-budget'); continue; }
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
    if (query.returnDate && legs.at(-1)?.departureDate && legs.at(-1).departureDate !== query.returnDate) violations.push(`return-date-mismatch:${legs.at(-1).departureDate}!=${query.returnDate}`);
    const reqNights = Number(query.nights ?? query.totalNights) || null;
    const actualNights = stops.reduce((s, st) => s + Math.max(0, Number(st.nights) || 0), 0);
    if (reqNights && actualNights && Math.abs(actualNights - reqNights) > 1) violations.push(`nights-mismatch:${actualNights}!=${reqNights}`);
  }
  if (tours.length > 1) {
    const low = tours.find(t => t.tourRole === 'lowest-cost');
    if (low) {
      const lowTot = low.displayBudget?.lineItems?.exactTotal;
      for (const other of tours) {
        const oTot = other.displayBudget?.lineItems?.exactTotal;
        if (Number.isFinite(lowTot) && Number.isFinite(oTot) && lowTot > oTot + 0.5) {
          violations.push(`lowest-cost-not-cheapest:${lowTot}>${oTot}`);
        }
      }
    }
  }
  return violations;
}

const BASE_ENV = {
  ENABLE_GENERATED_TOUR_651A: 'true',
  ENABLE_FARE_MAP_OPTIMIZER: 'true',
  ENABLE_IGNAV_FLIGHTS: 'true',
  IGNAV_API_KEY: 'offline-v55-key',
  IGNAV_FARE_COALESCE: 'on',
  ENABLE_NUITEE_LIVE_STAYS: 'true',
  NUITEE_SECRET_ID: 'offline-v55-secret',
  NUITEE_WHITELABEL_DOMAIN: 'globevoy.nuitee.link',
  NUITEE_REQUIRE_FEE_EVIDENCE: 'on',
  PRICE_INDEX_STORAGE: 'on',
  PRICE_INDEX_PLANNING: 'on',
  FARE_MAP_HOTEL_PLAN: 'adaptive',
  FARE_MAP_VISITOR_VARIETY: 'on',
  FARE_MAP_VERIFICATION_STAGE1: 'on',
  FARE_MAP_FALLBACK_TIERS: 'on',
  FARE_MAP_AVAILABILITY_FIRST: 'on',
  FARE_MAP_GUEST_ORDER: 'on',
  FARE_MAP_ABROAD_BACKUPS: 'on',
  FARE_MAP_BEST_USE_TOPUP: 'on',
  FARE_MAP_VERIFICATION_BUDGET: '20',
  PLANNER_V2_LIVE_SLOTS: '2',
  PLANNER_V2_HOTEL_PREFETCH: 'on',
  PLANNER_V2_DEADLINE_MS: '4000',
  PLANNER_V2_LIVE_DEADLINE_MS: '22000'
};

const ARMS = [
  { name: 'V1_prod_baseline', env: {}, plannerV2Mode: 'off', plannerV2Team: false },
  { name: 'V2_existing_hybrid', env: { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_HYBRID: 'on' }, plannerV2Mode: 'on', plannerV2Team: true },
  { name: 'V54_quality', env: { PLANNER_V2_TEAM_MODE: 'on', PLANNER_V2_TEAM_HYBRID: 'on', PLANNER_V2_QUALITY_V54: 'on', FARE_MAP_TARGET_BAND: '80-86' }, plannerV2Mode: 'on', plannerV2Team: true },
  {
    name: 'V55_quality_slots2',
    env: {
      PLANNER_V2_TEAM_MODE: 'on',
      PLANNER_V2_TEAM_HYBRID: 'on',
      PLANNER_V2_QUALITY_V55: 'on',
      PLANNER_V2_HOTEL_EVIDENCE: 'on',
      FARE_MAP_TARGET_BAND: '80-86',
      FARE_MAP_ADAPTIVE_REPAIR: 'on',
      FARE_MAP_ADAPTIVE_UPGRADE: 'on',
      FARE_MAP_DEADLINE_SCHEDULER: 'on',
      PLANNER_V2_LIVE_SLOTS: '2'
    },
    plannerV2Mode: 'on',
    plannerV2Team: true
  },
  {
    name: 'V55_quality_guest1',
    env: {
      PLANNER_V2_TEAM_MODE: 'on',
      PLANNER_V2_TEAM_HYBRID: 'on',
      PLANNER_V2_QUALITY_V55: 'on',
      PLANNER_V2_HOTEL_EVIDENCE: 'on',
      FARE_MAP_TARGET_BAND: '80-86',
      FARE_MAP_ADAPTIVE_REPAIR: 'on',
      FARE_MAP_ADAPTIVE_UPGRADE: 'on',
      FARE_MAP_DEADLINE_SCHEDULER: 'on',
      PLANNER_V2_GUEST_LIVE_SLOTS: '1',
      PLANNER_V2_LIVE_SLOTS: '2'
    },
    plannerV2Mode: 'on',
    plannerV2Team: true
  }
];

async function runArm(arm, cases, want, runSearch = getGeneratedTour) {
  const prevFlag = process.env.ENABLE_GENERATED_TOUR_651A;
  process.env.ENABLE_GENERATED_TOUR_651A = 'true';
  const rows = [];
  const tArm0 = Date.now();
  try {
    for (const c of cases) {
      fareCache._internal.memory.clear();
      const nowMs = Date.now();
      const freshIso = new Date(nowMs - 3600_000).toISOString();
      const world = W.createWorld({ id: c.id, origin: c.origin, month: MONTH });
      const hotelEvidence = buildWorldHotelEvidence(world);
      const calMatrix = freshCalendar(world, freshIso);
      const readRoutes = freshReadRoutes(world, freshIso);
      const mock = createMockProviders(world, hotelEvidence, { injectFaultRate: 0.06, delayMs: 3 });
      const reqGuard = ignav._internal.createGuard();
      const env = { ...BASE_ENV, ...arm.env };
      const telemetry = [];
      const query = { ...c.query, pool: '1', poolShow: String(want), gid: `v55-bench-${c.id}` };
      const t0 = Date.now();
      const res = await runSearch(query, {
        env,
        now: nowMs,
        plannerV2Mode: arm.plannerV2Mode,
        plannerV2Team: arm.plannerV2Team,
        calendarMatrix: calMatrix,
        fareMap: {
          env,
          now: nowMs,
          readRoutes,
          tableName: '',
          priceIndex: hotelEvidence.priceIndex,
          hotelRatios: hotelEvidence.hotelRatios,
          allowPriceIndexEvidence: true
        },
        // IMPORTANT: fareCache: true exercises REAL ignav-fare-cache.js (memory hits + coalesced joins)!
        applyIgnavLiveFares: (tour, q, o) => realApplyIgnavLiveFares(tour, q, {
          ...o, fetchFn: mock.ignavFetch, fareCache: true, sharedCache: false, requestGuard: reqGuard
        }),
        fetch: mock.nuiteeFetch,
        getSecretValue: async () => JSON.stringify({ apiKey: 'prod_offline_v55_key_0000' }),
        onVerification: d => telemetry.push(d)
      });
      const elapsedMs = Date.now() - t0;
      const tours = (Array.isArray(res?.tours) && res.tours.length ? res.tours : res?.tour ? [res.tour] : []).slice(0, want);
      const vals = tours.map(t => independentValue(t, world));
      const allViolations = verifyInvariants(tours, query);
      const head = tours[0] || null;
      const headSpendShare = head?.displayBudget?.lineItems?.exactTotal ? head.displayBudget.lineItems.exactTotal / (Number(c.query.budget) * 0.9) : 0;
      const verif = telemetry.at(-1) || {};
      const igCache = verif.usage?.ignav?.cache || {};
      const overBudgetAttempts = (verif.attempts || []).filter(a => /exceed-protected-budget/.test(String(a.reason || ''))).length;
      const repairsOk = (res?.diagnostics?.adaptiveRepairs || []).filter(r => r.outcome === 'repaired').length;
      rows.push({
        id: c.id,
        highBudget: c.highBudget,
        shownCount: tours.length,
        emptyReason: tours.length ? null : res.reason,
        verificationReasons: (verif.attempts || []).map(a => a.reason || 'ok'),
        shownCards: tours.map(t => ({ route: (t.stops||[]).map(st=>st.cityId).join('>'), total: t.displayBudget?.lineItems?.exactTotal, role:t.tourRole })),
        headRoleLabel: head?.tourRoleLabel || null,
        headExactTotal: head?.displayBudget?.lineItems?.exactTotal ?? null,
        headRoute: head ? (head.stops || []).map(s => s.cityId || s.city).join('>') : null,
        headMultiCity: head ? (head.stops || []).length >= 2 : false,
        anyMultiCity: tours.some(t => (t.stops || []).length >= 2),
        headSpendShare: Number(headSpendShare.toFixed(3)),
        headIndepValue: vals[0]?.value ?? 0,
        avgIndepValue: vals.length ? Number((vals.reduce((a, v) => a + v.value, 0) / vals.length).toFixed(4)) : 0,
        headUsefulNights: vals[0]?.usefulNights ?? 0,
        ignavHttpCalls: mock.stats.ignavHttpCalls,
        ignavCacheHits: (igCache.memory || 0) + (igCache.joined || 0),
        nuiteeHttpCalls: mock.stats.nuiteeHttpCalls,
        overBudgetAttempts,
        repairsOk,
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
  const totalIgnavSaved = rows.reduce((s, r) => s + r.ignavCacheHits, 0);
  const totalNuitee = rows.reduce((s, r) => s + r.nuiteeHttpCalls, 0);
  const totalOverBudget = rows.reduce((s, r) => s + r.overBudgetAttempts, 0);
  const totalRepairs = rows.reduce((s, r) => s + r.repairsOk, 0);
  const totalViolations = rows.reduce((s, r) => s + r.violations.length, 0);
  const uniqueHeadRoutes = new Set(withResult.map(r => r.headRoute)).size;
  const latencies = rows.map(r => r.elapsedMs).sort((a, b) => a - b);
  return {
    arm: arm.name,
    want,
    cases: n,
    successRate: Number((withResult.length / n).toFixed(3)),
    avgCardsShown: Number((totalShown / n).toFixed(2)),
    headMultiCityRate: withResult.length ? Number((withResult.filter(r => r.headMultiCity).length / withResult.length).toFixed(3)) : 0,
    anyMultiCityRate: withResult.length ? Number((withResult.filter(r => r.anyMultiCity).length / withResult.length).toFixed(3)) : 0,
    avgHeadIndepValue: withResult.length ? Number((withResult.reduce((s, r) => s + r.headIndepValue, 0) / withResult.length).toFixed(4)) : 0,
    avgCardIndepValue: withResult.length ? Number((withResult.reduce((s, r) => s + r.avgIndepValue, 0) / withResult.length).toFixed(4)) : 0,
    avgUsefulNights: withResult.length ? Number((withResult.reduce((s, r) => s + r.headUsefulNights, 0) / withResult.length).toFixed(2)) : 0,
    avgHeadSpendShare: withResult.length ? Number((withResult.reduce((s, r) => s + r.headSpendShare, 0) / withResult.length).toFixed(3)) : 0,
    ignavPerSearch: Number((totalIgnav / n).toFixed(2)),
    ignavPerShownCard: totalShown ? Number((totalIgnav / totalShown).toFixed(2)) : null,
    ignavCacheHitsAndJoins: totalIgnavSaved,
    nuiteePerSearch: Number((totalNuitee / n).toFixed(2)),
    overBudgetHotelFailures: totalOverBudget,
    adaptiveRepairsSucceeded: totalRepairs,
    uniqueHeadRoutes,
    invariantViolations: totalViolations,
    p90Ms: latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.9))] || 0,
    wallMs: Date.now() - tArm0,
    rows
  };
}

// Preserve the IDs and inputs from the independent V55 review for comparisons across RCs.
function originalHeldOutCases() {
  return [
    ['YYZ', 'Toronto (YYZ)', 4100, 'CAD', 2, 1, 2],
    ['LHR', 'London (LHR)', 1450, 'GBP', 1, 0, 1],
    ['JFK', 'New York (JFK)', 3300, 'USD', 2, 0, 1, ['2027-01-04', '2027-01-10']],
    ['DXB', 'Dubai (DXB)', 5300, 'USD', 2, 2, 2],
    ['YVR', 'Vancouver (YVR)', 4800, 'CAD', 2, 0, 1],
    ['CDG', 'Paris (CDG)', 2600, 'EUR', 2, 0, 1]
  ].map(([code, origin, budget, currency, adults, children, rooms, dates]) => ({
    id: 'hold|' + code + '|' + budget, origin, highBudget: budget >= 4000,
    query: { origin, budget, currency, adults, children, rooms,
      ...(dates ? { departureDate: dates[0], returnDate: dates[1], dateMode: 'exact', nights: 6 } : { month: '2027-01' }) }
  }));
}

async function main() {
  const cases = buildCases();
  const original = process.argv.includes('--original-held-out');
  const heldOut = original ? originalHeldOutCases() : buildHeldOutCases();
  const report = {
    benchmark: 'gv-quality-v55-r3-cache-enabled-serving-replay',
    heldOutCohort: original ? 'independent-v55-original' : 'r2-handoff',
    generatedAt: new Date().toISOString(),
    node: process.version,
    fareCacheEnabled: true,
    sharedCacheEnabled: false,
    casesCount: cases.length,
    heldOutCount: heldOut.length,
    guest: [],
    member: [],
    heldOutGuest: [],
    heldOutMember: []
  };
  for (const arm of ARMS) {
    report.guest.push(await runArm(arm, cases, 1));
    report.member.push(await runArm(arm, cases, 3));
    report.heldOutGuest.push(await runArm(arm, heldOut, 1));
    report.heldOutMember.push(await runArm(arm, heldOut, 3));
  }
  const fmt = list => list.map(({ rows, ...s }) => s);
  console.log('\n=== V55-R3 CACHE-ENABLED SERVING REPLAY — GUEST (want=1, 13 cases) ===');
  console.table(fmt(report.guest));
  console.log('\n=== V55-R3 CACHE-ENABLED SERVING REPLAY — MEMBER (want=3, 13 cases) ===');
  console.table(fmt(report.member));
  console.log('\n=== V55-R3 HELD-OUT COHORT — GUEST (want=1, 6 cases) ===');
  console.table(fmt(report.heldOutGuest));
  console.log('\n=== V55-R3 HELD-OUT COHORT — MEMBER (want=3, 6 cases) ===');
  console.table(fmt(report.heldOutMember));
  if (SAVE) {
    const outPath = path.join(__dirname, '../../.cache/v55-quality-benchmark.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nSaved full benchmark JSON to ${outPath}`);
  }
  const totalViol = [...report.guest, ...report.member, ...report.heldOutGuest, ...report.heldOutMember].reduce((s, a) => s + a.invariantViolations, 0);
  if (totalViol > 0) {
    console.error(`INVARIANT VIOLATIONS DETECTED: ${totalViol}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main().catch(err => { console.error(err); process.exitCode = 1; });
module.exports = { ARMS, buildCases, originalHeldOutCases, runArm };
