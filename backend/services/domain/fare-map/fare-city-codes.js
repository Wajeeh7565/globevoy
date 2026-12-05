'use strict';
// GV-REC-V2-V50: fares filed under the provider's city code instead of the market code.
//
// Travelpayouts files cached fares by its own city code (YMQ for Montreal, BJS for Beijing). For eleven
// eligible markets the registry's market code is a physical airport instead (YUL, PEK). Both engines key fares
// by market code, so those fares were dropped: the city had no Toronto fare evidence although the store held it.
//
// The mapping is explicit and keyed by the registry's stable cityId. Each entry was checked against the provider
// mapping (`provider-mappings-1000-668b.json`, `travelpayouts.physicalAirports[].cityCode`): every physical
// airport of the market belongs to that provider city, and the code is no other eligible market. Rejected
// candidates are listed in REJECTED with the reason, so that a later audit does not re-add them silently.
//
// Rows taken through this mapping keep their provenance: `fareDestinationCode` / `fareOriginCode` hold the code
// the provider used and `fareCodeKind` is 'city-code'. A city-code fare is an estimate for any airport of the
// city, never an exact physical-airport fare: where the same route and date also has a row under the market's own
// code, that exact row is kept and the city-code row is dropped. Direction, dates, observation times and sources
// are never changed. Returns are never mirrored here.
//
// FARE_MAP_METRO_FARE_IDENTITY: 'on' enables it in both engines (fare map and Planner V2); 'v2' in Planner V2 only;
// anything else (default) keeps the market-code-only behaviour. A city-code fare never seeds a mirrored return.

const FARE_CITY_CODES = Object.freeze({
  'montreal-ca': { market: 'YUL', cityCode: 'YMQ', airports: ['YUL', 'YHU', 'YMX'] },
  'washington-d-c-us': { market: 'DCA', cityCode: 'WAS', airports: ['DCA', 'IAD'] },
  'beijing-cn': { market: 'PEK', cityCode: 'BJS', airports: ['PEK', 'PKX', 'NAY'] },
  'reykjavik-is': { market: 'KEF', cityCode: 'REK', airports: ['KEF', 'RKV'] },
  'alexandria-eg': { market: 'HBE', cityCode: 'ALY', airports: ['HBE'] },
  'xi-an-cn': { market: 'XIY', cityCode: 'SIA', airports: ['XIY'] },
  'shanghai-cn': { market: 'PVG', cityCode: 'SHA', airports: ['PVG', 'SHA'] },
  'chengdu-cn': { market: 'TFU', cityCode: 'CTU', airports: ['CTU', 'TFU'] },
  'dakar-sn': { market: 'DSS', cityCode: 'DKR', airports: ['DSS', 'DKR'] },
  'belo-horizonte-br': { market: 'CNF', cityCode: 'BHZ', airports: ['CNF', 'PLU'] },
  'medan-id': { market: 'KNO', cityCode: 'MES', airports: ['KNO'] }
});

const REJECTED = Object.freeze({
  'bergamo-it': { code: 'MIL', reason: 'MIL is the Milan market; Bergamo is a separate destination' },
  'washington-d-c-us': { code: 'BWI', reason: 'BWI is the Baltimore market' },
  'boracay-ph': { code: 'KLO', reason: 'KLO is Kalibo, a separate registry city and gateway' },
  'flagstaff-us': { code: 'GCN', reason: 'GCN is Grand Canyon, a separate destination about 120 km away' },
  'goreme-tr': { code: 'ASR', reason: 'ASR is Kayseri, a separate city' }
});

const setting = env => String(env?.FARE_MAP_METRO_FARE_IDENTITY || '').trim().toLowerCase();
const enabled = (env = process.env, engine = 'fare-map') => setting(env) === 'on' || (engine === 'v2' && setting(env) === 'v2');

// rows: the search's candidate registry rows; codeOf: the engine's market-code function; exclude: codes that
// must never be remapped (the origin's home codes). Returns null when off or when nothing applies.
function resolver(rows, codeOf, env = process.env, exclude = [], engine = 'fare-map') {
  if (!enabled(env, engine)) return null;
  const markets = new Set((rows || []).map(codeOf).filter(Boolean));
  const skip = new Set(exclude);
  const toMarket = new Map(), aliasesOf = new Map();
  for (const r of rows || []) {
    const entry = FARE_CITY_CODES[r?.unifiedRegistry?.cityId];
    if (!entry || codeOf(r) !== entry.market) continue;
    if (markets.has(entry.cityCode) || skip.has(entry.cityCode) || skip.has(entry.market)) continue;
    toMarket.set(entry.cityCode, entry.market);
    aliasesOf.set(entry.market, [entry.cityCode]);
  }
  if (!toMarket.size) return null;
  return { toMarket, aliases: c => aliasesOf.get(c) || [], market: c => toMarket.get(c) || c, isAlias: c => toMarket.has(c) };
}

// Normalise fare rows: city-code endpoints become the market code, with provenance kept. A city-code row is
// dropped when the same origin, destination and date has an exact market-code row, and only the cheapest
// city-code row is kept per origin, destination and date (no duplicate candidates from aliases).
function normalizeRows(rows, res, stats = null) {
  if (!res || !Array.isArray(rows) || !rows.length) return rows;
  const out = [], exact = new Set(), best = new Map();
  const key = f => f.origin + '>' + f.destination + '@' + (f.departureDate || f.month || '');
  for (const f of rows) {
    const d = res.toMarket.get(f?.destination), o = res.toMarket.get(f?.origin);
    if (!d && !o) { out.push(f); exact.add(key(f)); continue; }
    const g = { ...f, ...(d ? { destination: d, fareDestinationCode: f.destination } : {}), ...(o ? { origin: o, fareOriginCode: f.origin } : {}), fareCodeKind: 'city-code' };
    const k = key(g), cur = best.get(k);
    if (!cur || Number(g.priceUsd) < Number(cur.priceUsd)) best.set(k, g);
  }
  let used = 0, droppedForExact = 0, collapsed = 0;
  const seen = rows.length - out.length;
  for (const [k, g] of best) { if (exact.has(k)) { droppedForExact++; continue; } out.push(g); used++; }
  collapsed = seen - used - droppedForExact;
  if (stats) { stats.cityCodeRows = (stats.cityCodeRows || 0) + seen; stats.cityCodeUsed = (stats.cityCodeUsed || 0) + used;
    stats.cityCodeDroppedForExact = (stats.cityCodeDroppedForExact || 0) + droppedForExact; stats.cityCodeCollapsed = (stats.cityCodeCollapsed || 0) + collapsed; }
  return out;
}

module.exports = { FARE_CITY_CODES, REJECTED, enabled, resolver, normalizeRows };
