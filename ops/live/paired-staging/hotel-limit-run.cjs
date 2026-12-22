'use strict';
// GV-REC-RELIABILITY-008 operator runner for the hotel-only test.
//   node hotel-limit-run.cjs --stays <json> --version <n> --mode hotels|hotels-dry --out <ndjson> [--total 60]
// One pair (10 s and 6 s) per call, side by side, two calls at a time. A lost answer counts as sent. No call is retried.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFile } = require('node:child_process');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const mode = arg('mode'), out = arg('out'), version = arg('version'), TOTAL = Math.min(60, Number(arg('total', 60)));
if (!['hotels', 'hotels-dry'].includes(mode) || !/^\d+$/.test(version || '') || !out) { console.error('see the header'); process.exit(2); }
if (fs.existsSync(out)) { console.error('the output file exists; a finished run is never repeated'); process.exit(2); }
const pairs = Object.values(JSON.parse(fs.readFileSync(arg('stays'), 'utf8')).reduce((m, s) => ((m[s.pair] ??= []).push(s), m), {})), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gv008-'));
let used = 0, stopped = null, i = 0;
const invoke = stays => new Promise(ok => { const p = path.join(tmp, stays[0].pair + '.json'), o = p + '.out'; fs.writeFileSync(p, JSON.stringify({ test: 'GV-008', mode, stays }));
  execFile('aws', ['lambda', 'invoke', '--function-name', 'globevoy-recommendations-staging', '--qualifier', version, '--cli-binary-format', 'raw-in-base64-out', '--cli-read-timeout', '60', '--payload', 'file://' + p, o], { env: { ...process.env, AWS_MAX_ATTEMPTS: '1' } }, e => { try { ok(e ? { ok: false, error: 'invoke' } : JSON.parse(fs.readFileSync(o, 'utf8'))); } catch (_) { ok({ ok: false, error: 'unreadable' }); } }); });
Promise.all([0, 1].map(async () => { while (i < pairs.length && !stopped) { const stays = pairs[i++]; if (used + stays.length > TOTAL) { stopped = 'total request cap'; return; } used += stays.length;
  const r = await invoke(stays); if (!r.ok) stopped = r.error || 'no answer'; for (const x of r.rows || []) { fs.appendFileSync(out, JSON.stringify(x) + '\n'); if ([401, 402, 403, 429].includes(x.status)) stopped = 'supplier refused with ' + x.status; }
  console.log(stays[0].pair, stays[0].city, (r.rows || []).map(x => `${x.limit}s: ${x.ms} ms, ${x.hotels} hotels, from ${x.cheapestRated7}${x.error ? ' ' + x.error : ''}`).join(' | '), r.ok ? '' : r.error); } }))
  .then(() => { fs.rmSync(tmp, { recursive: true, force: true }); console.log('finished; requests', used, 'of', TOTAL, stopped ? 'STOPPED: ' + stopped : ''); });
