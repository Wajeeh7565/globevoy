'use strict';
// GV-IGNAV-CALENDAR: persistence for the calendar matrix (Ignav data: storage permitted in writing).
// One gzipped JSON object per origin: <prefix>/<ORIGIN>/matrix.json.gz in IGNAV_CALENDAR_BUCKET
// (prefix IGNAV_CALENDAR_PREFIX, default 'fare-calendar'). Writes are conditional on the ETag read; on a
// conflict (another run wrote meanwhile) the stored matrix is re-read, merged cell by cell with the same dedupe
// rules (newer observation wins) and written again, so concurrent scheduled and on-demand writers lose nothing.
// Backends: memoryBackend / s3Backend from the opportunity catalogue store (same get/put/conditional contract).
const zlib = require('node:zlib');
const { createCalendarMatrix, matrixFromJSON } = require('./calendar-matrix');
const { memoryBackend, s3Backend } = require('../opportunities/opportunity-catalogue-store');

const keyFor = (prefix, origin) => `${prefix}/${origin}/matrix.json.gz`;
const encode = m => zlib.gzipSync(Buffer.from(JSON.stringify(m.toJSON())));
const decode = body => matrixFromJSON(JSON.parse(zlib.gunzipSync(body).toString('utf8')));

function calendarStore(backend, { prefix = 'fare-calendar' } = {}) {
  async function load(origin) {
    const r = await backend.get(keyFor(prefix, origin));
    return r ? { matrix: decode(r.body), etag: r.etag } : { matrix: createCalendarMatrix(), etag: null };
  }
  // On a conflict the stored cells are merged into the caller's matrix (put is a symmetric merge: newer wins, same
  // moment cheaper wins), so the caller keeps a superset and can save again with the returned etag (per-round saves).
  async function save(origin, matrix, etag) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await backend.put(keyFor(prefix, origin), encode(matrix), etag ? { ifMatch: etag } : { ifNoneMatch: '*' });
        return { saved: true, attempts: attempt + 1, cells: matrix.size(), etag: r?.etag || null };
      } catch (e) {
        if (e?.code !== 'PreconditionFailed') throw e;
        const cur = await load(origin);
        for (const c of cur.matrix.toJSON().cells) matrix.put(c);
        etag = cur.etag;
      }
    }
    return { saved: false, reason: 'calendar-store-conflict' };
  }
  // Small JSON objects next to the matrix (the operator job's lease and run records): <prefix>/<origin>/<name>.
  async function readJson(origin, name) {
    const r = await backend.get(`${prefix}/${origin}/${name}`);
    return r ? { value: JSON.parse(r.body.toString('utf8')), etag: r.etag } : null;
  }
  async function writeJson(origin, name, value, cond = {}) {
    const r = await backend.put(`${prefix}/${origin}/${name}`, Buffer.from(JSON.stringify(value)), cond);
    return { etag: r?.etag || null };
  }
  // Optional run-record enumeration for legacy V54 claim backfill: works directly on memoryBackend and any
  // backend providing list(prefix); returns null when bucket listing is unavailable (zero IAM changes).
  async function listRunIds(origin) {
    const runPrefix = `${prefix}/${origin}/runs/`;
    let keys = null;
    if (typeof backend.list === 'function') {
      try { keys = await backend.list(runPrefix); } catch (_) { return null; }
    } else if (backend.objects instanceof Map) {
      keys = [...backend.objects.keys()].filter(k => k.startsWith(runPrefix));
    } else {
      return null;
    }
    return keys
      .filter(k => k.startsWith(runPrefix) && k.endsWith('.json'))
      .map(k => k.slice(runPrefix.length, -'.json'.length))
      .filter(Boolean)
      .sort();
  }
  return { load, save, readJson, writeJson, listRunIds };
}

function storeFromEnv(env = process.env, deps = {}) {
  const bucket = String(env.IGNAV_CALENDAR_BUCKET || '').trim();
  if (!bucket) return null;
  return calendarStore(deps.backend || s3Backend({ bucket, client: deps.client }), { prefix: String(env.IGNAV_CALENDAR_PREFIX || 'fare-calendar').trim() });
}

// Search-time loader: one read per origin per instance every IGNAV_CALENDAR_CACHE_MS (default 10 min); a read
// error returns the last good matrix or null (the search then runs without calendar rows, as today).
function cachedLoader(store, { ttlMs = 600000, clock = Date.now } = {}) {
  const cache = new Map();
  return async origin => {
    const hit = cache.get(origin);
    if (hit && clock() - hit.at < ttlMs) return hit.matrix;
    try { const { matrix } = await store.load(origin); cache.set(origin, { matrix, at: clock() }); return matrix; }
    catch (_) { return hit?.matrix || null; }
  };
}

module.exports = { calendarStore, storeFromEnv, cachedLoader, memoryBackend, keyFor };
