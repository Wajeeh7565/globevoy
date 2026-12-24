// Optional controls for production quotes. Recommended owns the active trip and its original CTA.
window.GVChoices = function ({result, search, valid, get, all, update}) {
  const S=window.GlobevoyTripSearch, $=s=>document.querySelector(s);
  const extra=result.supplement, key=S.cacheKey(search,S.isMember());
  const text=(tag,content,cls='')=>{
    const n=document.createElement(tag);
    n.className=cls; n.textContent=content; return n;
  };
  const btn=(label,fn)=>{
    const n=text('button',label,'gv-action'); n.type='button'; n.onclick=fn; return n;
  };
  const money=n=>new Intl.NumberFormat('en-CA',{style:'currency',currency:search.currency}).format(n)+' '+search.currency;
  const signed=async (path,body)=>{
    if(!valid())throw Error();
    const base=String(window.GLOBEVOY_CONFIG?.apiBaseUrl||'').replace(/\/+$/,'');
    const res=await fetch(base+'/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(path==='stay-selection'?10000:88000)});
    if(!res.ok){
      const failure=await res.json().catch(()=>({}));
      throw Error(failure.reason||(res.status===504?'timeout':'service'));
    }
    const {ok,tour}=await res.json();
    const proof=ok && await window.GlobevoyJourneyQuote.readVerifiedQuote(tour);
    if(!valid()||!proof||proof.quote.displayBudget.amountLeft<0)throw Error('unconfirmed');
    return {tour:{...tour,displayBudget:proof.quote.displayBudget},proof};
  };
  const data=t=>extra.hotels?.find(x=>x && x.tourId===t.tour.tourId);
  const current=(t,h)=>t.selection || h.rows.map(()=>0);
  let busy=false;
  // Job 131 hotel presentation, backed only by the production signed stay pool.
  function choices(t,i){
    const h=data(t),city=t.tour.cities[i],list=h?.rows[i];
    if(!valid()||get()!==t||!list||Math.min(t.verifiedUntil,h.until)<=Date.now())throw Error();
    const index=current(t,h)[i],selected=list[index];
    const options=list.map((stay,j)=>({
      hotelId:String(j),name:stay.name,roomName:[stay.room,stay.board].filter(Boolean).join(' · '),
      guestRating:stay.rating,terms:stay.refundable==='NRFN'?'Non-refundable':'Confirm cancellation terms with partner',
      nights:city.nights,checkIn:city.hotel.checkIn,checkOut:city.hotel.checkOut,total:stay.amount/100,
      priceStatus:'supplier',expiresAt:Math.min(t.verifiedUntil,h.until),mandatoryFees:stay.fees/100,
      tier:stay.amount<selected.amount?'downgrade':stay.rating>selected.rating&&selected.rating>0?'upgrade':'similar'
    }));
    return {current:options[index],original:options[0],options:options.filter((_,j)=>j!==index)};
  }
  async function select(t,i,option,stillOpen){
    if(busy||!option||!choices(t,i).options.some(o=>o.hotelId===option.hotelId))throw Error();
    const h=data(t),next=current(t,h).slice(),prior=t.tour;
    next[i]=Number(option.hotelId);
    busy=true;
    try{
      const {tour,proof}=await signed('stay-selection',{token:h.token,choice:next});
      if(!stillOpen()||get()!==t||t.tour!==prior||!valid()||tour.tourId!==prior.tourId||
          Math.min(proof.expiresAt,h.until,t.verifiedUntil)<=Date.now())throw Error();
      const index=all().indexOf(t);
      const stored=JSON.parse(sessionStorage.getItem(key)||'null');
      if(stored?.at!==result.at||stored.trips[index]?.tour?.bookingEvidence!==prior.bookingEvidence)throw Error();
      stored.trips[index]={...stored.trips[index],tour,selection:next};
      sessionStorage.setItem(key,JSON.stringify(stored));
      t.selection=next;
      update(t,tour,proof);
    }finally{busy=false}
  }
  const compare = (()=>{
  async function compare(t,h,i,quick){
    if(!valid()||get()!==t||busy)return;
    const slot=document.querySelector('#card-c'+i+' .s3-hotel-actions');
    if(quick==null){open(i,slot.querySelector('.hotel-change'));return}
    const note=text('p','Checking your quote…');note.role='status';slot.append(note);
    try{
      const option=choices(t,i).options.find(o=>o.hotelId===String(quick));
      await select(t,i,option,()=>slot.isConnected);
      document.querySelector('#card-c'+i+' .hotel-change')?.focus({preventScroll:true});
      announcePage('Hotel changed to '+option.name+'. Trip total updated.');
    }catch{note.textContent='Your hotel could not be changed. Check the current price and try again.'}
  }
  const R = () => ({search:{...search,rooms:get().tour.passengerPricing.rooms},activeTrip:get});
  const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, cur) => S.exactMoney(Math.round(Number(n) * 100) / 100, cur).replace(/\.00$/, '');
  const signed = (n, cur) => (n > 0 ? '+' : n < 0 ? '−' : '±') + money(Math.abs(n), cur);
  const clock = ms => new Date(ms).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  const day = iso => iso ? new Date(String(iso).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  const dateNum = iso => Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const AMENITY = { breakfast: 'Breakfast included', 'free-cancellation': 'Free cancellation', pool: 'Pool', wifi: 'Free Wi-Fi', gym: 'Fitness centre', spa: 'Spa', parking: 'Parking', 'family-rooms': 'Family rooms', kitchen: 'Kitchen', 'airport-shuttle': 'Airport shuttle', 'air-conditioning': 'Air conditioning' };
  const TIERS = [['all', 'All'], ['upgrade', 'Upgrade'], ['similar', 'Similar'], ['downgrade', 'Lower price']];
  const TIER_LABEL = { upgrade: 'Upgrade', similar: 'Similar', downgrade: 'Lower price' };
  const MAX_COMPARE = 3;
  const SVG = {
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    bed: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18V7M3 14h18v4M21 14v-2.5A2.5 2.5 0 0 0 18.5 9H11v5"/><circle cx="7" cy="11" r="1.8"/></svg>',
    pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.4-6-11a6 6 0 0 1 12 0c0 5.6-6 11-6 11Z"/><circle cx="12" cy="10" r="2"/></svg>',
    people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9" r="2.3"/><path d="M15 14.4a4.5 4.5 0 0 1 5.5 4.1"/></svg>',
    cup: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5ZM17 10h1.5a2.5 2.5 0 0 1 0 5H17M8 3v3M12 3v3"/></svg>',
    shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z"/><path d="m9 12 2 2 4-4"/></svg>',
    photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-8 8"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'
  };

  const dialog = document.createElement('dialog');
  dialog.className = 'hotel-dialog';
  dialog.setAttribute('aria-labelledby', 'hotel-dialog-title');
  document.body.appendChild(dialog);
  let state = null, expiryTimer = null;
  const verified = o => o?.priceStatus === 'supplier' && Number(o.expiresAt) > Date.now();
  const expired = o => o?.priceStatus === 'supplier' && Number(o.expiresAt) <= Date.now();
  function tripMoney(trip) {
    const b = trip.tour.displayBudget || {}, p = trip.portfolio;
    const budget = p ? p.entered : Number(b.totalBudget) || R().search.budget;
    const reserve = p ? p.reserve : Number(b.reserveAmount);
    return { cur: b.currency || R().search.currency, total: p ? p.total : Number(b.lineItems?.exactTotal ?? b.tripEstimate), budget, reserve };
  }
  function stars(n) {
    const k = Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
    return k ? `<span class="hstars" role="img" aria-label="${k}-star hotel">${'★'.repeat(k)}<span aria-hidden="true">${'★'.repeat(5 - k)}</span></span>` : '';
  }
  const scoreWord = g => g >= 9 ? 'Exceptional' : g >= 8.5 ? 'Excellent' : g >= 8 ? 'Very good' : g >= 7 ? 'Good' : 'Fair';
  function score(o) {
    const g = Number(o.guestRating);
    return g ? `<span class="hscore"><b>${g.toFixed(1)}</b><span>${scoreWord(g)}${o.reviewCount ? ` · ${Number(o.reviewCount).toLocaleString('en-CA')} reviews` : ''}</span></span>` : '';
  }
  function partyText(p) {
    const ages = p.childAges?.length ? ` (age${p.childAges.length > 1 ? 's' : ''} ${p.childAges.join(', ')})` : '';
    return `${plural(p.adults, 'adult', 'adults')}${p.children ? `, ${plural(p.children, 'child', 'children')}${ages}` : ''} · ${plural(p.rooms || 1, 'room', 'rooms')}`;
  }
  const partyOf = search => ({ adults: search.adults, children: search.children || 0, childAges: search.childAges || [], rooms: search.rooms || 1 });
  const sameParty = (a, b) => a && b && Number(a.adults) === Number(b.adults) && Number(a.children || 0) === Number(b.children || 0) && Number(a.rooms || 1) === Number(b.rooms || 1) &&
    String(a.childAges || []) === String(b.childAges || []);
  function photoOrPlaceholder(o, cls = 'hd-photo') {
    const p = (o.photos || []).find(x => x && /^(https:|data:image\/)/.test(String(x.url)));
    if (!p) return `<div class="${cls} is-empty">${SVG.bed}<span>No photos from this hotel yet</span></div>`;
    return `<div class="${cls}"><img src="${esc(p.url)}" alt="${esc(p.alt || o.name)}" loading="lazy" decoding="async">${p.credit ? `<span class="hd-credit">${esc(p.credit)}</span>` : ''}${o.photos.length > 1 ? `<button type="button" class="hd-photos-btn" data-details="${esc(o.hotelId)}" data-photo="0">${SVG.photo}${o.photos.length} photos</button>` : ''}</div>`;
  }

  function open(index,opener) {
    const trip=R().activeTrip(),search=R().search,city=trip?.tour?.cities?.[index];
    if(!city||dialog.open)return;
    state={index,opener,trip,search,city,party:partyOf(search),tier:'all',compare:new Set(),view:'list',
      focusId:null,photo:0,busy:null,notes:{},message:'',loaded:false};
    dialog.innerHTML=shell();
    dialog.showModal();
    $('.hd-close',dialog).focus();
    try {
      const data=choices(trip,index);
      Object.assign(state,data,{checkIn:data.current.checkIn,checkOut:data.current.checkOut,loaded:true});
      render();
    } catch {
      $('.hd-body',dialog).innerHTML='<p class="hd-empty" role="alert">Price check unavailable. Start a new search to see current rates.</p>';
    }
  }
  function shell() {
    const { city, party } = state, nights = Number(city.nights) || 0;
    return `<div class="hd-inner">
      <header class="hd-head"><div><p class="hd-kicker">Stop ${state.index + 1} · ${esc(city.city)}</p><h2 id="hotel-dialog-title">Choose your hotel</h2>
        <p class="hd-sub"><span>${esc(day(city.hotel?.checkIn))} – ${esc(day(city.hotel?.checkOut))}</span><span>${plural(nights, 'night', 'nights')}</span><span>${esc(partyText(party))}</span></p></div>
        <button type="button" class="hd-close" aria-label="Close hotel choices">×</button></header>
      <div class="hd-body" aria-busy="true"><div class="hd-skel"></div><div class="hd-skel"></div><div class="hd-skel"></div></div>
      <footer class="hd-foot" hidden></footer><p class="sr-only hd-live" role="status" aria-live="polite"></p></div>`;
  }
  const say = t => { const l = $('.hd-live', dialog); if (l) { l.textContent = ''; setTimeout(() => { l.textContent = t; }, 30); } };
  function impact(o) {
    const m = tripMoney(state.trip), diff = (Math.round(o.total*100)-Math.round(state.current.total*100))/100, next = Math.round((m.total+diff)*100)/100;
    // Same rule as the rest of the results page: the trip has to fit the budget after the spending money kept aside.
    const left = Math.round((m.budget - m.reserve - next)*100)/100;
    return { ...m, diff, next, left, over: left < 0, overBy: -left };
  }
  function render() {
    if (!state?.loaded) return;
    const body = $('.hd-body', dialog);
    body.removeAttribute('aria-busy');
    body.innerHTML = state.view === 'details' ? detailsView() : state.view === 'compare' ? compareView() : state.view === 'review' ? reviewView() : listView();
    const warning=document.createElement('p');
    warning.className='hd-lock';
    warning.textContent=state.trip.tour.connectionReview?
     'Provisional trip. Connection protection is unconfirmed. Transfers are estimated.'+(state.trip.tour.taxUnknown?' Airfare taxes are unconfirmed.':''):
     state.trip.tour.provisional?'Provisional trip total. Airfare taxes are unconfirmed and transfers are estimated.':'Projected trip total. Transfers are estimated.';
    body.prepend(warning);
    renderFoot();
    scheduleExpiry();
  }
  function changedBanner() {
    if (state.original.hotelId===state.current.hotelId) return '';
    return `<div class="hd-orig"><p>Original hotel · ${esc(state.original.name)}</p><button type="button" class="btn hd-restore">Back to original</button></div>`;
  }
  function listView() {
    const cur = tripMoney(state.trip).cur, c = state.current;
    const list = state.options.filter(o => state.tier === 'all' || o.tier === state.tier);
    const count = k => k === 'all' ? state.options.length : state.options.filter(o => o.tier === k).length;
    return `${changedBanner()}<p class="hd-lock">${SVG.lock}Your flights and dates stay exactly the same. Only this stay changes.</p>
      <section class="hd-current" aria-label="Your current hotel">${photoOrPlaceholder(c, 'hd-thumb')}<div><p class="hd-tierlabel">Your current hotel</p><h3 title="${esc(c.name)}">${esc(c.name)}</h3>
        <p class="hd-rating">${stars(c.stars)}${score(c)}</p></div><div class="hd-current-price"><strong>${money(c.total, cur)}</strong><span>${verified(c) ? 'Supplier rate' : 'Expired'} · total stay</span></div></section>
      <div class="hd-tiers" role="group" aria-label="Show hotels">${TIERS.map(([k, l]) => `<button type="button" class="hd-tier" data-tier="${k}" aria-pressed="${k === state.tier}"${count(k) ? '' : ' disabled'}>${l}<span>${count(k)}</span></button>`).join('')}</div>
      <div class="hd-list">${list.length ? list.map(optionCard).join('') : '<p class="hd-empty">No hotels in this group for your dates. Try another group.</p>'}</div>`;
  }
  function priceLine(o) {
    const cur = tripMoney(state.trip).cur, note = state.notes[o.hotelId];
    if (state.busy === o.hotelId) return '<span class="hd-status checking"><i class="xspinner" aria-hidden="true"></i>Checking supplier rate…</span>';
    if (o.unavailable) return '<span class="hd-status warn">No longer available</span>';
    if (verified(o)) return `<span class="hd-status ok">Supplier rate · until ${esc(clock(o.expiresAt))}</span>${note?.changed ? `<span class="hd-status amber">Price changed from ${money(note.changed, cur)}</span>` : ''}`;
    if (expired(o)) return '<span class="hd-status amber">Price expired · search again</span>';
    if (note?.error) return `<span class="hd-status warn">${esc(note.error)}</span>`;
    return '<span class="hd-status">Estimated price</span>';
  }
  function actionFor(o, compact) {
    if (o.unavailable || o.problem) return '';
    const busy = !!state.busy, mine = state.busy === o.hotelId;
    const im = impact(o);
    if (verified(o)) return `<button type="button" class="btn primary" data-review="${esc(o.hotelId)}"${busy ? ' disabled' : ''}>${im.over ? 'See budget impact' : 'Select hotel'}</button>`;
    return `<button type="button" class="btn primary" disabled>${mine ? 'Checking…' : compact ? 'Check price' : 'Price expired'}</button>`;
  }
  function facts(o) {
    const cur = tripMoney(state.trip).cur, nights = Number(o.nights || state.city.nights) || 0;
    return `<ul class="hd-facts">
      ${Number.isFinite(Number(o.distanceKm)) ? `<li>${SVG.pin}${Number(o.distanceKm).toFixed(1)} km from the centre</li>` : ''}
      <li>${SVG.bed}${esc(o.roomName || 'Room type shown at checkout')}</li>
      <li>${SVG.people}${plural(nights, 'night', 'nights')} · ${esc(partyText(o.occupancy || state.party))}</li>
      ${o.breakfastIncluded != null ? `<li>${SVG.cup}${o.breakfastIncluded ? 'Breakfast included' : 'Breakfast not included'}</li>` : ''}
      <li class="${o.refundable ? 'good' : ''}">${SVG.shield}${o.refundable ? `Free cancellation${o.freeCancellationUntil ? ` until ${esc(day(o.freeCancellationUntil))}` : ''}` : esc(o.terms||'Cancellation terms unconfirmed')}</li>
    </ul>${Number(o.mandatoryFees) > 0 ? `<p class="hd-fees">Includes ${money(o.mandatoryFees, cur)} paid at the hotel${Number(o.taxesAndFees) > 0 ? ` · ${money(o.taxesAndFees, cur)} taxes and fees` : ''}</p>` : `<p class="hd-fees">${o.taxesIncluded === false ? 'Taxes and fees not included' : 'Taxes and fees included'}</p>`}`;
  }
  function optionCard(o) {
    const cur = tripMoney(state.trip).cur, im = impact(o), am = (o.amenities || []).filter(a => a !== 'breakfast' && a !== 'free-cancellation').map(a => AMENITY[a] || a);
    const inCompare = state.compare.has(o.hotelId);
    return `<article class="hd-opt${o.unavailable ? ' is-out' : ''}${verified(o) ? ' is-verified' : ''}" data-hotel="${esc(o.hotelId)}" aria-labelledby="hd-n-${esc(o.hotelId)}">
      ${photoOrPlaceholder(o)}
      <div class="hd-opt-main"><p class="hd-tierlabel ${esc(o.tier)}">${esc(TIER_LABEL[o.tier] || '')}</p>
        <h3 id="hd-n-${esc(o.hotelId)}" title="${esc(o.name)}">${esc(o.name)}</h3>
        <p class="hd-rating">${stars(o.stars)}${score(o)}</p>
        ${facts(o)}
        ${am.length ? `<ul class="hd-amen">${am.slice(0, 4).map(a => `<li>${esc(a)}</li>`).join('')}${am.length > 4 ? `<li>+${am.length - 4} more</li>` : ''}</ul>` : ''}
        ${o.problem ? `<p class="hd-problem">${esc(o.problem)}. It can’t be used for this trip.</p>` : ''}</div>
      <div class="hd-opt-price"><strong>${money(o.total, cur)}</strong><span>total stay</span>
        <span class="hd-diff ${im.diff > 0 ? 'up' : im.diff < 0 ? 'down' : ''}">${signed(im.diff, cur)} vs current</span>
        <span class="hd-newtotal">Trip total ${money(im.next, cur)}</span>
        <span class="hd-left${im.over ? ' over' : ''}">${leftText(im, cur)}</span>
        ${priceLine(o)}</div>
      <div class="hd-opt-actions"><button type="button" class="btn ghost" data-details="${esc(o.hotelId)}">View details</button>
        ${o.unavailable ? '' : `<label class="hd-cmp"><input type="checkbox" data-compare="${esc(o.hotelId)}"${inCompare ? ' checked' : ''}${!inCompare && state.compare.size >= MAX_COMPARE ? ' disabled' : ''}> Compare</label>`}
        ${actionFor(o)}</div></article>`;
  }
  function detailsView() {
    const o = state.options.find(x => x.hotelId === state.focusId) || state.current, cur = tripMoney(state.trip).cur, im = impact(o);
    const photos = (o.photos || []).filter(p => p && /^(https:|data:image\/)/.test(String(p.url)));
    const i = Math.min(state.photo, Math.max(0, photos.length - 1)), p = photos[i];
    const am = (o.amenities || []).map(a => AMENITY[a] || a);
    return `<button type="button" class="hd-backlink" data-view="list">${SVG.back}All hotels</button>
      <article class="hd-detail" aria-labelledby="hd-detail-title">
        <div class="hd-gallery">${p ? `<img src="${esc(p.url)}" alt="${esc(p.alt || o.name)}">${p.credit ? `<span class="hd-credit">${esc(p.credit)}</span>` : ''}
          ${photos.length > 1 ? `<button type="button" class="hd-gal prev" data-photo-step="-1" aria-label="Previous photo">${SVG.back}</button><button type="button" class="hd-gal next" data-photo-step="1" aria-label="Next photo">${SVG.next}</button><span class="hd-gal-count" aria-live="polite">Photo ${i + 1} of ${photos.length}</span>` : ''}`
          : `<div class="hd-photo is-empty">${SVG.bed}<span>No photos from this hotel yet</span></div>`}</div>
        ${photos.length > 1 ? `<div class="hd-strip" role="group" aria-label="Photos">${photos.map((ph, k) => `<button type="button" data-photo-go="${k}" aria-label="Photo ${k + 1}" aria-pressed="${k === i}"><img src="${esc(ph.url)}" alt=""></button>`).join('')}</div>` : ''}
        <div class="hd-detail-body"><p class="hd-tierlabel ${esc(o.tier || '')}">${esc(TIER_LABEL[o.tier] || 'Your current hotel')}</p><h3 id="hd-detail-title">${esc(o.name)}</h3>
          <p class="hd-rating">${stars(o.stars)}${score(o)}</p>${facts(o)}
          ${am.length ? `<h4>Amenities</h4><ul class="hd-amen full">${am.map(a => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
          ${o !== state.current ? `<div class="hd-impact compact">${impactRows(o, im, cur)}</div><p class="hd-pricestate">${priceLine(o)}</p>` : ''}
          ${o.problem ? `<p class="hd-problem">${esc(o.problem)}. It can’t be used for this trip.</p>` : ''}
          ${o !== state.current ? `<div class="hd-detail-actions">${actionFor(o)}</div>` : ''}</div></article>`;
  }
  function leftText(im, cur) { return im.over ? `${money(im.overBy, cur)} over your trip allowance` : `${money(im.left, cur)} estimated margin`; }
  // The spending money grows with the budget, so a suggested budget leaves the same share aside.
  const neededBudget = im => Math.ceil(im.next / (1 - Math.min(0.5, im.reserve / im.budget || 0)) / 100) * 100;
  function impactRows(o, im, cur) {
    const label = { upgrade: 'Hotel upgrade', downgrade: 'Lower-price hotel', similar: 'Hotel change' }[o.tier] || 'Hotel change';
    return `<dl>
      <div><dt>Current projected total</dt><dd>${money(im.total, cur)}</dd></div>
      <div><dt>${label}</dt><dd class="${im.diff > 0 ? 'up' : im.diff < 0 ? 'down' : ''}">${signed(im.diff, cur)}</dd></div>
      <div class="sum"><dt>New projected total</dt><dd>${money(im.next, cur)}</dd></div>
      ${im.reserve ? `<div><dt>Spending money kept aside</dt><dd>${money(im.reserve, cur)}</dd></div>` : ''}
      ${im.over ? `<div class="over"><dt>Over your ${money(im.budget - im.reserve, cur)} trip allowance by</dt><dd>${money(im.overBy, cur)}</dd></div>`
        : `<div><dt>Left of your ${money(im.budget - im.reserve, cur)} trip allowance</dt><dd>${money(im.left, cur)}</dd></div>`}</dl>`;
  }
  function reviewView() {
    const o = state.options.find(x => x.hotelId === state.focusId), cur = tripMoney(state.trip).cur;
    if (!o) { state.view = 'list'; return listView(); }
    const im = impact(o), ok = verified(o) && !o.problem && !o.unavailable;
    return `<button type="button" class="hd-backlink" data-view="list">${SVG.back}All hotels</button>
      <section class="hd-review" aria-labelledby="hd-review-title"><h3 id="hd-review-title">${im.over ? 'This hotel goes over your budget' : 'Check the change before you confirm'}</h3>
        <div class="hd-swap"><div><span>Current</span><b title="${esc(state.current.name)}">${esc(state.current.name)}</b><em>${money(state.current.total, cur)}</em></div>${SVG.next}<div><span>New</span><b title="${esc(o.name)}">${esc(o.name)}</b><em>${money(o.total, cur)}</em></div></div>
        <div class="hd-impact">${impactRows(o, im, cur)}</div>
        ${state.notes[o.hotelId]?.changed ? `<p class="hd-msg amber">The supplier rate changed from ${money(state.notes[o.hotelId].changed, cur)} to ${money(o.total, cur)}. The totals below use the new price.</p>` : ''}
        ${im.over ? `<p class="hd-msg over" role="alert">At its supplier rate this hotel takes your trip <b>${money(im.overBy, cur)}</b> over your ${money(im.budget - im.reserve, cur)} trip allowance${im.reserve ? `, keeping ${money(im.reserve, cur)} for spending money` : ''}. We won’t raise your budget or spend that money for you, so this hotel can’t be added to this trip.</p>` : ''}
        <p class="hd-review-note">${SVG.lock}Flights and dates don’t change: ${esc(day(state.checkIn))} – ${esc(day(state.checkOut))}, ${plural(Number(state.city.nights) || 0, 'night', 'nights')}, ${esc(partyText(state.party))}. ${ok ? `Supplier rate, valid until ${esc(clock(o.expiresAt))}` : 'Price expired. Start a new search.'}</p>
        ${state.message ? `<p class="hd-msg" role="alert">${esc(state.message)}</p>` : ''}
        <div class="hd-review-actions"><button type="button" class="btn ghost" data-view="list">Keep current hotel</button>
          ${im.over ? `<a class="btn" href="${esc(S.resultsUrl({ ...state.search, budget: neededBudget(im) }))}">Search with a ${money(neededBudget(im), cur)} budget</a>`
            : ok ? `<button type="button" class="btn primary hd-confirm"${state.busy ? ' disabled' : ''}>${state.busy === 'apply' ? 'Updating your trip…' : 'Use this hotel'}</button>`
            : `<button type="button" class="btn primary" disabled data-expired="${esc(o.hotelId)}"${state.busy ? ' disabled' : ''}>Price expired</button>`}</div></section>`;
  }
  function compareView() {
    const cur = tripMoney(state.trip).cur, c = state.current;
    const picks = [c, ...state.options.filter(o => state.compare.has(o.hotelId))];
    const rows = [
      ['Stars', o => Number(o.stars) || 0, o => stars(o.stars) || '—', 'max'],
      ['Guest score', o => Number(o.guestRating) || 0, o => o.guestRating ? `${Number(o.guestRating).toFixed(1)} ${scoreWord(o.guestRating)}` : '—', 'max'],
      ['Distance from centre', o => Number.isFinite(Number(o.distanceKm)) ? Number(o.distanceKm) : null, o => Number.isFinite(Number(o.distanceKm)) ? Number(o.distanceKm).toFixed(1) + ' km' : '—', 'min'],
      ['Room', o => o.roomName || '', o => esc(o.roomName || '—')],
      ['Breakfast', o => o.breakfastIncluded ? 1 : 0, o => o.breakfastIncluded == null ? '—' : o.breakfastIncluded ? 'Included' : 'Not included'],
      ['Cancellation', o => o.refundable ? 1 : 0, o => o.refundable ? `Free${o.freeCancellationUntil ? ` until ${esc(day(o.freeCancellationUntil))}` : ''}` : esc(o.terms||'Cancellation terms unconfirmed')],
      ['Amenities', o => (o.amenities || []).slice().sort().join(), o => esc((o.amenities || []).filter(a => a !== 'breakfast' && a !== 'free-cancellation').map(a => AMENITY[a] || a).join(', ') || '—')],
      ['Total stay', o => Number(o.total), o => money(o.total, cur), 'min'],
      ['Paid at the hotel', o => Number(o.mandatoryFees) || 0, o => Number(o.mandatoryFees) > 0 ? money(o.mandatoryFees, cur) : 'No reported charges'],
      ['Difference', o => Number(o.total) - Number(c.total), o => o === c ? '—' : signed(o.total - c.total, cur)],
      ['New projected total', o => impact(o).next, o => money(impact(o).next, cur)],
      ['Left over', o => impact(o).left, o => impact(o).over ? `<span class="over">${money(impact(o).overBy, cur)} over budget</span>` : money(impact(o).left, cur), 'max'],
      ['Price', o => verified(o) ? 1 : 0, o => verified(o) ? `Supplier rate until ${esc(clock(o.expiresAt))}` : 'Expired']
    ];
    const row = ([label, key, show, best]) => {
      const vals = picks.map(key), differs = new Set(vals.map(String)).size > 1;
      const nums = vals.filter(v => typeof v === 'number' && v !== null);
      const target = best && differs && nums.length === vals.length ? (best === 'max' ? Math.max(...nums) : Math.min(...nums)) : null;
      return `<tr class="${differs ? 'differs' : ''}"><th scope="row">${label}${differs ? '<span class="sr-only"> (differs)</span>' : ''}</th>${picks.map((o, i) => `<td${target !== null && vals[i] === target ? ' class="best"' : ''}>${show(o)}${target !== null && vals[i] === target ? '<em>Best</em>' : ''}</td>`).join('')}</tr>`;
    };
    return `<button type="button" class="hd-backlink" data-view="list">${SVG.back}All hotels</button>
      <section class="hd-compare" aria-labelledby="hd-compare-title"><div class="hd-compare-head"><h3 id="hd-compare-title">Compare hotels</h3><p><i></i>Highlighted rows are where these hotels differ.</p></div>
      <div class="hd-compare-scroll" tabindex="0" aria-label="Comparison table, scrolls sideways"><table>
        <caption class="sr-only">Your current hotel compared with ${picks.length - 1} other ${picks.length > 2 ? 'hotels' : 'hotel'}. Rows marked “differs” are where they are not the same.</caption>
        <thead><tr><td></td>${picks.map((o, i) => `<th scope="col">${photoOrPlaceholder(o, 'hd-cthumb')}<small>${i ? esc(TIER_LABEL[o.tier] || '') : 'Current'}</small><span title="${esc(o.name)}">${esc(o.name)}</span>${i ? `<button type="button" class="hd-cremove" data-uncompare="${esc(o.hotelId)}" aria-label="Remove ${esc(o.name)} from the comparison">Remove</button>` : ''}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(row).join('')}
        <tr class="hd-crow-actions"><th scope="row"><span class="sr-only">Actions</span></th>${picks.map((o, i) => `<td>${i ? actionFor(o, true) : '<span class="hd-status">Current</span>'}</td>`).join('')}</tr></tbody></table></div></section>`;
  }
  function renderFoot() {
    const foot = $('.hd-foot', dialog);
    const n = state.compare.size;
    if (state.view !== 'list' || !n) { foot.hidden = true; foot.innerHTML = ''; return; }
    foot.hidden = false;
    foot.innerHTML = `<p><b>${n} of ${MAX_COMPARE}</b> selected to compare${n < 2 ? ' · pick one more' : ''}</p><button type="button" class="btn ghost" data-clear-compare>Clear</button><button type="button" class="btn primary" data-view="compare"${n < 1 ? ' disabled' : ''}>Compare${n ? ` ${n + 1} hotels` : ''}</button>`;
  }
  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const next = [state.current, ...state.options].map(o => Number(o?.expiresAt)).filter(t => t > Date.now()).sort((a, b) => a - b)[0];
    if (next) expiryTimer = setTimeout(() => { if (state && dialog.open) { render(); say('A hotel rate has expired. Start a new search.'); } }, Math.min(next - Date.now() + 50, 2 ** 31 - 1));
  }
  function setView(view, focusId, focusSel) {
    state.view = view;
    if (focusId !== undefined) state.focusId = focusId;
    if (view !== 'review') state.message = '';
    render();
    const body = $('.hd-body', dialog);
    body.scrollTop = 0;
    const target = $(focusSel || '.hd-backlink', body) || $('.hd-tier[aria-pressed="true"]', body) || body;
    if (target && !target.matches('button,a,input,[tabindex]')) target.setAttribute('tabindex', '-1');
    target?.focus?.();
  }
  async function apply(option=state.options.find(o=>o.hotelId===state.focusId)){
    const prior=state;
    if(!option||busy||!verified(option)||impact(option).over)return;
    try{
      state.busy='apply';render();
      await select(prior.trip,prior.index,option,()=>dialog.open&&state===prior);
      dialog.close();
      announcePage('Hotel changed to '+option.name+'. Trip total updated.');
      document.querySelector('#card-c'+prior.index+' .hotel-change')?.focus({preventScroll:true});
    }catch{
      if(state!==prior||!dialog.open)return;
      state.busy=null;state.message='Could not verify the change. Your previous selection is unchanged.';render();say(state.message);
    }
  }
  function announcePage(text) {
    const note = $('#portfolio-save-status');
    if (note) note.textContent = text;
  }

  // ---------- events ----------
  dialog.addEventListener('click', e => {
    if (!state) return;
    if (e.target === dialog || e.target.closest('.hd-close')) { dialog.close(); return; }
    const t = e.target.closest('button,[data-view]');
    if (!t || t.disabled) return;
    if (t.dataset.tier) { state.tier = t.dataset.tier; render(); $(`[data-tier="${state.tier}"]`, dialog).focus(); return; }
    if (t.dataset.details) { state.photo = Number(t.dataset.photo) || 0; setView('details', t.dataset.details); return; }
    if (t.dataset.photoStep) { const n = (state.options.find(x => x.hotelId === state.focusId) || state.current).photos?.length || 1; state.photo = (state.photo + Number(t.dataset.photoStep) + n) % n; render(); $(`[data-photo-step="${t.dataset.photoStep}"]`, dialog)?.focus(); return; }
    if (t.dataset.photoGo) { state.photo = Number(t.dataset.photoGo); render(); $(`[data-photo-go="${state.photo}"]`, dialog)?.focus(); return; }
    if (t.dataset.view) { setView(t.dataset.view, undefined, t.dataset.view === 'compare' ? '.hd-compare h3' : undefined); return; }

    if (t.dataset.review) { setView('review', t.dataset.review, '.hd-review .hd-confirm'); return; }
    if (t.dataset.uncompare) { state.compare.delete(t.dataset.uncompare); state.compare.size ? render() : setView('list'); return; }
    if ('clearCompare' in t.dataset) { state.compare.clear(); render(); return; }
    if (t.classList.contains('hd-confirm')) { apply(); return; }
    if (t.classList.contains('hd-restore')) apply(state.original);
  });
  dialog.addEventListener('change', e => {
    const box = e.target.closest('[data-compare]');
    if (!box || !state) return;
    if (box.checked && state.compare.size < MAX_COMPARE) state.compare.add(box.dataset.compare); else state.compare.delete(box.dataset.compare);
    render();
    say(`${state.compare.size} of ${MAX_COMPARE} hotels selected to compare.`);
    $(`[data-compare="${CSS.escape(box.dataset.compare)}"]`, dialog)?.focus();
  });
  dialog.addEventListener('keydown', e => {
    if (!state || state.view !== 'details') return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const b = $(`[data-photo-step="${e.key === 'ArrowRight' ? 1 : -1}"]`, dialog); if (b && !e.target.closest('input,select')) { e.preventDefault(); b.click(); } }
  });
  dialog.addEventListener('close', () => { clearTimeout(expiryTimer); const opener = state?.opener; state = null; if (opener?.isConnected) opener.focus(); });

  return compare; })();
  // GV-022: hotel choices come from a signed pool that lasts a few minutes. When it lapses,
  // the card says so instead of the buttons silently disappearing.
  const lapse=t=>t.view.cities.forEach(c=>{
    const foot=document.getElementById('card-'+c.id)?.querySelector('.s3-hotel-actions');
    if(foot)foot.replaceChildren(text('p','Hotel choices have expired. Search again to compare hotels.','s3-swap-gone'));
  });
  function buttons(){
    const t=get(),h=data(t);
    if(valid()&&h&&(t.verifiedUntil<=Date.now()||h.until<=Date.now()))return lapse(t);
    if(!valid()||!h||t.verifiedUntil<=Date.now()||h.until<=Date.now())return;
    t.view.cities.forEach((c,i)=>{
      const foot=document.getElementById('card-'+c.id)?.querySelector('.s3-hotel-actions');
      const list=h.rows[i];
      if(!foot||!list||list.length<2||foot.childElementCount)return;
      const index=current(t,h)[i],original=list[index],budget=t.tour.displayBudget;
      const options=list.map((stay,j)=>({stay,j,diff:(stay.amount-original.amount)/100}))
        .filter(x=>x.j!==index&&x.j!==0).sort((a,b)=>Math.abs(a.diff)-Math.abs(b.diff));
      function swap(o,label,kind){
        if(!o)return;
        const {stay,j,diff}=o;
        const over=budget.lineItems.exactTotal+diff>budget.usableTripBudget+0.00001;
        const item=btn('',()=>compare(t,h,i,j));item.className='s3-swap '+kind;
        const top=text('span',label,'s3-swap-main');
        top.append(text('b',(diff<0?'−':diff>0?'+':'')+S.exactMoney(Math.abs(diff),search.currency)));
        item.append(top,text('small',[stay.name,stay.room,over?'Over allowance':''].filter(Boolean).join(' · ')));
        item.disabled=over;foot.append(item);
      }
      const up=options.find(o=>o.diff>=0);
      swap(up,up?.stay.rating>original.rating && original.rating>0?'Upgrade · higher rating':'Similar hotel','up');
      swap(options.find(o=>o.diff<0),'Lower-price hotel','down');
      if(index)swap({stay:list[0],j:0,diff:(list[0].amount-original.amount)/100},'Back to original','back');
      const b=btn('',()=>compare(t,h,i));b.className='gv-change hotel-change';b.dataset.stop=i;
      b.append(text('span','Compare all hotels'),' ›');foot.append(b);
      setTimeout(()=>{if(foot.isConnected&&get()===t)lapse(t)},Math.max(0,Math.min(h.until,t.verifiedUntil)-Date.now()));
    });
  }
  const x=extra.explore;
  if(x?.ideas?.length){
    const gallery=text('section','','gv-gallery'), nav=text('div','','gv-switch'), main=$('#results');
    const results=text('div','','gv-ideas'), check=new Map(), maps=[];
    const show=on=>{
      gallery.hidden=!on; main.hidden=on;
      document.body.classList.toggle('gv-exploring',on);
      rec.setAttribute('aria-pressed',String(!on));more.setAttribute('aria-pressed',String(on));
      if(on){window.gvMeasure?.('explore_view');draw()}
      else window.dispatchEvent(new Event('resize'));
    };
    const rec=btn('Recommended',()=>show(false)), more=btn('Explore more destinations',()=>show(true));
    rec.setAttribute('aria-pressed','true');more.setAttribute('aria-pressed','false');
    nav.append(rec,more);gallery.hidden=true;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const flag = cc => /^[a-z]{2}$/i.test(cc || '') ? `<img class="xflag" src="./assets/flags/${String(cc).toLowerCase()}.svg" alt="" width="18" height="13" loading="lazy">` : '';
  const $$=(s,root)=>Array.from(root.querySelectorAll(s));
  // GV-022 helpers for the Explore cards and the price check.
  const ic = d => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>`;
  const XI = {
    moon: ic('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>'),
    cal: ic('<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'),
    bolt: ic('<path d="M13 3 5.5 13.5H12L11 21l7.5-10.5H12Z"/>'),
    x: ic('<path d="m6 6 12 12M18 6 6 18"/>'),
    home: ic('<path d="m4 11 8-6.5 8 6.5M6.5 9.5V19h11V9.5"/>'),
    pin: ic('<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>'),
    plane: ic('<path d="M10.5 13.6 4 16.2V14l6.5-4V5.2a1.5 1.5 0 0 1 3 0V10l6.5 4v2.2l-6.5-2.6v4.1l2 1.5V21L12 20l-3.5 1v-1.8l2-1.5Z"/>'),
    bed: ic('<path d="M3 18.5V6.5M3 14h18v4.5M21 14v-2.5A2.5 2.5 0 0 0 18.5 9H11v5"/><circle cx="7" cy="11" r="1.8"/>'),
    info: ic('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.6v.2"/>'),
    alert: ic('<path d="M12 4 2.8 19.5h18.4Z"/><path d="M12 10v4.2M12 16.8v.2"/>'),
    retry: ic('<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4"/>'),
    search: ic('<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>'),
    check: ic('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
    arrow: ic('<path d="M5 12h14M13 6l6 6-6 6"/>')
  };
  const cash = n => S.exactMoney(Math.round(Number(n) || 0), search.currency).replace(/\.00$/, '');
  const shortDay = iso => new Date(String(iso).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const day = iso => iso ? new Date(String(iso).slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  const span = idea => idea.dates?.length ? shortDay(idea.dates[0]) + ' – ' + shortDay(idea.dates[idea.dates.length - 1]) : '';
  const fit = n => `<span class="xfit ${n >= 0 ? 'is-under' : 'is-over'}" title="Compared with your trip allowance, after spending money is set aside">${n >= 0 ? XI.check : XI.alert}${esc(cash(Math.abs(n)))} ${n >= 0 ? 'under' : 'over'} budget</span>`;
  let geoPromise;
  const countries=new Map();
  function country(p){
    const region=p.SUBREGION==='Caribbean'||p.SUBREGION==='Central America'||p.CONTINENT==='South America'?'Latin America & Caribbean':p.CONTINENT;
    for(const key of [p.ADMIN,p.NAME,p.NAME_LONG,p.NAME_EN,p.FORMAL_EN])if(key) countries.set(key,{region,countryCode:p.ISO_A2_EH});
    return p.ISO_A2_EH;
  }
  const geo = () => geoPromise ||= fetch('./assets/map/countries.geo.json').then(r=>r.json()).then(d => (d?.features || []).map(f => {
    const g = f.geometry || {}, polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
    polys.forEach(p => p[0].forEach(([x, y]) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }));
    return { cc: String(country(f.properties) || '').toUpperCase(), polys, box: [x0, y0, x1, y1] };
  })).catch(() => []);
  // An equirectangular frame around some points, wide enough to show the coastline and the neighbours.
  function frame(pts, W, H, minSpan) {
    let ref = pts[0][1];
    const un = pts.map(([la, ln]) => { while (ln - ref > 180) ln -= 360; while (ln - ref < -180) ln += 360; ref = ln; return [la, ln]; });
    const las = un.map(p => p[0]), lns = un.map(p => p[1]);
    const lat0 = (Math.max(...las) + Math.min(...las)) / 2, k = Math.cos(lat0 * Math.PI / 180) || 1;
    let w = (Math.max(...lns) - Math.min(...lns)) * k, h = Math.max(...las) - Math.min(...las);
    w = Math.max(w * 1.5, minSpan); h = Math.max(h * 1.5, minSpan * H / W);
    if (w / h > W / H) h = w * H / W; else w = h * W / H;
    const cx = (Math.max(...lns) + Math.min(...lns)) / 2, cy = lat0;
    const proj = (la, ln) => [W / 2 + (ln - cx) * k * W / w, H / 2 - (la - cy) * H / h];
    const inv = (x, y) => [cy - (y - H / 2) * h / H, cx + (x - W / 2) * w / (k * W)];
    return { un, proj, inv, box: [cx - w / k / 2, cy - h / 2, cx + w / k / 2, cy + h / 2] };
  }
  function land(features, fr, pick) {
    const [x0, y0, x1, y1] = fr.box;
    return features.filter(f => f.box[0] < x1 && f.box[2] > x0 && f.box[1] < y1 && f.box[3] > y0 && (!pick || pick(f))).map(f => f.polys.map(poly => poly.map(ring => {
      let out = '', last = null;
      ring.forEach(([ln, la]) => { const [x, y] = fr.proj(la, ln); if (last && Math.abs(x - last[0]) + Math.abs(y - last[1]) < 0.9) return; out += (out ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); last = [x, y]; });
      return out + 'Z';
    }).join('')).join('')).join('');
  }
  // The trip's cities on a small map: land, the trip's countries a shade darker, the flight path and the stops.
  // GV-022: each leg bows to the left of its direction, so the way out and the way home never share a line.
  // The first leg carries a small plane, later legs a chevron; stops are numbered pins in travel order.
  const PLANE = 'M7 0 1 -1.3-1.6-6H-3.4L-2-1.3H-5.2L-6.6-3.2H-7.8L-7 0-7.8 3.2H-6.6L-5.2 1.3H-2L-3.4 6H-1.6L1 1.3Z';
  function routeMapSvg(item, features, W, H, full) {
    const stops = item.cities.map(c => [Number(c.lat), Number(c.lng)]);
    if (!stops.length || !stops.every(p => p.every(Number.isFinite))) return '';
    const o = item.origin || {}, home = [Number(o.lat), Number(o.lng)];
    const withHome = (full || stops.length === 1) && home.every(Number.isFinite);
    const base = withHome ? [home, ...stops] : stops, span = full ? 14 : stops.length > 1 ? 7 : 12;
    const bowOf = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, k = Math.min(len * .2, H * .2);
      return [(a[0] + b[0]) / 2 + dy / len * k, (a[1] + b[1]) / 2 - dx / len * k]; };
    // Frame once, find where each curve peaks, then frame again around the stops and the peaks so the drawing sits centred.
    const fr0 = frame(base, W, H, span), P0 = fr0.un.map(([la, ln]) => fr0.proj(la, ln)), seq0 = withHome ? [...P0, P0[0]] : P0;
    const peaks = seq0.slice(1).map((b, i) => { const a = seq0[i], c = bowOf(a, b); return fr0.inv((a[0] + 2 * c[0] + b[0]) / 4, (a[1] + 2 * c[1] + b[1]) / 4); });
    const fr = frame([...fr0.un, ...peaks], W, H, span);
    const ccs = new Set(item.cities.map(c => String(c.countryCode || '').toUpperCase()));
    const P = fr.un.slice(0, base.length).map(([la, ln]) => fr.proj(la, ln));
    const seq = withHome ? [...P, P[0]] : P, f = n => n.toFixed(1), s = full ? 1.35 : 1;
    let lines = '', marks = '';
    for (let i = 1; i < seq.length; i++) {
      const a = seq[i - 1], b = seq[i], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
      const c = bowOf(a, b);
      const back = withHome && i === seq.length - 1, d = `M${f(a[0])} ${f(a[1])}Q${f(c[0])} ${f(c[1])} ${f(b[0])} ${f(b[1])}`;
      lines += `<path class="xm-halo" d="${d}"/><path class="xm-path${back ? ' is-return' : ''}" d="${d}"/>`;
      if (len < 26 * s) continue;
      const m = [(a[0] + 2 * c[0] + b[0]) / 4, (a[1] + 2 * c[1] + b[1]) / 4], deg = Math.atan2(dy, dx) * 180 / Math.PI;
      marks += i === 1
        ? `<path class="xm-plane" transform="translate(${f(m[0])} ${f(m[1])}) rotate(${f(deg)}) scale(${s * .95})" d="${PLANE}"/>`
        : `<path class="xm-chev${back ? ' is-return' : ''}" transform="translate(${f(m[0])} ${f(m[1])}) rotate(${f(deg)}) scale(${s})" d="M-2.2-3 1.4 0-2.2 3"/>`;
    }
    const pins = P.map((p, i) => withHome && !i
      ? `<circle class="xm-home" cx="${f(p[0])}" cy="${f(p[1])}" r="${3.6 * s}"/>`
      : `<g class="xm-pin" transform="translate(${f(p[0])} ${f(p[1])}) scale(${s})"><circle r="6.4"/><text y="2.6">${withHome ? i : i + 1}</text></g>`).join('');
    const label = full ? P.map((p, i) => {
      const c = withHome && !i ? o : item.cities[withHome ? i - 1 : i], up = p[1] > H * .3;
      return `<text class="xm-label${withHome && !i ? ' is-home' : ''}" data-pin-y="${f(p[1])}" x="${f(p[0])}" y="${f(p[1] + (up ? -14 : 22))}">${esc(c.city || c.name)}</text>`;
    }).join('') : '';
    return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false"><path class="xm-land" d="${land(features, fr)}"/><path class="xm-trip" d="${land(features, fr, f => ccs.has(f.cc))}"/>${lines}${marks}${pins}${label}</svg>`;
  }
  // A city without a photo shows where it is: its country, its neighbours and a marker, never another city's photo.
  function placeSvg(c, features, W, H) {
    const la = Number(c.lat), ln = Number(c.lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return '';
    const fr = frame([[la, ln]], W, H, 22), cc = String(c.countryCode || '').toUpperCase(), [x, y] = fr.proj(la, ln);
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><path class="xm-land" d="${land(features, fr, f => f.cc !== cc)}"/><path class="xm-trip" d="${land(features, fr, f => f.cc === cc)}"/><circle class="xm-ring" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9"/><circle class="xm-stop" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5"/></svg>`;
  }
  function paintMaps(scope, entries) {
    geo().then(features => {
      if (!features.length) return;
      entries.forEach(item => {
        $$(`[data-xmap="${CSS.escape(item.id)}"]`, scope).forEach(el => { if (!el.firstChild) el.innerHTML = routeMapSvg(item, features, 104, 68); });
        $$(`[data-xroute="${CSS.escape(item.id)}"]`, scope).forEach(el => {
          if (!el.isConnected || el.firstChild) return;
          // Reframe the labels in SVG units on rotation and keep the close target clear.
          const draw = () => {
            const w = el.clientWidth;
            if (!w) return;
            el.innerHTML = routeMapSvg(item, features, w, Math.round(w * .35), true);
            const close = scope.querySelector('.gvx-close').getBoundingClientRect();
            const box = el.getBoundingClientRect();
            const labels = [...el.querySelectorAll('.xm-label')];
            const taken = [...el.querySelectorAll('.xm-home,.xm-pin circle')].map(pin => pin.getBoundingClientRect());
            taken.push(close);
            const overlaps = r => taken.some(b => r.right+5>b.left && r.left<b.right+5 &&
              r.top<b.bottom+4 && r.bottom+4>b.top);
            for (const label of labels) {
              const x = Number(label.getAttribute('x')), pinY = Number(label.dataset.pinY);
              const preferred = Number(label.getAttribute('y'));
              const width = Math.min(label.getComputedTextLength(), w - 12);
              if (width < label.getComputedTextLength()) {
                label.setAttribute('textLength',width);
                label.setAttribute('lengthAdjust','spacingAndGlyphs');
              }
              // Try both sides of a pin before moving away from the destination.
              const positions = [[x,preferred],[x,pinY+(preferred<pinY ? 22 : -14)],
                [x-width/2-16,pinY+4],[x+width/2+16,pinY+4],[x,17],[x,box.height-9]];
              let placed = false;
              for (const [cx,cy] of positions) {
                label.setAttribute('y',Math.max(16,Math.min(cy,box.height-8)));
                const right = label.getBoundingClientRect().top < close.bottom+6
                  ? close.left-box.left-8 : w-6;
                if (width>right-6) continue;
                label.setAttribute('x',Math.max(6+width/2,Math.min(cx,right-width/2)));
                const r=label.getBoundingClientRect();
                if (!overlaps(r)) { taken.push(r); placed=true; break; }
              }
              // A crowded route still has numbered pins and the complete heading below.
              if (!placed) label.remove();
            }
          };
          draw();
          if (window.ResizeObserver) {
            let width = el.clientWidth;
            const observer = new ResizeObserver(() => {
              if (el.clientWidth !== width) { width = el.clientWidth; draw(); }
            });
            observer.observe(el);
            scope.addEventListener('close', () => observer.disconnect(), {once:true});
          }
        });
        item.cities.forEach((c, k) => $$(`[data-xplace="${CSS.escape(item.id)}"][data-xcity="${k}"]`, scope).forEach(el => { if (!el.firstChild) el.innerHTML = placeSvg(c, features, 320, 200); }));
      });
    });
  }
  function photo(item) {
    const kind = item.cities.length > 1 ? plural(item.cities.length, 'city', 'cities') : 'Single city';
    const name = item.cities.map(x => x.name).join(' → ');
    const countries = [...new Map(item.cities.map(x => [x.country, x.countryCode])).entries()];
    return `<div class="xphoto${item.cities.length > 1 ? ' is-multi' : ''}"><div class="xpanes">${item.cities.map((c, k) => `<div class="xpane"><span class="xpane-place" data-xplace="${esc(item.id)}" data-xcity="${k}"></span><img alt="" hidden data-xphoto="${esc(item.id)}" data-xcity="${k}"><span class="xpane-name">${flag(c.countryCode)}${esc(c.name)}</span></div>`).join('')}</div>
      <span class="xkind">${kind}</span><span class="xmap" data-xmap="${esc(item.id)}"></span>
      <div class="xtitle"><h3 title="${esc(name)}">${item.cities.map(x => esc(x.name)).join(' <span aria-hidden="true">→</span> ')}</h3><span>${countries.map(([n, cc]) => flag(cc) + esc(n)).join(' · ')}</span></div></div>`;
  }
  function paintPhotos(scope, entries) {
    entries.forEach(item => {
      item.photos ||= {};
      item.cities.forEach((c, k) => {
        if (item.photos[k] === null) return;
        const put = p => {
          $$(`[data-xphoto="${CSS.escape(item.id)}"][data-xcity="${k}"]`, scope).forEach(img => {
            if (!p?.url) return;
            img.onload = () => { img.hidden = false; img.parentElement.classList.add('has-photo'); window.GlobevoyCityImages?.setCredit?.(img.parentElement, p); };
            img.onerror = () => { item.photos[k] = null; };
            img.src = p.url;
          });
        };
        if (item.photos[k]) { put(item.photos[k]); return; }
        const load=()=>Promise.resolve(window.GlobevoyCityImages?.photos?.(c.name, c.country)).then(p => { item.photos[k] = p?.[0] || null; put(item.photos[k]); }).catch(() => { item.photos[k] = null; });
        const img=scope.querySelector('[data-xphoto="'+CSS.escape(item.id)+'"][data-xcity="'+k+'"]');
        if (!img) return;
        if (!('IntersectionObserver' in window)) { load(); return; }
        const watch=new IntersectionObserver(entries=>{
          if(!entries.some(e=>e.isIntersecting))return;
          watch.disconnect();
          if(img.isConnected)load();
        },{rootMargin:'180px'});
        watch.observe(img.parentElement);
      });
    });
  }

    nav.className='gv-tabs gv-switch';rec.className=more.className='gv-tab';
    const ICON={
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z"/></svg>',
    compass: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/></svg>',

    };
    rec.innerHTML=ICON.star+'<span>Recommended<span class="gv-long"> for you</span></span>';
    more.innerHTML=ICON.compass+'<span>Explore more<span class="gv-long"> destinations</span></span>';
    rec.append(text('span',String(all().length),'gv-count'));
    more.append(text('span',String(x.ideas.length),'gv-count'));
    nav.onkeydown=e=>{
      if(['ArrowRight','ArrowLeft','Home','End'].includes(e.key)){
        e.preventDefault();
        const b=e.key==='Home'?rec:e.key==='End'?more:document.activeElement===rec?more:rec;
        b.focus();b.click();
      }
    };
    results.className='explore-list'; gallery.className='explore-section';
    const tools=text('div','','explore-tools'),line=text('div','','xtools-row'),count=text('span','','xcountline');
    const sort=text('select','');sort.setAttribute('aria-label','Sort by');
    ['Recommended','Lowest price','Most nights'].forEach((s,i)=>sort.add(new Option(s,i)));
    let offset=0,kind='Any trip',region='All destinations';
    const reset=()=>{offset=0;window.gvMeasure?.('explore_filter');draw()};
    sort.onchange=reset;
    const label=text('label','Sort by ','xsort');label.append(sort);
    const shuffle=btn('Shuffle',()=>{offset++;window.gvMeasure?.('explore_shuffle');draw()});shuffle.className='xchip xshuffle';
    line.append(label,count,shuffle);tools.append(line);
    function chips(name,items,initial,change){
      const group=text('div','','xchips');group.role='group';group.setAttribute('aria-label',name);
      for(const item of items){
        const b=btn(item,()=>{for(const node of group.children)node.setAttribute('aria-pressed',String(node===b));change(item);reset()});
        b.className='xchip';b.setAttribute('aria-pressed',String(initial===item));group.append(b);
      }
      tools.append(group);
    }
    chips('Trip type',['Multi-city','Single-city','Any trip'],kind,v=>kind=v);
    const head=text('div','','explore-head');
    head.append(text('h2','Explore more destinations'),text('p','Estimated prices for your party. Tap Check live price to confirm today’s flight and hotel prices.'));
    gallery.append(head,tools,results);main.before(nav,gallery);
    const entries=x.ideas.map(i=>({...i,id:String(i.key),cities:i.stops.map(c=>({...c,name:c.city})),nights:i.stops.reduce((n,c)=>n+c.nights,0)}));
    geo().then(()=>{
      const regions=new Set();
      for(const item of entries) for(const c of item.cities){
        Object.assign(c,countries.get(c.country));
        if(c.region)regions.add(c.region);
        if(c.country==='Canada')regions.add('Canada');
      }
      if(regions.size)chips('Region',['All destinations',...Array.from(regions).sort()],region,v=>region=v);
      if(!gallery.hidden)draw();
    });
    const pending=new Map();
    const messages={
      budget:'This trip no longer fits your budget with spending money set aside. Try another route or adjust your budget.',
      schedule:'We couldn’t confirm a workable flight and hotel schedule for these dates.',
      hotel:'We couldn’t confirm a room rate for every stay. Try another trip.',
      flight:'We couldn’t confirm fares for every flight. Try another route.',
      timeout:'The price check took too long. Your itinerary is still here.',
      capacity:'We reached the limit for this price check. Your itinerary is still here.',
      expired:'This search has expired. Start a new search for current prices.',
      changed:'This exact route and dates are no longer in the current selection. Try a new search.',
      invalid:'This search could not be authenticated. Start a new search.',
      service:'The pricing service is temporarily unavailable. You can still review your trip.',
      unconfirmed:'We couldn’t confirm the full price. Only the estimate is shown.'
    };
    function requestPrice(idea){
      if(pending.has(idea.key))return pending.get(idea.key);
      const start=performance.now(),multi=idea.stops.length>1;
      const request=signed('explore-selection',{token:x.token,key:idea.key}).then(q=>{
        if(!valid()||q.proof.expiresAt<=Date.now())throw Error('expired');
        check.set(idea.key,q);
        window.gvMeasure?.('explore_success',multi,'priced',performance.now()-start);
        return q;
      }).catch(err=>{
        const reason=err.name==='TimeoutError'?'timeout':Object.hasOwn(messages,err.message)?err.message:'service';
        window.gvMeasure?.('explore_failure',multi,reason,performance.now()-start);
        return {reason};
      }).finally(()=>pending.delete(idea.key));
      pending.set(idea.key,request);
      return request;
    }
    // GV-022: the price check reads as a card, not a wall of text: route map, the estimate, the live check, then the route itself.
    const TITLES={budget:'Over your budget at today’s prices',schedule:'No workable schedule for these dates',hotel:'Hotel rates couldn’t be confirmed',
      flight:'Flight fares couldn’t be confirmed',timeout:'The price check took too long',capacity:'Price checks are busy right now',
      expired:'This search has expired',changed:'This trip is no longer available',invalid:'This search needs refreshing',
      service:'Live prices are unavailable right now',unconfirmed:'The full price couldn’t be confirmed'};
    // Partner searches for this itinerary, on links the visitor chooses to follow. Dates come
    // from the checked trip when there is one, so check-in follows the real arrival day.
    function partnerSearches(idea, tour, lead) {
      const box = text('div', ''), wl = window.GlobeVoyWhiteLabel, party = (tour || get().tour).passengerPricing;
      wl?.alternatives(box, { lead, currency: idea.currency || search.currency, party: party?.adults ? party : search,
        legs: tour ? (tour.backendLegs?.length ? tour.backendLegs : tour.legs) : wl.ideaLegs(idea),
        stays: tour ? wl.tourStays(tour, { cities: idea.stops }) : wl.ideaStays(idea) });
      return box;
    }
    function itinerary(idea){
      const modal=text('dialog','','gv-itinerary gvx');
      modal.setAttribute('aria-labelledby','gvx-title');
      const route=[idea.origin,...idea.stops,idea.origin];
      const name=c=>c.city||c.code, code=c=>c.countryCode||countries.get(c.country)?.countryCode;
      const nations=new Set(idea.stops.map(s=>s.country)).size;
      modal.innerHTML=`<div class="gvx-map" data-xroute="${esc(idea.id)}"></div>
        <button type="button" class="gvx-close" aria-label="Close">${XI.x}</button>
        <div class="gvx-body">
          <p class="gvx-eyebrow">${XI.home}Round trip from ${esc(name(idea.origin))}</p>
          <h2 id="gvx-title">${idea.stops.map(s=>`<span>${flag(code(s))}${esc(s.city)}</span>`).join('<i aria-hidden="true">→</i>')}</h2>
          <p class="gvx-chips"><span>${XI.pin}${plural(idea.stops.length,'city','cities')} · ${plural(nations,'country','countries')}</span><span>${XI.moon}${plural(idea.nights,'night','nights')}</span><span>${XI.cal}${esc(span(idea))}</span></p>
          <section class="gvx-price" role="status" aria-live="polite"></section>
          <div class="gvx-alt"></div>
          <h3 class="gvx-sub">Your route</h3>
          <ol class="gvx-steps"></ol>
          <p class="gvx-note">${XI.info}<span>Prices and availability can change. Nothing is held or booked.</span></p>
        </div>
        <footer class="gvx-foot"></footer>`;
      const panel=modal.querySelector('.gvx-price'),foot=modal.querySelector('.gvx-foot'),steps=modal.querySelector('.gvx-steps'),alt=modal.querySelector('.gvx-alt');
      const legs=[],stays=[];
      const row=(cls,icon,title,sub,amount)=>{
        const li=document.createElement('li');li.className='gvx-step '+cls;
        li.innerHTML=`<span class="gvx-ico">${icon}</span><div class="gvx-what"><b>${title}</b><small>${sub}</small></div><em class="gvx-amt">${amount}</em>`;
        steps.append(li);return li;
      };
      for(let i=1;i<route.length;i++){
        const a=route[i-1],c=route[i];
        legs.push(row('is-flight',XI.plane,esc(name(a))+' → '+esc(name(c)),esc(day(idea.dates[i-1]))+' · '+esc([a.code,c.code].filter(Boolean).join(' → ')),''));
        if(c.nights)stays.push(row('is-stay',XI.bed,plural(c.nights,'night','nights')+' in '+esc(c.city),
          esc(c.from?day(c.from)+' – '+day(c.to):'Arrival pending')+' · <span class="gvx-hotel">Hotel to be confirmed</span>',
          c.stay?'<span>est.</span> '+esc(cash(c.stay)):''));
      }
      const estimate=`<div class="gvx-est"><small>Estimated total</small><strong>${esc(cash(idea.estimate))}</strong></div>`;
      const close=btn('Close',()=>modal.close());close.className='gvx-btn is-ghost';
      modal.querySelector('.gvx-close').onclick=()=>modal.close();
      modal.addEventListener('click',e=>{if(e.target===modal)modal.close()});
      let timer;
      const reset=()=>{
        alt.replaceChildren();
        stays.forEach(li=>{li.querySelector('.gvx-hotel').textContent='Hotel to be confirmed';li.classList.remove('is-checked')});
        legs.forEach(li=>{li.querySelector('.gvx-amt').textContent='';li.classList.remove('is-checked')});
      };
      function failed(reason){
        reset();
        panel.className='gvx-price is-error';
        panel.innerHTML=`<div class="gvx-alert">${XI.alert}<div><b>${esc(TITLES[reason]||TITLES.service)}</b><p>${esc(messages[reason]||messages.service)}</p></div></div>${estimate.replace('Estimated total','Estimated total, not confirmed')}`;
        const acts=[close];
        if(['service','timeout','capacity'].includes(reason)&&x.until>Date.now()){const r=btn('',load);r.className='gvx-btn';r.innerHTML=XI.retry+'<span>Try the price check again</span>';acts.push(r)}
        if(['expired','invalid','changed','budget'].includes(reason)){const l=text('a','','gvx-btn');l.href='./index.html';l.innerHTML=XI.search+'<span>Adjust search</span>';acts.push(l)}
        if(!['expired','invalid'].includes(reason)&&x.until>Date.now()&&valid())
          alt.append(partnerSearches(idea,null,'You can still explore flights and hotels for this itinerary.'));
        foot.replaceChildren(...acts);
      }
      const invalidate=()=>failed('expired');
      function display(q){
        if(!modal.open)return;
        if(!valid())return invalidate();
        if(q.reason)return failed(q.reason);
        if(q.proof.expiresAt<=Date.now())return invalidate();
        const b=q.proof.quote.displayBudget,li=b.lineItems||{},total=li.exactTotal??b.tripEstimate,delta=total-idea.estimate;
        const fl=(li.flights||[]).reduce((s,v)=>s+Number(v||0),0),st=(li.stays||[]).reduce((s,v)=>s+Number(v?.room||0)+Number(v?.mandatoryFees||0),0);
        const near=Math.abs(delta)<1?'Same as the estimate':cash(Math.abs(delta))+(delta>0?' above':' below')+' the estimate';
        panel.className='gvx-price is-ok';
        panel.innerHTML=`<p class="gvx-okline">${XI.check}<span>Live price checked at ${esc(new Date().toLocaleTimeString('en-CA',{hour:'numeric',minute:'2-digit'}))}</span></p>
          <div class="gvx-total"><div><small>Checked trip total</small><strong>${esc(S.exactMoney(total,search.currency))}</strong><span class="gvx-delta${delta>0?' is-up':''}">${esc(near)}</span></div>${fit(b.amountLeft,true)}</div>
          ${fl&&st?`<dl class="gvx-split"><div><dt>${XI.plane}Flights</dt><dd>${esc(cash(fl))}</dd></div><div><dt>${XI.bed}Hotels</dt><dd>${esc(cash(st))}</dd></div></dl>`:''}
          <p class="gvx-msg">Some flight taxes may be additional. Review the full breakdown before booking.</p>`;
        legs.forEach((el,i)=>{const v=li.flights?.[i];if(v!=null){el.querySelector('.gvx-amt').textContent=cash(v);el.classList.add('is-checked')}});
        stays.forEach((el,i)=>{
          const h=q.proof.quote.cities[i]?.hotel,v=li.stays?.[i];
          if(h?.name)el.querySelector('.gvx-hotel').textContent=h.name;
          if(v)el.querySelector('.gvx-amt').textContent=cash(Number(v.room||0)+Number(v.mandatoryFees||0));
          el.classList.add('is-checked');
        });
        alt.replaceChildren();
        if(window.GlobeVoyWhiteLabel){
          const more=text('details','','gvx-more');
          more.append(text('summary','Compare other flights and hotels'));
          more.addEventListener('toggle',()=>more.append(partnerSearches(idea,q.tour,'Partner prices may differ from the checked price above.')),{once:true});
          alt.append(more);
        }
        const go=btn('',()=>{
          if(!valid()||q.proof.expiresAt<=Date.now())return invalidate();
          window.gvMeasure?.('explore_itinerary',idea.stops.length>1);
          location.assign(S.tripDetailsUrl(q.tour,search));
        });
        go.className='gvx-btn is-primary';go.innerHTML='<span>Continue to trip details</span>'+XI.arrow;
        foot.replaceChildren(close,go);
        clearTimeout(timer);timer=setTimeout(invalidate,q.proof.expiresAt-Date.now()+1);
      }
      function load(){
        const q=check.get(idea.key);
        if(q?.proof.expiresAt>Date.now())return display(q);
        if(x.until<=Date.now()||!valid())return display({reason:'expired'});
        reset();
        panel.className='gvx-price is-busy';
        panel.innerHTML=`${estimate}<div class="gvx-live"><small>Live price</small><span><i class="gvx-spin" aria-hidden="true"></i>Checking…</span></div>
          <div class="gvx-bar" aria-hidden="true"><i></i></div>
          <p class="gvx-msg">Checking today’s flight fares and hotel rates for these dates.</p>`;
        const wait=btn('',()=>{});wait.className='gvx-btn is-primary';wait.disabled=true;wait.innerHTML='<i class="gvx-spin" aria-hidden="true"></i><span>Checking price…</span>';
        foot.replaceChildren(close,wait);
        requestPrice(idea).then(display);
      }
      document.body.append(modal);
      modal.onclose=()=>{clearTimeout(timer);modal.remove()};
      modal.showModal();
      paintMaps(modal,[idea]);
      window.gvMeasure?.('explore_open',idea.stops.length>1);
      load();
    }
    function draw(){
      results.replaceChildren();
      let prefs={};
      try {prefs=JSON.parse(sessionStorage.getItem('globevoy.explore.preferences:'+S.viewer()))||{}}catch(_){}
      const score=i=>i.interests.filter(v=>prefs.experiences?.includes(v)).length;
      const list=entries.filter(i=>(kind==='Any trip'||(i.stops.length>1)===(kind==='Multi-city')) &&
        (region==='All destinations'||i.cities.some(c=>c.region===region||c.country===region)));
      list.sort((a,b)=>sort.selectedIndex===1?a.estimate-b.estimate:sort.selectedIndex===2?b.nights-a.nights:
        Number(b.stops.length>1)-Number(a.stops.length>1)||score(b)-score(a));
      count.textContent=plural(list.length,'trip idea','trip ideas');shuffle.disabled=list.length<2;
      const budget=get().tour.displayBudget.usableTripBudget;
      for(let n=0;n<list.length;n++){
        const idea=list[(n+offset)%list.length],remaining=budget-idea.estimate;
        const card=text('article','','xcard');card.innerHTML=photo(idea);
        const body=text('div','','xbody');
        body.innerHTML=`<p class="xfacts"><span>${XI.moon}${plural(idea.nights,'night','nights')}</span><span>${XI.cal}${esc(span(idea))}</span></p>
          <div class="xprice2"><div><small>Estimated total</small><strong>${esc(cash(idea.estimate))}</strong></div>${fit(remaining)}</div>
          <div class="xactions"></div>`;
        const view=btn('',()=>itinerary(idea));view.className='btn xcheck';
        view.innerHTML=XI.bolt+'<span>Check live price</span>';
        view.setAttribute('aria-label','Check live price for '+idea.stops.map(s=>s.city).join(' and '));
        body.querySelector('.xactions').append(view);
        card.append(body);results.append(card);
      }
      paintMaps(results,list);paintPhotos(results,list);
      if(!results.children.length)results.append(text('p','No matching routes in this search.'));
    }
    document.addEventListener('globevoy:preferences-changed',()=>{if(!gallery.hidden)draw()});
  }
  return {buttons};
};
