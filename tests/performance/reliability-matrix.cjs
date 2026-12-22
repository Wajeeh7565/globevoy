#!/usr/bin/env node
'use strict';
// GV-REC-RELIABILITY-006: run reliability-replay.cjs over the 17 standard cases for several flag sets, side by side.
//   node tests/performance/reliability-matrix.cjs --snapshot <file> --settings <flags.json> [--seeds 36] [--jobs 10] [--cases tor2500,van2000]
//     --variant "base=" --variant "dates=FARE_MAP_ARRIVAL_AWARE=on,FARE_MAP_LEG_DATES=on" [--args "--hotel-stress 1.2"] [--save out.json]
// Offline only. Simulated numbers: compare variants, do not read them as live rates.
const { execFile } = require('node:child_process'), path = require('node:path'), fs = require('node:fs');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const variants = argv.flatMap((a, i) => a === '--variant' ? [[argv[i + 1].slice(0, argv[i + 1].indexOf('=')), argv[i + 1].slice(argv[i + 1].indexOf('=') + 1).split(',').filter(Boolean)]] : []);
const T = 'Toronto (YYZ)', V = 'Vancouver (YVR)', M = 'Montreal (YUL)';
let cases = [...[500, 1000, 1500, 2000, 2500, 3000, 4000].map(b => ['tor' + b, T, b, 1]), ['cpl3000', T, 3000, 2], ['cpl4000', T, 4000, 2], ['four3000', T, 3000, 4], ['four5000', T, 5000, 4],
  ...[2000, 2500, 3000].flatMap(b => [['van' + b, V, b, 1], ['mtl' + b, M, b, 1]])];
if (arg('--cases')) { const only = new Set(arg('--cases').split(',')); cases = cases.filter(c => only.has(c[0])); }
const jobs = variants.flatMap(([v, env]) => cases.map(c => ({ v, env, c }))).sort((a, b) => cases.indexOf(b.c) - cases.indexOf(a.c)), out = {};
const run = j => new Promise((ok, bad) => execFile(process.execPath, [path.join(__dirname, 'reliability-replay.cjs'), '--snapshot', arg('--snapshot'), '--settings', arg('--settings'), '--json', '--seeds', arg('--seeds', '36'), '--months', ',2027-01,2027-02,2027-03,2027-04,2027-05',
  '--origin', j.c[1], '--budgets', String(j.c[2]), '--adults', String(j.c[3]), ...arg('--args', '').split(' ').filter(Boolean), ...j.env.flatMap(e => ['--env', e])], { maxBuffer: 1e7 }, (e, so, se) => { if (e) return bad(Error(j.v + ' ' + j.c[0] + ': ' + (se || e.message))); (out[j.v] ||= {})[j.c[0]] = JSON.parse(so.trim().split('\n').at(-1))[0]; ok(); }));
const F = [['multiPage', 0], ['xCountryPage', 0], ['empty', 1], ['cards', 2], ['multiCards', 2], ['intlSingle', 2], ['domestic', 2], ['guard', 2], ['checks', 2], ['sends', 1], ['routes', 1], ['topPct', 1], ['p50s', 1], ['p95s', 1], ['over', 0], ['unread', 0]];
(async () => {
  const t0 = Date.now(), queue = jobs.slice(); await Promise.all(Array.from({ length: Number(arg('--jobs', 10)) }, async () => { while (queue.length) await run(queue.shift()); }));
  for (const v of Object.values(out)) for (const r of Object.values(v)) r.topPct = Number(String(r.topRoute).match(/(\d+)%$/)?.[1] || 0);
  console.table(Object.fromEntries(variants.map(([v]) => [v, Object.fromEntries(F.map(([f, d]) => [f, +(cases.reduce((n, c) => n + out[v][c[0]][f], 0) / cases.length).toFixed(d)]))])));
  console.log('per case: multi-city % / multi-country % / empty % / cards / most repeated route');
  console.table(Object.fromEntries(cases.map(([c]) => [c, Object.fromEntries(variants.map(([v]) => { const r = out[v][c]; return [v, `${r.multiPage}/${r.xCountryPage}/${r.empty}/${r.cards}/${r.topPct}`]; }))])));
  if (arg('--save')) fs.writeFileSync(arg('--save'), JSON.stringify(out)); console.log(Math.round((Date.now() - t0) / 1000) + ' s');
})().catch(e => { console.error(e.message); process.exit(1); });
