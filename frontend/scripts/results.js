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
    const n = Number(amount) || 0;
    return (SYMBOL[currency] || '') + n.toLocaleString('en-CA', {minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2});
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
  let cinemaTimer=0;
  function cinema(on){
    const L=$('#loading'),root=document.documentElement,hint=$('#loading-hint');
    const behind=document.querySelectorAll('body>.topbar,#main,body>.footer');
    clearTimeout(cinemaTimer);
    if(on){
      $('#loading-budget').textContent=search.budget ? money(search.budget,search.currency) : 'your budget';
      $('#loading-origin').textContent=originName();
      $('#loading-party').textContent=plural(search.adults, 'traveller', 'travellers');
      if(search.month){const m=new Date(search.month+'-15T12:00:00');if(!isNaN(m))$('#loading-sub').lastChild.textContent=' · '+m.toLocaleDateString('en-CA',{month:'long',year:'numeric'});}
      const film=$('.loading-film');
      if(film){film.pause();film.removeAttribute('src');film.removeAttribute('autoplay');film.load();}
      // One polite message at a time from the hint; the panel of questions inside must not be read as a live region.
      L.removeAttribute('role');L.removeAttribute('aria-live');
      hint.setAttribute('role','status');hint.setAttribute('aria-live','polite');
      hint.textContent='Comparing flights and hotels within your budget';
      const head=$('.loading-title');
      if(head&&head.lastChild?.nodeType===3)head.lastChild.textContent=head.lastChild.textContent.replace(/\.\s*$/,'');
      cinemaTimer=setTimeout(()=>{hint.textContent='Still checking prices. Busy routes can take up to a minute.';},20000);
      behind.forEach(n=>{n.inert=true;});
      root.classList.add('s3-cinema');
      L.hidden=false;
      return;
    }
    behind.forEach(n=>{n.inert=false;});
    L.hidden=true;
    root.classList.remove('s3-cinema');
  }
  function startLoading() { drawLoadingArcs(); cinema(true); }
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
    cinema(false);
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
    if (opts.primaryClick) {
      // This one does something on the page instead of opening another: a button for screen readers, and Space presses it as Enter does.
      const press = e => { if (e.key !== ' ') return; e.preventDefault(); if (!e.repeat) primary.click(); };
      primary.setAttribute('role', 'button');
      primary.addEventListener('keydown', press);
      primary.addEventListener('click', e => { primary.removeAttribute('role'); primary.removeEventListener('keydown', press); opts.primaryClick(e); }, { once: true });
    }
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
      const multi = v.cities.length > 1, label = cardTitle(t);
      const price = t.portfolio ? S.exactMoney(t.portfolio.total, v.cur) : money(t.tour.displayBudget?.tripEstimate, v.cur);
      const nights = plural(v.nights, 'night', 'nights');
      return `<button class="option-tab${multi ? ' is-multi' : ''}" role="tab" id="option-${i}" aria-selected="${i === active}" tabindex="${i === active ? 0 : -1}" data-option="${i}" data-core="${esc(t.tour.engine||'legacy')}">
        <span class="option-role">${esc(label)}</span>
        <strong class="s3-tab-route">${v.cities.map(c => `<span>${esc(c.name)}</span>`).join('<span class="s3-arrow" aria-hidden="true"> → </span>')}</strong>
        <span class="s3-tab-facts"><span>${nights}</span><span class="s3-dot" aria-hidden="true">·</span><b>${price}</b></span>
        <span class="sr-only">, ${esc(dateRange(v.start, v.end))}, estimated total for ${esc(plural(search.adults, 'traveller','travellers'))}</span>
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
    const amount = n => portfolio ? S.exactMoney(n, v.cur) : money(n, v.cur);
    const totalLabel = amount(portfolio?.total ?? b.tripEstimate);
    const party = plural(search.adults, 'traveller', 'travellers');
    $('#summary-total').textContent = totalLabel;
    $('#summary-currency').textContent = 'Estimated total' + ' for ' + party + ' · ' + v.cur;
    $('#summary-list').innerHTML = [
      ['Flights', parts[0][1], plural(v.legs.length, 'flight', 'flights') + ' · some taxes may be additional'],
      ['Hotels · ' + plural(v.nights, 'night', 'nights'), parts[1][1], '']
    ].map(([k,val,hint]) => `<div><dt>${esc(k)}<span>${esc(hint)}</span></dt><dd>${portfolio && !costs ? 'About ' : ''}${esc(amount(val))}</dd></div>`).join('');
    const other = (portfolio?.total ?? b.tripEstimate) - parts[0][1] - parts[1][1];
    $('#gv-transfers').textContent = other > 0.01 && (!portfolio || costs)
      ? 'Includes ' + amount(other) + ' in estimated transfers and extras.' : '';
    $('#s3-budget-label').textContent = 'How this fits your ' + amount(total) + ' budget';
    $('#gv-breakdown').innerHTML = [['Trip total',totalLabel],['Spending reserve',amount(parts[2][1])],
      ['Remaining trip allowance',amount(parts[3][1])]].map(([k,val])=>`<div><dt>${k}</dt><dd>${esc(val)}</dd></div>`).join('');
    const fees = b.lineItems?.stays?.reduce((n,row)=>n+Number(row.mandatoryFees||0),0);
    if(fees>0) $('#summary-list div:last-child dt span').textContent='Includes ' + amount(fees) + ' paid at the hotel';
    $('#summary-line').textContent = 'Your budget includes the spending reserve.';
    $('#summary-budget').textContent = amount(total) + ' ' + v.cur;
    $('#summary-note').textContent = [...S.portfolioNotes(portfolio), 'Confirm taxes and final prices with each partner. Nothing is held or booked.'].join(' ');
    $('#summary-origin').textContent = v.origin.name;
    $('#book').href = S.tripDetailsUrl(tour, search);
    $('#book').onclick = () => {
      $('#book').href = S.tripDetailsUrl(tour, search); // hand it over again: Back can return here after it was used
      feedback('book_click');
    };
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
    $('#s3-save').hidden = member || savedView;
    $('#s3-save-signin').onclick = () => S.signIn('./index.html#search');
    if (member && !portfolio && !savedView && verified)
      window.GVSummarySave(save, tour, search, viewer, () => trips[active]?.tour === tour && t.verifiedUntil > Date.now(), () => feedback('save',active));
    window.__gvGeneratedTour = tour;

    renderJourneyCards(v);
    v.cities.forEach(loadCityPhoto);

    renderRail();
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
  const fresh = () => trips[active]?.verifiedUntil > Date.now();
  const ICON_HOME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 11 8-7 8 7M6 9.5V20h12V9.5"/></svg>';
  const ICON_PIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.4-6-11a6 6 0 0 1 12 0c0 5.6-6 11-6 11Z"/><circle cx="12" cy="10" r="2"/></svg>';
  const hhmm = s => { const m = /T(\d{2}):(\d{2})/.exec(String(s || '')); return m ? m[1] + ':' + m[2] : ''; };
  const dayShift = (a, b) => { const d = Math.round((Date.parse(String(b).slice(0, 10)) - Date.parse(String(a).slice(0, 10))) / 864e5); return d > 0 ? `<span class="s3-plus" title="Arrives ${d === 1 ? 'the next day' : d + ' days later'}">+${d}</span>` : ''; };
  const waitText = m => { m = Math.round(Number(m)); return m > 0 ? (m >= 60 ? Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm' : m + 'm') : ''; };
  const longDay = iso => day(iso, { weekday: 'short', month: 'short', day: 'numeric' });
  function flightLeg(leg, i) {
    const s = stops(), from = s[i], to = s[i + 1], segs = leg?.cheapestOneWay?.segments || [], price = legPrice(leg);
    const first = segs[0], last = segs[segs.length - 1];
    const checks = leg?.connectionChecks || [], open = checks.filter(c => c.status === 'provisional');
    const count = leg?.cheapestOneWay?.stops;
    const how = segs.length > 1 ? plural(segs.length - 1, 'stop', 'stops') + ' via ' + segs.slice(0, -1).map(g => g.to).join(', ') : count===0 ? 'Nonstop' : count>0 ? plural(count,'stop','stops') : '';
    const duration = leg?.cheapestOneWay?.durationMinutes;
    const times = hhmm(first?.departLocal) && hhmm(last?.arriveLocal) ? `${hhmm(first.departLocal)} – ${hhmm(last.arriveLocal)}${dayShift(first.departLocal, last.arriveLocal)}` : '';
    const state = !fresh() ? 'Expired' : '';
    const body = segs.map((g, k) => {
      const check = k ? checks.find(c => c.at === g.from) : null;
      const lay = k ? `<li class="s3-lay${check?.status === 'provisional' ? ' is-open' : ''}"><span>${esc(waitText(g.wait ?? (g.from === segs[k-1].to ? (Date.parse(g.departLocal+'Z') - Date.parse(segs[k-1].arriveLocal+'Z')) / 60000 : null)))} connection in ${esc(g.from)}</span>
        ${check ? `<span>${check.status === 'protected' ? 'Protected connection' : 'Confirm connection protection with the airline.'}</span>` : ''}</li>` : '';
      return lay + `<li class="s3-seg"><span class="s3-seg-name">${esc([g.operatingCarrier || leg.cheapestOneWay.carrier,[g.carrierCode,g.flightNumber].filter(Boolean).join(' ')].filter(Boolean).join(' · '))}</span>
        <span class="s3-seg-time"><b>${esc(hhmm(g.departLocal))}</b> ${esc(g.from)}<span class="s3-seg-line" aria-hidden="true"></span><b>${esc(hhmm(g.arriveLocal))}${dayShift(g.departLocal, g.arriveLocal)}</b> ${esc(g.to)}</span>
        <span class="s3-seg-day">${esc(longDay(g.departLocal))}</span></li>`;
    }).join('');
    return `<li class="s3-leg${open.length ? ' is-open' : ''}" data-leg="${i}"><details class="s3-flight">
      <summary><span class="s3-ico">${ICON_FLIGHT}</span>
        <span class="s3-fly-main"><b>${esc(from.name)} <span aria-hidden="true">→</span><span class="sr-only">to</span> ${esc(to.name)}</b>
          <span>${esc(longDay(leg?.departureDate))}${times ? ' · ' + times : ''}${how ? ' · ' + esc(how) : ''}${Number.isFinite(duration) && duration>0 ? ' · '+waitText(duration) : ''}</span>
          ${open.length ? `<span class="s3-warn">Connection unconfirmed at ${esc(open.map(c => c.at).join(', '))}</span>` : ''}</span>
        <span class="s3-fly-price">${Number.isFinite(price) ? money(price, view.cur) : ''}<em>${state}</em></span>
        <span class="s3-chev" aria-hidden="true"></span><span class="sr-only">Flight details</span></summary>
      <div class="s3-fly-body">${segs.length ? `<ol class="s3-segs">${body}</ol>` : `<p>${esc(leg?.cheapestOneWay?.carrier || 'Flight details unavailable.')}</p>`}
        <p class="s3-fly-note">Local times. Price for the whole party${leg?.taxes === 'unknown' ? '; some airline taxes may be additional' : ''}. No seats are held.</p></div>
    </details></li>`;
  }
  function stayItem(c, i, n) {
    const price = stayPrice(c), h = c.hotel || {}, name = h.name || h.hotelName, rating = Number(h.rating);
    const pay = view.tour.displayBudget?.lineItems?.stays?.[i]?.mandatoryFees ?? Number(h.payAtHotel?.usd) * (Number(view.tour.displayBudget?.exchangeRateFromUsd) || 1);
    const d1 = dayIndex(c.arrive), d2 = d1 + c.nights - 1;
    const facts = [h.nuiteeLiveRate?.roomName || h.room, h.stars ? h.stars + '-star' : '', rating ? 'rated ' + rating.toFixed(1) : ''].filter(Boolean);
    const roomFacts = [h.nuiteeLiveRate?.roomName || h.room, h.stars ? h.stars + '-star' : ''].filter(Boolean);
    const hotel = name ? `<div class="s3-hotel"><span class="s3-ico">${ICON_BED}</span>
        <div class="s3-hotel-text"><strong title="${esc(name)}">${esc(name)}</strong>${facts.length ? `<span>${esc(roomFacts.join(' · '))}${rating ? `${roomFacts.length ? ' · ' : ''}<b class="s3-rate" title="Guest rating out of 10">rated ${rating.toFixed(1)}</b>` : ''}</span>` : ''}
          ${pay > 0 ? `<span class="s3-fine">Includes ${money(pay, view.cur)} paid at the hotel</span>` : ''}</div>
        ${Number.isFinite(price) ? `<span class="s3-hotel-price">${money(price, view.cur)}<em>${fresh() ? plural(c.nights, 'night', 'nights') : 'Expired'}</em></span>` : ''}</div>
        <div class="s3-hotel-actions" data-stop="${i}"></div>` : '<p class="s3-fine">Room details unavailable.</p>';
    return `<li class="jcard s3-stay" id="card-${c.id}">
      <div class="jphoto s3-photo"><img data-photo="${c.id}" alt="" hidden><div class="jphoto-fallback" data-mapcard="${c.id}">${flag(c.cc)}</div></div>
      <div class="s3-stay-main">
        <p class="s3-stop">Stay ${i + 1}${n > 1 ? ' of ' + n : ''}${Number.isFinite(d1) ? ' · ' + (c.nights > 1 ? `days ${d1}–${d2}` : `day ${d1}`) : ''}</p>
        <h3>${esc(c.name)}<span>${flag(c.cc)}${esc(c.country)}</span></h3>
        <p class="s3-dates">${esc(longDay(c.arrive))} <span aria-hidden="true">→</span><span class="sr-only">to</span> ${esc(longDay(c.leave))} · ${plural(c.nights, 'night', 'nights')}</p>
        ${hotel}
        <button class="jselect s3-onmap" type="button" data-city="${c.id}" aria-pressed="false">${ICON_PIN}<span>Show ${esc(c.name)} on the map</span></button>
      </div></li>`;
  }
  const flag = cc => /^[a-z]{2}$/.test(cc || '') ? `<img class="flag" src="./assets/flags/${cc}.svg" alt="" width="20" height="15" loading="lazy">` : '';
  function renderJourneyCards(v) {
    const end = (id, label, iso) => `<li class="s3-end" id="${id}"><span class="s3-ico">${ICON_HOME}</span><div><b>${esc(label)}</b><span>${esc(longDay(iso))} · ${esc(search.origin)}</span></div></li>`;
    let html = end('card-origin', 'Leave ' + v.origin.name, v.start);
    v.cities.forEach((c, i) => { html += flightLeg(v.legs[i], i) + stayItem(c, i, v.cities.length); });
    html += flightLeg(v.legs[v.cities.length], v.cities.length) + end('card-home', 'Back in ' + v.origin.name, v.end);
    $('#destinations').innerHTML = html;
    $$('#destinations [data-city]').forEach(btn => btn.addEventListener('click', () => manualSelect(btn.dataset.city)));
    syncCardNav();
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
    if (!row || !prev || !next) return;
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
    if (!syncCardNav.bound) { syncCardNav.bound = true; addEventListener('resize', () => requestAnimationFrame(update)); row.addEventListener('toggle', () => requestAnimationFrame(update), true); }
  }
  function revealCard(id) {
    const row = $('#destinations'), card = document.getElementById('card-' + id);
    if (!row || !card || row.scrollWidth <= row.clientWidth + 4) return;
    const left = card.offsetLeft - row.offsetLeft - (row.clientWidth - card.offsetWidth) / 2;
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
  let map, routeLine, routeHalo, ghostLines = [], legArrows = [], plane, originMarker, cityMarkers = {}, phases = [], duration = 0, phaseIndex = -1,
    clockFrame = null, playing = false, elapsed = 0, lastTick = 0, activeCity = null, mediaVersion = 0, panelShown = false,
    manualPreview = false, mediaExitTimer = null, countriesLoaded = null, slideTimer = null, landLayers = [];
  // GV-022: a top-view aircraft pointing east; it is rotated to the screen direction of travel.
  const planeSVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.6 12c0-.85-.72-1.45-1.65-1.45h-4.7L10.4 3.4H8.3l2.5 7.15H5.9L4 8.2H2.4l1.05 3.8L2.4 15.8H4l1.9-2.35h4.9L8.3 20.6h2.1l4.85-7.15h4.7c.93 0 1.65-.6 1.65-1.45Z"/></svg>';
  const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5 10 8l-5 4.5"/></svg>';
  const DEG = Math.PI / 180;
  // Web Mercator in degrees, so curves and arrow angles match what the map draws at every zoom.
  const mercY = lat => Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * DEG / 2)) / DEG;
  const unmercY = y => (2 * Math.atan(Math.exp(y * DEG)) - Math.PI / 2) / DEG;
  // Screen angle (degrees, clockwise from east) of the route between two points.
  const screenAngle = (a, b) => -Math.atan2(mercY(b[0]) - mercY(a[0]), b[1] - a[1]) / DEG;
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
  // Every leg bows to the left of its direction of travel, so an outbound flight and the flight
  // home over the same ocean draw as two separate curves instead of one line drawn twice.
  function bow(pts) {
    const A = pts[0], B = pts[pts.length - 1];
    const dx = B[1] - A[1], dy = mercY(B[0]) - mercY(A[0]), len = Math.hypot(dx, dy);
    if (len < 1e-6) return pts;
    const lift = Math.min(len * 0.11, 7), nx = -dy / len, ny = dx / len;
    return pts.map(([lat, lng], n) => {
      const k = Math.sin(Math.PI * n / (pts.length - 1)) * lift;
      return [unmercY(mercY(lat) + ny * k), lng + nx * k];
    });
  }
  let legCache = [];
  function computeLegs() {
    const s = stops();
    legCache = [];
    let ref = s[0].coords[1];
    for (let i = 0; i < s.length - 1; i += 1) {
      const a = s[i].coords, b = s[i + 1].coords;
      const pts = bow(unwrap(Array.from({ length: 81 }, (_, n) => geodesic(a, b, n / 80)), ref));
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
  function fitFull(animate = true) { if (map) map.fitBounds(routePoints(), { paddingTopLeft: [55, 80], paddingBottomRight: [55, 62], animate: animate && !constrained(), duration: 0.75, maxZoom: 5 }); }
  function setStatus(s) { $('#journey-status').textContent = s; }
  function controls() {
    const btn = $('#play');
    btn.setAttribute('aria-pressed', String(playing));
    btn.querySelector('svg').innerHTML=playing?'<path d="M8 5v14M16 5v14"/>':'<path d="m8 5 11 7-11 7Z"/>';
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
  const markerIcon = (i, on) => L.divIcon({ className: 'map-point' + (on ? ' active' : ''), html: String(i + 1), iconSize: [30, 30], iconAnchor: [15, 15] });
  // Map name labels: flag, city and nights for each stay; flag and "start & finish" for home.
  const stopTip = c => `<span class="gv-tip-row">${flag(c.cc)}<b>${esc(c.name)}</b></span><span class="gv-tip-sub">${plural(c.nights, 'night', 'nights')}</span>`;
  const homeTip = o => `<span class="gv-tip-row">${flag(o.cc)}<b>${esc(o.name)}</b></span><span class="gv-tip-sub">Start &amp; finish</span>`;

  // ---------- land: warm paper continents on a soft ocean; the trip's countries tinted ----------
  const countryKey = s => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  const LAND = { color: '#d8cdb4', weight: 0.8, fillColor: '#f7f1e3', fillOpacity: 1 };
  const TRIP_LAND = { color: '#9fc0b1', weight: 1, fillColor: '#dcece3', fillOpacity: 1 };
  function landStyle(feature) {
    const p = feature?.properties || {}, trip = landStyle.trip;
    return trip && [p.ADMIN, p.NAME, p.NAME_LONG, p.NAME_EN].some(n => trip.has(countryKey(n))) ? TRIP_LAND : LAND;
  }
  function tintTripCountries() {
    landStyle.trip = new Set([view.origin.country, ...view.cities.map(c => c.country)].map(countryKey).filter(Boolean));
    landLayers.forEach(layer => layer.setStyle(landStyle));
  }

  async function initMap() {
    // GV-022: the map is a picture, not a control. Scrolling past it on a phone never pans or zooms it;
    // the play button, Full route and the city labels move the camera.
    map = L.map('map', { zoomControl: false, dragging: false, touchZoom: false, doubleClickZoom: false, scrollWheelZoom: false, boxZoom: false, keyboard: false, worldCopyJump: false, preferCanvas: true }).setView([30, -30], 2);
    map.attributionControl.addAttribution('© Natural Earth · public domain');
    map.on('zoomend', updateArrows);
    countriesLoaded = fetch('./assets/map/countries.geo.json').then(r => r.json()).then(data => {
      // Land sits in its own low pane so the route lines always draw above it.
      if (!map.getPane('land')) map.createPane('land').style.zIndex = 250;
      const renderer = L.canvas({ padding: 0.5, pane: 'land' });
      // Three copies so routes that cross the Pacific still have land under them.
      landLayers = [-360, 0, 360].map(offset => L.geoJSON(data, {
        renderer, interactive: false, style: landStyle,
        coordsToLatLng: c => L.latLng(c[1], c[0] + offset)
      }).addTo(map));
      if (view) tintTripCountries();
    }).catch(() => { /* map lines still work without country shapes */ });
  }
  // The flown part of the route: a white halo under a solid line, drawn together.
  function trace(pts) { routeLine?.setLatLngs(pts); routeHalo?.setLatLngs(pts); }
  // The aircraft only shows while it flies; on the ground the stop markers speak for themselves.
  function park(on) { plane?.getElement()?.classList.toggle('is-parked', on); }
  // One direction arrow halfway along each flight, hidden when the leg is too short on screen to carry one.
  function updateArrows() {
    if (!map) return;
    legArrows.forEach((arrow, i) => {
      const a = map.latLngToLayerPoint(legCache[i][0]), b = map.latLngToLayerPoint(legCache[i][legCache[i].length - 1]);
      arrow.getElement()?.classList.toggle('is-short', a.distanceTo(b) < 110);
    });
  }
  function drawRoute() {
    computeLegs();
    buildPhases();
    [routeHalo, routeLine, plane, originMarker, ...ghostLines, ...legArrows, ...Object.values(cityMarkers)].forEach(l => l && l.remove());
    cityMarkers = {};
    const last = legCache.length - 1;
    ghostLines = legCache.map((pts, i) => L.polyline(pts, { color: i === last ? '#b9752f' : '#0a5c63', weight: 2, dashArray: '2 7', lineCap: 'round', opacity: 0.6, interactive: false }).addTo(map));
    routeHalo = L.polyline([], { color: '#fffdf8', weight: 8, opacity: 0.85, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(map);
    routeLine = L.polyline([], { color: '#0a5c63', weight: 3.2, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(map);
    legArrows = legCache.map((pts, i) => {
      const mid = pointAt(i, 0.5), angle = screenAngle(pointAt(i, 0.47), pointAt(i, 0.53));
      return L.marker(mid, { icon: L.divIcon({ className: 'route-arrow' + (i === last ? ' is-return' : ''), html: `<i style="transform:rotate(${angle.toFixed(1)}deg)">${ARROW}</i>`, iconSize: [20, 20], iconAnchor: [10, 10] }),
        keyboard: false, interactive: false }).addTo(map);
    });
    // Each label sits on the side facing away from the nearest other stop, so close cities don't cover each other.
    const placed = [view.origin, ...view.cities].map(s => [s.mapCoords[1], mercY(s.mapCoords[0])]);
    const side = i => {
      const [x, y] = placed[i + 1];
      let best = null, d = Infinity;
      placed.forEach((p, k) => { if (k !== i + 1) { const dd = Math.hypot(p[0] - x, p[1] - y); if (dd < d) { d = dd; best = p; } } });
      // Labels are wide, so neighbours split above and below rather than sideways.
      return !best || d > 25 || y >= best[1] ? ['top', [0, -15]] : ['bottom', [0, 15]];
    };
    view.cities.forEach((c, i) => {
      const [direction, offset] = side(i);
      cityMarkers[c.id] = L.marker(c.mapCoords, { icon: markerIcon(i, false), title: `Explore ${c.name}`, alt: `Explore ${c.name}`, keyboard: true, riseOnHover: true })
        .addTo(map).bindTooltip(stopTip(c), { permanent: true, direction, offset, className: 'city-tip gv-tip' })
        .on('click', () => manualSelect(c.id));
    });
    originMarker = L.marker(view.origin.mapCoords, { icon: L.divIcon({ className: 'origin-point', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 11 8-7 8 7M6 9.5V20h12V9.5"/></svg>', iconSize: [26, 26], iconAnchor: [13, 13] }), keyboard: false })
      .addTo(map).bindTooltip(homeTip(view.origin), { permanent: true, direction: 'bottom', offset: [0, 14], className: 'city-tip gv-tip is-home' });
    plane = L.marker(view.origin.mapCoords, { icon: L.divIcon({ className: 'plane-marker gv-plane', html: planeSVG, iconSize: [40, 40], iconAnchor: [20, 20] }), keyboard: false, interactive: false, zIndexOffset: 900 }).addTo(map);
    plane.getElement()?.style.setProperty('--bearing', screenAngle(legCache[0][0], legCache[0][2]) + 'deg');
    park(true);
    tintTripCountries();
    fitFull(false);
    updateArrows();
  }
  function renderRail() {
    const v = view;
    const hop = i => `<li class="tl-hop" data-hop="${i}" aria-hidden="true">${planeSVG}</li>`;
    let html = `<li class="tl-end"><strong>${flag(v.origin.cc)}${esc(v.origin.name)}</strong><span>Leave ${esc(day(v.start))}</span></li>`;
    v.cities.forEach((c, i) => {
      html += hop(i) + `<li class="tl-stop"><button type="button" data-city="${c.id}" aria-pressed="false"><strong>${flag(c.cc)}${esc(c.name)}</strong><span>${plural(c.nights, 'night', 'nights')}</span></button></li>`;
    });
    html += hop(v.cities.length) + `<li class="tl-end"><strong>${flag(v.origin.cc)}${esc(v.origin.name)}</strong><span>Home ${esc(day(v.end))}</span></li>`;
    $('#route-rail').innerHTML = html;
    $$('#route-rail [data-city]').forEach(b => b.addEventListener('click', () => manualSelect(b.dataset.city)));
  }
  // The flight in the air is lit on the timeline as the plane flies it.
  function markHop(i) { $$('#route-rail .tl-hop').forEach(h => h.classList.toggle('is-flying', Number(h.dataset.hop) === i)); }
  // "Your journey · 2 cities · 2 countries · 9 nights"
  function journeyLine() {
    const countries = new Set(view.cities.map(c => c.country).filter(Boolean)).size;
    return ['Your journey', plural(view.cities.length, 'city', 'cities'), countries ? plural(countries, 'country', 'countries') : '', plural(view.nights, 'night', 'nights')].filter(Boolean).join(' · ');
  }
  function resetJourney() {
    clearMedia();
    elapsed = 0; phaseIndex = -1; manualPreview = false;
    if (map) { drawRoute(); markCity(null); }
    updateProgress();
    controls();
    setStatus(constrained() ? 'Motion is off. Select any destination to explore.' : journeyLine());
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
    markHop(-1);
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
    // GV-022: the stay itself under the photo: hotel, stars or rating, and its price.
    const caption = panel.querySelector('.media-caption') || panel;
    let stay = $('#media-hotel');
    if (!stay) { stay = document.createElement('p'); stay.id = 'media-hotel'; caption.append(stay); }
    const h = c.hotel || {}, hotelName = h.name || h.hotelName, rating = Number(h.rating), cost = stayPrice(c);
    stay.innerHTML = hotelName ? `${ICON_BED}<span><b>${esc(hotelName)}</b>${[h.stars ? h.stars + '-star' : '', rating ? 'rated ' + rating.toFixed(1) : ''].filter(Boolean).map(x => ' · ' + esc(x)).join('')}</span>${Number.isFinite(cost) ? `<em>${money(cost, view.cur)}</em>` : ''}` : '';
    stay.hidden = !hotelName;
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
    trace(routePoints(p.leg, 1)); plane.setLatLng(c.mapCoords); park(true);
    map.flyTo(c.mapCoords, 6.5, { animate: !constrained(), duration: constrained() ? 0 : 0.8 });
    setStatus(`${c.name} · exploring now`);
    showMedia(id); controls(); updateProgress();
    $('.map-shell').scrollIntoView({ behavior: constrained() ? 'auto' : 'smooth', block: 'center' });
  }
  // Leaflet cannot fly a map that has no size (hidden behind the Explore tab, for example).
  const mapShown = () => { const el = map?.getContainer(); return !!el && el.offsetWidth > 0 && el.offsetHeight > 0; };
  function enterPhase(p) {
    clearMedia(); manualPreview = false;
    const cam = mapShown();
    const s = stops();
    if (p.kind !== 'flight') park(true);
    if (p.kind === 'overview') { markCity(null); trace([]); plane.setLatLng(view.origin.mapCoords); if (cam) fitFull(); setStatus(view.origin.name + ' · the journey begins'); }
    else if (p.kind === 'flight') {
      markCity(null); markHop(p.leg); park(false);
      if (cam) map.fitBounds(legPoints(p.leg), { paddingTopLeft: [60, 85], paddingBottomRight: [60, 65], maxZoom: 6, animate: !constrained(), duration: 0.7 });
      const leg = view.legs[p.leg], carrier = leg?.cheapestOneWay?.carrier;
      setStatus(`${s[p.leg].name} → ${s[p.leg + 1].name}${carrier ? ' · ' + carrier : ''}`);
    } else if (p.kind === 'arrival') {
      const c = view.cities[p.leg]; markCity(c.id);
      if (cam) map.flyTo(c.mapCoords, 6.5, { animate: !constrained(), duration: 0.85 });
      setStatus(`${c.name} · ${plural(c.nights, 'night', 'nights')}`);
    } else if (p.kind === 'complete') { markCity(null); if (cam) fitFull(); setStatus('Back in ' + view.origin.name + ' · ' + journeyLine().replace(/^Your journey · /, '')); }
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
      const line = routePoints(p.leg, f);
      trace(line); plane.setLatLng(a);
      plane.getElement()?.style.setProperty('--bearing', screenAngle(a, b) + 'deg');
    } else if (p.kind === 'arrival') {
      const c = view.cities[p.leg];
      trace(routePoints(p.leg)); plane.setLatLng(c.mapCoords);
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
    if (!mapShown()) {}
    else if (resume?.kind === 'arrival') map.flyTo(view.cities[resume.leg].mapCoords, 6.5, { animate: true, duration: 0.45 });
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
    trace(routePoints()); plane?.setLatLng(view.origin.mapCoords); park(true); fitFull(); updateProgress();
    setStatus(journeyLine()); controls();
  }

  function bind() {
    $('#play').onclick = () => start();
    $('#replay').onclick = () => start(true);
    $('#skip').onclick = () => skip();
    $('#fit').onclick = () => { stopFrame(); clearMedia(); fitFull(); setStatus(journeyLine()); };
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
    if (!S.searchStarted()) {
      // Opened outside the visitor's own search (shared link, new tab, link scanner): nothing is asked until someone taps.
      showState('ready', { kicker: 'Ready when you are', title: 'See trips from ' + originName() + ' for ' + money(search.budget, search.currency),
        copy: 'For ' + plural(search.adults, 'traveller', 'travellers') + '. We check live flight and hotel prices when you start the search.',
        primaryText: 'Find my trips', primaryHref: location.href,
        primaryClick: e => { e.preventDefault(); S.startSearch();
          // A tap is a new search: do not look for the trips this page showed before Back, which storage could not keep.
          try { const { gvBatch, ...rest } = history.state || {}; history.replaceState(rest, ''); } catch (_) {}
          $('#state').hidden = true; document.body.classList.add('is-loading'); searchTrips(); } });
      return;
    }
    await searchTrips();
  }
  async function searchTrips() {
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
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h3.5c2.2 0 3.6 1 5 3l1 1.5c1.4 2 2.8 3 5 3H21m0 0-3-3m3 3-3 3M3 17h3.5c1.3 0 2.3-.4 3.2-1.1M21 7h-3.5c-1.3 0-2.3.4-3.2 1.1M21 7l-3-3m3 3-3 3"/></svg><span>Show other trips</span>';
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
        if (trips[active] !== entry || fresh()) return;
        $('#summary-currency').textContent = 'Previous total · verification required · '+entry.view.cur;
        $$('.s3-hotel-price em,.s3-fly-price em').forEach(n=>n.textContent='Expired');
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
    $('#options-heading').textContent = savedView ? 'Your trip' : `Where ${money(search.budget, search.currency)} can take you`;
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
