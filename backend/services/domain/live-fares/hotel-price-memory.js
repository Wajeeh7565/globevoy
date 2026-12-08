'use strict';
// GV-HOTEL-MEMORY-001 — learn how real hotel prices compare with the planning model.
//
// The trip search picks trips with modelled hotel prices; real Nuitee prices are often
// 30-60% higher, so trips that fit on paper fail the live check. Every live hotel check
// now records, per city, how the real stay price compared with the model
// (ratio = live / modelled). The search then plans each city with its own learned ratio
// instead of the general margin.
//
// Storage: one item in the fare-map table (pk "MEM#hotel", sk "ratios"), one attribute
// per city: r_<cityId> = ratio (rolling average of the last ~5 checks), n_<cityId> =
// checks seen, t_<cityId> = last update (ms). Read once per search, cached 60 s.
// Any storage error is ignored: without learned ratios the search uses the margin.

const store = require('../fare-map/fare-map-store');

const PK = 'MEM#hotel', SK = 'ratios', CACHE_MS = 60 * 1000, READ_TIMEOUT_MS = 1000;
const MIN_RATIO = 0.6, MAX_RATIO = 3, WINDOW = 5, MAX_AGE_MS = 60 * 24 * 3600 * 1000;
let cached = null, pending = null;

const attr = cityId => String(cityId || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 120);
const clamp = r => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));

function client(options) { return options.dynamo || store._internal.client(options); }

function filterFreshMemory(map, now) {
  const out = new Map();
  if (!map) return out;
  for (const [id, entry] of map) {
    if (entry && Number.isFinite(entry.ratio) && now - Number(entry.at || 0) <= MAX_AGE_MS) {
      out.set(id, entry);
    }
  }
  return out;
}

// Map of attr(cityId) -> { ratio, n, at }. Always enforces MAX_AGE_MS at use time,
// including on warm-cache hits and failed-refresh fallback.
async function load(options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!store.tableName(env) || options.hotelMemory === false) return new Map();
  if (cached && now - cached.at < CACHE_MS && !options.fresh) return filterFreshMemory(cached.map, now);
  // A new Lambda copy needs over a second to open its first database connection: the
  // search waits at most READ_TIMEOUT_MS, and a slower read still fills the cache for
  // the next search on this copy.
  const parse = res => {
    const map = new Map();
    for (const [k, v] of Object.entries(res?.Item || {})) {
      if (!k.startsWith('r_')) continue;
      const id = k.slice(2), ratio = Number(v.N), n = Number(res.Item['n_' + id]?.N) || 1, at = Number(res.Item['t_' + id]?.N) || 0;
      // q_/c_ (GV-HOTEL-MEM-003, bayes mode): average and count of CLEAN observations only.
      const q = Number(res.Item['q_' + id]?.N), c = Number(res.Item['c_' + id]?.N) || 0;
      if (Number.isFinite(ratio) && now - at <= MAX_AGE_MS) map.set(id, { ratio: clamp(ratio), n, at, ...(c > 0 && Number.isFinite(q) ? { q: clamp(q), c } : {}) });
    }
    return map;
  };
  try {
    if (!pending) pending = client(options).send(store._internal.cmd('GetItemCommand', { TableName: store.tableName(env), Key: { pk: { S: PK }, sk: { S: SK } } }))
      .then(res => { const map = parse(res); cached = { at: now, map }; return map; })
      .catch(() => null).finally(() => { pending = null; });
    const map = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(null), READ_TIMEOUT_MS))]);
    return filterFreshMemory(map || cached?.map, now);
  } catch (_) { return filterFreshMemory(cached?.map, now); }
}

// Learned ratio for a city, or null.
function ratioFor(map, cityId) {
  const hit = map && map.get(attr(cityId));
  return hit ? hit.ratio : null;
}

// observations: [{ cityId, estimateUsd, liveUsd }] from one live hotel check.
// Saved with PutItem (the whole item), the same call the Lambda already makes for
// live flight prices, so no new permission is needed. Two searches saving at the same
// moment can lose one observation; that is fine for a rolling average.
async function record(observations = [], options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (!store.tableName(env) || options.hotelMemory === false) return 0;
  const map = new Map(await load({ ...options, fresh: true }));
  const mode = String(env.HOTEL_MEMORY_LEGACY || 'trust').trim().toLowerCase(), rawSince = String(env.HOTEL_MEMORY_CLEAN_SINCE || '').trim();
  const cleanSince = mode !== 'trust' && rawSince ? (/^\d+$/.test(rawSince) ? Number(rawSince) : Date.parse(rawSince)) || 0 : 0;
  const cleanSince2 = rawSince ? (/^\d+$/.test(rawSince) ? Number(rawSince) : Date.parse(rawSince)) || 0 : 0;
  let count = 0;
  for (const o of observations) {
    const est = Number(o?.estimateUsd), live = Number(o?.liveUsd), id = attr(o?.cityId);
    if (!id || !(est > 0) || !(live > 0)) continue;
    // GV-HOTEL-MEM-002: an entry last updated before HOTEL_MEMORY_CLEAN_SINCE (learned before
    // the budget-upgrade and property-fee fixes) keeps only a 0.25 weight against the new
    // observation, so one clean check replaces 80% of it instead of ~17%. Off unless the
    // setting is present (with HOTEL_MEMORY_LEGACY other than "trust").
    const obs = clamp(live / est), old = map.get(id);
    // GV-HOTEL-MEM-003 (HOTEL_MEMORY_LEGACY=bayes): clean observations go to their own
    // average (q_, c_); the old average (r_, n_) is frozen as legacy evidence, whatever its
    // timestamp, because an entry touched after the fix still carries its older checks.
    // HOTEL_MEMORY_CLEAN_TRACK=on (with CLEAN_SINCE) is the shadow step: clean checks are
    // counted the same way while planning and the old average keep today's rules, so the
    // calibration modes can be scored against checks they never saw before being switched on.
    const track = cleanSince2 > 0 && now >= cleanSince2 && (mode === 'bayes' || String(env.HOTEL_MEMORY_CLEAN_TRACK || '').trim().toLowerCase() === 'on');
    const clean = track ? (() => { const c = Math.min(WINDOW, old?.c || 0); return { q: Number((c && old?.q ? (old.q * c + obs) / (c + 1) : obs).toFixed(3)), c: (old?.c || 0) + 1 }; })() : (old?.c ? { q: old.q, c: old.c } : {});
    if (mode === 'bayes' && track) {
      map.set(id, { ratio: old ? old.ratio : obs, n: old ? old.n : 0, at: now, ...clean });
      count++; continue;
    }
    const legacy = old && cleanSince > 0 && Number(old.at || 0) < cleanSince;
    const n = legacy ? 0.25 : Math.min(WINDOW, old?.n || 0);
    map.set(id, { ...clean, ratio: Number((old ? (old.ratio * n + obs) / (n + 1) : obs).toFixed(3)), n: legacy ? 1 : (old?.n || 0) + 1, at: now });
    count++;
  }
  if (!count) return 0;
  const item = { pk: { S: PK }, sk: { S: SK }, savedAt: { N: String(now) } };
  for (const [id, v] of map) { item['r_' + id] = { N: String(v.ratio) }; item['n_' + id] = { N: String(v.n) }; item['t_' + id] = { N: String(v.at) }; if (v.c > 0) { item['q_' + id] = { N: String(v.q) }; item['c_' + id] = { N: String(v.c) }; } }
  try {
    await client(options).send(store._internal.cmd('PutItemCommand', { TableName: store.tableName(env), Item: item }));
    cached = { at: now, map };
  } catch (_) { /* best effort */ }
  return count;
}

module.exports = { load, record, ratioFor, _internal: { attr, clamp, reset: () => { cached = null; pending = null; } } };
