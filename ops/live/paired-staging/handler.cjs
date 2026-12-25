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
async function load(names = Object.keys(SECRETS)) {
  if (keys && names.every(n => keys[n])) return keys;
  const sm = require('@aws-sdk/client-secrets-manager'), client = new sm.SecretsManagerClient({ region: 'us-east-2', maxAttempts: 2 }), out = { ...keys };
  for (const [name, SecretId] of Object.entries(SECRETS)) if (names.includes(name)) out[name] = value(name, (await client.send(new sm.GetSecretValueCommand({ SecretId }))).SecretString);
  return keys = out;
}
exports.handler = async e => {
  if (e?.requestContext || e?.headers || e?.rawPath || e?.test !== 'GV-008') return { statusCode: 403, body: 'closed' };
  // Hotel-only test: reads the Nuitée key alone.
  if (['hotels', 'hotels-dry', 'hotels-access'].includes(e.mode)) {
    const live = e.mode !== 'hotels-dry'; if (live && !(until() > Date.now())) return { ok: false, error: 'live-closed' };
    let key = null; if (live) { try { key = (await load(['nuitee'])).nuitee; } catch (x) { return { ok: false, error: 'keys-' + String(x.name).slice(0, 40) }; } }
    if (e.mode === 'hotels-access') return { ok: /^prod_/.test(key || '') }; // no supplier request
    const pretend = async (u, i) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(require('./engine.cjs').pretend('nuitee', JSON.parse(i.body))) });
    try { return await require('./hotel-limit.cjs').run({ live, stays: e.stays, key, settings: path.join(__dirname, 'data/settings.json'), ...(live ? {} : { fetch: pretend }) }); } catch (x) { return { ok: false, error: String(x.message).slice(0, 80) }; }
  }
  // GV-REC-BREAKTHROUGH-010, trip bank builder: one supplier request per call, asked by the builder of the December tests (branch release/trip-bank-prod-001).
  if (['check', 'check-dry'].includes(e.mode)) {
    const live = e.mode === 'check'; if (live && !(until() > Date.now())) return { ok: false, error: 'live-closed' };
    if (!e.leg === !e.stay) return { ok: false, error: 'one leg or one stay' };
    let key = 'dry'; const name = e.leg ? 'ignav' : 'nuitee'; if (live) { try { key = (await load([name]))[name]; } catch (x) { return { ok: false, error: 'keys-' + String(x.name).slice(0, 40) }; } }
    const pretend = async (u, i) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(require('./engine.cjs').pretend(name, JSON.parse(i.body), 300)) });
    const checks = require('../../trip-bank/checks.cjs'), real = globalThis.fetch;
    if (!live) globalThis.fetch = async () => { throw Error('closed: practice mode has no network'); }; // whatever an adapter falls back to
    try { return { ok: true, ...(await checks[e.leg ? 'checkLeg' : 'checkStay'](e.leg || e.stay, { env: checks.settings(e.settings && !live ? e.settings : path.join(__dirname, 'data/settings.json')), key, ...(live ? {} : { fetch: pretend }) })) }; }
    catch (x) { return { ok: false, error: /^supplier refused/.test(x.message) ? x.message : 'check-failed' }; } finally { globalThis.fetch = real; }
  }
  if (!['dry', 'live', 'access'].includes(e.mode)) return { ok: false, error: 'mode' };
  if (e.mode !== 'dry' && !(until() > Date.now())) return { ok: false, error: 'live-closed' };
  let given = {};
  if (e.mode !== 'dry') { try { given = await load(); } catch (x) { return { ok: false, error: 'keys-' + String(x.name).slice(0, 40) }; } }
  if (e.mode === 'access') return { ok: !!given.ignav && /^prod_/.test(given.nuitee || '') }; // no supplier request
  const cap = Math.min(20, Math.max(0, Number(e.cap) || 0)), t = Date.now();
  const child = fork(path.join(__dirname, 'engine.cjs'), { env: { PATH: process.env.PATH, NODE_ENV: 'production', TZ: 'UTC', GV_ROOT: path.join(__dirname, '../../..') }, execArgv: ['--max-old-space-size=1400'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const row = await new Promise(ok => { let r = null; const stop = setTimeout(() => child.kill('SIGKILL'), 175000);
    child.on('message', m => { r = m; }); child.on('exit', c => { clearTimeout(stop); ok(r || { ok: false, error: 'engine-exit-' + c }); });
    child.send({ mode: e.mode, query: e.query, flags: e.flags, keys: given, cap, exploreCap: Math.min(8, Math.max(0, Number(e.exploreCap) || 0)), explore: e.explore !== false, snapshot: path.join(__dirname, 'data', e.snapshot === 'ca' ? 'ca.json.gz' : 'main.json.gz'), settings: path.join(__dirname, 'data/settings.json'), bank: path.join(__dirname, 'data/bank.json') }); });
  return { ...row, wallMs: Date.now() - t };
};
