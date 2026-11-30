// Usage: node tests/performance/availability-aggregate.cjs <dir with v30-*/tiers-* harness JSON> [--budgets] [--json]
// GV-AVAILABILITY-001 aggregation: V30 vs tiers, mocked verification (harness), identical fixtures.
const fs = require('fs'), path = require('path');
const dir = process.argv[2] || __dirname;
const load = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const pct = (n, d) => d ? Math.round(1000 * n / d) / 10 : null;
function cards(c) {
  const so = c.verified?.signedOut || {}, si = c.verified?.signedIn || {}, home = c.guest?.[0]?.originCountry || null;
  return { so, si, home };
}
function classify(t, home) { const dom = home && (t.countries || []).includes(home); return { intl: !dom, multi: (t.cities || []).length >= 2 }; }
function summarize(variant, scope, adults, budgets) {
  const j = load(`${variant}-${scope}-${adults}.json`); if (!j) return null;
  const rows = j.cases.filter(c => !budgets || budgets.includes(c.budgetCad));
  const out = { cases: rows.length, guestOk: 0, memberOk: 0, memberCards: 0, intl: 0, dom: 0, multi: 0, single: 0, combos: new Set(), use: [], bestUse: 0, shownN: 0, nonCompliant: 0,
    guestSends: [], memberSends: [], guestMs: [], memberMs: [], shufflePages: 0, shuffleNew: 0, shuffleRepeat: 0, shuffleEmpty: 0, byBudget: {} };
  for (const c of rows) {
    const { so, si, home } = cards(c);
    const g = so.shown || [], m = si.shown || [];
    if (g.length) out.guestOk++; if (m.length) out.memberOk++; out.memberCards += m.length;
    for (const t of [...g, ...m]) { const k = classify(t, home); k.intl ? out.intl++ : out.dom++; k.multi ? out.multi++ : out.single++; out.combos.add((t.cities || []).slice().sort().join('+'));
      if (Number.isFinite(t.enteredBudgetUse)) { out.use.push(t.enteredBudgetUse); if (t.enteredBudgetUse >= 0.85 && t.enteredBudgetUse <= 0.9) out.bestUse++; } out.shownN++; if (t.budgetCompliant === false) out.nonCompliant++; }
    out.guestSends.push((so.ignavRequests || 0) + (so.hotelRequests || 0)); out.memberSends.push((si.ignavRequests || 0) + (si.hotelRequests || 0));
    if (Number.isFinite(so.pageLatencyMs)) out.guestMs.push(so.pageLatencyMs); if (Number.isFinite(si.pageLatencyMs)) out.memberMs.push(si.pageLatencyMs);
    const seen = new Set(g.map(t => (t.cities || []).join('>')));
    for (const p of c.shuffle || []) { out.shufflePages++; const keys = p.shownKeys || []; if (!keys.length) out.shuffleEmpty++;
      for (const k of keys) { if (seen.has(k)) out.shuffleRepeat++; else out.shuffleNew++; seen.add(k); } }
    const b = out.byBudget[c.budgetCad] = out.byBudget[c.budgetCad] || { guest: [], member: [] };
    b.guest.push(g.map(t => `${(t.cities || []).length > 1 ? 'M' : 'S'}${classify(t, home).intl ? 'i' : 'd'}`).join('') || '-');
    b.member.push(m.map(t => `${(t.cities || []).length > 1 ? 'M' : 'S'}${classify(t, home).intl ? 'i' : 'd'}`).join(',') || '-');
  }
  return { variant, scope, adults, cases: out.cases,
    guestSuccessPct: pct(out.guestOk, out.cases), guestEmptyPct: pct(out.cases - out.guestOk, out.cases), memberSuccessPct: pct(out.memberOk, out.cases), memberCardsPerSearch: Math.round(100 * out.memberCards / out.cases) / 100,
    shown: out.shownN, intl: out.intl, domestic: out.dom, multi: out.multi, single: out.single, uniqueCombos: out.combos.size, meanBudgetUse: out.use.length ? Math.round(1000 * mean(out.use)) / 10 : null,
    bestUseBandPct: pct(out.bestUse, out.use.length), nonCompliantCards: out.nonCompliant,
    guestSendsMean: Math.round(10 * mean(out.guestSends)) / 10, guestSendsMax: Math.max(0, ...out.guestSends), memberSendsMean: Math.round(10 * mean(out.memberSends)) / 10, memberSendsMax: Math.max(0, ...out.memberSends),
    guestMsMedian: out.guestMs.sort((a, b) => a - b)[out.guestMs.length >> 1] ?? null, memberMsMedian: out.memberMs.sort((a, b) => a - b)[out.memberMs.length >> 1] ?? null,
    shuffle: { pages: out.shufflePages, newCards: out.shuffleNew, repeats: out.shuffleRepeat, emptyPages: out.shuffleEmpty }, byBudget: out.byBudget };
}
const res = [];
for (const scope of ['tor', 'world']) for (const a of [1, 2]) for (const v of ['v30', 'tiers']) { const s = summarize(v, scope, a); if (s) res.push(s); }
if (process.argv.includes('--json')) { console.log(JSON.stringify(res, null, 1)); process.exit(0); }
const cols = ['guestSuccessPct', 'guestEmptyPct', 'memberSuccessPct', 'memberCardsPerSearch', 'intl', 'domestic', 'multi', 'single', 'uniqueCombos', 'meanBudgetUse', 'bestUseBandPct', 'nonCompliantCards', 'guestSendsMean', 'guestSendsMax', 'memberSendsMean', 'memberSendsMax', 'guestMsMedian', 'memberMsMedian'];
console.log(['scope', 'adults', 'variant', 'cases', ...cols, 'shuffle(new/repeat/empty of pages)'].join('\t'));
for (const r of res) console.log([r.scope, r.adults, r.variant, r.cases, ...cols.map(c => r[c]), `${r.shuffle.newCards}/${r.shuffle.repeats}/${r.shuffle.emptyPages} of ${r.shuffle.pages}`].join('\t'));
if (process.argv.includes('--budgets')) for (const r of res.filter(r => r.scope === 'tor')) console.log(r.variant, r.adults, Object.entries(r.byBudget).map(([b, x]) => `${b}:${x.guest.join('')}|${x.member.join('')}`).join('  '));
