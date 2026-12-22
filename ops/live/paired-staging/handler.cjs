'use strict';
// GV-REC-RELIABILITY-008 staging wrapper: a published version of globevoy-recommendations-staging, called directly by the
// operator. The public address always serves $LATEST, which stays the original code. One search per call, one process per
// search (no shared price cache between the two versions). Live calls need an end time and stop working after it.
const fs = require('node:fs'), { fork } = require('node:child_process'), path = require('node:path');
// The end time is a file inside the package. A package built without one can never go live.
const until = () => { try { return Date.parse(fs.readFileSync(path.join(__dirname, 'data/live-until.txt'), 'utf8').trim()); } catch (_) { return NaN; } };
const SECRETS = { ignav: 'globevoy/production/ignav', nuitee: 'globevoy/production/nuitee' };
let keys = null;
const value = (name, s) => { if (!String(s).startsWith('{')) return s; const o = JSON.parse(s); return o.apiKey || o[name.toUpperCase() + '_API_KEY'] || o.api_key; };
async function load() {
  if (keys) return keys;
  const sm = require('@aws-sdk/client-secrets-manager'), client = new sm.SecretsManagerClient({ region: 'us-east-2', maxAttempts: 2 }), out = {};
  for (const [name, SecretId] of Object.entries(SECRETS)) out[name] = value(name, (await client.send(new sm.GetSecretValueCommand({ SecretId }))).SecretString);
  return keys = out;
}
exports.handler = async e => {
  if (e?.requestContext || e?.headers || e?.rawPath || e?.test !== 'GV-008') return { statusCode: 403, body: 'closed' };
  if (!['dry', 'live', 'access'].includes(e.mode)) return { ok: false, error: 'mode' };
  if (e.mode !== 'dry' && !(until() > Date.now())) return { ok: false, error: 'live-closed' };
  let given = {};
  if (e.mode !== 'dry') { try { given = await load(); } catch (x) { return { ok: false, error: 'keys-' + String(x.name).slice(0, 40) }; } }
  if (e.mode === 'access') return { ok: !!given.ignav && /^prod_/.test(given.nuitee || '') }; // no supplier request
  const cap = Math.min(20, Math.max(0, Number(e.cap) || 0)), t = Date.now();
  const child = fork(path.join(__dirname, 'engine.cjs'), { env: { PATH: process.env.PATH, NODE_ENV: 'production', TZ: 'UTC', GV_ROOT: path.join(__dirname, '../../..') }, execArgv: ['--max-old-space-size=1400'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const row = await new Promise(ok => { let r = null; const stop = setTimeout(() => child.kill('SIGKILL'), 175000);
    child.on('message', m => { r = m; }); child.on('exit', c => { clearTimeout(stop); ok(r || { ok: false, error: 'engine-exit-' + c }); });
    child.send({ mode: e.mode, query: e.query, flags: e.flags, keys: given, cap, explore: e.explore !== false, snapshot: path.join(__dirname, 'data', e.snapshot === 'ca' ? 'ca.json.gz' : 'main.json.gz'), settings: path.join(__dirname, 'data/settings.json') }); });
  return { ...row, wallMs: Date.now() - t };
};
