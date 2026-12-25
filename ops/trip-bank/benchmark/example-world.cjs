'use strict';
// An invented world, so that the benchmark and its tests run without any private data: node example-world.cjs <folder> [cities]
// The cities are real; every fare, room price, ratio, reply time and customer is made up by the formulas below. A result with it shows
// that the code works. It says nothing about GlobeVoy's prices, customers or quality.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), { hash } = require('./world.cjs');
const root = path.resolve(__dirname, '../../..'), D = root + '/backend/services/domain/';
const PLACES = ['lisbon-pt', 'porto-pt', 'madrid-es', 'barcelona-es', 'paris-fr', 'berlin-de', 'budapest-hu', 'prague-cz', 'krakow-pl', 'athens-gr', 'istanbul-tr', 'marrakech-ma', 'mexico-city-mx', 'cancun-mx', 'lima-pe', 'copenhagen-dk'];
const MONTHS = ['2027-01', '2027-02', '2027-03', '2027-04'];
// The switches V55 runs with, next to those of backend/config/lambda-settings.json.
const SWITCHES = { FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_FALLBACK_TIERS: 'on', FARE_MAP_AVAILABILITY_FIRST: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_POOL_SPARE_STRATEGY: 'adaptive', FARE_MAP_REFRESH_ROTATION: 'on', FARE_MAP_VISITOR_VARIETY: 'on', FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_DYNAMIC_DESTINATIONS: 'on',
  FARE_MAP_CITY_EXPANSION: 'on', FARE_MAP_STRICT_MULTI_CITY: 'on', FARE_MAP_SINGLE_CITY_FALLBACK: 'on', FARE_MAP_ROUTE_DATES: 'on', FARE_MAP_BEST_USE_TOPUP: 'on', FARE_MAP_HOTEL_PLAN: 'adaptive', FARE_MAP_MAX_STOPS: '2', FARE_MAP_COMFORT_MODE: 'adaptive', PRICE_INDEX_STORAGE: 'on', PRICE_INDEX_PLANNING: 'on', NUITEE_HOTEL_CLASS: 'on' };

function build({ places = PLACES } = {}) {
  const W = require(D + 'opportunities/opportunity-world'), { km } = require(D + 'opportunities/opportunity-engine')._internal, endpoint = require(D + 'live-fares/ignav-live-fares').endpointCode;
  const cities = [...W.buildCities(new Map()).cities.values()].filter(c => places.includes(c.cityId)), home = W.resolveOrigin('Toronto (YYZ)'), points = [{ code: home.homeCode, lat: home.lat, lon: home.lon }, ...cities], takenAt = '2026-12-24T06:00:00.000Z';
  const share = k => hash('example' + k) % 100000 / 100000, dates = {}, partitions = {}, saved = {}, metro = {}, at = {};
  for (const p of points) { metro[p.code] = p.code; metro[endpoint({ code: p.code })] = p.code; at[p.code] = [p.lat, p.lon]; }
  for (const a of points) for (const b of points) if (a !== b) for (const month of MONTHS) {
    const usual = 45 + 0.055 * km(a, b), rows = [3, 8, 13, 18, 23, 27].map((d, i) => ({ origin: a.code, destination: b.code, month, departureDate: `${month}-${String(d - 2 + Math.floor(share(a.code + b.code + month + i) * 4)).padStart(2, '0')}`, priceUsd: Math.round(usual * (0.7 + 0.6 * share(b.code + a.code + month + i))), stops: km(a, b) > 6000 ? 1 : 0, durationMinutes: Math.round(90 + km(a, b) / 12), source: 'travelpayouts-month-matrix', observedAt: takenAt }));
    dates[`${a.code}>${b.code}|${month}`] = rows; const low = rows.reduce((m, r) => r.priceUsd < m.priceUsd ? r : m); (partitions[`${a.code}|${month}`] ||= []).push({ ...low, source: 'travelpayouts-cached' });
    for (const r of rows) saved[`${a.code}|${b.code}|${r.departureDate}`] = r.priceUsd; saved[`${a.code}|${b.code}|${month}`] = low.priceUsd;
  }
  const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-'), night = Object.fromEntries(cities.map(c => [c.cityId, Math.round(c.nightlyUsd * (0.8 + 0.4 * share('night' + c.cityId)))]));
  const world = { metro, at, exact: { 1: {}, 2: {} }, none: [], calendar: {}, saved, typical: [[2500, 150], [5500, 300], [7500, 420], [20000, 700]], low: [0.5, 0.75, 1.1, 1e9],
    ratio: { calendar: [1, 1.02, 1.1], savedDay: [[1.1, 1.4, 1.7, 2.4], [1, 1.2, 1.5, 2], [0.95, 1.05, 1.3, 1.7], [0.9, 1, 1.15, 1.4]], savedMonth: [1.1, 1.3, 1.6, 2] }, drift: [1, 1, 1, 0.94, 1.06, 1.12], pair: [1, 1, 1, 1.05],
    land: { se: [100, 19, 0], sw: [100, 6, 0], me: [100, 47, 2], mw: [100, 30, 1], le: [100, 99, 15], lw: [100, 28, 0], xe: [100, 100, 44], xw: [100, 31, 3] },
    hotel: { names: Object.fromEntries(cities.map(c => [slug(c.name) + '|' + c.countryCode, c.cityId])), night, plan: Object.fromEntries(cities.map(c => [c.cityId, c.nightlyUsd])), planRatio: [0.9, 1, 1.1], spread: [0.8, 0.9, 1, 1.1, 1.3], drift: [1, 1, 0.97, 1.04], where: Object.fromEntries(cities.map(c => [c.cityId, [c.lat, c.lon]])) },
    ms: { flights: [250, 350, 450, 900, 3000], hotels: [2000, 3500, 4500, 6000, 9500] }, lost: { flights: 0.001, hotels: 0.01 } };
  const demand = { perDay: 6, months: [0.45, 0.33, 0.22], hours: Array(24).fill(1), cells: [[1000, 1, 1], [1500, 1, 2], [2000, 1, 4], [2500, 1, 3], [3500, 1, 1], [2500, 2, 1], [4000, 2, 1]].map(([budget, adults, w]) => ({ budget, adults, w })) };
  return { world, main: { takenAt, dates, packedDates: {}, partitions, memory: [], priceIndex: [] }, settings: { ...require(root + '/backend/config/lambda-settings.json').settings, ...SWITCHES }, demand };
}
function write(folder, options) {
  const x = build(options); fs.mkdirSync(folder, { recursive: true });
  for (const [name, body] of [['world.json.gz', x.world], ['main4.json.gz', x.main]]) fs.writeFileSync(path.join(folder, name), zlib.gzipSync(JSON.stringify(body)));
  for (const name of ['settings', 'demand']) fs.writeFileSync(path.join(folder, name + '.json'), JSON.stringify(x[name])); return x;
}
module.exports = { build, write, PLACES };
if (require.main === module) { const folder = process.argv[2]; if (!folder) throw Error('Say where: node example-world.cjs <folder>'); const x = write(folder); console.log('cities', Object.keys(x.world.hotel.names).length, 'routes', Object.keys(x.main.dates).length); }
