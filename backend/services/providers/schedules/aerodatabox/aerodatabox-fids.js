'use strict';

// GV-REC-V2-V49 task D: AeroDataBox adapter for the schedule collection layer (domain/schedules).
//
// One request = the airport-wide FIDS endpoint for one airport and one local time window (at most 12 h):
//   GET {base}/flights/airports/iata/{IATA}/{fromLocal}/{toLocal}?withLeg=true&direction=Both&withCancelled=true
//       &withCodeshared=true&withCargo=false&withPrivate=false&withLocation=false
// The provider counts it as a Tier 2 call. Units per call and the price of a unit depend on the owner's plan, so both
// are configuration, never assumed. Nothing here reads a key, schedules a call or writes storage: the collector passes
// a fetch implementation and the key header, and decides whether a request may be sent.
//
// Provider rows are mapped to the provider-independent movement shape of schedule-normalize.js. The original response
// is kept unchanged by the collector, for the owner-schedule packet (gv-adb-offline-v1) that Codex's adapter reads.

const PROVIDER = 'aerodatabox';
const MAX_WINDOW_HOURS = 12;
const DEFAULT_BASE_URL = 'https://aerodatabox.p.rapidapi.com';
const TIER = 'TIER_2';
const API_MARKET_ORIGIN = 'https://prod.api.market';
const API_MARKET_BASE_URL = API_MARKET_ORIGIN + '/api/v1/aedbx/aerodatabox';
const API_MARKET_USAGE_URL = API_MARKET_ORIGIN + '/api/v1/user/usage/aedbx/aerodatabox/';
const SCHEDULE_FEED = 'FlightSchedules';
const API_MARKET_FIDS_UNITS = 2;

const IATA = /^[A-Z]{3}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function fidsUrl({ airport, fromLocal, toLocal, baseUrl = DEFAULT_BASE_URL, direction = 'Both', codeType = 'iata' }) {
  const apiMarket = baseUrl === API_MARKET_BASE_URL;
  if (codeType === 'icao' && apiMarket ? !/^[A-Z]{4}$/.test(airport || '') : codeType !== 'iata' || !IATA.test(airport || '')) {
    throw Object.assign(new Error('airport-code-invalid'), { code: 'airport-code-invalid' });
  }
  if (!LOCAL.test(fromLocal || '') || !LOCAL.test(toLocal || '') || !(fromLocal < toLocal)) throw Object.assign(new Error('local-window-invalid'), { code: 'local-window-invalid' });
  const hours = (Date.parse(toLocal + 'Z') - Date.parse(fromLocal + 'Z')) / 3600000;
  const maxWindowHours = apiMarket ? 24 : MAX_WINDOW_HOURS;
  if (!(hours > 0 && hours <= maxWindowHours)) throw Object.assign(new Error('window-over-' + maxWindowHours + '-hours'), { code: 'window-too-long' });
  if (!['Both', 'Departure', 'Arrival'].includes(direction)) throw Object.assign(new Error('direction-invalid'), { code: 'direction-invalid' });
  const base = String(baseUrl).replace(/\/+$/, '');
  if (!/^https:\/\//.test(base)) throw Object.assign(new Error('https-required'), { code: 'https-required' });
  const q = new URLSearchParams({ withLeg: 'true', direction, withCancelled: 'true', withCodeshared: 'true', withCargo: 'false', withPrivate: 'false', withLocation: 'false' });
  return `${base}/flights/airports/${codeType}/${airport}/${fromLocal}/${toLocal}?${q}`;
}

// Provider airport block -> { iata, icao, name, timeZone, countryCode }.
function place(a) {
  const ap = a?.airport || {};
  return { iata: IATA.test(ap.iata || '') ? ap.iata : null, icao: ap.icao || null, name: ap.name || null,
    timeZone: ap.timeZone || null, countryCode: ap.countryCode || null };
}
function times(a) {
  return { scheduledUtc: a?.scheduledTime?.utc || null, scheduledLocal: a?.scheduledTime?.local || null };
}

// One FIDS item, seen from the queried airport, -> a provider-independent movement.
// For a departure the queried airport is the origin and `item.arrival` is the destination; for an arrival the reverse.
function movement(item, { airport, side, airportTimeZone = null }) {
  const other = side === 'departure' ? item.arrival : item.departure;
  const own = side === 'departure' ? item.departure : item.arrival;
  const ownPlace = { ...place(own), iata: airport, timeZone: place(own).timeZone || airportTimeZone };
  const from = side === 'departure' ? ownPlace : place(other);
  const to = side === 'departure' ? place(other) : ownPlace;
  const dep = side === 'departure' ? times(own) : times(other);
  const arr = side === 'departure' ? times(other) : times(own);
  return {
    provider: PROVIDER, observedSide: side, queriedAirport: airport,
    number: String(item.number || '').replace(/\s+/g, '').toUpperCase() || null,
    airline: { iata: item.airline?.iata || null, icao: item.airline?.icao || null, name: item.airline?.name || null },
    codeshareStatus: item.codeshareStatus || 'Unknown',
    isCargo: item.isCargo === true, status: item.status || null,
    from, to,
    departure: { scheduledUtc: dep.scheduledUtc, scheduledLocal: dep.scheduledLocal },
    arrival: { scheduledUtc: arr.scheduledUtc, scheduledLocal: arr.scheduledLocal },
    providerUpdatedUtc: item.lastUpdatedUtc || null,
    aircraft: item.aircraft?.model || null
  };
}

function movementsFromResponse(response, { airport, airportTimeZone = null } = {}) {
  const out = [];
  for (const side of ['departure', 'arrival']) {
    const list = response?.[side + 's'];
    if (Array.isArray(list)) for (const item of list) out.push(movement(item, { airport, side, airportTimeZone }));
  }
  return out;
}

// Usage of one request in API units (plan-dependent; e.g. { TIER_2: 2 }) and money (null when the price is unknown).
function usage({ unitsPerTier = null, usdPerUnit = null } = {}) {
  const units = Number(unitsPerTier?.[TIER]);
  const u = Number.isFinite(units) && units > 0 ? units : null;
  const usd = u != null && Number.isFinite(Number(usdPerUnit)) && usdPerUnit !== null ? u * Number(usdPerUnit) : null;
  return { requests: 1, units: u, usd, tier: TIER };
}

function apiMarketAdapter(icaoByIata) {
  return {
    fidsUrl({ airport, fromLocal, toLocal }) {
      return fidsUrl({ airport: icaoByIata.get(airport), fromLocal, toLocal, baseUrl: API_MARKET_BASE_URL, codeType: 'icao' });
    },
    headers(apiKey) {
      if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('API.Market key is unavailable');
      return { 'x-api-market-key': apiKey.trim() };
    },
    usageUrl: API_MARKET_USAGE_URL,
    feedAirportsUrl: API_MARKET_BASE_URL + '/health/services/feeds/' + SCHEDULE_FEED + '/airports',
    feedStatusUrl: API_MARKET_BASE_URL + '/health/services/feeds/' + SCHEDULE_FEED
  };
}

module.exports = { apiMarketAdapter, API_MARKET_ORIGIN, API_MARKET_BASE_URL, API_MARKET_FIDS_UNITS, PROVIDER, TIER, MAX_WINDOW_HOURS, DEFAULT_BASE_URL, fidsUrl, movementsFromResponse, usage, _internal: { movement, place } };
