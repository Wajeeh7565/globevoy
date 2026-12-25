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
  function flight({ from, to, date, adults }, at) { // whole party, US$; null: no flight
    const a = m(from), b = m(to), k = `${a}|${b}|${date}`, f = fault(at); if (none.has(k) || (f.noRoutes && share('route' + a + b) < f.noRoutes)) return null;
    const month = date.slice(0, 7); let one = W.exact[1][k] ?? (W.exact[2][k] ? W.exact[2][k] / 2 : null);
    one ??= W.calendar[k] ? W.calendar[k] * pick(W.ratio.calendar, k) : W.saved[k] ? W.saved[k] * pick(W.ratio.savedDay, k) : W.saved[`${a}|${b}|${month}`] ? W.saved[`${a}|${b}|${month}`] * pick(W.ratio.savedMonth, k) : W.saved[`${b}|${a}|${month}`] ? W.saved[`${b}|${a}|${month}`] * pick(W.ratio.savedMonth, k) : null;
    if (!one) return null; const party = adults === 2 && W.exact[2][k] ? W.exact[2][k] : one * adults * (adults > 1 ? pick(W.pair, k) : 1);
    return party * level(W.drift, k, at) * (f.flights || 1);
  }
  function lands({ from, to, date }, at) { // days after departure
    const a = W.at[m(from)], b = W.at[m(to)]; if (!a || !b) return 0; const d = km(a, b), s = W.land[(d < 2500 ? 's' : d < 5500 ? 'm' : d < 7500 ? 'l' : 'x') + (b[1] > a[1] ? 'e' : 'w')] || [1, 0, 0], u = share('land' + m(from) + m(to) + date) - (fault(at).overnight || 0);
    return u < s[2] / s[0] ? 2 : u < s[1] / s[0] ? 1 : 0;
  }
  function stay({ city, country, checkin, checkout }, at) { // one room, whole stay, US$; null: nothing offered
    const id = W.hotel.names[slug(city) + '|' + String(country).toUpperCase()], n = Math.round((Date.parse(checkout) - Date.parse(checkin)) / DAY); if (!id || !(n > 0)) return null;
    const t = W.hotel.tight ?? 1, night = W.hotel.night[id] ?? W.hotel.plan[id] * Math.pow(pick(W.hotel.planRatio, 'plan' + id), t); return night * Math.pow(pick(W.hotel.spread, 'stay' + id + checkin), t) * level(W.hotel.drift, 'h' + id + checkin, at) * n * (W.hotel.scale ?? 1) * (fault(at).hotels || 1);
  }
  const answer = (provider, k, at) => { const f = fault(at), x = provider + k + Math.floor(at / 60000), lost = provider === 'flights' ? W.lost.flights + (f.lostFlights || 0) : W.lost.hotels + (f.lostHotels || 0); return { ms: pick(W.ms[provider], x) * (provider === 'hotels' ? f.slowHotels || 1 : 1), lost: share('lost' + x) < lost }; };
  return { flight, lands, stay, answer, seed, metro: m, calendar: W.calendar, saved: W.saved };
}

// The two supplier addresses in their own reply format, so the website's real adapters and rules are used. Every request is counted.
const ADDRESS = { 'https://ignav.com/api/fares/one-way': 'flights', 'https://api.liteapi.travel/v3.0/hotels/rates': 'hotels' }, CAD = 0.735;
function suppliers(world, { now, sent, closed = () => null }) {
  return (url, init = {}) => {
    const provider = Object.hasOwn(ADDRESS, String(url)) ? ADDRESS[String(url)] : null; if (!provider || init.method !== 'POST') return Promise.reject(Error('closed: address not allowed'));
    const b = JSON.parse(init.body), at = now(), key = provider === 'flights' ? `${b.origin}${b.destination}${b.departure_date}${b.adults}` : `${b.cityName}${b.checkin}${b.checkout}`, row = { provider, at }; sent.push(row);
    const stop = closed(provider); if (stop) return Promise.resolve({ ok: false, status: stop, text: async () => JSON.stringify({ error: { message: 'limit' } }) });
    const { ms, lost } = world.answer(provider, key, at), body = lost ? null : provider === 'flights' ? flights(world, b, at) : hotels(world, b, at);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { row.ms = ms; lost ? reject(Error('network')) : resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) }); }, lost ? 12500 : ms);
      init.signal?.addEventListener('abort', () => { clearTimeout(t); row.stopped = true; reject(Object.assign(Error('aborted'), { name: 'AbortError' })); });
    });
  };
}
function flights(world, b, at) {
  const q = { from: b.origin, to: b.destination, date: b.departure_date, adults: b.adults || 1 }, usd = world.flight(q, at); if (!usd) return { observed_at: new Date(at).toISOString(), itineraries: [] };
  const rate = (b.currency || 'CAD') === 'CAD' ? CAD : 1, day = iso(Date.parse(q.date) + world.lands(q, at) * DAY);
  return { observed_at: new Date(at).toISOString(), itineraries: [{ ignav_id: 'benchmark', price: { amount: Math.round(usd / rate), currency: b.currency || 'CAD', status: 'verified' }, outbound: { segments: [{ marketing_carrier_code: 'GV', flight_number: '1', departure: { airport: q.from, local_time: q.date + 'T09:00:00' }, arrival: { airport: q.to, local_time: day + 'T13:00:00' } }] } }] };
}
function hotels(world, b, at) {
  const usd = world.stay({ city: b.cityName, country: b.countryCode, checkin: b.checkin, checkout: b.checkout }, at); if (!usd) return { data: [], hotels: [] };
  const amount = Math.round(usd / (b.currency === 'CAD' ? CAD : 1) * 100) / 100;
  return { data: [{ hotelId: 'b1', roomTypes: [{ offerId: 'benchmark', offerRetailRate: { amount: amount * b.occupancies.length, currency: b.currency }, rates: b.occupancies.map((o, i) => ({ occupancyNumber: i + 1, name: 'Double Room', boardName: 'Room Only', adultCount: o.adults, childCount: 0,
    retailRate: { total: [{ amount, currency: b.currency }], taxesAndFees: [] }, cancellationPolicies: { refundableTag: 'RFN' } })) }] }], hotels: [{ id: 'b1', name: 'Benchmark Hotel', rating: 8.1, city: b.cityName, country: b.countryCode }] };
}
module.exports = { createWorld, suppliers, hash, DAY, CAD };
