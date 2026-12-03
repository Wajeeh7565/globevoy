// GV-PROVIDER-RESEARCH (SerpApi): a controlled trial of at most SIX SerpApi requests, for the provider
// evaluation only. Nothing here runs in production. Raw responses stay on this machine under
// .cache/serpapi/ (git-ignored) and must not be committed: SerpApi's terms do not yet confirm that
// results may be stored or used for modelling.
//
//   SERPAPI_API_KEY=<key from your own free account> node ops/serpapi/compare-sample.mjs
//     [--from YYZ] [--to LIS | --to explore] [--date 2027-02-10] [--nights 5] [--city Lisbon]
//     [--currency CAD] [--adults 1] [--dry-run]
//
// The six requests (each one SerpApi search on the free plan of 250 a month), in order:
//   1. google_travel_explore   origin only, next 6 months (month=0), 1-week round trips: which
//                              destinations, dates and prices one request discovers.
//   2. google_flights          one way, --from -> --to on --date: live flight list + price_insights.
//   3. google_flights_calendar one way, 31 days from --date: price per date.
//   4. google_hotels           --city, --date for --nights: totals per property.
//   5. google_hotels_price_calendar  the cheapest-total property from 4, 31 days from --date.
//   6. google_flights (booking_token) booking options for the cheapest flight from 2.
// Requests 5 and 6 depend on 4 and 2 and are skipped when those return nothing.
// --to explore takes the cheapest destination airport found by request 1 for requests 2, 3 and 6.
// Compare request 2 with ONE Ignav one-way search for the same route, date, currency and party,
// made separately with the existing tooling.
import fs from 'node:fs';
import path from 'node:path';

const MAX_REQUESTS = 6;
const args = Object.fromEntries(process.argv.slice(2).reduce((out, a, i, all) => {
  if (a.startsWith('--')) out.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return out;
}, []));
const from = String(args.from || 'YYZ'), city = String(args.city || 'Lisbon');
let to = String(args.to || 'LIS');
const date = String(args.date || '2027-02-10'), nights = Number(args.nights || 5);
const currency = String(args.currency || 'CAD'), adults = Number(args.adults || 1);
const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const common = { currency, gl: currency === 'CAD' ? 'ca' : 'us', hl: 'en' };
const key = process.env.SERPAPI_API_KEY;
const dry = !!args['dry-run'];

let sent = 0;
const dir = path.join('.cache', 'serpapi', new Date().toISOString().replace(/[:.]/g, '-'));
async function search(name, params) {
  if (sent >= MAX_REQUESTS) throw new Error('Trial limit of six SerpApi requests reached.');
  if (dry) { console.log(name, JSON.stringify(params)); return null; }
  sent++;
  const url = new URL('https://serpapi.com/search.json');
  for (const [k, v] of Object.entries({ ...params, api_key: key })) url.searchParams.set(k, String(v));
  const started = Date.now();
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  const { search_metadata: meta = {}, search_parameters, ...rest } = body;
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ params, status: res.status, ms: Date.now() - started,
    search_metadata: { status: meta.status, total_time_taken: meta.total_time_taken }, ...rest }, null, 2));
  return body;
}
const bytes = b => b ? JSON.stringify(b).length : 0;

if (!dry && !key) { console.error('Set SERPAPI_API_KEY from your own free account (or use --dry-run). No request was made.'); process.exit(2); }
if (!dry) fs.mkdirSync(dir, { recursive: true });
const summary = {};

// 1. Explore: discovery from the origin alone.
const explore = await search('1-explore', { engine: 'google_travel_explore', departure_id: from, month: 0, travel_duration: 2, type: 1, adults, ...common });
if (explore) {
  const d = explore.destinations || [];
  const priced = d.filter(x => Number.isFinite(x.flight_price));
  summary['1-explore'] = { destinations: d.length, priced: priced.length, countries: new Set(d.map(x => x.country)).size,
    distinctStartDates: new Set(d.map(x => x.start_date)).size, nonstop: d.filter(x => x.number_of_stops === 0).length,
    cheapest: priced.sort((a, b) => a.flight_price - b.flight_price).slice(0, 8).map(x => ({ name: x.name, country: x.country, price: x.flight_price,
      start: x.start_date, end: x.end_date, stops: x.number_of_stops, minutes: x.flight_duration, airport: x.destination_airport?.code })),
    fieldsSeen: [...new Set(d.flatMap(x => Object.keys(x)))], bytes: bytes(explore) };
  if (to === 'explore') to = priced[0]?.destination_airport?.code || 'LIS';
} else if (to === 'explore') to = 'LIS';

// 2. Google Flights, one way.
const flights = await search('2-flights-one-way', { engine: 'google_flights', type: 2, departure_id: from, arrival_id: to, outbound_date: date, adults, ...common });
const options = flights ? [...(flights.best_flights || []), ...(flights.other_flights || [])] : [];
if (flights) summary['2-flights-one-way'] = { results: options.length, bytes: bytes(flights),
  cheapest: options.map(f => ({ price: f.price, minutes: f.total_duration, stops: (f.flights || []).length - 1,
    flights: (f.flights || []).map(s => s.flight_number).join(' + '), layovers: (f.layovers || []).map(l => `${l.id} ${Math.round(l.duration / 60)}h${l.overnight ? ' overnight' : ''}`) }))
    .sort((a, b) => a.price - b.price).slice(0, 5),
  price_insights: flights.price_insights && { lowest_price: flights.price_insights.lowest_price, price_level: flights.price_insights.price_level,
    typical_price_range: flights.price_insights.typical_price_range, historyDays: (flights.price_insights.price_history || []).length } };

// 3. Flight calendar.
const cal = await search('3-flights-calendar', { engine: 'google_flights_calendar', type: 2, departure_id: from, arrival_id: to, date_range_start: date, date_range_end: plus(date, 30), adults, ...common });
if (cal) { const p = cal.prices || []; summary['3-flights-calendar'] = { dates: p.length, priced: p.filter(x => Number.isFinite(x.price)).length,
  min: Math.min(...p.map(x => x.price).filter(Number.isFinite)), lowDates: p.filter(x => x.low_price).map(x => x.outbound_date),
  sameDateAsRequest2: p.find(x => x.outbound_date === date)?.price ?? null, bytes: bytes(cal) }; }

// 4. Google Hotels.
const hotels = await search('4-hotels', { engine: 'google_hotels', q: `${city} hotels`, check_in_date: date, check_out_date: plus(date, nights), adults, sort_by: 3, ...common });
const props = hotels ? (hotels.properties || []).filter(h => Number.isFinite(h.total_rate?.extracted_lowest)) : [];
if (hotels) summary['4-hotels'] = { properties: (hotels.properties || []).length, withTotal: props.length, bytes: bytes(hotels),
  wellRated3plus: props.filter(h => (h.overall_rating || 0) >= 4 && (h.extracted_hotel_class || 0) >= 3).length,
  cheapest: props.sort((a, b) => a.total_rate.extracted_lowest - b.total_rate.extracted_lowest).slice(0, 5).map(h => ({ name: h.name,
    total: h.total_rate.extracted_lowest, totalBeforeTaxes: h.total_rate.extracted_before_taxes_fees ?? null, perNight: h.rate_per_night?.extracted_lowest,
    rating: h.overall_rating, class: h.extracted_hotel_class ?? h.hotel_class, sources: (h.prices || []).length })) };

// 5. Hotel price calendar for the cheapest property (needs request 4).
const token = props[0]?.property_token;
if (dry || token) {
  const hcal = await search('5-hotel-price-calendar', { engine: 'google_hotels_price_calendar', property_token: token || '<from request 4>', start_date: date, end_date: plus(date, 30), adults, ...common });
  if (hcal) { const p = hcal.prices || []; summary['5-hotel-price-calendar'] = { dates: p.length, bytes: bytes(hcal),
    withAfterTax: p.filter(x => Number.isFinite(x.extracted_after_taxes_fees)).length,
    min: Math.min(...p.map(x => x.extracted_display_price).filter(Number.isFinite)), max: Math.max(...p.map(x => x.extracted_display_price).filter(Number.isFinite)) }; }
} else summary['5-hotel-price-calendar'] = 'skipped: request 4 returned no property with a total';

// 6. Booking options for the cheapest flight (needs request 2).
const cheapestFlight = options.slice().sort((a, b) => a.price - b.price)[0];
if (dry || cheapestFlight?.booking_token) {
  // The token must be sent with the original search parameters: without departure_id the first trial
  // got HTTP 400 "Missing `departure_id` parameter."
  const book = await search('6-booking-options', { engine: 'google_flights', type: 2, departure_id: from, arrival_id: to, outbound_date: date, adults,
    booking_token: cheapestFlight?.booking_token || '<from request 2>', ...common });
  if (book) summary['6-booking-options'] = { options: (book.booking_options || []).length, bytes: bytes(book),
    sellers: (book.booking_options || []).map(o => { const t = o.together || o.departing || {}; return { book_with: t.book_with, price: t.price,
      separate_tickets: !!o.separate_tickets, link: t.booking_request?.url ? (t.booking_request.post_data ? 'POST ' : 'GET ') + new URL(t.booking_request.url).host : t.booking_phone ? 'phone only' : 'none' }; }) };
} else summary['6-booking-options'] = 'skipped: request 2 returned no booking token';

if (dry) process.exit(0);
summary.requestsSent = sent;
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Sent ${sent} of at most ${MAX_REQUESTS} requests. Raw responses (local only, do not commit): ${dir}`);
