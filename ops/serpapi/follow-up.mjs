// GV-PROVIDER-RESEARCH (SerpApi) follow-up: at most SIX more SerpApi requests, chosen after reading the
// first trial's raw responses (docs/GV-PROVIDER-SERPAPI.md, "Measured results"). Evaluation only; nothing
// runs in production. Raw responses stay under .cache/serpapi/ (git-ignored) and must not be committed
// or used for planning: SerpApi has not confirmed in writing that results may be stored or used that way.
//
//   SERPAPI_API_KEY=<key> node ops/serpapi/follow-up.mjs --first-run .cache/serpapi/2026-12-03T04-21-18-737Z [--dry-run]
//     [--from YYZ] [--city Lisbon] [--date 2027-02-10] [--nights 5] [--hotel-adults 2] [--currency CAD]
//
// The six requests:
//   1. Explore, Europe only (arrival_area_id /m/02j9z, the example in SerpApi's documentation), 1-week trips.
//   2. Explore, Asia only (arrival_area_id /m/0j0k; SerpApi documents no Asia example, so this id is our
//      assumption and request 2 also tests whether it is accepted).
//   3. Explore, weekend trips (travel_duration=1), no region: compare with the first trial's 1-week run.
//   4. Google Hotels in --city, 3-star or better (hotel_class=3,4,5) with guest rating 4.0+ (rating=8),
//      cheapest first, for --hotel-adults (default 2: a two-person search is priced per room, so dorm beds
//      do not dominate the cheapest results the way they did with 1 adult).
//   5. Hotel Price Calendar for the cheapest property from 4 that looks like a private-room hotel
//      (3 stars or more, rating 4.0 or more, name without hostel/dorm/capsule). Skipped if none.
//   6. Booking Options, corrected. The first trial sent booking_token with only currency/gl/hl and got
//      HTTP 400 "Missing `departure_id` parameter." A booking_token must be sent together with the
//      original search parameters (type, departure_id, arrival_id, outbound_date). The token comes from
//      the first run's 2-flights-one-way.json; tokens can expire, which this request also tests.
import fs from 'node:fs';
import path from 'node:path';

const MAX_REQUESTS = 6;
const EUROPE = '/m/02j9z', ASIA = '/m/0j0k';
const args = Object.fromEntries(process.argv.slice(2).reduce((out, a, i, all) => {
  if (a.startsWith('--')) out.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return out;
}, []));
const from = String(args.from || 'YYZ'), city = String(args.city || 'Lisbon');
const date = String(args.date || '2027-02-10'), nights = Number(args.nights || 5);
const currency = String(args.currency || 'CAD'), hotelAdults = Number(args['hotel-adults'] || 2);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const common = { currency, gl: currency === 'CAD' ? 'ca' : 'us', hl: 'en' };
const key = process.env.SERPAPI_API_KEY;
const dry = !!args['dry-run'];
const firstRun = args['first-run'] ? String(args['first-run']) : null;

// The booking token and route of the first run's flight search (request 2 there).
let firstFlights = null;
if (firstRun) {
  try { firstFlights = JSON.parse(fs.readFileSync(path.join(firstRun, '2-flights-one-way.json'), 'utf8')); }
  catch { console.error(`Could not read ${path.join(firstRun, '2-flights-one-way.json')}.`); process.exit(2); }
}
if (!dry && !key) { console.error('Set SERPAPI_API_KEY (or use --dry-run). No request was made.'); process.exit(2); }
if (!dry && !firstFlights) { console.error('Pass --first-run <folder of the first trial> for the booking token. No request was made.'); process.exit(2); }

let sent = 0;
const dir = path.join('.cache', 'serpapi', new Date().toISOString().replace(/[:.]/g, '-') + '-follow-up');
if (!dry) fs.mkdirSync(dir, { recursive: true });
async function search(name, params) {
  if (sent >= MAX_REQUESTS) throw new Error('Follow-up limit of six SerpApi requests reached.');
  if (dry) { console.log(name, JSON.stringify(params)); return null; }
  sent++;
  const url = new URL('https://serpapi.com/search.json');
  for (const [k, v] of Object.entries({ ...params, api_key: key })) url.searchParams.set(k, String(v));
  const started = Date.now();
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  const { search_metadata: meta = {}, search_parameters, ...rest } = body;
  const ms = Date.now() - started;
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ params, status: res.status, ms,
    search_metadata: { status: meta.status, total_time_taken: meta.total_time_taken }, ...rest }, null, 2));
  return { ...body, _status: res.status, _ms: ms };
}
const bytes = b => b ? JSON.stringify(b).length : 0;
const count = (rows, f) => rows.reduce((a, x) => (a[f(x)] = (a[f(x)] || 0) + 1, a), {});

function exploreSummary(r) {
  const d = r.destinations || [];
  const priced = d.filter(x => Number.isFinite(x.flight_price)).sort((a, b) => a.flight_price - b.flight_price);
  const days = x => Math.round((Date.parse(x.end_date) - Date.parse(x.start_date)) / 864e5);
  return { status: r._status, ms: r._ms, error: r.error, destinations: d.length, priced: priced.length,
    countries: count(d, x => x.country), distinctAirports: new Set(priced.map(x => x.destination_airport?.code)).size,
    distinctStartDates: new Set(priced.map(x => x.start_date)).size, nonstop: priced.filter(x => x.number_of_stops === 0).length,
    tripNights: count(priced, days), startMonths: count(priced, x => String(x.start_date).slice(0, 7)),
    priceQuartiles: [0.25, 0.5, 0.75].map(q => priced[Math.floor(q * (priced.length - 1))]?.flight_price ?? null),
    cheapest: priced.slice(0, 8).map(x => ({ name: x.name, country: x.country, price: x.flight_price, start: x.start_date,
      end: x.end_date, stops: x.number_of_stops, airport: x.destination_airport?.code })), bytes: bytes(r) };
}

const summary = {};
const exploreBase = { engine: 'google_travel_explore', departure_id: from, month: 0, type: 1, adults: 1, ...common };

// 1-3. Explore: Europe, Asia, weekend.
for (const [name, extra] of [['1-explore-europe', { travel_duration: 2, arrival_area_id: EUROPE }],
  ['2-explore-asia', { travel_duration: 2, arrival_area_id: ASIA }], ['3-explore-weekend', { travel_duration: 1 }]]) {
  const r = await search(name, { ...exploreBase, ...extra });
  if (r) summary[name] = exploreSummary(r);
}

// 4. Hotels: 3 stars or more, rating 4.0+, cheapest first.
const hotels = await search('4-hotels-3star-4rating', { engine: 'google_hotels', q: `${city} hotels`, check_in_date: date,
  check_out_date: plus(date, nights), adults: hotelAdults, hotel_class: '3,4,5', rating: 8, sort_by: 3, ...common });
const privateRoom = h => (h.extracted_hotel_class || 0) >= 3 && (h.overall_rating || 0) >= 4 && !/hostel|dorm|capsule/i.test(h.name || '');
const props = hotels ? (hotels.properties || []).filter(h => Number.isFinite(h.total_rate?.extracted_lowest))
  .sort((a, b) => a.total_rate.extracted_lowest - b.total_rate.extracted_lowest) : [];
if (hotels) summary['4-hotels-3star-4rating'] = { status: hotels._status, ms: hotels._ms, error: hotels.error,
  properties: (hotels.properties || []).length, withTotal: props.length, privateRoomHotels: props.filter(privateRoom).length,
  types: count(hotels.properties || [], h => h.type), classes: count(props, h => h.extracted_hotel_class ?? 'none'),
  medianPerNight: props.map(h => h.rate_per_night?.extracted_lowest).filter(Number.isFinite).sort((a, b) => a - b)[Math.floor((props.length - 1) / 2)] ?? null,
  cheapest: props.slice(0, 6).map(h => ({ name: h.name, total: h.total_rate.extracted_lowest, perNight: h.rate_per_night?.extracted_lowest,
    rating: h.overall_rating, reviews: h.reviews, class: h.extracted_hotel_class, privateRoom: privateRoom(h) })), bytes: bytes(hotels) };

// 5. Hotel price calendar for the cheapest private-room hotel from 4.
const pick = props.find(privateRoom);
if (dry || pick?.property_token) {
  const hcal = await search('5-hotel-price-calendar', { engine: 'google_hotels_price_calendar', property_token: pick?.property_token || '<from request 4>',
    start_date: date, end_date: plus(date, 30), adults: hotelAdults, ...common });
  if (hcal) { const p = hcal.prices || [], v = p.map(x => x.extracted_display_price).filter(Number.isFinite);
    summary['5-hotel-price-calendar'] = { status: hcal._status, ms: hcal._ms, error: hcal.error, hotel: pick.name, dates: p.length,
      withAfterTax: p.filter(x => Number.isFinite(x.extracted_after_taxes_fees)).length, min: Math.min(...v), max: Math.max(...v),
      requestedDateNightly: p.find(x => x.date === date)?.extracted_display_price ?? null,
      request4PerNight: pick.rate_per_night?.extracted_lowest ?? null, bytes: bytes(hcal) }; }
} else summary['5-hotel-price-calendar'] = 'skipped: request 4 found no 3-star, 4.0-rated, non-hostel property with a total';

// 6. Booking options, sent with the original search parameters.
const p2 = firstFlights?.params || {};
const firstOptions = firstFlights ? [...(firstFlights.best_flights || []), ...(firstFlights.other_flights || [])] : [];
const cheapest = firstOptions.slice().sort((a, b) => a.price - b.price)[0];
if (dry || cheapest?.booking_token) {
  const book = await search('6-booking-options', { engine: 'google_flights', type: p2.type ?? 2, departure_id: p2.departure_id || from,
    arrival_id: p2.arrival_id || 'LIS', outbound_date: p2.outbound_date || date, adults: p2.adults ?? 1,
    booking_token: cheapest?.booking_token || '<from the first run>', ...common });
  if (book) summary['6-booking-options'] = { status: book._status, ms: book._ms, error: book.error, options: (book.booking_options || []).length,
    firstRunPrice: cheapest.price, flights: (cheapest.flights || []).map(s => s.flight_number).join(' + '), bytes: bytes(book),
    sellers: (book.booking_options || []).map(o => { const t = o.together || o.departing || {}; return { book_with: t.book_with, price: t.price,
      airline: !!t.airline, separate_tickets: !!o.separate_tickets, link: t.booking_request?.url ? (t.booking_request.post_data ? 'POST ' : 'GET ') +
      new URL(t.booking_request.url).host : t.booking_phone ? 'phone only' : 'none' }; }) };
} else summary['6-booking-options'] = 'skipped: the first run has no booking token';

if (dry) process.exit(0);
summary.requestsSent = sent;
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Sent ${sent} of at most ${MAX_REQUESTS} requests. Raw responses (local only, do not commit): ${dir}`);
