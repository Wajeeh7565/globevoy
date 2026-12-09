// Globevoy frontend API client.
// This file never stores private provider keys. It only calls Globevoy's own backend.
(function () {
  function config() {
    return (typeof window.GLOBEVOY_CONFIG === 'object' && window.GLOBEVOY_CONFIG) || {};
  }

  function baseUrl() {
    return String(config().apiBaseUrl || '').trim().replace(/\/+$/, '');
  }

  function isConfigured() {
    return Boolean(config().enableLiveApi && baseUrl());
  }

  function buildUrl(path, params) {
    const url = new URL(baseUrl() + path);
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    });
    return url.toString();
  }

  async function fetchJson(url, timeoutMs, extraHeaders) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...(extraHeaders || {}) },
        signal: controller.signal
      });
      const text = await response.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch (error) {
        throw new Error('Backend returned non-JSON response.');
      }
      if (!response.ok || payload.ok === false) {
        let message = 'Backend recommendation request failed.';
        if (payload && payload.error) {
          if (typeof payload.error === 'string') message = payload.error;
          else if (payload.error.message) message = payload.error.message;
          else if (payload.error.code) message = payload.error.code;
        } else if (payload && payload.message) {
          message = String(payload.message);
        } else if (payload && payload.reason) {
          message = String(payload.reason);
        }
        throw Object.assign(new Error(message), { code: [408, 504].includes(response.status) ? 'timeout' : 'api_error' });
      }
      return payload;
    } catch (error) {
      if (controller.signal.aborted) throw Object.assign(new Error('Trip planner request timed out.'), { code: 'timeout' });
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function getRecommendations(params) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 9000);
    return fetchJson(buildUrl('/api/recommendations', params), timeoutMs);
  }

  // Demo preview of the fare-map optimizer: only when the page URL itself has
  // farePreview=1 (the backend also needs ENABLE_FARE_MAP_OPTIMIZER_PREVIEW).
  function withFarePreview(params) {
    try {
      const flag = new URLSearchParams(window.location.search).get('farePreview');
      if (flag === '1') return { ...(params || {}), farePreview: '1' };
    } catch (_) {}
    return params;
  }

  async function getGeneratedTour(params, alternatives) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    // Trip searches price flights and hotels live and can take 20-50 s; the general
    // API timeout (20 s) cut them off and the page showed no trips.
    const team = teamHeaders();
    const headers = team || memberSearchHeaders() || {};
    // Verified spare reuse: requires an anonymous browser session (no login/registration).
    // Only sent when verifiedAlternatives is enabled in frontend config (after backend CORS rollout).
    // Never sends a token without a session.
    if(alternatives?.session){
      headers['X-GV-Alternative-Session']=alternatives.session;
      if(alternatives.token)headers['X-GV-Alternative-Token']=alternatives.token;
    }
    const timeoutMs = Number(config().generatedTourTimeoutMs || 55000);
    return fetchJson(buildUrl('/api/generated-tour', withFarePreview({
      ...params, recommendationContract: 'v56', ...(team ? { gvTeamOptIn: '1' } : {})
    })), timeoutMs, headers);
  }

  // GV-REC-V2 team testing: a team member who opted in on this browser (?gvteam=v2; ?gvteam=off undoes it) sends their
  // sign-in token with trip searches. The backend verifies its signature and applies its own allowlist.
  // Public member searches use the full account session, independently of the team opt-in.
  const TEAM_KEY = 'globevoy.v2team', AUTH_KEY = 'globevoy.auth.session.705b-r3';
  try {
    const flag = new URLSearchParams(window.location.search).get('gvteam');
    if (flag === 'v2') window.localStorage.setItem(TEAM_KEY, '1');
    if (flag === 'off') window.localStorage.removeItem(TEAM_KEY);
  } catch (_) {}
  function teamHeaders() {
    try {
      if (window.localStorage.getItem(TEAM_KEY) !== '1') return null;
      return memberSearchHeaders({ legacyTeam: true });
    } catch (_) { return null; }
  }
  function memberSearchHeaders({ legacyTeam = false } = {}) {
    try {
      const s = JSON.parse(window.sessionStorage.getItem(AUTH_KEY) || 'null');
      if (!s?.accessToken || !(Number(s.expiresAt) > Date.now() + 30000)) return null;
      if (!legacyTeam && (s.version !== 'GV-ACCOUNT-705B-R3' || !s.user?.sub)) return null;
      return { Authorization: 'Bearer ' + s.accessToken };
    } catch (_) { return null; }
  }

  async function getGeneratedTourControl(params) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 12000);
    return fetchJson(buildUrl('/api/generated-tour-control', params), timeoutMs);
  }

  // GV-DATA-701C — read-only worldwide-registry frontend contract.
  // This does not change autocomplete, destination activation, ranking, pricing,
  // or generated-tour behavior. It only exposes the staging-backed 701B data
  // surface to future frontend consumers.
  async function getWorldwideCityRegistry(params) {
    if (config().worldwideRegistryEnabled === false) throw new Error('Worldwide city search is unavailable on this website.');
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 9000);
    return fetchJson(buildUrl('/api/worldwide-city-registry', params), timeoutMs);
  }

  async function searchWorldwideCities(params) {
    return getWorldwideCityRegistry(params || {});
  }

  async function resolveWorldwideCity(input, countryCode) {
    const value = String(input || '').trim();
    if (!value) throw new Error('Worldwide city resolution requires a city or airport.');
    return getWorldwideCityRegistry({ resolve: value, countryCode: String(countryCode || '').trim().toUpperCase() });
  }

  async function recalculateGeneratedTourDate(payload) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 18000);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(baseUrl() + '/api/generated-tour-date', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: controller.signal
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (_) { throw new Error('Backend returned non-JSON response.'); }
      if (!response.ok || data.ok === false) throw new Error(typeof data.error === 'string' ? data.error : (data.message || data.reason || 'Date recalculation failed.'));
      return data;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function checkTravelEntry(payload) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 12000);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(baseUrl() + '/api/travel-entry-eligibility', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: controller.signal
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (_) { throw new Error('Backend returned non-JSON response.'); }
      if (!response.ok || data.ok === false) throw new Error(typeof data.error === 'string' ? data.error : (data.message || data.reason || 'Travel entry check failed.'));
      return data;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function getDuffelSandboxStatus() {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 12000);
    return fetchJson(buildUrl('/api/duffel-sandbox-proof'), timeoutMs);
  }

  async function runDuffelSandboxProof(payload) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 30000);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(baseUrl() + '/api/duffel-sandbox-proof', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
        signal: controller.signal
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (_) { throw new Error('Backend returned non-JSON response.'); }
      if (!response.ok || data.ok === false) throw new Error(typeof data.error === 'string' ? data.error : (data.message || data.reason || 'Duffel sandbox proof failed.'));
      return data;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function getMultiCityTours(params) {
    if (!isConfigured()) throw new Error('Live API is not configured.');
    const timeoutMs = Number(config().apiTimeoutMs || 9000);
    return fetchJson(buildUrl('/api/multicity-tours', params), timeoutMs);
  }

  // GV-ANALYTICS-9A: recommendation feedback. A beacon with a plain-text body (no
  // preflight), fire and forget: it never blocks, slows or breaks the page.
  function sendTripFeedback(payload) {
    try {
      if (!isConfigured() || !payload) return false;
      const url = baseUrl() + '/api/trip-feedback';
      const body = JSON.stringify(payload);
      if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return true;
      fetch(url, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } }).catch(() => {});
      return true;
    } catch (_) { return false; }
  }

  // Keep a bounded tab-local outbox for terminal search outcomes when the
  // request fails before receiving an analytics acknowledgement.
  const OUTCOME_QUEUE_KEY = 'globevoy.analytics.search-outcomes.v1';
  const pendingOutcomes = new Map();
  let flushingOutcomes = false;
  function readSearchOutcomes() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(OUTCOME_QUEUE_KEY) || '[]');
      for (const item of Array.isArray(saved) ? saved.slice(-20) : []) {
        if (item?.payload?.sid && item.expires > Date.now() && !pendingOutcomes.has(item.payload.sid)) {
          pendingOutcomes.set(item.payload.sid, item);
        }
      }
    } catch (_) {}
  }
  function saveSearchOutcomes() {
    try { sessionStorage.setItem(OUTCOME_QUEUE_KEY, JSON.stringify([...pendingOutcomes.values()])); } catch (_) {}
  }
  async function flushSearchOutcomes() {
    if (flushingOutcomes || !isConfigured()) return;
    flushingOutcomes = true;
    try {
      while (pendingOutcomes.size) {
        const [sid, item] = pendingOutcomes.entries().next().value;
        if (item.expires > Date.now()) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          let response;
          try {
            response = await fetch(baseUrl() + '/api/trip-feedback', {
              method: 'POST', body: JSON.stringify(item.payload), keepalive: true,
              headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, signal: controller.signal
            });
          } finally { clearTimeout(timer); }
          if (!response.ok || !['recorded', 'invalid', 'off'].includes(response.headers.get('X-GV-Analytics'))) break;
        }
        if (pendingOutcomes.get(sid) === item) pendingOutcomes.delete(sid);
        saveSearchOutcomes();
      }
    } catch (_) { /* retry when the browser reconnects or on the next page */ }
    finally { flushingOutcomes = false; }
  }
  function sendSearchOutcome(payload) {
    if (!payload?.sid || !isConfigured()) return;
    const observedAt = Date.now();
    pendingOutcomes.set(payload.sid, { payload: { ...payload, observedAt }, expires: observedAt + 24 * 60 * 60000 });
    if (pendingOutcomes.size > 20) pendingOutcomes.delete(pendingOutcomes.keys().next().value);
    saveSearchOutcomes();
    void flushSearchOutcomes();
  }
  if (typeof window !== 'undefined') {
    readSearchOutcomes();
    if (pendingOutcomes.size) void flushSearchOutcomes();
    window.addEventListener?.('online', flushSearchOutcomes);
  }

  // GV-ANALYTICS-V1: signed-in identify (Bearer token; the backend verifies it).
  function sendAnalyticsIdentify(accessToken, payload) {
    try {
      if (!isConfigured() || !accessToken) return false;
      fetch(baseUrl() + '/api/analytics/identify', { method: 'POST', keepalive: true, body: JSON.stringify(payload || {}), headers: { 'Content-Type': 'text/plain;charset=UTF-8', Authorization: 'Bearer ' + accessToken } }).catch(() => {});
      return true;
    } catch (_) { return false; }
  }


  if (typeof window !== "undefined") window.GlobevoyApi = {
    sendAnalyticsIdentify,
    isConfigured,
    sendTripFeedback,
    sendSearchOutcome,
    getRecommendations,
    getGeneratedTour,
    getGeneratedTourControl,
    getWorldwideCityRegistry,
    searchWorldwideCities,
    resolveWorldwideCity,
    recalculateGeneratedTourDate,
    checkTravelEntry,
    getDuffelSandboxStatus,
    runDuffelSandboxProof,
    getMultiCityTours,
    worldwideRegistryContractVersion: 'GV-DATA-701C'
  };
})();

(function (root) {
  'use strict';

  function selectionKey(tour) {
    if (!tour) return '';
    const party = tour.passengerPricing || {};
    const legs = tour.backendLegs?.length ? tour.backendLegs : tour.legs || [];
    const cities = tour.cities || tour.stops || [];
    const airport = node => String(node?.airportCode || node?.code || '').toUpperCase();
    const occupancies = party.occupancies?.map(room => [room.adults, room.children || room.childAges || []]);
    return JSON.stringify([
      tour.tourId, tour.displayBudget?.currency,
      party.adults, party.children, party.infants, party.rooms, party.travellers, occupancies,
      legs.map(leg => [airport(leg.from), airport(leg.to), leg.departureDate, leg.booking?.liveBookingLinks?.ignavId]),
      cities.map(city => [city.cityId, city.arrivalDate || city.checkIn || city.hotel?.checkIn,
        city.departureDate || city.checkOut || city.hotel?.checkOut, city.hotel?.nuiteeHotelId,
        city.hotel?.nuiteeLiveRate?.roomName, city.hotel?.nuiteeWhitelabel?.url, city.hotel?.nuiteeWhitelabel?.checkoutUrl])
    ]);
  }

  async function readVerifiedQuote(tour, fetchFn = root.fetch) {
    const base = String(root.GLOBEVOY_CONFIG?.apiBaseUrl || '').replace(/\/+$/, '');
    if (!base || !tour?.bookingEvidence || typeof fetchFn !== 'function') return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      // Signature, expiry and selection checks only. This endpoint never prices a trip.
      const response = await fetchFn(base + '/api/booking-evidence', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ token: tour.bookingEvidence }), signal: controller.signal
      });
      if (!response.ok) return null;
      const data = await response.json();
      const portfolio = root.GlobevoyTripSearch?.portfolioOption(tour);
      return data.ok && Number(data.expiresAt) > Date.now() &&
        (!portfolio || (data.quote?.displayBudget?.currency === portfolio.currency &&
          data.quote.displayBudget.lineItems?.exactTotal === portfolio.total)) &&
        selectionKey(data.quote) === selectionKey(tour) ? data : null;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  const api = { readVerifiedQuote };
  root.GlobevoyJourneyQuote = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
