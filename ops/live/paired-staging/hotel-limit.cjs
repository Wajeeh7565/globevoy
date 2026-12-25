'use strict';
// GV-REC-RELIABILITY-008: what a shorter Nuitée search limit costs. Sends the live trip builder's own hotel request (same body,
// same offer rules, same 12 s client limit) with only `timeout` changed. One request per stay, no booking or offer-check address.
// Returns counts, times and prices; no offer, hotel name, link or key.
const fs = require('node:fs'), path = require('node:path');
const root = process.env.GV_ROOT || path.resolve(__dirname, '../../..'), S = path.join(root, 'backend/services') + '/';
const RATES = 'https://api.liteapi.travel/v3.0/hotels/rates', LIMITS = [10, 6], MAX_PER_CALL = 2;

async function run({ live, stays, key, settings, fetch: send = globalThis.fetch }) {
  if (live && !/^prod_/.test(key || '')) throw Error('keys');
  if (!Array.isArray(stays) || !stays.length || stays.length > MAX_PER_CALL || stays.some(s => !LIMITS.includes(s.limit))) throw Error('stays');
  const env = { ...JSON.parse(fs.readFileSync(settings, 'utf8')), NUITEE_REQUIRE_FEE_EVIDENCE: 'on', ...(stays[0].flags || {}) };
  const { _internal: hotels } = require(S + 'domain/live-fares/nuitee-live-stays'), nuitee = require(S + 'providers/stays/nuitee/nuitee-hotel-708c');
  let sent = 0;
  const gate = async (url, init) => { if (String(url) !== RATES || init?.method !== 'POST') throw Error('closed: address not allowed'); if (sent >= stays.length) throw Error('closed: request cap'); sent++; return send(url, init); };
  const rows = await Promise.all(stays.map(async s => {
    const query = { adults: s.adults, passengers: s.adults, children: 0, currency: 'CAD' }, tour = { startDate: s.checkin, stops: [], legs: [] };
    const stop = { city: s.city, countryCode: s.country, nights: s.nights, checkin: s.checkin, checkout: s.checkout }; tour.stops.push(stop);
    tour.legs.push({ departureDate: s.checkin, arrivalDate: s.checkin }, { departureDate: s.checkout });
    const out = { pair: s.pair, limit: s.limit, city: s.city, country: s.country, checkin: s.checkin, checkout: s.checkout, adults: s.adults }, req = hotels.stopRequest(stop, 0, tour, query, env, 'CAD');
    if (!req.body) return { ...out, sent: false, error: req.reason };
    if (req.body.checkin !== s.checkin || req.body.checkout !== s.checkout || req.body.timeout !== 10) return { ...out, sent: false, error: 'request-differs' };
    const t = Date.now();
    try {
      const r = await nuitee.postJson(RATES, { ...req.body, timeout: s.limit }, live ? key : 'prod_dry_run_not_a_key', { env, fetch: gate, timeoutMs: 12000 });
      const ms = Date.now() - t, data = Array.isArray(r.payload?.data) ? r.payload.data : [], n = req.body.occupancies.length;
      const pool = hotels.chooseOffer(r.payload || {}, 'CAD', { env, roomCount: n, solo: s.adults <= 1, requirePrivateRoom: true, occupancies: req.body.occupancies, roomRejections: {}, feeRejections: {}, all: true }) || [];
      const price = o => Number(o.effectiveAmount ?? o.amount), rated = pool.filter(o => Number(o.rating) >= 7), low = a => a.length ? Math.min(...a.map(price)) : null;
      return { ...out, sent: true, status: r.status, ms, hotels: data.length, usable: pool.length, usableRated7: rated.length, cheapest: low(pool), cheapestRated7: low(rated), sandbox: r.payload?.sandbox === true };
    } catch (e) { return { ...out, sent: true, status: null, ms: Date.now() - t, error: e.name === 'AbortError' || /timeout/.test(e.code || '') ? 'stopped-waiting' : String(e.code || e.message).slice(0, 60) }; }
  }));
  return { ok: true, sent, rows };
}
module.exports = { run, RATES, LIMITS, MAX_PER_CALL };
