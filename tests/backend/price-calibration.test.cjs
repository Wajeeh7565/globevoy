'use strict';
// GV-REC-V2-011 / V2-020: calibration, hotel prior and accommodation planning. Synthetic observations only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fitCalibration, probabilityWithin, quantileOfSum } = require('../../backend/services/domain/calibration/price-calibration');
const { createHotelPrior, validateTable, flightSeasonality, priorProvider } = require('../../backend/services/domain/pricing/hotel-prior');
const { planStay } = require('../../backend/services/domain/pricing/accommodation-plan');
const memory = require('../../backend/services/domain/live-fares/flight-price-memory');
const { quote } = require('../../backend/services/domain/fare-map/accommodation-cost-map');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');

const NOW = Date.parse('2026-12-03T12:00:00Z'), DAY = 86400000;
// Deterministic pseudo-random log-normal noise.
function noise(seed) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }
function obs(source, n, ratio, { sd = 0.1, route = null, bucket = 'b_first_c_long', seed = 7, ageDays = 1 } = {}) {
  const r = noise(seed);
  return Array.from({ length: n }, () => { const z = (r() + r() + r() - 1.5) * 2; return { source, route, bucket, planUsd: 400, liveUsd: 400 * ratio * Math.exp(sd * z), at: NOW - ageDays * DAY }; });
}

test('calibration: sources are fitted apart; ratio and interval recovered; too few observations = not calibrated', () => {
  const model = fitCalibration([...obs('travelpayouts-cached', 80, 1.6), ...obs('ignav-calendar', 60, 1.05, { seed: 3 }), ...obs('serpapi-explore', 5, 1.3)], { nowMs: NOW });
  const cached = model.predict({ source: 'travelpayouts-cached', planUsd: 500 });
  const calendar = model.predict({ source: 'ignav-calendar', planUsd: 500 });
  assert.ok(Math.abs(cached.ratio - 1.6) < 0.1, String(cached.ratio));
  assert.ok(Math.abs(calendar.ratio - 1.05) < 0.06, String(calendar.ratio));
  assert.ok(cached.p10Usd < cached.p50Usd && cached.p50Usd < cached.p90Usd);
  assert.equal(model.predict({ source: 'serpapi-explore', planUsd: 500 }), null, '5 observations: no claim');
  const rep = Object.fromEntries(model.report().map(r => [r.source, r]));
  assert.equal(rep['serpapi-explore'].calibrated, false);
  assert.ok(rep['travelpayouts-cached'].interval80[0] < 1.6 && rep['travelpayouts-cached'].interval80[1] > 1.6);
});

test('calibration: a route with few observations shrinks to its bucket; a well-observed route speaks for itself', () => {
  const data = [...obs('ignav-calendar', 60, 1.0, { bucket: 'b_first_c_long' }), ...obs('ignav-calendar', 2, 2.0, { route: 'r_YTO_LIS_c', bucket: 'b_first_c_long', seed: 11 }),
    ...obs('ignav-calendar', 60, 1.5, { route: 'r_YTO_CUN_c', bucket: 'b_first_c_long', seed: 13 })];
  const m = fitCalibration(data, { nowMs: NOW });
  const thin = m.predict({ source: 'ignav-calendar', route: 'r_YTO_LIS_c', bucket: 'b_first_c_long', planUsd: 100 });
  const rich = m.predict({ source: 'ignav-calendar', route: 'r_YTO_CUN_c', bucket: 'b_first_c_long', planUsd: 100 });
  assert.equal(thin.level, 'route');
  assert.ok(thin.ratio > 1.1 && thin.ratio < 1.6, 'between bucket and its own 2 observations: ' + thin.ratio);
  assert.ok(Math.abs(rich.ratio - 1.5) < 0.12, String(rich.ratio));
  assert.equal(m.predict({ source: 'ignav-calendar', route: 'r_NEW', bucket: 'b_unknown', planUsd: 100 }).level, 'source');
});

test('calibration: recent observations weigh more; restricted sources are refused', () => {
  const m = fitCalibration([...obs('ignav-calendar', 40, 2.0, { ageDays: 120 }), ...obs('ignav-calendar', 40, 1.0, { ageDays: 1, seed: 5 }),
    { source: 'nuitee-hotel', planUsd: 100, liveUsd: 120 }, { source: 'price-index', planUsd: 100, liveUsd: 90 }], { nowMs: NOW, halfLifeDays: 21 });
  assert.ok(m.predict({ source: 'ignav-calendar', planUsd: 100 }).ratio < 1.1);
  assert.equal(m.refused.restricted, 2);
  assert.ok(!m.sources.some(s => /nuitee|price-index/.test(s)));
});

test('chance constraint: P(total <= limit) and the planning quantile of a sum of lognormals', () => {
  const flight = { mu: Math.log(500), sd: 0.2 }, hotel = { mu: Math.log(700), sd: 0.35 }, fixed = { usd: 100 };
  const p = probabilityWithin([flight, hotel, fixed], 1500);
  assert.ok(p > 0.6 && p < 0.9, String(p));
  assert.ok(probabilityWithin([flight, hotel, fixed], 3000) > 0.99);
  assert.equal(probabilityWithin([fixed], 50), 0);
  const q80 = quantileOfSum([flight, hotel, fixed], 0.8);
  assert.ok(Math.abs(probabilityWithin([flight, hotel, fixed], q80) - 0.8) < 0.01);
  // Monte Carlo check of Fenton-Wilkinson (deterministic seed).
  const r = noise(99), gauss = () => { let s = 0; for (let i = 0; i < 12; i++) s += r(); return s - 6; };
  let hit = 0; const N = 20000;
  for (let i = 0; i < N; i++) if (Math.exp(flight.mu + flight.sd * gauss()) + Math.exp(hotel.mu + hotel.sd * gauss()) + 100 <= 1500) hit++;
  // Fenton-Wilkinson is known to be a few points off in the tail; here it understates P (the safe direction).
  assert.ok(Math.abs(hit / N - p) < 0.05 && p <= hit / N + 0.01, `FW ${p} vs MC ${hit / N}`);
});

test('flight price memory records the planning source; calendar and discovery ratios stay out of the cached ratio', () => {
  const leg = (source, price) => ({ departureDate: '2027-01-10', estimatedTransportUsd: price, distanceKm: 5600, from: { code: 'YTO' }, to: { code: 'LIS' }, providerDateEvidence: { source, origin: 'YTO', destination: 'LIS' } });
  const live = price => ({ departureDate: '2027-01-10', estimatedTransportUsd: price, liveFareVerified: true, providerDateEvidence: { sourceType: 'LIVE', currency: 'USD' } });
  const [a] = memory.observations({ legs: [leg(undefined, 400)] }, { legs: [live(600)] });
  const [b] = memory.observations({ legs: [leg('ignav-calendar', 400)] }, { legs: [live(600)] });
  assert.equal(a.source, 'travelpayouts-cached');
  assert.equal(b.source, 'ignav-calendar');
  assert.notEqual(a.id, b.id, 'different sources never collapse into one observation');
});

test('flight price memory load ignores non-cached sources; readObservations returns them all for the report', async () => {
  const item = (route, ratio, source) => ({ route: { S: route }, bucket: { S: 'b_first_c_long' }, ratio: { N: String(ratio) }, cachedUsd: { N: '400' }, liveUsd: { N: String(400 * ratio) }, at: { N: String(NOW) }, ...(source ? { source: { S: source } } : {}) });
  const items = [...Array(5)].map(() => item('r_YTO_LIS_c', 1.5)).concat([...Array(5)].map(() => item('r_YTO_LIS_c', 1.0, 'ignav-calendar')));
  const dynamo = { async send(cmd) { return cmd.input.ExpressionAttributeValues[':pk'].S.endsWith(new Date(NOW).toISOString().slice(0, 10)) ? { Items: items } : { Items: [] }; } };
  memory._internal.reset();
  const map = await memory.load({ env: { FARE_MAP_FLIGHT_CALIBRATION: 'on', FARE_MAP_TABLE: 'fare-test' }, dynamo, clock: () => NOW, fresh: true });
  assert.equal(map.get('r_YTO_LIS_c').ratio, 1.5);
  assert.equal(map.get('r_YTO_LIS_c').n, 5);
  const rows = await memory.readObservations({ env: { FARE_MAP_TABLE: 'fare-test' }, dynamo, clock: () => NOW }, 2);
  assert.deepEqual([...new Set(rows.map(r => r.source))].sort(), ['ignav-calendar', 'travelpayouts-cached']);
  assert.ok(fitCalibration(rows, { nowMs: NOW, minN: 5 }).predict({ source: 'ignav-calendar', planUsd: 100 }));
});

const LIS = { code: 'LIS', countryCode: 'PT', region: 'southern-europe' }, BKK = { code: 'BKK', countryCode: 'TH', region: 'southeast-asia' };
const base = c => ({ LIS: 84, BKK: 52 })[c.code];
const TABLE = [
  { level: 'city', key: 'LIS', month: '08', tier: 'standard', medianUsd: 140, logSd: 0.2, source: 'inside-airbnb', license: 'CC BY 4.0', taxesIncluded: true },
  { level: 'city', key: 'LIS', month: null, tier: 'standard', medianUsd: 100, source: 'inside-airbnb', license: 'CC BY 4.0' },
  { level: 'country', key: 'PT', month: null, tier: 'hostel-bed', medianUsd: 28, source: 'eurostat', license: 'Eurostat reuse' },
  { level: 'city', key: 'LIS', month: null, tier: 'comfort', medianUsd: 999, source: 'nuitee', license: 'x' },
  { level: 'city', key: 'LIS', month: null, tier: 'comfort', medianUsd: 180, source: 'globevoy' }];

test('hotel prior: table rows need a source and licence; restricted sources refused; hierarchical fallback', () => {
  const { refused } = validateTable(TABLE);
  assert.deepEqual(refused.map(r => r.reason).sort(), ['restricted-source', 'source-and-license-required']);
  const hp = createHotelPrior({ table: TABLE, baseNightly: base });
  const aug = hp.prior(LIS, '2027-08', 'standard'), jan = hp.prior(LIS, '2027-01', 'standard');
  assert.deepEqual([aug.level, aug.medianUsd, aug.taxesIncluded], ['city', 140, true]);
  assert.deepEqual([jan.medianUsd, jan.logSd, jan.taxesIncluded], [100, 0.25, null]);
  assert.deepEqual([hp.prior(LIS, '2027-01', 'hostel-bed').level, hp.prior(LIS, '2027-01', 'hostel-bed').unit], ['country', 'per-bed']);
  const comfort = hp.prior(LIS, '2027-01', 'comfort');
  assert.deepEqual([comfort.level, comfort.medianUsd, comfort.source], ['city', 145, 'inside-airbnb (tier factor)'], 'refused comfort rows never used; derived from the city standard');
  assert.equal(hp.prior(LIS, '2027-08', 'comfort').medianUsd, 203, 'derived tiers follow the month row');
  const own = hp.prior(BKK, '2027-01', 'budget');
  assert.deepEqual([own.level, own.medianUsd, own.source, own.logSd], ['own-constant', 39, 'globevoy-regional-constants', 0.4]);
  assert.ok(own.p10Usd < own.medianUsd && own.medianUsd < own.p90Usd);
});

test('hotel prior: Ignav fare seasonality scales all-year figures within 0.85-1.25, damped, and widens the spread', () => {
  const m = createCalendarMatrix(), at = new Date(NOW - DAY).toISOString();
  const put = (month, price) => { for (let d = 1; d <= 20; d++) m.put({ from: 'YYZ', to: 'BKK', date: `${month}-${String(d).padStart(2, '0')}`, priceUsd: price, stops: 1, durationMinutes: 1200, observedAt: at }); };
  put('2027-01', 900); put('2027-02', 600); put('2027-03', 600); put('2027-04', 600);
  const season = flightSeasonality(m, 'BKK', ['YYZ']);
  assert.equal(season.get('01'), 1.25);
  assert.equal(season.get('02'), 1);
  assert.equal(flightSeasonality(createCalendarMatrix(), 'BKK', ['YYZ']), null, 'too little coverage: no index');
  const hp = createHotelPrior({ baseNightly: base, seasonality: (code, mm) => code === 'BKK' ? season.get(mm) : null });
  const jan = hp.prior(BKK, '2027-01', 'standard'), feb = hp.prior(BKK, '2027-02', 'standard');
  assert.equal(jan.medianUsd, 65);
  assert.equal(feb.medianUsd, 52);
  assert.ok(jan.logSd > 0.4);
});

test('accommodation: rooms and occupancy follow the traveller rules; triple rooms, weekly rate and taxes priced once', () => {
  const hp = createHotelPrior({ table: TABLE, baseNightly: base });
  const solo = planStay({ hotelPrior: hp, city: LIS, month: '2027-01', nights: 3, query: { adults: 1 } });
  assert.equal(solo.best.tier, 'budget');
  assert.deepEqual([solo.best.rooms, solo.best.nightlyUsd, solo.best.priorLevel], [1, 75, 'city'], 'budget derived from the city standard row');
  const bkk = planStay({ hotelPrior: createHotelPrior({ table: TABLE, baseNightly: base }), city: BKK, month: '2027-01', nights: 3, query: { adults: 1 } });
  assert.equal(bkk.best.priorLevel, 'own-constant');
  assert.ok(!bkk.best.assumptions.includes('taxes-estimated'), 'own constants are tax-inclusive planning figures');
  const jan = planStay({ hotelPrior: createHotelPrior({ table: TABLE, baseNightly: base }), city: LIS, month: '2027-01', nights: 3, query: { adults: 1 }, minTier: 'standard' });
  assert.ok(jan.best.assumptions.includes('taxes-estimated'), 'table row without tax basis: 12% allowance');
  assert.equal(jan.best.totalUsd, Math.round(100 * 1.12 * 3 * 100) / 100);
  const three = planStay({ hotelPrior: hp, city: LIS, month: '2027-08', nights: 7, query: { adults: 3 }, minTier: 'standard' });
  assert.equal(three.party.rooms, 2, 'max two adults per room');
  assert.equal(three.best.tier, 'standard');
  assert.deepEqual(three.best.assumptions, ['weekly-rate'], 'August row is tax-inclusive; 2 guests per room at most');
  assert.equal(three.best.totalUsd, Math.round(140 * 0.93 * 2 * 7 * 100) / 100);
  const family = planStay({ hotelPrior: hp, city: LIS, month: '2027-08', nights: 2, query: { adults: 2, children: 1 }, minTier: 'standard', allowDorm: true });
  assert.ok(!family.options.some(o => o.unit === 'per-bed'), 'no dorm beds with children');
  if (family.party.rooms === 1) assert.ok(family.best.assumptions.includes('triple-room-factor'));
});

test('accommodation: dorm beds only when asked, adults only, per bed; taxes known vs estimated', () => {
  const hp = createHotelPrior({ table: TABLE, baseNightly: base });
  const two = { adults: 2 };
  assert.ok(!planStay({ hotelPrior: hp, city: LIS, month: '2027-01', nights: 4, query: two }).options.some(o => o.unit === 'per-bed'));
  const dorm = planStay({ hotelPrior: hp, city: LIS, month: '2027-01', nights: 4, query: two, allowDorm: true, minTier: 'hostel-bed', taxRate: 0.04 });
  assert.equal(dorm.best.tier, 'hostel-bed');
  assert.deepEqual([dorm.best.beds, dorm.best.rooms], [2, 0]);
  assert.equal(dorm.best.totalUsd, Math.round(28 * 1.04 * 2 * 4 * 100) / 100);
  assert.ok(!dorm.best.assumptions.includes('taxes-estimated'));
  assert.equal(planStay({ hotelPrior: hp, city: LIS, nights: 0, query: two }).reason, 'nights-required');
});

test('the prior plugs into the accommodation cost map as a planning provider, never as a verified price', () => {
  const hp = createHotelPrior({ table: TABLE, baseNightly: base });
  const provider = priorProvider(hp, id => ({ 'lisbon-pt': LIS })[id]);
  const q = quote({ cityId: 'lisbon-pt', checkIn: '2027-08-10', checkOut: '2027-08-13', rooms: 1 }, { provider, now: NOW });
  assert.equal(q.nightlyPerRoomUsd, 140);
  assert.equal(q.source, 'hotel-prior:city');
  assert.deepEqual([q.bookable, q.availabilityVerified, q.finalVerificationProvider], [false, false, 'Nuitee']);
});
