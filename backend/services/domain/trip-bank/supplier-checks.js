'use strict';
// GV-REC-BREAKTHROUGH-010, for whole parties since GV-TRIP-BANK-PROD-002: the two questions the background checker asks a
// supplier, through the website's own adapters and offer rules: the cheapest usable flight of a day for this party, and the room
// the website would choose for a stay. One request per call, no retry. Returned: whole-party price, stops and times. No offer,
// hotel name, link or identifier.
const S = require('node:path').resolve(__dirname, '../..') + '/';
const { airportFor } = require('./airports');
const FARE = 'https://ignav.com/api/fares/one-way', RATES = 'https://api.liteapi.travel/v3.0/hotels/rates';
const REFUSED = new Set([401, 402, 403, 429]);

function one(url, send) { // exactly one request, to exactly one address
  let sent = 0; const seen = { sent: 0, status: null };
  return { seen, fetch: async (u, init) => { if (String(u) !== url || init?.method !== 'POST') throw Error('closed: address not allowed'); if (sent++) throw Error('closed: one request per check'); seen.sent = 1; const r = await send(u, init); seen.status = r.status; return r; } };
}
const refusal = s => { if (REFUSED.has(s)) throw Error('supplier refused: ' + s); };

async function checkLeg({ from, to, date, adults }, { env, key, fetch: send = globalThis.fetch }) {
  // City codes such as YTO or LON return no fares: ask for the airport the customer's own live check asks for (airports.js).
  const g = one(FARE, send), ignav = require(S + 'providers/flights/ignav/ignav'), usd = require(S + 'domain/pricing/budget-presentation').currencyToUsdRate;
  const r = await ignav.searchOneWay({ origin: airportFor(from, env), destination: airportFor(to, env), departureDate: date, adults, children: 0, currency: 'CAD' }, { env: { ...env, ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: key }, fetchFn: g.fetch, skipFareJoin: true, timeoutMs: 20000, quotaPurpose: 'trip-bank' });
  refusal(g.seen.status); if (!g.seen.sent) throw Error('closed: the request did not pass the gate');
  if (!r.ok) return { sent: g.seen.sent, retry: true, reason: String(r.reason || '').slice(0, 60) };
  const c = r.cheapest; if (!c) return { sent: g.seen.sent, none: true };
  const lands = Math.round((Date.parse(String(c.segments.at(-1)?.arriveLocal || '').slice(0, 10)) - Date.parse(date)) / 86400000);
  return { sent: g.seen.sent, usd: Math.round(c.partyTotalAmount * usd(c.currency) * 100) / 100, stops: c.stops, minutes: c.durationMinutes, lands: lands >= 0 ? lands : 1, observedAt: Date.parse(r.observedAt) || Date.now() };
}

async function checkStay({ city, country, checkin, nights, adults }, { env, key, fetch: send = globalThis.fetch }) {
  const g = one(RATES, send), { _internal: hotels } = require(S + 'domain/live-fares/nuitee-live-stays'), nuitee = require(S + 'providers/stays/nuitee/nuitee-hotel-708c'), usd = require(S + 'domain/pricing/budget-presentation').currencyToUsdRate;
  const e = { ...env, NUITEE_REQUIRE_FEE_EVIDENCE: 'on' }, checkout = new Date(Date.parse(checkin) + nights * 86400000).toISOString().slice(0, 10);
  const stop = { city, countryCode: country, nights, checkin, checkout }, tour = { startDate: checkin, stops: [stop], legs: [{ departureDate: checkin, arrivalDate: checkin }, { departureDate: checkout }] };
  const req = hotels.stopRequest(stop, 0, tour, { adults, passengers: adults, children: 0, currency: 'CAD' }, e, 'CAD');
  if (!req.body) return { sent: 0, none: true, reason: req.reason };
  let r; try { r = await nuitee.postJson(RATES, req.body, key, { env: e, fetch: g.fetch, timeoutMs: 12000, quotaPurpose: 'trip-bank' }); } catch (x) { if (/quota/.test(String(x.code))) throw Error('closed: ' + x.code); return { sent: g.seen.sent, retry: true, reason: 'no-answer' }; }
  refusal(g.seen.status); if (r.status !== 200) return { sent: g.seen.sent, retry: true, reason: 'status-' + r.status };
  const o = hotels.chooseOffer(r.payload || {}, 'CAD', { env: e, roomCount: req.body.occupancies.length, solo: adults <= 1, requirePrivateRoom: true, occupancies: req.body.occupancies, roomRejections: {}, feeRejections: {} });
  return o ? { sent: g.seen.sent, usd: Math.round(Number(o.effectiveAmount ?? o.amount) * usd('CAD') * 100) / 100 } : { sent: g.seen.sent, none: true };
}

module.exports = { checkLeg, checkStay, airportFor, FARE, RATES };
