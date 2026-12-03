// GV-PROVIDER-RESEARCH: final targeted SerpApi trial, at most SEVEN requests, run provider by provider.
// Raw responses go to .cache/serpapi/ under the CURRENT folder (git-ignored): run it from the repo root.
//
//   node ops/serpapi/final-trial.mjs --only deals --dry-run
//   node ops/serpapi/final-trial.mjs --only deals --live        (needs SERPAPI_API_KEY; refuses to send without --live)
//     --only   deals | omio | booking | expedia | all   (a comma list also works: --only deals,omio)
//     [--checkin 2027-02-10] [--nights 4] [--currency CAD] [--city Lisbon]
//     [--omio-from 376217] [--omio-to 376946] [--omio-date 2027-02-10]
//
// The seven requests, by mode:
//   deals    1. google_flights_deals  YYZ, round trips, any date: how many deals, which regions, price basis.
//   omio     2. one way, 1 adult   Omio city ids (default Berlin 376217 -> Munich 376946, SerpApi's documented
//               example ids): trains, buses, flights and ferries in one search.
//            3. same, 2 adults     price semantics (party total or per person).
//            4. round trip         return_date set: outbound list and total_price on returns.
//   booking  5. --city, 2 adults, cheapest first, rating 8+: room-level data (rooms[], beds, bunk beds),
//               taxes_and_fees, free cancellation, meal plan.
//            6. --city hostels (nflt ht_id=203), 1 adult: dorm beds vs private rooms at room level.
//   expedia  7. expedia_hotels  --city, 2 adults, price low to high, rating 8+: totals with price_note.
// Airbnb was dropped from this trial by owner decision (3 December 2026).
// Dates match Trial B (10-14 Feb 2027) so the hotel results can be read next to it.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, serpApiClient, plusDays, bytes, count, median } from './serpapi-client.mjs';

export const MODES = { deals: 1, omio: 3, booking: 2, expedia: 1 };
export const MAX_REQUESTS = Object.values(MODES).reduce((a, b) => a + b, 0);

// "deals" | "omio,booking" | "all" -> ['deals', ...]; null when empty or unknown.
export function parseModes(value) {
  if (typeof value !== 'string') return null;
  const words = value.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (!words.length) return null;
  if (words.includes('all')) return Object.keys(MODES);
  if (words.some(w => !Object.hasOwn(MODES, w))) return null;
  return Object.keys(MODES).filter(m => words.includes(m));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();

async function main() {
  const args = parseArgs();
  const dry = !!args['dry-run'];
  const live = !!args.live;
  const modes = parseModes(args.only);
  const checkin = String(args.checkin || '2027-02-10'), nights = Number(args.nights || 4), checkout = plusDays(checkin, nights);
  const currency = String(args.currency || 'CAD'), city = String(args.city || 'Lisbon');
  const omioFrom = String(args['omio-from'] || '376217'), omioTo = String(args['omio-to'] || '376946');
  const omioDate = String(args['omio-date'] || checkin);

  if (!modes) { console.error(`Choose --only ${Object.keys(MODES).join(' | ')} | all (a comma list also works). No request was made.`); process.exit(2); }
  if (dry === live) { console.error('Use exactly one of --dry-run or --live (only for a mode the owners approved). No request was made.'); process.exit(2); }
  if (live && !process.env.SERPAPI_API_KEY) { console.error('Set SERPAPI_API_KEY. No request was made.'); process.exit(2); }
  const max = modes.reduce((n, m) => n + MODES[m], 0);
  const serp = serpApiClient({ key: process.env.SERPAPI_API_KEY, max, dry, label: 'final-trial-' + modes.join('-') });
  const summary = { modes, checkin, checkout, currency, city };
  const status = r => ({ status: r._status, ms: r._ms, error: r.error, bytes: bytes(r) });
  const has = m => modes.includes(m);
  console.log(`${dry ? 'DRY RUN, nothing sent' : 'LIVE'}: ${modes.join(', ')}; at most ${max} SerpApi request(s).`);

  // 1. Google Flights Deals.
  if (has('deals')) {
    const deals = await serp.search('1-flights-deals', { engine: 'google_flights_deals', departure_id: 'YYZ', type: 1, adults: 1, currency, gl: 'ca', hl: 'en' });
    if (deals) { const d = deals.deals || [];
      summary['1-flights-deals'] = { ...status(deals), deals: d.length, countries: count(d, x => x.country), medianDiscountPct: median(d.map(x => x.discount_percentage)),
        medianPrice: median(d.map(x => x.price)), nights: count(d, x => Math.round((Date.parse(x.return_date) - Date.parse(x.outbound_date)) / 864e5)),
        stops: count(d, x => x.stops ?? 'unknown'), fields: [...new Set(d.flatMap(x => Object.keys(x)))],
        top: d.slice(0, 8).map(x => ({ name: x.name, country: x.country, price: x.price, usual: x.average_price, discountPct: x.discount_percentage,
          out: x.outbound_date, back: x.return_date, stops: x.stops })) }; }
  }

  // 2-4. Omio.
  const kinds = ['trains', 'buses', 'flights', 'ferries'];
  const omioSummary = r => {
    const all = kinds.flatMap(m => (r[m] || []).map(j => ({ mode: m, ...j })));
    const cheapest = m => { const v = (r[m] || []).map(j => j.price ?? j.total_price).filter(Number.isFinite); return v.length ? Math.min(...v) : null; };
    return { ...status(r), journeys: all.length, byMode: Object.fromEntries(kinds.map(m => [m, (r[m] || []).length])),
      cheapestByMode: Object.fromEntries(kinds.map(m => [m, cheapest(m)])), withBookingLink: all.filter(j => j.booking_link).length,
      carPooling: all.filter(j => j.car_pooling).length, fastest: all.slice().sort((a, b) => (a.total_duration ?? 1e9) - (b.total_duration ?? 1e9)).slice(0, 3)
        .map(j => ({ mode: j.mode, minutes: j.total_duration, price: j.price ?? j.total_price, company: j.company })), fields: [...new Set(all.flatMap(j => Object.keys(j)))] };
  };
  if (has('omio')) {
    const omioBase = { engine: 'omio', departure_id: omioFrom, arrival_id: omioTo, outbound_date: omioDate, currency, hl: 'en' };
    const o1 = await serp.search('2-omio-one-way-1-adult', { ...omioBase, adults: 1 });
    const o2 = await serp.search('3-omio-one-way-2-adults', { ...omioBase, adults: 2 });
    const o3 = await serp.search('4-omio-round-trip', { ...omioBase, adults: 1, return_date: plusDays(omioDate, nights) });
    if (o1) summary['2-omio-one-way-1-adult'] = omioSummary(o1);
    if (o2) summary['3-omio-one-way-2-adults'] = omioSummary(o2);
    if (o3) summary['4-omio-round-trip'] = omioSummary(o3);
    if (o1 && o2) {
      const key = j => `${j.departure_station?.time}|${j.arrival_station?.time}|${j.company}`;
      const one = new Map(kinds.flatMap(m => (o1[m] || []).map(j => [key(j), j.price])));
      const ratios = kinds.flatMap(m => (o2[m] || []).filter(j => one.has(key(j)) && one.get(key(j)) > 0).map(j => j.price / one.get(key(j))));
      const m = median(ratios);
      summary.omioPriceSemantics = { pairs: ratios.length, medianRatio: m, verdict: m == null ? 'undetermined' : m > 1.7 ? 'party total' : m < 1.3 ? 'per person' : 'unclear' };
    }
  }

  // 5-6. Booking.com, room level.
  const bookingSummary = r => {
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
  };
  if (has('booking')) {
    const bk1 = await serp.search('5-booking-hotels', { engine: 'booking', q: city, check_in_date: checkin, check_out_date: checkout, adults: 2, rooms: 1,
      sort_by: 'price', rating: 8, currency, hl: 'en-us', limit: 25 });
    const bk2 = await serp.search('6-booking-hostels', { engine: 'booking', q: city, check_in_date: checkin, check_out_date: checkout, adults: 1, rooms: 1,
      sort_by: 'price', rating: 8, nflt: 'ht_id=203', currency, hl: 'en-us', limit: 25 });
    if (bk1) summary['5-booking-hotels'] = bookingSummary(bk1);
    if (bk2) summary['6-booking-hostels'] = bookingSummary(bk2);
  }

  // 7. Expedia Hotels.
  if (has('expedia')) {
    const ex = await serp.search('7-expedia-hotels', { engine: 'expedia_hotels', q: city, check_in_date: checkin, check_out_date: checkout, adults: 2,
      sort_by: 'price_low_to_high', rating: 8, currency });
    if (ex) { const p = (ex.organic_results || []).filter(x => Number.isFinite(x.extracted_price));
      summary['7-expedia-hotels'] = { ...status(ex), properties: (ex.organic_results || []).length, priced: p.length, priceNotes: count(p, x => x.price_note || 'none'),
        medianTotal: median(p.map(x => x.extracted_price)), refundableHighlight: p.filter(x => /refundable/i.test(JSON.stringify(x.highlights || ''))).length,
        cheapest: p.sort((a, b) => a.extracted_price - b.extracted_price).slice(0, 5).map(x => ({ name: x.title, total: x.extracted_price, note: x.price_note,
          rating: x.rating, class: x.hotel_class })) }; }
  }

  if (dry) return;
  summary.requestsSent = serp.sent();
  fs.writeFileSync(path.join(serp.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`Sent ${serp.sent()} of at most ${max} SerpApi request(s). Local only, do not commit: ${serp.dir}`);
}
