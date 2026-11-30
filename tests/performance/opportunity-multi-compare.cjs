#!/usr/bin/env node
'use strict';
// N-way comparison of recommendation-investigation.cjs runs on identical fixtures.
//   node tests/performance/opportunity-multi-compare.cjs v28=a.json s1=b.json s1oe=c.json [--md] [--rows] [--parity v28,off]
// Per case: guest and member cards, Shuffle cards (BENCH_SHUFFLE_PAGES), distinct groups,
// repeats, countries, Americas cards, live budget use (85-90% band, over the 10% reserve),
// synthesized dates, failed checks, provider sends (Ignav + Nuitee), Stage 1 stops.
const fs = require('fs');
const path = require('path');
const opt = require(path.resolve(__dirname, '../../backend/services/domain/fare-map/fare-map-optimizer.js'));
const I = opt._internal;
const region = new Map(I.rows().map(r => [r.unifiedRegistry?.cityId, I.regionFamily(r)]));
const country = new Map(I.rows().map(r => [r.unifiedRegistry?.cityId, String(r.unifiedRegistry?.countryCode || '').toUpperCase()]));
const argv = process.argv.slice(2), md = argv.includes('--md'), rowsOut = argv.includes('--rows');
const pi = argv.indexOf('--parity'), parity = pi >= 0 ? argv[pi + 1].split(',') : null;
const runs = argv.filter(a => /^[\w-]+=/.test(a)).map(a => { const [label, ...f] = a.split('='); return { label, data: JSON.parse(fs.readFileSync(f.join('='), 'utf8')) }; });
const unordered = k => String(k).split('>').sort().join('>');
const americas = k => k.split('>').some(id => ['latin-america', 'north-america'].includes(region.get(id)) && !['CA'].includes(country.get(id)));

function summarize(c) {
  const v = c.verified || {}, pages = [v.signedIn, ...(c.shuffle || [])].filter(Boolean);
  const keys = pages.flatMap(p => p.shownKeys || []), cities = keys.flatMap(k => k.split('>'));
  const uses = [...(v.signedIn?.shown || []).map(s => s.enteredBudgetUse), ...(v.signedOut?.shown || []).map(s => s.enteredBudgetUse), ...(c.shuffle || []).flatMap(p => p.use || [])].filter(Number.isFinite);
  const all = [v.signedOut, ...pages].filter(Boolean), outcomes = all.flatMap(p => p.outcomes || []);
  const shownCards = [...(v.signedOut?.shown || []), ...(v.signedIn?.shown || [])];
  return {
    guest: (v.signedOut?.shown || []).length, member: (v.signedIn?.shown || []).length, cards: keys.length,
    distinct: new Set(keys.map(unordered)).size, repeats: keys.length - new Set(keys.map(unordered)).size,
    countries: new Set(cities.map(id => country.get(id))).size, americas: keys.filter(americas).length,
    inBand: uses.filter(u => u >= 0.85 && u <= 0.9).length, uses: uses.length, overReserve: uses.filter(u => u > 0.9 + 1e-9).length,
    useSum: uses.reduce((a, b) => a + b, 0), synthesized: shownCards.filter(s => s.mirroredReturn || s.returnDate === 'estimated').length,
    failed: outcomes.filter(o => o !== 'ok' && !/^shown-|^stopped-|^verification-/.test(o)).length,
    sends: all.reduce((n, p) => n + (p.ignavRequests || 0) + (p.hotelRequests || 0), 0), ignav: all.reduce((n, p) => n + (p.ignavRequests || 0), 0),
    budgetStops: all.filter(p => p.stopReason === 'verification-provider-budget').length, deadlineStops: all.filter(p => p.stopReason === 'verification-deadline').length,
    maxPageSends: Math.max(0, ...all.map(p => (p.ignavRequests || 0) + (p.hotelRequests || 0))),
    catalogue: v.signedIn?.opportunity ? (v.signedIn.opportunity.used ? 'used' : 'fallback') : null
  };
}
const groupOf = o => o.startsWith('Toronto') ? 'Toronto' : o;
const cases = new Map();
for (const r of runs) for (const c of r.data.cases) { const k = `${c.origin}|${c.budgetCad}|${r.data.adults}`; if (!cases.has(k)) cases.set(k, { origin: c.origin, budget: c.budgetCad, adults: r.data.adults }); cases.get(k)[r.label] = summarize(c); }
const totals = {};
for (const c of cases.values()) for (const r of runs) { const s = c[r.label]; if (!s) continue; const g = `${groupOf(c.origin)} x${c.adults}`; totals[g] ||= {}; const t = totals[g][r.label] ||= { cases: 0 }; t.cases++; for (const [k, v] of Object.entries(s)) if (typeof v === 'number') t[k] = k === 'maxPageSends' ? Math.max(t[k] || 0, v) : (t[k] || 0) + v; }
let parityReport = null;
if (parity) {
  const [a, b] = parity, la = runs.find(r => r.label === a), lb = runs.find(r => r.label === b);
  let same = 0, diff = [];
  for (const ca of la.data.cases) {
    const cb = lb.data.cases.find(x => x.origin === ca.origin && x.budgetCad === ca.budgetCad);
    const sig = c => JSON.stringify(['signedOut', 'signedIn'].map(k => { const p = c.verified[k]; return [p.shownKeys, p.ignavRequests, p.hotelRequests, p.outcomes, p.shown.map(s => s.simulated)]; }));
    if (cb && sig(ca) === sig(cb)) same++; else diff.push(`${ca.origin} C$${ca.budgetCad}`);
  }
  parityReport = { pair: parity, adults: la.data.adults, identical: same, of: la.data.cases.length, differing: diff };
}
if (!md) { console.log(JSON.stringify({ totals, parity: parityReport, ...(rowsOut ? { cases: [...cases.values()] } : {}) }, null, 2)); process.exit(0); }
const cols = ['guest', 'member', 'cards', 'repeats', 'countries', 'americas', 'meanUse', 'inBand', 'overReserve', 'synthesized', 'failed', 'sends', 'perCard', 'budgetStops', 'maxPageSends'];
const cell = (t, c) => c === 'meanUse' ? (t.uses ? (100 * t.useSum / t.uses).toFixed(1) : '-') : c === 'perCard' ? (t.cards ? (t.sends / t.cards).toFixed(1) : '-') : (t[c] ?? '-');
console.log(`| Scope | Variant | ${cols.join(' | ')} |\n|${'---|'.repeat(cols.length + 2)}`);
for (const [g, byLabel] of Object.entries(totals)) for (const r of runs) if (byLabel[r.label]) console.log(`| ${g} | ${r.label} | ${cols.map(c => cell(byLabel[r.label], c)).join(' | ')} |`);
if (parityReport) console.log(`\nParity ${parityReport.pair.join(' vs ')} x${parityReport.adults}: ${parityReport.identical}/${parityReport.of} identical${parityReport.differing.length ? ' (differ: ' + parityReport.differing.join(', ') + ')' : ''}`);
if (rowsOut) {
  const rc = ['guest', 'member', 'cards', 'countries', 'inBand', 'overReserve', 'failed', 'sends', 'budgetStops'];
  console.log(`\n| Origin | C$ | x | ${runs.map(r => r.label + ' ' + rc.join('/')).join(' | ')} |\n|${'---|'.repeat(runs.length + 3)}`);
  for (const c of cases.values()) console.log(`| ${c.origin} | ${c.budget} | ${c.adults} | ${runs.map(r => c[r.label] ? rc.map(k => c[r.label][k]).join('/') : '-').join(' | ')} |`);
}
