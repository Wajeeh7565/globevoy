'use strict';
// GV-REC-AVAILABILITY-004: aggregate the member-fill offline matrix.
//   node tests/performance/member-fill-aggregate.cjs <dir> [--json]
// Files: <dir>/<variant>-<scenario>-s<seed>-a<adults>.json from recommendation-investigation.cjs
// (BENCH_LIVE_PROFILE=prod). Latency is reported in production seconds (harness time / BENCH_TIME_SCALE).
const fs = require('fs'), path = require('path');
const [dir, flag] = process.argv.slice(2);
const SCALE = Number(process.env.BENCH_TIME_SCALE) || 0.4;
// noise: a second baseline run (any unknown mode is off) to measure run-to-run variance.
const VARIANTS = ['off', 'noise', 'initial', 'refill', 'on'], SCENARIOS = ['normal', 'slow', 'timeout'];
const files = fs.readdirSync(dir).filter(f => /^[a-z]+-[a-z]+-s\d+-a\d\.json$/.test(f));
const runs = [];
for (const f of files) {
  const [variant, scenario, seed, adults] = f.replace('.json', '').split('-');
  let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
  for (const c of j.cases || []) runs.push({ variant, scenario, seed, adults: Number(adults.slice(1)), budget: c.budgetCad, c });
}
const pct = (n, d) => d ? Math.round(1000 * n / d) / 10 : null;
const mean = a => a.length ? Math.round(10 * a.reduce((s, x) => s + x, 0) / a.length) / 10 : null;
const p95 = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]; };
const key = t => (t.cities || []).join('>');
function stats(rows, side) {
  const o = { searches: rows.length, cards: [], n: [0, 0, 0, 0], multiSearch: 0, multiCards: 0, allCards: 0, ms: [], sends: [], violations: 0,
    distinctCountries: [], duplicates: 0, checks: [] };
  for (const { c } of rows) {
    // A route shown twice counts once (the baseline can repeat a pool route; duplicatePages counts it).
    const p = c.verified[side], raw = p.shown || [], shown = raw.filter((t, i) => raw.findIndex(x => key(x) === key(t)) === i);
    o.cards.push(shown.length); o.n[Math.min(3, shown.length)]++;
    if (shown.some(t => (t.cities || []).length > 1)) o.multiSearch++;
    o.multiCards += shown.filter(t => (t.cities || []).length > 1).length; o.allCards += shown.length;
    if (Number.isFinite(p.pageLatencyMs)) o.ms.push(p.pageLatencyMs / SCALE / 1000);
    o.sends.push((p.ignavRequests || 0) + (p.hotelRequests || 0)); o.checks.push(p.checks || 0);
    for (const t of shown) if (Number(t.totalMinor) > Number(t.protectedMinor)) o.violations++;
    if (shown.length) o.distinctCountries.push(new Set(shown.flatMap(t => t.countries || [])).size);
    if (shown.length < raw.length) o.duplicates++;
  }
  return { searches: o.searches, avgCards: mean(o.cards), pct0: pct(o.n[0], o.searches), pct1: pct(o.n[1], o.searches), pct2: pct(o.n[2], o.searches), pct3: pct(o.n[3], o.searches),
    multiCityPagesPct: pct(o.multiSearch, o.searches), multiCityCardsPct: pct(o.multiCards, o.allCards), avgLatencyS: mean(o.ms), p95LatencyS: o.ms.length ? Math.round(10 * p95(o.ms)) / 10 : null,
    avgRequests: mean(o.sends), maxRequests: Math.max(0, ...o.sends), avgChecks: mean(o.checks), budgetViolations: o.violations, avgDistinctCountries: mean(o.distinctCountries), duplicatePages: o.duplicates };
}
const out = { members: [], guests: [], memberByBudget: [], guestRegressions: [] };
for (const sc of [...SCENARIOS, 'all']) for (const v of VARIANTS) {
  const rows = runs.filter(r => r.variant === v && (sc === 'all' || r.scenario === sc));
  if (!rows.length) continue;
  out.members.push({ scenario: sc, variant: v, ...stats(rows, 'signedIn') });
  out.guests.push({ scenario: sc, variant: v, ...stats(rows, 'signedOut') });
}
const budgets = [...new Set(runs.map(r => r.budget))].sort((a, b) => a - b);
for (const b of budgets) { const row = { budget: b }; for (const v of VARIANTS) { const rows = runs.filter(r => r.variant === v && r.budget === b); if (rows.length) { const s = stats(rows, 'signedIn'); row[v] = `${s.avgCards} (${s.pct3}% x3, ${s.pct0}% empty, ${s.avgRequests} req, p95 ${s.p95LatencyS}s)`; } } out.memberByBudget.push(row); }
// Guest regressions: the same case (scenario, seed, adults, budget) shows different guest trips than off.
const id = r => [r.scenario, r.seed, r.adults, r.budget].join('|');
const base = new Map(runs.filter(r => r.variant === 'off').map(r => [id(r), r]));
for (const v of VARIANTS.slice(1)) {
  let same = 0, diff = 0, fewer = 0;
  for (const r of runs.filter(x => x.variant === v)) { const b = base.get(id(r)); if (!b) continue;
    const k1 = (r.c.verified.signedOut.shown || []).map(key).join('|'), k0 = (b.c.verified.signedOut.shown || []).map(key).join('|');
    if (k1 === k0) same++; else { diff++; if ((r.c.verified.signedOut.shown || []).length < (b.c.verified.signedOut.shown || []).length) fewer++; } }
  out.guestRegressions.push({ variant: v, sameGuestPage: same, differentGuestPage: diff, guestFewerCards: fewer });
}
if (flag === '--json') { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
const table = rows => { if (!rows.length) return ''; const k = Object.keys(rows[0]); return ['| ' + k.join(' | ') + ' |', '|' + k.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + k.map(x => r[x] ?? '').join(' | ') + ' |')].join('\n'); };
console.log('## Members\n\n' + table(out.members) + '\n\n## Guests\n\n' + table(out.guests) + '\n\n## Members by budget (all scenarios)\n\n' + table(out.memberByBudget) + '\n\n## Guest page vs off (same case)\n\n' + table(out.guestRegressions));
