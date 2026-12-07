#!/usr/bin/env node
'use strict';
// GV-V54: set or remove named, non-secret settings on globevoy-recommendations ($LATEST, the function URL's target)
// without touching any other setting. Plan only by default; --apply --approved-by <name> changes the function.
//
//   node ops/release/set-lambda-settings.cjs --expected-code <sha256> [--set NAME=value ...] [--unset NAME ...]
//        [--apply --approved-by <name>] [--function globevoy-recommendations] [--region us-east-2]
//   node ops/release/set-lambda-settings.cjs --show     (settings count, configuration hash and CodeSha256; no change)
//
// Safety:
// - Refuses if the running code is not --expected-code, and writes with the revision id it read, so a configuration
//   changed by someone else in between is never overwritten.
// - Refuses names that look like credentials (KEY, SECRET, TOKEN, PASSWORD, SUBS) and the settings this release keeps
//   off (global V2, the balanced archive): those are separate owner decisions.
// - Prints names, old and new presence and the configuration hash before and after. Values of existing settings are
//   never printed; the environment file lives in a private temp directory and is deleted.
// - The AWS CLI never retries (AWS_MAX_ATTEMPTS=1).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const argv = process.argv.slice(2);
const all = n => argv.flatMap((a, i) => a === n && argv[i + 1] ? [argv[i + 1]] : []);
const opt = (n, d = null) => all(n)[0] ?? d, has = n => argv.includes(n);
const FN = opt('--function', 'globevoy-recommendations'), REGION = opt('--region', 'us-east-2');
const SECRET = /KEY|SECRET|TOKEN|PASSWORD|SUBS/i;
const BLOCKED = new Set(['PLANNER_V2', 'PLANNER_V2_BALANCED_ARCHIVE_TEAM', 'PLANNER_V2_BALANCED_ARCHIVE_SHADOW']);
const NAME = /^[A-Z][A-Z0-9_]{1,80}$/;

const sets = all('--set').map(s => { const i = s.indexOf('='); if (i < 1) throw Error('--set NAME=value'); return [s.slice(0, i), s.slice(i + 1)]; });
const unsets = all('--unset');
for (const n of [...sets.map(s => s[0]), ...unsets]) {
  if (!NAME.test(n)) throw Error('Invalid setting name: ' + n);
  if (SECRET.test(n)) throw Error(n + ' looks like a credential or account list; change it through the approved secret process, not this script.');
  if (BLOCKED.has(n)) throw Error(n + ' is outside this release; it needs its own owner decision.');
}
if (!has('--show') && !sets.length && !unsets.length) throw Error('Nothing to change: give --set NAME=value or --unset NAME.');
if (!has('--show') && !opt('--expected-code')) throw Error('--expected-code <CodeSha256> is required.');
if (has('--apply') && !opt('--approved-by')) throw Error('--apply needs --approved-by <name>.');

const aws = a => execFileSync('aws', [...a, '--region', REGION], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '', AWS_MAX_ATTEMPTS: '1', AWS_RETRY_MODE: 'standard' } }).trim();
const hash = v => crypto.createHash('sha256').update(JSON.stringify(Object.keys(v).sort().map(k => [k, v[k]]))).digest('hex').slice(0, 24);
const cfg = JSON.parse(aws(['lambda', 'get-function-configuration', '--function-name', FN, '--output', 'json']));
if (has('--show')) { const v = cfg.Environment?.Variables || {}; console.log(JSON.stringify({ function: FN, codeSha256: cfg.CodeSha256, settings: Object.keys(v).length, configurationHash: hash(v) })); process.exit(0); }
if (cfg.CodeSha256 !== opt('--expected-code')) throw Error('Running code is ' + cfg.CodeSha256 + ', not the expected release; refusing.');
const before = { ...(cfg.Environment?.Variables || {}) };
const after = { ...before };
for (const [k, v] of sets) after[k] = v;
for (const k of unsets) delete after[k];
const changes = [...sets.map(([k, v]) => ({ name: k, was: k in before ? 'set' : 'unset', now: v })), ...unsets.map(k => ({ name: k, was: k in before ? 'set' : 'unset', now: 'unset' }))];
const summary = { function: FN, mode: has('--apply') ? 'apply' : 'plan', settings: Object.keys(before).length + ' -> ' + Object.keys(after).length,
  configurationHash: hash(before) + ' -> ' + hash(after), changes };
console.log(JSON.stringify(summary, null, 1));
if (!has('--apply')) process.exit(0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-settings-')), file = path.join(dir, 'env.json');
try {
  fs.writeFileSync(file, JSON.stringify({ Variables: after }), { mode: 0o600 });
  console.log(aws(['lambda', 'update-function-configuration', '--function-name', FN, '--revision-id', cfg.RevisionId, '--environment', 'file://' + file,
    '--query', '{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256}', '--output', 'json']).replace(/\s+/g, ''));
  console.log(JSON.stringify({ approvedBy: opt('--approved-by'), appliedAt: new Date().toISOString() }));
} finally { fs.rmSync(file, { force: true }); fs.rmdirSync(dir); }
