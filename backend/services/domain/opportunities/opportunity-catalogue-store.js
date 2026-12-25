'use strict';
// Versioned opportunity catalogues with atomic publication.
//
// Object layout (same keys on every backend; S3 in production, a directory or memory offline):
//   <prefix>/<origin>/<version>/chunk-0000.gz ...   gzip JSON body, <= CHUNK_BYTES each
//   <prefix>/<origin>/<version>/manifest.json       counts, freshness, sha256 of every chunk
//   <prefix>/<origin>/CURRENT.json                  {version, builtAt, publishedAt}
// Publication writes chunks, then the manifest, then CURRENT (one PUT, atomic on S3). CURRENT
// is written with a conditional request (If-Match on the ETag read, or If-None-Match: * when
// absent), and an older build never replaces a newer one, so concurrent builders cannot
// regress a catalogue. Readers resolve CURRENT -> manifest -> chunks and verify each checksum.
// Old versions are left for an S3 lifecycle rule (e.g. expire after 7 days).
//
// Freshness is aligned with the collector, which runs every 2 days (docs/FARE_MAP_EC2_COLLECTOR.md):
// a catalogue is usable for one collection interval plus a grace period (default 2 d + 1 d),
// and each itinerary variant is dropped on read once a monthly fare is older than 3 days or a
// daily row older than 7 days (the optimizer's and the engine's own fare freshness rules),
// or once its first departure is in the past.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const engine = require('./opportunity-engine');

const FORMAT = 2;
const CHUNK_BYTES = 350 * 1024;
const DAY = 86400000;
const FRESHNESS = Object.freeze({ collectorIntervalMs: 2 * DAY, graceMs: DAY, monthlyMaxAgeMs: 3 * DAY, dailyMaxAgeMs: 7 * DAY });

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function encodeLeg(l) { return [l.from, l.to, l.day, Math.round(l.priceUsd * 100) / 100, l.stops, l.minutes, l.daily ? 1 : 0, l.observedAt]; }
function decodeLeg(a) { return { from: a[0], to: a[1], day: a[2], priceUsd: a[3], stops: a[4], minutes: a[5], daily: !!a[6], observedAt: a[7] }; }
const legsKey = legs => legs.map(l => l.from + l.to + l.day).join(',');

// Fare retention cap (hours) from the provider agreement, e.g. 24: no fare row is used or kept
// in a catalogue past observedAt + cap, whatever the catalogue's own expiry. Unset: the fare
// freshness rules alone (monthly 3 d, daily 7 d).
function retentionFreshness(env = process.env) {
  const h = Number(env.FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS);
  if (!Number.isFinite(h) || h <= 0) return {};
  const ms = Math.max(1, Math.min(14 * 24, h)) * 3600000;
  return { monthlyMaxAgeMs: Math.min(FRESHNESS.monthlyMaxAgeMs, ms), dailyMaxAgeMs: Math.min(FRESHNESS.dailyMaxAgeMs, ms), retentionCapMs: ms };
}

function serialize({ origin, cities, groups, model, stats, inputs, now, freshness = {} }) {
  const f = { ...FRESHNESS, ...freshness };
  const usedCities = new Set(), opportunities = [];
  let staleAt = Infinity, lastValidAt = -Infinity;
  for (const g of groups.values()) {
    // Variants are kept under several keys (nights, month, flight-light); store each once.
    const unique = new Map();
    for (const v of g.variants.values()) unique.set(legsKey(v.legs), v);
    const variants = [];
    for (const v of unique.values()) {
      v.order.forEach(c => usedCities.add(c));
      // A variant is valid only while ALL its fares are: its own expiry is its oldest leg's.
      let variantUntil = Infinity;
      for (const l of v.legs) { const until = l.observedAt + (l.daily ? f.dailyMaxAgeMs : f.monthlyMaxAgeMs); staleAt = Math.min(staleAt, until); variantUntil = Math.min(variantUntil, until); }
      lastValidAt = Math.max(lastValidAt, variantUntil);
      variants.push([v.order, v.nights, v.legs.map(encodeLeg), Math.round(v.hotelUsd * 100) / 100, ...(v.fits ? [v.fits, v.lands || null] : [])]); // last two: trip bank only
    }
    opportunities.push([g.key, g.id, g.size, g.itineraries, variants]);
  }
  const inputsHash = engine._internal.hash(JSON.stringify(inputs || {}));
  const version = `${engine.VERSION}.f${FORMAT}.${new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}.${inputsHash}`;
  const body = { cities: [...usedCities].map(c => cities.get(c)), model, opportunities };
  const json = JSON.stringify(body), gz = zlib.gzipSync(json);
  const chunks = [];
  for (let i = 0; i < gz.length; i += CHUNK_BYTES) chunks.push(gz.subarray(i, i + CHUNK_BYTES));
  const manifest = {
    format: FORMAT, engine: engine.VERSION, version, origin: origin.homeCode, originCodes: origin.codes, originCountry: origin.countryCode,
    // The catalogue never outlives its last valid itinerary (each fare's own expiry), even when
    // it is rebuilt from the same rows: a rebuild keeps every leg's original observedAt.
    builtAt: new Date(now).toISOString(), expiresAt: new Date(Math.min(now + f.collectorIntervalMs + f.graceMs, Number.isFinite(lastValidAt) ? lastValidAt : now)).toISOString(),
    freshness: f, firstLegStaleAt: Number.isFinite(staleAt) ? new Date(staleAt).toISOString() : null,
    calibrated: !!model, priceTiers: model ? 'experimental-unvalidated' : 'uncalibrated', inputs, stats,
    counts: { groups: groups.size, pairs: [...groups.values()].filter(g => g.size === 2).length, triples: [...groups.values()].filter(g => g.size === 3).length, variants: opportunities.reduce((n, o) => n + o[4].length, 0) },
    bytes: { json: json.length, gzip: gz.length }, chunks: chunks.map(sha), tier: 'cached-estimate-not-bookable'
  };
  return { manifest, chunks };
}

function deserialize(manifest, chunks, { now = Date.now() } = {}) {
  if (manifest.format !== FORMAT) throw new Error('unsupported catalogue format ' + manifest.format);
  if (Date.parse(manifest.expiresAt) <= now) return { expired: true, manifest };
  chunks.forEach((c, i) => { if (sha(c) !== manifest.chunks[i]) throw new Error(`catalogue chunk ${i} checksum mismatch`); });
  const body = JSON.parse(zlib.gunzipSync(Buffer.concat(chunks)).toString('utf8'));
  const f = manifest.freshness, today = Math.floor(now / DAY);
  const cities = new Map(body.cities.map(c => [c.code, c])), groups = new Map();
  let droppedStale = 0, variants = 0;
  for (const [key, id, size, itineraries, list] of body.opportunities) {
    const vs = new Map();
    for (const [order, nights, legs, hotelUsd, fits, lands] of list) {
      const L = legs.map(decodeLeg);
      if (L[0].day <= today || L.some(l => l.observedAt + (l.daily ? f.dailyMaxAgeMs : f.monthlyMaxAgeMs) < now)) { droppedStale++; continue; }
      vs.set(legsKey(L), { order, nights, legs: L, hotelUsd, flightUsd: L.reduce((s, l) => s + l.priceUsd, 0), totalNights: nights.reduce((a, b) => a + b, 0), ...(fits ? { fits, lands } : {}) });
      variants++;
    }
    if (vs.size) groups.set(key, { key, id, size, itineraries, variants: vs });
  }
  return { expired: false, manifest, cities, groups, model: body.model, droppedStale, variants };
}

// ---- backends: get(key) -> {body: Buffer, etag} | null; put(key, body, {ifMatch, ifNoneMatch}) -> {etag}
// A failed condition throws an error with code 'PreconditionFailed'.
function preconditionFailed() { const e = new Error('precondition failed'); e.code = 'PreconditionFailed'; return e; }

function memoryBackend() {
  const objects = new Map(); let n = 0;
  return {
    objects,
    async get(key) { const o = objects.get(key); return o ? { body: o.body, etag: o.etag } : null; },
    async put(key, body, cond = {}) {
      const cur = objects.get(key);
      if (cond.ifNoneMatch === '*' && cur) throw preconditionFailed();
      if (cond.ifMatch && (!cur || cur.etag !== cond.ifMatch)) throw preconditionFailed();
      const etag = `"m${++n}"`; objects.set(key, { body: Buffer.from(body), etag }); return { etag };
    }
  };
}

function fileBackend(root) {
  const full = k => path.join(root, ...k.split('/'));
  const etagOf = b => '"' + sha(b).slice(0, 32) + '"';
  return {
    async get(key) { try { const body = fs.readFileSync(full(key)); return { body, etag: etagOf(body) }; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    async put(key, body, cond = {}) {
      const p = full(key); fs.mkdirSync(path.dirname(p), { recursive: true });
      const cur = fs.existsSync(p) ? fs.readFileSync(p) : null;
      if (cond.ifNoneMatch === '*' && cur) throw preconditionFailed();
      if (cond.ifMatch && (!cur || etagOf(cur) !== cond.ifMatch)) throw preconditionFailed();
      const tmp = p + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, body); fs.renameSync(tmp, p);
      return { etag: etagOf(Buffer.from(body)) };
    }
  };
}

// S3 backend. `client` is an S3Client (or any object with send(command)); the SDK is loaded
// lazily so offline code and tests never need it. Conditional writes use S3's If-Match /
// If-None-Match on PutObject.
function s3Backend({ bucket, client, sdk }) {
  if (!bucket) throw new Error('s3Backend requires a bucket');
  const S = sdk || require('@aws-sdk/client-s3');
  const c = client || new S.S3Client({});
  return {
    async list(prefix) {
      const keys = [];
      const tokens = new Set();
      let token;
      do {
        const page = await c.send(new S.ListObjectsV2Command({
          Bucket: bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {})
        }));
        if (typeof page.IsTruncated !== 'boolean' || (page.Contents != null && !Array.isArray(page.Contents))) {
          throw new Error('Incomplete S3 inventory response');
        }
        for (const item of page.Contents || []) {
          if (typeof item.Key !== 'string' || !item.Key.startsWith(prefix)) throw new Error('Invalid S3 inventory key');
          keys.push(item.Key);
        }
        if (!page.IsTruncated) return keys;
        token = page.NextContinuationToken;
        if (!token || tokens.has(token)) throw new Error('Incomplete S3 inventory pagination');
        tokens.add(token);
      } while (token);
    },
    async get(key) {
      try {
        const r = await c.send(new S.GetObjectCommand({ Bucket: bucket, Key: key }));
        const body = Buffer.from(await r.Body.transformToByteArray());
        return { body, etag: r.ETag };
      } catch (e) { if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null; throw e; }
    },
    async put(key, body, cond = {}) {
      try {
        const r = await c.send(new S.PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ...(cond.ifMatch ? { IfMatch: cond.ifMatch } : {}), ...(cond.ifNoneMatch ? { IfNoneMatch: cond.ifNoneMatch } : {}) }));
        return { etag: r.ETag };
      } catch (e) { if (e?.name === 'PreconditionFailed' || e?.$metadata?.httpStatusCode === 412) throw preconditionFailed(); throw e; }
    }
  };
}

function catalogueStore(backend, { prefix = 'opportunities' } = {}) {
  const k = (...parts) => [prefix, ...parts].join('/');
  const chunkKey = (o, v, i) => k(o, v, `chunk-${String(i).padStart(4, '0')}.gz`);
  async function readPointer(origin) { const r = await backend.get(k(origin, 'CURRENT.json')); return r ? { pointer: JSON.parse(r.body.toString('utf8')), etag: r.etag } : null; }
  return {
    // verify (trip bank): read the new version back from storage and decode it before CURRENT may point to it.
    async publish({ manifest, chunks }, { now = Date.now(), verify = false } = {}) {
      const o = manifest.origin, v = manifest.version;
      for (let i = 0; i < chunks.length; i++) await backend.put(chunkKey(o, v, i), chunks[i]);
      await backend.put(k(o, v, 'manifest.json'), Buffer.from(JSON.stringify(manifest)));
      if (verify) {
        const m = await backend.get(k(o, v, 'manifest.json')), back = [];
        for (let i = 0; i < chunks.length; i++) back.push((await backend.get(chunkKey(o, v, i)))?.body || Buffer.alloc(0));
        const read = m && deserialize(JSON.parse(m.body.toString('utf8')), back, { now });
        if (!read || read.expired || read.groups.size !== manifest.counts.groups) return { published: false, reason: 'read-back-mismatch' };
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const cur = await readPointer(o);
        if (cur && Date.parse(cur.pointer.builtAt) > Date.parse(manifest.builtAt)) return { published: false, reason: 'newer-version-current', current: cur.pointer.version };
        const pointer = { version: v, builtAt: manifest.builtAt, expiresAt: manifest.expiresAt, publishedAt: new Date(now).toISOString() };
        try { await backend.put(k(o, 'CURRENT.json'), Buffer.from(JSON.stringify(pointer)), cur ? { ifMatch: cur.etag } : { ifNoneMatch: '*' }); return { published: true, version: v }; }
        catch (e) { if (e.code !== 'PreconditionFailed') throw e; }
      }
      return { published: false, reason: 'concurrent-publication' };
    },
    // Returns null when absent, {expired:true} when past expiry, else the decoded catalogue.
    async load(origin, { now = Date.now() } = {}) {
      const cur = await readPointer(origin); if (!cur) return null;
      if (Date.parse(cur.pointer.expiresAt) <= now) return { expired: true, manifest: cur.pointer };
      const m = await backend.get(k(origin, cur.pointer.version, 'manifest.json')); if (!m) throw new Error('catalogue manifest missing for ' + cur.pointer.version);
      const manifest = JSON.parse(m.body.toString('utf8')), chunks = [];
      for (let i = 0; i < manifest.chunks.length; i++) { const c = await backend.get(chunkKey(origin, manifest.version, i)); if (!c) throw new Error('catalogue chunk missing'); chunks.push(c.body); }
      return deserialize(manifest, chunks, { now });
    },
    readPointer
  };
}

module.exports = { FORMAT, CHUNK_BYTES, FRESHNESS, retentionFreshness, serialize, deserialize, memoryBackend, fileBackend, s3Backend, catalogueStore };
