#!/usr/bin/env node
'use strict';
// GV-REC-V2-012 targeted experiment: Pareto-state DP (exact, and epsilon 0.05) vs bounded beam search (widths 25 to
// 1600) on seeded synthetic instances. Exact DP is the reference. Measures, per run:
//   gap      (DP best utility - method best utility) / DP best utility
//   hit      the method found DP's best trip (same cities, dates and nights)
//   recall   share of DP's Pareto front (planning cost vs utility) matched by a method trip at least as good on both
//   top6     overlap of the 6 recommended trips (by key) with DP's
//   ms, labels
//   node tests/performance/planner-v2-experiment.cjs [--seeds 4] [--json .cache/planner-v2/experiment.json]
const fs = require('node:fs'), path = require('node:path');
const { paretoDp, beamSearch } = require('../../backend/services/domain/planner-v2/planner-core');
const { synthetic } = require('./planner-v2-synthetic.cjs');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const seeds = Array.from({ length: Number(arg('--seeds', 4)) }, (_, i) => i + 1);
const SCENARIOS = [
  { name: '15 cities, 14 days, up to 3 cities', cities: 15, days: 14, maxCities: 3 },
  { name: '25 cities, 21 days, up to 3 cities', cities: 25, days: 21, maxCities: 3 },
  { name: '12 cities, 10 days, up to 4 cities', cities: 12, days: 10, maxCities: 4 }];
const BUDGETS = [2200, 3500];
const METHODS = [['dp-eps0.05', (i, q, o) => paretoDp(i, q, { ...o, epsilon: 0.05 })], ...[25, 100, 400, 1600].map(w => [`beam-${w}`, (i, q, o) => beamSearch(i, q, { ...o, beamWidth: w })])];

function compare(ref, r) {
  if (!ref.best) return null;
  const gap = r.best ? (ref.best.utility - r.best.utility) / Math.abs(ref.best.utility) : 1;
  const recall = ref.pareto.filter(p => r.pareto.some(t => t.planningUsd <= p.planningUsd + 0.01 && t.utility >= p.utility - 1e-9)).length / ref.pareto.length;
  const refTop = new Set(ref.recommended.map(t => t.key + t.start));
  const top6 = r.recommended.filter(t => refTop.has(t.key + t.start)).length / Math.max(1, ref.recommended.length);
  return { gap, hit: !!r.best && r.best.key === ref.best.key && r.best.start === ref.best.start, recall, top6, ms: r.ms, labels: r.stats.labels };
}

const rows = [];
for (const sc of SCENARIOS) for (const budgetUsd of BUDGETS) for (const seed of seeds) {
  const { instance } = synthetic(seed * 101 + sc.cities, { cities: sc.cities, days: sc.days, neighbours: 8 });
  const o = { maxCities: sc.maxCities, minDays: 5, maxDays: 14 }, q = { budgetUsd };
  const ref = paretoDp(instance, q, o);
  if (!ref.best) continue;
  rows.push({ scenario: sc.name, budgetUsd, seed, method: 'dp-exact', gap: 0, hit: true, recall: 1, top6: 1, ms: ref.ms, labels: ref.stats.labels, capped: ref.stats.capped, front: ref.pareto.length });
  for (const [name, run] of METHODS) rows.push({ scenario: sc.name, budgetUsd, seed, method: name, ...compare(ref, run(instance, q, o)) });
}

const groups = new Map();
for (const r of rows) { const k = r.scenario + ' | ' + r.method; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const summary = [...groups].map(([k, rs]) => ({ group: k, runs: rs.length, meanGapPct: +(100 * mean(rs.map(r => r.gap))).toFixed(2), maxGapPct: +(100 * Math.max(...rs.map(r => r.gap))).toFixed(2),
  hitPct: Math.round(100 * mean(rs.map(r => r.hit ? 1 : 0))), recallPct: Math.round(100 * mean(rs.map(r => r.recall))), top6Pct: Math.round(100 * mean(rs.map(r => r.top6))),
  msMean: Math.round(mean(rs.map(r => r.ms))), msMax: Math.max(...rs.map(r => r.ms)), labelsMean: Math.round(mean(rs.map(r => r.labels))), capped: rs.some(r => r.capped) }));
console.log('group'.padEnd(52), 'runs gap%  max%  hit%  pareto%  top6%  ms(mean/max)  labels');
for (const s of summary) console.log(s.group.padEnd(52), String(s.runs).padStart(4), String(s.meanGapPct).padStart(5), String(s.maxGapPct).padStart(5), String(s.hitPct).padStart(5),
  String(s.recallPct).padStart(7), String(s.top6Pct).padStart(6), `${s.msMean}/${s.msMax}`.padStart(13), String(s.labelsMean).padStart(8), s.capped ? 'CAPPED' : '');
const out = arg('--json', path.join('.cache', 'planner-v2', `experiment-${new Date().toISOString().slice(0, 10)}.json`));
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), seeds, budgets: BUDGETS, scenarios: SCENARIOS, summary, rows }, null, 1));
console.log('written', out);
