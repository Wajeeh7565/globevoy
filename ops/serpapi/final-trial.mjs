// GV-PROVIDER-RESEARCH: final targeted SerpApi trial, at most EIGHT requests. PREPARED ONLY: run it
// with --dry-run until the owners approve the live run. Raw responses go to .cache/serpapi/ (git-ignored).
//
//   node ops/serpapi/final-trial.mjs --dry-run
//   SERPAPI_API_KEY=<key> node ops/serpapi/final-trial.mjs --live      (refuses to send without --live)
//     [--checkin 2027-02-10] [--nights 4] [--currency CAD] [--city Lisbon]
//     [--omio-from 376217] [--omio-to 376946] [--omio-date 2027-02-10]
//
// The eight requests:
//   1. google_flights_deals  YYZ, round trips, any date: how many deals, which regions, price basis.
//   2. omio  one way, 1 adult    Omio city ids (default Berlin 376217 -> Munich 376946, SerpApi's documented
//            example ids): trains, buses, flights and ferries in one search.
//   3. omio  same, 2 adults      price semantics (party total or per person).
//   4. omio  round trip          return_date set: outbound list and total_price on returns.
//   5. booking  --city, 2 adults, cheapest first, rating 8+: room-level data (rooms[], beds, bunk beds),
//               taxes_and_fees, free cancellation, meal plan.
//   6. booking  --city hostels (nflt ht_id=203), 1 adult: dorm beds vs private rooms at room level.
//   7. expedia_hotels  --city, 2 adults, price low to high, rating 8+: totals with price_note.
//   8. airbnb  --city, 2 adults, private_room: whole-stay price with price_qualifier and breakdown.
// Dates match Trial B (10-14 Feb 2027) so the hotel results can be read next to it.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, serpApiClient, plusDays, bytes, count, median } from './serpapi-client.mjs';

const args = parseArgs();
const dry = !!args['dry-run'];
const live = !!args.live;
const checkin = String(args.checkin || '2027-02-10'), nights = Number(args.nights || 4), checkout = plusDays(checkin, nights);
const currency = String(args.currency || 'CAD'), city = String(args.city || 'Lisbon');
const omioFrom = String(args['omio-from'] || '376217'), omioTo = String(args['omio-to'] || '376946');
const omioDate = String(args['omio-date'] || checkin);

if (!dry && !live) { console.error('Prepared only: use --dry-run, or --live once the owners approve. No request was made.'); process.exit(2); }
if (live && !process.env.SERPAPI_API_KEY) { console.error('Set SERPAPI_API_KEY. No request was made.'); process.exit(2); }
const serp = serpApiClient({ key: process.env.SERPAPI_API_KEY, max: 8, dry, label: 'final-trial' });
const summary = { checkin, checkout, currency, city };
const status = r => ({ status: r._status, ms: r._ms, error: r.error, bytes: bytes(r) });

// 1. Google Flights Deals.
const deals = await serp.search('1-flights-deals', { engine: 'google_flights_deals', departure_id: 'YYZ', type: 1, adults: 1, currency, gl: 'ca', hl: 'en' });
if (deals) { const d = deals.deals || [];
  summary['1-flights-deals'] = { ...status(deals), deals: d.length, countries: count(d, x => x.country), medianDiscountPct: median(d.map(x => x.discount_percentage)),
    medianPrice: median(d.map(x => x.price)), nights: count(d, x => Math.round((Date.parse(x.return_date) - Date.parse(x.outbound_date)) / 864e5)),
    top: d.slice(0, 8).map(x => ({ name: x.name, country: x.country, price: x.price, usual: x.average_price, discountPct: x.discount_percentage,
      out: x.outbound_date, back: x.return_date, stops: x.stops })) }; }

// 2-4. Omio.
function omioSummary(r) {
  const modes = ['trains', 'buses', 'flights', 'ferries'];
  const all = modes.flatMap(m => (r[m] || []).map(j => ({ mode: m, ...j })));
  const cheapest = m => { const v = (r[m] || []).map(j => j.price ?? j.total_price).filter(Number.isFinite); return v.length ? Math.min(...v) : null; };
  return { ...status(r), journeys: all.length, byMode: Object.fromEntries(modes.map(m => [m, (r[m] || []).length])),
    cheapestByMode: Object.fromEntries(modes.map(m => [m, cheapest(m)])), withBookingLink: all.filter(j => j.booking_link).length,
    carPooling: all.filter(j => j.car_pooling).length, fastest: all.slice().sort((a, b) => (a.total_duration ?? 1e9) - (b.total_duration ?? 1e9)).slice(0, 3)
      .map(j => ({ mode: j.mode, minutes: j.total_duration, price: j.price ?? j.total_price, company: j.company })), fields: [...new Set(all.flatMap(j => Object.keys(j)))] };
}
const omioBase = { engine: 'omio', departure_id: omioFrom, arrival_id: omioTo, outbound_date: omioDate, currency, hl: 'en' };
const o1 = await serp.search('2-omio-one-way-1-adult', { ...omioBase, adults: 1 });
const o2 = await serp.search('3-omio-one-way-2-adults', { ...omioBase, adults: 2 });
const o3 = await serp.search('4-omio-round-trip', { ...omioBase, adults: 1, return_date: plusDays(omioDate, nights) });
if (o1) summary['2-omio-one-way-1-adult'] = omioSummary(o1);
if (o2) summary['3-omio-one-way-2-adults'] = omioSummary(o2);
if (o3) summary['4-omio-round-trip'] = omioSummary(o3);
if (o1 && o2) {
  const key = j => `${j.departure_station?.time}|${j.arrival_station?.time}|${j.company}`;
  const one = new Map(['trains', 'buses', 'flights', 'ferries'].flatMap(m => (o1[m] || []).map(j => [key(j), j.price])));
  const ratios = ['trains', 'buses', 'flights', 'ferries'].flatMap(m => (o2[m] || []).filter(j => one.has(key(j)) && one.get(key(j)) > 0).map(j => j.price / one.get(key(j))));
  const m = median(ratios);
  summary.omioPriceSemantics = { pairs: ratios.length, medianRatio: m, verdict: m == null ? 'undetermined' : m > 1.7 ? 'party total' : m < 1.3 ? 'per person' : 'unclear' };
}

// 5-6. Booking.com, room level.
function bookingSummary(r) {
  const p = (r.properties || []).filter(x => Number.isFinite(x.extracted_price));
  const rooms = p.flatMap(x => (x.rooms || []).map(room => ({ ...room, property: x.name })));
  const bunk = room => (room.bed_options || []).some(b => /bunk/i.test(JSON.stringify(b))) || /dorm|bed in|shared|bunk/i.test(`${room.name} ${room.type}`);
  return { ...status(r), properties: (r.properties || []).length, priced: p.length, totalResults: r.search_information?.total_results ?? null,
    withRooms: p.filter(x => (x.rooms || []).length).length, rooms: rooms.length, sharedOrBunkRooms: rooms.filter(bunk).length,
    withTaxesAndFees: p.filter(x => Number.isFinite(x.extracted_taxes_and_fees)).length, freeCancellation: p.filter(x => x.free_cancellation).length,
    mealPlan: p.filter(x => x.meal_plan).length, types: count(p, x => x.type || 'none'), medianTotal: median(p.map(x => x.extracted_price)),
    cheapest: p.sort((a, b) => a.extracted_price - b.extracted_price).slice(0, 5).map(x => ({ name: x.name, total: x.extracted_price,
      taxesAndFees: x.extracted_taxes_and_fees ?? null, rating: x.rating, class: x.hotel_class, freeCancellation: !!x.free_cancellation,
      rooms: (x.rooms || []).map(room => room.name).slice(0, 3) })), roomFields: [...new Set(rooms.flatMap(room => Object.keys(room)))] };
}
const bk1 = await serp.search('5-booking-hotels', { engine: 'booking', q: city, check_in_date: checkin, check_out_date: checkout, adults: 2, rooms: 1,
  sort_by: 'price', rating: 8, currency, hl: 'en-us', limit: 25 });
const bk2 = await serp.search('6-booking-hostels', { engine: 'booking', q: city, check_in_date: checkin, check_out_date: checkout, adults: 1, rooms: 1,
  sort_by: 'price', rating: 8, nflt: 'ht_id=203', currency, hl: 'en-us', limit: 25 });
if (bk1) summary['5-booking-hotels'] = bookingSummary(bk1);
if (bk2) summary['6-booking-hostels'] = bookingSummary(bk2);

// 7. Expedia Hotels.
const ex = await serp.search('7-expedia-hotels', { engine: 'expedia_hotels', q: city, check_in_date: checkin, check_out_date: checkout, adults: 2,
  sort_by: 'price_low_to_high', rating: 8, currency });
if (ex) { const p = (ex.organic_results || []).filter(x => Number.isFinite(x.extracted_price));
  summary['7-expedia-hotels'] = { ...status(ex), properties: (ex.organic_results || []).length, priced: p.length, priceNotes: count(p, x => x.price_note || 'none'),
    medianTotal: median(p.map(x => x.extracted_price)), refundableHighlight: p.filter(x => /refundable/i.test(JSON.stringify(x.highlights || ''))).length,
    cheapest: p.sort((a, b) => a.extracted_price - b.extracted_price).slice(0, 5).map(x => ({ name: x.title, total: x.extracted_price, note: x.price_note,
      rating: x.rating, class: x.hotel_class })) }; }

// 8. Airbnb.
const ab = await serp.search('8-airbnb-private-room', { engine: 'airbnb', q: city, check_in_date: checkin, check_out_date: checkout, adults: 2,
  room_type: 'private_room', currency });
if (ab) { const p = (ab.organic_results || []).filter(x => Number.isFinite(x.extracted_price));
  summary['8-airbnb-private-room'] = { ...status(ab), listings: (ab.organic_results || []).length, priced: p.length, totalResults: ab.search_information?.total_results ?? null,
    qualifiers: count(p, x => x.price_qualifier || 'none'), withBreakdown: p.filter(x => x.price_breakdown).length, medianTotal: median(p.map(x => x.extracted_price)),
    freeCancellation: p.filter(x => x.free_cancellation).length,
    cheapest: p.sort((a, b) => a.extracted_price - b.extracted_price).slice(0, 5).map(x => ({ title: x.title, total: x.extracted_price, qualifier: x.price_qualifier,
      rating: x.rating, reviews: x.reviews })) }; }

if (dry) process.exit(0);
summary.requestsSent = serp.sent();
fs.writeFileSync(path.join(serp.dir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`Sent ${serp.sent()} of at most 8 SerpApi requests. Local only, do not commit: ${serp.dir}`);
