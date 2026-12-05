'use strict';
// GV-REC-V2 hybrid activation (docs/releases/GV-REC-V2-HYBRID-ACTIVATION.md): offline checks only. Sends nothing to
// any provider and changes nothing.
//
//   readiness       reads the Lambda's environment variables as JSON on stdin and prints which gates of the hybrid
//                   team test are open. Secret-looking values are never printed (only "set" / "missing").
//                   aws lambda get-function-configuration --function-name globevoy-recommendations --region us-east-2 \
//                     --query Environment.Variables --output json | node ops/planner-v2/hybrid-readiness.cjs readiness
//   calendar-plan   the pair-months a first calendar run would request, with an empty matrix, and the estimated cost.
//                   node ops/planner-v2/hybrid-readiness.cjs calendar-plan --origin YYZ --destinations LIS,MAD \
//                     --intercity LIS-MAD,MAD-LIS --months 2 --max-requests 20
const SECRET = /KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL/i;
const IGNAV_USD_PER_REQUEST = 0.002; // GV-IGNAV-CALENDAR estimate; the owner's US$10 Ignav dashboard limit is the outer bound
const is = (v, word = 'on') => String(v ?? '').trim().toLowerCase() === word;

function readiness(env) {
  const show = k => env[k] === undefined || env[k] === '' ? 'missing' : SECRET.test(k) ? 'set' : String(env[k]);
  const caps = String(env.IGNAV_QUOTA_PURPOSE_CAPS || ''), calCap = Number((/(?:^|,)\s*calendar:(\d+)/.exec(caps) || [])[1]);
  const checks = [
    ['team V2 only', is(env.PLANNER_V2_TEAM_MODE) && !!env.PLANNER_V2_TEAM_SUBS && !['on', 'shadow'].includes(String(env.PLANNER_V2 || '').toLowerCase()), 'PLANNER_V2_TEAM_MODE=on, team hashes set, PLANNER_V2 not on/shadow for everyone'],
    ['flight calibration 1.89', /^travelpayouts-cached:1\.89(:0\.35)?$/.test(String(env.PLANNER_V2_FLIGHT_CALIBRATION || '')), 'PLANNER_V2_FLIGHT_CALIBRATION'],
    ['hybrid inputs for team searches only', is(env.PLANNER_V2_TEAM_HYBRID) && !is(env.SERPAPI_DISCOVERY) && !is(env.IGNAV_CALENDAR_READ), 'PLANNER_V2_TEAM_HYBRID=on; SERPAPI_DISCOVERY and IGNAV_CALENDAR_READ stay off globally'],
    ['calendar bucket', !!env.IGNAV_CALENDAR_BUCKET, 'IGNAV_CALENDAR_BUCKET (+ IGNAV_CALENDAR_PREFIX)'],
    ['calendar purpose cap', calCap > 0 && calCap <= 1000, 'IGNAV_QUOTA_PURPOSE_CAPS=calendar:<1-1000> (first test: 100)'],
    ['calendar collection approved', is(env.IGNAV_CALENDAR_COLLECT) && is(env.IGNAV_CALENDAR_APPROVED, 'true'), 'IGNAV_CALENDAR_COLLECT=on, IGNAV_CALENDAR_APPROVED=true'],
    ['calendar on-demand off', !is(env.IGNAV_CALENDAR_ON_DEMAND), 'IGNAV_CALENDAR_ON_DEMAND stays off (no per-search calendar spend)'],
    ['SerpApi source', is(env.SERPAPI_EXPLORE) || is(env.SERPAPI_DEALS), 'SERPAPI_EXPLORE and/or SERPAPI_DEALS (needs SerpApi written permission)'],
    ['SerpApi key from Secrets Manager', !!env.SERPAPI_SECRET_ID && !env.SERPAPI_API_KEY, 'SERPAPI_SECRET_ID set; SERPAPI_API_KEY absent (a configured key is refused)'],
    ['SerpApi spending guard (fail-closed)', is(env.SERPAPI_QUOTA_ENABLED) && is(env.SERPAPI_QUOTA_APPROVED, 'true') && Number(env.SERPAPI_QUOTA_DAILY) > 0 && Number(env.SERPAPI_QUOTA_HOURLY) > 0
      && Number(env.SERPAPI_QUOTA_BILLING) > 0 && env.SERPAPI_QUOTA_PERIOD === 'monthly' && !!env.SERPAPI_CONTROL_TABLE, 'SERPAPI_QUOTA_ENABLED=on, APPROVED=true, DAILY, HOURLY, BILLING, PERIOD=monthly, SERPAPI_CONTROL_TABLE (+ stop row)'],
    ['SerpApi kill switches off', !is(env.SERPAPI_KILL) && !is(env.SERPAPI_QUOTA_KILL), 'SERPAPI_KILL / SERPAPI_QUOTA_KILL (either one stops every SerpApi request)'],
    ['SerpApi team marker not global', !env.SERPAPI_TEAM_SEARCH, 'SERPAPI_TEAM_SEARCH is set per search by the team gate, never in the configuration'],
    ['SerpApi per-search cap', !(Number(env.SERPAPI_MAX_USD_PER_SEARCH) > 0.05), 'SERPAPI_MAX_USD_PER_SEARCH unset (US$0.05) or lower'],
    ['V2 waits for discovery', Number(env.PLANNER_V2_DEADLINE_MS) >= 6000, 'PLANNER_V2_DEADLINE_MS >= 6000 so V2 can use SerpApi rows (discovery deadline 5 s)']
  ];
  for (const [name, ok, need] of checks) console.log(`${ok ? 'OPEN  ' : 'CLOSED'}  ${name.padEnd(36)} ${need}`);
  console.log('\nValues (secrets shown as set/missing):');
  for (const k of ['PLANNER_V2', 'PLANNER_V2_TEAM_MODE', 'PLANNER_V2_TEAM_HYBRID', 'PLANNER_V2_DEADLINE_MS', 'PLANNER_V2_LIVE_SLOTS', 'PLANNER_V2_LIVE_DEADLINE_MS', 'PLANNER_V2_HOTEL_PREFETCH',
    'PLANNER_V2_FLIGHT_CALIBRATION', 'IGNAV_CALENDAR_BUCKET', 'IGNAV_CALENDAR_PREFIX', 'IGNAV_CALENDAR_COLLECT', 'IGNAV_CALENDAR_APPROVED', 'IGNAV_CALENDAR_READ', 'IGNAV_CALENDAR_ON_DEMAND',
    'IGNAV_QUOTA_PURPOSE_CAPS', 'SERPAPI_DISCOVERY', 'SERPAPI_EXPLORE', 'SERPAPI_DEALS', 'SERPAPI_API_KEY', 'SERPAPI_SECRET_ID', 'SERPAPI_QUOTA_ENABLED', 'SERPAPI_QUOTA_HOURLY', 'SERPAPI_KILL', 'SERPAPI_MAX_USD_PER_SEARCH'])
    console.log(`  ${k}=${show(k)}`);
}

async function calendarPlan(args) {
  const get = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
  const list = v => String(v || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  const { handler } = require('../../backend/services/domain/calendar/calendar-job');
  const { calendarStore, memoryBackend } = require('../../backend/services/domain/calendar/calendar-store');
  const noSend = { integrated: true, async fetchMonth() { throw new Error('dry run: no request is ever sent'); } };
  const r = await handler({ origin: get('origin', 'YYZ'), destinations: list(get('destinations')), intercity: list(get('intercity')), months: Number(get('months', 2)), dryRun: true },
    { env: { IGNAV_CALENDAR_COLLECT: 'on', IGNAV_CALENDAR_APPROVED: 'true', IGNAV_CALENDAR_MAX_REQUESTS: String(get('max-requests', 20)) }, store: calendarStore(memoryBackend()), source: noSend });
  if (!r.ok) { console.error('refused:', r.reason); process.exit(1); }
  for (const j of r.selected) console.log(`${j.kind.padEnd(9)} ${j.from}>${j.to} ${j.month}`);
  console.log(`\n${r.selected.length} requests (about US$${(r.selected.length * IGNAV_USD_PER_REQUEST).toFixed(3)}), ${r.deferred} deferred. Nothing was sent.`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'readiness') { let s = ''; process.stdin.on('data', d => { s += d; }).on('end', () => readiness(JSON.parse(s || '{}'))); }
else if (cmd === 'calendar-plan') calendarPlan(rest);
else { console.error('usage: node ops/planner-v2/hybrid-readiness.cjs readiness < variables.json | calendar-plan --origin YYZ --destinations LIS,MAD [--intercity LIS-MAD] [--months 2] [--max-requests 20]'); process.exit(1); }
