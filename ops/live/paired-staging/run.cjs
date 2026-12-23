'use strict';
// GV-REC-RELIABILITY-008 operator runner: calls one published staging version directly, in the CSV's own order.
//   node run.cjs --csv <file> --version <n> --mode dry|live --out <ndjson> [--runs 1,2] [--dates month|fixed] [--total 1000] [--parallel 2 | --together] [--sets <json>]
// The total cap covers every line already in the output file, reserves each search's full allowance before it starts, and a
// search whose answer is lost is counted at its full allowance. No call is ever retried.
const fs = require('node:fs'), https = require('node:https'), crypto = require('node:crypto'), { execSync } = require('node:child_process');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const mode = arg('mode', 'dry'), out = arg('out'), version = arg('version'), dates = arg('dates', 'month'), TOTAL = Math.min(1000, Number(arg('total', 1000))), parallel = Math.min(4, Number(arg('parallel', 2)));
if (!out || !/^\d+$/.test(version || '') || !['dry', 'live', 'access'].includes(mode)) { console.error('see the header'); process.exit(2); }
const CITY = { YYZ: ['Toronto (YYZ)', 'main'], YVR: ['Vancouver (YVR)', 'main'], YUL: ['Montreal (YUL)', 'ca'], YYC: ['Calgary (YYC)', 'ca'] };
const FLAGS = Object.fromEntries('FARE_MAP_ARRIVAL_AWARE FARE_MAP_LEG_DATES FARE_MAP_ONWARD_ESTIMATES FARE_MAP_LIKELY_FIRST FARE_MAP_CHECK_MEMORY FARE_MAP_CITY_SWEEP FARE_MAP_SAFE_SLOT_VARIETY NUITEE_MARKET_NAMES'.split(' ').map(k => [k, 'on']));
const extra = JSON.parse(arg('extra', '{}'));
// --sets: settings per name in the CSV's algorithm column, e.g. '{"three":{"NUITEE_SEARCH_SECONDS":"6"}}'. A name without a set runs V55.
const sets = { '007': { ...FLAGS, ...extra }, ...JSON.parse(arg('sets', '{}')) }, together = argv.includes('--together');
// The sign-in token lasts about 15 minutes, so it is read again when it is close to its end.
let K = null;
const token = () => { if (!K || (K.Expiration && Date.parse(K.Expiration) - Date.now() < 4 * 60000)) K = JSON.parse(execSync('aws configure export-credentials --format process').toString()); };
const agent = new https.Agent({ keepAlive: true });
const hm = (k, d, e) => crypto.createHmac('sha256', k).update(d).digest(e), sha = d => crypto.createHash('sha256').update(d).digest('hex');
function invoke(payload) {
  token();
  return new Promise((ok, bad) => {
    const host = 'lambda.us-east-2.amazonaws.com', p = '/2015-03-31/functions/globevoy-recommendations-staging/invocations', qs = 'Qualifier=' + version, d = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), day = d.slice(0, 8);
    const h = { host, 'x-amz-date': d, ...(K.SessionToken ? { 'x-amz-security-token': K.SessionToken } : {}) }, names = Object.keys(h).sort(), signed = names.join(';'), scope = day + '/us-east-2/lambda/aws4_request';
    const canon = ['POST', p, qs, names.map(n => n + ':' + h[n] + '\n').join(''), signed, sha(payload)].join('\n');
    const sig = hm(hm(hm(hm(hm('AWS4' + K.SecretAccessKey, day), 'us-east-2'), 'lambda'), 'aws4_request'), ['AWS4-HMAC-SHA256', d, scope, sha(canon)].join('\n'), 'hex');
    const r = https.request({ host, path: p + '?' + qs, method: 'POST', agent, headers: { ...h, 'content-length': Buffer.byteLength(payload), authorization: `AWS4-HMAC-SHA256 Credential=${K.AccessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${sig}` } }, x => { let b = ''; x.on('data', c => b += c).on('end', () => ok({ status: x.statusCode, err: x.headers['x-amz-function-error'], body: b })); });
    r.setTimeout(190000, () => r.destroy(Error('timeout'))); r.on('error', bad); r.end(payload);
  });
}
token();
const past = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
let used = past.reduce((n, r) => n + (r.counted || 0), 0), held = 0, stopped = null;
const only = arg('runs', '') ? new Set(arg('runs').split(',')) : null, done = new Set(past.filter(r => !r.notRun).map(r => String(r.run)));
const list = fs.readFileSync(arg('csv'), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1).map(l => l.split(',')).filter(r => (!only || only.has(r[0])) && !done.has(r[0]));
async function one([run, pair, origin, budget, adults, departure, back, algorithm, max]) {
  const cap = Math.min(20, Number(max)); if (used + held + cap > TOTAL) { stopped = 'total request cap'; return; }
  held += cap; const t = Date.now(); let r, counted = cap;
  const when = dates === 'fixed' ? { departureDate: departure, returnDate: back, dateMode: 'exact', flexible: 'false' } : { month: departure.slice(0, 7) };
  try {
    const o = await invoke(JSON.stringify({ test: 'GV-008', mode, cap, snapshot: CITY[origin][1], flags: sets[algorithm] || {}, query: { origin: CITY[origin][0], budget, currency: 'CAD', adults, passengers: adults, visitorId: 'gv008-' + pair, varietySeed: 'gv008-' + pair, ...when } }));
    r = JSON.parse(o.body); if (o.err || o.status !== 200) r = { ok: false, error: 'function ' + o.status + ' ' + String(r.errorType || r.Message || o.err).slice(0, 120) };
    if (o.status === 403 && !o.err) r.notRun = true; // AWS refused the call at the door: no search, no supplier request
    if (r.notRun) counted = 0; else if (Array.isArray(r.sends)) counted = r.sends.length; else if (/^(live-closed|keys-|mode)/.test(r.error || '')) counted = 0;
  } catch (e) { r = { ok: false, error: 'client ' + e.message.slice(0, 80) }; }
  held -= cap; used += counted;
  fs.appendFileSync(out, JSON.stringify({ run: +run, pair: +pair, origin, budget: +budget, adults: +adults, algorithm, dates, mode, at: new Date(t).toISOString(), roundTripMs: Date.now() - t, counted, ...r }) + '\n');
  const bad = (r.sends || []).filter(s => [401, 402, 403, 429].includes(s.status)); if (bad.length) stopped = 'supplier refused with ' + bad[0].status;
  if (!r.ok) stopped = r.error;
  console.log(run, pair, origin, budget, algorithm, r.ok ? (r.cards.map(c => c.route).join(' | ') || 'NO CARDS ' + r.reason) : 'ERROR ' + r.error, '| requests', counted, 'total', used, '| ms', r.searchMs, '| explore', r.explore?.result);
}
(async () => {
  // The two versions of a pair run side by side, so both meet the same supplier prices.
  // --together: every version of a pair starts at the same moment and the next pair waits for all of them, so no version is
  // answered from what the other one has just asked the supplier.
  if (together) while (list.length && !stopped) { const pair = list[0][1], group = list.filter(r => r[1] === pair); list.splice(0, list.length, ...list.filter(r => r[1] !== pair)); await Promise.all(group.map(one)); }
  else await Promise.all(Array.from({ length: parallel }, async () => { while (list.length && !stopped) await one(list.shift()); }));
  console.log('finished; requests', used, 'of', TOTAL, stopped ? 'STOPPED: ' + stopped : '');
})();
