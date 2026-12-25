'use strict';
// GV-REC-RELIABILITY-008: one search per process, on recorded fares, with real supplier prices (mode "live") or made-up
// supplier replies (mode "dry"). The production trip builder, supplier adapters, live-check limits, final guard and Explore
// handler run unchanged. Everything else is closed: no table, no storage, no booking address, and a hard request cap.
// The parent (handler.cjs) sends one message: { mode, query, flags, keys, cap, explore }. Keys are never logged or returned.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), { randomBytes } = require('node:crypto');
const root = process.env.GV_ROOT || path.resolve(__dirname, '../../..'), S = path.join(root, 'backend/services') + '/', D = S + 'domain/';
const ADDRESS = { 'https://ignav.com/api/fares/one-way': 'ignav', 'https://api.liteapi.travel/v3.0/hotels/rates': 'nuitee' };
const num = x => Number.isFinite(Number(x)) ? Number(x) : null;

// What a supplier said, in numbers only: enough to explain a refusal, no offer, link or identifier.
function describe(provider, body, text) {
  let j = null; try { j = JSON.parse(text); } catch (_) { return { unreadable: true }; }
  if (provider === 'ignav') {
    const list = Array.isArray(j?.itineraries) ? j.itineraries : [], prices = list.map(i => num(i?.price?.amount)).filter(x => x > 0).sort((a, b) => a - b);
    const cheapest = list.filter(i => num(i?.price?.amount) > 0).sort((a, b) => a.price.amount - b.price.amount)[0], seg = cheapest?.outbound?.segments || [];
    return { offers: list.length, cheapest: prices[0] ?? null, currency: cheapest?.price?.currency || null, stops: seg.length ? seg.length - 1 : null, arrives: String(seg.at(-1)?.arrival_time_local || seg.at(-1)?.arrival?.local_time || '').slice(0, 16) || null };
  }
  const rows = Array.isArray(j?.data) ? j.data : [], prices = rows.flatMap(h => (h.roomTypes || []).map(r => num(r?.offerRetailRate?.amount))).filter(x => x > 0).sort((a, b) => a - b);
  return { hotels: rows.length, cheapest: prices[0] ?? null, currency: body?.currency || null, code: num(j?.error?.code), sandbox: j?.sandbox === true };
}
const ask = (provider, b) => provider === 'ignav' ? { from: b.origin, to: b.destination, date: b.departure_date, adults: b.adults ?? null }
  : { city: b.cityName, country: b.countryCode, checkin: b.checkin, checkout: b.checkout, rooms: (b.occupancies || []).length };

// Dry mode: replies in the suppliers' own shape, so the real adapters are exercised without a request leaving the process.
function pretend(provider, b, price) {
  if (provider === 'ignav') {
    const long = price > 450, day = new Date(Date.parse(b.departure_date) + (long ? 864e5 : 0)).toISOString().slice(0, 10);
    return { observed_at: new Date().toISOString(), itineraries: [{ ignav_id: 'dry-run', price: { amount: price, currency: b.currency || 'CAD', status: 'verified' }, outbound: { segments: [{ marketing_carrier_code: 'GV', flight_number: '1', departure: { airport: b.origin, local_time: b.departure_date + 'T09:00:00' }, arrival: { airport: b.destination, local_time: day + 'T13:00:00' } }] } }] };
  }
  const n = Math.max(1, Math.round((Date.parse(b.checkout) - Date.parse(b.checkin)) / 864e5)), amount = 95 * n;
  return { data: [{ hotelId: 'lp1', roomTypes: [{ offerId: 'dry', offerRetailRate: { amount: amount * b.occupancies.length, currency: b.currency }, rates: b.occupancies.map((o, i) => ({ occupancyNumber: i + 1, name: 'Double Room', boardName: 'Room Only', adultCount: o.adults, childCount: 0,
    retailRate: { total: [{ amount, currency: b.currency }], taxesAndFees: [] }, cancellationPolicies: { refundableTag: 'RFN' } })) }] }], hotels: [{ id: 'lp1', name: 'Dry Run Hotel', rating: 8.1, city: b.cityName, country: b.countryCode }] };
}

function gate({ mode, cap, allowance = { cap }, sends, phase, realFetch }) {
  return async (url, init = {}) => {
    const provider = Object.hasOwn(ADDRESS, String(url)) ? ADDRESS[String(url)] : null;
    if (!provider || init.method !== 'POST') throw Error('closed: address not allowed');
    if (sends.length >= allowance.cap) throw Error('closed: request cap');
    const body = JSON.parse(init.body), row = { phase: phase.now, provider, ...ask(provider, body), status: null, ms: null }, t = Date.now(); sends.push(row);
    if (mode !== 'live') {
      row.dry = true; const reply = pretend(provider, body, phase.price(body)), text = JSON.stringify(reply);
      await new Promise(r => setTimeout(r, provider === 'ignav' ? 300 : 500));
      Object.assign(row, { status: 200, ms: Date.now() - t }, describe(provider, body, text));
      return { ok: true, status: 200, text: async () => text };
    }
    try {
      const r = await realFetch(url, init), text = await r.text();
      Object.assign(row, { status: r.status, ms: Date.now() - t }, describe(provider, body, text));
      return { ok: r.ok, status: r.status, text: async () => text };
    } catch (e) { Object.assign(row, { ms: Date.now() - t, failed: e.name === 'AbortError' ? 'stopped-waiting' : 'network' }); throw e; }
  };
}

// Recorded fare map: answers the planner's own reads. Writes are accepted and dropped.
function recorded(file) {
  const body = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')), packed = body.packedDates || {}, days = body.dates || {}, store = require(D + 'fare-map/fare-map-dates'), missing = new Set();
  const ttl = { N: String(Math.floor(Date.now() / 1000) + 86400) }, out = new Map();
  for (const k of new Set([...Object.keys(packed), ...Object.keys(days)])) { const [pair, m] = k.split('|'), [from, to] = pair.split('>'), g = from + '|' + m; if (!out.has(g)) out.set(g, []); out.get(g).push(to); }
  const item = (from, month, to) => { const k = from + '>' + to + '|' + month, rows = days[k], p = packed[k]; if (!rows?.length && !p) return null;
    return { pk: { S: `D#${from}#${month}` }, sk: { S: to }, d: { S: rows?.length ? store.pack(rows) : p.d }, observedAt: { S: rows?.[0]?.observedAt || p?.at || body.takenAt }, ttl }; };
  // The trip builder loads learned hotel prices and the hotel price index from the table itself and ignores maps handed to it,
  // so both must be answered here in the table's own format. Until this was added every search planned without them.
  const N = v => ({ N: String(v) }), learned = { pk: { S: 'MEM#hotel' }, sk: { S: 'ratios' } };
  for (const [id, m] of body.memory || []) { learned['r_' + id] = N(m.ratio); learned['n_' + id] = N(m.n); learned['t_' + id] = N(m.at); if (m.c > 0) { learned['q_' + id] = N(m.q); learned['c_' + id] = N(m.c); } }
  const index = (body.priceIndex || []).map(({ ttlMs, collectedAt, ...x }) => ({ pk: { S: 'PI#city' }, sk: { S: x.cityId }, summary: { S: JSON.stringify(x) }, collectedAt: { S: collectedAt }, ttl: N(Math.floor(ttlMs / 1000)) }));
  const dynamo = { async send(c) {
    const q = c?.input?.ExpressionAttributeValues?.[':pk']?.S, key = c?.input?.Key;
    if (q === 'PI#city') return { Items: index };
    if (key?.pk?.S === learned.pk.S) return { Item: learned };
    if (q?.startsWith('D#')) { const [, o, m] = q.split('#'); return { Items: (out.get(o + '|' + m) || []).map(to => item(o, m, to)).filter(Boolean) }; }
    if (key?.pk?.S?.startsWith('D#')) { const [, o, m] = key.pk.S.split('#'); return { Item: item(o, m, key.sk.S) || undefined }; }
    return {}; } };
  return { takenAt: body.takenAt, missing, options: { readRoutes: async (o, m) => { const v = body.partitions[o + '|' + m]; if (!v) missing.add(o + '|' + m); return v || []; }, dynamo,
    hotelRatios: new Map(body.memory), priceIndex: new Map(body.priceIndex.map(x => [x.cityId, x])), allowCityExpansion: true, verificationPool: true } };
}

// The trip bank for a test: its rows as they stand in the table ([{ pk, sk, at, v }], pk TBPASS#, TBLEG#, TBASK# or TBCTRL), read by the
// product's own memory module with every rule of production (36 hours, brake, failing checks). Nothing is written back. The December
// tests used the bank files of GV-TRIP-BANK-PROD-001; that reader and its builder are on branch release/trip-bank-prod-001.
function bankLoader(file, fareMap) {
  if (!file || !fs.existsSync(file)) return null;
  const rows = JSON.parse(fs.readFileSync(file, 'utf8')), item = r => ({ pk: { S: r.pk }, sk: { S: r.sk }, at: { N: String(r.at) }, v: { S: JSON.stringify(r.v) } });
  const dynamo = { async send(c) { const q = c?.input?.ExpressionAttributeValues?.[':pk']?.S, key = c?.input?.Key;
    if (/^TB/.test(q || '')) return { Items: rows.filter(r => r.pk === q).map(item) }; if (/^TB/.test(key?.pk?.S || '')) { const r = rows.find(x => x.pk === key.pk.S && x.sk === key.sk.S); return r ? { Item: item(r) } : {}; } return fareMap.send(c); } };
  return (home, options) => require(D + 'trip-bank/memory').load(home, { ...options, dynamo });
}

async function run({ mode, query, flags = {}, keys = {}, cap = 20, exploreCap = 0, explore = true, snapshot, settings, bank }) {
  const s = JSON.parse(fs.readFileSync(settings, 'utf8')), live = mode === 'live', realFetch = globalThis.fetch;
  if (live && !(keys.ignav && /^prod_/.test(keys.nuitee || ''))) throw Error('keys');
  const env = { ...s, ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_GENERATED_TOUR_651A: 'true', FARE_MAP_TABLE: 'recorded', FARE_MAP_OPPORTUNITY_CATALOGUE: 'off', FARE_MAP_REQUIRE_LIVE: 'true', FARE_MAP_SHOW_ESTIMATES: 'false', FARE_MAP_OLD_ENGINE_FALLBACK: 'false',
    ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: live ? keys.ignav : 'dry', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'handed-over', NUITEE_REQUIRE_FEE_EVIDENCE: 'on', NUITEE_WHITELABEL_DOMAIN: 'example.invalid', ...flags,
    // The Explore handler and booking evidence check these names; the key is random and dies with this process.
    AWS_LAMBDA_FUNCTION_NAME: 'globevoy-recommendations', BOOKING_EVIDENCE_SIGNING_KEY: randomBytes(32).toString('hex') };
  Object.assign(process.env, env);
  // The Explore handler refuses to work unless both spending guards are configured. The production ledger is out of reach here
  // on purpose, so the configuration is present for that check only and this test's own cap (gate) limits every request.
  for (const [p, extra] of [['IGNAV', { LINK_UNITS: '1', FARE_UNITS: '1' }], ['NUITEE', { POST_UNITS: '1' }]]) for (const [k, v] of Object.entries({ ENABLED: 'on', APPROVED: 'true', ACCOUNT: 'staging-paired-test', PERIOD: 'monthly', PERIOD_START: '2026-12-01T00:00:00Z', DAILY: '600', BILLING: '6000', WARN_PERCENT: '50,80,95', ...extra })) process.env[p + '_QUOTA_' + k] = v;
  process.env.IGNAV_CONTROL_TABLE = process.env.NUITEE_CONTROL_TABLE = 'not-reachable';
  const sends = [], phase = { now: 'search', price: () => 300 }; const allowance = { cap }; globalThis.fetch = gate({ mode, allowance, sends, phase, realFetch });
  const { getGeneratedTour } = require(D + 'tours/generated-tour'), selective = require(D + 'discovery/selective'), map = recorded(snapshot);
  const started = Date.now(), remaining = () => 88000 - (Date.now() - started); let telemetry = null;
  const inject = { env, dynamo: { async send() { return {}; } }, tripBankLoad: bankLoader(bank, map.options.dynamo) || undefined, fareMap: { env, now: Date.now(), ...map.options }, fareCache: false, getRemainingTimeInMillis: remaining,
    getSecretValue: async () => JSON.stringify({ apiKey: live ? keys.nuitee : 'prod_dry_run_not_a_key' }), onVerification: v => { telemetry = v; } };
  // Dry mode prices each flight from the plan's own scale, so some trips pass and some fail.
  phase.price = b => { let h = 7; for (const c of [b.origin, b.destination, b.departure_date].join('>')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 120 + h % 420; };
  const q = Object.fromEntries(Object.entries({ mode: 'generated-tour', recommendationScope: 'generated-multicity-tour', children: '0', tripLength: 'auto', adaptiveDuration: 'true', dateMode: 'flexible', flexible: 'true', pool: '1', poolShow: '3', seenRoutes: '[]', ...query }).map(([k, v]) => [k, String(v)]));
  const result = await getGeneratedTour({ ...q, __gvRequestOrigin687B: 'https://globevoy.com' }, { includeChoices: true, anonymousWeb: true, ...inject });
  const searchMs = Date.now() - started, search = telemetry, home = String(result?.requested?.origin?.countryCode || 'CA').toUpperCase();
  const cards = [...new Map([result?.tour, ...(result?.tours || [])].filter(Boolean).map(t => [t.tourId, t])).values()].map(t => card(t, home));
  let clicked = null; const ideas = result?.supplement?.explore?.ideas || [];
  if (explore && ideas.length) {
    // A customer's click on the first idea offered, if the requests left can cover its flights and stays with one spare.
    const idea = ideas[0], need = idea.stops.length * 2 + 2; clicked = { offered: ideas.length, trip: idea.stops.map(x => x.city), estimate: idea.estimate, currency: idea.currency };
    clicked.ideas = ideas.map(x => x.stops.map(c => c.city).join('>'));
    // exploreCap: an allowance of its own, so a search that used its 20 requests still gets its Explore check.
    if (exploreCap) allowance.cap = sends.length + exploreCap;
    if (allowance.cap - sends.length < need) clicked.result = 'not-clicked-request-cap';
    else { phase.now = 'explore'; const t = Date.now(); telemetry = null; const lines = [], info = console.info; console.info = (...a) => { if (a[0] === 'GV_EXPLORE_021') lines.push(JSON.parse(a[1])); };
      const r = await selective.handle({ rawPath: '/api/explore-selection', headers: { origin: 'https://globevoy.com', 'content-type': 'application/json' }, requestContext: { http: { method: 'POST' } }, body: JSON.stringify({ token: result.supplement.explore.token, key: idea.key }) },
        { getRemainingTimeInMillis: () => 88000 - (Date.now() - t) }, {}, (a, b) => getGeneratedTour(a, { ...b, ...inject, getRemainingTimeInMillis: () => 88000 - (Date.now() - t) }));
      console.info = info; const b = JSON.parse(r.body); Object.assign(clicked, { result: b.ok ? 'priced' : b.reason, code: lines[0]?.code || null, status: r.statusCode, ms: Date.now() - t, total: b.tour?.displayBudget?.lineItems?.exactTotal ?? null, card: b.ok ? card(b.tour, home) : null, attempts: telemetry?.attempts || [] }); }
  } else if (explore) clicked = { offered: 0, result: 'no-ideas' };
  return { ok: true, checkedBefore: result?.diagnostics?.checkedBeforeFirstRound ?? null, snapshotTakenAt: map.takenAt, reason: result?.reason || null, cards, searchMs, planMs: result?.diagnostics?.ms ?? null, pool: result?.diagnostics?.poolSize ?? null, built: result?.diagnostics?.requirementCheck || null, verification: search, explore: clicked, sends, missing: [...map.missing].slice(0, 400) };
}
function card(t, home) {
  const cc = t.stops.map(s => String(s.countryCode || '').toUpperCase()), b = t.displayBudget || {}, l = b.lineItems || {};
  return { route: t.stops.map(s => `${s.city} ${s.nights}n`).join(' > '), key: t.stops.map(s => s.cityId).join('>'), countries: cc, multiCity: cc.length > 1 && !cc.every(c => c === home), multiCountry: new Set(cc).size > 1, abroad: !cc.every(c => c === home),
    nights: t.stops.reduce((n, s) => n + s.nights, 0), dates: t.legs.map(x => x.departureDate), currency: b.currency || null, total: l.exactTotal ?? null, limit: b.usableTripBudget ?? null, flights: l.flights ?? null, hotels: l.hotels ?? l.stays ?? null,
    flightsLive: t.legs.every(x => x.liveFareVerified === true && x.providerDateEvidence?.sourceType === 'LIVE'), staysLive: t.stops.every(s => s.hotel?.livePriceVerified === true && s.hotel?.nuiteeLiveRate?.sourceType === 'LIVE'), checkedBefore: t.fareMap?.opportunity?.checkedBefore === true,
    stays: t.stops.map(s => ({ city: s.city, hotel: s.hotel?.name || null, rating: num(s.hotel?.rating), amount: num(s.hotel?.nuiteeLiveRate?.amount), payAtHotel: num(s.hotel?.nuiteeLiveRate?.payAtHotelAmount), live: s.hotel?.livePriceVerified === true })) };
}
module.exports = { run, gate, describe, pretend, recorded, ADDRESS };
if (require.main === module) process.once('message', async m => {
  let r; try { r = await run(m); } catch (e) { r = { ok: false, error: String(e.code || e.message).slice(0, 160) }; }
  process.send(r, () => process.exit(0));
});
