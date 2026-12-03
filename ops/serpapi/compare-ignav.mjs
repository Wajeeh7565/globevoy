// GV-PROVIDER-RESEARCH (SerpApi): ONE Ignav one-way search for the same route, date, party and currency as
// the SerpApi trial's Google Flights request, compared itinerary by itinerary (matched on flight numbers).
// Cost: one Ignav request (US$0.002, within the 1,000 free). No booking-links request. Raw output stays in
// .cache/serpapi/ and must not be committed.
//
//   ENABLE_IGNAV_FLIGHTS=true IGNAV_API_KEY=<key> node ops/serpapi/compare-ignav.mjs --first-run .cache/serpapi/2026-12-03T04-21-18-737Z
//
// Prices move: the comparison is only like-for-like if this runs close in time to the SerpApi request.
// The output states the gap in hours.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ignav = require('../../backend/services/providers/flights/ignav/ignav.js');

const at = process.argv.indexOf('--first-run');
const firstRun = at > 0 ? process.argv[at + 1] : null;
if (!firstRun) { console.error('Pass --first-run <folder of the SerpApi trial>. No request was made.'); process.exit(2); }
const serp = JSON.parse(fs.readFileSync(path.join(firstRun, '2-flights-one-way.json'), 'utf8'));
if (!ignav.configured()) { console.error('Set ENABLE_IGNAV_FLIGHTS=true and IGNAV_API_KEY. No request was made.'); process.exit(2); }

const p = serp.params;
const route = { origin: p.departure_id, destination: p.arrival_id, departureDate: p.outbound_date, adults: Number(p.adults || 1), currency: p.currency };
const result = await ignav.searchOneWay(route);

const serpRows = [...(serp.best_flights || []), ...(serp.other_flights || [])].map(f => ({
  key: (f.flights || []).map(s => s.flight_number.replace(/\s+/g, '')).join('+'), price: f.price, minutes: f.total_duration,
  stops: (f.flights || []).length - 1 }));
const flightNo = s => s.flightNumber ? (/^[A-Z0-9]{2}\d/.test(s.flightNumber.replace(/\s+/g, '')) ? s.flightNumber.replace(/\s+/g, '') : `${s.carrierCode || ''}${s.flightNumber}`) : '?';
const ignavRows = (result.itineraries || []).filter(r => r.usableFare).map(r => ({ key: r.segments.map(flightNo).join('+'),
  price: r.partyTotalAmount, currency: r.currency, minutes: r.durationMinutes, stops: r.stops }));

const matched = serpRows.map(s => { const i = ignavRows.find(r => r.key === s.key);
  return { flights: s.key, serpapi: s.price, ignav: i?.price ?? null, diffPct: i ? Math.round((i.price / s.price - 1) * 1000) / 10 : null }; });
const firstRunAt = Date.parse(path.basename(firstRun).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z.*/, 'T$1:$2:$3.$4Z'));
const out = {
  route, ok: result.ok, reason: result.reason || null,
  hoursAfterSerpApi: Number.isFinite(firstRunAt) ? Math.round((Date.now() - firstRunAt) / 36e5 * 10) / 10 : null,
  serpapi: { itineraries: serpRows.length, cheapest: Math.min(...serpRows.map(r => r.price)) },
  ignav: { itineraries: (result.itineraries || []).length, usable: ignavRows.length, cheapest: ignavRows.length ? Math.min(...ignavRows.map(r => r.price)) : null,
    currency: ignavRows[0]?.currency || null },
  sameItineraries: matched.filter(m => m.ignav != null).length,
  onlyInSerpApi: matched.filter(m => m.ignav == null).map(m => m.flights),
  onlyInIgnav: ignavRows.filter(r => !serpRows.some(s => s.key === r.key)).map(r => `${r.key} ${r.price}`),
  matched
};
const file = path.join(firstRun, 'ignav-comparison.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
console.log(`One Ignav request sent. Local only, do not commit: ${file}`);
