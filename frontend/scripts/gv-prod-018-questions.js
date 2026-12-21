// Optional questions and cinematic map. Preferences are local to the tab.
(function () {
  'use strict';
  const S = window.GlobevoyTripSearch;
  const loading = document.getElementById('loading');
  if (!S || !loading) return;
  const q = new URLSearchParams(location.search);
  if (q.has('snapshot') || q.get('saved') === 'true' || !q.get('budget')) return;

  const KEY = 'globevoy.explore.preferences:' + S.viewer();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const search = S.readSearch();
  const FIELDS = ['companions', 'experience', 'priority', 'tripStyle', 'passport'];
  const read = () => { let raw = {}; try { raw = JSON.parse(sessionStorage.getItem(KEY) || 'null') || {}; } catch (_) {} const out = Object.fromEntries(FIELDS.filter(k => typeof raw[k] === 'string').map(k => [k, raw[k]])); if (Array.isArray(raw.experiences)) out.experiences = raw.experiences.filter(x => typeof x === 'string').slice(0, 6); return out; };
  // quiet: the passport country is kept for the traveller only and never re-sorts Explore.
  const write = (p, quiet) => { try { sessionStorage.setItem(KEY, JSON.stringify({ ...p, updatedAt: Date.now() })); } catch (_) {} if (!quiet) document.dispatchEvent(new CustomEvent('globevoy:preferences-changed')); };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NS = 'http://www.w3.org/2000/svg';
  document.body.classList.add('gq-on');


  // ---------- loading backdrop: a faint dotted world map with real routes from the traveller's origin ----------
  // Same projection as assets/images/world-dots-gvfe002.svg: equirectangular, lon -130..150, lat 72..-50, 600x260.
  const P = (lon, lat) => [(lon + 130) / 280 * 600, (72 - lat) / 122 * 260];
  const ORIGINS = { YYZ: [-79.38, 43.65], YTO: [-79.38, 43.65], YUL: [-73.57, 45.5], YVR: [-123.12, 49.28], YYC: [-114.07, 51.05], YOW: [-75.7, 45.42], YEG: [-113.49, 53.55], YWG: [-97.14, 49.9], YHZ: [-63.58, 44.65], YQB: [-71.21, 46.81], JFK: [-73.94, 40.67], NYC: [-73.94, 40.67], ORD: [-87.63, 41.88], CHI: [-87.63, 41.88], LHR: [-0.13, 51.51], LON: [-0.13, 51.51] };
  const PLACES = [[-9.14, 38.72], [2.35, 48.86], [12.5, 41.9], [-21.94, 64.15], [-99.13, 19.43], [-86.85, 21.16], [-74.07, 4.71], [-43.2, -22.9], [-8, 31.63], [18.42, -33.92], [55.27, 25.2], [139.69, 35.69], [100.5, 13.76], [-66.1, 18.47], [-0.13, 51.51], [-123.12, 49.28]];
  const code = (search.origin.match(/\(([A-Z]{3})\)/) || [])[1];
  const svg = loading.querySelector('.loading-globe');
  if (svg && ORIGINS[code]) {
    const [ox, oy] = P(...ORIGINS[code]);
    const map = document.createElementNS(NS, 'image');
    map.setAttribute('href', './assets/images/world-dots-gvfe002.svg');
    map.setAttribute('width', '600'); map.setAttribute('height', '260');
    map.setAttribute('class', 'loading-world');
    (svg.querySelector('defs') || svg.firstElementChild).after(map);
    const targets = PLACES.map(p => P(...p)).filter(([x, y]) => Math.hypot(x - ox, y - oy) > 40).slice(0, 12);
    const arc = ([x, y], i) => { const mx = (ox + x) / 2, my = Math.min(oy, y) - 28 - Math.hypot(x - ox, y - oy) * 0.18 - (i % 3) * 6; return `M${ox.toFixed(1)} ${oy.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`; };
    // The production arcs are drawn by results.js just before this; redraw them on the real map positions.
    const draw = () => {
      const arcs = loading.querySelector('.loading-arcs'), dots = loading.querySelector('.loading-dots');
      if (!arcs || !dots) return;
      arcs.innerHTML = targets.map((t, i) => `<path class="arc" style="--i:${i}" d="${arc(t, i)}" pathLength="1"/>`).join('');
      dots.innerHTML = targets.map(([x, y], i) => `<circle class="dot" style="--i:${i}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3"/>`).join('');
      loading.querySelectorAll('.loading-origin,.loading-origin-ring').forEach(c => { c.setAttribute('cx', ox.toFixed(1)); c.setAttribute('cy', oy.toFixed(1)); c.style.transformOrigin = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`; });
    };
    draw();
    requestAnimationFrame(draw);
    svg.classList.add('has-world');
    if (!reduce.matches) {
      const far = targets.reduce((a, b) => (Math.hypot(b[0] - ox, b[1] - oy) > Math.hypot(a[0] - ox, a[1] - oy) ? b : a));
      addPlane(arc(far, 0));
    }
  } else if (svg && !reduce.matches) addPlane('M110 185 Q260 40 410 64 Q500 50 560 98');
  function addPlane(path) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'loading-plane');
    g.innerHTML = `<path d="${path}" fill="none" class="loading-trail" pathLength="1"/>` +
      '<g class="loading-jet"><circle r="12" class="loading-jet-halo"/><path d="m-9-1 6 1.7 5-6.8 1.7.9-2.6 7.7 4.3 2.6-.9 1.7-6-1.7-3.4 3.4-1.7-.9 1.7-4.3Z" transform="rotate(45)" class="loading-jet-body"/>' +
      `<animateMotion dur="6.5s" repeatCount="indefinite" rotate="auto" keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines=".45 0 .25 1" path="${path}"/></g>`;
    svg.appendChild(g);
  }

  // ---------- questions: at most four, one at a time, every one optional ----------
  const I = {
    partner: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>',
    friends: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M14 14.5a4.5 4.5 0 0 1 6.5 4"/>',
    family: '<circle cx="8" cy="6.5" r="2.5"/><circle cx="16" cy="6.5" r="2.5"/><circle cx="12" cy="13" r="2"/><path d="M4 20v-4a4 4 0 0 1 8 0M12 20v-2a4 4 0 0 1 8-2v4M10 20v-1.5a2 2 0 0 1 4 0V20"/>',
    colleagues: '<rect x="3.5" y="7.5" width="17" height="12" rx="2"/><path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3.5 13h17"/>',
    nature: '<path d="M12 21v-6M7 15h10l-5-11Z"/><path d="M17 21v-3M15 18h4l-2-5"/>',
    shopping: '<path d="M5 8h14l-1 12H6Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
    beach: '<path d="M4 19h16M7 19l5-11M12 8a7 7 0 0 1 8 3H4a7 7 0 0 1 8-3Z"/><path d="M16 19c.5-1.5 2-2 3-1.5"/>',
    adventure: '<path d="m3 19 6-10 4 6 2-3 6 7Z"/><path d="m8 11 1.5 1.5L11 11"/>',
    culture: '<path d="M4 20h16M5 9h14M12 4l8 5H4ZM7 9v9M12 9v9M17 9v9"/>',
    food: '<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 1.5-3 4-3 7h3v11"/>',
    mix: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/>',
    save: '<circle cx="12" cy="12" r="8.5"/><path d="M14.5 9.2c-.5-.9-1.5-1.4-2.6-1.4-1.6 0-2.7.9-2.7 2.1 0 2.8 5.6 1.6 5.6 4.3 0 1.3-1.2 2.2-2.9 2.2-1.2 0-2.3-.6-2.8-1.6M12 6.2v1.6M12 16.4V18"/>',
    hotels: '<path d="M3 19V8M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-7v6"/><path d="m16 3 .9 1.8 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3Z"/>',
    more: '<circle cx="6" cy="17" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="17" cy="18" r="1.6"/><path d="M7.5 15.5 16.5 8.5M8 17.5h7.4"/>',
    flights: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M9.5 3h5"/>',
    balanced: '<path d="M12 4v16M7 20h10M4 8h16M6 8l-2.5 6a3 3 0 0 0 5 0ZM18 8l-2.5 6a3 3 0 0 0 5 0Z"/>',
    one: '<path d="M12 21s-6-5.4-6-11a6 6 0 0 1 12 0c0 5.6-6 11-6 11Z"/><circle cx="12" cy="10" r="2.2"/>',
    multi: '<circle cx="5.5" cy="18" r="2"/><circle cx="18.5" cy="6" r="2"/><path d="M7.5 18H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h7.5"/>',
    either: '<path d="M4 7h11l-3-3M20 17H9l3 3"/><path d="M15 7l5 0M4 17h5"/>'
  };
  const icon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[k] || ''}</svg>`;
  const known = read();
  if (known.passport && !/^[A-Z]{2}$/.test(known.passport)) delete known.passport;
  const ALL = [
    { id: 'companions', title: 'Who are you travelling with?', skip: () => search.children > 0 || search.adults === 1 || known.companions,
      options: [['partner', 'My partner'], ['friends', 'Friends'], ['family', 'Family'], ['colleagues', 'Colleagues']] },
    { id: 'experience', multi: true, title: 'What would you love to experience?', note: 'Choose any that apply. Your answers reorder Explore more destinations.', skip: () => known.experience || known.experiences?.length || search.themes?.length,
      options: [['adventure', 'Adventure'], ['nature', 'Nature and landscapes'], ['beach', 'Beaches and relaxation'], ['culture', 'Culture and history'], ['food', 'Food and local life'], ['shopping', 'Shopping and city life']] },
    { id: 'tripStyle', title: 'How would you prefer to travel?', skip: () => known.tripStyle,
      options: [['one', 'One destination'], ['multi', 'Multiple destinations'], ['either', 'Open to either']] },
    { id: 'passport', country: true, title: 'Which country issued your passport?', note: 'Optional. Kept only in this browser session. It doesn’t change your trips or prices.', skip: () => known.passport }
  ];
  const progressKey=KEY+'.assistant';
  const state=()=>{try{return JSON.parse(sessionStorage.getItem(progressKey))||{}}catch{return {}}};
  const remember=data=>{try{sessionStorage.setItem(progressKey,JSON.stringify(data))}catch{}};
  window.addEventListener('gv-logout',()=>{try{sessionStorage.removeItem(progressKey);sessionStorage.removeItem(KEY)}catch{}});
  const previous=state(), skipped=new Set(previous.skipped||[]);
  let QUESTIONS=ALL.filter(x=>!skipped.has(x.id)&&(!x.skip()||previous.draft===x.id));
  if(previous.closed)QUESTIONS=[];
  const editable = () => ALL.filter(x => x.id === 'companions' ? !(search.children > 0 || search.adults === 1) : true);

  const panel = document.createElement('section');
  panel.className = 'gq';
  panel.id = 'gq-panel';
  panel.setAttribute('aria-labelledby', 'gq-title');
  panel.hidden = true;
  // Its own layer above the loading screen, outside that screen's live region, so answers are not re-announced.
  document.body.appendChild(panel);
  let step = Math.max(0,QUESTIONS.findIndex(q=>q.id===previous.draft)), advanceTimer = null, docked = false, done = !QUESTIONS.length;

  function body(x, chosen) {
    if (x.country) return countryField(chosen);
    if (x.multi) { const on = known.experiences || (known.experience && known.experience !== 'mix' ? [known.experience] : []);
      return `<div class="gq-cards" role="group" aria-labelledby="gq-title">${x.options.map(([v, l]) => `<button type="button" class="gq-card" data-v="${v}" aria-pressed="${on.includes(v)}"><span class="gq-icon">${icon(v)}</span><span class="gq-label">${esc(l)}</span><span class="gq-tick" aria-hidden="true"></span></button>`).join('')}</div>`; }
    return `<div class="gq-cards" role="radiogroup" aria-labelledby="gq-title">${x.options.map(([v, l], i) => `<button type="button" role="radio" class="gq-card" data-v="${v}" aria-checked="${chosen === v}" tabindex="${(chosen ? chosen === v : i === 0) ? 0 : -1}"><span class="gq-icon">${icon(v)}</span><span class="gq-label">${esc(l)}</span><span class="gq-tick" aria-hidden="true"></span></button>`).join('')}</div>`;
  }
  function render(focusFirst) {
    const userMoving=panel.contains(document.activeElement);
    const x = QUESTIONS[step], chosen = known[x.id];remember({...state(),draft:x.id,skipped:[...skipped]});
    panel.innerHTML = `<div class="gq-top"><p class="gq-kicker">${docked ? 'Your preferences' : 'While we search'} · optional</p>
        <ol class="gq-dots" aria-label="Question ${step + 1} of ${QUESTIONS.length}">${QUESTIONS.map((_, i) => `<li class="${i < step ? 'is-done' : i === step ? 'is-on' : ''}"></li>`).join('')}</ol>
        ${docked ? '<button type="button" class="gq-close" aria-label="Close the questions">×</button>' : ''}</div>
      <h2 id="gq-title">${esc(x.title)}</h2>${x.note ? `<p class="gq-note">${esc(x.note)}</p>` : ''}
      ${body(x, chosen)}
      <div class="gq-actions"><button type="button" class="gq-back"${step === 0 ? ' hidden' : ''}>Back</button><span></span><button type="button" class="gq-skipall">Skip all</button><button type="button" class="gq-skip">${nextLabel(x, chosen)}</button></div>
      <p class="sr-only" role="status" aria-live="polite"></p>`;
    position();
    if (docked) decorate();
    if (x.country) syncCountry();
    // A phone keyboard would cover the card, so touch users get the list button rather than the text field.
    if (focusFirst && (panel.contains(document.activeElement)||userMoving)) (panel.querySelector('.gq-card[tabindex="0"]') || panel.querySelector('.gq-card') || panel.querySelector(coarse.matches ? '.gq-ctoggle' : '#gq-passport'))?.focus();
  }
  function nextLabel(x, chosen) {
    if (x.multi) return 'Next';
    if (x.country && chosen) return step + 1 < QUESTIONS.length ? 'Next' : 'Done';
    return 'Skip';
  }

  // ---------- passport country: a searchable list with flags, every choice optional and clearable ----------
  const coarse = matchMedia('(pointer: coarse)');
  // Places that issue no passport of their own are left out.
  const NO_PASSPORT = new Set(['AQ', 'BV', 'HM', 'UM', 'KX', 'TF', 'GS', 'IO']);
  const ALIAS = { US: 'usa america united states of america', GB: 'uk britain great britain england scotland wales northern ireland', AE: 'uae emirates', KR: 'korea republic of korea', KP: 'korea dprk',
    CZ: 'czechia', CI: 'cote divoire', TR: 'turkiye', NL: 'holland', MM: 'burma', CV: 'cabo verde', SZ: 'eswatini', MK: 'north macedonia', VA: 'holy see', CD: 'drc congo kinshasa', CG: 'congo brazzaville', TW: 'republic of china', CN: 'prc', RU: 'russian federation' };
  const fold = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/gi, '').toLowerCase();
  const GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.6 5.4 3.6 8.5s-1.1 5.9-3.6 8.5c-2.5-2.6-3.6-5.4-3.6-8.5S9.5 6.1 12 3.5Z"/></svg>';
  const flagImg = c => `<img src="./assets/flags/${c.code.toLowerCase()}.svg" alt="" width="22" height="16" loading="lazy" decoding="async">`;
  let COUNTRIES = null, countryLoad = null, matches = [], active = -1;
  function loadCountries() {
    countryLoad = countryLoad || fetch('./assets/data/countries.json', { cache: 'force-cache' })
      .then(r => { if (!r.ok) throw Error('Country list unavailable'); return r.json(); })
      .then(list => { COUNTRIES = list.filter(c => /^[A-Z]{2}$/.test(c?.code) && typeof c.name === 'string' && !NO_PASSPORT.has(c.code))
        .map(c => ({ code: c.code, name: c.name, key: fold(c.name + ' ' + (ALIAS[c.code] || '')) })); return COUNTRIES; })
      .catch(e => { countryLoad = null; throw e; });
    return countryLoad;
  }
  const countryOf = code => COUNTRIES?.find(c => c.code === code);
  function countryField(chosen) {
    return `<div class="gq-country">
        <label class="gq-clabel" for="gq-passport">Passport country</label>
        <div class="gq-combo">
          <span class="gq-cflag" aria-hidden="true">${GLOBE}</span>
          <input id="gq-passport" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="gq-plist" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="Search for a country">
          <button type="button" class="gq-cclear" aria-label="Clear passport country"${chosen ? '' : ' hidden'}>×</button>
          <button type="button" class="gq-ctoggle" aria-label="Show all countries" aria-controls="gq-plist" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
        </div>
        <ul id="gq-plist" class="gq-plist" role="listbox" aria-label="Countries" hidden></ul>
      </div>`;
  }
  const field = () => panel.querySelector('#gq-passport');
  // Show the saved answer in the field: its flag and name, or a globe and an empty search box.
  function syncCountry() {
    const input = field();
    if (!input) return;
    const paint = () => {
      const c = countryOf(known.passport);
      input.value = c ? c.name : '';
      panel.querySelector('.gq-cflag').innerHTML = c ? flagImg(c) : GLOBE;
      panel.querySelector('.gq-cclear').hidden = !known.passport;
      const next = panel.querySelector('.gq-skip');
      if (next && QUESTIONS[step]?.country) next.textContent = nextLabel(QUESTIONS[step], known.passport);
    };
    paint();
    if (!COUNTRIES) loadCountries().then(() => { if (field() === input) paint(); }).catch(() => {
      if (field() !== input) return;
      input.disabled = true; input.placeholder = 'Country list unavailable. You can skip this question.';
    });
  }
  function openList(term) {
    const list = panel.querySelector('#gq-plist'), input = field();
    if (!list || !input) return;
    if (!COUNTRIES) { loadCountries().then(() => { if (field() === input) openList(term); }).catch(() => {}); return; }
    const t = fold(term || '').trim();
    matches = !t ? COUNTRIES : COUNTRIES.filter(c => c.key.includes(t) || c.code.toLowerCase() === t)
      .sort((a, b) => Number(!a.key.startsWith(t)) - Number(!b.key.startsWith(t)));
    active = t ? (matches.length ? 0 : -1) : matches.findIndex(c => c.code === known.passport);
    list.innerHTML = matches.length
      ? matches.map((c, i) => `<li id="gq-pp-${c.code}" role="option" data-c="${c.code}" aria-selected="${c.code === known.passport}"${i === active ? ' class="is-active"' : ''}>${flagImg(c)}<span>${esc(c.name)}</span></li>`).join('')
      : `<li class="gq-pnone" role="presentation">No country matches “${esc(term)}”</li>`;
    const opening = list.hidden;
    list.hidden = false;
    setExpanded(true);
    highlight(active, true);
    // On a short screen, bring the whole list into view when it first opens.
    if (opening) requestAnimationFrame(() => { if (!list.hidden && list.getBoundingClientRect().bottom > innerHeight) list.scrollIntoView({ block: 'end', behavior: reduce.matches ? 'auto' : 'smooth' }); });
    say(matches.length ? matches.length + (matches.length === 1 ? ' country' : ' countries') + ' listed.' : 'No matching country.');
  }
  function setExpanded(on) {
    field()?.setAttribute('aria-expanded', String(on));
    panel.querySelector('.gq-ctoggle')?.setAttribute('aria-expanded', String(on));
    panel.querySelector('.gq-country')?.classList.toggle('is-open', on);
  }
  function closeList(restore) {
    const list = panel.querySelector('#gq-plist'), input = field();
    if (list) { list.hidden = true; list.innerHTML = ''; }
    matches = []; active = -1;
    if (input) { input.removeAttribute('aria-activedescendant'); setExpanded(false); }
    if (restore) syncCountry();
  }
  function highlight(i, center) {
    const list = panel.querySelector('#gq-plist'), input = field();
    if (!list || !input) return;
    list.querySelector('.is-active')?.classList.remove('is-active');
    active = i;
    const li = i >= 0 ? list.querySelector(`#gq-pp-${matches[i]?.code}`) : null;
    if (!li) { input.removeAttribute('aria-activedescendant'); if (center) list.scrollTop = 0; return; }
    li.classList.add('is-active');
    input.setAttribute('aria-activedescendant', li.id);
    if (center) list.scrollTop = li.offsetTop - list.clientHeight / 2 + li.offsetHeight / 2;
    else if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
  }
  function pickCountry(code) {
    const c = countryOf(code);
    if (!c) return;
    known.passport = c.code;
    write(known, true);
    closeList(true);
    say('Passport country saved: ' + c.name + '.');
  }
  function clearCountry() {
    delete known.passport;
    write(known, true);
    closeList(true);
    say('Passport country cleared.');
    field()?.focus();
  }
  // Returns true when the key belonged to the country list.
  function countryKey(e) {
    const list = panel.querySelector('#gq-plist'), open = list && !list.hidden;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { openList(''); return true; }
      if (!matches.length) return true;
      const d = e.key === 'ArrowDown' ? 1 : -1;
      highlight(active < 0 ? (d > 0 ? 0 : matches.length - 1) : Math.min(matches.length - 1, Math.max(0, active + d)));
      return true;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (open && matches[active]) pickCountry(matches[active].code);
      else if (!open) openList(field().value === (countryOf(known.passport)?.name || '') ? '' : field().value);
      return true;
    }
    if (e.key === 'Escape' && (open || field().value !== (countryOf(known.passport)?.name || ''))) {
      e.preventDefault(); e.stopPropagation();
      closeList(true);
      return true;
    }
    if (e.key === 'Tab' && open) closeList(true);
    return false;
  }
  const say = t => { const s = panel.querySelector('[role=status]'); if (s) s.textContent = t; };
  function go(to) {
    clearTimeout(advanceTimer);
    if (to >= QUESTIONS.length) return finish(true);
    step = Math.max(0, to);
    remember({skipped:[...skipped]});
    render(true);
  }
  function toggle(v) {
    remember({draft:'experience',skipped:[...skipped]});
    const on = new Set(known.experiences || []);
    on.has(v) ? on.delete(v) : on.add(v);
    known.experiences = [...on];
    // The single "experience" hint keeps its old shape for the Explore request; the list sorts Explore in the browser.
    if (known.experiences.length) known.experience = known.experiences[0]; else delete known.experience;
    write(known);
    panel.querySelectorAll('.gq-card').forEach(b => b.setAttribute('aria-pressed', String(on.has(b.dataset.v))));
    say(known.experiences.length ? known.experiences.length + ' selected.' : 'None selected.');
  }
  function choose(v) {
    const x = QUESTIONS[step];
    known[x.id] = v;
    write(known);
    panel.querySelectorAll('.gq-card').forEach(b => { const on = b.dataset.v === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    say('Saved.' + (step + 1 < QUESTIONS.length ? ' Next question coming up.' : ''));
    clearTimeout(advanceTimer);
    const at = step;
    advanceTimer = setTimeout(() => { if (step === at && !done) go(step + 1); }, reduce.matches ? 900 : 650);
  }
  function finish(answered) {
    done = true;
    clearTimeout(advanceTimer);
    document.body.classList.remove('gq-on');
    remember({closed:true});launcher.hidden=!docked;if(docked)positionLauncher();
    if (!answered || docked) { hide(); return; }
    panel.innerHTML = `<p class="gq-thanks" role="status">Thanks. Your answers sort the ideas in Explore more destinations. They don’t change the trips already found.</p>`;
    position();
    setTimeout(() => { if (done) hide(); }, 3200);
  }
  // Keep the same controls mounted through first paint. Never start a search here.
  const launcher=document.createElement('button');
  launcher.type='button'; launcher.id='gv-personalize'; launcher.hidden=true;
  launcher.textContent='Preferences';launcher.classList.add('float');
  launcher.setAttribute('aria-controls',panel.id);
  function expanded(on) {
    for(const btn of [launcher])btn?.setAttribute('aria-expanded',String(on));
  }
  function hide(){panel.hidden=true; expanded(false)}
  function decorate(){
    const top=panel.querySelector('.gq-top');
    if(!top)return;
    top.querySelector('.gq-kicker').textContent='Make your trip more personal';
    if(!top.querySelector('.gq-min'))top.insertAdjacentHTML('beforeend','<button class="gq-min" type="button" aria-label="Minimize preferences">−</button>');
    if(!top.querySelector('.gq-close'))top.insertAdjacentHTML('beforeend','<button class="gq-close" type="button" aria-label="Close the questions">×</button>');
  }
  const small=()=>innerWidth<740;
  const phoneLandscape=matchMedia('(pointer:coarse) and (max-height:500px)');
  function pinPhoneLauncher(footer){
    // Only fixed UI sets the inset. Scrolling content can never move the button.
    let inset=16;
    for(const el of document.querySelectorAll('#gv-consent,.s3-bar:not([hidden])')){
      const b=el.getBoundingClientRect();
      if(b.height&&b.top<innerHeight&&getComputedStyle(el).position==='fixed')
        inset=Math.max(inset,Math.ceil(innerHeight-b.top)+12);
    }
    const offset='max('+inset+'px, calc(16px + env(safe-area-inset-bottom)))';
    if(launcher.style.bottom!==offset)launcher.style.bottom=offset;
    const r=launcher.getBoundingClientRect();
    if(!r.height)return;
    // Make room after the last social link even while consent is pending.
    if(footer)footer.style.paddingBottom=Math.max(96,Math.ceil(innerHeight-r.top)+16)+'px';
    const blocked=r.top<8||Array.from(document.querySelectorAll(
      'footer.footer > *,footer .gv-social,.gv-summary,.summary-actions,.s3-save,#book,'+
      '.hotel-change,.s3-swap,.s3-onmap,.leaflet-control,.xactions,[role=dialog]:not([hidden])'
    )).some(el=>{
      if(panel.contains(el))return false;
      const b=el.getBoundingClientRect();
      return b.height&&b.width&&b.right>r.left-6&&b.left<r.right+6&&
        b.top<r.bottom+6&&b.bottom>r.top-6;
    });
    launcher.style.visibility=blocked?'hidden':'';
  }
  function positionLauncher(){
    if(!docked||launcher.hidden)return;
    const footerNode=document.querySelector('footer.footer');
    if(small()||phoneLandscape.matches)return pinPhoneLauncher(footerNode);
    if(footerNode)footerNode.style.removeProperty('padding-bottom');
    const r=launcher.getBoundingClientRect();
    let bottom=20;
    // Resolve lower obstacles first so clearing a control cannot cover the one above it.
    const obstacles=Array.from(document.querySelectorAll('.s3-bar:not([hidden]),#book,.leaflet-control,.hotel-change,.s3-stay-main,.s3-fly-price,.xtitle,.xactions,.s3-swap,.s3-onmap,[role=dialog]:not([hidden]),#gv-consent,.summary .btn'))
      .filter(node=>node.getClientRects().length&&!panel.contains(node))
      .map(node=>node.getBoundingClientRect()).sort((a,b)=>b.top-a.top);
    // The tagline can wrap independently of the footer links and logo.
    const footer=footerNode?.getBoundingClientRect();
    if(footer?.height&&footer.top<innerHeight)bottom=Math.max(bottom,innerHeight-footer.top+12);
    for(const b of obstacles){
      if(b.right>r.left&&b.left<r.right&&b.top<innerHeight-bottom&&b.bottom>innerHeight-bottom-r.height)
        bottom=Math.max(bottom,Math.min(innerHeight*.55,innerHeight-b.top+12));
    }
    // The preferred offset is capped for ordinary content. Never apply that
    // cap to consent, footer links or booking actions on a short viewport.
    const reserved=Array.from(document.querySelectorAll(
      '#gv-consent,.s3-bar:not([hidden]),footer.footer > *,.summary-actions,.s3-save,.hotel-change,.s3-swap,.s3-onmap'
    )).map(el=>el.getBoundingClientRect()).filter(b=>b.height&&b.right>r.left&&b.left<r.right);
    const fits=y=>y>=5&&y+r.height<=innerHeight-5&&
      reserved.every(b=>y>=b.bottom+4||y+r.height<=b.top-4);
    const preferred=innerHeight-bottom-r.height;
    const options=[preferred,innerHeight-r.height-8,8];
    for(const b of reserved)options.push(b.top-r.height-5,b.bottom+5);
    const y=options.filter(fits).sort((a,b)=>Math.abs(a-preferred)-Math.abs(b-preferred))[0];
    // If every slot is occupied, restore the button as soon as space returns.
    launcher.style.visibility=y===undefined?'hidden':'';
    if(y!==undefined)launcher.style.bottom=(innerHeight-y-r.height)+'px';
  }
  function minimize(){
    clearTimeout(advanceTimer);
    const inside=panel.contains(document.activeElement);
    hide();launcher.hidden=false;
    remember({...state(),min:true});positionLauncher();
    if(inside)launcher.focus({preventScroll:true});
  }
  function show(manual){
    launcher.hidden=true;panel.hidden=false;expanded(true);
    panel.classList.toggle('sheet',small());panel.classList.toggle('corner',!small());
    if(!panel.querySelector('.gq-top'))render(false);
    decorate();
    if(manual){panel.tabIndex=-1;panel.focus({preventScroll:true})}
  }
  function dock(){
    if(docked || document.getElementById('results')?.hidden)return;
    const focused=panel.contains(document.activeElement)?document.activeElement:null;
    docked=true;
    panel.classList.remove('is-cinema','is-inline');
    panel.classList.add('assistant','is-docked');panel.style.top='';
    document.body.append(panel,launcher);
    launcher.addEventListener('click',()=>{
      clearTimeout(advanceTimer);
      if(done||!QUESTIONS[step]){QUESTIONS=editable();step=0;done=false;skipped.clear();remember({});render(false)}
      show(true);
    });
    if(focused&&!done){show(false);focused.focus({preventScroll:true})}
    else{hide();launcher.hidden=false;positionLauncher()}
    addEventListener('resize',()=>{if(!panel.hidden)show(false);positionLauncher()});
    document.addEventListener('click',()=>requestAnimationFrame(positionLauncher));
    document.addEventListener('change',()=>requestAnimationFrame(positionLauncher));
    const observer=window.ResizeObserver&&new ResizeObserver(positionLauncher);
    if(observer){
      observer.observe(document.body);
      for(const el of document.querySelectorAll('footer.footer,.gv-summary,#gv-consent'))observer.observe(el);
    }
    // Consent is fixed, so inserting or dismissing it need not resize the page.
    new MutationObserver(()=>{
      const consent=document.getElementById('gv-consent');
      if(consent&&observer)observer.observe(consent);
      positionLauncher();
    }).observe(document.body,{childList:true});
    // Scroll events already follow the viewport. Update before the next paint.
    addEventListener('scroll',positionLauncher,{passive:true});
    for(const ev of ['pointerdown','focusin'])document.addEventListener(ev,e=>{
      if(!panel.hidden&&!panel.contains(e.target)&&e.target!==launcher)minimize();
    });
  }
  // During the search the card sits just under the progress bar, so the screen reads as one composition.
  function position() {
    if (docked || panel.classList.contains('is-inline')) { panel.style.top = ''; return; }
    const bar = loading.querySelector('.loading-hint') || loading.querySelector('.loading-bar');
    if (!bar) return;
    const below = bar.getBoundingClientRect().bottom + 22, h = panel.offsetHeight || 260;
    panel.style.top = Math.max(12, Math.min(below, innerHeight - h - 16)) + 'px';
  }
  addEventListener('resize', position);

  panel.addEventListener('click', e => {
    const option = e.target.closest('#gq-plist [role=option]');
    if (option) { pickCountry(option.dataset.c); field()?.focus({ preventScroll: true }); return; }
    if (e.target.closest('.gq-cclear')) return clearCountry();
    if (e.target.closest('.gq-ctoggle')) {
      const list = panel.querySelector('#gq-plist');
      if (list && !list.hidden) closeList(true); else openList('');
      return;
    }
    if (e.target.id === 'gq-passport') { const list = panel.querySelector('#gq-plist'); if (list?.hidden) openList(''); return; }
    const card = e.target.closest('.gq-card');
    if (card) { QUESTIONS[step].multi ? toggle(card.dataset.v) : choose(card.dataset.v); return; }
    if (e.target.closest('.gq-back')) go(step - 1);
    if (e.target.closest('.gq-min')) return minimize();
    if (e.target.closest('.gq-skip')) {
      skipped.add(QUESTIONS[step].id); go(step + 1);
    }
    if (e.target.closest('.gq-skipall') || e.target.closest('.gq-close')) { finish(false); (docked ? launcher : loading.querySelector('.brand'))?.focus(); }
  });
  panel.addEventListener('input', e => { if (e.target.id === 'gq-passport') openList(e.target.value); });
  // Keep the text field focused while an option is pressed, and tidy up when focus leaves the country field.
  panel.addEventListener('pointerdown', e => { if (e.target.closest('#gq-plist')) e.preventDefault(); });
  panel.addEventListener('focusout', e => {
    const box = panel.querySelector('.gq-country');
    if (box && box.contains(e.target) && !box.contains(e.relatedTarget)) closeList(true);
  });
  panel.addEventListener('keydown', e => {
    if (e.target.id === 'gq-passport' && countryKey(e)) return;
    const cards = [...panel.querySelectorAll('.gq-card')], i = cards.indexOf(document.activeElement);
    if (e.key === 'Escape') { if (docked) return minimize(); finish(false); if (docked) launcher.focus(); return; }
    if (i < 0 || QUESTIONS[step].multi) return;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % cards.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i + cards.length - 1) % cards.length : -1;
    if (to >= 0) { e.preventDefault(); cards.forEach((c, k) => { c.tabIndex = k === to ? 0 : -1; }); cards[to].focus(); }
  });

  // Appear once the search is clearly running. When the trips arrive, a card in use docks instead of vanishing.
  const showTimer = setTimeout(() => {
    if (!document.body.classList.contains('is-loading') || done) return;
    // Step 3 results page: the questions sit inside the cinematic loading screen, beneath the map and the progress line,
    // as part of the same dark composition. They scroll with it and never cover anything.
    const stage = document.querySelector('html.s3-cinema #loading:not([hidden]) .loading-inner');
    if (stage) { stage.append(panel); panel.classList.add('is-inline', 'is-cinema'); }
    render(false); panel.hidden = false; position();
  }, 1200);
  if(!document.body.classList.contains('is-loading')){
    clearTimeout(showTimer); document.body.classList.remove('gq-on');dock();return;
  }
  new MutationObserver((_, obs) => {
    if (document.body.classList.contains('is-loading')) return;
    obs.disconnect();
    clearTimeout(showTimer);
    document.body.classList.remove('gq-on');
    dock();
  }).observe(document.body, {attributes:true,attributeFilter:['class']});
})();
