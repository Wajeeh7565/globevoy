'use strict';
// GV-V54 Phase 2 review: shared protections for evidence exports built from provider-derived data.
//  - restrictedOutputPath: an output inside the repository must be under .cache/ (never tracked by Git); outside the
//    repository is allowed (for example the shared notes folder).
//  - assertAllowed: every leaf of an output must match an allow-listed field path, and no string may hold a URL or a
//    token-like value. Raw supplier payloads, booking tokens and booking URLs therefore cannot be written.
//  - freshness: input timestamps are recorded; inputs older than a configurable maximum age are refused unless the
//    caller passes allowStale, in which case the output is flagged stale.
//  - sha256 / canonical: input hashes for reproducible reruns (canonical JSON has sorted keys).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '../..');
const HOUR = 3600000;

const fold = p => process.platform === 'win32' ? p.toLowerCase() : p;
function realish(p) {
  // Resolve symlinks/junctions of the nearest existing ancestor, so a link cannot smuggle a write into the tree.
  let dir = p, rest = [];
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) { rest.unshift(path.basename(dir)); dir = path.dirname(dir); }
  try { dir = fs.realpathSync.native(dir); } catch (_) { /* keep resolved path */ }
  return path.join(dir, ...rest);
}
function restrictedOutputPath(file, repo = REPO) {
  if (!file || typeof file !== 'string') throw new Error('An output path is required.');
  const full = path.resolve(file);
  const real = fold(realish(full)), root = fold(realish(path.resolve(repo))), cache = fold(path.join(root, '.cache'));
  const insideRepo = real === root || real.startsWith(root + path.sep);
  const insideCache = real.startsWith(cache + path.sep);
  if (insideRepo && !insideCache) throw new Error('Restricted evidence outputs inside the repository must stay under .cache/: ' + file);
  return full;
}

const URL_LIKE = /[a-z][a-z0-9+.-]*:\/\/|www\.[a-z0-9-]+\.[a-z]/i;
const TOKEN_LIKE = /[A-Za-z0-9+/_=]{32,}/; // hyphenated ids (city-ids) are not token-like
function matches(pattern, p) {
  const a = pattern.split('.'), b = p.split('.');
  return a.length === b.length && a.every((s, i) => s === '*' || s === b[i] || (s === '*[]' && b[i].endsWith('[]')));
}
// allow: array of leaf paths; '*' matches one key (for maps such as byMonth); arrays are written as 'name[]'.
// Strings are checked for URLs and token-like runs; keys ending in sha256 may hold a 64-hex digest.
function assertAllowed(value, allow) {
  const walk = (v, p) => {
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) { if (!v.length && !allow.some(a => matches(a, p + '[]') || a.startsWith(p + '[].'))) throw new Error(`Output field not allowed: ${p}[]`); v.forEach(x => walk(x, p + '[]')); return; }
      for (const [k, x] of Object.entries(v)) walk(x, p ? p + '.' + k : k);
      return;
    }
    if (v === undefined) return;
    if (!allow.some(a => matches(a, p))) throw new Error(`Output field not allowed: ${p}`);
    if (typeof v === 'string') {
      if (URL_LIKE.test(v)) throw new Error(`Output field ${p} holds a URL`);
      const digest = /sha256$/i.test(p) && /^[0-9a-f]{64}$/.test(v);
      if (!digest && TOKEN_LIKE.test(v)) throw new Error(`Output field ${p} holds a token-like value`);
    }
  };
  walk(JSON.parse(JSON.stringify(value)), '');
  return value;
}

function sha256(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}

// Range of ISO/epoch timestamps; null when none parse.
function range(stamps) {
  const t = stamps.map(s => typeof s === 'number' ? s : Date.parse(s)).filter(Number.isFinite);
  if (!t.length) return { oldestObservedAt: null, newestObservedAt: null, count: 0 };
  return { oldestObservedAt: new Date(Math.min(...t)).toISOString(), newestObservedAt: new Date(Math.max(...t)).toISOString(), count: t.length };
}
// A source is stale when its newest observation is older than maxAgeHours at asOf, or when it has no timestamp.
function freshness(sources, { asOf, maxAgeHours, allowStale }) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now)) throw new Error('asOf must be an ISO timestamp');
  if (!(Number(maxAgeHours) > 0)) throw new Error('maxAgeHours must be a positive number');
  const out = {}, staleNames = [];
  for (const [name, r] of Object.entries(sources)) {
    const ageHours = r.newestObservedAt ? Math.round((now - Date.parse(r.newestObservedAt)) / HOUR * 10) / 10 : null;
    const stale = ageHours === null || ageHours > Number(maxAgeHours);
    if (stale) staleNames.push(name);
    out[name] = { ...r, newestAgeHours: ageHours, stale };
  }
  if (staleNames.length && !allowStale)
    throw new Error(`Input ${staleNames.join(', ')} older than ${maxAgeHours} h (or undated) at ${asOf}; refresh it, or pass --allow-stale to flag the output stale.`);
  return { asOf, maxAgeHours: Number(maxAgeHours), stale: staleNames.length > 0, staleSources: staleNames, sources: out };
}

module.exports = { REPO, restrictedOutputPath, assertAllowed, sha256, canonical, range, freshness };
