'use strict';
// GV-REC-V2 benchmark world. SYNTHETIC SIMULATION: every price below is generated; none is recorded or live.
// The market (truth) is independent of every source, so no source can make itself look right:
//   flight(from,to,date) one adult one way = (45 + km x 0.075) x pair-month factor (0.7-1.3) x day factor (0.85-1.25)
//                        x originFactor on legs touching the origin (expensive-airport cases); stops: 1 above 6,000 km
//   hotel(city,date)     per room-night, standard tier = GlobeVoy regional nightly x city factor (0.75-1.35)
//                        x day factor (0.9-1.15); budget tier = standard x city budget factor (0.65-0.9)
// Sources, each simulated FROM the market with its own coverage and error:
//   cached (Travelpayouts-like)  per partition (from, month): `coverage` of destinations, one observed day each,
//                                price x noise 0.85-1.2 (stale cases 0.75-1.35, observed 5 days earlier)
//   calendar (Ignav-like)        origin <-> calendar cities, every day of the window months, x 0.97-1.05 (stale: 20 days old)
//   drift (consistency rerun)    the same observations, prices moved by up to +/-3%
//   SerpApi Explore / Deals      ~65% of cities, two sampled round trips each, x 0.95-1.08 per direction; Deals 3 cities x 0.85-1.0
// The planners never see the market; only the oracle and the simulated live check do.
const opt = require('../../backend/services/domain/fare-map/fare-map-optimizer');
const graph = require('../../backend/services/domain/routing/global-route-graph');
const legacy = require('../../backend/services/domain/routing/multicity-routes');
const { createCalendarMatrix } = require('../../backend/services/domain/calendar/calendar-matrix');
const { catalogue } = require('../../backend/services/domain/planner-v2/city-catalogue');
const I = opt._internal, DAY = 86400e3;
const NOW = Date.parse('2026-11-25T15:00:00Z');
const seeded = str => { let s = [...str].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
const u = (key, lo, hi) => lo + seeded(key)() * (hi - lo);
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const CAT = catalogue();
const BY_CODE = new Map(CAT.map(c => [c.code, c]));
const CODE_OF_CITYID = new Map(CAT.map(c => [c.cityId, c.code]));
const km = (a, b) => legacy._internal.haversineKm(a, b) || 0;

function originOf(name) {
  const origin = graph.resolveAnyOrigin(name), row = opt._originRegistryRow(I.rows(), origin);
  const code = I.code(row) || origin.airportCode;
  return { name, code, pos: { latitude: row?.unifiedRegistry?.latitude ?? origin.latitude, longitude: row?.unifiedRegistry?.longitude ?? origin.longitude },
    homeCodes: new Set([code, origin.airportCode, ...(row?.unifiedRegistry?.origin?.airportCodes || [])].filter(Boolean)), country: String(row?.unifiedRegistry?.countryCode || '').toUpperCase() };
}

// spec: { id, origin, month, monthsCount (default 2), cities: N (>= 160: the N nearest, that is all), coverage, stale, originFactor, calendarCities, drift }
function createWorld(spec) {
  const o = originOf(spec.origin), seed = spec.id;
  const near = CAT.filter(c => !o.homeCodes.has(c.code)).map(c => ({ c, d: km(o.pos, c) })).sort((a, b) => a.d - b.d);
  const R = seeded('cities|' + seed), pick = (list, n) => { const l = [...list], out = []; while (out.length < n && l.length) out.push(l.splice(Math.floor(R() * l.length), 1)[0].c); return out; };
  const n = spec.cities || 8, nNear = Math.ceil(n * 0.6);
  const cities = n >= 160 ? near.slice(0, n).map(x => x.c) : [...pick(near.slice(0, 40), nNear), ...pick(near.slice(40, 160), n - nNear)];
  const codes = cities.map(c => c.code), pos = new Map([[o.code, o.pos], ...cities.map(c => [c.code, c])]);
  const dist = (a, b) => km(pos.get(a), pos.get(b));
  const months = [spec.month]; while (months.length < (spec.monthsCount || 2)) months.push(iso(Date.parse(months.at(-1) + '-01') + 32 * DAY).slice(0, 7));
  const flight = (a, b, date) => (45 + dist(a, b) * 0.075) * u(`pair|${a}|${b}|${date.slice(0, 7)}`, 0.7, 1.3) * u(`day|${a}|${b}|${date}`, 0.85, 1.25)
    * ((a === o.code || b === o.code) ? (spec.originFactor || 1) : 1);
  const stops = (a, b) => dist(a, b) > 6000 ? 1 : 0, duration = (a, b) => Math.round(60 + dist(a, b) / 12);
  const nightly = new Map(cities.map(c => [c.code, graph._internal.nightlyUsd(c.row)]));
  const hotel = (code, date, tier = 'standard') => nightly.get(code) * u('hc|' + code, 0.75, 1.35) * u(`hd|${code}|${date}`, 0.9, 1.15) * (tier === 'budget' ? u('hb|' + code, 0.65, 0.9) : 1);
  const days = m => { const out = [], n2 = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate(); for (let d = 1; d <= n2; d++) out.push(`${m}-${String(d).padStart(2, '0')}`); return out; };
  const nodes = [o.code, ...codes], drift = spec.drift || '';
  // Drift (same-day rerun): the same observations, each price moved by up to +/-3% (sources refresh); market unchanged.
  const jitter = k => drift ? u(`drift|${drift}|${k}`, 0.97, 1.03) : 1;
  const observed = new Date(NOW - (spec.stale ? 5 * DAY : 3600e3)).toISOString();
  // Cached partitions.
  const partitions = new Map();
  for (const a of nodes) for (const m of months) {
    const P = seeded(`tp|${seed}|${a}|${m}`), rows = [], dm = days(m);
    for (const b of nodes) if (b !== a && P() < (spec.coverage ?? 0.35)) { const date = dm[Math.floor(P() * dm.length)];
      const noise = spec.stale ? 0.75 + P() * 0.6 : 0.85 + P() * 0.35;
      rows.push({ origin: a, destination: b, month: m, departureDate: date, priceUsd: Math.round(flight(a, b, date) * noise * jitter(a + b + date)), observedAt: observed, source: 'travelpayouts-cached', stops: stops(a, b), durationMinutes: duration(a, b) }); }
    partitions.set(a + '#' + m, rows);
  }
  const readRoutes = async (a, m) => partitions.get(a + '#' + m) || [];
  // Calendar.
  function calendar() {
    const mx = createCalendarMatrix(), at = new Date(NOW - (spec.stale ? 20 : 2) * DAY).toISOString();
    const calCities = spec.calendarCities != null ? codes.slice(0, spec.calendarCities) : codes;
    let requests = 0;
    for (const c of calCities) for (const m of months) for (const [a, b] of [[o.code, c], [c, o.code]]) { requests++;
      for (const date of days(m)) mx.put({ from: a, to: b, date, priceUsd: Math.round(flight(a, b, date) * u(`cal|${a}${b}${date}`, 0.97, 1.05) * jitter('c' + a + b + date)), stops: stops(a, b), durationMinutes: duration(a, b), observedAt: at }); }
    return { matrix: mx, requests };
  }
  // SerpApi Explore / Deals rows (the discovery adapter's row format: one row per direction, estimateOnly).
  function serp() {
    const S = seeded(`serp|${seed}`), rows = [], dm = days(spec.month);
    for (const c of codes) {
      if (S() < 0.65) for (let k = 0; k < 2; k++) { const dep = dm[Math.floor(S() * dm.length)], ret = iso(Date.parse(dep) + 7 * DAY);
        rows.push({ origin: o.code, destination: c, departureDate: dep, priceUsd: Math.round(flight(o.code, c, dep) * (0.95 + S() * 0.13)), source: 'serpapi-explore', stops: stops(o.code, c), durationMinutes: duration(o.code, c), observedAt: new Date(NOW).toISOString(), estimateOnly: true },
          { origin: c, destination: o.code, departureDate: ret, priceUsd: Math.round(flight(c, o.code, ret) * (0.95 + S() * 0.13)), source: 'serpapi-explore', stops: stops(o.code, c), durationMinutes: duration(o.code, c), observedAt: new Date(NOW).toISOString(), estimateOnly: true }); }
    }
    for (const c of codes.slice(0, 3)) { const dep = dm[Math.floor(S() * dm.length)], ret = iso(Date.parse(dep) + 7 * DAY);
      rows.push({ origin: o.code, destination: c, departureDate: dep, priceUsd: Math.round(flight(o.code, c, dep) * (0.85 + S() * 0.15)), source: 'serpapi-deals', stops: stops(o.code, c), durationMinutes: duration(o.code, c), observedAt: new Date(NOW).toISOString(), estimateOnly: true },
        { origin: c, destination: o.code, departureDate: ret, priceUsd: Math.round(flight(c, o.code, ret) * (0.85 + S() * 0.15)), source: 'serpapi-deals', stops: stops(o.code, c), durationMinutes: duration(o.code, c), observedAt: new Date(NOW).toISOString(), estimateOnly: true }); }
    return { rows: new Map([[o.code + '#' + spec.month, rows]]), units: 3 }; // 2 Explore regions + 1 Deals request
  }
  // Past observations for calibration (other months, same sources): plan = the source's estimate, live = market.
  function pastObservations() {
    const P = seeded('past|' + seed), out = [];
    const src = { 'travelpayouts-cached': [0.85, 1.2], 'ignav-calendar': [0.97, 1.05], 'serpapi-explore': [0.95, 1.08] };
    for (const [source, [lo, hi]] of Object.entries(src)) for (let k = 0; k < 120; k++) {
      const c = codes[Math.floor(P() * codes.length)], date = iso(NOW - (5 + Math.floor(P() * 30)) * DAY), live = flight(o.code, c, date);
      out.push({ source, route: `r_${o.code}_${c}_c`, planUsd: live * (lo + P() * (hi - lo)), liveUsd: live, at: NOW - (5 + Math.floor(P() * 30)) * DAY });
    }
    return out;
  }
  return { spec, origin: o, cities, codes, months, flight, hotel, stops, duration, readRoutes, calendar, serp, pastObservations, dist, days, byCode: BY_CODE };
}

module.exports = { createWorld, originOf, NOW, CAT, BY_CODE, CODE_OF_CITYID, seeded, u, iso };
