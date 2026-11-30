#!/usr/bin/env node
'use strict';
// Production combined activation / deactivation on globevoy-recommendations ($LATEST, the
// function URL's target). Keeps every existing setting; adds (activate) or removes
// (deactivate) only the combined switches. Values are never printed; the environment file
// lives in a private temp dir and is deleted. Refuses if the running code is not the
// expected V30 or if the configuration changed since it was read (revision id).
//   node ops/opportunities/activate-combined.cjs --activate|--deactivate --expected-code <sha256> --approved
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const has = n => process.argv.includes(n), opt = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const FN = 'globevoy-recommendations';
const SWITCHES = {
  FARE_MAP_VERIFICATION_STAGE1: 'on', FARE_MAP_VERIFICATION_BUDGET: '20', FARE_MAP_OPPORTUNITY_CATALOGUE: 'on',
  FARE_MAP_OPPORTUNITY_BUCKET: 'globevoy-opportunity-catalogues-216241083409', FARE_MAP_OPPORTUNITY_PREFIX: 'opportunities-firstrun',
  NUITEE_REQUIRE_FEE_EVIDENCE: 'on'
};
if (!has('--approved') || has('--activate') === has('--deactivate') || !opt('--expected-code')) throw Error('Use --activate or --deactivate with --expected-code and --approved.');
const aws = a => execFileSync('aws', [...a, '--region', 'us-east-2'], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '' } }).trim();
const cfg = JSON.parse(aws(['lambda', 'get-function-configuration', '--function-name', FN, '--output', 'json']));
if (cfg.CodeSha256 !== opt('--expected-code')) throw Error('Running code is not the expected release; refusing.');
let vars = { ...(cfg.Environment?.Variables || {}) };
if (['learn', 'on'].includes(String(vars.FARE_MAP_FLIGHT_CALIBRATION || '').toLowerCase()) || vars.FARE_MAP_OPPORTUNITY_BUILD) throw Error('Flight learning or automatic builds are set; refusing.');
if (has('--activate')) Object.assign(vars, SWITCHES); else for (const k of Object.keys(SWITCHES)) delete vars[k];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-prod-')), file = path.join(dir, 'env.json');
try {
  fs.writeFileSync(file, JSON.stringify({ Variables: vars }), { mode: 0o600 });
  console.log(aws(['lambda', 'update-function-configuration', '--function-name', FN, '--revision-id', cfg.RevisionId, '--environment', 'file://' + file,
    '--query', '{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256}', '--output', 'json']).replace(/\s+/g, ''));
} finally { vars = null; fs.rmSync(file, { force: true }); fs.rmdirSync(dir); }
