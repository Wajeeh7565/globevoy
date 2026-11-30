#!/usr/bin/env node
'use strict';
// Compares two recommendation-investigation.cjs runs (flag off vs FARE_MAP_OPPORTUNITY_CATALOGUE=on)
// made with --truth booked and BENCH_SHUFFLE_PAGES. Both runs use the production live
// verification code with mocked providers, so sends and outcomes are comparable.
//   node tests/performance/opportunity-replay-compare.cjs off.json on.json [--md]
const fs = require('fs');
const path = require('path');
const opt = require(path.resolve(__dirname, '../../backend/services/domain/fare-map/fare-map-optimizer.js'));
const I = opt._internal;
const region = new Map(I.rows().map(r => [r.unifiedRegistry?.cityId, I.regionFamily(r)]));
const country = new Map(I.rows().map(r => [r.unifiedRegistry?.cityId, String(r.unifiedRegistry?.countryCode || '').toUpperCase()]));
const [offFile, onFile] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const md = process.argv.includes('--md');
const load = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const unordered = k => String(k).split('>').sort().join('>');
const r1 = x => x == null ? null : Math.round(x * 10) / 10;

function summarize(c) {
  const v = c.verified || {}, pages = [v.signedIn, ...(c.shuffle || [])].filter(Boolean);
  const keys = pages.flatMap(p => p.shownKeys || []);
  const shownCards = [...(v.signedIn?.shown || [])];
  const uses = [...shownCards.map(s => s.enteredBudgetUse), ...(c.shuffle || []).flatMap(p => p.use || [])].filter(Number.isFinite);
  const cities = keys.flatMap(k => k.split('>'));
  const americas = keys.filter(k => k.split('>').some(id => ['latin-america', 'north-america'].includes(region.get(id)) && country.get(id) !== 'CA')).length;
  const outcomes = pages.flatMap(p => p.outcomes || []);
  const sends = pages.reduce((n, p) => n + (p.ignavRequests || 0) + (p.hotelRequests || 0), 0) + (v.signedOut ? v.signedOut.ignavRequests + v.signedOut.hotelRequests : 0);
  const ignav = pages.reduce((n, p) => n + (p.ignavRequests || 0), 0) + (v.signedOut?.ignavRequests || 0);
  return {
    guestCard: (v.signedOut?.shown || []).length, memberCards: shownCards.length, cardsAllPages: keys.length,
    distinctGroups: new Set(keys.map(unordered)).size, repeats: keys.length - new Set(keys.map(unordered)).size,
    countries: new Set(cities.map(id => country.get(id))).size, regions: new Set(cities.map(id => region.get(id))).size, americasCards: americas,
    meanUse: uses.length ? r1(100 * uses.reduce((a, b) => a + b, 0) / uses.length) : null, inBand: uses.filter(u => u >= 0.85 && u <= 0.9).length, overReserve: uses.filter(u => u > 0.9 + 1e-9).length,
    synthesized: shownCards.filter(s => s.mirroredReturn || s.returnDate === 'estimated').length,
    checks: pages.reduce((n, p) => n + (p.checks || 0), 0) + (v.signedOut?.checks || 0), failedChecks: outcomes.filter(o => o !== 'ok' && !/^shown-/.test(o)).length,
    sends, ignav, perCard: keys.length ? r1(sends / keys.length) : null,
    catalogue: v.signedIn?.opportunity ? (v.signedIn.opportunity.used ? 'used' : 'fallback:' + v.signedIn.opportunity.reason) : null
  };
}

const off = load(offFile), on = load(onFile);
const rows = [];
for (const a of off.cases) {
  const b = on.cases.find(x => x.origin === a.origin && x.budgetCad === a.budgetCad); if (!b) continue;
  rows.push({ origin: a.origin, budgetCad: a.budgetCad, adults: off.adults, off: summarize(a), on: summarize(b) });
}
const total = side => { const t = {}; for (const r of rows) for (const [k, v] of Object.entries(r[side])) if (typeof v === 'number') t[k] = (t[k] || 0) + v; return t; };
const out = { adults: off.adults, rows, totals: { off: total('off'), on: total('on') } };
if (!md) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }
const cols = ['memberCards', 'cardsAllPages', 'distinctGroups', 'repeats', 'countries', 'americasCards', 'meanUse', 'inBand', 'overReserve', 'synthesized', 'failedChecks', 'sends', 'perCard'];
console.log(`| Origin | C$ | x${off.adults} | ${cols.join(' | ')} | catalogue |`);
console.log(`|${'---|'.repeat(cols.length + 4)}`);
for (const r of rows) for (const side of ['off', 'on']) console.log(`| ${r.origin} | ${r.budgetCad} | ${side} | ${cols.map(c => r[side][c] ?? '-').join(' | ')} | ${r[side].catalogue || '-'} |`);
for (const side of ['off', 'on']) console.log(`| **total** | | ${side} | ${cols.map(c => c === 'meanUse' || c === 'perCard' ? '' : out.totals[side][c] ?? 0).join(' | ')} | |`);
