#!/usr/bin/env node
'use strict';
// GV-REC-V2-V49 task D: operator command for the AeroDataBox schedule collector. Dry run by default.
//
// Plan and cost (no request, no key needed):
//   node ops/schedules/collect-schedules.cjs --airports YYZ:America/Toronto --from 2027-01-12 --to 2027-01-18
//     [--window-hours 12] [--units-per-call 2] [--usd-per-unit 0.0] [--max-requests 20] [--max-units 40] [--max-usd 1]
//
// Collect (only with owner approval of the plan, the budget and the provider terms):
//   SCHEDULE_COLLECT=on ADB_API_KEY=... node ops/schedules/collect-schedules.cjs ... --run --approved-by <name> --plan <plan>
//     [--base-url https://aerodatabox.p.rapidapi.com] [--key-header X-RapidAPI-Key] [--retain-days 7]
//   or, instead of ADB_API_KEY: --secret globevoy/production/aerodatabox (Secrets Manager JSON { apiKey, host }; read with
//   the caller's AWS credentials, held in memory only, never printed). The host field sets --base-url.
//   Raw captures are kept at most --retain-days (default 7, the AeroDataBox standard caching limit); expired captures are
//   purged before every run. Derived route statistics (--derive) are aggregates and are not subject to that limit.
//   SCHEDULE_COLLECT_KILL=on stops before the next send. A rerun with the same ledger resumes: collected windows are skipped.
//
// Offline outputs (from local captures; no request):
//   --quality                quality counts of the captured records (no raw rows printed)
//   --packet <file>          gv-adb-offline-v1 packet for Codex's owner-schedule normaliser (stays under .cache/)
//   --derive [<file>]        GV-V54: derived route statistics for the planner pre-screen (route-stats.json under .cache/)
//   --purge                  delete captures past their retain-until date
//   --owner-manifest <file>  with --quality or --packet: read authorized owner-supplied responses in place instead of
//                            .cache/schedules/captures. The manifest is JSON:
//                            { "airport": "YYZ", "timeZone": "America/Toronto", "fetchedAt": "<UTC>",
//                              "files": [{ "file": "yyz_0000-0800.json", "fromLocal": "2027-01-12T00:00", "toLocal": "2027-01-12T08:00" }] }
//                            File paths are relative to the manifest; toLocal is the exclusive end. Nothing is copied.
//
// Everything is written under .cache/schedules/ (not tracked by Git). Raw provider responses never leave this machine
// from this command; there is no upload. The key is read from the environment and never printed or stored.
const fs = require('fs'), path = require('path');
const adb = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const col = require('../../backend/services/domain/schedules/schedule-collector');
const norm = require('../../backend/services/domain/schedules/schedule-normalize');

const repo = path.resolve(__dirname, '../..');
const root = path.join(repo, '.cache', 'schedules');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] == null || argv[i + 1].startsWith('--') ? true : argv[++i];
  return o;
}
const num = v => v == null || v === true ? null : Number(v);
// Hours a captured window covers. Collector windows carry an inclusive toLocal minute (e.g. 11:59) and the exclusive
// UTC end, so the UTC span is used when present; owner-manifest windows have an exclusive toLocal and no UTC span.
function windowHours(w) {
  const s = Date.parse(w.windowStartUtc), e = Date.parse(w.windowEndUtc);
  if (Number.isFinite(s) && Number.isFinite(e)) return (e - s) / 3600000;
  return (Date.parse(w.toLocal + 'Z') - Date.parse(w.fromLocal + 'Z')) / 3600000;
}
// Length of a local calendar day in hours: 24, or 23/25 on a clock change; 24 when the zone is unknown.
function localDayHours(localDate, timeZone) {
  if (!timeZone) return 24;
  const next = new Date(Date.parse(localDate + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const h = (norm.localToUtc(next + 'T00:00', timeZone) - norm.localToUtc(localDate + 'T00:00', timeZone)) / 3600000;
  return Number.isFinite(h) ? h : 24;
}
function insideCache(file) {
  const full = path.resolve(file);
  if (!full.startsWith(path.join(repo, '.cache') + path.sep) && full.startsWith(repo + path.sep)) throw new Error('Outputs inside the repository must stay under .cache/: ' + file);
  return full;
}
function fileStore(file) {
  return { load: () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
    save: s => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(s, null, 1)); } };
}
function readCaptures(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => ({ file: path.join(dir, f), ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
}
function readOwnerManifest(file) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Number.isFinite(Date.parse(m.fetchedAt))) throw new Error('owner manifest: fetchedAt (UTC) is required');
  return (m.files || []).map(f => {
    const window = col.ownerWindow({ airport: f.airport || m.airport, timeZone: f.timeZone || m.timeZone, fromLocal: f.fromLocal, toLocal: f.toLocal });
    const response = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), f.file), 'utf8'));
    return { file: f.file, meta: { window, fetchedAt: f.fetchedAt || m.fetchedAt, source: 'owner-supplied' }, response };
  });
}
function marketLookup() {
  const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  const rows = I.rows(), map = new Map();
  for (const r of [...rows.filter(I.eligible), ...rows]) for (const a of r.unifiedRegistry?.origin?.airportCodes || []) if (!map.has(a)) map.set(a, I.code(r));
  return code => map.get(code) || null;
}

async function main() {
  const a = args(process.argv.slice(2));
  const ledgerFile = insideCache(a.ledger || path.join(root, 'ledger.json'));
  const capturesDir = insideCache(a['captures-dir'] || path.join(root, 'captures'));

  if (a.purge) {
    const now = Date.now(); let removed = 0;
    for (const c of readCaptures(capturesDir)) if (Date.parse(c.meta?.retainUntil) < now) { fs.unlinkSync(c.file); removed++; }
    console.log(JSON.stringify({ purged: removed }));
    return;
  }
  if (a.quality || a.packet) {
    const caps = a['owner-manifest'] ? readOwnerManifest(path.resolve(a['owner-manifest'])) : readCaptures(capturesDir);
    const moves = caps.flatMap(c => adb.movementsFromResponse(c.response, { airport: c.meta.window.airport, airportTimeZone: c.meta.window.timeZone }));
    const { stats } = norm.buildDataset(moves);
    const outsideWindow = caps.reduce((n, c) => n + col.outsideWindow(c.response, c.meta.window), 0);
    const out = { captures: caps.length, requests: caps.length, stats, rowsOutsideStatedWindow: outsideWindow };
    if (a.packet) {
      const fetched = caps.map(c => c.meta.fetchedAt).sort();
      const days = caps.map(c => c.meta.window.localDate).sort();
      const { packet, unresolvedAirports } = col.toOwnerPacket({ captures: caps.map(c => ({ window: c.meta.window, response: c.response, fetchedAt: c.meta.fetchedAt })),
        asOf: fetched.at(-1), from: days[0], to: days.at(-1), marketFor: marketLookup() });
      const file = insideCache(a.packet === true ? path.join(root, 'owner-packet.json') : a.packet);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(packet));
      Object.assign(out, { packet: path.relative(repo, file), packetAirports: packet.airports.length, unresolvedAirports });
    }
    console.log(JSON.stringify(out, null, 1));
    return;
  }
  // GV-V54: derived route statistics (schedule-intelligence.js) for the planner pre-screen. Counts, local times of day
  // and durations only; no flight-level row is written. An airport-day counts as covered only when its captured windows
  // add up to the whole local day (23 or 25 h on a clock-change day).
  if (a.derive) {
    const si = require('../../backend/services/domain/schedules/schedule-intelligence');
    const caps = a['owner-manifest'] ? readOwnerManifest(path.resolve(a['owner-manifest'])) : readCaptures(capturesDir);
    const moves = caps.flatMap(c => adb.movementsFromResponse(c.response, { airport: c.meta.window.airport, airportTimeZone: c.meta.window.timeZone }));
    const { operations } = norm.buildDataset(moves);
    const hours = new Map();
    for (const c of caps) {
      const w = c.meta.window, k = w.airport + '|' + w.localDate;
      hours.set(k, (hours.get(k) || 0) + windowHours(w));
    }
    const zones = new Map(caps.map(c => [c.meta.window.airport, c.meta.window.timeZone]));
    const windows = [...hours].map(([k, h]) => { const [airport, localDate] = k.split('|'); return { airport, localDate, status: h >= localDayHours(localDate, zones.get(airport)) ? 'ok' : 'partial' }; });
    const fetched = caps.map(c => c.meta.fetchedAt).sort(), days = caps.map(c => c.meta.window.localDate).sort();
    const ds = si.deriveRouteStats({ operations, windows, provenance: { provider: 'aerodatabox', collectedFrom: days[0] || null, collectedTo: days.at(-1) || null, observedAt: fetched.at(-1) || null },
      expiryDays: num(a['expiry-days']) || undefined });
    const file = insideCache(a.derive === true ? path.join(root, 'route-stats.json') : a.derive);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(ds));
    console.log(JSON.stringify({ derived: path.relative(repo, file), routes: ds.routes.length, coveredAirports: ds.coverage.length,
      fullWeekAirports: ds.coverage.filter(c => c.fullWeek).length, expiresAt: ds.expiresAt }, null, 1));
    return;
  }

  if (!a.airports || !a.from || !a.to) { console.error('Usage: --airports YYZ:America/Toronto[,...] --from YYYY-MM-DD --to YYYY-MM-DD [options]; see the header.'); process.exit(2); }
  const airports = String(a.airports).split(',').map(s => { const [code, timeZone] = s.split(':'); return { code, timeZone }; });
  const windows = col.planWindows({ airports, fromDate: a.from, toDate: a.to, windowHours: num(a['window-hours']) || 12 });
  const use = adb.usage({ unitsPerTier: a['units-per-call'] ? { TIER_2: num(a['units-per-call']) } : null, usdPerUnit: num(a['usd-per-unit']) });
  const caps = { maxRequests: num(a['max-requests']), maxUnits: num(a['max-units']), maxUsd: num(a['max-usd']) };
  const ledger = col.createLedger(fileStore(ledgerFile));
  const run = a.run === true;
  if (run && (!a['approved-by'] || !a.plan)) { console.error('--run needs --approved-by <name> and --plan <approved plan id>'); process.exit(2); }
  if (run && caps.maxRequests == null) { console.error('--run needs --max-requests'); process.exit(2); }
  let key = process.env.ADB_API_KEY, secretHost = null;
  if (run && a.secret) {
    const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
    const sm = new SecretsManagerClient({ region: a.region || 'us-east-2', maxAttempts: 1 });
    const v = JSON.parse((await sm.send(new GetSecretValueCommand({ SecretId: String(a.secret) }))).SecretString || '{}');
    key = v.apiKey; secretHost = v.host || null;
    if (secretHost && !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(rapidapi\.com|api\.market|aerodatabox\.com)$/.test(secretHost)) { console.error('Secret host is not an AeroDataBox endpoint; refusing to send the key there.'); process.exit(2); }
  }
  if (run && !key) { console.error('No key: set ADB_API_KEY or pass --secret <name>'); process.exit(2); }
  const retainDays = Math.max(1, Math.min(7, num(a['retain-days']) || 7));
  if (run) { const now = Date.now(); let purged = 0; for (const c of readCaptures(capturesDir)) if (Date.parse(c.meta?.retainUntil) < now) { fs.unlinkSync(c.file); purged++; } if (purged) console.log(JSON.stringify({ purgedExpiredCaptures: purged })); }
  const saveCapture = async ({ window, response, fetchedAt }) => {
    fs.mkdirSync(capturesDir, { recursive: true });
    const meta = { provider: adb.PROVIDER, window, fetchedAt, retainUntil: new Date(Date.parse(fetchedAt) + retainDays * 86400000).toISOString(),
      licence: { plan: String(a.plan), authorizedBy: String(a['approved-by']), purpose: 'internal-planning', redistribution: false } };
    fs.writeFileSync(path.join(capturesDir, `${window.airport}_${window.fromLocal.replace(':', '')}.json`), JSON.stringify({ meta, response }));
  };
  const keyHeader = a['key-header'] || 'X-RapidAPI-Key';
  const baseUrl = a['base-url'] || (secretHost ? 'https://' + secretHost : adb.DEFAULT_BASE_URL);
  const keyHeaders = run ? { [keyHeader]: key, ...(/rapidapi\.com/.test(baseUrl) ? { 'X-RapidAPI-Host': new URL(baseUrl).host } : {}) } : {};
  const result = await col.collect({ windows, adapter: adb, fetch: run ? globalThis.fetch : null, keyHeaders, baseUrl, env: process.env,
    approved: run, dryRun: !run, ledger, caps, use, saveCapture, limiter: col.createRateLimiter({ minIntervalMs: num(a['min-interval-ms']) || 1000 }) });
  const { coverage, ...summary } = result;
  console.log(JSON.stringify({ ...summary, ...(coverage ? { coverage: { airportDays: coverage.airportDays, complete: coverage.complete, partial: coverage.partial, missing: coverage.missing } } : {}), ledger: path.relative(repo, ledgerFile) }, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { _internal: { windowHours, localDayHours } };
