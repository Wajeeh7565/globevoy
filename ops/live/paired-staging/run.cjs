'use strict';
// GV-REC-RELIABILITY-008 operator runner: calls one published staging version directly, in the CSV's own order.
//   node run.cjs --csv <file> --version <n> --mode dry|live --out <ndjson> [--runs 1,2] [--dates month|fixed] [--total 1000] [--parallel 2 | --together] [--sets <json>]
// The total cap covers every line already in the output file, reserves each search's full allowance before it starts, and a
// search whose answer is lost is counted at its full allowance. No call is ever retried.
const fs = require('node:fs');
const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const mode = arg('mode', 'dry'), out = arg('out'), version = arg('version'), dates = arg('dates', 'month'), TOTAL = Math.min(1000, Number(arg('total', 1000))), parallel = Math.min(4, Number(arg('parallel', 2)));
if (!out || !/^\d+$/.test(version || '') || !['dry', 'live', 'access'].includes(mode)) { console.error('see the header'); process.exit(2); }
const CITY = { YYZ: ['Toronto (YYZ)', 'main'], YVR: ['Vancouver (YVR)', 'main'], YUL: ['Montreal (YUL)', 'ca'], YYC: ['Calgary (YYC)', 'ca'] };
const FLAGS = Object.fromEntries('FARE_MAP_ARRIVAL_AWARE FARE_MAP_LEG_DATES FARE_MAP_ONWARD_ESTIMATES FARE_MAP_LIKELY_FIRST FARE_MAP_CHECK_MEMORY FARE_MAP_CITY_SWEEP FARE_MAP_SAFE_SLOT_VARIETY NUITEE_MARKET_NAMES'.split(' ').map(k => [k, 'on']));
const extra = JSON.parse(arg('extra', '{}'));
// --explore-cap 8: Explore More gets its own allowance on top of the search's 20. Both count towards --total.
// --hotels-per-minute 40: a pair waits until its hotel requests fit under this level (a pair sent at most 21 on 23 December 2026).
const PACE = Math.max(0, Number(arg('hotels-per-minute', 0)) || 0), PAIR_HOTELS = 22, hotelTimes = [], { waitMs } = require('./pace.cjs');
const EXPLORE = Math.min(8, Math.max(0, Number(arg('explore-cap', 0)) || 0));
// --sets: settings per name in the CSV's algorithm column, e.g. '{"three":{"NUITEE_SEARCH_SECONDS":"6"}}'. A name without a set runs V55.
const sets = { '007': { ...FLAGS, ...extra }, ...JSON.parse(arg('sets', '{}')) }, together = argv.includes('--together');
const { invoke: call, token } = require('./invoke.cjs'), invoke = payload => call(version, payload);
token();
const past = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
let used = past.reduce((n, r) => n + (r.counted || 0), 0), held = 0, stopped = null;
const only = arg('runs', '') ? new Set(arg('runs').split(',')) : null, done = new Set(past.filter(r => !r.notRun).map(r => String(r.run)));
const list = fs.readFileSync(arg('csv'), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1).map(l => l.split(',')).filter(r => (!only || only.has(r[0])) && !done.has(r[0]));
async function one([run, pair, origin, budget, adults, departure, back, algorithm, max]) {
  const search = Math.min(20, Number(max)), cap = search + EXPLORE; if (used + held + cap > TOTAL) { stopped = 'total request cap'; return; }
  held += cap; const t = Date.now(); let r, counted = cap;
  const when = dates === 'fixed' ? { departureDate: departure, returnDate: back, dateMode: 'exact', flexible: 'false' } : { month: departure.slice(0, 7) };
  try {
    const o = await invoke(JSON.stringify({ test: 'GV-008', mode, cap: search, exploreCap: EXPLORE, snapshot: CITY[origin][1], flags: sets[algorithm] || {}, query: { origin: CITY[origin][0], budget, currency: 'CAD', adults, passengers: adults, visitorId: 'gv008-' + pair, varietySeed: 'gv008-' + pair, ...when } }));
    r = JSON.parse(o.body); if (o.err || o.status !== 200) r = { ok: false, error: 'function ' + o.status + ' ' + String(r.errorType || r.Message || o.err).slice(0, 120) };
    if (o.status === 403 && !o.err) r.notRun = true; // AWS refused the call at the door: no search, no supplier request
    if (r.notRun) counted = 0; else if (Array.isArray(r.sends)) counted = r.sends.length; else if (/^(live-closed|keys-|mode)/.test(r.error || '')) counted = 0;
  } catch (e) { r = { ok: false, error: 'client ' + e.message.slice(0, 80) }; }
  held -= cap; used += counted; for (const x of r.sends || []) if (x.provider === 'nuitee') hotelTimes.push(Date.now());
  fs.appendFileSync(out, JSON.stringify({ run: +run, pair: +pair, origin, budget: +budget, adults: +adults, algorithm, dates, mode, at: new Date(t).toISOString(), roundTripMs: Date.now() - t, counted, ...r }) + '\n');
  const bad = (r.sends || []).filter(s => [401, 402, 403, 429].includes(s.status)); if (bad.length) stopped = 'supplier refused with ' + bad[0].status;
  if (!r.ok) stopped = r.error;
  console.log(run, pair, origin, budget, algorithm, r.ok ? (r.cards.map(c => c.route).join(' | ') || 'NO CARDS ' + r.reason) : 'ERROR ' + r.error, '| requests', counted, 'total', used, '| ms', r.searchMs, '| explore', r.explore?.result);
}
(async () => {
  // The two versions of a pair run side by side, so both meet the same supplier prices.
  // --together: every version of a pair starts at the same moment and the next pair waits for all of them, so no version is
  // answered from what the other one has just asked the supplier.
  if (together) while (list.length && !stopped) { const pair = list[0][1], group = list.filter(r => r[1] === pair); list.splice(0, list.length, ...list.filter(r => r[1] !== pair));
    // A pair starts only when the request limit has room for all of its versions.
    if (used + group.reduce((n, r) => n + Math.min(20, Number(r[8])) + EXPLORE, 0) > TOTAL) { stopped = 'total request cap'; break; }
    for (let w; (w = waitMs(hotelTimes, Date.now(), PAIR_HOTELS, PACE)) > 0;) await new Promise(ok => setTimeout(ok, w));
    await Promise.all(group.map(one)); }
  else await Promise.all(Array.from({ length: parallel }, async () => { while (list.length && !stopped) await one(list.shift()); }));
  console.log('finished; requests', used, 'of', TOTAL, stopped ? 'STOPPED: ' + stopped : '');
})();
