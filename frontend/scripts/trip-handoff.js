// GV-WEB-3 — reads the trip the results page handed over, for the itinerary and booking pages.
//
// Order: the same-tab window.name handoff, the copy kept with this page's history entry,
// the snapshot saved in this browser, the tab's current trip, then (for shared links) the
// backend's restore of the saved stops. Signed quote checks stay in GlobevoyJourneyQuote;
// nothing here prices a trip.
//
// GV-BOOK-CONTINUITY-001: a trip is only shown under the address it was chosen with. When
// browser storage is full or blocked the trip stays with the history entry (reload, Back)
// and is passed on by the next click in the same tab.
(function (root) {
  'use strict';
  const SNAPSHOT_PREFIX = 'globevoy.generated.snapshot.v1.';
  const SESSION_KEY = 'globevoy.multi.selected.v1';
  const SESSION_ID = 'globevoy.multi.selected.portfolio-id.v1'; // the snapshot id of the trip in SESSION_KEY
  const WINDOW_PREFIX = 'globevoy.trip.handoff.v1:';
  const HISTORY_KEY = 'globevoyTrip';

  const params = () => new URLSearchParams(root.location?.search || '');
  const hasCities = t => Boolean(t && Array.isArray(t.cities) && t.cities.length);
  const safeDate = v => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; };

  // A portfolio trip also belongs to one visitor. A guest's ID changes on every page when
  // storage is blocked, so the copy that travels in the tab names the guest it was made for.
  function belongs(tour, id, guest) {
    const search = root.GlobevoyTripSearch;
    if (!hasCities(tour)) return false;
    return search?.isPortfolioSnapshot(id) ? search.portfolioSnapshotId(tour, guest) === id : !search?.hasPortfolio(tour);
  }
  function fromWindow(id) {
    try {
      const raw = String(root.name || '');
      if (!raw.startsWith(WINDOW_PREFIX)) return null;
      const item = JSON.parse(raw.slice(WINDOW_PREFIX.length));
      if (item?.id !== id) return null;
      root.name = '';
      return belongs(item.tour, id, item.guest) ? item : null;
    } catch (_) { return null; }
  }
  function fromHistory(id) {
    try { const item = root.history.state?.[HISTORY_KEY]; return item?.id === id && belongs(item.tour, id, item.guest) ? item : null; } catch (_) { return null; }
  }
  function fromSnapshot(id) {
    if (!id) return null;
    try { const parsed = JSON.parse(root.localStorage.getItem(SNAPSHOT_PREFIX + id) || 'null'); return hasCities(parsed?.tour) ? parsed.tour : null; } catch (_) { return null; }
  }
  function fromSession() {
    try { const parsed = JSON.parse(root.sessionStorage.getItem(SESSION_KEY) || 'null'); return hasCities(parsed) ? parsed : null; } catch (_) { return null; }
  }

  function sessionId() {
    try { return root.sessionStorage.getItem(SESSION_ID); } catch (_) { return null; }
  }
  function stored(id) {
    const snapshot = fromSnapshot(id);
    if (snapshot) return belongs(snapshot, id) ? snapshot : null;
    const tour = sessionId() === id ? fromSession() : null;
    return belongs(tour, id) ? tour : null;
  }

  // The trip on this page when browser storage could not keep it.
  let carried = null;
  function keep(item) {
    if (JSON.stringify(stored(item.id)) === JSON.stringify(item.tour)) return;
    carried = item;
    try { root.history.replaceState({ ...root.history.state, [HISTORY_KEY]: item }, ''); } catch (_) { /* too large: the next click still carries it */ }
  }
  // Pass that trip on with an ordinary click on a link to one of our own pages about the same trip.
  function carry(link) {
    link?.addEventListener('click', event => {
      if (!carried || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.href, root.location.href);
      if (url.origin !== root.location.origin || url.searchParams.get('snapshot') !== carried.id) return;
      try { root.name = WINDOW_PREFIX + JSON.stringify(carried); } catch (_) { /* too large */ }
    });
  }

  function readTour(q = params()) {
    const id = String(q.get('snapshot') || '').trim();
    if (!id) { // a trip opened from the account (booking-account-bridge-706a.js), or an old address
      const tour = fromSession(), saved = q.get('accountTrip');
      if (saved && tour?.savedAccountContext706A?.tripId !== saved) return null;
      return root.GlobevoyTripSearch?.hasPortfolio(tour) ? null : tour;
    }
    const item = fromWindow(id) || fromHistory(id);
    if (item) { keep(item); return item.tour; }
    return stored(id);
  }

  async function restoreTour(q = params()) {
    const api = root.GlobevoyApi;
    if (!q.get('savedStops') && !q.get('savedStopRefs')) return null;
    if (!api?.getGeneratedTourControl || !api.isConfigured?.()) return null;
    const p = {};
    q.forEach((value, key) => { if (key !== 'generated' && key !== 'multi') p[key] = value; });
    p.action = 'restore';
    p.currentStops = q.get('savedStops') || '';
    p.currentStopRefs = q.get('savedStopRefs') || '';
    p.variant = q.get('snapshot') || q.get('variant') || 'saved-route';
    const departure = safeDate(q.get('savedDepartureDate') || q.get('departureDate'));
    if (departure) { p.departureDate = departure; p.currentDepartureDate = departure; p.preserveDates = 'true'; }
    const payload = await api.getGeneratedTourControl(p);
    if (!payload || payload.supported === false) return null;
    const tour = payload.tour || (Array.isArray(payload.tours) ? payload.tours[0] : null);
    return hasCities(tour) && !root.GlobevoyTripSearch?.hasPortfolio(tour) ? tour : null;
  }

  // Removing first means a failed write leaves no trip behind, never the previous one.
  function remember(tour, id = String(params().get('snapshot') || '').trim()) {
    try {
      root.sessionStorage.removeItem(SESSION_ID);
      root.sessionStorage.removeItem(SESSION_KEY);
      root.sessionStorage.setItem(SESSION_KEY, JSON.stringify(tour));
      if (id) root.sessionStorage.setItem(SESSION_ID, id);
    } catch (_) { /* storage full or blocked */ }
  }

  async function load(q = params()) {
    let tour = readTour(q);
    if (root.GlobevoyTripSearch?.isPortfolioSnapshot(q.get('snapshot'))) return tour;
    let restored = false;
    if (!tour) { try { tour = await restoreTour(q); restored = !!tour; } catch (_) { tour = null; } }
    if (tour) remember(tour);
    if (restored && q.get('snapshot')) keep({ id: q.get('snapshot'), tour });
    return tour;
  }

  const api = { SNAPSHOT_PREFIX, SESSION_KEY, readTour, restoreTour, load, remember, carry, safeDate };
  root.GlobevoyTripHandoff = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
