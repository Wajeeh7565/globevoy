#!/usr/bin/env node
// Live comparison of the three private pilot arms by DIRECT LAMBDA INVOKE (no Function URL,
// no public endpoint): V28 vs Verification Stage 1 vs Stage 1 + Opportunity Engine.
// PLAN ONLY by default (no network). Executing makes paid provider requests and requires
// explicit approval: --execute --approved-by <name> plus hard caps.
//
//   node ops/opportunities/live-comparison.mjs                         plan and ceilings
//   node ops/opportunities/live-comparison.mjs --preflight [--profile p]   disarmed preflight per arm (no provider sends)
//   node ops/opportunities/live-comparison.mjs --execute --approved-by "<name>" \
//       --max-invocations 30 --max-sends 640 [--arms v28,s1,s1oe] [--cases id,id] [--profile p] [--ledger dir]
//
// Input format: the pilot wrapper (ops/opportunities/pilot/pilot.cjs, a superset of Codex's
// member-4000 wrapper) accepts only {"caseId": "<fixed case>"} or {"preflight": true}; budgets,
// party and origin are fixed inside the wrapper. Each case runs the arms back to back (matched
// window). Ledger: an input file is created exclusively before each invoke, so an ambiguous
// or timed-out call still consumes the slot and is never retried. AWS_MAX_ATTEMPTS=1.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CASES, combinedEvidenceViolations } = require('./pilot/pilot.cjs');

const argv = process.argv.slice(2), arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; }, has = n => argv.includes(n);
const FUNCTIONS = { v28: 'globevoy-verification-v28', s1: 'globevoy-verification-738a98d', s1oe: 'globevoy-verification-opportunity' };
const ORDER = ['tor-2000-couple-guest', 'tor-2250-couple-member', 'tor-2750-solo-member', 'tor-4000-couple-guest', 'tor-3500-solo-member',
  'lon-3000-solo-member', 'syd-2000-solo-member', 'nyc-4000-couple-member', 'tor-3000-solo-shuffle'];
const arms = arg('--arms', 'v28,s1,s1oe').split(',').map(s => s.trim()).filter(a => FUNCTIONS[a]);
const cases = arg('--cases', ORDER.join(',')).split(',').map(s => s.trim()).filter(id => CASES[id]);
const fn = a => arg('--function-' + a, FUNCTIONS[a]);
// Per-page caps enforced inside the wrapper: V28 56 (32 flights), Stage 1 arms 20.
const pageCap = a => a === 'v28' ? 56 : 20;
const pagesOf = id => CASES[id].pages || 1;
const plan = { arms: Object.fromEntries(arms.map(a => [a, fn(a)])), cases: cases.map(id => ({ id, ...CASES[id] })),
  invocations: cases.length * arms.length,
  sendCeiling: cases.reduce((n, id) => n + pagesOf(id) * arms.reduce((m, a) => m + pageCap(a), 0), 0),
  stopRules: ['shared or hostel room shown', 'card above the protected 90%', 'date/stay violation', 'any flight-memory write (learning must be off)',
    'any blocked endpoint', 'function error or ambiguous invoke', 'same group shown twice in Shuffle'],
  record: ['cards, roles, legs, stays', 'exact quoted total vs protected 90%', 'sends per provider (wrapper meter)', 'stopReason',
    'catalogue used/reason/version', 'shown and failed routes', 'elapsed ms'] };

const profile = arg('--profile', 'globevoy-verification-pilot');
function invoke(name, payload, ledger, label) {
  const input = path.join(ledger, label + '.input.json'), output = path.join(ledger, label + '.result.json');
  fs.writeFileSync(input, JSON.stringify(payload), { flag: 'wx' }); // exclusive: the slot is consumed even if the call fails
  const r = spawnSync('aws', ['lambda', 'invoke', '--profile', profile, '--region', 'us-east-2', '--function-name', name,
    '--invocation-type', 'RequestResponse', '--cli-read-timeout', '110', '--payload', 'fileb://' + input,
    '--query', '{StatusCode:StatusCode,FunctionError:FunctionError}', '--output', 'json', output],
    { encoding: 'utf8', env: { ...process.env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '' }, shell: process.platform === 'win32' });
  if (r.status !== 0) return { error: 'invoke-failed-or-ambiguous', stderr: String(r.stderr || '').slice(0, 300) };
  const meta = JSON.parse(r.stdout || '{}'); let body = null;
  try { body = JSON.parse(fs.readFileSync(output, 'utf8')); } catch { body = null; }
  if (meta.FunctionError) return { error: 'function-error' };
  return body && typeof body === 'object' ? body : { error: 'missing-invoke-result' };
}

function violations(result) {
  const out = [], pages = result?.pages || (result?.page ? [result.page] : []), shown = new Set();
  if (result?.blockedEndpoint > 0) out.push('blocked-endpoint');
  for (const p of pages) {
    if (p.memoryObservations > 0) out.push('flight-memory-write');
    for (const c of p.cards || []) {
      if (c.totalMinor != null && !c.withinReserve) out.push('card-above-protected-budget');
      if ((c.stays || []).some(s => s.live && !s.privateRoom)) out.push('non-private-room-shown');
    }
    for (const r of p.shownRoutes || []) { if (shown.has(r)) out.push('same-group-shown-twice'); shown.add(r); }
  }
  return [...new Set(out)];
}

function combinedPreflightOk(result) {
  return result?.status?.arm === 'opportunity' && result.status.armed === false &&
    Date.parse(result.status.expiresAt) > Date.now() && result.catalogueCurrent === 'present' &&
    result.farePresent === true && result.dailyReadAllowed === true &&
    result.nuiteeProductionKeyPresent === true && result.ignavConfigured === true;
}

if (!has('--execute') && !has('--preflight')) { console.log(JSON.stringify({ mode: 'plan-only', networkCalls: 0, ...plan }, null, 2)); process.exit(0); }
const ledger = path.resolve(arg('--ledger', path.join(os.homedir(), 'Downloads', `globevoy-live-comparison-${Date.now()}`)));
fs.mkdirSync(ledger, { recursive: true });

if (has('--preflight')) {
  const out = Object.fromEntries(arms.map(a => [a, invoke(fn(a), { preflight: true }, ledger, a + '-preflight')]));
  const combined = out.s1oe;
  const failed = Object.values(out).some(result => result?.error || result?.status?.armed !== false) ||
    (arms.includes('s1oe') && !combinedPreflightOk(combined));
  console.log(JSON.stringify({ mode: 'preflight', ok: !failed, providerSends: 0, ledger, out }, null, 2));
  process.exit(failed ? 1 : 0);
}
const approvedBy = arg('--approved-by'), maxCalls = Number(arg('--max-invocations')), maxSends = Number(arg('--max-sends'));
if (!approvedBy || !(maxCalls > 0) || !(maxSends > 0)) { console.error('--execute needs --approved-by, --max-invocations and --max-sends'); process.exit(2); }
if (arms.includes('s1oe')) {
  const preflightPath = path.join(ledger, 's1oe-preflight.result.json');
  let preflight = null;
  try { preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')); } catch {}
  if (!combinedPreflightOk(preflight)) {
    console.error('A passing combined preflight with an unexpired window is required in the same ledger.');
    process.exit(2);
  }
}

const results = [], totals = { invocations: 0, sends: 0 }; let stopped = null;
outer: for (const id of cases) for (const a of arms) {
  if (totals.invocations >= maxCalls) { stopped = 'max-invocations'; break outer; }
  if (totals.sends + pagesOf(id) * pageCap(a) > maxSends) { stopped = 'max-sends'; break outer; }
  const t0 = Date.now(), r = invoke(fn(a), { caseId: id }, ledger, `${a}-${id}`);
  totals.invocations++; totals.sends += Number(r?.totalSends) || 0;
  const v = r?.error ? [r.error] : violations(r);
  results.push({ arm: a, case: id, ms: Date.now() - t0, violations: v, result: r });
  if (!r?.error && a === 's1oe') v.push(...combinedEvidenceViolations(r, CASES[id]));
  if (!r?.error && r.caseId !== id) v.push('case-mismatch');
  if (v.length) { stopped = `${a}/${id}: ${v.join(',')}`; break outer; }
}
const pagesIn = x => x.result?.pages || (x.result?.page ? [x.result.page] : []);
const summary = { approvedBy, finishedAt: new Date().toISOString(), arms: plan.arms, caps: { maxCalls, maxSends }, totals, stopped,
  byArm: Object.fromEntries(arms.map(a => { const rs = results.filter(x => x.arm === a);
    const ms = rs.map(x => x.result?.elapsedMs).filter(Number.isFinite).sort((p, q) => p - q);
    return [a, { cases: rs.length, withCards: rs.filter(x => pagesIn(x).some(p => p.cards?.length)).length,
      cards: rs.reduce((n, x) => n + pagesIn(x).reduce((m, p) => m + (p.cards?.length || 0), 0), 0),
      sends: rs.reduce((n, x) => n + (Number(x.result?.totalSends) || 0), 0), medianMs: ms[Math.floor(ms.length / 2)] ?? null }]; })) };
fs.writeFileSync(path.join(ledger, 'summary.json'), JSON.stringify({ ...summary, results }, null, 2));
console.log(JSON.stringify({ ledger, ...summary }, null, 2));
