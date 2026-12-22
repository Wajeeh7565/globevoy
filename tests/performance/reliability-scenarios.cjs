#!/usr/bin/env node
'use strict';
// GV-REC-RELIABILITY-007: many different simulated searches (origin, budget, travellers, month, pace), the same list for
// every variant, so results are compared search by search. Offline: recorded fares, no network, no provider calls.
//   node tests/performance/reliability-scenarios.cjs --snapshots ca=<file>,us=<file>,... --settings <flags.json> --out <dir>
//     [--count 10500] [--jobs 12] [--sample 1] --variant "today=" --variant "fixes=FARE_MAP_CITY_SWEEP=on,..."
// Writes scenarios.json and <variant>.ndjson (one line per search). Simulated numbers: compare variants only.
const { execFile } = require('node:child_process'), path = require('node:path'), fs = require('node:fs');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const out = path.resolve(arg('--out')), snaps = Object.fromEntries(arg('--snapshots').split(',').map(x => x.split('='))), COUNT = Number(arg('--count', 10500));
// [origin, recording, share, currency]. Toronto keeps the largest share, as in real searches.
const FROM = [['Toronto (YYZ)', 'main', 30, 'CAD'], ['Vancouver (YVR)', 'main', 9, 'CAD'], ['Montreal (YUL)', 'ca', 7, 'CAD'], ['Calgary (YYC)', 'ca', 5, 'CAD'], ['Ottawa (YOW)', 'ca', 4, 'CAD'],
  ['New York (JFK)', 'us', 8, 'USD'], ['Chicago (ORD)', 'us', 5, 'USD'], ['Philadelphia (PHL)', 'us', 3, 'USD'], ['London (LHR)', 'eu', 7, 'GBP'], ['Paris (CDG)', 'eu', 4, 'EUR'], ['Istanbul (IST)', 'eu', 3, 'CAD'],
  ['Dubai (DXB)', 'asia', 4, 'CAD'], ['Delhi (DEL)', 'asia', 4, 'CAD'], ['Lahore (LHE)', 'asia', 4, 'CAD'], ['Sydney (SYD)', 'asia', 3, 'AUD']];
const PER_CAD = { CAD: 1, USD: 0.735, GBP: 0.55, EUR: 0.64, AUD: 1.1 };
const BUDGETS = [[500, 3], [750, 3], [1000, 7], [1250, 6], [1500, 12], [2000, 15], [2500, 18], [3000, 13], [4000, 9], [5000, 7], [7500, 5], [10000, 2]];
const ADULTS = [[1, 62], [2, 27], [3, 4], [4, 7]], MONTHS = [['', 55], ['2027-01', 8], ['2027-02', 8], ['2027-03', 9], ['2027-04', 7], ['2027-05', 7], ['2027-06', 6]], PACE = [['Balanced', 70], ['Relaxed', 15], ['See more', 15]];
let state = 20261222; const random = () => { state = (state + 0x6D2B79F5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (rows, w) => { let u = random() * rows.reduce((n, r) => n + r[w], 0); for (const r of rows) if ((u -= r[w]) < 0) return r; return rows.at(-1); };
let list = Array.from({ length: COUNT }, (_, i) => { const o = pick(FROM, 2), cad = pick(BUDGETS, 1)[0];
  return { id: i + 1, origin: o[0], snap: o[1], currency: o[3], budgetCad: cad, budget: Math.round(cad * PER_CAD[o[3]] / 10) * 10, adults: pick(ADULTS, 1)[0], month: pick(MONTHS, 1)[0], pace: pick(PACE, 1)[0], visitor: 'v' + (i % 997), seed: i + 1 }; });
if (arg('--list')) list = JSON.parse(fs.readFileSync(arg('--list'), 'utf8')); // own searches instead: same fields as above
if (Number(arg('--sample', 1)) > 1) list = list.filter(x => x.id % Number(arg('--sample')) === 0);
if (arg('--only')) { const f = Object.fromEntries(arg('--only').split(',').map(x => x.split('='))); list = list.filter(x => Object.entries(f).every(([k, v]) => String(x[k]).includes(v))); }
const variants = argv.flatMap((a, i) => a === '--variant' ? [[argv[i + 1].slice(0, argv[i + 1].indexOf('=')), argv[i + 1].slice(argv[i + 1].indexOf('=') + 1).split(',').filter(Boolean)]] : []);
const search = argv.includes('--search-only'), SIZE = Number(arg('--chunk', 96)); fs.mkdirSync(path.join(out, 'parts'), { recursive: true }); fs.writeFileSync(path.join(out, 'scenarios.json'), JSON.stringify(list));
const jobs = []; for (const [v, env] of variants) for (const s of Object.keys(snaps)) { const own = list.filter(x => x.snap === s).sort((a, b) => a.origin.localeCompare(b.origin) || a.month.localeCompare(b.month)); for (let i = 0; i < own.length; i += SIZE) jobs.push({ v, env, s, n: i / SIZE, rows: own.slice(i, i + SIZE) }); }
const run = j => new Promise((ok, bad) => { const base = path.join(out, 'parts', `${j.v}-${j.s}-${j.n}`), done = base + (search ? '.missing' : '.ndjson'); if (fs.existsSync(done)) return ok(); fs.writeFileSync(base + '.in.json', JSON.stringify(j.rows));
  execFile(process.execPath, ['--max-old-space-size=3000', path.join(__dirname, 'reliability-replay.cjs'), ...(arg('--calendar') ? ['--calendar', arg('--calendar')] : []), '--snapshot', snaps[j.s], '--settings', arg('--settings'), '--scenarios', base + '.in.json', '--multi-stress', '1.2', '--spread', '0.7', '--scale', arg('--scale', '0.2'), ...(search ? ['--search-only', '--missing', base + '.missing'] : ['--rows', base + '.ndjson', '--missing', base + '.missing']), ...j.env.flatMap(e => ['--env', e])], { maxBuffer: 1e7 }, (e, so, se) => e ? bad(Error(base + ': ' + (se || e.message).slice(0, 800))) : ok()); });
(async () => { const t0 = Date.now(), queue = jobs.slice(), total = queue.length; let n = 0;
  await Promise.all(Array.from({ length: Number(arg('--jobs', 12)) }, async () => { while (queue.length) { await run(queue.shift()); if (++n % 20 === 0) console.log(`${n}/${total} ${Math.round((Date.now() - t0) / 1000)}s`); } }));
  for (const [v] of variants) if (!search) fs.writeFileSync(path.join(out, v + '.ndjson'), jobs.filter(j => j.v === v).map(j => fs.readFileSync(path.join(out, 'parts', `${j.v}-${j.s}-${j.n}.ndjson`), 'utf8')).join(''));
  console.log(`done ${list.length} searches x ${variants.length} in ${Math.round((Date.now() - t0) / 1000)}s`);
})().catch(e => { console.error(e.message); process.exit(1); });
