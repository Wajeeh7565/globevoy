'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { gunzipSync } = require('node:zlib');
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const graph = require('../../backend/services/domain/routing/global-route-graph');
const { currencyToUsdRate } = require('../../backend/services/domain/pricing/budget-presentation');
const { seasonality } = require('../../backend/services/domain/pricing/hotel-price-index/summary');
const settings = require('../../ops/fare-map/replay-settings.json');

const { code, cityAccommodation, date, days, months, plus, regionFamily, stayValid } = optimizer._internal;
const { haversineKm } = require('../../backend/services/domain/routing/multicity-routes')._internal;
const DAY = 86_400_000;
const LEG_TYPES = ['first', 'between', 'home'];
const pairKey = codes => codes.slice().sort().join('+');
const quantile = (values, q) => {
  const sorted = values.slice().sort((a, b) => a - b);
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};

function input(file, compressed = false) {
  const bytes = fs.readFileSync(file);
  return { sha256: createHash('sha256').update(bytes).digest('hex'),
    body: JSON.parse((compressed ? gunzipSync(bytes) : bytes).toString('utf8')) };
}

function scenarios(ratios) {
  if (!LEG_TYPES.every(leg => Array.isArray(ratios?.[leg]) && ratios[leg].length &&
    ratios[leg].every(value => Number.isFinite(value) && value > 0))) throw Error('Flight truth must contain positive historical ratios for all three leg types');
  const p50 = LEG_TYPES.map(leg => quantile(ratios[leg], 0.5));
  const p75 = LEG_TYPES.map(leg => quantile(ratios[leg], 0.75));
  return {
    cached: { flightMultipliers: [1, 1, 1], hotelMultiplier: 1 },
    historicalP50: { flightMultipliers: p50, hotelMultiplier: 1 },
    historicalP75: { flightMultipliers: p75, hotelMultiplier: 1 },
    historicalP75Hotel20: { flightMultipliers: p75, hotelMultiplier: 1.2 }
  };
}

function locationIndex(priceIndex, configuredRows) {
  const measuredByRegion = new Map();
  const measured = [...priceIndex.values()].filter(row => row.goodHotelMedianUsd > 0);
  for (const row of measured) {
    if (!measuredByRegion.has(row.regionFamily)) measuredByRegion.set(row.regionFamily, []);
    measuredByRegion.get(row.regionFamily).push(row.goodHotelMedianUsd);
  }
  const index = new Map();
  // Follow the optimizer's first choice for a metro code. A gateway-only city can
  // share that code with the airport city but would require an unpriced ground transfer.
  const direct = configuredRows.filter(row => row.unifiedRegistry.destination?.eligible === true &&
    !row.unifiedRegistry.origin?.requiresGatewayTransfer);
  const preferred = direct.filter(optimizer._internal.eligible);
  for (const row of [...preferred, ...direct, ...optimizer._internal.dynamicRows(configuredRows)]) {
    const key = code(row), city = row.unifiedRegistry;
    if (!key || index.has(key)) continue;
    const region = regionFamily(row);
    const hotel = priceIndex.get(city.cityId);
    const supply = cityAccommodation(row)?.good3to4Stars || 0;
    const priceRegion = measuredByRegion.get(region);
    const nightly = hotel?.goodHotelMedianUsd > 0 ? hotel.goodHotelMedianUsd :
      supply >= 5 && priceRegion?.length >= 3 ? quantile(priceRegion, 0.5) * 1.15 : null;
    index.set(key, { city, row, region, hotel, nightly, hasMarketPrice: hotel?.goodHotelMedianUsd > 0 });
  }
  return index;
}

function flightIndex(snapshot, now, window, maxMonthlyAgeDays) {
  const map = new Map(), partitionMonths = new Map();
  function add(fare, maxAgeDays) {
    const day = date(fare.departureDate), seen = Date.parse(fare.observedAt);
    if (!/^[A-Z]{3}$/.test(fare.origin) || !/^[A-Z]{3}$/.test(fare.destination) || fare.origin === fare.destination ||
        !day || day < window.start || day >= window.endExclusive || !Number.isFinite(fare.priceUsd) || fare.priceUsd <= 0 ||
        !Number.isFinite(seen) || seen < now - maxAgeDays * DAY || seen > now + 60_000) return;
    if (!map.has(fare.origin)) map.set(fare.origin, new Map());
    const onward = map.get(fare.origin);
    if (!onward.has(fare.destination)) onward.set(fare.destination, new Map());
    const departures = onward.get(fare.destination);
    const key = [day, fare.stops, fare.durationMinutes].join('|');
    const previous = departures.get(key);
    if (!previous || fare.priceUsd < previous.priceUsd) departures.set(key, { ...fare, departureDate: day });
  }
  for (const [key, fares] of Object.entries(snapshot.partitions)) {
    const [origin, month] = key.split('|');
    if (!partitionMonths.has(origin)) partitionMonths.set(origin, new Set());
    partitionMonths.get(origin).add(month);
    for (const fare of fares) add(fare, maxMonthlyAgeDays);
  }
  for (const fares of Object.values(snapshot.dates || {})) for (const fare of fares) add(fare, 7);
  return { map: new Map([...map].map(([from, onward]) => [from, new Map([...onward].map(([to, fares]) =>
    [to, [...fares.values()].sort((a, b) => a.departureDate.localeCompare(b.departureDate))]))])), partitionMonths };
}

function fitsFlightQuality(fare, intercity = false) {
  return (fare.stops == null || fare.stops <= (intercity ? 1 : 2)) &&
    (fare.durationMinutes == null || fare.durationMinutes <= (intercity ? 12 : 30) * 60);
}

const hasFlightQuality = fare => Number.isInteger(fare.stops) && fare.stops >= 0 && fare.durationMinutes > 0;

function stay(arriving, departing, location) {
  // Use the planner's conservative calendar-day allowance when exact arrival time is unavailable.
  const arrival = plus(arriving.departureDate, Math.max(1, Math.ceil((arriving.durationMinutes || 0) / 1440)));
  const nights = days(arrival, departing.departureDate);
  if (nights > 10 || !stayValid(location.row, nights)) return null;
  const shape = seasonality(location.hotel, arrival, nights) || 1;
  return { arrival, nights, usd: location.nightly * nights * Math.max(0.7, Math.min(1.8, shape)) };
}

function enumerate({ origin, homeCodes, flights, locations, priceScenarios, parties, cadRate, maxBudget }) {
  const createSets = () => Object.fromEntries(parties.map(adults => [adults,
    Object.fromEntries(Object.keys(priceScenarios).map(name => [name, new Map()]))]));
  const sets = createSets(), knownQuality = createSets();
  const usable = key => {
    const location = locations.get(key);
    return !homeCodes.has(key) && location?.nightly > 0 && location.city.countryCode !== origin.countryCode &&
      Number.isFinite(location.city.latitude) && Number.isFinite(location.city.longitude);
  };
  const depart = new Map();
  for (const home of homeCodes) for (const [to, fares] of flights.get(home) || []) {
    if (usable(to)) depart.set(to, [...(depart.get(to) || []), ...fares.filter(fare => fitsFlightQuality(fare))]);
  }
  let dateCompatibleFareCombinations = 0;
  for (const [first, outgoing] of depart) {
    const a = locations.get(first);
    for (const [second, onward] of flights.get(first) || []) {
      if (!usable(second)) continue;
      const b = locations.get(second);
      if (a.city.cityId === b.city.cityId) continue;
      const hop = haversineKm(a.city, b.city);
      const outboundKm = haversineKm(origin, a.city), inboundKm = haversineKm(b.city, origin);
      if (hop > optimizer.MAX_SPREAD_KM || (outboundKm + hop + inboundKm) / (2 * Math.max(outboundKm, inboundKm)) > 1.25) continue;
      const returns = [...homeCodes].flatMap(home => flights.get(second)?.get(home) || []).filter(fare => fitsFlightQuality(fare));
      if (!returns.length) continue;
      const key = pairKey([first, second]);
      for (const between of onward) {
        if (!fitsFlightQuality(between, true)) continue;
        const homes = returns.filter(home => days(between.departureDate, home.departureDate) >= 3 &&
          days(between.departureDate, home.departureDate) <= 12).map(home => ({ home, bStay: stay(between, home, b) })).filter(x => x.bStay);
        if (!homes.length) continue;
        for (const out of outgoing) {
          const gap = days(out.departureDate, between.departureDate);
          if (gap < 3 || gap > 12) continue;
          const aStay = stay(out, between, a);
          if (!aStay) continue;
          for (const { home, bStay } of homes) {
            dateCompatibleFareCombinations++;
            const legs = [out, between, home];
            const hotelUsd = aStay.usd + bStay.usd;
            const missingFlightQuality = legs.filter(fare => !hasFlightQuality(fare)).length;
            for (const [name, scenario] of Object.entries(priceScenarios)) {
              const perAdultUsd = legs.reduce((sum, fare, i) => sum + fare.priceUsd * scenario.flightMultipliers[i], 0);
              for (const adults of parties) {
                const totalMinor = Math.ceil((perAdultUsd * adults + hotelUsd * scenario.hotelMultiplier) / cadRate * 100);
                if (totalMinor > Math.floor(maxBudget * 90)) continue;
                const known = knownQuality[adults][name];
                if (!missingFlightQuality && totalMinor < (known.get(key) ?? Infinity)) known.set(key, totalMinor);
                const previous = sets[adults][name].get(key);
                if (previous?.totalMinor <= totalMinor) continue;
                sets[adults][name].set(key, { totalMinor, ordered: [first, second], dates: legs.map(f => f.departureDate),
                  nights: [aStay.nights, bStay.nights], hotelBasis: [a, b].map(x => x.hasMarketPrice ? 'city-price-index' : 'regional-priced-proxy'),
                  missingFlightQuality });
              }
            }
          }
        }
      }
    }
  }
  return { sets, knownQuality, dateCompatibleFareCombinations, reachableWithHotelEvidence: depart.size };
}

async function optimizerPairs(snapshot, query, env, now, priceIndex, memory) {
  const missingPartitions = new Set(), missingDateKeys = new Set(), empty = new Set(snapshot.dateKeysEmpty || []);
  const readRoutes = async (from, month) => {
    const key = from + '|' + month;
    if (!Object.hasOwn(snapshot.partitions, key)) missingPartitions.add(key);
    return snapshot.partitions[key] || [];
  };
  const routeDates = async (from, to, after) => [...new Set([after.slice(0, 7), plus(after.slice(0, 10), 31).slice(0, 7)])].flatMap(month => {
    const key = from + '>' + to + '|' + month;
    if (!Object.hasOwn(snapshot.dates, key) && !empty.has(key)) missingDateKeys.add(key);
    return snapshot.dates[key] || [];
  });
  const result = await optimizer.search(query, { env, now, readRoutes, routeDates, legDates: routeDates,
    hotelRatios: memory, priceIndex, allowCityExpansion: true, traceSearch: true });
  const traces = result.diagnostics.searchTrace;
  const candidates = traces.beforeDedup || traces.completed;
  const all = new Set();
  const otherCityCounts = {};
  for (const row of candidates) {
    const cities = row.route.split('>');
    if (cities.length === 2) all.add(pairKey(cities));
    else if (!otherCityCounts[cities.length]) otherCityCounts[cities.length] = new Set([pairKey(cities)]);
    else otherCityCounts[cities.length].add(pairKey(cities));
  }
  const pool = new Set((result.pool || []).filter(tour => tour.stops.length === 2)
    .map(tour => pairKey(tour.legs.slice(0, 2).map(leg => leg.providerDateEvidence.destination))));
  return { all: [...all].sort(), pool: [...pool].sort(), missingPartitions: [...missingPartitions].sort(),
    missingDateKeys: [...missingDateKeys].sort(), bounded: result.diagnostics.bounded,
    otherCityCounts: Object.fromEntries(Object.entries(otherCityCounts).map(([count, keys]) => [count, keys.size])) };
}

function diversity(pairs, locations) {
  const cities = new Set(), countries = new Set(), countryPairs = new Set(), regions = new Set();
  let multiCountryPairs = 0;
  for (const key of pairs) {
    const [a, b] = key.split('+').map(city => {
      cities.add(city);
      const location = locations.get(city);
      if (location) {
        countries.add(location.city.countryCode);
        regions.add(location.region);
      }
      return location?.city.countryCode;
    });
    if (a && b) countryPairs.add(pairKey([a, b]));
    if (a && b && a !== b) multiCountryPairs++;
  }
  return { cities: cities.size, countries: countries.size, countryPairs: countryPairs.size,
    regions: [...regions].sort(), multiCountryPairs };
}

async function main() {
  const { values } = parseArgs({ options: { snapshot: { type: 'string' }, 'flight-truth': { type: 'string' },
    origin: { type: 'string' }, budgets: { type: 'string', default: '1500,2000,2500,2800,3000,4000,5000,7500,10000' },
    adults: { type: 'string', default: '1,2' } } });
  if (!values.snapshot || !values['flight-truth'] || !values.origin) throw Error('Pass --snapshot, --flight-truth and --origin');
  globalThis.fetch = async () => { throw Error('This benchmark is offline'); };
  const budgets = [...new Set(values.budgets.split(',').map(Number))].sort((a, b) => a - b);
  const parties = [...new Set(values.adults.split(',').map(Number))];
  if (budgets.some(value => !Number.isInteger(value) || value < 1) || parties.some(value => ![1, 2].includes(value))) {
    throw Error('Use positive integer CAD budgets and one or two adults');
  }
  const snapshotFile = input(values.snapshot, true), truth = input(values['flight-truth']);
  const snapshot = snapshotFile.body, now = Date.parse(snapshot.takenAt);
  if (!snapshot.partitions || !snapshot.dates || !Number.isFinite(now)) throw Error('A dated fare-map snapshot is required');
  const origin = graph.resolveAnyOrigin(values.origin);
  if (!origin || origin.gatewayAirport || !origin.countryCode) throw Error('Use a supported origin with a direct airport');
  const rows = optimizer._internal.rows();
  const originRow = optimizer._originRegistryRow(rows, origin);
  const homeCodes = new Set([code(originRow), origin.airportCode, ...(originRow?.unifiedRegistry?.origin?.airportCodes || [])].filter(Boolean));
  const env = { ENABLE_FARE_MAP_OPTIMIZER: 'true', ...settings.production, ...settings.variants.release,
    FARE_MAP_VISITOR_VARIETY: 'off', FARE_MAP_FLIGHT_CALIBRATION: 'off', FARE_MAP_VERIFICATION_STAGE1: 'off' };
  const today = new Date(now).toISOString().slice(0, 10);
  const window = { start: plus(today, Number(env.FARE_MAP_MIN_LEAD_DAYS ?? 10)), endExclusive: optimizer._internal.sixMonthsAfter(today) };
  const cadRate = currencyToUsdRate('CAD');
  const priceIndex = new Map((snapshot.priceIndex || []).map(row => [row.cityId, row]));
  const memory = new Map(snapshot.memory || []);
  const locations = locationIndex(priceIndex, rows);
  const flights = flightIndex(snapshot, now, window, Number(env.FARE_MAP_MAX_AGE_DAYS ?? 3));
  const allMonths = months(window.start, plus(window.endExclusive, -1));
  const reachable = new Set([...homeCodes].flatMap(home => [...(flights.map.get(home)?.keys() || [])]));
  const hasPartition = city => allMonths.some(month => flights.partitionMonths.get(city)?.has(month));
  const hasFullCoverage = city => allMonths.every(month => flights.partitionMonths.get(city)?.has(month));
  if (!reachable.size) throw Error('The snapshot has no fresh fares for this origin and window');
  const priceScenarios = scenarios(truth.body.ratios);
  const broader = enumerate({ origin, homeCodes, flights: flights.map, locations, priceScenarios, parties, cadRate, maxBudget: budgets.at(-1) });
  const cases = [];
  for (const adults of parties) for (const budget of budgets) {
    const discovered = await optimizerPairs(snapshot, { origin: values.origin, budget, currency: 'CAD', adults, rooms: 1 }, env, now, priceIndex, memory);
    const optimizerSet = new Set(discovered.all);
    const optimizerPool = new Set(discovered.pool);
    const profiles = Object.fromEntries(Object.entries(broader.sets[adults]).map(([name, rowsByPair]) => {
      const pairs = [...rowsByPair.keys()].filter(pair => rowsByPair.get(pair).totalMinor <= Math.floor(budget * 90)).sort();
      const broaderSet = new Set(pairs);
      const intersection = pairs.filter(pair => optimizerSet.has(pair));
      const fullFlightQuality = pairs.filter(pair => broader.knownQuality[adults][name].get(pair) <= Math.floor(budget * 90));
      return [name, { pairs, intersection, poolIntersection: pairs.filter(pair => optimizerPool.has(pair)),
        fullFlightQuality, fullFlightQualityIntersection: fullFlightQuality.filter(pair => optimizerSet.has(pair)),
        optimizerOnly: discovered.all.filter(pair => !broaderSet.has(pair)), broaderOnly: pairs.filter(pair => !optimizerSet.has(pair)),
        diversity: diversity(pairs, locations), intersectionDiversity: diversity(intersection, locations),
        examples: Object.fromEntries(intersection.slice(0, 3).map(key => [key, rowsByPair.get(key)])) }];
    }));
    cases.push({ budget, adults, discovered: { ...discovered, diversity: diversity(discovered.all, locations) }, profiles });
  }
  console.log(JSON.stringify({ schema: 1, origin: values.origin, homeCodes: [...homeCodes], snapshotAt: snapshot.takenAt,
    snapshotSha256: snapshotFile.sha256, truthSha256: truth.sha256, window, cadToUsd: cadRate, scenarios: priceScenarios,
    coverage: { partitionOrigins: flights.partitionMonths.size, reachableCities: reachable.size,
      reachableWithMonthlyPartition: [...reachable].filter(hasPartition).length, reachableWithAllMonthlyPartitions: [...reachable].filter(hasFullCoverage).length,
      reachableWithHotelEvidence: broader.reachableWithHotelEvidence, dateCompatibleFareCombinations: broader.dateCompatibleFareCombinations },
    cities: Object.fromEntries([...new Set(cases.flatMap(row => [
      ...row.discovered.all, ...Object.values(row.profiles).flatMap(profile => profile.pairs)
    ]).flatMap(pair => pair.split('+')))].sort().map(key => [key, locations.get(key)?.city.displayName || key])), cases }, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
