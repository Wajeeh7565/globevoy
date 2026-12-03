#!/usr/bin/env node
'use strict';
// GV-REC-V2 production smoke for the dark deploy and team shadow. Makes PAID searches (Ignav flights, Nuitee hotels:
// about 8-14 Ignav requests per search) only with --execute; without it, prints the plan and exits.
//   node ops/planner-v2/smoke.cjs --phase dark   [--execute]   guest search: V2 must be absent; preflight allows Authorization
//   node ops/planner-v2/smoke.cjs --phase team   [--execute]   needs GV_TEAM_TOKEN (a team member's own access token, set in
//                                                              their shell; never pasted into chat or committed): V2 summary present
//   node ops/planner-v2/smoke.cjs --logs [--minutes 30]         read-only: Lambda REPORT lines (duration, max memory) and
//                                                              planner-v2 log lines, errors, quota outcomes
// Origin header: https://globevoy.com. No setting is changed by this script.
const { execFileSync } = require('node:child_process');
const API = process.env.GLOBEVOY_PRODUCTION_API_BASE_URL || 'https://7pibv4zp7tzx7qcyrymwsh44ta0wtrei.lambda-url.us-east-2.on.aws';
const FN = 'globevoy-recommendations', REGION = 'us-east-2', ORIGIN = 'https://globevoy.com';
const args = process.argv.slice(2), arg = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const QUERY = { origin: 'Toronto (YYZ)', budget: '3000', currency: 'CAD', adults: '1', pool: '1', poolShow: '1', routeRole: 'best-balance' };

async function search(headers) {
  const url = API + '/api/generated-tour?' + new URLSearchParams(QUERY), t0 = Date.now();
  const r = await fetch(url, { headers: { Origin: ORIGIN, Accept: 'application/json', ...headers } });
  const body = await r.json().catch(() => ({}));
  const tours = [body.tour, ...(body.tours || [])].filter(Boolean);
  return { status: r.status, ms: Date.now() - t0, tours: tours.length, served: tours.map(t => t.selectionSource), plannerV2: body.diagnostics?.plannerV2 || null, reason: body.reason || body.noTrip?.title || null };
}
async function preflight() {
  const r = await fetch(API + '/api/generated-tour', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
  return { status: r.status, allowHeaders: r.headers.get('access-control-allow-headers'), allowOrigin: r.headers.get('access-control-allow-origin') };
}
function logs(minutes) {
  const since = String(Date.now() - minutes * 60000), q = (pattern) => JSON.parse(execFileSync('aws', ['logs', 'filter-log-events', '--log-group-name', '/aws/lambda/' + FN, '--region', REGION,
    '--start-time', since, '--filter-pattern', pattern, '--query', 'events[].message', '--output', 'json'], { encoding: 'utf8', maxBuffer: 64 << 20 }) || '[]');
  const reports = q('REPORT').map(m => ({ ms: Number(m.match(/Duration: ([\d.]+)/)?.[1]), mem: Number(m.match(/Max Memory Used: (\d+)/)?.[1]), size: Number(m.match(/Memory Size: (\d+)/)?.[1]) }));
  const v2 = q('"planner-v2"').map(m => { try { return JSON.parse(m.slice(m.indexOf('{'))); } catch { return { raw: m.slice(0, 200) }; } });
  const errors = q('?ERROR ?"Task timed out" ?"Runtime.ImportModuleError"').length, quota = q('"ignav-quota"').map(m => (m.match(/ignav-quota-[a-z-]+/) || [])[0]).filter(Boolean);
  const qn = (a, p) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
  return { invocations: reports.length, durationMs: { p50: qn(reports.map(r => r.ms), 0.5), p95: qn(reports.map(r => r.ms), 0.95), max: Math.max(0, ...reports.map(r => r.ms || 0)) },
    maxMemoryMb: Math.max(0, ...reports.map(r => r.mem || 0)), memorySizeMb: reports[0]?.size || null, errors, quotaOutcomes: [...new Set(quota)],
    plannerV2: v2.map(x => ({ mode: x.mode, team: !!x.team, ok: x.ok, ms: x.ms, timings: x.timings, optimality: x.optimality, cause: x.cause, error: x.error || x.reason })) };
}

(async () => {
  if (args.includes('--logs')) { console.log(JSON.stringify(logs(Number(arg('--minutes')) || 30), null, 1)); return; }
  const phase = arg('--phase');
  if (!['dark', 'team'].includes(phase)) { console.error('use --phase dark|team or --logs'); process.exit(1); }
  const token = process.env.GV_TEAM_TOKEN;
  if (phase === 'team' && !token) { console.error('GV_TEAM_TOKEN is not set (a team member sets their own access token in their shell).'); process.exit(1); }
  console.log(`plan: 1 preflight + 1 ${phase} search for ${QUERY.origin} C$${QUERY.budget} (PAID: about 8-14 Ignav requests and a few Nuitee requests)`);
  if (!args.includes('--execute')) { console.log('dry run: add --execute to make the search'); return; }
  const pf = await preflight();
  const r = await search(phase === 'team' ? { Authorization: 'Bearer ' + token } : {});
  const checks = { preflight204: pf.status === 204, preflightAllowsAuthorization: /authorization/i.test(pf.allowHeaders || ''), search200: r.status === 200,
    ...(phase === 'dark' ? { v2Absent: !r.plannerV2 } : { v2Present: !!r.plannerV2, v2Team: !!r.plannerV2?.team, v2Ok: !!r.plannerV2?.ok }) };
  console.log(JSON.stringify({ preflight: pf, search: { ...r, plannerV2: r.plannerV2 && { mode: r.plannerV2.mode, team: r.plannerV2.team, ok: r.plannerV2.ok, ms: r.plannerV2.ms, optimality: r.plannerV2.optimality, top: r.plannerV2.top } }, checks }, null, 1));
  process.exitCode = Object.values(checks).every(Boolean) ? 0 : 2;
})().catch(e => { console.error(e.message); process.exit(1); });
