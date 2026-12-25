'use strict';
// GV-TRIP-BANK-PROD-001: what the trip bank builder knows before it asks a supplier anything: the dated price calendar, the saved
// fares, the hotel price index and the learned hotel levels. All of it is data GlobeVoy already holds; reading it costs no request.
const S = require('node:path').resolve(__dirname, '..') + '/';

function world({ fares, snapshot }) {
  const W = require(S + 'opportunities/opportunity-world'), origin = W.resolveOrigin('Toronto (YYZ)'), { cities } = W.buildCities(new Map(snapshot.priceIndex.map(x => [x.cityId, x])));
  // The calendar speaks airports, the city list one code per city.
  const group = new Map(); for (const r of require('../../../data/unified-city-registry-1000.json').records || []) { const o = r.origin || {}, id = o.providerLocationCode || o.preferredAirportCode; for (const c of [o.providerLocationCode, o.preferredAirportCode, ...(o.airportCodes || [])]) if (c && !group.has(c)) group.set(c, id); }
  const metro = c => group.get(c) || c, codeOf = {};
  for (const c of cities.keys()) codeOf[metro(c)] = c; for (const h of origin.codes) codeOf[metro(h)] = origin.homeCode;
  const code = c => codeOf[metro(c)] || c, rows = fares.map(f => ({ ...f, from: code(f.from), to: code(f.to) }));
  for (const list of Object.values(snapshot.partitions || {})) for (const f of list) if (f.priceUsd > 0) rows.push({ from: code(f.origin), to: code(f.destination), date: f.departureDate, priceUsd: f.priceUsd, observedAt: f.observedAt, source: 'travelpayouts-cached' });
  // Learned hotel prices, as the website applies them: how the real price of a city compares with the plan.
  const learned = new Map(snapshot.memory || []), stayLevel = new Map(), planned = new Map([...cities.values()].map(c => [c.cityId, c.nightlyUsd])), nightly = require(S + 'routing/global-route-graph')._internal.nightlyUsd;
  for (const r of require(S + 'fare-map/fare-map-optimizer')._internal.rows()) { const id = r.unifiedRegistry?.cityId, m = learned.get(String(id).replace(/-/g, '_')); if (planned.has(id) && m?.n >= 3) stayLevel.set(id, Math.min(3, Math.max(0.3, nightly(r) * m.ratio / planned.get(id)))); }
  return { origin, cities, rows, stayLevel };
}


// Live inputs for the daily job, read only.
async function load({ env = process.env, months, now = Date.now(), calendar, dynamo } = {}) {
  const W = require(S + 'opportunities/opportunity-world'), dates = require(S + 'fare-map/fare-map-store');
  const origin = W.resolveOrigin('Toronto (YYZ)'), priceIndex = await require(S + 'pricing/hotel-price-index/store').loadAll({ env, dynamo, fresh: true }), memory = await require(S + 'live-fares/hotel-price-memory').load({ env, dynamo, fresh: true });
  const store = calendar || require(S + 'calendar/calendar-store').storeFromEnv(env); if (!store) throw Error('inputs: no calendar storage');
  const { matrix } = await store.load('YTO'), fares = matrix.toJSON().cells, { cities } = W.buildCities(priceIndex);
  // Saved fares, one partition per place and month. Homeward and connecting flights can fall in the month after.
  const wanted = [...new Set(months.flatMap(m => [m, new Date(Date.parse(m + '-01') + 40 * 86400000).toISOString().slice(0, 7)]))], keys = [origin.homeCode, ...cities.keys()].flatMap(c => wanted.map(m => [c, m])), partitions = {};
  await Promise.all(Array.from({ length: 8 }, async () => { for (let k; (k = keys.pop());) { const rows = await dates.readRoutesFrom(k[0], k[1], { env, dynamo, nowMs: now, maxPages: 4 }).catch(() => []); if (rows.length) partitions[k.join('|')] = rows; } }));
  const newest = fares.reduce((n, f) => Math.max(n, Date.parse(f.observedAt) || 0), 0), usable = fares.filter(f => now - Date.parse(f.observedAt) <= 30 * 86400000 && months.includes(String(f.date).slice(0, 7))).length;
  return { ...world({ fares, snapshot: { priceIndex: [...priceIndex.values()], memory: [...memory], partitions } }), stats: { calendarCells: fares.length, usableCells: usable, calendarAgeDays: newest ? Math.round((now - newest) / 8640000) / 10 : null, partitions: Object.keys(partitions).length } };
}

module.exports = { world, load };
