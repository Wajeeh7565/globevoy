#!/usr/bin/env node
'use strict';
// Node port of Set-OpportunityPilot.ps1 / Codex's Renew-PilotFunction.ps1 for machines without
// PowerShell 7. Sets the private combined arm's environment on the reused candidate function:
// the selected V28 settings projection (credential never printed), Codex's common pilot
// settings, and the opportunity settings. No Function URL, no code change here.
//   node set-opportunity-pilot.cjs --action renew|arm|disarm --expires-at <ISO> --aws-change-approved [--live-spend-approved]
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; }, has = n => argv.includes(n);
const action = opt('--action'), expires = new Date(opt('--expires-at', ''));
const FUNCTION = 'globevoy-verification-738a98d', REGION = 'us-east-2', ACCOUNT = '216241083409';
const ROLE = `arn:aws:iam::${ACCOUNT}:role/globevoy-verification-pilot-execution`;
if (!['renew', 'arm', 'disarm'].includes(action)) throw Error('--action renew|arm|disarm');
if (!has('--aws-change-approved') || (action === 'arm' && !has('--live-spend-approved'))) throw Error('Obtain AWS change approval and, for arm, separate provider spend approval.');
const now = Date.now();
if (!(expires.getTime() > now) || expires.getTime() > now + 2 * 3600e3) throw Error('Use the approved end time within two hours.');
const aws = (args, o = {}) => execFileSync('aws', [...args, '--region', REGION], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' }, shell: process.platform === 'win32', ...o }).trim();
if (aws(['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text']) !== ACCOUNT) throw Error('AWS account verification failed.');
const LIVE_INPUTS = ['IGNAV_API_KEY', 'NUITEE_WHITELABEL_DOMAIN', 'FARE_MAP_STRICT_MULTI_CITY', 'FARE_MAP_PREFETCH_ROUTE_DATES', 'FARE_MAP_COMFORT_MODE',
  'FARE_MAP_HUGE_MAX_CITIES', 'PRICE_INDEX_PLANNING', 'FARE_MAP_ABROAD_BACKUPS', 'FARE_MAP_EXPERIENCE', 'FARE_MAP_READ_CONCURRENCY', 'FARE_MAP_DYNAMIC_DESTINATIONS',
  'FARE_MAP_GUEST_ORDER', 'FARE_MAP_ROLE_RULES', 'FARE_MAP_ROUTE_DATES', 'PRICE_INDEX_STORAGE', 'FARE_MAP_BEST_USE_TOPUP', 'FARE_MAP_SINGLE_CITY_FALLBACK',
  'NUITEE_HOTEL_CLASS', 'FARE_MAP_FOUR_CITY_LIVE', 'FARE_MAP_HOTEL_PLAN', 'FARE_MAP_VISITOR_VARIETY', 'FARE_MAP_MULTI_CITY_HINT', 'FARE_MAP_GUEST_ARRIVAL_RISK', 'FARE_MAP_REFRESH_ROTATION'];
const projection = 'Environment.Variables.{' + LIVE_INPUTS.map(k => `${k}:${k}`).join(',') + '}';
let vars = JSON.parse(aws(['lambda', 'get-function-configuration', '--function-name', 'globevoy-recommendations', '--qualifier', '28', '--query', projection, '--output', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] }));
if (!String(vars.IGNAV_API_KEY || '').trim()) throw Error('The approved Ignav credential is unavailable.');
vars = Object.fromEntries(Object.entries(vars).filter(([, v]) => v != null));
Object.assign(vars, {
  GV_PILOT_ARM: 'opportunity', GV_PILOT_LIVE: action === 'arm' ? 'on' : 'off', GV_PILOT_EXPIRES_AT: expires.toISOString().replace(/\.\d{3}Z$/, 'Z'),
  FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_FLIGHT_CALIBRATION: 'off', FARE_MAP_TABLE: 'globevoy-fare-map', ENABLE_FARE_MAP_OPTIMIZER: 'true',
  ENABLE_FARE_MAP_JOB: 'false', FARE_MAP_REQUIRE_LIVE: 'true', FARE_MAP_OLD_ENGINE_FALLBACK: 'false', FARE_MAP_SHOW_ESTIMATES: 'false', GLOBEVOY_USE_MOCKS: 'false',
  CAD_TO_USD: '0.735', ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_FARE_COALESCE: 'on', IGNAV_SHARED_LEASE: 'off', IGNAV_QUOTA_ENABLED: 'off', IGNAV_USAGE_LOG: 'on',
  ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'arn:aws:secretsmanager:us-east-2:216241083409:secret:globevoy/production/nuitee-2j7Pej',
  GV_ANALYTICS: 'on', GV_ANALYTICS_EXACT_VERIFICATION_INPUTS: 'off', GV_ANALYTICS_VERIFICATION_STAY_COSTS: 'off',
  FARE_MAP_OPPORTUNITY_CATALOGUE: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_OPPORTUNITY_BUCKET: 'globevoy-opportunity-catalogues-216241083409',
  FARE_MAP_OPPORTUNITY_PREFIX: 'opportunities-firstrun', NUITEE_REQUIRE_FEE_EVIDENCE: 'on', FARE_MAP_FALLBACK_TIERS: 'on',
  ...(has('--availability-first') ? { FARE_MAP_AVAILABILITY_FIRST: 'on' } : {})
});
const checked = JSON.parse(aws(['lambda', 'get-function-configuration', '--function-name', FUNCTION, '--query', '{Role:Role,Handler:Handler}', '--output', 'json']));
if (checked.Role !== ROLE || checked.Handler !== 'pilot.handler') throw Error('Pilot role or handler does not match. Refusing update.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-pilot-')), file = path.join(dir, 'environment.json');
try {
  fs.writeFileSync(file, JSON.stringify({ Variables: vars }), { mode: 0o600 });
  console.log(aws(['lambda', 'update-function-configuration', '--function-name', FUNCTION, '--environment', 'file://' + file,
    '--query', '{FunctionName:FunctionName,State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256,Handler:Handler}', '--output', 'json']));
} finally { vars = null; fs.rmSync(file, { force: true }); fs.rmdirSync(dir); }
