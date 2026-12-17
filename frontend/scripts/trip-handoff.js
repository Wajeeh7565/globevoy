// GV-BOOK-001. New selections travel in same-origin navigation state and one
// tab-local backup. Older saved links keep their original restore protocol.
(function (root) {
  'use strict';
  const SNAPSHOT_PREFIX = 'globevoy.generated.snapshot.v1.';
  const SESSION_KEY = 'globevoy.multi.selected.v1';
  const PORTFOLIO_SESSION_ID = 'globevoy.multi.selected.portfolio-id.v1';
  const WINDOW_PREFIX = 'globevoy.trip.handoff.v1:';

  const params = () => new URLSearchParams(root.location?.search || '');
  const hasCities = t => Boolean(t && Array.isArray(t.cities) && t.cities.length);
  const safeDate = v => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; };

  const SLOT = 'globevoy.booking.selection.v1';
  const isSelection = id => /^gv2-(?:p-)?b1-/.test(id || '');
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

  // A per-tab proof separates guest sessions even if a browser restores old
  // history after site data is cleared. It never goes into analytics or URLs.
  function guestProof(create) {
    try {
      const key = SLOT + '.proof';
      if (create && !root.sessionStorage.getItem(key)) {
        root.sessionStorage.setItem(key, hex(root.crypto.getRandomValues(new Uint8Array(16))));
      }
      return root.sessionStorage.getItem(key);
    } catch (_) { return null; } // history-only mode
  }

  // Bind the complete serialized selection to the current principal, independent
  // of analytics storage. This checksum is not authority to assert live prices.
  async function selectionId(tour, nonce, owner, create = false) {
    const search = root.GlobevoyTripSearch;
    const portfolio = search.hasPortfolio(tour);
    if (portfolio && (!search.portfolioOption(tour) || (tour.publicGuestPortfolio === true) !== !owner)) return null;
    const data = JSON.stringify([nonce, owner, owner ? null : guestProof(create), tour]);
    const digest = await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return (portfolio ? 'gv2-p-b1-' : 'gv2-b1-') + nonce + '-' + hex(new Uint8Array(digest));
  }

  async function prepare(tour, owner) {
    const nonce = hex(root.crypto.getRandomValues(new Uint8Array(16)));
    const id = await selectionId(tour, nonce, owner, true);
    return id ? {id, nonce, tour} : null;
  }

  function backup(selection) {
    try {
      const raw = JSON.stringify(selection);
      root.sessionStorage.setItem(SLOT, raw);
      return root.sessionStorage.getItem(SLOT) === raw;
    } catch (_) { return false; }
  }

  async function selected(id) {
    const search = root.GlobevoyTripSearch;
    const owner = search.memberId();
    for (const read of [
      () => root.history.state?.[SLOT],
      () => JSON.parse(root.sessionStorage.getItem(SLOT))
    ]) {
      try {
        const item = read();
        if (item?.id !== id || !hasCities(item.tour) || !/^[0-9a-f]{32}$/.test(item.nonce)) continue;
        if (await selectionId(item.tour, item.nonce, owner) === id && search.memberId() === owner) return item;
      } catch (_) { /* blocked or damaged copy: try the next exact source */ }
    }
    return null;
  }

  // Never put evidence in the URL, window.name or a cross-origin navigation.
  function forward(event, selection) {
    if (!selection || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const url = new URL(event.currentTarget.href);
    if (url.origin !== root.location.origin || url.searchParams.get('snapshot') !== selection.id) return;
    if (backup(selection)) return; // ordinary anchor navigation
    // pushState is same-origin only. Reload the destination at that entry,
    // keeping the exact offer even when both storage APIs reject writes.
    try {
      root.history.pushState({ [SLOT]: selection }, '', url.href);
      event.preventDefault();
      root.location.reload();
    } catch (_) { /* destination will show recovery, never an unrelated tour */ }
  }

  // A cached document can otherwise bypass load() on Back after sign-out.
  const pageOwner = root.GlobevoyTripSearch?.memberId?.();
  root.addEventListener?.('pageshow', event => {
    if (event.persisted && root.GlobevoyTripSearch?.memberId?.() !== pageOwner) {
      root.document.documentElement.hidden = true;
      root.location.replace('./index.html');
    }
  });

  let current;
  function carry(anchor) {
    if (anchor && current) anchor.addEventListener('click', event => forward(event, current));
  }

  function fromWindow(wanted) {
    try {
      const raw = String(root.name || '');
      if (!raw.startsWith(WINDOW_PREFIX)) return null;
      const parsed = JSON.parse(raw.slice(WINDOW_PREFIX.length));
      if (!wanted || parsed?.id !== wanted) return null;
      root.name = '';
      return hasCities(parsed?.tour) ? parsed.tour : null;
    } catch (_) { return null; }
  }
  function fromSnapshot(id) {
    if (!id) return null;
    try { const parsed = JSON.parse(root.localStorage.getItem(SNAPSHOT_PREFIX + id) || 'null'); return hasCities(parsed?.tour) ? parsed.tour : null; } catch (_) { return null; }
  }
  function fromSession() {
    try { const parsed = JSON.parse(root.sessionStorage.getItem(SESSION_KEY) || 'null'); return hasCities(parsed) ? parsed : null; } catch (_) { return null; }
  }

  function readTour(q = params()) {
    const id = String(q.get('snapshot') || '').trim();
    if (isSelection(id)) return null;
    const search = root.GlobevoyTripSearch;
    if (search?.isPortfolioSnapshot(id)) {
      const exact = fromWindow(id) || fromSnapshot(id);
      if (exact) return search.portfolioSnapshotId(exact) === id ? exact : null;
      try {
        if (root.sessionStorage.getItem(PORTFOLIO_SESSION_ID) === id) {
          const selected = fromSession();
          return search.portfolioSnapshotId(selected) === id ? selected : null;
        }
      } catch (_) { /* storage unavailable */ }
      return null;
    }
    const tour = id ? fromWindow(id) || fromSnapshot(id) : fromSession();
    return search?.hasPortfolio(tour) ? null : tour;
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

  function remember(tour) {
    try { root.sessionStorage.setItem(SESSION_KEY, JSON.stringify(tour)); } catch (_) { /* storage full or blocked */ }
  }

  async function load(q = params()) {
    const id = q.get('snapshot');
    if (isSelection(q.get('variant')) && q.get('variant') !== id) return null;
    if (isSelection(id)) {
      current = await selected(id);
      if (!current) return null;
      // Pin this entry for reload/back after another offer replaces the tab slot.
      try {
        if (!root.history.state?.[SLOT]) root.history.replaceState({ ...root.history.state, [SLOT]: current }, '');
      } catch (_) { /* the session copy still works */ }
      carry(root.document?.getElementById('gv-booking-back'));
      return current.tour;
    }
    let tour = readTour(q);
    if (root.GlobevoyTripSearch?.isPortfolioSnapshot(id) || id?.startsWith('gv2-')) return tour;
    if (!tour) { try { tour = await restoreTour(q); } catch (_) { tour = null; } }
    if (tour) remember(tour);
    return tour;
  }

  const api = { prepare, backup, forward, carry, isSelection, SNAPSHOT_PREFIX, SESSION_KEY, readTour, restoreTour, load, remember, safeDate };
  root.GlobevoyTripHandoff = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
