// GlobeVoy White Label searches: flights on flights.globevoy.com (Travelpayouts) and hotels
// on GlobeVoy's Nuitee site, with Agoda as the hotel comparison. Links only: nothing is
// requested from a supplier until a visitor follows one, and no price is ever claimed here.
// Both parts are off until data-flights / data-hotels on the script tag say "true".
(function (root) {
  'use strict';
  const FLIGHTS = 'https://flights.globevoy.com/';
  const HOTELS = 'https://globevoy.nuitee.link/hotels';
  const AGODA_CID = '1963873';
  // Fare cards there can say "Baggage included" beside an amount that is charged on top.
  const BAG_NOTE = 'Checked bags may cost extra. If you see an amount beside “Baggage included”, it is added to the fare.';
  const CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP', 'AUD', 'AED'];
  const DAY = 86400000;
  const script = root.document?.currentScript;
  const on = { flights: script?.dataset?.flights === 'true', hotels: script?.dataset?.hotels === 'true' };

  // ---------- shared rules ----------
  const count = v => (/^\d{1,2}$/.test(String(v ?? 0)) ? Number(v ?? 0) : NaN);
  const money = c => (CURRENCIES.includes(String(c || '').toUpperCase()) ? String(c).toUpperCase() : 'CAD');
  function isoDay(value) {
    const day = String(value || '').slice(0, 10), ms = Date.parse(day);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? day : '';
  }
  // The visitor's own calendar day, not UTC: a Toronto evening is still today.
  function localToday(now = new Date()) {
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  }
  const addDays = (day, n) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

  // ---------- flights ----------
  const isGround = leg => /rail|train|bus|ferry|drive|ground|transfer/i.test(
    [leg?.mode, leg?.transportType, leg?.canonicalPricing?.kind].join(' '));
  const airport = a => String(a?.airportCode || a?.code || a?.iata || (typeof a === 'string' ? a : '')).toUpperCase();

  function partyCode(party) {
    const [a, c, i] = [party?.adults, party?.children, party?.infants].map(count);
    if (![a, c, i].every(Number.isInteger) || !a || i > a || a + c + i > 9 ||
        (party.travellers != null && Number(party.travellers) !== a + c + i)) return '';
    return String(a) + (c || i ? c : '') + (i || '');
  }
  function flightUrl(group, pax, currency) {
    // A return omits the last airport. Every other route must keep it, or the search
    // silently drops the final flight.
    const back = group.length === 2 && group[0].from === group[1].to && group[0].to === group[1].from;
    const route = group[0].from + group.map((f, i) => f.day.slice(8) + f.day.slice(5, 7) + (back && i ? '' : f.to)).join('');
    return `${FLIGHTS}?flightSearch=${route}${pax}&currency=${currency}`;
  }
  // { trip, flights }: one search for the whole itinerary when the White Label supports it
  // (up to five connected flights), and one search per flight as the alternative.
  function flightLinks(legs, party, currency, today = localToday()) {
    const none = { trip: null, flights: [] }, pax = partyCode(party);
    if (!pax || !Array.isArray(legs) || !legs.length) return none;
    const flights = [];
    for (const leg of legs) {
      if (isGround(leg)) continue;
      const from = airport(leg?.from), to = airport(leg?.to), day = isoDay(leg?.departureDate);
      // The link carries no year, so stay well inside the next twelve months.
      if (![from, to].every(x => /^[A-Z]{3}$/.test(x)) || from === to || !day || day < today ||
          Date.parse(day) - Date.parse(today) > 330 * DAY || day < flights.at(-1)?.day) return none;
      flights.push({ from, to, day });
    }
    const cur = money(currency), link = group => ({
      href: flightUrl(group, pax, cur), day: group[0].day,
      label: [group[0].from, ...group.map(f => f.to)].join(' → ') });
    const connected = flights.length === legs.length && flights.every((f, i) => !i || f.from === flights[i - 1].to);
    return { trip: connected && flights.length > 1 && flights.length <= 5 ? link(flights) : null, flights: flights.map(f => link([f])) };
  }

  // ---------- hotels ----------
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const ageList = v => Array.isArray(v) && v.every(age => Number.isInteger(age) && age >= 0 && age <= 17);

  // Same rules the backend uses to price rooms: at most two adults a room unless the trip
  // says otherwise, and never a guess about a child's age or room.
  function rooms(party) {
    const [a, c, i] = [party?.adults, party?.children, party?.infants].map(count);
    if (![a, c, i].every(Number.isInteger) || !a) return null;
    let rows;
    if (Array.isArray(party.occupancies) && party.occupancies.length) {
      rows = party.occupancies.map(r => ({ adults: Number(r?.adults), children: r?.children || r?.childAges || [] }));
      if (rows.reduce((n, r) => n + r.adults, 0) !== a || rows.reduce((n, r) => n + r.children.length, 0) !== c + i) return null;
    } else {
      const n = party.rooms == null ? Math.ceil(a / 2) : count(party.rooms);
      const ages = [...(party.childAges || party.childrenAges || []), ...(party.infantAges || [])];
      if (!(n >= 1) || a < n || ages.length !== c + i || (n > 1 && ages.length)) return null;
      rows = Array.from({ length: n }, (_, k) => ({ adults: Math.floor(a / n) + (k < a % n ? 1 : 0), children: k ? [] : ages }));
    }
    return rows.length <= 8 && rows.every(r => Number.isInteger(r.adults) && r.adults > 0 && ageList(r.children)) ? rows : null;
  }
  function hotelLinks(stays, party, currency, cities = root.GlobeVoyHotelCities || {}, today = localToday()) {
    const rows = rooms(party), cur = money(currency);
    if (!rows || !Array.isArray(stays)) return [];
    const ages = rows.flatMap(r => r.children);
    return stays.map((stay, index) => {
      const checkin = isoDay(stay?.checkin), checkout = isoDay(stay?.checkout), city = String(stay?.city || '').trim();
      const nights = (Date.parse(checkout) - Date.parse(checkin)) / DAY;
      if (!city || !checkin || !checkout || checkin < today || !(nights >= 1 && nights <= 30)) return null;
      const known = cities[`${plain(city)}|${plain(stay.country)}`] || [];
      const agodaId = Number(stay.agodaCityId) || known[1] || 0;
      const link = { index, city, checkin, checkout, href: '', compare: '' };
      if (known[0]) link.href = `${HOTELS}?${new URLSearchParams({ placeId: known[0], checkin, checkout,
        occupancies: root.btoa(JSON.stringify(rows)), currency: cur })}`;
      if (Number.isSafeInteger(agodaId) && agodaId > 0) link.compare = `https://www.agoda.com/search?${new URLSearchParams({
        city: agodaId, checkIn: checkin, checkOut: checkout, rooms: rows.length,
        adults: rows.reduce((n, r) => n + r.adults, 0), children: ages.length,
        ...(ages.length ? { childages: ages.join(',') } : {}), currency: cur, cid: AGODA_CID })}`;
      return link.href || link.compare ? link : null;
    }).filter(Boolean);
  }

  // ---------- GlobeVoy trips to searches ----------
  function ideaLegs(idea) {
    if (!Array.isArray(idea?.stops) || !idea.stops.length || !Array.isArray(idea.dates) ||
        idea.dates.length !== idea.stops.length + 1) return [];
    const nodes = [idea.origin, ...idea.stops, idea.origin];
    return idea.dates.map((departureDate, i) => ({ from: nodes[i], to: nodes[i + 1], departureDate }));
  }
  function ideaStays(idea) {
    return (idea?.stops || []).map((s, i) => {
      const checkout = isoDay(s.to || idea.dates?.[i + 1]);
      return { city: s.city, country: s.country, checkout,
        checkin: isoDay(s.from) || (checkout && s.nights > 0 ? addDays(checkout, -s.nights) : '') };
    });
  }
  // The signed booking copy of a trip leaves the country out of its stops, so it can come
  // from the full trip or from the flight that arrives there.
  function tourStays(tour, full) {
    const cities = Array.isArray(tour?.cities) ? tour.cities : (tour?.stops || []);
    return cities.map((c, i) => {
      const stay = tour.stays?.[i] || {}, hotel = c.hotel || {};
      const arrival = (tour.backendLegs?.length ? tour.backendLegs : tour.legs)?.[i]?.to;
      return { city: c.city || c.name, country: c.country || full?.cities?.[i]?.country || arrival?.country, agodaCityId: hotel.agodaCityId || c.agodaCityId,
        checkin: stay.checkIn || c.arrivalDate || c.checkIn || hotel.checkIn,
        checkout: stay.checkOut || c.departureDate || c.checkOut || hotel.checkOut };
    });
  }

  // ---------- page ----------
  let loading;
  function loadCities() {
    if (root.GlobeVoyHotelCities) return Promise.resolve();
    return loading ||= new Promise(done => {
      const tag = root.document.createElement('script');
      tag.src = new URL('white-label-cities.js?v=wl2', script.src).href;
      tag.onload = tag.onerror = () => done(); // Without the list, Agoda links still work.
      root.document.head.append(tag);
    });
  }
  function partnerLink(doc, href, text, label) {
    const a = doc.createElement('a');
    a.className = 'gv-wl-go'; a.textContent = text + ' ↗';
    a.href = href; a.target = '_blank'; a.rel = 'noopener sponsored nofollow';
    a.setAttribute('aria-label', label + ' (opens in a new tab)');
    return a;
  }
  const dayText = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  function row(doc, title, detail, links) {
    const li = doc.createElement('li'), what = doc.createElement('div'), name = doc.createElement('b'), small = doc.createElement('small');
    name.textContent = title; small.textContent = detail;
    what.append(name, small); li.append(what);
    if (links.length) { const go = doc.createElement('span'); go.className = 'gv-wl-links'; go.append(...links); li.append(go); }
    return li;
  }
  function list(doc, rows) {
    const ul = doc.createElement('ul');
    ul.className = 'gv-wl-rows'; ul.append(...rows);
    return ul;
  }
  // One row per overnight stop: GlobeVoy's hotel search first, then Agoda. A stop without a
  // safe match says so. Null when no stop can be searched. Needs the city list (see ready).
  function hotelRows(doc, stays, party, currency) {
    const links = new Map(hotelLinks(stays, party, currency).map(link => [link.index, link]));
    if (!on.hotels || !links.size) return null;
    return list(doc, stays.map((stay, i) => {
      const link = links.get(i);
      if (!link) return row(doc, String(stay?.city || 'This stop'), 'We can’t fill in a hotel search for this stop.', []);
      const sameMonth = link.checkin.slice(0, 7) === link.checkout.slice(0, 7);
      const dates = `${dayText(link.checkin)} – ${sameMonth ? Number(link.checkout.slice(8)) : dayText(link.checkout)}`, where = `in ${link.city}, ${dates}`;
      return row(doc, link.city, dates, [
        link.href && partnerLink(doc, link.href, 'Search hotels', 'Search hotels ' + where),
        link.compare && partnerLink(doc, link.compare, 'Agoda', 'Agoda hotels ' + where)].filter(Boolean));
    }));
  }
  function flightRows(doc, legs, party, currency) {
    const { trip, flights } = flightLinks(legs, party, currency);
    if (!on.flights || !flights.length) return null;
    if (trip) return list(doc, [row(doc, 'Your whole route', 'Powered by Travelpayouts', [
      partnerLink(doc, trip.href, 'Compare all flights', 'Compare all flights, powered by Travelpayouts')])]);
    return list(doc, flights.map(f => row(doc, f.label, dayText(f.day), [
      partnerLink(doc, f.href, 'Compare flights', `Compare flights ${f.label}, ${dayText(f.day)}, powered by Travelpayouts`)])));
  }
  // Flight and hotel searches for one itinerary, shown after a price check. Resolves to false,
  // adding nothing, when the details are not complete enough for a single search.
  async function alternatives(host, { legs = [], stays = [], party, currency, lead = '' } = {}) {
    const doc = host.ownerDocument, box = doc.createElement('div');
    box.className = 'gv-wl';
    const part = (title, rows) => {
      if (!rows) return;
      const section = doc.createElement('section'), head = doc.createElement('h3');
      head.textContent = title; section.append(head, rows); box.append(section);
    };
    if (on.hotels) await loadCities();
    part('Flights', flightRows(doc, legs, party, currency));
    const flights = Boolean(box.firstChild);
    part('Hotels', hotelRows(doc, stays, party, currency));
    if (!box.firstChild) return false;
    if (lead) { const p = doc.createElement('p'); p.className = 'gv-wl-lead'; p.textContent = lead; box.prepend(p); }
    const note = doc.createElement('p');
    note.textContent = (flights ? 'Checked bags may cost extra. ' : '') + 'Your dates and travellers are filled in. We may earn a commission.';
    box.append(note); host.append(box);
    return true;
  }

  const api = { BAG_NOTE, flightLinks, hotelLinks, ideaLegs, ideaStays, tourStays, hotelRows, alternatives };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (on.flights || on.hotels) root.GlobeVoyWhiteLabel = { ...api, on, get ready() { return on.hotels ? loadCities() : Promise.resolve(); } };
})(globalThis);
