#!/usr/bin/env node
'use strict';
// GV-REC-V2-V52: offline Nuitée verification timing from saved CloudWatch exports (gv-verification-invocation records).
//   aws logs filter-log-events --log-group-name /aws/lambda/globevoy-recommendations --filter-pattern '"gv-verification-invocation"' \
//     --start-time <ms> --output json > .cache/nuitee/logs-<date>.json
//   node ops/nuitee/verification-timing.cjs .cache/nuitee/logs-*.json --out .cache/nuitee/timing.json
// Reads counts and timings only (no hotel IDs, names or prices are in these records). Prints latency distributions,
// where hotel quotes were cut off (client timeout vs search deadline), how late hotel checks start, overlap, repeats,
// and a what-if table for session deadlines 8-30 s, client limits 8/12/15 s, with and without early hotel starts.
// Outputs belong under .cache/ (not tracked by Git).
const fs = require('fs');
const argv = process.argv.slice(2), oi = argv.indexOf('--out');
const outFile = oi >= 0 ? argv[oi + 1] : null;
const files = argv.filter((a, i) => oi < 0 || (i !== oi && i !== oi + 1));
if (!files.length) { console.error('usage: verification-timing.cjs <logs.json> ... [--out <file>]'); process.exit(2); }
const inv = new Map();
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8');
  const re = /\{\\?"event\\?":\\?"gv-verification-invocation\\?"/g; let m;
  while ((m = re.exec(raw))) {
    // Take the balanced JSON object from this point (it may be escaped inside a JSON string).
    let txt = raw.slice(m.index);
    const escaped = txt.startsWith('{\\"');
    if (escaped) txt = txt.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    let depth = 0, end = -1, inStr = false;
    for (let i = 0; i < txt.length; i++) { const c = txt[i];
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { if (!--depth) { end = i + 1; break; } } }
    if (end < 0) continue;
    try { const o = JSON.parse(txt.slice(0, end)); if (o.invocationId && o.verification) inv.set(o.invocationId, o); } catch (_) {}
  }
}
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
const dist = a => ({ n: a.length, p50: pct(a, 50), p75: pct(a, 75), p90: pct(a, 90), p95: pct(a, 95), max: a.length ? Math.max(...a) : null });
const sends = [], attempts = [], invs = [];
for (const o of inv.values()) {
  const v = o.verification;
  invs.push({ audience: o.inputs?.audience, deadlineMs: v.deadlineMs, maxSends: v.maxSends, elapsedMs: v.elapsedMs, shown: v.verifiedShownCount, pool: v.estimatedPoolSize,
    stopReason: v.stopReason || null, nuiteeSends: v.usage?.nuitee?.sends || 0, ignavSends: v.usage?.ignav?.sends || 0, latencyMs: o.latencyMs, version: o.algorithmVersion });
  for (const a of v.attempts || []) {
    const nu = (a.providerRequests || []).filter(r => r.provider === 'nuitee'), ig = (a.providerRequests || []).filter(r => r.provider === 'ignav');
    attempts.push({ deadlineMs: v.deadlineMs, stage: a.stage, reason: a.reason, flightOutcome: a.flightOutcome, stayOutcomes: a.stayOutcomes || [], timing: a.timing || {},
      cities: (a.cities || []).join('>'), nu, ig, inv: o.invocationId, legs: a.legs });
    for (const r of a.providerRequests || []) sends.push({ ...r, deadlineMs: v.deadlineMs, attemptStage: a.stage, attemptReason: a.reason });
  }
}
const nu = sends.filter(s => s.provider === 'nuitee');
const by = (arr, k) => arr.reduce((t, x) => (t[x[k]] = (t[x[k]] || 0) + 1, t), {});
const lat = arr => dist(arr.map(s => s.latencyMs).filter(Number.isFinite));
// When did a cancelled Nuitée send start, relative to the session deadline (how much time it was given)?
const cancelled = nu.filter(s => /cancel/.test(s.outcome));
const given = cancelled.map(s => s.deadlineMs - s.startedMs);
// Attempts eliminated at the hotel stage whose flights were fine.
const staysLost = attempts.filter(a => a.flightOutcome === 'ok' && a.stage !== 'verified');
// Overlap: maximum number of Nuitée sends in flight at once per invocation.
const overlap = [];
for (const o of inv.values()) { const rs = (o.verification.attempts || []).flatMap(a => a.providerRequests || []).filter(r => r.provider === 'nuitee' && Number.isFinite(r.startedMs));
  let mx = 0; for (const r of rs) { const end = r.startedMs + (r.latencyMs ?? 1e9); mx = Math.max(mx, rs.filter(q => q.startedMs <= r.startedMs && q.startedMs + (q.latencyMs ?? 1e9) > r.startedMs).length); } if (rs.length) overlap.push(mx); }
// Repeats: the same city and dates checked by more than one attempt in one invocation (hotel request for same stay).
let repeatStays = 0, stayChecks = 0;
for (const o of inv.values()) { const seen = new Map();
  for (const a of o.verification.attempts || []) { const n = (a.providerRequests || []).filter(r => r.provider === 'nuitee').length; if (!n) continue;
    const k = (a.cities || []).join('>') + '|' + (a.legs || []).map(l => l.date || '').join(','); stayChecks++; if (seen.has(k)) repeatStays++; seen.set(k, 1); } }
const out = {
  invocations: inv.size, byAudienceDeadline: by(invs.map(i => ({ k: `${i.audience}/${i.deadlineMs}` })), 'k'),
  versions: by(invs, 'version'),
  nuitee: { sends: nu.length, byOutcome: by(nu, 'outcome'), byStatus: by(nu.map(s => ({ s: String(s.status) })), 's'),
    latencyAll: lat(nu), latencyResponded: lat(nu.filter(s => s.outcome === 'response')), latencyClientTimeout: lat(nu.filter(s => s.outcome === 'timeout')),
    latencyCancelled: lat(cancelled), startedMs: dist(nu.map(s => s.startedMs)), cancelledGivenMs: dist(given),
    respondedOver8s: nu.filter(s => s.outcome === 'response' && s.latencyMs > 8000).length, respondedOver12s: nu.filter(s => s.outcome === 'response' && s.latencyMs > 12000).length,
    maxInFlight: dist(overlap) },
  ignav: { sends: sends.filter(s => s.provider === 'ignav').length, latencyResponded: lat(sends.filter(s => s.provider === 'ignav' && s.outcome === 'response')) },
  attempts: { total: attempts.length, byStage: by(attempts, 'stage'), byReason: by(attempts, 'reason'),
    flightsOkStaysNotVerified: staysLost.length, flightsOkStaysReasons: by(staysLost, 'reason'),
    staysStartedMs: dist(attempts.map(a => a.timing.staysStartedMs).filter(Number.isFinite)),
    flightsMs: dist(attempts.map(a => a.timing.flightsMs).filter(Number.isFinite)), staysMs: dist(attempts.map(a => a.timing.staysMs).filter(Number.isFinite)) },
  invocationOutcome: { shownZero: invs.filter(i => !i.shown).length, stopReasons: by(invs.map(i => ({ r: i.stopReason || 'none' })), 'r'), elapsedMs: dist(invs.map(i => i.elapsedMs)) },
  repeats: { stayChecks, repeatStays }
};
// Timeout strategies (offline): with a client limit of L ms, which responded sends would still have answered, and which
// cancelled or timed-out sends had at least L ms of time? (Responded latencies are observed; cancelled ones are censored.)
out.strategies = [8000, 12000, 15000, 20000, 25000, 30000].map(L => ({ limitMs: L,
  respondedWithin: nu.filter(s => s.outcome === 'response' && s.latencyMs <= L).length,
  respondedLost: nu.filter(s => s.outcome === 'response' && s.latencyMs > L).length,
  censoredStillPending: nu.filter(s => s.outcome !== 'response' && Number.isFinite(s.latencyMs) && s.latencyMs < L).length }));
const answered = nu.filter(s => s.outcome === 'response').map(s => s.latencyMs).sort((a, b) => a - b);
const F = t => answered.filter(l => l <= t).length / Math.max(1, answered.length);
const condP = (c, t) => { const tail = 1 - F(c); return tail <= 0 ? 0 : Math.max(0, (F(t) - F(c)) / tail); };
function answeredPct(D, client, early) {
  let ok = 0;
  for (const s of nu) {
    const start = early ? Math.min(s.startedMs, 500) : s.startedMs, limit = Math.min(client, D - start);
    if (limit <= 0) continue;
    if (s.outcome === 'response') ok += s.latencyMs <= limit ? 1 : 0;
    else ok += condP(s.latencyMs, limit) * (s.outcome === 'timeout' ? 0.5 : 1);
  }
  return +(ok / Math.max(1, nu.length) * 100).toFixed(1);
}
out.whatIf = [];
for (const D of [8000, 15000, 20000, 25000, 30000]) for (const client of [8000, 12000, 15000]) for (const early of [false, true])
  out.whatIf.push({ sessionMs: D, clientMs: client, earlyStays: early, answeredPct: answeredPct(D, client, early) });
if (outFile) fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
