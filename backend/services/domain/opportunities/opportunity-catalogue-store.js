'use strict';
// Versioned opportunity catalogue: serialization + a local file backend (prototype).
//
// Layout (identical in the proposed DynamoDB design, see docs/recs-v2/OPPORTUNITY_ENGINE_V1.md):
//   manifest:  OPP#<origin>  sk CURRENT            -> {version, chunks, builtAt, expiresAt, ...}
//   chunks:    OPP#<origin>  sk V#<version>#<n>    -> gzip(JSON) <= 350 KB each
// A new build writes all chunks first and switches CURRENT last, so readers never see a
// half-written version; old versions expire by TTL. Retrieval rejects an expired manifest
// and drops individual opportunities whose legs are stale or already departed.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const engine = require('./opportunity-engine');

const FORMAT = 1;
const CHUNK_BYTES = 350 * 1024;
const DAY = 86400000;

function encodeLeg(l) { return [l.from, l.to, l.day, Math.round(l.priceUsd * 100) / 100, l.stops, l.minutes, l.daily ? 1 : 0, l.observedAt]; }
function decodeLeg(a) { return { from: a[0], to: a[1], day: a[2], priceUsd: a[3], stops: a[4], minutes: a[5], daily: !!a[6], observedAt: a[7] }; }

// legMaxAgeMs: an opportunity is stale once its oldest leg is older than this.
function serialize({ origin, cities, groups, model, stats, inputs, now, ttlMs = DAY, legMaxAgeMs = 7 * DAY }) {
  const usedCities = new Set();
  const opportunities = [];
  for (const g of groups.values()) {
    const variants = [];
    for (const v of g.variants.values()) {
      v.order.forEach(c => usedCities.add(c));
      variants.push([v.order, v.nights, v.legs.map(encodeLeg), Math.round(v.hotelUsd * 100) / 100]);
    }
    opportunities.push([g.key, g.id, g.size, g.itineraries, variants]);
  }
  const version = `${engine.VERSION}.${FORMAT}.${new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}.${engine._internal.hash(JSON.stringify(inputs || {}))}`;
  let staleAt = Infinity;
  for (const g of groups.values()) for (const v of g.variants.values()) for (const l of v.legs) staleAt = Math.min(staleAt, l.observedAt + legMaxAgeMs);
  const body = { cities: [...usedCities].map(c => cities.get(c)), model, opportunities };
  const json = JSON.stringify(body), gz = zlib.gzipSync(json);
  const chunks = [];
  for (let i = 0; i < gz.length; i += CHUNK_BYTES) chunks.push(gz.subarray(i, i + CHUNK_BYTES));
  const manifest = {
    format: FORMAT, engine: engine.VERSION, version, origin: origin.homeCode, originCodes: origin.codes, originCountry: origin.countryCode,
    builtAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlMs).toISOString(), legMaxAgeMs,
    calibrated: !!model, inputs, stats, counts: { groups: groups.size, pairs: [...groups.values()].filter(g => g.size === 2).length, triples: [...groups.values()].filter(g => g.size === 3).length },
    bytes: { json: json.length, gzip: gz.length }, chunks: chunks.length, tier: 'cached-estimate-not-bookable'
  };
  return { manifest, chunks };
}

function deserialize(manifest, chunks, { now = Date.now() } = {}) {
  if (manifest.format !== FORMAT) throw new Error('unsupported catalogue format ' + manifest.format);
  if (Date.parse(manifest.expiresAt) <= now) return { expired: true, manifest };
  const body = JSON.parse(zlib.gunzipSync(Buffer.concat(chunks)).toString('utf8'));
  const cities = new Map(body.cities.map(c => [c.code, c]));
  const today = Math.floor(now / DAY), groups = new Map(); let droppedStale = 0;
  for (const [key, id, size, itineraries, variants] of body.opportunities) {
    const vs = new Map();
    for (const [order, nights, legs, hotelUsd] of variants) {
      const L = legs.map(decodeLeg);
      if (L[0].day <= today || L.some(l => l.observedAt + manifest.legMaxAgeMs < now)) { droppedStale++; continue; }
      vs.set(nights.reduce((a, b) => a + b, 0), { order, nights, legs: L, hotelUsd, flightUsd: L.reduce((s, l) => s + l.priceUsd, 0), totalNights: nights.reduce((a, b) => a + b, 0) });
    }
    if (vs.size) groups.set(key, { key, id, size, itineraries, variants: vs });
  }
  return { expired: false, manifest, cities, groups, model: body.model, droppedStale };
}

// Local file backend: .cache/opportunities/<origin>/<version>/ + CURRENT pointer.
function fileStore(root) {
  return {
    async write(manifest, chunks) {
      const dir = path.join(root, manifest.origin, manifest.version);
      fs.mkdirSync(dir, { recursive: true });
      chunks.forEach((c, i) => fs.writeFileSync(path.join(dir, `chunk-${String(i).padStart(4, '0')}.gz`), c));
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      const tmp = path.join(root, manifest.origin, 'CURRENT.tmp');
      fs.writeFileSync(tmp, manifest.version); fs.renameSync(tmp, path.join(root, manifest.origin, 'CURRENT'));
      return dir;
    },
    async read(origin, { now } = {}) {
      const cur = path.join(root, origin, 'CURRENT'); if (!fs.existsSync(cur)) return null;
      const dir = path.join(root, origin, fs.readFileSync(cur, 'utf8').trim());
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      const chunks = []; for (let i = 0; i < manifest.chunks; i++) chunks.push(fs.readFileSync(path.join(dir, `chunk-${String(i).padStart(4, '0')}.gz`)));
      return deserialize(manifest, chunks, { now });
    }
  };
}

module.exports = { FORMAT, CHUNK_BYTES, serialize, deserialize, fileStore };
