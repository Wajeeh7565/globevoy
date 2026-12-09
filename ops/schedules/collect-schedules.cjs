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
//     [--release-reserved] [--break-stale-lock]
//   or, instead of ADB_API_KEY: --secret globevoy/production/aerodatabox (Secrets Manager JSON { apiKey, host }; read with
//   the caller's AWS credentials, held in memory only, never printed). The host field sets --base-url.
//   The key is sent only to https://aerodatabox.p.rapidapi.com exactly (protocol and hostname, no port, no userinfo;
//   --base-url and the secret host are checked against that; redirects are refused).
//   Only one collector runs per ledger: <ledger>.lock is created exclusively. A lock left by a process that is no longer
//   running is reported as stale; --break-stale-lock removes it (never a lock whose process is alive).
//   Every paid request is counted and reserved in the ledger (atomic write) before it is sent. A reservation without a
//   recorded outcome (crash or kill mid-request) is reported, not resent; after checking the provider dashboard the
//   operator may pass --release-reserved to send those windows again.
//   Raw captures are kept at most 7 days from fetchedAt (--retain-days may only shorten it); captures past that, or with
//   a missing or invalid fetchedAt/retainUntil, are purged at the start of EVERY invocation (plan, run, --quality,
//   --packet, --derive, --purge) and are never read. Derived route statistics (--derive) are aggregates and are not
//   subject to that limit. SCHEDULE_COLLECT_KILL=on stops before the next send. A rerun with the same ledger resumes:
//   collected windows are skipped.
//
// Offline outputs (from local captures; no request):
//   --quality                quality counts of the captured records (no raw rows printed)
//   --packet <file>          gv-adb-offline-v1 packet for Codex's owner-schedule normaliser (stays under .cache/)
//   --derive [<file>]        GV-V54: derived route statistics for the planner pre-screen (route-stats.json under .cache/)
//   --purge                  delete expired captures only (the same purge also runs first on every other path)
//   --owner-manifest <file>  with --quality or --packet: read authorized owner-supplied responses in place instead of
//                            .cache/schedules/captures. The manifest is JSON:
//                            { "airport": "YYZ", "timeZone": "America/Toronto", "fetchedAt": "<UTC>",
//                              "files": [{ "file": "yyz_0000-0800.json", "fromLocal": "2027-01-12T00:00", "toLocal": "2027-01-12T08:00" }] }
//                            File paths are relative to the manifest; toLocal is the exclusive end. Nothing is copied.
//                            A manifest whose fetchedAt is more than 7 days old is refused (same retention limit).
//
// Everything is written under .cache/schedules/ (not tracked by Git). Raw provider responses never leave this machine
// from this command; there is no upload. The key is read from the environment and never printed or stored.
const fs = require('fs'), os = require('os'), path = require('path');
const adb = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const col = require('../../backend/services/domain/schedules/schedule-collector');
const norm = require('../../backend/services/domain/schedules/schedule-normalize');

const repo = path.resolve(__dirname, '../..');
const root = path.join(repo, '.cache', 'schedules');
const DAY = 86400000;
const MAX_RETAIN_DAYS = 7;
// The only destination the provider key may be sent to (exact hostname, https, default port).
const ALLOWED_KEY_HOSTS = Object.freeze(['aerodatabox.p.rapidapi.com']);
const STALE_LOCK_MS = 24 * 3600000;

// Errors raised by this command carry a fixed, secret-free message and are printed as is; anything else is printed
// only by its class/code, because runtime messages (e.g. JSON.parse) can echo their input.
class CollectorError extends Error { constructor(message, exitCode = 2) { super(message); this.name = 'CollectorError'; this.exitCode = exitCode; } }
function safeErrorMessage(e) {
  if (e instanceof CollectorError) return e.message;
  return `Unexpected ${e?.name || 'error'}${e?.code ? ' (' + String(e.code).replace(/[^\w.-]/g, '') + ')' : ''}; details withheld so no secret material is printed.`;
}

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
const nextDate = d => new Date(Date.parse(d + 'T00:00:00Z') + DAY).toISOString().slice(0, 10);
// Length of a local calendar day in hours: 24, or 23/25 on a clock change; 24 when the zone is unknown.
function localDayHours(localDate, timeZone) {
  if (!timeZone) return 24;
  const h = (norm.localToUtc(nextDate(localDate) + 'T00:00', timeZone) - norm.localToUtc(localDate + 'T00:00', timeZone)) / 3600000;
  return Number.isFinite(h) ? h : 24;
}
// UTC interval of a captured window: the half-open UTC span, or (owner windows without one) the local range.
function windowInterval(w) {
  const s = Date.parse(w.windowStartUtc), e = Date.parse(w.windowEndUtc);
  if (Number.isFinite(s) && Number.isFinite(e)) return [s, e];
  if (!w.timeZone) return [NaN, NaN];
  return [norm.localToUtc(w.fromLocal, w.timeZone), norm.localToUtc(w.toLocal, w.timeZone)];
}
// Hours of one local day covered by the union of the given windows (overlaps and duplicates count once; a window that
// runs into the next day only counts its part of this day).
function coveredDayHours(windows, localDate, timeZone) {
  const dayStart = norm.localToUtc(localDate + 'T00:00', timeZone), dayEnd = norm.localToUtc(nextDate(localDate) + 'T00:00', timeZone);
  const parts = windows.map(windowInterval).map(([s, e]) => [Math.max(s, dayStart), Math.min(e, dayEnd)]).filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  let total = 0, curS = null, curE = null;
  for (const [s, e] of parts) {
    if (curE == null || s > curE) { if (curE != null) total += curE - curS; curS = s; curE = e; } else curE = Math.max(curE, e);
  }
  if (curE != null) total += curE - curS;
  return total / 3600000;
}
// Airport-days touched by a window (its start date and, for a window crossing midnight, the next local date).
function windowDates(w) {
  const [s, e] = windowInterval(w);
  if (!Number.isFinite(s) || !w.timeZone) return [w.localDate];
  const first = norm.wall(s, w.timeZone).slice(0, 10), last = norm.wall(e - 1, w.timeZone).slice(0, 10);
  return first === last ? [first] : [first, last];
}

function insideCache(file) {
  const full = path.resolve(file);
  if (!full.startsWith(path.join(repo, '.cache') + path.sep) && full.startsWith(repo + path.sep)) throw new CollectorError('Outputs inside the repository must stay under .cache/: ' + file);
  return full;
}
// Atomic JSON write: temp file in the same directory, fsync, then rename over the target.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'wx');
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}
function fileStore(file) {
  return { load: () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
    save: s => writeAtomic(file, JSON.stringify(s, null, 1)) };
}

// Exclusive collector lock (one run per ledger). A lock whose process is gone (same host) or older than 24 h is stale:
// reported, and removed only with breakStale. A lock held by a live process is never broken.
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function acquireLock(file, { breakStale = false, now = Date.now() } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const info = JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: new Date(now).toISOString() });
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeFileSync(fd, info); } finally { fs.closeSync(fd); }
      let released = false;
      return () => { if (released) return; released = true; try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file); } catch {} };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let held = null;
    try { held = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const sameHost = held?.hostname === os.hostname();
    const alive = sameHost && Number.isInteger(held?.pid) && pidAlive(held.pid);
    const old = !Number.isFinite(Date.parse(held?.startedAt)) || now - Date.parse(held.startedAt) > STALE_LOCK_MS;
    const stale = !alive && (sameHost || old);
    if (!stale) throw new CollectorError(`Another collector holds ${path.basename(file)} (pid ${held?.pid ?? '?'} on ${held?.hostname ?? '?'}); not starting.`);
    if (!breakStale) throw new CollectorError(`Lock ${path.basename(file)} looks stale (pid ${held?.pid ?? '?'} is not running); confirm no collector is running, then rerun with --break-stale-lock.`);
    fs.unlinkSync(file); // stale and the operator asked to break it; the next openSync('wx') still loses to a racing process.
  }
  throw new CollectorError('Could not acquire the collector lock.');
}

// Credential destination: exact protocol + hostname, no port or userinfo. Used for --base-url and the secret host.
function assertKeyDestination(baseUrl) {
  if (!col.keyDestinationAllowed(String(baseUrl), ALLOWED_KEY_HOSTS)) throw new CollectorError(`Base URL is not the allowed provider host (https://${ALLOWED_KEY_HOSTS.join(', https://')}); refusing to send the key there.`);
  return String(baseUrl);
}
// Secret shape { apiKey, host }. Never let a parser error (which can echo its input) or the value escape.
function parseSecret(text) {
  let v;
  try { v = JSON.parse(String(text ?? '')); } catch { v = undefined; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CollectorError('Secret is not JSON {apiKey, host}');
  if (typeof v.apiKey !== 'string' || !v.apiKey) throw new CollectorError('Secret has no apiKey');
  if (v.host != null && typeof v.host !== 'string') throw new CollectorError('Secret host must be a string');
  return { apiKey: v.apiKey, host: v.host || null };
}
async function awsGetSecret(secretId, region) {
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  const sm = new SecretsManagerClient({ region, maxAttempts: 1 });
  return (await sm.send(new GetSecretValueCommand({ SecretId: secretId }))).SecretString;
}

// Retention: a capture expires at min(retainUntil, fetchedAt + 7 days); missing or invalid dates, or an unreadable file,
// count as expired. Raw captures can only be read through readCaptures, which purges first.
function captureExpired(meta, now) {
  const fetched = Date.parse(meta?.fetchedAt), until = Date.parse(meta?.retainUntil);
  if (!Number.isFinite(fetched) || !Number.isFinite(until)) return true;
  return Math.min(until, fetched + MAX_RETAIN_DAYS * DAY) <= now;
}
function packetExpired(packet, now) {
  if (!packet || typeof packet !== 'object' || packet.schema !== 'gv-adb-offline-v1') return false;
  const times = [];
  if (Array.isArray(packet.captures) && packet.captures.length) {
    for (const c of packet.captures) {
      const t = Date.parse(c?.fetchedAt);
      if (!Number.isFinite(t)) return true;
      times.push(t);
    }
  } else {
    const t = Date.parse(packet.asOf);
    if (!Number.isFinite(t)) return true;
    times.push(t);
  }
  return Math.min(...times) + MAX_RETAIN_DAYS * DAY <= now;
}
const MAX_SCAN_JSON_BYTES = 25 * 1024 * 1024;
function scanRawPacketsInTree(baseDir, now, result = { rawPackets: [], oversizedFiles: [], unreadableFiles: [] }, seen = new Set(), maxBytes = MAX_SCAN_JSON_BYTES) {
  if (!baseDir || !fs.existsSync(baseDir)) return result;
  let stat;
  try { stat = fs.lstatSync(baseDir); } catch (e) {
    result.unreadableFiles.push({ file: path.resolve(baseDir), error: String(e?.code || e?.name || 'stat-error') });
    return result;
  }
  if (stat.isSymbolicLink()) return result;
  if (stat.isFile()) {
    const full = path.resolve(baseDir);
    if (seen.has(full) || !full.endsWith('.json')) return result;
    seen.add(full);
    if (stat.size > maxBytes) {
      result.oversizedFiles.push({ file: full, sizeBytes: stat.size, maxBytes });
      return result;
    }
    let parsed = null;
    try { parsed = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (e) {
      result.unreadableFiles.push({ file: full, error: String(e?.code || e?.name || 'parse-error') });
      return result;
    }
    if (parsed?.schema === 'gv-adb-offline-v1') {
      const times = Array.isArray(parsed.captures) && parsed.captures.length
        ? parsed.captures.map(c => Date.parse(c?.fetchedAt)).filter(Number.isFinite)
        : [Date.parse(parsed.asOf)].filter(Number.isFinite);
      result.rawPackets.push({
        file: full,
        expired: packetExpired(parsed, now),
        oldestFetchedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
        captures: Array.isArray(parsed.captures) ? parsed.captures.length : 0
      });
    }
    return result;
  }
  if (!stat.isDirectory()) return result;
  const dirFull = path.resolve(baseDir);
  if (seen.has(dirFull)) return result;
  seen.add(dirFull);
  let entries = [];
  try { entries = fs.readdirSync(dirFull, { withFileTypes: true }); } catch (e) {
    result.unreadableFiles.push({ file: dirFull, error: String(e?.code || e?.name || 'readdir-error') });
    return result;
  }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const child = path.join(dirFull, ent.name);
    if (ent.isDirectory()) scanRawPacketsInTree(child, now, result, seen, maxBytes);
    else if (ent.isFile() && ent.name.endsWith('.json')) scanRawPacketsInTree(child, now, result, seen, maxBytes);
  }
  return result;
}
function purgeExpiredRawPackets(dir, now, { purgeAll = false } = {}) {
  const scan = scanRawPacketsInTree(dir, now);
  let removed = 0;
  for (const item of scan.rawPackets) {
    if (purgeAll || item.expired) {
      try { fs.unlinkSync(item.file); removed++; } catch {}
    }
  }
  return removed;
}
function purgeExpired(dir, now) {
  if (!fs.existsSync(dir)) return 0;
  let removed = 0;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const file = path.join(dir, f);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(file, 'utf8')).meta; } catch {}
    if (captureExpired(meta, now)) { fs.unlinkSync(file); removed++; }
  }
  return removed;
}
function readCaptures(dir, now) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => {
    const c = { file: path.join(dir, f), ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) };
    if (captureExpired(c.meta, now)) throw new CollectorError('Refusing to read an expired raw capture: ' + f);
    return c;
  });
}
function readOwnerManifest(file, now) {
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  const caps = (m.files || []).map(f => ({ f, fetchedAt: f.fetchedAt || m.fetchedAt }));
  if (!Number.isFinite(Date.parse(m.fetchedAt))) throw new CollectorError('owner manifest: fetchedAt (UTC) is required');
  for (const { fetchedAt } of caps) if (!Number.isFinite(Date.parse(fetchedAt)) || Date.parse(fetchedAt) + MAX_RETAIN_DAYS * DAY <= now)
    throw new CollectorError('owner manifest: responses fetched more than 7 days ago are past the raw-data retention limit (expired); not read.');
  return caps.map(({ f, fetchedAt }) => {
    const window = col.ownerWindow({ airport: f.airport || m.airport, timeZone: f.timeZone || m.timeZone, fromLocal: f.fromLocal, toLocal: f.toLocal });
    const response = JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), f.file), 'utf8'));
    return { file: f.file, meta: { window, fetchedAt, source: 'owner-supplied' }, response };
  });
}
// Movements of all captures. Where captures overlap, the latest fetch wins its window: a row from an older capture whose
// own-airport scheduled instant lies inside a later capture of the same airport is dropped (re-timed flights are not
// counted twice); identical rows are then de-duplicated by buildDataset.
function movementsOf(caps) {
  const intervals = caps.map(c => ({ airport: c.meta.window.airport, at: Date.parse(c.meta.fetchedAt), span: windowInterval(c.meta.window) }));
  return caps.flatMap((c, i) => adb.movementsFromResponse(c.response, { airport: c.meta.window.airport, airportTimeZone: c.meta.window.timeZone })
    .filter(m => {
      const t = Date.parse(String((m.observedSide === 'departure' ? m.departure : m.arrival)?.scheduledUtc || '').trim().replace(' ', 'T'));
      if (!Number.isFinite(t)) return true;
      return !intervals.some((o, j) => j !== i && o.airport === intervals[i].airport && o.at > intervals[i].at && t >= o.span[0] && t < o.span[1]);
    }));
}
function marketLookup() {
  const I = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal;
  const rows = I.rows(), map = new Map();
  for (const r of [...rows.filter(I.eligible), ...rows]) for (const a of r.unifiedRegistry?.origin?.airportCodes || []) if (!map.has(a)) map.set(a, I.code(r));
  return code => map.get(code) || null;
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log || (x => console.log(x));
  const now = deps.now || Date.now;
  const env = deps.env || process.env;
  const a = args(argv);
  if (typeof a['validate-derived'] === 'string') {
    const dataset = JSON.parse(fs.readFileSync(path.resolve(a['validate-derived']), 'utf8'));
    const { validateDerivedDataset } = require('../../backend/services/domain/schedules/schedule-intelligence');
    const validation = validateDerivedDataset(dataset, { now: now(), requirePeriodStats: true });
    const summary = { ok: validation.ok, routes: dataset.routes?.length, coverageAirports: dataset.coverage?.length,
      errorCount: validation.errors.length, firstErrors: validation.errors.slice(0, 10) };
    log(JSON.stringify(summary));
    return summary;
  }
  const ledgerFile = insideCache(a.ledger || path.join(root, 'ledger.json'));
  const capturesDir = insideCache(a['captures-dir'] || path.join(root, 'captures'));

  const extraPurgePaths = typeof a['purge-paths'] === 'string'
    ? a['purge-paths'].split(',').map(s => s.trim()).filter(Boolean).map(p => path.resolve(p))
    : [];
  const packetDirs = [...new Set([path.dirname(capturesDir), root, path.join(repo, '.cache'), ...extraPurgePaths])];
  const scanMaxBytes = num(a['max-scan-bytes']) || deps.maxScanBytes || MAX_SCAN_JSON_BYTES;
  // GV-QUALITY-V55-R2: --inventory-raw is STRICTLY READ-ONLY and runs BEFORE any capture/packet purge.
  if (a['inventory-raw']) {
    const seen = new Set();
    const scan = { rawPackets: [], oversizedFiles: [], unreadableFiles: [] };
    for (const d of packetDirs) scanRawPacketsInTree(d, now(), scan, seen, scanMaxBytes);
    const out = {
      readOnly: true,
      rawPackets: scan.rawPackets.map(p => ({ file: path.relative(repo, p.file), expired: p.expired, oldestFetchedAt: p.oldestFetchedAt, captures: p.captures })),
      totalCount: scan.rawPackets.length,
      expiredCount: scan.rawPackets.filter(p => p.expired).length,
      oversizedFiles: scan.oversizedFiles.map(x => ({ file: path.relative(repo, x.file), sizeBytes: x.sizeBytes, maxBytes: x.maxBytes })),
      unreadableFiles: scan.unreadableFiles.map(x => ({ file: path.relative(repo, x.file), error: x.error }))
    };
    log(JSON.stringify(out, null, 1));
    return out;
  }
  // Retention runs first on every mutating or read-capture path, so no later step can read an expired raw capture or stale raw packet copy.
  const purgedCaptures = purgeExpired(capturesDir, now());
  const purgeAllRaw = a['purge-all-raw'] === true;
  const seenPurge = new Set();
  const scan = { rawPackets: [], oversizedFiles: [], unreadableFiles: [] };
  for (const d of packetDirs) scanRawPacketsInTree(d, now(), scan, seenPurge, scanMaxBytes);
  const removedFiles = [], undeletableFiles = [];
  const unlinkFn = deps.unlinkSync || fs.unlinkSync;
  for (const item of scan.rawPackets) {
    if (purgeAllRaw || item.expired) {
      try { unlinkFn(item.file); removedFiles.push(path.relative(repo, item.file)); }
      catch (e) { undeletableFiles.push({ file: path.relative(repo, item.file), error: String(e?.code || e?.name || 'unlink-error') }); }
    }
  }
  const purgedPackets = removedFiles.length;
  const purged = purgedCaptures + purgedPackets;
  if (a.purge) {
    const out = {
      purged, purgedCaptures, purgedPackets, removedFiles,
      oversizedFiles: scan.oversizedFiles.map(x => ({ file: path.relative(repo, x.file), sizeBytes: x.sizeBytes, maxBytes: x.maxBytes })),
      unreadableFiles: scan.unreadableFiles.map(x => ({ file: path.relative(repo, x.file), error: x.error })),
      undeletableFiles
    };
    log(JSON.stringify(out));
    return out;
  }
  if (purged) log(JSON.stringify({ purgedExpiredCaptures: purgedCaptures, purgedExpiredPackets: purgedPackets }));
  const loadCaptures = () => a['owner-manifest'] ? readOwnerManifest(path.resolve(a['owner-manifest']), now()) : readCaptures(capturesDir, now());

  if (a.packet) {
    throw new CollectorError('Raw packet export (--packet) is disabled to enforce 7-day raw-data retention; use --derive for derived-only route statistics.');
  }
  if (a.quality) {
    const caps = loadCaptures();
    const moves = movementsOf(caps);
    const { stats } = norm.buildDataset(moves);
    const outsideWindow = caps.reduce((n, c) => n + col.outsideWindow(c.response, c.meta.window), 0);
    const out = { captures: caps.length, requests: caps.length, stats, rowsOutsideStatedWindow: outsideWindow };
    log(JSON.stringify(out, null, 1));
    return out;
  }
  // GV-V54: derived route statistics (schedule-intelligence.js) for the planner pre-screen. Counts, local times of day
  // and durations only; no flight-level row is written. An airport-day counts as covered only when the UNION of its
  // captured windows spans the whole local day (23 or 25 h on a clock-change day); overlaps and duplicates count once.
  if (a.derive) {
    const si = require('../../backend/services/domain/schedules/schedule-intelligence');
    const caps = loadCaptures();
    const { operations } = norm.buildDataset(movementsOf(caps));
    const byDay = new Map();
    for (const c of caps) for (const d of windowDates(c.meta.window)) {
      const k = c.meta.window.airport + '|' + d;
      if (!byDay.has(k)) byDay.set(k, { airport: c.meta.window.airport, localDate: d, timeZone: c.meta.window.timeZone, list: [] });
      byDay.get(k).list.push(c.meta.window);
    }
    const windows = [...byDay.values()].map(({ airport, localDate, timeZone, list }) => ({ airport, localDate,
      status: timeZone && coveredDayHours(list, localDate, timeZone) >= localDayHours(localDate, timeZone) - 1e-9 ? 'ok' : 'partial' }));
    const fetched = caps.map(c => c.meta.fetchedAt).sort(), days = caps.map(c => c.meta.window.localDate).sort();
    const ds = si.deriveRouteStats({ operations, windows, provenance: { provider: 'aerodatabox', collectedFrom: days[0] || null, collectedTo: days.at(-1) || null, observedAt: fetched.at(-1) || null },
      expiryDays: num(a['expiry-days']) || undefined });
    const file = insideCache(a.derive === true ? path.join(root, 'route-stats.json') : a.derive);
    writeAtomic(file, JSON.stringify(ds));
    const out = { derived: path.relative(repo, file), routes: ds.routes.length, coveredAirports: ds.coverage.length,
      fullWeekAirports: ds.coverage.filter(c => c.fullWeek).length, expiresAt: ds.expiresAt };
    log(JSON.stringify(out, null, 1));
    return out;
  }

  if (!a.airports || !a.from || !a.to) throw new CollectorError('Usage: --airports YYZ:America/Toronto[,...] --from YYYY-MM-DD --to YYYY-MM-DD [options]; see the header.');
  const airports = String(a.airports).split(',').map(s => { const [code, timeZone] = s.split(':'); return { code, timeZone }; });
  const windows = col.planWindows({ airports, fromDate: a.from, toDate: a.to, windowHours: num(a['window-hours']) || 12 });
  const use = adb.usage({ unitsPerTier: a['units-per-call'] ? { TIER_2: num(a['units-per-call']) } : null, usdPerUnit: num(a['usd-per-unit']) });
  const caps = { maxRequests: num(a['max-requests']), maxUnits: num(a['max-units']), maxUsd: num(a['max-usd']) };
  const run = a.run === true;
  if (run && (!a['approved-by'] || !a.plan)) throw new CollectorError('--run needs --approved-by <name> and --plan <approved plan id>');
  if (run && caps.maxRequests == null) throw new CollectorError('--run needs --max-requests');
  // Destination first: a refused --base-url never gets as far as reading a key.
  if (run && a['base-url']) assertKeyDestination(a['base-url']);
  // One collector per ledger, held until the run ends.
  const release = run ? acquireLock(ledgerFile + '.lock', { breakStale: a['break-stale-lock'] === true, now: now() }) : () => {};
  try {
    let key = env.ADB_API_KEY, secretHost = null;
    if (run && a.secret) {
      const parsed = parseSecret(await (deps.getSecret || awsGetSecret)(String(a.secret), a.region || 'us-east-2'));
      key = parsed.apiKey; secretHost = parsed.host;
      if (secretHost) assertKeyDestination('https://' + secretHost);
    }
    if (run && !key) throw new CollectorError('No key: set ADB_API_KEY or pass --secret <name>');
    const retainDays = Math.max(1, Math.min(MAX_RETAIN_DAYS, num(a['retain-days']) || MAX_RETAIN_DAYS));
    const saveCapture = async ({ window, response, fetchedAt }) => {
      const meta = { provider: adb.PROVIDER, window, fetchedAt, retainUntil: new Date(Date.parse(fetchedAt) + retainDays * DAY).toISOString(),
        licence: { plan: String(a.plan), authorizedBy: String(a['approved-by']), purpose: 'internal-planning', redistribution: false } };
      writeAtomic(path.join(capturesDir, `${window.airport}_${window.fromLocal.replace(':', '')}.json`), JSON.stringify({ meta, response }));
    };
    const keyHeader = a['key-header'] || 'X-RapidAPI-Key';
    const baseUrl = run ? assertKeyDestination(a['base-url'] || (secretHost ? 'https://' + secretHost : adb.DEFAULT_BASE_URL)) : (a['base-url'] || adb.DEFAULT_BASE_URL);
    const keyHeaders = run ? { [keyHeader]: key, 'X-RapidAPI-Host': new URL(baseUrl).hostname } : {};
    const ledger = col.createLedger(fileStore(ledgerFile));
    const result = await col.collect({ windows, adapter: adb, fetch: run ? (deps.fetch || globalThis.fetch) : null, keyHeaders, baseUrl, allowedHosts: [...ALLOWED_KEY_HOSTS], env,
      approved: run, dryRun: !run, ledger, caps, use, saveCapture, releaseReserved: a['release-reserved'] === true,
      limiter: col.createRateLimiter({ minIntervalMs: num(a['min-interval-ms']) ?? 1000 }) });
    const { coverage, ...summary } = result;
    const out = { ...summary, ...(coverage ? { coverage: { airportDays: coverage.airportDays, complete: coverage.complete, partial: coverage.partial, missing: coverage.missing } } : {}), ledger: path.relative(repo, ledgerFile) };
    if (result.unresolvedReservations?.length) (deps.err || console.error)(`${result.unresolvedReservations.length} reserved request(s) have no recorded outcome and were not resent; check the provider dashboard, then use --release-reserved to send them again.`);
    log(JSON.stringify(out, null, 1));
    return out;
  } finally { release(); }
}

if (require.main === module) main().then(result => { if (process.argv.includes('--validate-derived') && !result?.ok) process.exitCode = 1; }).catch(e => { console.error(safeErrorMessage(e)); process.exit(e instanceof CollectorError ? e.exitCode : 1); });
module.exports = { main, ALLOWED_KEY_HOSTS, _internal: { windowHours, localDayHours, coveredDayHours, windowDates, fileStore, writeAtomic, acquireLock,
  assertKeyDestination, parseSecret, safeErrorMessage, captureExpired, purgeExpired, readCaptures, movementsOf, CollectorError } };
