'use strict';
// GV-AVAILABILITY-002: aggregate the seeded production-profile runs (BENCH_LIVE_PROFILE=prod).
//   node tests/performance/availability-seeds-aggregate.cjs <dir> <variantA> <variantB> [seeds=4]
// Files: <dir>/<variant>s<seed>-tor-<adults>.json from .cache/avail/run-prof.sh.
// Avoidable empty: a guest page with no card although the search held at least one trip
// projected to fit at live-like prices (diagnostics.availability.safe > 0, availability-first
// runs) or, for V32, the same case's availability-first run found one.
const fs = require('fs'), path = require('path');
const [dir, A, Bv, seedsArg] = process.argv.slice(2);
const seeds = Array.from({ length: Number(seedsArg) || 4 }, (_, i) => i + 1);
const FOCUS = [1600, 2000, 2200, 2300, 2500, 3000];
const load = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const r1 = x => x == null ? null : Math.round(10 * x) / 10;
const kind = (t, home) => { const dom = home && (t.countries || []).includes(home); return ((t.cities || []).length > 1 ? 'M' : 'S') + (dom ? 'd' : 'i'); };
function rows(variant, adults) {
  const out = [];
  for (const s of seeds) { const j = load(`${variant}s${s}-tor-${adults}.json`); if (!j) continue; for (const c of j.cases) out.push({ seed: s, c }); }
  return out;
}
function summarize(variant, adults, other) {
  const list = rows(variant, adults); if (!list.length) return null;
  const otherFound = new Set((other || []).filter(x => x.c.verified.signedOut.shown.length).map(x => x.seed + '|' + x.c.budgetCad));
  const o = { cases: list.length, empty: 0, emptyFocus: 0, focus: 0, avoidable: 0, kinds: { Mi: 0, Si: 0, Md: 0, Sd: 0 }, use: [], sends: [], ms: [], memberCards: [], memberEmpty: 0, emptyBudgets: {} };
  for (const { seed, c } of list) {
    const so = c.verified.signedOut, si = c.verified.signedIn, home = 'CA';
    const g = so.shown || [];
    if (FOCUS.includes(c.budgetCad)) { o.focus++; if (!g.length) o.emptyFocus++; }
    if (!g.length) {
      o.empty++; o.emptyBudgets[c.budgetCad] = (o.emptyBudgets[c.budgetCad] || 0) + 1;
      if ((so.availability && so.availability.safe > 0) || otherFound.has(seed + '|' + c.budgetCad)) o.avoidable++;
    }
    for (const t of g) { o.kinds[kind(t, home)]++; if (Number.isFinite(t.enteredBudgetUse)) o.use.push(t.enteredBudgetUse); }
    o.sends.push((so.ignavRequests || 0) + (so.hotelRequests || 0)); if (Number.isFinite(so.pageLatencyMs)) o.ms.push(so.pageLatencyMs);
    o.memberCards.push((si.shown || []).length); if (!(si.shown || []).length) o.memberEmpty++;
  }
  const shown = Object.values(o.kinds).reduce((a, b) => a + b, 0);
  return { variant, adults, cases: o.cases, guestEmptyPct: r1(100 * o.empty / o.cases), focusEmptyPct: r1(100 * o.emptyFocus / o.focus), avoidableEmpty: o.avoidable,
    intlMultiPct: r1(100 * o.kinds.Mi / Math.max(1, shown)), intlSinglePct: r1(100 * o.kinds.Si / Math.max(1, shown)), domesticPct: r1(100 * (o.kinds.Md + o.kinds.Sd) / Math.max(1, shown)),
    meanUsePct: r1(100 * mean(o.use)), sendsMean: r1(mean(o.sends)), sendsMax: Math.max(0, ...o.sends), latencyMedianMs: median(o.ms),
    memberCards: r1(mean(o.memberCards)), memberEmptyPct: r1(100 * o.memberEmpty / o.cases), emptyBudgets: o.emptyBudgets };
}
const res = [];
for (const a of [1, 2]) { const ra = rows(A, a), rb = rows(Bv, a); res.push(summarize(A, a, rb), summarize(Bv, a, ra)); }
if (process.argv.includes('--json')) { console.log(JSON.stringify(res, null, 1)); process.exit(0); }
const cols = ['cases', 'guestEmptyPct', 'focusEmptyPct', 'avoidableEmpty', 'intlMultiPct', 'intlSinglePct', 'domesticPct', 'meanUsePct', 'sendsMean', 'sendsMax', 'latencyMedianMs', 'memberCards', 'memberEmptyPct'];
console.log(['adults', 'variant', ...cols, 'empty budgets (count of seeds)'].join('\t'));
for (const r of res.filter(Boolean)) console.log([r.adults, r.variant, ...cols.map(c => r[c]), JSON.stringify(r.emptyBudgets)].join('\t'));
