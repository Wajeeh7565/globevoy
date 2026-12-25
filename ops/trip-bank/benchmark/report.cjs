'use strict';
// Adds up the lines of bench.cjs: node report.cjs <folder> [json file]. Only counts, no request of a real customer is in there.
const fs = require('node:fs'), path = require('node:path');
const countries = t => new Set(t.cc).size, key = t => [...t.c].sort().join('+'), sum = (l, f) => l.reduce((n, x) => n + f(x), 0), share = (l, f) => l.length ? sum(l, x => f(x) ? 1 : 0) / l.length : null, quant = (a, p) => a.length ? a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : null;

function summary(searches, seeds) {
  const n = searches.length, trips = searches.flatMap(s => s.trips), checks = searches.flatMap(s => s.checks), clicks = searches.filter(s => s.click), per = f => n ? sum(searches, f) / n : null;
  // Repetition is judged inside one seed: the customers of the same eight days.
  const bySeed = new Map(); for (const s of searches) { const k = s.seed; if (!bySeed.has(k)) bySeed.set(k, []); bySeed.get(k).push(...s.trips); }
  const mean = f => bySeed.size ? [...bySeed.values()].reduce((a, l) => a + f(l), 0) / bySeed.size : null, count = (l, f) => { const m = new Map(); for (const t of l) for (const k of f(t)) m.set(k, (m.get(k) || 0) + 1); return [...m.values()].sort((a, b) => b - a); };
  const top = (l, f, k) => { const c = count(l, f), all = c.reduce((a, b) => a + b, 0); return all ? c.slice(0, k).reduce((a, b) => a + b, 0) / all : 0; };
  return { searches: n, seeds, trips: trips.length, tripsPerSearch: per(s => s.trips.length), fullPages: share(searches, s => s.trips.length >= 3), empty: share(searches, s => !s.trips.length), multiCity: per(s => s.trips.filter(t => t.c.length > 1).length), multiCountry: per(s => s.trips.filter(t => countries(t) > 1).length), withMultiCountry: share(searches, s => s.trips.some(t => countries(t) > 1)),
    cities: mean(l => count(l, t => t.c).length), countries: mean(l => count(l, t => t.cc).length), combinations: mean(l => count(l, t => [key(t)]).length), top10Cities: mean(l => top(l, t => t.c, 10)), top10Combinations: mean(l => top(l, t => [key(t)], 10)), allCities: new Set(trips.flatMap(t => t.c)).size, allCountries: new Set(trips.flatMap(t => t.cc)).size, allCombinations: new Set(trips.map(key)).size,
    checks: per(s => s.checks.length), checkPass: checks.length ? sum(checks, c => c.ok ? 1 : 0) / checks.length : null, flights: per(s => s.flights), stays: per(s => s.stays), clickFlights: clicks.length ? sum(clicks, s => s.click.flights) / clicks.length : null, clickStays: clicks.length ? sum(clicks, s => s.click.stays) / clicks.length : null, requestsPerTrip: trips.length ? sum(searches, s => s.flights + s.stays) / trips.length : null, flightsPerTrip: trips.length ? sum(searches, s => s.flights) / trips.length : null,
    medianMs: quant(searches.map(s => s.ms), 0.5), p95Ms: quant(searches.map(s => s.ms), 0.95), bankUsed: share(searches, s => s.bank === 'used'), pagesWithBank: searches.some(s => s.fromBank != null) ? share(searches, s => s.fromBank > 0) : null, ideas: per(s => s.ideas), ideaCities: per(s => s.ideaCities), ideasMulti: per(s => s.multi), clicks: clicks.length, clickOk: share(clicks, s => s.click.ok) };
}
function load(folder) {
  const out = {}; for (const f of fs.readdirSync(folder).filter(f => /^[A-Z]\w*-\d+\.ndjson$/.test(f))) { const [id, seed] = f.replace('.ndjson', '').split('-'); (out[id] ||= []).push(...fs.readFileSync(path.join(folder, f), 'utf8').trim().split('\n').map(x => ({ ...JSON.parse(x), seed }))); } return out;
}
const PARTS = { all: () => true, solo: s => s.q[2] === 1, couple: s => s.q[2] === 2, 'solo under 1,500': s => s.q[2] === 1 && s.q[1] < 1500, 'solo 1,500-2,499': s => s.q[2] === 1 && s.q[1] >= 1500 && s.q[1] < 2500, 'solo from 2,500': s => s.q[2] === 1 && s.q[1] >= 2500, 'couple under 2,500': s => s.q[2] === 2 && s.q[1] < 2500, 'couple from 2,500': s => s.q[2] === 2 && s.q[1] >= 2500 };
function report(folder) {
  const all = load(folder), out = {};
  for (const [id, lines] of Object.entries(all).sort()) {
    const usual = lines.filter(l => l.kind === 'usual'), probe = lines.filter(l => l.kind === 'probe'), builder = lines.filter(l => l.kind === 'builder'), seeds = new Set(lines.map(l => l.seed)).size, parts = {}, cells = {}, clicks = {};
    for (const [name, f] of Object.entries(PARTS)) { parts[name] = { usual: summary(usual.filter(f), seeds), probe: summary(probe.filter(f), seeds) }; }
    for (const s of probe) (cells[s.q[2] + '|' + s.q[1]] ||= []).push(s); for (const k of Object.keys(cells)) cells[k] = summary(cells[k], seeds);
    const c = [...usual, ...probe].filter(s => s.click), group = (name, f) => { const g = {}; for (const s of c) (g[f(s)] ||= []).push(s.click); clicks[name] = Object.fromEntries(Object.entries(g).map(([k, l]) => [k, { clicks: l.length, ok: share(l, x => x.ok) }])); };
    group('position', s => s.position); group('stops', s => s.click.stops); group('party', s => s.q[2]); group('budget', s => s.q[1] < 1500 ? '<1500' : s.q[1] < 2500 ? '1500-2499' : s.q[1] < 4000 ? '2500-3999' : '4000+'); group('why', s => s.click.ok ? 'ok' : s.click.code || s.click.why);
    out[id] = { seeds, parts, cells, clicks, builder: { runs: builder.length, flights: sum(builder, b => b.flights), stays: sum(builder, b => b.stays), checked: sum(builder, b => b.checked || 0), passed: sum(builder, b => b.passed || 0) } };
  }
  return out;
}
module.exports = { report, summary, load, PARTS };
if (require.main === module) {
  const r = report(process.argv[2]), pc = x => x == null ? '   -' : (100 * x).toFixed(0).padStart(3) + '%', nr = (x, d = 1) => (x == null ? '-' : x.toFixed(d)).padStart(5); if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(r));
  const line = (label, s) => console.log(label.padEnd(26), String(s.searches).padStart(5), nr(s.tripsPerSearch, 2), pc(s.fullPages), pc(s.empty), nr(s.multiCity, 2), nr(s.multiCountry, 2), pc(s.withMultiCountry), '|', nr(s.cities, 0), nr(s.countries, 0), nr(s.combinations, 0), pc(s.top10Cities), '|', nr(s.checks), pc(s.checkPass), nr(s.flights), nr(s.stays), nr(s.flightsPerTrip), '|', nr(s.medianMs / 1000), nr(s.p95Ms / 1000), '|', pc(s.bankUsed), pc(s.pagesWithBank), '|', nr(s.ideas), nr(s.ideaCities), pc(s.clickOk));
  console.log('version'.padEnd(26), 'searc trips full empty mcity mctry withMC | cits ctry comb top10 | checks pass flig stays fl/trip | med p95 | bank page | ideas cities click');
  for (const part of process.env.PART ? process.env.PART.split(',') : ['all']) { console.log('--', part); for (const [id, x] of Object.entries(r)) { line(id + ' usual', x.parts[part].usual); if (x.parts[part].probe.searches) line(id + ' probe', x.parts[part].probe); } }
  for (const [id, x] of Object.entries(r)) console.log(id, 'clicks', Object.entries(x.clicks).map(([k, g]) => k + ': ' + Object.entries(g).map(([a, b]) => a + ' ' + (k === 'why' ? b.clicks : pc(b.ok).trim() + '/' + b.clicks)).join(', ')).join(' | '), 'builder', JSON.stringify(x.builder));
}
