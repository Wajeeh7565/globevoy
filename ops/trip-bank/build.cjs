#!/usr/bin/env node
'use strict';
// GV-REC-BREAKTHROUGH-010 trip bank builder (operator tool; not scheduled, not used by the website).
//
//   node ops/trip-bank/build.cjs --fares <calendar.json.gz> --snapshot <recorded map.json.gz> --settings <non-secret settings.json> --months 2027-01,2027-02
//       plan: lists the needs, the trips on paper and the most it may spend. Sends nothing.
//   ... --run --approved-by <name> --version <isolated staging version> --out <folder>
//       real: every question goes to one published staging version (paired-staging/handler.cjs, mode "check"), which holds the
//       keys and closes itself at its end time. The bank is written to a local folder in the catalogue's own format.
//
// Hard caps: 400 flight requests (US$0.80 at US$0.002) and 600 hotel requests. No retry; the first refusal stops the run and
// nothing is published from it. Toronto only, because only Toronto has a dated price calendar today.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const S = path.resolve(__dirname, '../../backend/services/domain') + '/';
const CAPS = { flights: 400, stays: 600 }, USD_PER_FLIGHT = 0.002;
// How much each budget (C$) counts when the builder chooses what to check next; one traveller counts more than two.
const BUDGETS = { 2000: 200, 2500: 130, 3000: 60, 4000: 60, 5000: 40 };
const needsFor = months => months.flatMap(month => Object.entries(BUDGETS).flatMap(([b, w]) => [1, 2].map(adults => ({ month, budgetUsd: b * 0.735, adults, weight: w * (adults === 1 ? 0.8 : 0.2) }))));
const gunzip = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));

function world({ fares, snapshot, settings }) {
  for (const [k, v] of Object.entries(settings || {})) if (!/KEY|SECRET|TOKEN/.test(k) && process.env[k] === undefined) process.env[k] = String(v); // the same city list the website uses
  const W = require(S + 'opportunities/opportunity-world'), origin = W.resolveOrigin('Toronto (YYZ)'), { cities } = W.buildCities(new Map(snapshot.priceIndex.map(x => [x.cityId, x])));
  // The calendar speaks airports, the city list one code per city.
  const group = new Map(); for (const r of require('../../backend/data/unified-city-registry-1000.json').records || []) { const o = r.origin || {}, id = o.providerLocationCode || o.preferredAirportCode; for (const c of [o.providerLocationCode, o.preferredAirportCode, ...(o.airportCodes || [])]) if (c && !group.has(c)) group.set(c, id); }
  const metro = c => group.get(c) || c, codeOf = {};
  for (const c of cities.keys()) codeOf[metro(c)] = c; for (const h of origin.codes) codeOf[metro(h)] = origin.homeCode;
  const code = c => codeOf[metro(c)] || c, rows = fares.map(f => ({ ...f, from: code(f.from), to: code(f.to) }));
  for (const list of Object.values(snapshot.partitions || {})) for (const f of list) if (f.priceUsd > 0) rows.push({ from: code(f.origin), to: code(f.destination), date: f.departureDate, priceUsd: f.priceUsd, observedAt: f.observedAt, source: 'travelpayouts-cached' });
  return { origin, cities, rows };
}

// ask(payload) -> the wrapper's answer. Kept separate so tests can answer without a network.
async function run({ origin, cities, rows, needs, ask, caps = CAPS, now = Date.now(), mode = 'check', log = () => {} }) {
  const count = { flights: 0, stays: 0 }, B = require(S + 'trip-bank/trip-bank');
  const question = async (kind, body) => {
    if (count[kind] >= Math.min(caps[kind], CAPS[kind])) throw Error('request cap'); count[kind]++;
    const r = await ask({ test: 'GV-008', mode, ...body }); if (!r?.ok) throw Error('stopped: ' + String(r?.error || 'no answer').slice(0, 80));
    if ((count.flights + count.stays) % 50 === 0) log(`${count.flights} flight and ${count.stays} hotel requests`); return r;
  };
  const built = await B.build({ origin, cities, fares: rows, needs, now, options: { flightRequests: Math.min(caps.flights, CAPS.flights), stayRequests: Math.min(caps.stays, CAPS.stays), fareMaxAgeMs: 30 * 86400000 },
    checkLeg: async l => { const r = await question('flights', { leg: l }); return r.retry ? { retry: true } : r.none ? null : r; },
    checkStay: async s => { const r = await question('stays', { stay: { city: s.city.name, country: s.city.countryCode, checkin: s.checkin, nights: s.nights, adults: s.adults } }); return r.retry ? { retry: true } : r.none ? null : { usd: r.usd }; } });
  return { ...built, count };
}

async function publish(folder, { origin, cities, groups }, now = Date.now()) {
  const store = require(S + 'opportunities/opportunity-catalogue-store'), day = 86400000;
  const body = store.serialize({ origin, cities, groups, now, stats: {}, inputs: { source: 'trip-bank' }, freshness: { dailyMaxAgeMs: 2 * day, monthlyMaxAgeMs: 2 * day } });
  return store.catalogueStore(store.fileBackend(folder), { prefix: 'trip-bank' }).publish(body, { now });
}

module.exports = { CAPS, BUDGETS, needsFor, world, run, publish };

if (require.main === module) (async () => {
  const argv = process.argv.slice(2), opt = (n, d = null) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; }, months = String(opt('--months', '')).split(',').filter(m => /^\d{4}-\d{2}$/.test(m));
  if (!opt('--fares') || !opt('--snapshot') || !opt('--settings') || !months.length) throw Error('see the header');
  const w = world({ fares: gunzip(opt('--fares')).cells, snapshot: gunzip(opt('--snapshot')), settings: JSON.parse(fs.readFileSync(opt('--settings'), 'utf8')) }), needs = needsFor(months);
  if (!argv.includes('--run')) {
    const B = require(S + 'trip-bank/trip-bank');
    for (const month of months) { const l = B.listTrips({ ...w, fares: w.rows, month, capUsd: 5000 * 0.735 * 0.9, now: Date.now(), options: { ...B.DEFAULTS, fareMaxAgeMs: 30 * 86400000 } }); console.log(month, l.trips.length, 'multi-city trips on paper,', new Set(l.trips.flatMap(t => t.order)).size, 'cities'); }
    return console.log(`${needs.length} needs. At most ${CAPS.flights} flight requests (US$${(CAPS.flights * USD_PER_FLIGHT).toFixed(2)}) and ${CAPS.stays} hotel requests. Nothing was sent.`);
  }
  if (!opt('--approved-by') || !/^\d+$/.test(opt('--version', '')) || !opt('--out')) throw Error('refused: --approved-by, --version and --out are required');
  const { invoke } = require('../live/paired-staging/invoke.cjs');
  const r = await run({ ...w, needs, log: console.log, ask: async p => { const x = await invoke(opt('--version'), JSON.stringify(p)); return x.status === 200 && !x.err ? JSON.parse(x.body) : { ok: false, error: 'function ' + x.status }; } });
  console.log(JSON.stringify(r.report)); console.log(await publish(path.resolve(opt('--out')), { origin: w.origin, cities: w.cities, groups: r.groups }));
})().catch(e => { console.error(e.message); process.exitCode = 1; });
