'use strict';
// GV-TRIP-BANK-AIRPORT-001: which airport stands for a city code in the trip bank. The trip a customer sees carries the corrected airport of
// routing/airport-corrections.js (Buenos Aires: Ezeiza). The planner's city code alone does not say that, so the checker asked for
// Aeroparque, which is mostly domestic and regional, and its "no flight" then hid the trip for 36 hours.
// Only city codes are translated. A named airport (AEP) stays itself. No list of its own: a new correction applies here too.
const S = require('node:path').resolve(__dirname, '../..') + '/';
const { AIRPORT_CORRECTIONS, correctedAirport } = require('../routing/airport-corrections');

let byCode = null, byCity = null;
function read() {
  if (byCode) return; byCode = new Map(); byCity = new Map();
  for (const r of require('../../../data/unified-city-registry-1000.json').records || []) if (AIRPORT_CORRECTIONS[r.cityId]) { const code = r.origin?.providerLocationCode || r.origin?.preferredAirportCode; byCity.set(r.cityId, [code, r]); if (code) byCode.set(code, r); }
}
const main = code => require(S + 'domain/live-fares/ignav-live-fares').endpointCode({ code });
const corrected = (r, env) => r ? correctedAirport({ unifiedRegistry: r }, r.origin?.airportCodes, env) : null;

// The airport to ask a supplier for.
function airportFor(code, env = process.env) { read(); return corrected(byCode.get(code), env) || main(code); }

// What a saved answer is filed under: with the airport where the correction changes it, unchanged everywhere else. An answer saved
// for another airport is then simply not found.
const changed = (code, r, env) => { const a = corrected(r, env); return a && a !== main(code) ? a : ''; };
function placeKey(code, env = process.env) { read(); const a = byCode.has(code) && changed(code, byCode.get(code), env); return a ? `${code}:${a}` : code; }
function cityTag(cityId, env = process.env) { read(); const x = byCity.get(String(cityId).toLowerCase()); return x ? changed(...x, env) : ''; }

module.exports = { airportFor, placeKey, cityTag };
