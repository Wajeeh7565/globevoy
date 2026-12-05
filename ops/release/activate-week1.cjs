#!/usr/bin/env node
'use strict';
// GV-REC-CHECKPOINT-1: controlled activation / rollback of week 1 settings on globevoy-recommendations
// ($LATEST, the function URL's target). Keeps every other setting; adds (--activate) or removes
// (--deactivate) only the named step's keys. Values are never printed; only key names and a settings
// hash. The environment file lives in a private temp dir and is deleted. Refuses when the running code
// is not --expected-code, when the configuration changed since it was read (revision id), or when
// FARE_MAP_SHORT_TRIPS would be on.
//   node ops/release/activate-week1.cjs --step dedupe-stable --activate --expected-code <sha256> [--dry-run] [--approved]
// Without --approved (or with --dry-run) nothing is written.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const FN = 'globevoy-recommendations';
const STEPS = {
  // Checkpoint 1, step D.
  'dedupe-stable': { FARE_MAP_DEDUPE_ROUTES: 'on', FARE_MAP_STABLE_RESULTS: 'on' },
  // Checkpoint 2, one at a time after step D has held for 48 h.
  'member-fill': { FARE_MAP_MEMBER_FILL: 'initial' },
  'layover-rule': { FARE_MAP_LAYOVER_RULE: 'on' },
  // GV-REC-V2-V48: Planner V2 reads the fare collector's date pass (team V2 searches only; V2 runs for no one else).
  // Owner approval and a controlled validation first (docs/releases/GV-REC-V2-DATEPASS-ACTIVATION.md).
  'v2-date-pass': { PLANNER_V2_DATE_PASS: 'on' }
};
const FORBIDDEN_ON = ['FARE_MAP_SHORT_TRIPS'];

const settingsHash = vars => crypto.createHash('sha256')
  .update(JSON.stringify(Object.keys(vars).sort().map(k => [k, vars[k]]))).digest('hex').slice(0, 16);

// Pure: the new settings and the key names that change. Throws on anything unsafe.
function plan(vars, step, mode) {
  const keys = STEPS[step];
  if (!keys) throw Error(`Unknown step "${step}". Steps: ${Object.keys(STEPS).join(', ')}`);
  if (!['activate', 'deactivate'].includes(mode)) throw Error('Mode must be activate or deactivate.');
  const next = { ...vars };
  if (mode === 'activate') Object.assign(next, keys); else for (const k of Object.keys(keys)) delete next[k];
  for (const k of FORBIDDEN_ON) if (next[k] != null && String(next[k]).trim().toLowerCase() !== 'off') throw Error(`${k} must stay off; refusing.`);
  const changed = [...new Set([...Object.keys(vars), ...Object.keys(next)])].filter(k => vars[k] !== next[k]).sort();
  return { next, changed, before: settingsHash(vars), after: settingsHash(next) };
}

function main(argv) {
  const has = n => argv.includes(n), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  if (has('--activate') === has('--deactivate') || !opt('--step') || !opt('--expected-code'))
    throw Error('Use --step <name> with --activate or --deactivate, and --expected-code <sha256>.');
  const write = has('--approved') && !has('--dry-run');
  const aws = a => execFileSync('aws', [...a, '--region', 'us-east-2'], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '', MSYS_NO_PATHCONV: '1' } }).trim();
  const cfg = JSON.parse(aws(['lambda', 'get-function-configuration', '--function-name', FN, '--output', 'json']));
  if (cfg.CodeSha256 !== opt('--expected-code')) throw Error('Running code is not the expected release; refusing.');
  let vars = { ...(cfg.Environment?.Variables || {}) };
  const p = plan(vars, opt('--step'), has('--activate') ? 'activate' : 'deactivate');
  console.log(JSON.stringify({ function: FN, revision: cfg.RevisionId, changedKeys: p.changed, keysBefore: Object.keys(vars).length,
    keysAfter: Object.keys(p.next).length, hashBefore: p.before, hashAfter: p.after, write }));
  vars = null;
  if (!write || !p.changed.length) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gv-prod-')), file = path.join(dir, 'env.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ Variables: p.next }), { mode: 0o600 });
    console.log(aws(['lambda', 'update-function-configuration', '--function-name', FN, '--revision-id', cfg.RevisionId, '--environment', 'file://' + file,
      '--query', '{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256}', '--output', 'json']).replace(/\s+/g, ''));
  } finally { p.next = null; fs.rmSync(file, { force: true }); fs.rmdirSync(dir); }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
}
module.exports = { STEPS, plan, settingsHash };
