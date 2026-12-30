'use strict';
// The suppliers of the benchmark: what every flight and room really costs at a moment, how long an answer takes and whether it
// comes. Built from recorded prices only (a private file, see README); the same seed always gives the same answers, so every
// version meets exactly the same world. Nothing here can reach a supplier.
const fs = require('node:fs'), zlib = require('node:zlib');
const DAY = 86400000, hash = t => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15; return h >>> 0; };
const slug = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const iso = ms => new Date(ms).toISOString().slice(0, 10), km = (a, b) => { const r = Math.PI / 180, d = Math.sin((b[0] - a[0]) * r / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin((b[1] - a[1]) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(d)); };

// faults: { flights: price factor, hotels: price factor, slowHotels: factor, lostFlights, lostHotels: extra shares without answer,
//   noRoutes: share of routes without flights, overnight: extra share landing a day later } | a function of the time returning that
function createWorld(file, { seed = 1, faults = {} } = {}) {
  const W = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')), m = c => W.metro[c] || c, pick = (a, k) => a[hash(seed + '|' + k) % a.length], share = k => hash(seed + '#' + k) % 100000 / 100000;
  const fault = at => typeof faults === 'function' ? faults(at) || {} : faults, none = new Set(W.none);
  // Prices move between days as they did in the records: half of them not at all. Each day has its own level, so that two days
  // in a row differ as much as recorded and prices do not drift away over a week.
  const level = (spread, k, at) => Math.pow(pick(spread, 'day' + k + Math.floor(at / DAY)), Math.SQRT1_2);
  // A saved fare that is low for its distance is further from the live price (583 recorded pairs), so its ratio comes from its kind.
  const lowness = (a, b, usd) => { const x = W.at[a], y = W.at[b]; if (!x || !y) return 2; const d = km(x, y), low = usd / W.typical.find(([max]) => d < max)[1]; return W.low.findIndex(v => low < v); };
  // The days of one route are alike: a route whose saved fare is too low on one day is too low on the others (correlation between
  // 0.42 and 0.8 in 93 routes recorded on several days). Without this a bank could find a lucky day on every route.
  const bell = k => Math.sqrt(-2 * Math.log(Math.max(1e-9, share('a' + k)))) * Math.cos(2 * Math.PI * share('b' + k)), ALIKE = 0.55;
  const alike = (list, route, day) => { const z = Math.sqrt(ALIKE) * bell('route' + route) + Math.sqrt(1 - ALIKE) * bell('day' + day), t = 1 / (1 + 0.2316419 * Math.abs(z)), q = 0.3989423 * Math.exp(-z * z / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return list[Math.min(list.length - 1, Math.floor((z > 0 ? 1 - q : q) * list.length))]; };
  function flight({ from, to, date, adults }, at) { // whole party, US$; null: no flight
    const a = m(from), b = m(to), k = `${a}|${b}|${date}`, f = fault(at); if (none.has(k) || (f.noRoutes && share('route' + a + b) < f.noRoutes)) return null;
    const month = date.slice(0, 7); let one = W.exact[1][k] ?? (W.exact[2][k] ? W.exact[2][k] / 2 : null);
    one ??= W.calendar[k] ? W.calendar[k] * pick(W.ratio.calendar, k) : W.saved[k] ? W.saved[k] * alike(W.ratio.savedDay[lowness(a, b, W.saved[k])], a + b, k) : W.saved[`${a}|${b}|${month}`] ? W.saved[`${a}|${b}|${month}`] * alike(W.ratio.savedMonth, a + b, k) : W.saved[`${b}|${a}|${month}`] ? W.saved[`${b}|${a}|${month}`] * alike(W.ratio.savedMonth, a + b, k) : null;
    if (!one) return null; const party = adults === 2 && W.exact[2][k] ? W.exact[2][k] : one * adults * (adults > 1 ? pick(W.pair, k) : 1);
    return party * level(W.drift, k, at) * (f.flights || 1);
  }
  function lands({ from, to, date }, at) { // days after departure
    const a = W.at[m(from)], b = W.at[m(to)]; if (!a || !b) return 0; const d = km(a, b), s = W.land[(d < 2500 ? 's' : d < 5500 ? 'm' : d < 7500 ? 'l' : 'x') + (b[1] > a[1] ? 'e' : 'w')] || [1, 0, 0], u = share('land' + m(from) + m(to) + date) - (fault(at).overnight || 0);
    return u < s[2] / s[0] ? 2 : u < s[1] / s[0] ? 1 : 0;
  }
  function stay({ city, country, checkin, checkout }, at) { // one room, whole stay, US$; null: nothing offered
    const id = W.hotel.names[slug(city) + '|' + String(country).toUpperCase()], n = Math.round((Date.parse(checkout) - Date.parse(checkin)) / DAY); if (!id || !(n > 0)) return null;
    // Optional (GV-EXPLORE-HOTELS-001): none, the share of stays without any room; dear, cities whose rooms cost far more than the plan, more widely spread.
    if (W.hotel.none && share('none' + id + checkin + n) < W.hotel.none) return null; const dear = W.hotel.dear?.includes(id) ? pick(W.hotel.dearSpread, 'dear' + id + checkin) : 1;
    const t = W.hotel.tight ?? 1, night = W.hotel.night[id] ?? W.hotel.plan[id] * Math.pow(pick(W.hotel.planRatio, 'plan' + id), t); return night * Math.pow(pick(W.hotel.spread, 'stay' + id + checkin), t) * level(W.hotel.drift, 'h' + id + checkin, at) * n * (W.hotel.scale ?? 1) * (fault(at).hotels || 1) * dear;
  }
  const where = (city, country) => W.hotel.where?.[W.hotel.names[slug(city) + '|' + String(country).toUpperCase()]] || [];
  // What the next page of hotels costs against the first one; null: no other hotel. Never recorded, so W.hotel.others is an assumption.
  const others = (k, usd) => { const x = W.hotel.others?.length ? pick(W.hotel.others, 'others' + k) : null; return x ? usd * x : null; };
  const answer = (provider, k, at) => { const f = fault(at), x = provider + k + Math.floor(at / 60000), lost = provider === 'flights' ? W.lost.flights + (f.lostFlights || 0) : W.lost.hotels + (f.lostHotels || 0); return { ms: pick(W.ms[provider], x) * (provider === 'hotels' ? f.slowHotels || 1 : 1), lost: share('lost' + x) < lost }; };
  return { flight, lands, stay, others, where, answer, seed, metro: m, calendar: W.calendar, saved: W.saved };
}

// The two supplier addresses in their own reply format, so the website's real adapters and rules are used. Every request is counted.
const ADDRESS = { 'https://ignav.com/api/fares/one-way': 'flights', 'https://api.liteapi.travel/v3.0/hotels/rates': 'hotels' }, CAD = 0.735;
function suppliers(world, { now, sent, closed = () => null }) {
  const open = new Map(); // hotel requests that got no answer: the same one again within ten minutes is a new try, not the lost one once more
  return (url, init = {}) => {
    const provider = Object.hasOwn(ADDRESS, String(url)) ? ADDRESS[String(url)] : null; if (!provider || init.method !== 'POST') return Promise.reject(Error('closed: address not allowed'));
    const b = JSON.parse(init.body), at = now(), key = provider === 'flights' ? `${b.origin}${b.destination}${b.departure_date}${b.adults}` : `${b.cityName}${b.checkin}${b.checkout}${b.offset || ''}`, row = { provider, at }; sent.push(row);
    const stop = closed(provider); if (stop) return Promise.resolve({ ok: false, status: stop, text: async () => JSON.stringify({ error: { message: 'limit' } }) });
    const last = open.get(key), again = provider === 'hotels' && last && at - last.at < 600000 ? last.n + 1 : 0, none = () => { if (provider === 'hotels') open.set(key, { at, n: again }); };
    const { ms, lost } = world.answer(provider, again ? key + '#' + again : key, at), body = lost ? null : provider === 'flights' ? flights(world, b, at) : hotels(world, b, at);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { row.ms = ms; if (lost) none(); lost ? reject(Error('network')) : resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) }); }, lost ? 12500 : ms);
      init.signal?.addEventListener('abort', () => { clearTimeout(t); if (!row.ms) none(); row.stopped = true; reject(Object.assign(Error('aborted'), { name: 'AbortError' })); });
    });
  };
}
function flights(world, b, at) {
  const q = { from: b.origin, to: b.destination, date: b.departure_date, adults: b.adults || 1 }, usd = world.flight(q, at); if (!usd) return { observed_at: new Date(at).toISOString(), itineraries: [] };
  const rate = (b.currency || 'CAD') === 'CAD' ? CAD : 1, day = iso(Date.parse(q.date) + world.lands(q, at) * DAY);
  return { observed_at: new Date(at).toISOString(), itineraries: [{ ignav_id: 'benchmark', price: { amount: Math.round(usd / rate), currency: b.currency || 'CAD', status: 'verified' }, outbound: { segments: [{ marketing_carrier_code: 'GV', flight_number: '1', departure: { airport: q.from, local_time: q.date + 'T09:00:00' }, arrival: { airport: q.to, local_time: day + 'T13:00:00' } }] } }] };
}
function hotels(world, b, at) {
  const first = world.stay({ city: b.cityName, country: b.countryCode, checkin: b.checkin, checkout: b.checkout }, at), usd = first && b.offset ? world.others(b.cityName + b.checkin, first) : first; if (!usd) return { data: [], hotels: [] };
  const [latitude, longitude] = world.where(b.cityName, b.countryCode); // the website checks for some cities that the hotel really is there
  const amount = Math.round(usd / (b.currency === 'CAD' ? CAD : 1) * 100) / 100;
  const id = b.offset ? 'b2' : 'b1';
  return { data: [{ hotelId: id, roomTypes: [{ offerId: 'benchmark', offerRetailRate: { amount: amount * b.occupancies.length, currency: b.currency }, rates: b.occupancies.map((o, i) => ({ occupancyNumber: i + 1, name: 'Double Room', boardName: 'Room Only', adultCount: o.adults, childCount: 0,
    retailRate: { total: [{ amount, currency: b.currency }], taxesAndFees: [] }, cancellationPolicies: { refundableTag: 'RFN' } })) }] }], hotels: [{ id, name: 'Benchmark Hotel', rating: 8.1, city: b.cityName, country: b.countryCode, latitude, longitude }] };
}
module.exports = { createWorld, suppliers, hash, DAY, CAD };
