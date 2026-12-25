'use strict';
// GV-TRIP-BANK-PROD-002: what the background checker knows before it asks a supplier anything: the fares GlobeVoy already saves
// for planning (the cheapest date of a month for nearly every route, many dates for some), the dated price calendar while it is
// fresh, the hotel price index and the learned hotel levels. Reading it costs no supplier request. Only the bank's own 61 cities
// are read (backend/data/trip-bank-cities.json).
const S = require('node:path').resolve(__dirname, '..') + '/', CITIES = require('../../../data/trip-bank-cities.json').cities;

// calendar and saved: rows { from, to, date, priceUsd, observedAt, source } under any airport or city code.
function world({ origin, calendar = [], saved = [], priceIndex, memory = new Map(), ids = CITIES }) {
  const W = require(S + 'opportunities/opportunity-world'), all = W.buildCities(priceIndex).cities, wanted = new Set(ids), cities = new Map([...all].filter(([, c]) => !wanted.size || wanted.has(c.cityId)));
  // The calendar speaks airports, the city list one code per city.
  const group = new Map(); for (const r of require('../../../data/unified-city-registry-1000.json').records || []) { const o = r.origin || {}, id = o.providerLocationCode || o.preferredAirportCode; for (const c of [o.providerLocationCode, o.preferredAirportCode, ...(o.airportCodes || [])]) if (c && !group.has(c)) group.set(c, id); }
  const metro = c => group.get(c) || c, codeOf = {}; for (const c of cities.keys()) codeOf[metro(c)] = c; for (const h of origin.codes) codeOf[metro(h)] = origin.homeCode;
  const code = c => codeOf[metro(c)], rows = []; for (const f of [...calendar, ...saved]) { const from = code(f.from), to = code(f.to); if (from && to && f.priceUsd > 0) rows.push({ ...f, from, to }); }
  // Learned hotel prices, as the website applies them: how the real price of a city compares with the plan.
  const stayLevel = new Map(), planned = new Map([...cities.values()].map(c => [c.cityId, c.nightlyUsd])), nightly = require(S + 'routing/global-route-graph')._internal.nightlyUsd;
  for (const r of require(S + 'fare-map/fare-map-optimizer')._internal.rows()) { const id = r.unifiedRegistry?.cityId, m = memory.get(String(id).replace(/-/g, '_')); if (planned.has(id) && m?.n >= 3) stayLevel.set(id, Math.min(3, Math.max(0.3, nightly(r) * m.ratio / planned.get(id)))); }
  return { origin, cities, rows, stayLevel };
}

// Live inputs, read only. The calendar may be missing or old: the saved fares then carry the plan on their own.
async function load({ env = process.env, dynamo, origin, months, now = Date.now(), calendar } = {}) {
  const store = require(S + 'fare-map/fare-map-store'), dates = require(S + 'fare-map/fare-map-dates'), [priceIndex, memory, cells] = await Promise.all([require(S + 'pricing/hotel-price-index/store').loadAll({ env, dynamo, fresh: true }), require(S + 'live-fares/hotel-price-memory').load({ env, dynamo, fresh: true }),
    Promise.resolve(calendar || require(S + 'calendar/calendar-store').storeFromEnv(env)).then(store => store?.load('YTO')).then(r => r?.matrix.toJSON().cells || []).catch(() => [])]);
  const cities = require(S + 'opportunities/opportunity-world').buildCities(priceIndex).cities, codes = [...cities.values()].filter(c => CITIES.includes(c.cityId)).map(c => c.code);
  // Homeward and connecting flights can fall in the month after.
  const wanted = [...new Set(months.flatMap(m => [m, new Date(Date.parse(m + '-01') + 40 * 86400000).toISOString().slice(0, 7)]))], sources = [(c, m) => store.readRoutesFrom(c, m, { env, dynamo, nowMs: now, maxPages: 2, limit: 1000, includeDated: true }), (c, m) => dates.readDatePassFrom(c, m, { env, dynamo, nowMs: now, limit: 400 })];
  const keys = [...new Set([...origin.codes, ...codes])].flatMap(c => wanted.flatMap(m => sources.map(read => [read, c, m]))), saved = []; let failed = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { for (let k; (k = keys.pop());) for (const r of await k[0](k[1], k[2]).catch(() => { failed++; return []; })) if (r.departureDate) saved.push({ from: r.origin, to: r.destination, date: r.departureDate, priceUsd: r.priceUsd, stops: r.stops, durationMinutes: r.durationMinutes, observedAt: r.observedAt, source: r.source }); }));
  if (!saved.length) throw Error('inputs: no saved fares');
  const newest = cells.reduce((n, f) => Math.max(n, Date.parse(f.observedAt) || 0), 0);
  return { ...world({ origin, calendar: cells, saved, priceIndex, memory }), stats: { savedFares: saved.length, unreadable: failed, calendarAgeDays: newest ? Math.round((now - newest) / 8640000) / 10 : null } };
}

module.exports = { world, load, CITIES };
