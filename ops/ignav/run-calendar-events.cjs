#!/usr/bin/env node
'use strict';
// GV-REC-V2-V52: operator runner for paid Ignav calendar events. Plan only by default; --run invokes.
//
//   node ops/ignav/run-calendar-events.cjs <outDir> <event.json> [<event.json> ...]            (plan: counts only)
//   node ops/ignav/run-calendar-events.cjs <outDir> <event.json> ... --run [--spacing-sec 70]  (invoke, one at a time)
//   node ops/ignav/run-calendar-events.cjs <outDir> <event.json> ... --reconcile [--apply]     (list / resolve ambiguous jobs)
//
// Paid-request safety (the V51 pilot lost 108 paid results when the AWS CLI silently re-invoked timed-out runs):
// - The AWS CLI never retries: AWS_MAX_ATTEMPTS=1 and a 120 s read timeout (longer than the 90 s function timeout).
// - Each event carries a runId (added from the file name when missing). The function refuses a second run while one
//   holds the lease, and a re-run of the same runId skips jobs already finished, so nothing is bought twice.
// - Stops at the first refusal, invoke error, ok:false, stopped run, fewer than 80% successful requests or 0 cells.
// - Unfinished jobs (deferredJobs) are written as <name>.resume.json with the same runId, to run on a later day.
// - Inside the function every paid request is claimed in the run record before it is sent (GV-V54 Phase 2). A job
//   claimed without a recorded outcome (or ending in a timeout or other ambiguous failure) is reported in
//   'ambiguous', is never re-sent by a resume, and stops this runner. --reconcile invokes the function with
//   { reconcile: true, runId } for each event (no paid request): it lists the ambiguous jobs and the evidence found in
//   the stored matrix; --apply also marks resolved those with evidence. Jobs without evidence stay ambiguous.
// Events must keep at most 14 jobs (4 rounds at concurrency 4 finish inside 90 s even if every request times out).
// Collection also needs IGNAV_CALENDAR_COLLECT=on and IGNAV_CALENDAR_APPROVED=true on the function (owner approval).
// Output files hold the function's counts only; no credentials are read or printed.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');

const MAX_JOBS = 14;
const argv = process.argv.slice(2);
const flag = n => argv.includes(n), opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i && argv[i - 1] === '--spacing-sec') && !(i && argv[i - 1] === '--function') && !(i && argv[i - 1] === '--region'));
const [outDir, ...events] = positional;
if (!outDir || !events.length) { console.error('usage: run-calendar-events.cjs <outDir> <event.json> ... [--run]'); process.exit(2); }
const fn = opt('--function', 'globevoy-recommendations'), region = opt('--region', 'us-east-2');
const spacingMs = Math.max(0, Number(opt('--spacing-sec', 70))) * 1000;

function load(file) {
  const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (ev.globevoyJob !== 'ignav-calendar' || !Array.isArray(ev.jobs)) throw new Error(`${file}: not a calendar jobs event`);
  if (ev.jobs.length > MAX_JOBS) throw new Error(`${file}: ${ev.jobs.length} jobs; at most ${MAX_JOBS} per invocation`);
  if (ev.dryRun) throw new Error(`${file}: dryRun events are for planning, not for --run`);
  const runId = ev.runId || path.basename(file, '.json').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  return { ...ev, runId, maxRequests: Math.min(Number(ev.maxRequests) || ev.jobs.length, ev.jobs.length) };
}

const plan = events.map(f => ({ file: f, event: load(f) }));
const total = plan.reduce((s, p) => s + p.event.maxRequests, 0);
console.log(JSON.stringify({ mode: flag('--run') ? 'run' : 'plan', events: plan.length, maxRequests: total, estimatedUsdAt0_002: +(total * 0.002).toFixed(3),
  runIds: plan.map(p => p.event.runId) }));
const reconcileMode = flag('--reconcile');
if (!flag('--run') && !reconcileMode) process.exit(0);
const reconcileEvent = ev => ({ globevoyJob: 'ignav-calendar', origin: ev.origin, ...(ev.storeOrigin ? { storeOrigin: ev.storeOrigin } : {}), runId: ev.runId, reconcile: true, apply: flag('--apply') });

fs.mkdirSync(outDir, { recursive: true });
const env = { ...process.env, AWS_PAGER: '', MSYS_NO_PATHCONV: '1', AWS_MAX_ATTEMPTS: '1', AWS_RETRY_MODE: 'standard' };
const aws = a => execFileSync('aws', [...a, '--region', region], { encoding: 'utf8', env }).trim();
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const summary = [];
for (let i = 0; i < plan.length; i++) {
  if (i) sleep(spacingMs);
  const { file, event } = plan[i], name = path.basename(file, '.json');
  const input = path.join(outDir, name + (reconcileMode ? '.reconcile.sent.json' : '.sent.json')), out = path.join(outDir, name + (reconcileMode ? '.reconcile.out.json' : '.out.json'));
  fs.writeFileSync(input, JSON.stringify(reconcileMode ? reconcileEvent(event) : event));
  const t0 = Date.now();
  let meta;
  try {
    meta = JSON.parse(aws(['lambda', 'invoke', '--function-name', fn, '--cli-binary-format', 'raw-in-base64-out', '--cli-read-timeout', '120',
      '--cli-connect-timeout', '10', '--payload', 'fileb://' + input, out, '--output', 'json']));
  } catch (_) {
    // No retry here either: the function may still be running. Its lease refuses a re-run until it ends; re-running the
    // same file later resumes the same runId without buying finished jobs again.
    summary.push({ name, runId: event.runId, error: 'invoke-failed-not-retried' }); console.log(JSON.stringify(summary.at(-1))); break;
  }
  const r = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (reconcileMode) {
    const s = { name, runId: event.runId, reconcile: true, ok: r.ok, reason: r.reason || null, applied: r.applied ?? null, ambiguous: (r.ambiguous || []).length,
      resolved: r.resolved || [], unresolved: r.unresolved || [] };
    summary.push(s); console.log(JSON.stringify(s));
    if (meta.FunctionError || !r.ok) { console.log('STOP after', name); break; }
    continue;
  }
  const s = { name, runId: event.runId, ms: Date.now() - t0, functionError: meta.FunctionError || null, ok: r.ok, reason: r.reason || null, stopped: r.stopped || null,
    attempted: r.attempted ?? 0, succeeded: r.succeeded ?? 0, alreadyDone: r.alreadyDone ?? 0, cells: r.totals?.cells ?? 0, saved: r.saved?.saved ?? null,
    saveError: r.saveError || null, claimError: r.claimError || null, ambiguous: r.ambiguous || [], deferredJobs: (r.deferredJobs || []).length };
  if ((r.deferredJobs || []).length) fs.writeFileSync(path.join(outDir, name + '.resume.json'), JSON.stringify({ ...event, jobs: r.deferredJobs, maxRequests: r.deferredJobs.length }));
  summary.push(s); console.log(JSON.stringify(s));
  const sent = Number(s.attempted);
  if (meta.FunctionError || !r.ok || s.stopped || s.ambiguous.length || (sent && (s.succeeded / sent < 0.8 || s.cells === 0))) { console.log('STOP after', name); break; }
}
fs.writeFileSync(path.join(outDir, reconcileMode ? 'reconcile-summary.json' : 'summary.json'), JSON.stringify(summary, null, 1));
