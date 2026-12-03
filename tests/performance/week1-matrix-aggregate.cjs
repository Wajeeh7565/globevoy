'use strict';
// GV-REC-CHECKPOINT-1: aggregate the week 1 offline matrix (each setting alone and all together).
//   node tests/performance/week1-matrix-aggregate.cjs <dir> [--json]
// Files: <dir>/<variant>-s<seed>-a<adults>.json, each from recommendation-investigation.cjs --json with
// several origins and budgets (BENCH_LIVE_PROFILE=prod). "base" is production; "noise" is a second base run
// that measures run-to-run variance. Latency is reported in production seconds (harness time / BENCH_TIME_SCALE).
const fs = require('fs'), path = require('path');
const [dir, flag] = process.argv.slice(2);
if (!dir) { console.error('usage: week1-matrix-aggregate.cjs <dir> [--json]'); process.exit(2); }
const SCALE = Number(process.env.BENCH_TIME_SCALE) || 0.4;
const ORDER = ['base', 'noise', 'dedupe', 'stable', 'layover', 'short', 'memberfill', 'all'];
const runs = [];
for (const f of fs.readdirSync(dir).filter(name => /^[a-z0-9]+-s\d+-a\d\.json$/.test(name))) {
  const [variant, seed, adults] = f.replace('.json', '').split('-');
  let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
  for (const c of j.cases || []) runs.push({ variant, seed, adults: Number(adults.slice(1)), origin: c.origin, budget: c.budgetCad, c });
}
const variants = ORDER.filter(v => runs.some(r => r.variant === v));
const pct = (n, d) => d ? Math.round(1000 * n / d) / 10 : null;
const mean = a => a.length ? Math.round(100 * a.reduce((s, x) => s + x, 0) / a.length) / 100 : null;
const p95 = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]; };
const key = t => (t.cities || []).join('>');
const distinct = shown => shown.filter((t, i) => shown.findIndex(x => key(x) === key(t)) === i);

function stats(rows, side) {
  const cards = [], ms = [], sends = [], countries = [];
  let empty = 0, violations = 0, duplicates = 0, multi = 0;
  for (const { c } of rows) {
    const p = c.verified[side], raw = p.shown || [], shown = distinct(raw);
    cards.push(shown.length); if (!shown.length) empty++;
    if (shown.some(t => (t.cities || []).length > 1)) multi++;
    if (Number.isFinite(p.pageLatencyMs)) ms.push(p.pageLatencyMs / SCALE / 1000);
    sends.push((p.ignavRequests || 0) + (p.hotelRequests || 0));
    for (const t of raw) if (Number(t.totalMinor) > Number(t.protectedMinor)) violations++;
    if (shown.length) countries.push(new Set(shown.flatMap(t => t.countries || [])).size);
    if (shown.length < raw.length) duplicates++;
  }
  return { searches: rows.length, avgTrips: mean(cards), emptyPct: pct(empty, rows.length), multiCityPct: pct(multi, rows.length),
    avgRequests: mean(sends), maxRequests: Math.max(0, ...sends), p95LatencyS: ms.length ? Math.round(10 * p95(ms)) / 10 : null,
    budgetViolations: violations, duplicatePages: duplicates, avgCountries: mean(countries) };
}

const id = r => [r.seed, r.adults, r.origin, r.budget].join('|');
const byId = v => new Map(runs.filter(r => r.variant === v).map(r => [id(r), r]));
const base = byId('base');
function changed(v, side) {
  let same = 0, diff = 0, more = 0, fewer = 0;
  for (const r of runs.filter(x => x.variant === v)) {
    const b = base.get(id(r)); if (!b) continue;
    const k1 = distinct(r.c.verified[side].shown || []), k0 = distinct(b.c.verified[side].shown || []);
    if (k1.map(key).join('|') === k0.map(key).join('|')) same++; else { diff++; if (k1.length > k0.length) more++; if (k1.length < k0.length) fewer++; }
  }
  return { same, different: diff, moreTrips: more, fewerTrips: fewer };
}

const out = { members: [], guests: [], vsBase: [], membersByOrigin: [], membersByBudget: [] };
for (const v of variants) {
  const rows = runs.filter(r => r.variant === v);
  out.members.push({ variant: v, ...stats(rows, 'signedIn') });
  out.guests.push({ variant: v, ...stats(rows, 'signedOut') });
  if (v !== 'base') { const m = changed(v, 'signedIn'), g = changed(v, 'signedOut');
    out.vsBase.push({ variant: v, memberPagesChanged: m.different, memberMore: m.moreTrips, memberFewer: m.fewerTrips,
      guestPagesChanged: g.different, guestMore: g.moreTrips, guestFewer: g.fewerTrips, comparedPages: m.same + m.different }); }
}
const cell = (rows, side) => { const s = stats(rows, side); return `${s.avgTrips} (${s.emptyPct}% empty)`; };
for (const origin of [...new Set(runs.map(r => r.origin))]) {
  const row = { origin };
  for (const v of ['base', 'all']) { const rows = runs.filter(r => r.variant === v && r.origin === origin); if (rows.length) row[v] = cell(rows, 'signedIn'); }
  out.membersByOrigin.push(row);
}
for (const budget of [...new Set(runs.map(r => r.budget))].sort((a, b) => a - b)) {
  const row = { budget };
  for (const v of variants.filter(x => x !== 'noise')) { const rows = runs.filter(r => r.variant === v && r.budget === budget); if (rows.length) row[v] = stats(rows, 'signedIn').avgTrips; }
  out.membersByBudget.push(row);
}
if (flag === '--json') { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
const table = rows => { if (!rows.length) return ''; const k = Object.keys(rows[0]); return ['| ' + k.join(' | ') + ' |', '|' + k.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + k.map(x => r[x] ?? '').join(' | ') + ' |')].join('\n'); };
console.log(['## Signed-in (members)', table(out.members), '## Guests', table(out.guests), '## Pages that differ from base (same case)', table(out.vsBase),
  '## Members by origin: average distinct trips (empty pages)', table(out.membersByOrigin), '## Members by budget: average distinct trips', table(out.membersByBudget)].join('\n\n'));
