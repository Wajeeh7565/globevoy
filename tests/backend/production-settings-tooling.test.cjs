'use strict';
// GV-V54 review: production settings tooling refusals (ops/release/set-lambda-settings.cjs) and SerpApi pilot secret
// handling (ops/serpapi/flights-comparison-pilot.cjs). No AWS or provider request: the scripts run with an empty PATH
// (so the AWS CLI cannot start) and with fetch replaced by a stub that records and refuses any network call.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../..');
const SETTINGS = path.join(REPO, 'ops/release/set-lambda-settings.cjs');
const PILOT = path.join(REPO, 'ops/serpapi/flights-comparison-pilot.cjs');
const isolatedEnv = extra => ({ PATH: '', SystemRoot: process.env.SystemRoot || '', ...extra });
const settings = (...args) => spawnSync(process.execPath, [SETTINGS, '--expected-code', 'test-code', ...args], { encoding: 'utf8', env: isolatedEnv(), cwd: REPO });

// ---- set-lambda-settings ------------------------------------------------------------------------------------------
test('quota settings are refused before any AWS call, with a pointer to the coordinated procedure', () => {
  for (const args of [['--set', 'IGNAV_QUOTA_DAILY=1200'], ['--unset', 'IGNAV_QUOTA_HOURLY'], ['--set', 'IGNAV_QUOTA_ENABLED=off'],
    ['--set', 'IGNAV_QUOTA_PURPOSE_CAPS=calendar:1090'], ['--set', 'SERPAPI_QUOTA_BILLING=250'], ['--set', 'IGNAV_CONTROL_TABLE=other'],
    ['--set', 'FARE_MAP_LAYOVER_RULE=on', '--set', 'IGNAV_QUOTA_DAILY=1200']]) {
    const r = settings(...args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /quota/i, args.join(' '));
    assert.match(r.stderr, /V54-OPERATIONS\.md/, args.join(' '));
    assert.doesNotMatch(r.stderr, /ENOENT/, 'refused before the AWS CLI is started: ' + args.join(' '));
  }
});

test('the public Planner V2 switch, credential-like names and production-sensitive settings stay refused', () => {
  const cases = { PLANNER_V2: /owner decision/, PLANNER_V2_BALANCED_ARCHIVE_TEAM: /owner decision/,
    SERPAPI_API_KEY: /credential/, NUITEE_SECRET_ID: /credential/, IGNAV_TOKEN: /credential/,
    AWS_REGION: /production-sensitive/, NODE_OPTIONS: /production-sensitive/, FARE_MAP_TABLE: /production-sensitive/,
    IGNAV_CALENDAR_BUCKET: /production-sensitive/, COGNITO_USER_POOL_ID: /production-sensitive/, ALLOWED_ORIGINS: /production-sensitive/ };
  for (const [name, why] of Object.entries(cases)) {
    for (const args of [['--set', name + '=x'], ['--unset', name]]) {
      const r = settings(...args);
      assert.notEqual(r.status, 0, name);
      assert.match(r.stderr, why, name);
      assert.doesNotMatch(r.stderr, /ENOENT/, name);
    }
  }
});

test('ordinary feature settings still pass validation and reach the (unavailable) AWS CLI', () => {
  for (const args of [['--set', 'FARE_MAP_LAYOVER_RULE=on', '--set', 'FARE_MAP_MAX_STOPS=2'], ['--unset', 'GV_ANALYTICS_VERIFICATION_STAY_COSTS'],
    ['--set', 'IGNAV_CALENDAR_COLLECT=on', '--set', 'IGNAV_CALENDAR_APPROVED=true']]) {
    const r = settings(...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ENOENT/, 'validation passed; only the missing AWS CLI stopped it: ' + args.join(' '));
  }
});

test('RC2 set-lambda-settings --apply waits for function-updated-v2 and verifies final Active/Successful revision & hash', () => {
  const { run, hashVars } = require(SETTINGS);
  const calls = [];
  let vars = { EXISTING: '1' };
  let rev = 'rev-1';
  const expectedAfter = hashVars({ EXISTING: '1', FARE_MAP_LAYOVER_RULE: 'on' });
  const mockAws = args => {
    calls.push(args.join(' '));
    if (args[1] === 'get-function-configuration') {
      return JSON.stringify({ CodeSha256: 'code-v54', RevisionId: rev, State: 'Active', LastUpdateStatus: 'Successful', Environment: { Variables: vars } });
    }
    if (args[1] === 'update-function-configuration') {
      vars = { EXISTING: '1', FARE_MAP_LAYOVER_RULE: 'on' };
      rev = 'rev-2';
      return JSON.stringify({ State: 'Active', LastUpdateStatus: 'InProgress', CodeSha256: 'code-v54', RevisionId: rev });
    }
    if (args[1] === 'wait' && args[2] === 'function-updated-v2') return '';
    throw new Error('unexpected aws command: ' + args.join(' '));
  };
  const out = run(['--expected-code', 'code-v54', '--set', 'FARE_MAP_LAYOVER_RULE=on', '--apply', '--approved-by', 'owner'], { aws: mockAws, log: () => {} });
  assert.equal(out.receipt.verified, true);
  assert.equal(out.receipt.revisionId, 'rev-2');
  assert.equal(out.receipt.configurationHash, expectedAfter);
  assert.ok(calls.some(c => c.includes('wait function-updated-v2')), 'must wait for Lambda update completion');
  assert.equal(calls.filter(c => c.includes('get-function-configuration')).length, 2, 'reads before AND verifies after update');

  // Fails closed if post-wait status is not Successful.
  const failingAws = args => {
    if (args[1] === 'get-function-configuration' && calls.length > 0 && args._post) return '';
    if (args[1] === 'update-function-configuration') { rev = 'rev-3'; return JSON.stringify({ State: 'Active', LastUpdateStatus: 'InProgress' }); }
    if (args[1] === 'wait') return '';
    const isSecond = rev === 'rev-3';
    return JSON.stringify({
      CodeSha256: 'code-v54', RevisionId: rev, State: 'Active',
      LastUpdateStatus: isSecond ? 'Failed' : 'Successful',
      Environment: { Variables: isSecond ? { EXISTING: '1', FARE_MAP_LAYOVER_RULE: 'on' } : { EXISTING: '1' } }
    });
  };
  rev = 'rev-1';
  assert.throws(() => run(['--expected-code', 'code-v54', '--set', 'FARE_MAP_LAYOVER_RULE=on', '--apply', '--approved-by', 'owner'], { aws: failingAws, log: () => {} }), /Active\/Successful/);
});

// ---- SerpApi pilot ------------------------------------------------------------------------------------------------
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-pilot-test-'));
const stub = path.join(stubDir, 'no-network.cjs');
fs.writeFileSync(stub, "globalThis.fetch = async (url) => { process.stderr.write('NETWORK-ATTEMPT ' + String(url).split('?')[0] + '\\n'); throw new Error('network blocked'); };\n");
test.after(() => fs.rmSync(stubDir, { recursive: true, force: true }));
const pilot = (args, env = {}) => spawnSync(process.execPath, ['--require', stub, PILOT, ...args], { encoding: 'utf8', env: isolatedEnv(env), cwd: REPO });

test('--account without a key refuses before any request (no api_key=undefined call)', () => {
  const r = pilot(['--account']);
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /NETWORK-ATTEMPT/);
  assert.match(r.stderr, /key/i);
});

test('a secret that is not the expected JSON object fails with a fixed message that never contains the secret', () => {
  const { parseSecret } = require(PILOT);
  const secret = 'fake-serpapi-key-for-tests-0000000000';
  for (const raw of [secret, `"${secret}"`, `{"apiKey": ${secret}}`, '{"other":"x"}', '{"apiKey":""}', '', null]) {
    let message = null;
    try { parseSecret(raw); } catch (e) { message = String(e.message) + String(e.stack) + String(e.cause ?? ''); }
    assert.ok(message, 'refused: ' + JSON.stringify(raw)?.slice(0, 8));
    assert.doesNotMatch(message, /fake-serpapi-key|0000000000/, 'the secret is never in the error');
  }
  assert.equal(parseSecret(JSON.stringify({ apiKey: secret })), secret);
});

test('the pilot prints only fixed messages for unexpected failures', () => {
  const { safeMessage } = require(PILOT);
  assert.equal(safeMessage(new SyntaxError('Unexpected token \'s\', "fake-serpapi-key-abc" is not valid JSON')), 'SyntaxError');
  assert.doesNotMatch(safeMessage(Object.assign(new Error('fetch https://serpapi.com/account.json?api_key=fake-serpapi-key-abc failed'))), /fake-serpapi-key|api_key/);
});
