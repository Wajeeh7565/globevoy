'use strict';
// GV-FLIGHT-MEM-001: what live flight prices turned out to be, compared with the price the
// planner used for the same leg (FARE_MAP_FLIGHT_CALIBRATION=learn|on; off by default).
//
// Why: the planner prices flights from cached fares (Travelpayouts' cheapest observed price per
// route and month), while the live check prices what can be sold now. On 84 live-verified
// route-dates (analytics, Nov 28-29, 2026) live was a median 1.89x the cached fare (1.64x when
// the cache had that exact date); 87% of legs were more than 15% above it. Trips planned at
// 92-100% of the protected budget then failed the live check (21 of 28 checks on Nov 29).
//
// Learned per route (planner codes, e.g. YTO>MEX) and per bucket:
//   leg type   first | between | home
//   date       cached (a real cached date) | estimated (the planner estimated the date)
//   distance   short (< 1,500 km) | medium (< 5,000 km) | long
// ratio = live leg price / planned leg price, clamped 0.5-4, rolling average of the last 8.
// Storage: one item in the fare-map table (pk "MEM#flight", sk "ratios"), like hotel memory.

const store = require('../fare-map/fare-map-store');
const PK = 'MEM#flight', SK = 'ratios', CACHE_MS = 60 * 1000, READ_TIMEOUT_MS = 1000, WINDOW = 8;
const MIN_RATIO = 0.5, MAX_RATIO = 4, MAX_AGE_MS = 30 * 24 * 3600 * 1000;
let cached = null, pending = null;

const clamp = r => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));
const mode = env => { const v = String(env?.FARE_MAP_FLIGHT_CALIBRATION || '').trim().toLowerCase(); return v === 'on' || v === 'learn' ? v : null; };
const code = c => String(c || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
function legType(index, count) { return index === 0 ? 'first' : index === count - 1 ? 'home' : 'between'; }
function distanceBand(km) { const d = Number(km) || 0; return d < 1500 ? 'short' : d < 5000 ? 'medium' : 'long'; }
// Keys for one planned leg (the planner's own leg object: index in the trip, distance, evidence).
function keysFor(leg, index, count) {
  const ev = leg?.providerDateEvidence || {}, est = ev.dateEstimated ? 'e' : 'c';
  const bucket = `b_${legType(index, count)}_${est}_${distanceBand(leg?.distanceKm)}`;
  const from = code(ev.origin || leg?.from?.code || leg?.from?.airportCode), to = code(ev.destination || leg?.to?.code || leg?.to?.airportCode);
  return { bucket, route: from && to ? `r_${from}_${to}_${est}` : null };
}
function client(options) { return options.dynamo || store._internal.client(options); }

// Map of key -> { ratio, n, at }.
async function load(options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!mode(env) || !store.tableName(env)) return new Map();
  if (cached && now - cached.at < CACHE_MS && !options.fresh) return cached.map;
  const parse = res => {
    const map = new Map();
    for (const [k, v] of Object.entries(res?.Item || {})) {
      if (!k.startsWith('x_')) continue;
      const id = k.slice(2), ratio = Number(v.N), n = Number(res.Item['n_' + id]?.N) || 1, at = Number(res.Item['t_' + id]?.N) || 0;
      if (Number.isFinite(ratio) && now - at <= MAX_AGE_MS) map.set(id, { ratio: clamp(ratio), n, at });
    }
    return map;
  };
  try {
    if (!pending) pending = client(options).send(store._internal.cmd('GetItemCommand', { TableName: store.tableName(env), Key: { pk: { S: PK }, sk: { S: SK } } }))
      .then(res => { const map = parse(res); cached = { at: now, map }; return map; })
      .catch(() => null).finally(() => { pending = null; });
    const map = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(null), READ_TIMEOUT_MS))]);
    return map || cached?.map || new Map();
  } catch (_) { return cached?.map || new Map(); }
}

// observations: [{ leg, index, count, plannedUsd, liveUsd }] from one live flight check (party totals).
async function record(observations = [], options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!mode(env) || !store.tableName(env)) return 0;
  const map = new Map(await load({ ...options, fresh: true }));
  let count = 0;
  for (const o of observations) {
    const planned = Number(o?.plannedUsd), live = Number(o?.liveUsd);
    if (!(planned > 0) || !(live > 0)) continue;
    const r = clamp(live / planned), { bucket, route } = keysFor(o.leg, o.index, o.count);
    for (const k of [bucket, route].filter(Boolean)) {
      const old = map.get(k), n = Math.min(WINDOW, old?.n || 0);
      map.set(k, { ratio: Number((old ? (old.ratio * n + r) / (n + 1) : r).toFixed(3)), n: (old?.n || 0) + 1, at: now });
    }
    count++;
  }
  if (!count) return 0;
  const item = { pk: { S: PK }, sk: { S: SK }, savedAt: { N: String(now) } };
  for (const [k, v] of map) { item['x_' + k] = { N: String(v.ratio) }; item['n_' + k] = { N: String(v.n) }; item['t_' + k] = { N: String(v.at) }; }
  try {
    await client(options).send(store._internal.cmd('PutItemCommand', { TableName: store.tableName(env), Item: item }));
    cached = { at: now, map };
  } catch (_) { /* best effort */ }
  return count;
}

// Planning level for one leg: the route's own ratio, blended with its bucket (or the prior)
// by evidence (weight n / (n + 3)); the bucket itself blends with the prior the same way.
// prior: FARE_MAP_FLIGHT_PRIOR (default 1.6, the measured median above; 1-3).
function levelFor(map, leg, index, count, env = process.env) {
  const p = Number(env.FARE_MAP_FLIGHT_PRIOR), prior = Number.isFinite(p) && p >= 1 && p <= 3 ? p : 1.6;
  const { bucket, route } = keysFor(leg, index, count), b = map?.get?.(bucket), r = route ? map?.get?.(route) : null;
  const blend = (hit, base) => hit ? (Math.min(WINDOW, hit.n) * hit.ratio + 3 * base) / (Math.min(WINDOW, hit.n) + 3) : base;
  return clamp(blend(r, blend(b, prior)));
}

module.exports = { load, record, levelFor, mode, _internal: { keysFor, legType, distanceBand, clamp, reset: () => { cached = null; pending = null; } } };
