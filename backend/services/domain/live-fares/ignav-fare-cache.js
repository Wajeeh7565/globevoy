'use strict';

const { createHash, randomUUID } = require('node:crypto');
const store = require('../fare-map/fare-map-store');
const ignav = require('../../providers/flights/ignav/ignav');
const { record } = require('../../providers/flights/ignav/ignav-usage');
const { keepForSelection } = require('./flight-quality-rule');

const TTL_MS = 15 * 60 * 1000;
const MAX_OBSERVATION_AGE_MS = 3 * 60 * 60 * 1000;
const MAX_ITINERARIES = 12;
const LEASE_MS = 45000;
const FOLLOW_MS = 1250;
const IO_MS = 800;
const memory = new Map(), pending = new Map();
let sharedClient;

function keyFor(input = {}, env = process.env) {
  const { body } = ignav._internal.oneWayRequest(input);
  if (!body) return null;
  const currency = String(input.currency || 'CAD').trim().toUpperCase();
  return JSON.stringify([ignav._internal.credentialScope(env), body, currency]);
}

function observationIsCurrent(observedAt, now) {
  const observed = Date.parse(observedAt);
  return Number.isFinite(observed) && observed <= now + 60000 && now - observed <= MAX_OBSERVATION_AGE_MS;
}

function usable(entry, now) {
  if (!entry?.result?.ok || !Number.isFinite(entry.savedAt) || now - entry.savedAt > TTL_MS || entry.savedAt - now > 60000) return false;
  return observationIsCurrent(entry.result.observedAt, now);
}

function resign(result, env) {
  const sign = fare => fare?.ignavId && fare.usableFare ? { ...fare, bookingProof: ignav._internal.bookingProof(fare.ignavId, env) } : fare;
  return { ...result, cheapest: sign(result.cheapest), itineraries: (result.itineraries || []).map(sign), fromCache: true };
}

function trim(result) {
  const strip = fare => { if (!fare) return fare; const { bookingProof, ...rest } = fare; return rest; };
  return { ...result, cheapest: strip(result.cheapest), itineraries: keepForSelection(result.itineraries || [], MAX_ITINERARIES).map(strip) };
}

function remember(key, entry) {
  memory.set(key, entry);
  if (memory.size > 500) memory.delete(memory.keys().next().value);
}

async function send(options, command, time = IO_MS) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => (options.cacheDynamo || options.dynamo || (sharedClient ||= store._internal.client())).send(command, { abortSignal: controller.signal })),
      new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('ignav-cache-deadline')); }, time); })
    ]);
  } finally { clearTimeout(timer); }
}

function cacheKey(key) { return { pk: { S: 'LIVE#ignav' }, sk: { S: key } }; }

async function readShared(key, table, options, consistent = false, maxWait = IO_MS) {
  if (!table) return null;
  try {
    const { Item } = await send(options, store._internal.cmd('GetItemCommand', { TableName: table, Key: cacheKey(key), ConsistentRead: consistent }), maxWait);
    if (!Item?.result || !Item.savedAt) return null;
    return { savedAt: Number(Item.savedAt.N), result: JSON.parse(Item.result.S) };
  } catch (_) { return null; }
}

async function writeShared(key, table, entry, options) {
  if (!table) return;
  const serialized = JSON.stringify(entry.result);
  if (Buffer.byteLength(serialized) > 300000) return;
  try {
    await send(options, store._internal.cmd('PutItemCommand', { TableName: table, Item: { ...cacheKey(key),
      savedAt: { N: String(entry.savedAt) }, result: { S: serialized },
      ttl: { N: String(Math.floor((entry.savedAt + 2 * TTL_MS) / 1000)) } } }));
  } catch (_) { /* cache write is best effort */ }
}

function leaseKey(key) {
  return { pk: { S: 'IGNAVLEASE#' + createHash('sha256').update(key).digest('hex') }, sk: { S: 'lease' } };
}

async function tryLease(key, table, owner, now, options, wait) {
  await send(options, store._internal.cmd('PutItemCommand', { TableName: table,
    Item: { ...leaseKey(key), owner: { S: owner }, until: { N: String(now + LEASE_MS) },
      ttl: { N: String(Math.ceil((now + LEASE_MS) / 1000)) } },
    ConditionExpression: 'attribute_not_exists(pk) OR #until <= :now',
    ExpressionAttributeNames: { '#until': 'until' }, ExpressionAttributeValues: { ':now': { N: String(now) } }
  }), wait);
}

async function releaseLease(key, table, owner, options) {
  try {
    await send(options, store._internal.cmd('DeleteItemCommand', { TableName: table, Key: leaseKey(key),
      ConditionExpression: '#owner = :owner', ExpressionAttributeNames: { '#owner': 'owner' },
      ExpressionAttributeValues: { ':owner': { S: owner } }
    }));
  } catch (_) { /* expired or handed off */ }
}

function cacheHit(key, entry, options, event) {
  remember(key, entry);
  if (options.counter) options.counter.cacheHits = (options.counter.cacheHits || 0) + 1;
  record(options, event, { endpoint: 'fare' });
  options.verification?.cache('ignav', event === 'local-hit' ? 'memory' : 'shared');
  return resign(entry.result, options.env || process.env);
}

async function loadFare(key, input, options, table, now) {
  const env = options.env || process.env;
  const leased = env.IGNAV_SHARED_LEASE === 'on';
  if (leased && !table) return { ok: false, reason: 'ignav-cache-lease-unconfigured' };
  const shared = await readShared(key, table, options, leased);
  if (usable(shared, now())) return cacheHit(key, shared, options, 'shared-hit');
  const upstream = async (leaseUntil = Infinity) => {
    const result = await ignav.searchOneWay(input, { ...options, skipFareJoin: true });
    if (result?.ok) {
      const entry = { savedAt: now(), result: trim(result) };
      remember(key, entry);
      if (now() < leaseUntil) await writeShared(key, table, entry, options);
    }
    return result;
  };
  if (!leased) return upstream();

  const owner = randomUUID(), end = Date.now() + FOLLOW_MS;
  while (Date.now() < end) {
    const acquiredAt = now();
    try {
      await tryLease(key, table, owner, acquiredAt, options, Math.min(IO_MS, end - Date.now()));
    } catch (error) {
      if (error?.name !== 'ConditionalCheckFailedException') return { ok: false, reason: 'ignav-cache-lease-unavailable' };
      const wait = end - Date.now();
      if (wait <= 0) break;
      const current = await readShared(key, table, options, true, Math.min(IO_MS, wait));
      if (usable(current, now())) return cacheHit(key, current, options, 'shared-hit');
      if (Date.now() < end) await new Promise(resolve => setTimeout(resolve, Math.min(75, end - Date.now())));
      continue;
    }
    try {
      const current = await readShared(key, table, options, true);
      if (usable(current, now())) return cacheHit(key, current, options, 'shared-hit');
      return await upstream(acquiredAt + LEASE_MS);
    } finally { await releaseLease(key, table, owner, options); }
  }
  return { ok: false, reason: 'ignav-cache-lease-wait-expired' };
}

// Combine a caller's direct AbortSignal and verification session AbortSignal (if any).
function callerSignalOf(options = {}) {
  const s1 = options.signal || null;
  const s2 = options.verification?.signal || null;
  if (s1 && s2) return AbortSignal.any([s1, s2]);
  return s2 || s1;
}
function abortReasonOf(options = {}) {
  return options.verification?.signal?.aborted ? 'verification-deadline' : 'ignav-caller-aborted';
}

// Wait on a shared in-flight lookup without letting one caller's abort (via options.signal OR
// options.verification.signal) cancel or poison other joined callers. If ALL active waiters abort,
// abort the shared upstream AbortController so no orphaned fetch lingers.
function awaitSharedEntry(entry, options, { coalesced = false } = {}) {
  const signal = callerSignalOf(options);
  if (signal?.aborted) return Promise.resolve({ ok: false, reason: abortReasonOf(options) });
  const waiter = { active: true, signal, options, verification: options.verification || null };
  entry.waiters.add(waiter);
  const releaseWaiter = () => {
    if (!waiter.active) return;
    waiter.active = false;
    entry.waiters.delete(waiter);
    if (entry.waiters.size === 0 && !entry.settled) entry.controller.abort();
  };
  const wrap = val => (coalesced && val?.ok ? { ...val, fromCoalesced: true } : val);
  if (!signal) {
    return entry.promise.then(
      val => { waiter.active = false; entry.waiters.delete(waiter); return wrap(val); },
      err => { waiter.active = false; entry.waiters.delete(waiter); throw err; }
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      releaseWaiter();
      resolve({ ok: false, reason: abortReasonOf(options) });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      val => { signal.removeEventListener('abort', onAbort); waiter.active = false; entry.waiters.delete(waiter); resolve(wrap(val)); },
      err => { signal.removeEventListener('abort', onAbort); waiter.active = false; entry.waiters.delete(waiter); reject(err); }
    );
  });
}

async function searchOneWayCached(input = {}, options = {}) {
  const env = options.env || process.env;
  const key = keyFor(input, env);
  if (!key || !ignav.configured(env)) return ignav.searchOneWay(input, options);
  const now = options.clock || Date.now;
  const entry = memory.get(key);
  if (usable(entry, now())) return cacheHit(key, entry, options, 'local-hit');
  memory.delete(key);
  const table = options.sharedCache === false ? '' : store.tableName(env);
  if (env.IGNAV_FARE_COALESCE === 'off') return loadFare(key, input, options, table, now);
  if (pending.has(key)) {
    const existing = pending.get(key);
    const sig = callerSignalOf(options);
    if (sig?.aborted) return { ok: false, reason: abortReasonOf(options) };
    record(options, 'joined', { endpoint: 'fare' });
    options.verification?.cache('ignav', 'joined');
    return awaitSharedEntry(existing, options, { coalesced: true });
  }
  // If the initiating caller is already aborted before sending, fail fast without starting an upstream send.
  const initSignal = callerSignalOf(options);
  if (initSignal?.aborted) return { ok: false, reason: abortReasonOf(options) };
  // GV-QUALITY-V55-R2: resolve cancellation BEFORE upstream provider admission, and promote an active
  // joined waiter as the beginSend sponsor if the initiating caller aborted during pre-send async IO
  // (e.g. shared cache read). If all waiters aborted pre-send, block BEFORE reserving quota or billing.
  const sharedController = new AbortController();
  const sharedEntry = { controller: sharedController, waiters: new Set(), settled: false, promise: null };
  const activeWaiters = () => [...sharedEntry.waiters].filter(w => w.active && !w.signal?.aborted);
  const sponsorOf = () => {
    const active = activeWaiters();
    return active.find(w => w.verification) || active[0];
  };
  const sharedVerification = {
    ...(options.verification || {}),
    signal: sharedController.signal,
    cache(provider, layer) { sponsorOf()?.verification?.cache?.(provider, layer); },
    remainingMs() {
      const rem = [...sharedEntry.waiters]
        .filter(w => w.active && !w.signal?.aborted && typeof w.verification?.remainingMs === 'function')
        .map(w => w.verification.remainingMs());
      return rem.length ? Math.max(...rem) : (activeWaiters().length ? Infinity : 0);
    },
    stopReason() {
      if (!activeWaiters().length || sharedController.signal.aborted) return 'verification-deadline';
      const sp = sponsorOf();
      return sp?.verification?.stopReason?.() || null;
    },
    beginSend(provider) {
      if (!activeWaiters().length || sharedController.signal.aborted) {
        sharedController.abort();
        return { blocked: 'verification-deadline' };
      }
      const sp = sponsorOf();
      if (sp?.verification) return sp.verification.beginSend(provider);
      // Active waiter without a verification object (direct caller): allow send unblocked.
      return { headers() {}, finish() {} };
    }
  };
  const sharedOptions = {
    ...options,
    signal: undefined,
    currentSendSponsor: () => sponsorOf()?.options,
    verification: sharedVerification
  };
  // Register initiating waiter BEFORE starting loadFare so pre-admission abort checks see it synchronously.
  const initWaiter = { active: true, signal: initSignal, options, verification: options.verification || null };
  sharedEntry.waiters.add(initWaiter);
  const promise = loadFare(key, input, sharedOptions, table, now);
  sharedEntry.promise = promise.finally(() => {
    sharedEntry.settled = true;
    if (pending.get(key) === sharedEntry) pending.delete(key);
  });
  sharedEntry.promise.catch(() => {});
  pending.set(key, sharedEntry);
  // Hand off initiating waiter tracking to awaitSharedEntry without double-adding.
  sharedEntry.waiters.delete(initWaiter);
  return awaitSharedEntry(sharedEntry, options, { coalesced: false });
}

module.exports = { VERSION: 'GV-IGNAV-CACHE-001', TTL_MS, searchOneWayCached, observationIsCurrent, _internal: { keyFor, usable, memory, leaseKey } };
