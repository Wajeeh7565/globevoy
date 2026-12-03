// Re-run the Google Flights vs Ignav comparison of a finished flight follow-up with the fixed
// matcher (flight-match.mjs). No provider request is made: it reads the folder's raw Google
// response and summary.json, and writes reprocessed-match.json next to them (local only).
//
//   node ops/serpapi/reprocess-flight-follow-up.mjs .cache/serpapi/2026-12-03T04-49-42-867Z-flight-follow-up
//
// The first follow-up summary kept Ignav itineraries only as "<flight numbers> <price>" strings, so
// for that run Ignav segments carry flight numbers (and carriers where present) but no airports or
// departure times: matches are reported as 'flight-numbers-only'. Runs made with the fixed
// follow-up.mjs keep Ignav's airports and times and are matched in full.
import fs from 'node:fs';
import path from 'node:path';
import { googleSegments, parseFlightNumber, matchItineraries } from './flight-match.mjs';

const dir = process.argv[2];
if (!dir) { console.error('Pass the flight follow-up folder.'); process.exit(2); }
const google = JSON.parse(fs.readFileSync(path.join(dir, '5-flights-one-way.json'), 'utf8'));
const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
const cmp = summary['5-flights-vs-ignav'] || {};

const googleRows = [...(google.best_flights || []), ...(google.other_flights || [])]
  .map(o => ({ segments: googleSegments(o), price: o.price })).sort((a, b) => a.price - b.price);

// Ignav rows: full segments if this summary has them (fixed script), else rebuilt from the strings.
let ignavRows = cmp.ignav?.rows;
if (!Array.isArray(ignavRows)) {
  const strings = [...(cmp.onlyInIgnav || []), ...((cmp.matched || []).filter(m => m.ignav != null).map(m => `${m.flights} ${m.ignav}`))];
  ignavRows = strings.map(s => { const [flights, price] = s.split(' ');
    return { segments: flights.split('+').map(f => ({ ...parseFlightNumber(f), from: null, to: null, depart: null })), price: Number(price) }; });
}

const result = matchItineraries(googleRows, ignavRows);
const out = {
  source: dir, reprocessedAt: new Date().toISOString(), providerRequests: 0,
  google: { itineraries: googleRows.length, cheapest: googleRows[0]?.price ?? null },
  ignav: { itineraries: ignavRows.length, cheapest: Math.min(...ignavRows.map(r => r.price)) },
  sameItineraries: result.matched.length,
  samePrice: result.matched.filter(m => m.bMinusAPct === 0).length,
  verification: [...new Set(result.matched.map(m => m.verified.level))],
  matched: result.matched.map(m => ({ flights: m.flights, google: m.a, ignav: m.b, ignavMinusGooglePct: m.bMinusAPct, verified: m.verified })),
  onlyInGoogle: result.onlyInA, onlyInIgnav: result.onlyInB
};
fs.writeFileSync(path.join(dir, 'reprocessed-match.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
