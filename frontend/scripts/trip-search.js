// GlobeVoy trip search: shared by the homepage (builds the search) and the
// results page (asks the API and keeps only fully live-priced trips).
(function () {
  'use strict';

  const ROLES = [
    { id: 'best-balance', label: 'Best use of your budget', line: 'The most from your budget.' },
    { id: 'lowest-cost', label: 'Lowest cost', line: 'More trip, less spend.' },
    { id: 'most-memorable', label: 'Something different', line: 'Somewhere new entirely.' }
  ];
  const PORTFOLIO_ROLES = new Set(['balanced-experience', 'maximum-savings', 'comfort-upgrade', 'maximum-adventure']);
  const PORTFOLIO_SNAPSHOT_PREFIX = 'gv2-p-';
  const CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'AUD'];
  const PACES = { relaxed: 'Relaxed', balanced: 'Balanced', 'see-more': 'See more' };
  const CACHE_MS = 10 * 60 * 1000;
  const SESSION_KEY = 'globevoy.auth.session.705b-r3';

  function clampInt(value, min, max, fallback) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }

  // Search from the homepage form -> results page URL. Dates stay open
  // (next ~6 months) unless the traveller picks a month.
  function resultsUrl(input) {
    const p = new URLSearchParams();
    p.set('origin', String(input.origin || 'Toronto (YYZ)'));
    p.set('budget', String(clampInt(input.budget, 1, 1000000, 0)));
    p.set('currency', CURRENCIES.includes(input.currency) ? input.currency : 'CAD');
    p.set('adults', String(clampInt(input.adults, 1, 12, 1)));
    if (/^\d{4}-\d{2}$/.test(String(input.month || ''))) p.set('month', input.month);
    if (PACES[input.pace]) p.set('pace', input.pace);
    return 'results.html?' + p.toString();
  }

  // GV-ONE-SEARCH-001: a results address is also opened by Google-Read-Aloud, link scanners and previews, each in a browser of its
  // own, and every opening was a full paid search. So a search runs by itself only in the tab where the visitor started it
  // (homepage form, or one tap on the results page). Kept for the tab only; holds nothing about the visitor or the search.
  const STARTED_KEY = 'globevoy.search.started.v1';
  let startedHere = false;
  function startSearch() {
    startedHere = true;
    try { sessionStorage.setItem(STARTED_KEY, '1'); } catch (_) { /* storage blocked: this page only */ }
  }
  // Storage blocked or full, so the mark could not be kept: the visitor came from a GlobeVoy page by a link or the form. Not on a
  // reload or going back, where the trips could not be kept either and every step would be a new paid search.
  function cameFromHere() {
    try { sessionStorage.setItem(STARTED_KEY + '.try', '1'); sessionStorage.removeItem(STARTED_KEY + '.try'); return false; } catch (_) { /* below */ }
    try { return performance.getEntriesByType('navigation')[0].type === 'navigate' && new URL(document.referrer).origin === location.origin; } catch (_) { return false; }
  }
  function searchStarted() {
    if (startedHere) return true;
    try { if (sessionStorage.getItem(STARTED_KEY) === '1') return true; } catch (_) { /* storage blocked */ }
    return cameFromHere();
  }

  function readSearch(query) {
    const q = query || new URLSearchParams(location.search);
    const month = q.get('month') || q.get('preferredMonth') || '';
    const pace = String(q.get('pace') || q.get('travelPace') || 'balanced').toLowerCase().replace(' ', '-');
    return {
      origin: q.get('origin') || 'Toronto (YYZ)',
      budget: clampInt(q.get('budget'), 0, 1000000, 0),
      currency: CURRENCIES.includes(q.get('currency')) ? q.get('currency') : 'CAD',
      adults: clampInt(q.get('adults') || q.get('passengers'), 1, 12, 1),
      // Old links always pinned the current month (flexibility=month); only a month
      // chosen on the new form (no flexibility param) is kept.
      month: q.get('flexibility') ? '' : (/^\d{4}-\d{2}$/.test(month) ? month : ''),
      pace: PACES[pace] ? pace : 'balanced'
    };
  }

  // GV-ANALYTICS-9A: a random reference for this page view only (not stored anywhere in
  // the browser), sent with the search and with feedback clicks so the two can be linked.
  const PAGE_SID = (() => {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (_) {}
    return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('-');
  })();

  // GV-ANALYTICS-V1: a random guest ID kept in this browser (local storage only), so one
  // person's searches can be counted together. Cleared with the browser's site data.
  const GUEST_ID = (() => {
    const k = 'globevoy.analytics.gid.v1';
    try { const v = localStorage.getItem(k); if (/^[A-Za-z0-9-]{16,64}$/.test(v || '')) return v; } catch (_) {}
    let v; try { v = crypto.randomUUID(); } catch (_) { v = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('-'); }
    try { localStorage.setItem(k, v); } catch (_) {}
    return v;
  })();

  // Signed in: tell the backend once per page which search this is. The backend verifies
  // the access token itself and stores only a keyed hash of the account ID.
  let identified = false;
  function identify(search) {
    if (identified) return;
    identified = true;
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      const api = window.GlobevoyApi;
      if (!s || !s.accessToken || !(Number(s.expiresAt) > Date.now() + 30000) || !api?.sendAnalyticsIdentify) return;
      api.sendAnalyticsIdentify(s.accessToken, { sid: PAGE_SID, gid: GUEST_ID, origin: search.origin, budget: search.budget, currency: search.currency, adults: search.adults || search.travellers });
    } catch (_) {}
  }

  // GV-ANALYTICS-V1: partner (booking) link clicks on trip pages, attributed to the search
  // and trip the traveller came from. Only the provider's site name, kind and price shown.
  function partnerClick(e) {
    try {
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (!a || !/^https?:/i.test(a.href) || a.host === location.host || !/_blank/.test(a.target || '')) return;
      const ref = JSON.parse(sessionStorage.getItem('globevoy.analytics.ref.v1') || 'null');
      if (!ref || !ref.sid || Date.now() - ref.at > 6 * 3600000) return;
      const host = a.hostname.replace(/^www\./, '');
      // Booking partners only: photo credits, maps and licence links are not partner clicks.
      if (!/(^|\.)(flights\.globevoy\.com|nuitee\.link|nuitee\.com|agoda\.com|tp\.media|aviasales\.[a-z.]+|travelpayouts\.com|ignav\.com|kiwi\.com|skyscanner\.[a-z.]+|booking\.com|expedia\.[a-z.]+|hotels\.com|trip\.com)$/i.test(host)) return;
      const text = (a.textContent + ' ' + (a.closest('[data-kind],section,li,article')?.textContent || '')).slice(0, 400);
      const kind = /hotel|stay|room|nuitee|agoda/i.test(host + ' ' + a.textContent) ? 'hotel' : /flight|fly|air|aviasales|ignav|kiwi|skyscanner/i.test(host + ' ' + text) ? 'flight' : 'other';
      // Price only when the link carries it; nearby page text gave wrong amounts (e.g. per night).
      const val = Number(a.dataset && a.dataset.gvValue);
      const clickId = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
      // Travelpayouts reports return sub_id with each booking, so a confirmed booking can be
      // matched to this click later. Only the random click ID goes in; nothing about the person.
      if (/(^|\.)tp\.media$/i.test(host)) try { const u = new URL(a.href); if (!u.searchParams.get('sub_id')) { u.searchParams.set('sub_id', 'gv' + clickId); a.href = u.toString(); } } catch (_) {}
      window.GlobevoyApi?.sendTripFeedback?.({ sid: ref.sid, role: ref.role, rank: ref.rank, action: 'partner_click', provider: host.slice(0, 40), kind, value: val > 0 ? val : null, currency: val > 0 && /^[A-Z]{3}$/.test(a.dataset.gvCurrency || '') ? a.dataset.gvCurrency : null, clickId });
    } catch (_) {}
  }
  if (typeof document !== 'undefined') document.addEventListener('click', partnerClick, true);

  function apiParams(search, role, slot) {
    const p = {
      sid: PAGE_SID,
      gid: GUEST_ID,
      mode: 'generated-tour',
      recommendationScope: 'generated-multicity-tour',
      origin: search.origin,
      budget: String(search.budget),
      currency: search.currency,
      passengers: String(search.adults),
      adults: String(search.adults),
      children: '0',
      travellers: search.adults === 1 ? '1 adult' : search.adults + ' adults',
      tripLength: 'auto',
      adaptiveDuration: 'true',
      dateMode: 'flexible',
      flexible: 'true',
      interests: 'No preference',
      hotelStyle: 'Best balance',
      region: 'All continents',
      travelPace: PACES[search.pace],
      flightPreference: 'Best overall',
      routeRole: role,
      pickRole: role,
      threePickRequest: 'true',
      diversityRequest: 'true',
      diversitySlot: String(slot),
      diversityExcludedRoutes: '[]',
      routeRankingCandidateLimit: '3',
      diversityCandidateLimit: '12'
    };
    if (search.month) {
      p.preferredMonth = search.month;
      p.month = search.month;
      p.flexibility = 'month';
    }
    return p;
  }

  function memberId() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
      return s?.version === 'GV-ACCOUNT-705B-R3' && s.accessToken && s.user?.sub &&
        Number(s.expiresAt) > Date.now() + 30000 ? s.user.sub : null;
    } catch (_) {
      return null;
    }
  }
  function isMember() { return !!memberId(); }

  // GV-WEB-4: every Sign In opens the GlobeVoy sign-in page, which hands over to Cognito.
  function signIn(returnTo) {
    const target = returnTo || location.pathname + location.search + location.hash;
    // Local development signs in on staging (production-only builds have no staging origin).
    const stagingOrigin = window.GLOBEVOY_ENVIRONMENT_POLICY && window.GLOBEVOY_ENVIRONMENT_POLICY.stagingOrigin;
    if (stagingOrigin && (location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
      location.href = stagingOrigin + '/account.html';
      return;
    }
    location.href = 'sign-in.html?returnTo=' + encodeURIComponent(target);
  }

  // GlobeVoy shows only trips whose every flight and hotel was priced live.
  function isFullyLive(tour) {
    if (!tour || !Array.isArray(tour.cities) || !tour.cities.length) return false;
    const legs = Array.isArray(tour.legs) ? tour.legs : [];
    if (!legs.length) return false;
    if (tour.ignavLiveFares && tour.ignavLiveFares.partial === true) return false;
    if (!legs.every(leg => leg && leg.liveFareVerified === true)) return false;
    return tour.cities.every(city => city && (!city.hotel || city.hotel.livePriceVerified === true));
  }

  function routeKey(tour) {
    return (tour.cities || []).map(c => c.id || c.cityId || c.city).join('>');
  }
  function unorderedRoute(key) { return String(key).toLowerCase().split('>').sort().join('>'); }
  function cityKey(tour) {
    return (tour.cities || []).map(c => c.id || c.cityId || c.city).sort().join('|');
  }
  function displayRole(tour, role) {
    return tour?.verifiedBudgetFallback === true
      ? { ...role, label: 'Verified trip within budget', line: 'This trip passed live price checks.' }
      : role;
  }

  const hasPortfolio = tour => !!tour && ('portfolioRole' in Object(tour) || 'portfolioOption' in Object(tour));
  function cents(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    const rounded = Math.round(amount * 100);
    return Number.isSafeInteger(rounded) && Math.abs(amount * 100 - rounded) < 1e-6 ? rounded : null;
  }
  const moneyFromCents = value => value / 100;

  function portfolioOption(tour) {
    const option = tour?.portfolioOption;
    const currency = tour?.displayBudget?.currency;
    if (!option || !PORTFOLIO_ROLES.has(option.role) || tour.portfolioRole !== option.role ||
        tour.tourRole !== option.role || !CURRENCIES.includes(currency) ||
        typeof option.label !== 'string' || !option.label.trim() || option.label.length > 65 ||
        option.budgetStatus !== 'within-budget' || option.requiresBudgetFlexConsent !== false ||
        option.aboveProtectedBudgetDisplay !== 0 || option.aboveEnteredBudgetDisplay !== 0 ||
        option.spendingReserveUsedDisplay !== 0 || option.approvedAdditionalSpendingDisplay !== 0) return null;
    const total = cents(option.exactTotalDisplay), entered = cents(option.enteredBudgetDisplay);
    const protectedBudget = cents(option.protectedBudgetDisplay);
    if (total == null || total <= 0 || entered == null || protectedBudget == null ||
        total > protectedBudget || protectedBudget > entered ||
        total !== cents(tour.displayBudget.lineItems?.exactTotal) ||
        cents(option.plannedSpendingReserveDisplay) !== entered - protectedBudget ||
        cents(option.remainingSpendingReserveDisplay) !== entered - protectedBudget ||
        cents(option.additionalUnspentTripAllowanceDisplay) !== protectedBudget - total ||
        cents(option.totalMoneyRemainingDisplay) !== entered - total) return null;

    const proof = option.proof;
    const improvements = [];
    const quantity = (count, singular, plural) => {
      if (Number.isInteger(count) && count > 0 && count <= 60) improvements.push(count + ' ' + (count === 1 ? singular : plural));
    };
    if (option.role === 'comfort-upgrade') {
      const gain = proof?.improvements;
      const rating = gain?.ratingDelta;
      if (typeof rating === 'number' && rating >= 0.5 && rating <= 10) improvements.push('Hotel rating +' + rating.toLocaleString('en-CA', { maximumFractionDigits: 2 }) + '/10');
      quantity(gain?.gainedBreakfastStays, 'stay adds breakfast', 'stays add breakfast');
      quantity(gain?.gainedRefundableStays, 'stay adds refundable rates', 'stays add refundable rates');
    }
    if (option.role === 'maximum-adventure') {
      quantity(proof?.expansion?.extraCities, 'additional destination', 'additional destinations');
      quantity(proof?.expansion?.extraCountries, 'additional country', 'additional countries');
      quantity(proof?.expansion?.extraUsefulNights, 'additional usable night', 'additional usable nights');
    }
    let delta = null;
    if (option.role === 'comfort-upgrade' || option.role === 'maximum-adventure') {
      delta = cents(proof?.priceDeltaDisplay);
      if (proof?.ok !== true || !improvements.length || delta == null || total - delta <= 0) return null;
      if (option.role === 'comfort-upgrade' && (delta < 0 ||
          proof.originalVerifiedBaseline?.currency !== currency ||
          cents(proof.originalVerifiedBaseline?.exactTotal) !== total - delta)) return null;
    }
    const label = tour.verifiedBudgetFallback === true && tour.tourRoleLabel === 'Verified trip within budget'
      ? tour.tourRoleLabel : option.label;
    return { role: option.role, label,
      currency, total: moneyFromCents(total), entered: moneyFromCents(entered), reserve: option.remainingSpendingReserveDisplay,
      allowanceLeft: option.additionalUnspentTripAllowanceDisplay, remaining: option.totalMoneyRemainingDisplay,
      improvements, delta: delta == null ? null : moneyFromCents(delta) };
  }

  function portfolioEntry(tour) {
    const option = portfolioOption(tour);
    if (!option || !isFullyLive(tour) || !tour.cities.every(city => city?.hotel?.livePriceVerified === true)) return null;
    return { tour, role: option.role, meta: { id: option.role, label: option.label } };
  }

  function portfolioMatchesSearch(tour, search) {
    const option = portfolioOption(tour);
    return option && option.currency === search.currency && cents(option.entered) === cents(search.budget);
  }

  function portfolioOfferKey(tour, option) {
    return JSON.stringify([option.role, tour.tourId || tour.routeId, option.currency, option.total,
      (tour.legs || []).map(leg => [leg.from?.airportCode || leg.from?.code, leg.to?.airportCode || leg.to?.code,
        leg.departureDate, leg.providerDateEvidence?.ignavId]),
      (tour.cities || []).map(city => [city.id || city.cityId || city.city, city.hotel?.nuiteeHotelId,
        city.hotel?.nuiteeLiveRate?.checkin || city.hotel?.checkIn, city.hotel?.nuiteeLiveRate?.checkout || city.hotel?.checkOut,
        city.hotel?.nuiteeLiveRate?.roomName, city.hotel?.nuiteeWhitelabel?.checkoutUrl])]);
  }

  function isPortfolioSnapshot(id) { return typeof id === 'string' && id.startsWith(PORTFOLIO_SNAPSHOT_PREFIX); }

  function portfolioSnapshotId(tour) {
    const option = portfolioOption(tour);
    const owner = option && (tour.publicGuestPortfolio === true
      ? (!memberId() && 'guest:' + GUEST_ID) : memberId());
    return owner ? PORTFOLIO_SNAPSHOT_PREFIX + option.role + '-' +
      (hash(JSON.stringify([owner, portfolioOfferKey(tour, option)])) >>> 0).toString(36) : null;
  }

  function exactMoney(amount, currency) {
    const symbol = { CAD: 'C$', USD: 'US$', EUR: '€', GBP: '£', AUD: 'A$' }[currency] || '';
    return symbol + amount.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function portfolioNotes(option) {
    if (!option) return [];
    const notes = [...option.improvements];
    if (option.delta != null) {
      const difference = exactMoney(Math.abs(option.delta), option.currency);
      notes.push(option.delta === 0 ? 'Same price as Balanced Experience' :
        difference + (option.delta > 0 ? ' more than Balanced Experience' : ' less than Balanced Experience'));
    }
    return notes;
  }

  // Component prices are quoted in customer currency. The legacy display rounds its lines.
  function portfolioCosts(tour, option) {
    if (!option) return null;
    const money = values => values.map(cents).reduce((sum, amount) => sum == null || amount == null || amount < 0 ? null : sum + amount, 0);
    const flightPrices = (tour.legs || []).map(leg => leg.providerDateEvidence?.providerCurrency === option.currency
      ? leg.providerDateEvidence.providerPartyTotalAmount : null);
    const rates = (tour.cities || []).map(city => city.hotel?.nuiteeLiveRate);
    const hotelPrices = rates.map(rate => rate?.currency === option.currency ? rate.amount : null);
    const hotelFees = rates.map(rate => rate?.currency === option.currency ? rate.payAtHotelAmount : null);
    const flights = money(flightPrices), hotels = money(hotelPrices), fees = money(hotelFees);
    if (flights == null || hotels == null || fees == null || flights + hotels + fees !== cents(option.total)) return null;
    return { flights: moneyFromCents(flights), hotels: moneyFromCents(hotels), fees: moneyFromCents(fees), flightPrices, hotelPrices, hotelFees };
  }

  function tripTotal(tour) {
    const option = portfolioOption(tour);
    if (option) return option.total;
    const n = Number(tour?.displayBudget?.tripEstimate);
    return Number.isFinite(n) ? n : Number(tour?.estimatedTotalUsd) || 0;
  }

  // GV-REC-V2 team testing: a browser opted in with ?gvteam=v2 keeps its saved results, shown and failed routes apart
  // from the current engine's, so a V2 test search never reuses a saved current-engine result or its failed routes.
  // Without the opt-in every key is exactly as before.
  function engineTag() { try { return localStorage.getItem('globevoy.v2team') === '1' ? 'v2team' : ''; } catch (_) { return ''; } }
  function scoped(parts) { const tag = engineTag(); return JSON.stringify(tag ? parts.concat(tag) : parts); }
  function viewer() { return memberId() || "guest:" + GUEST_ID; }
  function cacheKey(search, member) {
    return 'globevoy.results.v3:' + scoped([search, member, viewer()]);
  }
  function savedResults(key, owner, search) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved?.trips?.some(trip => isFullyLive(trip.tour))) {
        if (!saved.trips.some(trip => hasPortfolio(trip.tour))) return saved;
        const trips = saved.portfolioOwner === (owner || 'guest:' + GUEST_ID) ? saved.trips
          .filter(trip => portfolioMatchesSearch(trip.tour, search))
          .map(trip => portfolioEntry(trip.tour)).filter(Boolean) : [];
        if (trips.length) return { ...saved, trips };
      }
    } catch (_) {}
    return null;
  }
  function shuffleParentKey(search, member) { return cacheKey(search, member) + ':shuffle-parent'; }
  function rememberShuffleParent(search, member) {
    try { sessionStorage.setItem(shuffleParentKey(search, member), PAGE_SID); } catch (_) {}
  }

  // Trips this tab has already shown for a search, so "Show other trips" rotates
  // through the API's pool instead of repeating them (GV-POOL-001).
  function seenKey(search, member) { return 'globevoy.results.seen.v1:' + scoped([search, member, viewer()]); }
  function readSeen(search, member) { try { const v = JSON.parse(sessionStorage.getItem(seenKey(search, member)) || '[]'); return Array.isArray(v) ? v.slice(-60) : []; } catch (_) { return []; } }
  function writeSeen(search, member, list) { try { sessionStorage.setItem(seenKey(search, member), JSON.stringify([...new Set(list)].slice(-60))); } catch (_) { /* storage full */ } }
  // Routes whose live check failed for THIS search (any audience), each until its own expiry
  // set by the server (poolFailedRoutes: price/availability 30 min, schedule 6 h). Failures
  // caused by time or provider limits are never listed, and nothing is excluded permanently.
  function failedKey(search) { const tag = engineTag(); return 'globevoy.results.failed.v1:' + JSON.stringify(tag ? [search, tag] : search); }
  function readFailed(search) {
    try {
      const now = Date.now(), v = JSON.parse(sessionStorage.getItem(failedKey(search)) || '[]');
      return Array.isArray(v) ? v.filter(x => x && typeof x.route === 'string' && Number(x.until) > now).slice(-40) : [];
    } catch (_) { return []; }
  }
  function writeFailed(search, entries) {
    const now = Date.now(), fresh = (Array.isArray(entries) ? entries : [])
      .filter(x => x && typeof x.route === 'string' && Number(x.retryAfterMs) > 0)
      .map(x => ({ route: x.route, until: now + Math.min(Number(x.retryAfterMs), 6 * 3600000) }));
    if (!fresh.length) return;
    const merged = readFailed(search).filter(x => !fresh.some(f => f.route === x.route)).concat(fresh).slice(-40);
    try { sessionStorage.setItem(failedKey(search), JSON.stringify(merged)); } catch (_) { /* storage full */ }
  }

  // Track page teardown via pagehide (not beforeunload) and reset cleanly on pageshow (including bfcache restore),
  // using an epoch so only fetches already in flight when pagehide fired are treated as teardown aborts.
  let pageUnloading = false;
  let pageHideEpoch = 0;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => { pageUnloading = true; pageHideEpoch += 1; });
    window.addEventListener('pageshow', () => { pageUnloading = false; });
  }
  const inFlightSearches = new Map();

  // One request returns live trips from the search's pool. options.refresh
  // skips the saved result and the trips already shown, retaining the prior card
  // if the pool is used up. An older API without pool mode falls back to one request
  // per option.
  async function findTrips(search, options) {
    const member = !!(options && options.member);
    const refresh = !!(options && options.refresh);
    const force = !!options?.force;
    const key = cacheKey(search, member);
    const owner = member ? memberId() : null;
    const flightKey = JSON.stringify([key, owner, refresh ? 'r' : force ? 'f' : 'n']);
    if (inFlightSearches.has(flightKey)) return inFlightSearches.get(flightKey);
    const promise = findTripsCore(search, options, { member, owner, refresh, force, key });
    inFlightSearches.set(flightKey, promise);
    try { return await promise; } finally { inFlightSearches.delete(flightKey); }
  }

  async function findTripsCore(search, options, { member, owner, refresh, force, key }) {
    if (member) identify(search);
    const saved = savedResults(key, owner, search);
    let parentSid;
    try { if (refresh) parentSid = sessionStorage.getItem(shuffleParentKey(search, member)); } catch (_) {}
    const lineage = refresh ? { shuffle: '1', ...(parentSid && parentSid !== PAGE_SID ? { parentSid } : {}) } : {};
    const report = (outcome, result, overrides = {}) => {
      try {
        window.GlobevoyApi?.sendSearchOutcome?.({ sid: PAGE_SID, gid: GUEST_ID, ...lineage,
          origin: search.origin, budget: search.budget, currency: search.currency, adults: search.adults,
          action: 'search_outcome', outcome, keptPrevious: overrides.keptPrevious === true });
      } catch (_) {}
      return { ...result, ...overrides };
    };
    if (options?.restore) {
      if (!saved || saved.at !== options.restore || Date.now()-saved.at >= CACHE_MS) throw Error('interrupted');
      return saved;
    }
    if (!refresh && !force && saved) {
      try {
        if (Date.now() - saved.at < CACHE_MS) return report('cache_hit', saved);
        if (Date.now() - saved.at < 15 * 60000 && window.GlobevoyJourneyQuote) {
          const quotes = await Promise.all(saved.trips.map(trip => window.GlobevoyJourneyQuote.readVerifiedQuote(trip.tour)));
          if (quotes.some(Boolean)) return report('cache_hit', saved);
        }
      } catch (_) { /* no cache */ }
    }
    const complete = (result, outcome) => {
      if (refresh && !result.trips.length && saved && Date.now()-saved.at<CACHE_MS) {
        return report(outcome, result, { at:saved.at, supplement:saved.supplement, trips: saved.trips.filter(trip => isFullyLive(trip.tour)), keptPrevious: true });
      }
      return report(outcome, result);
    };
    const api = window.GlobevoyApi;
    if (!api || !api.isConfigured || !api.isConfigured()) {
      report('api_error', {});
      throw new Error('not-configured');
    }

    const seen = refresh ? readSeen(search, member) : [];
    const failed = readFailed(search).map(x => x.route);
    const altKey=key+':verified-alternative';
    // Verified spare reuse (backend FARE_MAP_VERIFIED_ALTERNATIVES): tokens require an anonymous browser session
    // (sessionStorage, no registration/login), are single-use and expire after 90 s.
    // Deploy the backend CORS allow-list first: config verifiedAlternatives stays false until it is live
    // (docs/recs-v2/V54-SHUFFLE-FLAGS.md), so zero custom headers are sent while disabled.
    let alternative;
    const alternativesOn=!member&&window.GLOBEVOY_CONFIG?.verifiedAlternatives===true;
    if(alternativesOn)try{
      const sessionId='globevoy.verified-alternative.session';
      let id=sessionStorage.getItem(sessionId);
      if(!id){
        id=Array.from(window.crypto.getRandomValues(new Uint8Array(18)),x=>x.toString(16).padStart(2,'0')).join('');
        sessionStorage.setItem(sessionId,id);
      }
      if(refresh){
        const token=sessionStorage.getItem(altKey);
        if(token){
          // Consume locally before dispatch so concurrent/double clicks cannot replay the same single-use token.
          sessionStorage.removeItem(altKey);
          alternative={session:id,token};
        }else{
          alternative={session:id};
        }
      }else{
        alternative={session:id};
      }
    }catch(_){ /* Ordinary verification stays available. */ }
    const exactKey = failedKey(search) + '.exact';
    let failedChecks = [];
    try { failedChecks = (JSON.parse(sessionStorage.getItem(exactKey) || '[]')).filter(x => x.until > Date.now()); } catch (_) {}
    const ask = list => api.getGeneratedTour({ ...apiParams(search, 'best-balance', 1), ...lineage, pool: '1', poolShow: '3', seenRoutes: JSON.stringify(list),
      ...(failed.length ? { failedRoutes: JSON.stringify(failed) } : {}),
      ...(failedChecks.length ? { failedChecks: JSON.stringify(failedChecks.map(x=>x.check)) } : {}) }, alternative);
    const startHideEpoch = pageHideEpoch;
    let payload = null;
    let requestError;
    try { payload = await ask(seen); } catch (error) { requestError = error; }
    // Any transport/timeout/HTTP error may arrive after the first request already started paid work
    // (or because the user navigated away). Never fan out into legacy findTripsByRole on an error.
    if (!payload) {
      if (pageUnloading || pageHideEpoch !== startHideEpoch) {
        return { at: Date.now(), trips: [], noTrip: null, failed: false, aborted: true, poolSize: 0, poolRemaining: 0 };
      }
      return complete({ at: Date.now(), trips: [], noTrip: null, failed: true, poolSize: 0, poolRemaining: 0 },
        requestError?.code === 'timeout' ? 'timeout' : 'api_error');
    }
    if (pageHideEpoch !== startHideEpoch || memberId() !== owner) throw Error('interrupted');
    // "Nothing fits" is a complete answer, also without poolMode: the server leaves the marker out when no route fits the
    // budget at all. Asking again per option could only repeat it (GV-ONE-SEARCH-001).
    if (payload?.noTrip && !payload.poolMode && !payload.tour && !payload.tours?.length) {
      return complete({ at: Date.now(), trips: [], noTrip: payload.noTrip, failed: false, poolSize: 0, poolRemaining: 0 }, 'empty');
    }
    if (payload && (payload.poolMode || hasPortfolio(payload.tour) ||
        (Array.isArray(payload.tours) && payload.tours.some(hasPortfolio)))) {
      const tours = [payload.tour].concat(Array.isArray(payload.tours) ? payload.tours : []).filter(Boolean);
      const unique = [];
      const keys = new Set(seen.map(unorderedRoute));
      const publicGuest = !member && !memberId() && payload.publicV2?.audience === 'guest' &&
        payload.publicV2.portfolio === true;
      const portfolio = (publicGuest || (owner && owner === memberId())) && tours.some(hasPortfolio);
      const offerRoles = new Set();
      const balanced = portfolio && tours.find(t => t.portfolioRole === 'balanced-experience' &&
        portfolioEntry(t) && portfolioMatchesSearch(t, search));
      const balancedTotal = balanced ? portfolioOption(balanced).total : null;
      const portfolioTrips = [];
      tours.forEach(t => {
        if (hasPortfolio(t)) {
          if (!portfolio) return;
          const entry = portfolioEntry({ ...t, publicGuestPortfolio: publicGuest });
          const option = entry && portfolioOption(t);
          if (!entry || !portfolioMatchesSearch(t, search) ||
              (refresh && keys.has(unorderedRoute(routeKey(t)))) || offerRoles.has(entry.role) ||
              (balancedTotal != null && option.delta != null && cents(option.total) - cents(balancedTotal) !== cents(option.delta))) return;
          offerRoles.add(entry.role);
          portfolioTrips.push(entry);
          return;
        }
        if (!isFullyLive(t)) return;
        const k = refresh ? unorderedRoute(routeKey(t)) : routeKey(t);
        if (!keys.has(k)) { keys.add(k); unique.push(t); }
      });
      const labelled = portfolio ? portfolioTrips : unique.slice(0, 3).map(tour => {
        const role = ROLES.find(r => r.id === (tour.tourRole || tour.fareMapRole)) || ROLES[0];
        return { tour, role: role.id, meta: displayRole(tour, role) };
      });
      if(alternativesOn)try {
        if(payload.verifiedAlternativeToken)sessionStorage.setItem(altKey,payload.verifiedAlternativeToken);
        else sessionStorage.removeItem(altKey);
      }catch(_){ /* Ordinary verification stays available. */ }
      writeSeen(search, member, seen.concat(payload?.poolShownRoutes || []));
      writeFailed(search, payload?.poolFailedRoutes);
      if (Array.isArray(payload?.poolFailedChecks)) {
        const fresh = payload.poolFailedChecks.filter(x=>/^[0-9a-f]{64}$/.test(x?.check)&&x.retryAfterMs>0)
          .map(x=>({check:x.check,until:Date.now()+Math.min(x.retryAfterMs,6*3600000)}));
        const next=failedChecks.filter(x=>!fresh.some(f=>f.check===x.check)).concat(fresh).slice(-40);
        try { sessionStorage.setItem(exactKey, JSON.stringify(next)); } catch (_) {}
      }
      const result = { at: Date.now(), trips: labelled, supplement: payload.supplement, noTrip: labelled.length ? null : (payload.noTrip || null),
        poolSize: Number(payload.poolSize) || 0, poolRemaining: Number(payload.poolRemaining) || 0,
        multiCityHint: labelled.length && payload.multiCityHint ? payload.multiCityHint : null };
      if (labelled.length) {
        try { sessionStorage.setItem(key, JSON.stringify(portfolio ? { ...result, portfolioOwner: owner || 'guest:' + GUEST_ID } : result)); } catch (_) { /* storage full */ }
      }
      return complete(result, labelled.length ? 'results' : 'empty');
    }
    // Older API: its answer to this request is the main option's answer; reuse it.
    const result = await findTripsByRole(search, member, key, payload || undefined, lineage, failed);
    return complete(result, result.trips.length ? 'results' : result.failed ? (result.timedOut ? 'timeout' : 'api_error') : 'empty');
  }

  // Older API: one request per option (kept so the page works with either backend).
  async function findTripsByRole(search, member, key, prefetched, lineage, failedRoutes) {
    const api = window.GlobevoyApi;
    const roles = ROLES;
    const settled = await Promise.allSettled(roles.map((role, i) => (i === 0 && prefetched ? Promise.resolve(prefetched) :
      api.getGeneratedTour({ ...apiParams(search, role.id, i + 1), ...lineage,
        ...(failedRoutes.length ? { failedRoutes: JSON.stringify(failedRoutes) } : {}) }))));

    let noTrip = null;
    let failures = 0;
    const byRole = {};
    const pool = [];
    const seen = new Set();
    settled.forEach((result, i) => {
      if (result.status !== 'fulfilled' || !result.value) { failures += 1; return; }
      const payload = result.value;
      if (payload.noTrip && !noTrip) noTrip = payload.noTrip;
      const list = [payload.tour].concat(Array.isArray(payload.tours) ? payload.tours : []);
      list.forEach((tour, n) => {
        if (hasPortfolio(tour) || !isFullyLive(tour)) return;
        const k = routeKey(tour);
        if (n === 0 && !byRole[roles[i].id]) byRole[roles[i].id] = tour;
        if (seen.has(k)) return;
        seen.add(k);
        pool.push(tour);
      });
    });

    const chosen = [];
    const used = new Set();
    const take = tour => { chosen.push(tour); used.add(cityKey(tour)); };
    roles.forEach(role => {
      const own = byRole[role.id];
      if (own && !used.has(cityKey(own))) { take(own); return; }
      const sameRole = pool.find(t => !used.has(cityKey(t)) && (t.tourRole === role.id || t.fareMapRole === role.id));
      if (sameRole) { take(sameRole); return; }
      if (role.id === 'lowest-cost') {
        const cheapest = pool.filter(t => !used.has(cityKey(t))).sort((a, b) => tripTotal(a) - tripTotal(b))[0];
        if (cheapest) take(cheapest);
        return;
      }
      const any = pool.find(t => !used.has(cityKey(t)));
      if (any) take(any);
    });

    // Labels follow the trips as shown: "Lowest cost" is always the cheapest one.
    let labelled = chosen.map((tour, i) => ({ tour, role: roles[i] ? roles[i].id : 'best-balance' }));
    if (labelled.length > 1) {
      const lowestIndex = labelled.findIndex(x => x.role === 'lowest-cost');
      let cheapestIndex = 0;
      labelled.forEach((x, i) => { if (tripTotal(x.tour) < tripTotal(labelled[cheapestIndex].tour)) cheapestIndex = i; });
      if (lowestIndex >= 0 && cheapestIndex !== lowestIndex) {
        const a = labelled[lowestIndex].tour;
        labelled[lowestIndex].tour = labelled[cheapestIndex].tour;
        labelled[cheapestIndex].tour = a;
      }
    }
    labelled = labelled.map(x => ({ ...x, meta: displayRole(x.tour, ROLES.find(r => r.id === x.role) || ROLES[0]) }));

    const result = { at: Date.now(), trips: labelled, noTrip: labelled.length ? null : noTrip, failed: !labelled.length && failures === roles.length,
      timedOut: settled.some(row => row.status === 'rejected' && row.reason?.code === 'timeout') };
    if (labelled.length) {
      try { sessionStorage.setItem(key, JSON.stringify(result)); } catch (_) { /* storage full */ }
    }
    return result;
  }

  // Hand a trip to the existing trip-details and booking pages.
  function tripDetailsUrl(tour, search) {
    const portfolioId = portfolioSnapshotId(tour);
    const id = portfolioId || 'gv2-' + Math.abs(hash(routeKey(tour) + '|' +
      (tour.itineraryDatePlan?.canonicalDepartureDate || '') + '|' + search.budget)).toString(36);
    const clone = JSON.parse(JSON.stringify(tour));
    try { localStorage.setItem('globevoy.generated.snapshot.v1.' + id, JSON.stringify({ version: 'GV-WEB-2', savedAt: new Date().toISOString(), tour: clone })); } catch (_) { /* private mode */ }
    try {
      sessionStorage.setItem('globevoy.multi.selected.v1', JSON.stringify(clone));
      if (portfolioId) sessionStorage.setItem('globevoy.multi.selected.portfolio-id.v1', id);
      else sessionStorage.removeItem('globevoy.multi.selected.portfolio-id.v1');
    } catch (_) { /* private mode */ }
    try { window.name = 'globevoy.trip.handoff.v1:' + JSON.stringify({ id, tour: clone }); } catch (_) { /* too large */ }
    const p = new URLSearchParams();
    p.set('generated', 'true');
    p.set('saved', 'true');
    p.set('snapshot', id);
    p.set('variant', id);
    p.set('origin', search.origin);
    p.set('budget', String(search.budget));
    p.set('currency', search.currency);
    p.set('passengers', String(search.adults));
    p.set('adults', String(search.adults));
    p.set('children', '0');
    p.set('tripLength', 'auto');
    p.set('dateMode', 'flexible');
    p.set('savedStops', (tour.cities || []).map(c => c.id || c.cityId || c.code).join(','));
    const departure = tour.itineraryDatePlan?.canonicalDepartureDate;
    if (departure) { p.set('savedDepartureDate', departure); p.set('departureDate', departure); }
    if (search.month) p.set('month', search.month);
    p.set('handoff', 'same-tab');
    return 'multi-city-trip.html?' + p.toString();
  }

  // Keep the trip in this browser and put its snapshot in the address.
  function saveInBrowser(tour, search) {
    if (hasPortfolio(tour) && (!memberId() || !portfolioSnapshotId(tour))) return null;
    const details = new URL(tripDetailsUrl(tour, search), location.href);
    const p = details.searchParams;
    p.set('pace', search.pace);
    p.delete('handoff');
    if (isPortfolioSnapshot(p.get('snapshot'))) {
      try {
        if (!localStorage.getItem('globevoy.generated.snapshot.v1.' + p.get('snapshot'))) return null;
      } catch (_) { return null; }
    }
    try { history.replaceState(null, '', 'results.html?' + p.toString()); } catch (_) { /* sandboxed */ }
    return p.get('snapshot');
  }

  function savedTrip(query) {
    const q = query || new URLSearchParams(location.search);
    if (q.get('saved') !== 'true') return null;
    const id = q.get('snapshot');
    if (isPortfolioSnapshot(id)) return window.GlobevoyTripHandoff?.readTour(q) || null;
    try {
      const env = id ? JSON.parse(localStorage.getItem('globevoy.generated.snapshot.v1.' + id) || 'null') : null;
      if (env?.tour?.cities?.length && !hasPortfolio(env.tour)) return env.tour;
    } catch (_) { /* fall through */ }
    try {
      const tour = JSON.parse(sessionStorage.getItem('globevoy.multi.selected.v1') || 'null');
      if (tour?.cities?.length && !hasPortfolio(tour)) return tour;
    } catch (_) { /* none */ }
    return null;
  }

  function hash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }

  window.GlobevoyTripSearch = Object.freeze({
    pageSid: PAGE_SID,
    guestId: GUEST_ID, viewer, cacheKey,
    ROLES, CURRENCIES, PACES, resultsUrl, startSearch, searchStarted, readSearch, apiParams, isMember, signIn, isFullyLive, findTrips, rememberShuffleParent,
    tripDetailsUrl, tripTotal, saveInBrowser, savedTrip, hasPortfolio, portfolioOption, portfolioEntry, portfolioNotes,
    portfolioCosts, exactMoney, isPortfolioSnapshot, portfolioSnapshotId
  });
})();
