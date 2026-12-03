'use strict';
// GV-FLIGHT-MEM-002: what live flight prices turned out to be, compared with the cached fare the
// planner started from (FARE_MAP_FLIGHT_CALIBRATION=learn|on; off by default).
//
// Why: the planner prices flights from cached fares (Travelpayouts' cheapest observed price per
// route and month); the live check prices what can be sold now. On 84 live-verified route-dates
// (analytics, Nov 28-29, 2026) live was a median 1.89x the cached fare. Trips planned at 92-100%
// of the protected budget then failed the live check (21 of 28 checks on Nov 29).
//
// Storage (fare-map table: BatchWriteItem in learn mode, Query for calibrated planning):
//   one small item per observation, pk "FLOBS#<YYYY-MM-DD>" (day observed), sk = hash of route,
//   departure date, travellers, currency, live and cached price. Append-only: no read-modify-write,
//   so concurrent searches never lose an observation, and no single item can outgrow DynamoDB's
//   400 KB limit. The deterministic key makes repeats idempotent: a cached Ignav reply served to
//   several searches (15-minute fare cache) writes the same item and counts once. Items receive a
//   45-day expiration timestamp and need TTL enabled on the ttl attribute for automatic deletion.
//
// Ratio = live party price / the leg's ORIGINAL cached party price: before the planner's buffer for
// an estimated date (x1.3, mirrored x1.5) and before any calibration, so calibrating can never
// feed back into what is learned. Both are USD party totals for the same leg, date and travellers.
//
// learn: record only (memory is never read; the search is unchanged).
// on:    plan each flight from evidence: route (>= 5 observations) else its bucket (>= 5:
//        leg type x cached/estimated date x distance band); no evidence = exactly as before.

const crypto = require('crypto');
const store = require('../fare-map/fare-map-store');
const TTL_DAYS = 45, LOOKBACK_DAYS = 14, MIN_EVIDENCE = 5, CACHE_MS = 10 * 60 * 1000, READ_TIMEOUT_MS = 1000, FLUSH_MS = 300;
const MIN_RATIO = 0.5, MAX_RATIO = 4, CACHED_SOURCE = 'travelpayouts-cached';
let cached = null, pending = null;

const clamp = r => Math.min(MAX_RATIO, Math.max(MIN_RATIO, r));
const mode = env => { const v = String(env?.FARE_MAP_FLIGHT_CALIBRATION || '').trim().toLowerCase(); return v === 'on' || v === 'learn' ? v : null; };
const code = c => String(c || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
const day = ms => new Date(ms).toISOString().slice(0, 10);
function legType(index, count) { return index === 0 ? 'first' : index === count - 1 ? 'home' : 'between'; }
function distanceBand(km) { const d = Number(km) || 0; return d < 1500 ? 'short' : d < 5000 ? 'medium' : 'long'; }
// The planner's own codes for the leg (fare-map codes such as YTO, the same ones it plans with),
// never the live airport (YYZ), so a route is learned and looked up under one name.
function keysFor(leg, index, count) {
  const ev = leg?.providerDateEvidence || {}, est = ev.dateEstimated ? 'e' : 'c';
  const from = code(ev.origin || leg?.from?.code), to = code(ev.destination || leg?.to?.code);
  return { bucket: `b_${legType(index, count)}_${est}_${distanceBand(leg?.distanceKm)}`, route: from && to ? `r_${from}_${to}_${est}` : null };
}
// The original cached party price of a planned leg (undoes the estimated-date buffer).
function cachedPartyUsd(leg) {
  const ev = leg?.providerDateEvidence || {}, planned = Number(leg?.estimatedTransportUsd);
  if (!(planned > 0)) return NaN;
  if (ev.dateEstimated && Number(ev.monthCheapestUsd) > 0 && Number(ev.amountUsd) > 0) return planned * Number(ev.monthCheapestUsd) / Number(ev.amountUsd);
  return planned;
}
function client(options) { return options.dynamo || store._internal.client(options); }

// Observations from one live flight check: the planned tour (before the check) and the checked
// tour (after it). Only legs that came back live, for the same date, in the same position.
function observations(planned, checked, party = {}) {
  const before = planned?.legs || [], after = checked?.legs || [], out = [];
  if (!before.length || after.length !== before.length) return out;
  before.forEach((leg, i) => {
    const live = after[i];
    if (!live?.liveFareVerified || live.providerDateEvidence?.sourceType !== 'LIVE' || live.departureDate !== leg.departureDate) return;
    const cachedUsd = cachedPartyUsd(leg), liveUsd = Number(live.estimatedTransportUsd);
    if (!(cachedUsd > 0) || !(liveUsd > 0)) return;
    const { bucket, route } = keysFor(leg, i, before.length), ev = leg.providerDateEvidence || {};
    // GV-REC-V2-011: where the planning price came from. Cached fares keep their old identity (no duplicates
    // across the deploy); other sources (calendar, discovery) are kept apart and never mixed into the cached ratio.
    const source = String(ev.source || CACHED_SOURCE);
    const identity = [...(source === CACHED_SOURCE ? [] : [source]), route || bucket, leg.departureDate, Number(party.adults) || 1, Number(party.children) || 0, String(live.providerDateEvidence?.currency || '').toUpperCase(), Math.round(liveUsd), Math.round(cachedUsd)].join('|');
    out.push({ id: crypto.createHash('sha256').update(identity).digest('hex').slice(0, 24), route, bucket, cachedUsd: Math.round(cachedUsd * 100) / 100, liveUsd: Math.round(liveUsd * 100) / 100,
      ratio: Number(clamp(liveUsd / cachedUsd).toFixed(4)), estimated: !!ev.dateEstimated, departureDate: leg.departureDate, source });
  });
  return out;
}

// One recorder per search: observe() starts the write at once (in parallel with the rest of the live
// step); flush() waits at most FLUSH_MS for writes still running. Failures are counted, logged once
// per search and never affect the search.
function createRecorder(options = {}) {
  const env = options.env || process.env, clock = options.clock || Date.now, log = options.log || (x => console.log(JSON.stringify(x)));
  const on = !!mode(env) && !!store.tableName(env), writes = [], stats = { observed: 0, written: 0, failed: 0, timedOut: 0 };
  let logged = false;
  function report(reason) { if (logged) return; logged = true; try { log({ component: 'flight-price-memory', event: 'write-failed', reason }); } catch (_) {} }
  function observe(planned, checked, party) {
    if (!on) return 0;
    const obs = observations(planned, checked, party); if (!obs.length) return 0;
    stats.observed += obs.length;
    const now = clock(), ttl = Math.floor(now / 1000) + TTL_DAYS * 86400, table = store.tableName(env);
    const items = obs.map(o => ({ PutRequest: { Item: { pk: { S: 'FLOBS#' + day(now) }, sk: { S: o.id }, ...(o.route ? { route: { S: o.route } } : {}), bucket: { S: o.bucket }, source: { S: o.source },
      ratio: { N: String(o.ratio) }, cachedUsd: { N: String(o.cachedUsd) }, liveUsd: { N: String(o.liveUsd) }, departureDate: { S: o.departureDate }, at: { N: String(now) }, ttl: { N: String(ttl) } } } }));
    for (let i = 0; i < items.length; i += 25) {
      const batch = items.slice(i, i + 25);
      writes.push(Promise.resolve().then(() => client(options).send(store._internal.cmd('BatchWriteItemCommand', { RequestItems: { [table]: batch } })))
        .then(r => { const left = r?.UnprocessedItems?.[table]?.length || 0; stats.written += batch.length - left; stats.failed += left; if (left) report('unprocessed'); })
        .catch(e => { stats.failed += batch.length; report(e?.name || 'error'); }));
    }
    return obs.length;
  }
  async function flush(timeoutMs = FLUSH_MS) {
    if (!writes.length) return { ...stats };
    let done = false, timer;
    await Promise.race([Promise.allSettled(writes).then(() => { done = true; }), new Promise(r => { timer = setTimeout(r, timeoutMs); })]);
    clearTimeout(timer);
    if (!done) stats.timedOut = writes.length;
    return { ...stats };
  }
  return { observe, flush, stats };
}

// on mode only: evidence of the last LOOKBACK_DAYS days, aggregated per route and bucket as a
// geometric mean (robust to single outliers). Cached 10 minutes; waits at most 1 s.
async function load(options = {}) {
  const env = options.env || process.env, now = (options.clock || Date.now)();
  if (mode(env) !== 'on' || !store.tableName(env)) return new Map();
  if (cached && now - cached.at < CACHE_MS && !options.fresh) return cached.map;
  const read = async () => {
    const acc = new Map(), add = (k, r) => { if (!k) return; const a = acc.get(k) || { s: 0, n: 0 }; a.s += Math.log(r); a.n++; acc.set(k, a); };
    await Promise.all(Array.from({ length: LOOKBACK_DAYS }, (_, i) => day(now - i * 86400000)).map(async d => {
      let start;
      do {
        const r = await client(options).send(store._internal.cmd('QueryCommand', { TableName: store.tableName(env), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: 'FLOBS#' + d } }, ...(start ? { ExclusiveStartKey: start } : {}) }));
        for (const it of r?.Items || []) { const ratio = Number(it.ratio?.N); if (!(ratio > 0) || (it.source?.S && it.source.S !== CACHED_SOURCE)) continue; add(it.route?.S, ratio); add(it.bucket?.S, ratio); }
        start = r?.LastEvaluatedKey;
      } while (start);
    }));
    const map = new Map([...acc].map(([k, a]) => [k, { ratio: Number(Math.exp(a.s / a.n).toFixed(3)), n: a.n }]));
    cached = { at: now, map }; return map;
  };
  try {
    if (!pending) pending = read().catch(() => null).finally(() => { pending = null; });
    let timer;
    const map = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS); })]);
    clearTimeout(timer);
    return map || cached?.map || new Map();
  } catch (_) { return cached?.map || new Map(); }
}

// Planning price for one leg (on mode): the original cached party price x the route's ratio, or the
// bucket's, when it has >= MIN_EVIDENCE observations; null = no evidence (plan the leg as before).
function plannedUsd(map, leg, index, count) {
  const { bucket, route } = keysFor(leg, index, count), r = route ? map?.get?.(route) : null, b = map?.get?.(bucket);
  const hit = r && r.n >= MIN_EVIDENCE ? r : b && b.n >= MIN_EVIDENCE ? b : null;
  const base = cachedPartyUsd(leg);
  return hit && base > 0 ? base * clamp(hit.ratio) : null;
}

// GV-REC-V2-011: raw observations of the last `days` days for the calibration report (read-only; items written
// before the source field existed are cached-fare observations).
async function readObservations(options = {}, days = LOOKBACK_DAYS) {
  const env = options.env || process.env, now = (options.clock || Date.now)(), out = [];
  if (!store.tableName(env)) return out;
  for (let i = 0; i < days; i++) {
    let start;
    do {
      const r = await client(options).send(store._internal.cmd('QueryCommand', { TableName: store.tableName(env), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: 'FLOBS#' + day(now - i * 86400000) } }, ...(start ? { ExclusiveStartKey: start } : {}) }));
      for (const it of r?.Items || []) out.push({ source: it.source?.S || CACHED_SOURCE, route: it.route?.S || null, bucket: it.bucket?.S || null,
        planUsd: Number(it.cachedUsd?.N), liveUsd: Number(it.liveUsd?.N), at: Number(it.at?.N), departureDate: it.departureDate?.S || null });
      start = r?.LastEvaluatedKey;
    } while (start);
  }
  return out;
}

module.exports = { load, readObservations, CACHED_SOURCE, createRecorder, observations, plannedUsd, mode, MIN_EVIDENCE, _internal: { keysFor, cachedPartyUsd, legType, distanceBand, clamp, reset: () => { cached = null; pending = null; } } };
