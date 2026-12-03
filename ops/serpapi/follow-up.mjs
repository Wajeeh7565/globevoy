// GV-PROVIDER-RESEARCH (SerpApi) flight follow-up: at most SIX SerpApi requests plus ONE Ignav request.
// Evaluation only; nothing runs in production. Raw SerpApi responses stay under .cache/serpapi/
// (git-ignored). Ignav results are summarised only. Never commit either.
//
//   SERPAPI_API_KEY=<key> ENABLE_IGNAV_FLIGHTS=true IGNAV_API_KEY=<key> node ops/serpapi/follow-up.mjs [--dry-run]
//     [--from YYZ] [--to LIS] [--date 2027-02-10] [--currency CAD]
//
// The six SerpApi requests:
//   1. Explore, Europe only (arrival_area_id /m/02j9z, SerpApi's documented example), 1-week trips, 1 adult.
//   2. Explore, Asia only (/m/0j0k: our assumption; SerpApi documents no Asia id, so this tests it).
//   3. Explore, North America only (/m/059g4: our assumption), weekend trips (travel_duration=1).
//   4. Explore, Europe, 1-week trips, 2 ADULTS: compared destination by destination with request 1. A
//      ratio near 2 means flight_price is the party total; near 1 means it is per person.
//   5. Google Flights, --from -> --to one way on --date, 1 adult, no_cache=true (fresh), sent at the SAME
//      moment as one Ignav one-way search for the same route, date, party and currency, so price movement
//      does not distort the comparison.
//   6. Booking Options for the cheapest flight of request 5, with its fresh booking_token AND the original
//      search parameters (the first trial failed with HTTP 400 "Missing departure_id" without them).
// The script refuses to start unless both keys are set, so the comparison is never half-run.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, serpApiClient, bytes, count, median } from './serpapi-client.mjs';
import { googleSegments, ignavSegments, matchItineraries } from './flight-match.mjs';

const require = createRequire(import.meta.url);
const EUROPE = '/m/02j9z', ASIA = '/m/0j0k', NORTH_AMERICA = '/m/059g4';
const args = parseArgs();
const from = String(args.from || 'YYZ'), to = String(args.to || 'LIS'), date = String(args.date || '2027-02-10');
const currency = String(args.currency || 'CAD');
const common = { currency, gl: currency === 'CAD' ? 'ca' : 'us', hl: 'en' };
const dry = !!args['dry-run'];
const ignav = require('../../backend/services/providers/flights/ignav/ignav.js');

if (!dry && !process.env.SERPAPI_API_KEY) { console.error('Set SERPAPI_API_KEY (or use --dry-run). No request was made.'); process.exit(2); }
if (!dry && !ignav.configured()) { console.error('Set ENABLE_IGNAV_FLIGHTS=true and IGNAV_API_KEY so request 5 and the Ignav search run together. No request was made.'); process.exit(2); }
const serp = serpApiClient({ key: process.env.SERPAPI_API_KEY, max: 6, dry, label: 'flight-follow-up' });
const summary = {};

const days = x => Math.round((Date.parse(x.end_date) - Date.parse(x.start_date)) / 864e5);
function exploreSummary(r) {
  const d = r.destinations || [];
  const priced = d.filter(x => Number.isFinite(x.flight_price)).sort((a, b) => a.flight_price - b.flight_price);
  return { status: r._status, ms: r._ms, error: r.error, destinations: d.length, priced: priced.length,
    countries: count(d, x => x.country), distinctCountries: new Set(d.map(x => x.country)).size,
    distinctAirports: new Set(priced.map(x => x.destination_airport?.code)).size, distinctStartDates: new Set(priced.map(x => x.start_date)).size,
    nonstop: priced.filter(x => x.number_of_stops === 0).length, tripNights: count(priced, days), startMonths: count(priced, x => String(x.start_date).slice(0, 7)),
    medianPrice: median(priced.map(x => x.flight_price)),
    cheapest: priced.slice(0, 8).map(x => ({ name: x.name, country: x.country, price: x.flight_price, start: x.start_date, end: x.end_date,
      stops: x.number_of_stops, airport: x.destination_airport?.code })), bytes: bytes(r) };
}

// 1-4. Explore.
const explore = { engine: 'google_travel_explore', departure_id: from, month: 0, type: 1, ...common };
const results = {};
for (const [name, extra] of [
  ['1-explore-europe', { arrival_area_id: EUROPE, travel_duration: 2, adults: 1 }],
  ['2-explore-asia', { arrival_area_id: ASIA, travel_duration: 2, adults: 1 }],
  ['3-explore-north-america-weekend', { arrival_area_id: NORTH_AMERICA, travel_duration: 1, adults: 1 }],
  ['4-explore-europe-2-adults', { arrival_area_id: EUROPE, travel_duration: 2, adults: 2 }]]) {
  results[name] = await serp.search(name, { ...explore, ...extra });
  if (results[name]) summary[name] = exploreSummary(results[name]);
}

// Price semantics: the same destination and dates for 1 and 2 adults.
if (results['1-explore-europe'] && results['4-explore-europe-2-adults']) {
  const one = new Map((results['1-explore-europe'].destinations || []).filter(x => Number.isFinite(x.flight_price)).map(x => [x.destination_id, x]));
  const pairs = (results['4-explore-europe-2-adults'].destinations || []).filter(x => Number.isFinite(x.flight_price) && one.has(x.destination_id))
    .map(x => ({ name: x.name, oneAdult: one.get(x.destination_id).flight_price, twoAdults: x.flight_price,
      sameDates: one.get(x.destination_id).start_date === x.start_date && one.get(x.destination_id).end_date === x.end_date,
      ratio: Math.round(x.flight_price / one.get(x.destination_id).flight_price * 100) / 100 }));
  const same = pairs.filter(p => p.sameDates);
  const m = median(same.map(p => p.ratio));
  summary.priceSemantics = { matchedDestinations: pairs.length, sameDates: same.length, medianRatioSameDates: m,
    verdict: m == null ? 'undetermined' : m > 1.7 ? 'flight_price is the total for the party' : m < 1.3 ? 'flight_price is per person' : 'unclear',
    examples: same.slice(0, 8) };
}

// 5. Google Flights and Ignav, sent together.
const flightParams = { engine: 'google_flights', type: 2, departure_id: from, arrival_id: to, outbound_date: date, adults: 1, no_cache: true, ...common };
const started = Date.now();
const [flights, ign] = await Promise.all([
  serp.search('5-flights-one-way', flightParams),
  dry ? Promise.resolve(console.log('ignav-one-way', JSON.stringify({ origin: from, destination: to, departureDate: date, adults: 1, currency }))) :
    ignav.searchOneWay({ origin: from, destination: to, departureDate: date, adults: 1, currency }).then(r => ({ ...r, _ms: Date.now() - started }))
]);
const options = flights ? [...(flights.best_flights || []), ...(flights.other_flights || [])] : [];
if (flights) {
  // Matching (fixed after Trial A): flight numbers per segment, validated on carrier, airports and
  // local departure time where both sides give them. See flight-match.mjs.
  const label = segs => segs.map(s => `${s.carrier || '??'}${s.number}`).join('+');
  const googleRows = options.map(f => ({ segments: googleSegments(f), price: f.price, minutes: f.total_duration, stops: (f.flights || []).length - 1,
    layovers: (f.layovers || []).map(l => `${l.id} ${Math.round(l.duration / 6) / 10}h`) })).sort((a, b) => a.price - b.price);
  // Ignav rows keep segment airports and times (Ignav fares may be stored) so a later reprocess can match in full.
  const ignavRows = (ign?.itineraries || []).filter(r => r.usableFare).map(r => ({ segments: ignavSegments(r),
    price: r.partyTotalAmount, currency: r.currency, minutes: r.durationMinutes, stops: r.stops })).sort((a, b) => a.price - b.price);
  const m = matchItineraries(googleRows, ignavRows);
  const brief = r => r && { flights: label(r.segments), price: r.price, minutes: r.minutes, stops: r.stops, ...(r.layovers ? { layovers: r.layovers } : {}) };
  summary['5-flights-vs-ignav'] = {
    google: { status: flights._status, ms: flights._ms, at: flights._at, itineraries: googleRows.length, cheapest: brief(googleRows[0]),
      priceInsights: flights.price_insights && { lowest: flights.price_insights.lowest_price, level: flights.price_insights.price_level,
        typicalRange: flights.price_insights.typical_price_range }, bytes: bytes(flights) },
    ignav: { ok: ign?.ok, reason: ign?.reason || null, ms: ign?._ms, itineraries: (ign?.itineraries || []).length, usable: ignavRows.length,
      cheapest: brief(ignavRows[0]), rows: ignavRows.map(r => ({ segments: r.segments, price: r.price })) },
    secondsApart: Math.round(Math.abs(Date.parse(flights._at) - started) / 100) / 10,
    sameItineraries: m.matched.length,
    cheapestDifferencePct: googleRows[0] && ignavRows[0] ? Math.round((ignavRows[0].price / googleRows[0].price - 1) * 1000) / 10 : null,
    onlyInGoogle: m.onlyInA,
    onlyInIgnav: m.onlyInB,
    matched: m.matched.map(x => ({ flights: x.flights, google: x.a, ignav: x.b, ignavMinusGooglePct: x.bMinusAPct, verified: x.verified }))
  };
}

// 6. Booking options with the fresh token and the original search parameters.
const cheapest = options.slice().sort((a, b) => a.price - b.price)[0];
if (dry || cheapest?.booking_token) {
  const { no_cache, ...base } = flightParams;
  const book = await serp.search('6-booking-options', { ...base, booking_token: cheapest?.booking_token || '<from request 5>' });
  if (book) summary['6-booking-options'] = { status: book._status, ms: book._ms, error: book.error, options: (book.booking_options || []).length,
    flight: (cheapest.flights || []).map(s => s.flight_number).join(' + '), searchPrice: cheapest.price, bytes: bytes(book),
    sellers: (book.booking_options || []).map(o => { const t = o.together || o.departing || {}; return { book_with: t.book_with, price: t.price,
      airline: !!t.airline, separate_tickets: !!o.separate_tickets, link: t.booking_request?.url ? (t.booking_request.post_data ? 'POST ' : 'GET ') +
      new URL(t.booking_request.url).host : t.booking_phone ? 'phone only' : 'none' }; }) };
} else summary['6-booking-options'] = 'skipped: request 5 returned no booking token';

if (dry) process.exit(0);
summary.serpApiRequestsSent = serp.sent();
summary.ignavRequestsSent = 1;
fs.writeFileSync(path.join(serp.dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Sent ${serp.sent()} of at most 6 SerpApi requests and 1 Ignav request. Local only, do not commit: ${serp.dir}`);
