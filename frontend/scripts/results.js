// GlobeVoy results page: live trips on the route map from the Route Preview design.
(function () {
  'use strict';
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const S = window.GlobevoyTripSearch;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const constrained = () => reduce.matches || Boolean(navigator.connection?.saveData);
  const search = S.readSearch();
  const member = S.isMember();

  // ---------- formatting ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SYMBOL = { CAD: 'C$', USD: 'US$', EUR: '€', GBP: '£', AUD: 'A$' };
  function money(amount, currency) {
    const n = Math.round(Number(amount) || 0);
    return (SYMBOL[currency] || '') + n.toLocaleString('en-CA');
  }
  function day(iso, opts) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(iso || ''))) return '';
    const d = new Date(String(iso).slice(0, 10) + 'T12:00:00');
    return d.toLocaleDateString('en-CA', opts || { month: 'short', day: 'numeric' });
  }
  function dateRange(a, b) {
    if (!a) return '';
    const yA = String(a).slice(0, 4), yB = String(b || '').slice(0, 4);
    if (!b) return day(a, { month: 'short', day: 'numeric', year: 'numeric' });
    return day(a) + (yA !== yB ? ', ' + yA : '') + ' – ' + day(b, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const cityName = c => c?.displayCity || c?.city || '';
  const originName = () => String(search.origin).replace(/\s*\([A-Z]{3}\)\s*$/, '');

  // ---------- loading screen ----------
  function startLoading() {
    $('#loading-budget').textContent = search.budget ? money(search.budget, search.currency) : 'your budget';
    $('#loading-origin').textContent = originName();
    $('#loading-party').textContent = plural(search.adults, 'traveller', 'travellers');
    if (search.month) $('#loading-sub').lastChild.textContent = ' · ' + day(search.month + '-15', { month: 'long', year: 'numeric' });
    drawLoadingArcs();
    $('#loading-hint').textContent = 'Finding trips for you…';
  }
  function drawLoadingArcs() {
    // Decorative: arcs from the origin dot to points across the "globe".
    const targets = [[205, 92], [268, 120], [318, 70], [362, 104], [410, 64], [455, 118], [500, 84], [538, 132], [250, 160], [430, 150], [340, 150], [560, 98]];
    const ox = 110, oy = 185;
    const arcs = targets.map(([x, y], i) => {
      const mx = (ox + x) / 2, my = Math.min(oy, y) - 55 - (i % 3) * 14;
      return `<path class="arc" style="--i:${i}" d="M${ox} ${oy} Q${mx} ${my} ${x} ${y}" pathLength="1"/>`;
    }).join('');
    const dots = targets.map(([x, y], i) => `<circle class="dot" style="--i:${i}" cx="${x}" cy="${y}" r="3.5"/>`).join('');
    $('.loading-arcs').innerHTML = arcs;
    $('.loading-dots').innerHTML = dots;
  }
  function stopLoading() {
    $('#loading').hidden = true;
    document.body.classList.remove('is-loading');
  }

  // ---------- state pages (no trip / error) ----------
  function showState(kind, opts) {
    stopLoading();
    $('#results').hidden = true;
    const st = $('#state');
    st.hidden = false;
    st.dataset.kind = kind;
    $('#state-kicker').textContent = opts.kicker;
    $('#state-title').textContent = opts.title;
    $('#state-copy').textContent = opts.copy;
    const primary = $('#state-primary');
    primary.textContent = opts.primaryText;
    primary.href = opts.primaryHref;
    if (opts.primaryClick) primary.addEventListener('click', opts.primaryClick, { once: true });
    $('#state-secondary').href = homeUrl();
    document.title = opts.title + ' | GlobeVoy';
    $('#main').focus();
  }
  function homeUrl() {
    const p = new URLSearchParams({ origin: search.origin, budget: String(search.budget), currency: search.currency, adults: String(search.adults) });
    if (search.month) p.set('month', search.month);
    p.set('pace', search.pace);
    return './index.html?' + p.toString() + '#search';
  }
  function retryUrl(budget) {
    return S.resultsUrl({ ...search, budget });
  }

  // ---------- trip view model ----------
  let trips = [], active = 0, view = null, savedView = false;
  function buildView(tour) {
    const cur = tour.displayBudget?.currency || search.currency;
    const origin = tour.origin || tour.legs?.[0]?.from || {};
    const legs = tour.legs || [];
    const cities = (tour.cities || []).map((c, i) => {
      const inbound = legs[i] || {};
      const stopInfo = inbound.to || {};
      return {
        id: 'c' + i,
        name: c.city,
        country: c.country,
        cc: String(stopInfo.countryCode || c.countryCode || '').toLowerCase(),
        coords: [Number(c.latitude ?? c.lat), Number(c.longitude ?? c.lng)],
        nights: Number(c.nights) || 0,
        arrive: stopInfo.arrivalDate || inbound.arrivalDate || inbound.departureDate || c.hotel?.checkIn,
        leave: stopInfo.departureDate || c.hotel?.checkOut,
        hotel: c.hotel || null,
        vibes: c.vibes || [],
        inbound
      };
    });
    return {
      tour, cur,
      origin: { name: cityName(origin) || originName(), country: origin.country || '', cc: String(origin.countryCode || '').toLowerCase(), coords: [Number(origin.latitude), Number(origin.longitude)] },
      cities, legs,
      start: tour.itineraryDatePlan?.canonicalDepartureDate || legs[0]?.departureDate,
      end: tour.itineraryDatePlan?.canonicalReturnDate || legs[legs.length - 1]?.departureDate,
      nights: Number(tour.totalNights || tour.tripDurationNights) || cities.reduce((s, c) => s + c.nights, 0)
    };
  }

  // Restore only the selected index on this history entry. No quote, token,
  // owner or itinerary is persisted here. The production cache validates ownership.
  let batchAt = 0;
  function previousCard(at, count) {
    if (savedView || !Number.isSafeInteger(at) || at <= 0) return 0;
    try {
      const saved = history.state?.gvSelectedCard;
      if (saved?.at === at && Number.isInteger(saved.index) && saved.index >= 0 && saved.index < count)
        return saved.index;
    } catch (_) {}
    return 0;
  }
  function rememberCard(index) {
    if (!batchAt || savedView) return;
    try {
      const state = history.state;
      if (state != null && (typeof state !== 'object' || Array.isArray(state))) return;
      history.replaceState({ ...state, gvSelectedCard: { at: batchAt, index } }, '');
    } catch (_) { /* History may be unavailable. The active selection still works. */ }
  }
  function cardTitle(t) {
    if (t.role === 'best-balance' && t.meta.label === 'Best use of your budget') return 'Best Value';
    return t.meta.label;
  }

  // ---------- option tabs ----------
  function renderTabs() {
    const wrap = $('#option-tabs');
    wrap.innerHTML = trips.map((t, i) => {
      const v = t.view;
      return `<button class="option-tab" role="tab" id="option-${i}" aria-selected="${i === active}" tabindex="${i === active ? 0 : -1}" data-option="${i}">
        <span class="option-role">${esc(cardTitle(t))}</span>
        <strong>${esc(v.cities.map(c => c.name).join(' → '))}</strong>
        <span class="option-meta"><span>${plural(v.nights, 'night', 'nights')}</span><span>${t.portfolio ? S.exactMoney(t.portfolio.total, v.cur) : money(t.tour.displayBudget?.tripEstimate, v.cur)}</span></span>
      </button>`;
    }).join('');
    $$('.option-tab').forEach(b => {
      b.addEventListener('click', () => selectTrip(Number(b.dataset.option)));
      b.addEventListener('keydown', e => {
        const n = trips.length;
        let to = null;
        if (e.key === 'ArrowRight') to = (active + 1) % n;
        if (e.key === 'ArrowLeft') to = (active + n - 1) % n;
        if (to !== null) { e.preventDefault(); selectTrip(to); $('#option-' + to).focus(); }
      });
    });
    $('#options-note').textContent = savedView && trips[0]?.portfolio ? 'Saved in this browser' : member
      ? (trips.length > 1 ? '' : 'One trip passed every live price check')
      : '';
  }

  // GV-ANALYTICS-9A: what the traveller did with the trips shown (view, book, save, or
  // "show other trips" = not these). Sent only when the backend has feedback enabled.
  function feedback(action, i = active, extra) {
    const t = trips[i];
    if (!t || savedView || !(window.GlobevoyApi && window.GlobevoyApi.sendTripFeedback)) return;
    const cities = (t.tour?.cities || t.tour?.stops || []).map(c => c.cityId || c.id).filter(Boolean).slice(0, 4);
    const role = t.role || t.tour?.tourRole || 'none';
    window.GlobevoyApi.sendTripFeedback({ sid: S.pageSid, action, role, rank: i + 1, cities, page: (Number(new URLSearchParams(location.search).get('more')) || 0) + 1, ...(extra || {}) });
    // The trip page's partner links are attributed to this search and trip.
    if (action === 'book_click') try { sessionStorage.setItem('globevoy.analytics.ref.v1', JSON.stringify({ sid: S.pageSid, role, rank: i + 1, at: Date.now() })); } catch (_) {}
  }

  function selectTrip(i, byUser = true) {
    if (!trips[i]) return;
    if (byUser && i !== active) feedback('view', i);
    active = i;
    if (byUser) rememberCard(i);
    $$('.option-tab').forEach((b, n) => { b.setAttribute('aria-selected', String(n === i)); b.tabIndex = n === i ? 0 : -1; });
    view = trips[i].view;
    stopFrame();
    renderTrip(trips[i]);
    choices?.buttons();
    resetJourney();
  }

  // ---------- trip details ----------
  function renderTrip(t) {
    const v = t.view, tour = t.tour, b = tour.displayBudget || {};
    const portfolio = t.portfolio;
    const costs = S.portfolioCosts(tour, portfolio);
    $('#trip-title').innerHTML = v.cities.map(c => `<span class="title-stop">${flag(c.cc)}${esc(c.name)}</span>`).join(' → ');
    $('#trip-meta').innerHTML = [plural(v.nights, 'night', 'nights'), dateRange(v.start, v.end), plural(search.adults, 'traveller', 'travellers')]
      .map(x => `<span>${esc(x)}</span>`).join('');
    const verified = t.verifiedUntil > Date.now();
    $('#live-note').textContent = verified ? 'Live prices, checked ' + checkedAgo(tour) : 'Previous prices · verification required';
    const parts = [['Flights', costs?.flights ?? b.flightEstimate, 'f'], ['Hotels', costs ? costs.hotels + costs.fees : b.accommodationEstimate, 'h'],
      ['Spending money', portfolio?.reserve ?? b.reserveAmount, 'r'], ['Left over', portfolio?.allowanceLeft ?? b.amountLeft, 'l']];
    const total = portfolio?.entered || Number(b.totalBudget) || parts.reduce((n, x) => n + (Number(x[1]) || 0), 0) || 1;
    $('#budget-bar').innerHTML = parts.map(([k, val, c]) => `<span class="seg seg-${c}" style="width:${Math.max(0, Number(val) || 0) / total * 100}%"></span>`).join('');
    $('#budget-bar').setAttribute('aria-label', parts.map(([k, val]) =>
      `${k} ${portfolio && (costs || k === 'Spending money' || k === 'Left over') ? S.exactMoney(val, v.cur) : money(val, v.cur)}`).join(', ') +
      ' of ' + (portfolio ? S.exactMoney(total, v.cur) : money(total, v.cur)));
    $('#summary-currency').textContent = v.cur + ' · ' + (search.adults === 1 ? 'for 1 traveller' : 'for ' + search.adults + ' travellers');
    $('#summary-total').innerHTML = (portfolio ? S.exactMoney(portfolio.total, v.cur) : money(b.tripEstimate, v.cur)) + ' <small>flights and hotels</small>';
    $('#summary-line').textContent = 'of your ' + (portfolio ? S.exactMoney(portfolio.entered, v.cur) : money(b.totalBudget || search.budget, v.cur)) + ' budget';
    $('#summary-list').innerHTML = [
      ['Flights', costs ? S.exactMoney(costs.flights, v.cur) : money(b.flightEstimate, v.cur), 'f', verified && (!portfolio || costs) ? 'Live' : 'Estimate'],
      ['Hotels, ' + plural(v.nights, 'night', 'nights'), costs ? S.exactMoney(costs.hotels + costs.fees, v.cur) : money(b.accommodationEstimate, v.cur), 'h', verified && (!portfolio || costs) ? 'Live' : 'Estimate'],
      ['Spending money', portfolio ? S.exactMoney(portfolio.reserve, v.cur) : money(b.reserveAmount, v.cur), 'r'],
      ['Left over', portfolio ? S.exactMoney(portfolio.allowanceLeft, v.cur) : money(b.amountLeft, v.cur), 'l']
    ].map(([k, val, c, tag]) => `<div><dt><i class="key seg-${c}"></i>${esc(k)}${tag ? ` <em class="tag">${tag}</em>` : ''}</dt><dd>${esc(val)}</dd></div>`).join('');
    $('#summary-budget').textContent = (portfolio ? S.exactMoney(portfolio.entered, v.cur) : money(b.totalBudget || search.budget, v.cur)) + ' ' + v.cur;
    const notes = S.portfolioNotes(portfolio);
    $('#summary-note').textContent = [...notes, 'You confirm the final price when you book with the airline and hotel.'].join(' · ');
    $('#summary-origin').textContent = [v.origin.name, v.origin.country].filter(Boolean).join(', ');
    $('#book').href = S.tripDetailsUrl(tour, search);
    $('#book').onclick = () => feedback('book_click');
    const save = $('#save-portfolio-option');
    save.hidden = !member || !portfolio || savedView;
    save.textContent = 'Save in this browser';
    const saveSelected = () => {
      if (S.saveInBrowser(tour, search)) {
        $('#portfolio-save-status').textContent = portfolio.label + ' saved in this browser.';
        save.textContent = 'Saved in this browser';
        const mobileSave = $('.mobile-breakdown [data-save-portfolio]');
        if (mobileSave) mobileSave.textContent = save.textContent;
        feedback('save', active);
      } else {
        $('#portfolio-save-status').textContent = 'This browser could not save the option.';
      }
    };
    $('#portfolio-save-status').textContent = '';
    save.onclick = member && portfolio && !savedView ? saveSelected : null;
    window.__gvGeneratedTour = tour;

    renderJourneyCards(v);
    v.cities.forEach(loadCityPhoto);
    loadOriginPhoto(v);
    renderRail();
    $('.mobile-breakdown')?.remove();
    const d = document.createElement('details');
    d.className = 'mobile-breakdown';
    d.innerHTML = '<summary>Price breakdown</summary>' + $('#summary-list').outerHTML.replace('id="summary-list"', '') + `<p>Budget ${esc($('#summary-budget').textContent)}. ${esc($('#summary-note').textContent)}</p><a class="btn primary" href="${esc($('#book').href)}">View trip &amp; book</a>`;
    if (member && portfolio && !savedView) {
      const mobileSave = document.createElement('button');
      mobileSave.type = 'button';
      mobileSave.className = 'btn';
      mobileSave.dataset.savePortfolio = '';
      mobileSave.textContent = save.textContent;
      mobileSave.addEventListener('click', saveSelected);
      d.appendChild(mobileSave);
    }
    $('.dest-section').before(d);
  }
  const VIBES = { beach: 'beaches', relaxation: 'slow days', culture: 'culture', nightlife: 'nightlife', food: 'food', nature: 'nature', history: 'history', architecture: 'architecture', adventure: 'adventure', shopping: 'shopping', family: 'family time', romance: 'romance', art: 'art', music: 'music' };
  const vibeLine = list => 'For ' + list.slice(0, 3).map(v => VIBES[v] || v).join(', ').replace(/, ([^,]*)$/, ' and $1');
  function checkedAgo(tour) {
    const times = (tour.legs || []).map(l => Date.parse(l.cheapestOneWay?.observedAt || '')).filter(Number.isFinite);
    if (!times.length) return 'just now';
    const mins = Math.round((Date.now() - Math.min(...times)) / 60000);
    return mins <= 1 ? 'just now' : mins + ' minutes ago';
  }

  // ---------- journey cards (start, each stop, home) ----------
  const ICON_FLIGHT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 7 2 6-8 2 1-3 9 5 3-1 2-7-2-4 4-2-1 2-5-5-3Z"/></svg>';
  const ICON_BED = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18V7m0 7h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="2"/></svg>';
  function legPrice(leg) {
    const amount = view.tour.displayBudget?.lineItems?.flights?.[view.legs.indexOf(leg)];
    if (Number.isFinite(amount)) return amount;
    const f = leg?.cheapestOneWay || {};
    if (view.cur === (f.displayCurrency || f.currency) && Number.isFinite(Number(f.partyTotalAmountDisplay ?? f.displayPrice))) return Number(f.partyTotalAmountDisplay ?? f.displayPrice);
    const rate = Number(view.tour.displayBudget?.exchangeRateFromUsd) || 1;
    return Number(leg?.amountUsd) * rate;
  }
  function stayPrice(c) {
    const line = view.tour.displayBudget?.lineItems?.stays?.[view.cities.indexOf(c)];
    if (line) return line.room + line.mandatoryFees;
    const rate = Number(view.tour.displayBudget?.exchangeRateFromUsd) || 1;
    return Number(c.hotel?.totalStayUsd ?? c.hotel?.estimatedStayUsd) * rate;
  }
  const dayIndex = iso => Math.round((Date.parse(String(iso).slice(0, 10)) - Date.parse(String(view.start).slice(0, 10))) / 864e5) + 1;
  const flightTime = m => (Number(m) > 0 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '');
  function flightRow(leg, label) {
    const f = leg?.cheapestOneWay || {}, price = legPrice(leg);
    const how = [f.stops === 0 ? 'Nonstop' : (f.stops ? plural(f.stops, 'stop', 'stops') : ''), flightTime(f.durationMinutes)].filter(Boolean).join(', ');
    return `<div class="jrow"><span class="jicon">${ICON_FLIGHT}</span><div class="jtext"><span class="jlabel">${esc(label)} · ${esc(day(leg?.departureDate))}</span><strong>${esc(f.carrier || 'Flight')}</strong>${how ? `<span>${esc(how)}</span>` : ''}</div>${Number.isFinite(price) ? `<div class="jprice">${money(price, view.cur)}<em>${trips[active]?.verifiedUntil > Date.now() ? 'Live' : 'Estimate'}</em></div>` : ''}</div>`;
  }
  function stayRow(c) {
    const price = stayPrice(c), name = c.hotel?.name || c.hotel?.hotelName, rating = Number(c.hotel?.rating);
    if (!name) return '';
    // GV-HOTEL-FEES-001: local taxes paid at the hotel are in the price shown here, but not in the
    // hotel site's checkout price, so say so.
    const pay = view.tour.displayBudget?.lineItems?.stays?.[view.cities.indexOf(c)]?.mandatoryFees ??
      Number(c.hotel?.payAtHotel?.usd) * (Number(view.tour.displayBudget?.exchangeRateFromUsd) || 1);
    const payNote = pay > 0 ? `<span class="jnote">Includes ${money(pay, view.cur)} local taxes paid at the hotel</span>` : '';
    return `<div class="jrow"><span class="jicon">${ICON_BED}</span><div class="jtext"><span class="jlabel">${plural(c.nights, 'night', 'nights')}${rating ? ` · rated ${rating.toFixed(1)}` : ''}</span><strong>${esc(name)}</strong>${payNote}</div>${Number.isFinite(price) ? `<div class="jprice">${money(price, view.cur)}<em>${trips[active]?.verifiedUntil > Date.now() ? 'Live' : 'Estimate'}</em></div>` : ''}</div>`;
  }
  const flag = cc => /^[a-z]{2}$/.test(cc || '') ? `<img class="flag" src="./assets/flags/${cc}.svg" alt="" width="20" height="15" loading="lazy">` : '';
  function photoBox(id, alt, badge, sub, cc) {
    return `<div class="jphoto"><img data-photo="${id}" alt="${esc(alt)}" hidden><div class="jphoto-fallback" data-mapcard="${id}"></div><span class="jbadge">${esc(badge)}</span>${sub ? `<span class="jbadge alt">${esc(sub)}</span>` : ''}<span class="jnow">Now exploring</span><div class="jtitle"><h3>${esc(alt.split(',')[0])}</h3><span>${flag(cc)}${esc(alt.split(', ').slice(1).join(', '))}</span></div></div>`;
  }
  function renderJourneyCards(v) {
    const home = v.legs[v.cities.length];
    const startCard = `<li class="jcard is-end" id="card-origin">${photoBox('origin', [v.origin.name, v.origin.country].filter(Boolean).join(', '), 'Start', '', v.origin.cc)}
      <div class="jbody"><div class="jrow plain"><div class="jtext"><span class="jlabel">Leave ${esc(day(v.start, { weekday: 'short', month: 'short', day: 'numeric' }))}</span><strong>${esc(search.origin)}</strong><span>${plural(v.nights, 'night', 'nights')} away, ${plural(v.cities.length, 'stop', 'stops')}</span></div></div></div></li>`;
    const stops = v.cities.map((c, i) => {
      const d1 = dayIndex(c.arrive), d2 = d1 + c.nights - 1;
      const total = [legPrice(c.inbound), stayPrice(c)].filter(Number.isFinite).reduce((a, b) => a + b, 0);
      return `<li class="jcard" id="card-${c.id}"><button class="jselect" type="button" data-city="${c.id}" aria-pressed="false" aria-label="Show ${esc(c.name)} on the map"></button>
        ${photoBox(c.id, `${c.name}, ${c.country}`, `Stop ${i + 1}`, Number.isFinite(d1) ? (c.nights > 1 ? `Days ${d1}–${d2}` : `Day ${d1}`) : '', c.cc)}
        <div class="jbody">${flightRow(c.inbound, 'Fly in')}${stayRow(c)}</div>
        <div class="jfoot"><span>Stop total</span><strong>${money(total, v.cur)}</strong></div></li>`;
    }).join('');
    const endCard = `<li class="jcard is-end" id="card-home">${photoBox('home', [v.origin.name, v.origin.country].filter(Boolean).join(', '), 'Home', '', v.origin.cc)}
      <div class="jbody">${flightRow(home, 'Fly home')}</div>
      <div class="jfoot"><span>Return flight</span><strong>${money(legPrice(home), v.cur)}</strong></div></li>`;
    $('#destinations').innerHTML = startCard + stops + endCard;
    $$('#destinations [data-city]').forEach(btn => btn.addEventListener('click', () => manualSelect(btn.dataset.city)));
    syncCardNav();
  }
  async function loadOriginPhoto(v) {
    const photos = await window.GlobevoyCityImages?.photos?.(v.origin.name, v.origin.country) || [];
    if (v !== view) return;
    ['origin', 'home'].forEach(id => paintCard(id, photos));
  }
  function paintCard(id, photos) {
    const img = document.querySelector(`[data-photo="${id}"]`);
    const fallback = document.querySelector(`[data-mapcard="${id}"]`);
    if (!img || !photos?.length) return;
    const tryPhoto = index => {
      const photo = photos[index];
      if (!photo || !img.isConnected) return;
      img.onload = () => {
        img.hidden = false;
        fallback.hidden = true;
        window.GlobevoyCityImages?.setCredit?.(img.parentElement, photo);
      };
      img.onerror = () => tryPhoto(index + 1);
      img.src = photo.url;
    };
    tryPhoto(0);
  }
  function syncCardNav() {
    const row = $('#destinations'), prev = $('.cards-nav.prev'), next = $('.cards-nav.next');
    const update = () => {
      const over = row.scrollWidth > row.clientWidth + 4;
      prev.hidden = next.hidden = !over;
      prev.disabled = row.scrollLeft < 8;
      next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
    };
    row.onscroll = update;
    prev.onclick = () => row.scrollBy({ left: -row.clientWidth * 0.8, behavior: constrained() ? 'auto' : 'smooth' });
    next.onclick = () => row.scrollBy({ left: row.clientWidth * 0.8, behavior: constrained() ? 'auto' : 'smooth' });
    requestAnimationFrame(update);
    window.addEventListener('resize', update);
  }
  function revealCard(id) {
    const row = $('#destinations'), card = document.getElementById('card-' + id);
    if (!row || !card || row.scrollWidth <= row.clientWidth + 4) return;
    const left = card.offsetLeft - (row.clientWidth - card.offsetWidth) / 2;
    row.scrollTo({ left: Math.max(0, left), behavior: constrained() ? 'auto' : 'smooth' });
  }

  // ---------- city media ----------
  const SCENES = { lisbon: 'video', seville: 'video', tokyo: 'video', prague: 'video', vienna: 'video', budapest: 'video', seoul: 'video', taipei: 'video', marrakech: 'photo' };
  function sceneKey(name) { return String(name || '').toLowerCase().normalize('NFD').replace(/[^a-z]/g, ''); }
  async function mediaFor(c) {
    const key = sceneKey(c.name);
    if (SCENES[key]) {
      const poster = `./assets/media/scenes/${key}.jpg`;
      return SCENES[key] === 'video' ? { kind: 'video', url: `./assets/media/scenes/${key}.mp4`, poster } :
        { kind: 'photo', photos: [{ url: poster }] };
    }
    return { kind: 'photo', photos: await window.GlobevoyCityImages?.photos?.(c.name, c.country) || [] };
  }
  async function loadCityPhoto(c) {
    const forView = view;
    const media = await mediaFor(c);
    if (forView !== view) return;
    paintCard(c.id, media.poster ? [{ url: media.poster }] : media.photos);
  }

  // ---------- map + journey (Route Preview engine, any number of cities) ----------
  let map, routeLine, ghostLine, plane, originMarker, cityMarkers = {}, phases = [], duration = 0, phaseIndex = -1,
    clockFrame = null, playing = false, elapsed = 0, lastTick = 0, activeCity = null, mediaVersion = 0, panelShown = false,
    manualPreview = false, mediaExitTimer = null, countriesLoaded = null, slideTimer = null;
  const planeSVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m3 10 7 2 6-8 2 1-3 9 5 3-1 2-7-2-4 4-2-1 2-5-5-3Z"/></svg>';
  const DEG = Math.PI / 180;
  const stops = () => [view.origin, ...view.cities, view.origin];
  function geodesic(a, b, t) {
    const A = a.map(n => n * DEG), B = b.map(n => n * DEG), v = p => [Math.cos(p[0]) * Math.cos(p[1]), Math.cos(p[0]) * Math.sin(p[1]), Math.sin(p[0])], u = v(A), w = v(B),
      d = Math.acos(Math.min(1, Math.max(-1, u.reduce((s, n, i) => s + n * w[i], 0))));
    if (d < 1e-8) return a;
    const x = Math.sin((1 - t) * d) / Math.sin(d), y = Math.sin(t * d) / Math.sin(d), c = u.map((n, i) => x * n + y * w[i]);
    return [Math.atan2(c[2], Math.hypot(c[0], c[1])) / DEG, Math.atan2(c[1], c[0]) / DEG];
  }
  // Keep longitudes continuous so routes across the Pacific don't wrap around the map.
  function unwrap(list, ref) {
    let prev = ref;
    return list.map(([lat, lng]) => {
      if (prev !== undefined) { while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; }
      prev = lng;
      return [lat, lng];
    });
  }
  let legCache = [];
  function computeLegs() {
    const s = stops();
    legCache = [];
    let ref = s[0].coords[1];
    for (let i = 0; i < s.length - 1; i += 1) {
      const a = s[i].coords, b = s[i + 1].coords;
      const pts = unwrap(Array.from({ length: 81 }, (_, n) => geodesic(a, b, n / 80)), ref);
      ref = pts[pts.length - 1][1];
      legCache.push(pts);
    }
    // Unwrapped city positions follow the route.
    view.cities.forEach((c, i) => { c.mapCoords = legCache[i][legCache[i].length - 1]; });
    view.origin.mapCoords = legCache[0][0];
  }
  function legPoints(i, f = 1) {
    const pts = legCache[i];
    const upto = Math.max(1, Math.ceil(f * (pts.length - 1)));
    const out = pts.slice(0, upto + 1);
    if (f < 1) out[out.length - 1] = pointAt(i, f);
    return out;
  }
  function pointAt(i, f) {
    const pts = legCache[i], x = f * (pts.length - 1), n = Math.min(pts.length - 2, Math.floor(x)), t = x - n;
    return [pts[n][0] + (pts[n + 1][0] - pts[n][0]) * t, pts[n][1] + (pts[n + 1][1] - pts[n][1]) * t];
  }
  function routePoints(leg = legCache.length - 1, f = 1) { let all = []; for (let i = 0; i <= leg; i += 1) all = all.concat(legPoints(i, i === leg ? f : 1)); return all; }
  function bearing(a, b) { const p = a[0] * DEG, q = b[0] * DEG, d = (b[1] - a[1]) * DEG; return Math.atan2(Math.sin(d) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(d)) / DEG - 35; }
  function fitFull(animate = true) { if (map) map.fitBounds(routePoints(), { paddingTopLeft: [55, 80], paddingBottomRight: [55, 62], animate: animate && !constrained(), duration: 0.75, maxZoom: 5 }); }
  function setStatus(s) { $('#journey-status').textContent = s; }
  function controls() {
    const btn = $('#play');
    btn.setAttribute('aria-pressed', String(playing));
    btn.querySelector('span').textContent = constrained() ? 'Select a destination' : playing ? 'Pause' : elapsed > 0 && elapsed < duration ? 'Resume' : 'Play journey';
    btn.disabled = constrained();
    $('#replay').disabled = constrained();
  }
  function buildPhases() {
    phases = []; duration = 0;
    const add = (kind, length, leg) => { phases.push({ kind, start: duration, length, leg }); duration += length; };
    add('overview', 900);
    const n = view.cities.length;
    for (let i = 0; i <= n; i += 1) { add('flight', 3200, i); if (i < n) add('arrival', 8400, i); else add('complete', 800, i); }
  }
  const markerIcon = (i, on) => L.divIcon({ className: 'map-point' + (on ? ' active' : ''), html: String(i + 1), iconSize: [29, 29], iconAnchor: [14.5, 14.5] });

  async function initMap() {
    map = L.map('map', { zoomControl: false, scrollWheelZoom: false, keyboard: true, worldCopyJump: false, preferCanvas: true }).setView([30, -30], 2);
    L.control.zoom({ position: 'topright' }).addTo(map);
    map.attributionControl.addAttribution('© Natural Earth · public domain');
    countriesLoaded = fetch('./assets/map/countries.geo.json').then(r => r.json()).then(data => {
      // Land sits in its own low pane so the route lines always draw above it.
      if (!map.getPane('land')) map.createPane('land').style.zIndex = 250;
      const renderer = L.canvas({ padding: 0.5, pane: 'land' });
      // Three copies so routes that cross the Pacific still have land under them.
      [-360, 0, 360].forEach(offset => L.geoJSON(data, {
        renderer, interactive: false,
        style: { color: '#b4c5b7', weight: 1, fillColor: '#f3f1e6', fillOpacity: 1 },
        coordsToLatLng: c => L.latLng(c[1], c[0] + offset)
      }).addTo(map));
    }).catch(() => { /* map lines still work without country shapes */ });
  }
  function drawRoute() {
    computeLegs();
    buildPhases();
    [ghostLine, routeLine, plane, originMarker, ...Object.values(cityMarkers)].forEach(l => l && l.remove());
    cityMarkers = {};
    ghostLine = L.polyline(routePoints(), { color: '#075a59', weight: 1.8, dashArray: '5 7', opacity: 0.42 }).addTo(map);
    routeLine = L.polyline([], { color: '#075a59', weight: 3, opacity: 1 }).addTo(map);
    view.cities.forEach((c, i) => {
      cityMarkers[c.id] = L.marker(c.mapCoords, { icon: markerIcon(i, false), title: `Explore ${c.name}`, alt: `Explore ${c.name}`, keyboard: true })
        .addTo(map).bindTooltip(c.name, { permanent: true, direction: 'top', offset: [0, -13], className: 'city-tip' })
        .on('click', () => manualSelect(c.id));
    });
    originMarker = L.marker(view.origin.mapCoords, { icon: L.divIcon({ className: 'origin-point', iconSize: [19, 19], iconAnchor: [9.5, 9.5] }), keyboard: false })
      .addTo(map).bindTooltip(view.origin.name + ' · departure & return', { permanent: true, direction: 'bottom', offset: [0, 12], className: 'city-tip' });
    plane = L.marker(view.origin.mapCoords, { icon: L.divIcon({ className: 'plane-marker', html: planeSVG, iconSize: [35, 35], iconAnchor: [17.5, 17.5] }), keyboard: false, interactive: false }).addTo(map);
    fitFull(false);
  }
  const PLANE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 7 2 6-8 2 1-3 9 5 3-1 2-7-2-4 4-2-1 2-5-5-3Z"/></svg>';
  function renderRail() {
    const v = view;
    const hop = () => {
      return `<li class="tl-hop" aria-hidden="true">${PLANE}</li>`;
    };
    let html = `<li class="tl-end"><strong>${esc(v.origin.name)}</strong><span>Leave ${esc(day(v.start))}</span></li>`;
    v.cities.forEach((c, i) => {
      html += hop(v.legs[i]) + `<li class="tl-stop"><button type="button" data-city="${c.id}" aria-pressed="false"><strong>${esc(c.name)}</strong><span>${plural(c.nights, 'night', 'nights')}</span></button></li>`;
    });
    html += hop(v.legs[v.cities.length]) + `<li class="tl-end"><strong>${esc(v.origin.name)}</strong><span>Home ${esc(day(v.end))}</span></li>`;
    $('#route-rail').innerHTML = html;
    $$('#route-rail [data-city]').forEach(b => b.addEventListener('click', () => manualSelect(b.dataset.city)));
  }
  function resetJourney() {
    clearMedia();
    elapsed = 0; phaseIndex = -1; manualPreview = false;
    if (map) { drawRoute(); markCity(null); }
    updateProgress();
    controls();
    setStatus(constrained() ? 'Motion is off. Select any destination to explore.' : 'Ready when you are.');
  }

  function cancelMediaExit() { if (mediaExitTimer) clearTimeout(mediaExitTimer); mediaExitTimer = null; }
  function fadeOutPanel() {
    cancelMediaExit();
    const version = mediaVersion, panel = $('#media-panel'), img = $('#media-photo');
    panel.classList.add('entering'); panel.setAttribute('aria-hidden', 'true'); panel.inert = true;
    const hide = () => { if (version !== mediaVersion) return; panel.hidden = true; img.removeAttribute('src'); mediaExitTimer = null; };
    if (panel.hidden || constrained()) hide(); else mediaExitTimer = setTimeout(hide, 320);
  }
  function clearMedia() {
    mediaVersion += 1; panelShown = false;
    clearInterval(slideTimer); slideTimer = null;
    const v = $('#city-video'); v.pause(); v.hidden = true; v.removeAttribute('src'); v.load();
    fadeOutPanel();
  }
  function markCity(id) {
    activeCity = id;
    $$('[data-city]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.city === id)));
    $$('.jcard').forEach(card => card.classList.toggle('active', card.id === 'card-' + id));
    if (id) revealCard(id);
    view.cities.forEach((c, i) => cityMarkers[c.id]?.setIcon(markerIcon(i, c.id === id)));
  }
  const cityById = id => view.cities.find(c => c.id === id);
  async function showMedia(id) {
    const token = ++mediaVersion; cancelMediaExit(); panelShown = true;
    const c = cityById(id); if (!c) return;
    const media = await mediaFor(c);
    if (token !== mediaVersion || activeCity !== id || !panelShown) return;
    renderMedia(c, media);
    if (media.kind === 'video') return;
    const gallery = await window.GlobevoyCityImages?.gallery?.(c.name, c.country) || [];
    if (token !== mediaVersion || activeCity !== id || !panelShown) return;
    const slides = [...new Map([...(media.photos || []), ...gallery].map(photo => [photo.url, photo])).values()].slice(0,4);
    const hotel = c.hotel?.photoUrl;
    if (slides.length && /^https:\/\//.test(hotel || '')) slides.push({ url: hotel, hotel: true });
    if (slides.length > 1) renderMedia(c, { kind: 'photo', photos: slides });
  }
  function renderMedia(c, media) {
    const v = $('#city-video'), img = $('#media-photo'), panel = $('#media-panel');
    clearInterval(slideTimer); slideTimer = null;
    window.GlobevoyCityImages?.setCredit?.(panel);
    v.pause(); v.onloadeddata = null; v.onerror = null; v.ontimeupdate = null; v.hidden = true; v.removeAttribute('src'); img.hidden = true; img.onerror = null;
    if (media.kind !== 'video' && !media.photos?.length) { fadeOutPanel(); setStatus(`${c.name} · ${plural(c.nights, 'night', 'nights')}`); return; }
    $('#media-city').textContent = c.name; $('#media-country').innerHTML = flag(c.cc) + esc(c.country);
    cancelMediaExit(); panel.hidden = false; panel.inert = false; panel.setAttribute('aria-hidden', 'false'); panel.classList.add('entering');
    const visibleVersion = mediaVersion;
    requestAnimationFrame(() => requestAnimationFrame(() => { if (visibleVersion === mediaVersion && panelShown) panel.classList.remove('entering'); }));
    const track = plural(c.nights, 'night', 'nights') + ' · ' + dateRange(c.arrive, c.leave);
    const slides = media.photos?.slice() || [{ url: media.poster }];
    let index = 0;
    const show = () => {
      if (visibleVersion !== mediaVersion || !panelShown) return;
      const photo = slides[index];
      if (!photo) { clearInterval(slideTimer); fadeOutPanel(); return; }
      const probe = new Image();
      probe.onload = () => {
        if (visibleVersion !== mediaVersion || !panelShown) return;
        img.src = photo.url;
        img.alt = photo.hotel ? 'Hotel in ' + c.name : c.name + ', ' + c.country;
        img.hidden = false;
        $('#media-state').textContent = photo.hotel ? 'Your hotel · ' + (c.hotel.name || c.hotel.hotelName || c.name) : track;
        panel.classList.toggle('is-hotel', Boolean(photo.hotel));
        window.GlobevoyCityImages?.setCredit?.(panel, photo);
      };
      probe.onerror = () => {
        if (visibleVersion !== mediaVersion) return;
        slides.splice(slides.indexOf(photo),1);
        index %= slides.length || 1;
        show();
      };
      probe.src = photo.url;
    };
    show();
    if (slides.length > 1 && !constrained()) slideTimer = setInterval(() => {
      if (!slides.length || document.hidden || (!playing && !manualPreview)) return;
      index = (index + 1) % slides.length;
      show();
    }, 1500);
    const poster = media.poster;
    if (media.kind === 'video' && !constrained()) {
      v.poster = poster; v.src = media.url; v.muted = true; v.currentTime = 0;
      v.onloadeddata = () => { if (activeCity !== c.id || !panelShown || document.hidden) return; v.hidden = false; if (playing || manualPreview) v.play().catch(() => { v.hidden = true; }); };
      v.onerror = () => { v.hidden = true; };
      v.ontimeupdate = () => { if (v.currentTime >= 3 && playing) v.pause(); };
      v.load();
    }
  }
  function stopFrame() { if (clockFrame) cancelAnimationFrame(clockFrame); clockFrame = null; playing = false; map?.stop(); $('#city-video').pause(); controls(); }
  function manualSelect(id) {
    if (!routeLine) { setStatus('The map is loading. Try again shortly.'); return; }
    const c = cityById(id); if (!c) return;
    stopFrame(); clearMedia(); manualPreview = true; markCity(id);
    const idx = view.cities.indexOf(c);
    const p = phases.find(x => x.kind === 'arrival' && x.leg === idx);
    elapsed = p.start + 900; phaseIndex = phases.indexOf(p);
    routeLine.setLatLngs(routePoints(p.leg, 1)); plane.setLatLng(c.mapCoords);
    map.flyTo(c.mapCoords, 6.5, { animate: !constrained(), duration: constrained() ? 0 : 0.8 });
    setStatus(`${c.name} · exploring now`);
    showMedia(id); controls(); updateProgress();
    if (matchMedia('(max-width:600px)').matches) $('.map-shell').scrollIntoView({ behavior: constrained() ? 'auto' : 'smooth', block: 'center' });
  }
  function enterPhase(p) {
    clearMedia(); manualPreview = false;
    const s = stops();
    if (p.kind === 'overview') { markCity(null); routeLine.setLatLngs([]); plane.setLatLng(view.origin.mapCoords); fitFull(); setStatus(view.origin.name + ' · the journey begins'); }
    else if (p.kind === 'flight') {
      markCity(null);
      map.fitBounds(legPoints(p.leg), { paddingTopLeft: [60, 85], paddingBottomRight: [60, 65], maxZoom: 6, animate: !constrained(), duration: 0.7 });
      const leg = view.legs[p.leg], carrier = leg?.cheapestOneWay?.carrier;
      setStatus(`${s[p.leg].name} → ${s[p.leg + 1].name}${carrier ? ' · ' + carrier : ''}`);
    } else if (p.kind === 'arrival') {
      const c = view.cities[p.leg]; markCity(c.id);
      map.flyTo(c.mapCoords, 6.5, { animate: !constrained(), duration: 0.85 });
      setStatus(`${c.name} · ${plural(c.nights, 'night', 'nights')}`);
    } else if (p.kind === 'complete') { markCity(null); fitFull(); setStatus('Back to ' + view.origin.name + ' · full route'); }
  }
  function updateProgress() {
    const val = duration ? Math.min(elapsed / duration * 100, 100) : 0;
    $('#progress').style.width = val + '%';
    $('.journey-progress').setAttribute('aria-valuenow', String(Math.round(val)));
  }
  function advance() {
    const i = Math.min(phases.findIndex(p => elapsed < p.start + p.length), phases.length - 1), p = phases[i];
    if (i !== phaseIndex) { phaseIndex = i; enterPhase(p); }
    const local = elapsed - p.start;
    if (p.kind === 'flight') {
      const f = Math.min(local / p.length, 1), a = pointAt(p.leg, f), b = pointAt(p.leg, Math.min(f + 0.01, 1));
      routeLine.setLatLngs(routePoints(p.leg, f)); plane.setLatLng(a);
      plane.getElement()?.style.setProperty('--bearing', bearing(a, b) + 'deg');
    } else if (p.kind === 'arrival') {
      const c = view.cities[p.leg];
      routeLine.setLatLngs(routePoints(p.leg)); plane.setLatLng(c.mapCoords);
      if (local >= 900 && !panelShown) showMedia(c.id);
    }
    updateProgress();
  }
  function start(replay = false) {
    if (constrained()) { setStatus('Motion is off. Select any destination to explore.'); return; }
    if (!routeLine) { setStatus('The map is still loading. Try again shortly.'); return; }
    if (playing && !replay) { stopFrame(); setStatus('Paused · resume whenever you’re ready.'); return; }
    if (replay || elapsed >= duration) { stopFrame(); clearMedia(); elapsed = 0; phaseIndex = -1; }
    manualPreview = false; playing = true; lastTick = performance.now();
    const resume = phases[phaseIndex];
    if (resume?.kind === 'arrival') map.flyTo(view.cities[resume.leg].mapCoords, 6.5, { animate: true, duration: 0.45 });
    else if (resume?.kind === 'flight') map.fitBounds(legPoints(resume.leg), { paddingTopLeft: [60, 85], paddingBottomRight: [60, 65], maxZoom: 6, animate: true, duration: 0.45 });
    const v = $('#city-video'); if (panelShown && v.src && v.currentTime < 3) v.play().catch(() => {});
    controls();
    const tick = now => {
      if (!playing) return;
      elapsed = Math.min(elapsed + Math.min(now - lastTick, 100), duration); lastTick = now;
      if (elapsed >= duration) { skip(true); return; }
      advance(); clockFrame = requestAnimationFrame(tick);
    };
    clockFrame = requestAnimationFrame(tick);
  }
  function skip(completed = false) {
    stopFrame(); clearMedia(); elapsed = duration; phaseIndex = phases.length - 1; markCity(null);
    routeLine?.setLatLngs(routePoints()); plane?.setLatLng(view.origin.mapCoords); fitFull(); updateProgress();
    setStatus(completed ? `Journey complete · ${view.origin.name} to ${view.origin.name}.` : 'Full route · animation skipped.'); controls();
  }

  function bind() {
    $('#play').onclick = () => start();
    $('#replay').onclick = () => start(true);
    $('#skip').onclick = () => skip();
    $('#fit').onclick = () => { stopFrame(); clearMedia(); fitFull(); setStatus('Full route. Select a city or resume.'); };
    $('#close-media').onclick = () => { clearMedia(); $('#play').focus(); };
    $('#new-search').href = homeUrl();
    // The header Sign In / Account menu is account-menu.js.
    reduce.addEventListener('change', () => { if (constrained()) stopFrame(); controls(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { manualPreview = false; stopFrame(); $$('video').forEach(v => { if (!v.classList.contains('loading-film')) v.pause(); }); } });
  }

  const viewer = S.viewer();
  let choices;
  const valid = () => viewer === S.viewer();
  addEventListener('pageshow', e => {
    if (!valid() || (e.persisted && history.state?.gvBatch && Date.now()-history.state.gvBatch>=600000))
      location.replace(homeUrl());
  });
  async function run() {
    bind();
    if (!search.budget) {
      showState('input', { kicker: 'Almost there', title: 'Tell us your budget first', copy: 'GlobeVoy plans the whole trip around one number: your total budget for flights and hotels.', primaryText: 'Enter a budget', primaryHref: homeUrl() });
      return;
    }
    const saved = S.savedTrip();
    if (saved) {
      savedView = true;
      document.body.classList.add('is-saved-view');
      const role = S.ROLES.find(r => r.id === (saved.tourRole || saved.fareMapRole)) || S.ROLES[0];
      const portfolio = S.portfolioOption(saved);
      const trip = portfolio ? { tour: saved, role: portfolio.role, meta: { label: portfolio.label } } : { tour: saved, role: role.id, meta: role };
      await showTrips([trip], 'Saved trip. Prices may have changed since you saved it.');
      return;
    }
    if (S.isPortfolioSnapshot(new URLSearchParams(location.search).get('snapshot'))) {
      showState('error', { kicker: 'Saved trip', title: 'Saved option unavailable',
        copy: 'Open this option in its original browser and account, or start a new search.',
        primaryText: 'New search', primaryHref: homeUrl() });
      return;
    }
    startLoading();
    let result;
    const params = new URLSearchParams(location.search);
    try {
      const restore = history.state?.gvBatch;
      if (restore === -1) throw Error('interrupted');
      try { history.replaceState({...history.state, gvBatch:-1}, ''); } catch (_) {}
      result = await S.findTrips(search, { member, restore, refresh: params.has('more'), force: params.has('retry') });
      if (!valid() || result.aborted) throw Error('interrupted');
      if (result.trips?.length) {
        try { history.replaceState({...history.state, gvBatch:result.at}, ''); } catch (_) {}
      }
    } catch (error) {
      showState('error', {
        kicker: 'Connection problem', title: 'We couldn’t reach our trip planner',
        copy: error?.message === 'not-configured' ? 'This copy of the site isn’t connected to the GlobeVoy trip planner.' : 'Live prices didn’t come back in time. Your search is saved, so trying again is quick.',
        primaryText: 'Try again', primaryHref: freshSearchUrl()
      });
      return;
    }
    if (!result.trips.length) {
      const nt = result.noTrip;
      if (nt) {
        const suggested = Number(nt.suggestedBudget);
        showState('no-trip', {
          kicker: 'Close, but not quite', title: nt.title || 'No complete trip fits this budget yet', copy: nt.message || 'Try a slightly higher budget or a different month.',
          primaryText: suggested ? `Search with ${money(suggested, nt.currency || search.currency)}` : 'Change search',
          primaryHref: suggested ? retryUrl(suggested) : homeUrl()
        });
      } else {
        showState(result.failed ? 'error' : 'no-trip', {
          kicker: result.failed ? 'Connection problem' : 'No live trip yet',
          title: result.failed ? 'We couldn’t reach our trip planner' : 'No trip passed every live price check',
          copy: result.failed ? 'Live prices didn’t come back in time. Please try again.' : 'We only show trips where every flight and hotel price was confirmed live, and none did this time. Prices move quickly; a new search often finds one.',
          primaryText: 'Search again', primaryHref: freshSearchUrl()
        });
      }
      return;
    }
    await showTrips(result.trips, null, result.keptPrevious, result.at);
    offerMore(result);
    if (result.keptPrevious) {
      const note = document.createElement('p');
      note.textContent = 'No new verified alternative found. Your previous trip is still available below.';
      $('#options-note').prepend(note);
    }
    offerMultiCity(result);
    if (valid() && result.supplement) {
      try {
        choices = window.GVChoices({result, search, valid, get:()=>trips[active], all:()=>trips,
          update(entry, tour, proof) {
            entry.tour=tour;
            entry.view=buildView(tour);
            entry.verifiedUntil=proof.expiresAt;
            if (entry === trips[active]) {
              renderTabs();
              selectTrip(active, false);
              offerMore(result);
              offerMultiCity(result);
            }
          }});
        choices.buttons();
      } catch (_) { /* Optional choices cannot interrupt the itinerary. */ }
    }
  }
  function freshSearchUrl() {
    const url = new URL(location.href);
    url.searchParams.set('retry', String(Date.now()));
    return url.toString();
  }
  // A single-city trip shown because no two-city trip fit (from about C$2,000 down): say what a
  // two-city trip needs, with a one-click search at that budget.
  function offerMultiCity(result) {
    const h = result.multiCityHint, suggested = Number(h?.suggestedBudget);
    if (savedView || !h || !suggested) return;
    const note = $('#options-note');
    if (!note) return;
    const p = document.createElement('p');
    p.className = 'multi-city-hint';
    p.textContent = h.message + ' ';
    const a = document.createElement('a');
    a.href = retryUrl(suggested);
    a.textContent = `Search with ${money(suggested, h.currency || 'CAD')}`;
    p.appendChild(a);
    note.appendChild(p);
  }

  // "Show other trips": the search found more trips than it showed; reloading with
  // ?more= asks for the next ones from the same pool (GV-POOL-001).
  function offerMore(result) {
    if (savedView || !(result.poolRemaining > 0)) return;
    const note = $('#options-note');
    const url = new URL(location.href);
    url.searchParams.set('more', String((Number(url.searchParams.get('more')) || 0) + 1));
    const a = document.createElement('a');
    a.className = 'btn show-more-trips';
    a.href = url.toString();
    a.textContent = 'Show other trips';
    a.addEventListener('click', () => {
      S.rememberShuffleParent(search, member);
      feedback('show_other', active);
    });
    note.textContent = '';
    note.appendChild(a);
  }

  async function showTrips(list, note, keptPrevious = false, at = 0) {
    trips = await Promise.all(list.map(async t => {
      const evidence = await window.GlobevoyJourneyQuote?.readVerifiedQuote(t.tour);
      const tour = evidence ? { ...t.tour, displayBudget: evidence.quote.displayBudget } : t.tour;
      const entry = { ...t, tour, portfolio: S.portfolioOption(tour), view: buildView(tour), verifiedUntil: Number(evidence?.expiresAt) || 0 };
      if (entry.verifiedUntil) setTimeout(() => {
        if (trips[active] !== entry) return;
        $('#live-note').textContent = 'Previous prices · verification required';
        $$('#summary-list .tag, .mobile-breakdown .tag, #destinations .jprice em').forEach(label => {
          label.textContent = 'Estimate';
        });
      }, Math.max(0, entry.verifiedUntil - Date.now()));
      return entry;
    }));
    if (!valid()) { location.replace(homeUrl()); return; }
    batchAt = Number.isSafeInteger(at) && at > 0 ? at : 0;
    active = previousCard(batchAt, trips.length);
    view = trips[active].view;
    $('#results').hidden = false;
    $('#options-heading').textContent = savedView ? 'Your trip' : `Trips from ${originName()} for ${money(search.budget, search.currency)}`;
    renderTabs();
    renderTrip(trips[active]);
    // GV-ANALYTICS-V1: one impression per trip shown, with the result of the live price check.
    if (!keptPrevious) trips.forEach((t, i) => {
      const verified = t.verifiedUntil > Date.now();
      const b = verified ? t.tour?.displayBudget : null;
      feedback('impression', i, { live: verified ? 'live' : 'estimate', value: b && S.tripTotal(t.tour) > 0 ? S.tripTotal(t.tour) : undefined, currency: b ? b.currency : undefined });
    });
    await initMap();
    drawRoute();
    controls();
    if (constrained()) setStatus('Motion is off. Select any destination to explore.');
    document.title = trips[active].view.cities.map(c => c.name).join(' + ') + ' | GlobeVoy';
    stopLoading();
    map.invalidateSize();
    fitFull(false);
    countriesLoaded?.then(() => map.invalidateSize());
    if (note && !(trips[active].verifiedUntil > Date.now())) $('#live-note').textContent = note;
    const initialView = view;
    if (!constrained()) setTimeout(() => {
      if (view === initialView && !playing && elapsed === 0 && !manualPreview && !document.hidden) start();
    }, 900);
  }

  window.GlobevoyResults = { getState: () => ({ trips: trips.length, active, playing, elapsed, duration, activeCity }) };
  // Never start paid live searches while the browser is only prerendering this page.
  if (typeof document !== 'undefined' && document.prerendering) {
    document.addEventListener('prerenderingchange', run, { once: true });
  } else {
    run();
  }
})();
