'use strict';
// GV-PROVIDER-SPEND-GUARD: one spending guard for every paid provider (Ignav, SerpApi), extracted from the
// validated Ignav quota (GV-IGNAV-QUOTA-CONCURRENCY, 3 December 2026) without changing its behaviour.
//
// A provider is described by a spec (settings prefix, row prefixes, endpoints and their units, purposes).
// For each reservation the guard:
//   - refuses at once when the provider's kill setting (<PREFIX>KILL=on) is set, or a per-search cap is spent;
//   - otherwise, when <PREFIX>ENABLED=on, reserves units in one DynamoDB transaction that checks the stop row
//     (enabled and configuration fingerprint) and adds to the daily, billing-period and (optional) hourly and
//     per-purpose counters, each with its own limit;
//   - runs reservations for one account one at a time per instance, retries pure TransactionConflict
//     cancellations with jitter and a new token, retries an ambiguous commit with the same token (idempotent),
//     and respects the search's verification deadline;
//   - records attribution (provider, endpoint, purpose, units, estimated cost, outcome) on options.spendLedger.
// Everything fails closed. New controls are only part of the fingerprint when they are configured, so an
// existing configuration keeps its fingerprint and its stop row stays valid.

const { createHash, randomUUID } = require('node:crypto');
const { cmd } = require('../../domain/fare-map/fare-map-store')._internal;

const DAY = 86400000, HOUR = 3600000;
const iso = ms => new Date(ms).toISOString();
const positive = value => /^\d+$/.test(String(value || '')) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

function billingWindow(now, start, period) {
  if (now < start) return null;
  if (period !== 'monthly') {
    const length = Number(period) * DAY;
    const begin = start + Math.floor((now - start) / length) * length;
    return { start: begin, end: begin + length };
  }
  const anchor = new Date(start), current = new Date(now);
  const boundary = offset => {
    const date = new Date(start);
    date.setUTCMonth(anchor.getUTCMonth() + offset);
    if (date.getUTCDate() !== anchor.getUTCDate()) date.setUTCDate(0);
    return Number(date);
  };
  let offset = (current.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + current.getUTCMonth() - anchor.getUTCMonth();
  if (boundary(offset) > now) offset--;
  return { start: boundary(offset), end: boundary(offset + 1) };
}

// Reads <PREFIX>* settings. Returns null (fail closed) for anything malformed.
function readConfig(spec, env) {
  const p = spec.envPrefix, get = name => env[p + name];
  const table = env[spec.tableEnv], account = get('ACCOUNT'), period = get('PERIOD'), rawStart = get('PERIOD_START');
  const daily = get('DAILY'), billing = get('BILLING'), hourly = get('HOURLY');
  const start = Date.parse(rawStart);
  const thresholds = String(get('WARN_PERCENT') || '').split(',').map(s => s.trim());
  const units = {};
  for (const [endpoint, e] of Object.entries(spec.endpoints)) units[e.limitKey] = get(e.unitsEnv);
  if (get('APPROVED') !== 'true' || !/^[a-zA-Z0-9_.-]{3,255}$/.test(table || '') ||
      !/^[a-zA-Z0-9_.-]{1,64}$/.test(account || '') || !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(rawStart || '') ||
      !Number.isFinite(start) || iso(start).slice(0, 19) !== rawStart.slice(0, 19) ||
      !(period === 'monthly' || positive(period) && Number(period) <= 366) ||
      ![daily, billing, ...Object.values(units)].every(positive) || !thresholds.every(v => positive(v) && Number(v) < 100) ||
      (hourly != null && hourly !== '' && !positive(hourly))) return null;
  // Field order is part of the fingerprint: account, period, start, daily, billing, endpoint units (spec order),
  // then optional controls only when set.
  const limits = { account, period, start, daily: Number(daily), billing: Number(billing) };
  for (const [k, v] of Object.entries(units)) limits[k] = Number(v);
  if (hourly) limits.hourly = Number(hourly);
  const fingerprint = createHash('sha256').update(JSON.stringify(limits)).digest('hex');
  const purposeCaps = {};
  for (const part of String(get('PURPOSE_CAPS') || '').split(',').map(v => v.trim()).filter(Boolean)) {
    const m = new RegExp(`^(${spec.purposes.join('|')}):(\\d+)$`).exec(part);
    if (!m || !positive(m[2]) || Number(m[2]) > Number(billing)) return null;
    purposeCaps[m[1]] = Number(m[2]);
  }
  return { ...limits, table, fingerprint, purposeCaps, thresholds: [...new Set(thresholds.map(Number))].sort((a, b) => a - b) };
}

const CONTROL_TIMEOUT_MS = 1250;
async function boundedSend(client, command, label) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => client.send(command, { abortSignal: controller.signal })),
      new Promise((_, reject) => { timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error(label + ' quota store deadline'), { name: 'TimeoutError' }));
      }, CONTROL_TIMEOUT_MS); })
    ]);
  } finally { clearTimeout(timer); }
}

function counter(table, ident, limit, units, end) {
  if (end == null) return { Update: {
    TableName: table, Key: ident, UpdateExpression: 'ADD #used :units',
    ConditionExpression: 'attribute_not_exists(#used) OR #used <= :room',
    ExpressionAttributeNames: { '#used': 'used' },
    ExpressionAttributeValues: { ':units': { N: String(units) }, ':room': { N: String(limit - units) } }
  } };
  return { Update: {
    TableName: table, Key: ident,
    UpdateExpression: 'SET #ttl = :ttl ADD #used :units',
    ConditionExpression: 'attribute_not_exists(#used) OR #used <= :room',
    ExpressionAttributeNames: { '#used': 'used', '#ttl': 'ttl' },
    ExpressionAttributeValues: { ':units': { N: String(units) }, ':room': { N: String(limit - units) },
      ':ttl': { N: String(Math.floor(end / 1000) + 86400) } }
  } };
}

let client;
function getStore(options) {
  if (options.quotaDynamo || options.dynamo) return options.quotaDynamo || options.dynamo;
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  client ||= new DynamoDBClient({ maxAttempts: 1 });
  return client;
}

// Concurrency (see GV-IGNAV-QUOTA-CONCURRENCY): one reservation at a time per account and instance; pure
// conflicts retried with jitter; queued work dropped at the verification deadline.
const CONFLICT_RETRIES = 4, QUEUE_WAIT_MS = 2500, RETRY_MIN_REMAINING_MS = 1500;
const queues = new Map();
const deadlinePassed = v => !!v && (v.signal?.aborted || (typeof v.remainingMs === 'function' && v.remainingMs() <= 0));
function serialized(id, task, verification) {
  const queued = Date.now();
  const run = (queues.get(id) || Promise.resolve()).then(() => {
    if (deadlinePassed(verification)) throw Object.assign(new Error('Verification deadline passed while queued'), { name: 'QuotaDeadline' });
    if (Date.now() - queued > QUEUE_WAIT_MS) throw Object.assign(new Error('Quota queue wait exceeded'), { name: 'QuotaQueueTimeout' });
    return task();
  });
  const tail = run.then(() => {}, () => {});
  queues.set(id, tail);
  tail.then(() => { if (queues.get(id) === tail) queues.delete(id); });
  return run;
}
const conflictOnly = error => {
  const reasons = error?.name === 'TransactionCanceledException' ? (error.CancellationReasons || []) : [];
  return reasons.some(r => r?.Code === 'TransactionConflict') && !reasons.some(r => r?.Code === 'ConditionalCheckFailed');
};
const errorKind = e => { const n = String(e?.name || e?.code || 'error').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);
  return /^[a-z]/.test(n) ? n : 'error'; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Per-search caps (in memory, one object per search): createSearchSpend({ ignav: 20, serpapi: 2 }).
function createSearchSpend(caps = {}) {
  const used = {};
  return {
    caps: { ...caps }, used,
    take(provider, units) {
      const cap = caps[provider];
      if (cap == null) return true;
      if ((used[provider] || 0) + units > cap) return false;
      used[provider] = (used[provider] || 0) + units; return true;
    },
    release(provider, units) { if (caps[provider] != null) used[provider] = Math.max(0, (used[provider] || 0) - units); }
  };
}

// Per-search attribution: one row per reservation decision.
function createSpendLedger() {
  const rows = [];
  return {
    rows,
    add(row) { rows.push(row); },
    summary() {
      const out = {};
      for (const r of rows) {
        const p = out[r.provider] ||= { reserved: 0, refused: 0, units: 0, estimatedCostMicroUsd: 0, byPurpose: {}, byReason: {} };
        if (r.phase === 'http-send') {
          p.httpSends = (p.httpSends || 0) + 1;
          p.estimatedCostMicroUsd += r.costMicroUsd;
        } else if (r.ok) { p.reserved++; p.units += r.units; p.estimatedCostMicroUsd += r.costMicroUsd; p.byPurpose[r.purpose] = (p.byPurpose[r.purpose] || 0) + r.units; }
        else { p.refused++; p.byReason[r.reason] = (p.byReason[r.reason] || 0) + 1; }
      }
      return out;
    }
  };
}

function createProviderQuota(spec) {
  const R = suffix => `${spec.provider}-quota-${suffix}`;
  const config = env => readConfig(spec, env);
  const key = (account, sk) => ({ pk: { S: spec.counterPrefix + account }, sk: { S: sk } });
  const warningsLogged = new Set();

  async function reportWarnings(db, cfg, entries, options, endpoint) {
    const logging = { ...options, env: { ...(options.env || process.env), [spec.logEnv]: 'on' } };
    await Promise.all(entries.map(async ([window, ident, allowance]) => {
      const token = threshold => JSON.stringify([cfg.table, cfg.fingerprint, ident.sk.S, threshold]);
      if (cfg.thresholds.every(threshold => warningsLogged.has(token(threshold)))) return;
      try {
        const row = await boundedSend(db, cmd('GetItemCommand', { TableName: cfg.table, Key: ident, ConsistentRead: true }), spec.label);
        const used = Number(row?.Item?.used?.N);
        for (const threshold of cfg.thresholds) {
          const k = token(threshold);
          if (!(used / allowance >= threshold / 100) || warningsLogged.has(k)) continue;
          warningsLogged.add(k);
          if (warningsLogged.size > 256) warningsLogged.delete(warningsLogged.values().next().value);
          spec.record(logging, 'quota-warning', { endpoint, window, used, allowance, threshold });
        }
      } catch (_) { spec.record(logging, 'quota-warning-read-failed', { endpoint, window }); }
    }));
  }

  async function ledgerReserve(endpoint, purpose, units, options, env) {
    const cfg = config(env);
    if (!cfg) return { ok: false, reason: R('unconfigured') };
    const now = (options.quotaClock || Date.now)();
    const period = billingWindow(now, cfg.start, cfg.period);
    if (!period || units > cfg.daily || units > cfg.billing || (cfg.hourly && units > cfg.hourly)) return { ok: false, reason: R('exhausted') };
    const day = Math.floor(now / DAY) * DAY, hour = Math.floor(now / HOUR) * HOUR;
    const purposeCap = cfg.purposeCaps[purpose];
    const campaign = spec.campaign?.(env);
    if (campaign && (campaign.refused || units > campaign.limit)) return { ok: false, reason: R('campaign-unconfigured') };
    if (purposeCap != null && units > purposeCap) return { ok: false, reason: R('purpose-exhausted') };
    // Items after the stop-row check, with the window each one guards (index + 1 in CancellationReasons).
    const windows = [
      ['daily', key(cfg.account, 'daily#' + iso(day)), cfg.daily, day + DAY],
      ['billing', key(cfg.account, 'billing#' + iso(period.start)), cfg.billing, period.end],
      ...(cfg.hourly ? [['hourly', key(cfg.account, 'hourly#' + iso(hour)), cfg.hourly, hour + HOUR]] : []),
      ...(purposeCap != null ? [[purpose, key(cfg.account, `purpose#${purpose}#` + iso(period.start)), purposeCap, period.end]] : [])
    ];
    if (campaign) windows.push(['campaign', key(cfg.account, campaign.key), campaign.limit, null]);
    try {
      const db = getStore(options);
      const build = () => cmd('TransactWriteItemsCommand', {
        ClientRequestToken: randomUUID(),
        TransactItems: [
          { ConditionCheck: { TableName: cfg.table, Key: { pk: { S: spec.stopPrefix + cfg.account }, sk: { S: 'control' } },
            ConditionExpression: '#open = :yes AND #config = :config',
            ExpressionAttributeNames: { '#open': 'enabled', '#config': 'configuration' },
            ExpressionAttributeValues: { ':yes': { BOOL: true }, ':config': { S: cfg.fingerprint } } } },
          ...windows.map(([, ident, limit, end]) => counter(cfg.table, ident, limit, units, end))
        ]
      });
      const commit = async () => {
        for (let attempt = 0; ; attempt++) {
          const command = build();
          try {
            try { await boundedSend(db, command, spec.label); }
            catch (error) {
              // An ambiguous commit is retried with the exact same transaction and token (idempotent).
              if (!['TimeoutError', 'InternalServerError', 'TransactionInProgressException'].includes(error?.name)) throw error;
              await boundedSend(db, command, spec.label);
            }
            return;
          } catch (error) {
            if (!conflictOnly(error) || attempt >= CONFLICT_RETRIES) throw error;
            const v = options.verification;
            if (deadlinePassed(v) || (v && typeof v.remainingMs === 'function' && v.remainingMs() < RETRY_MIN_REMAINING_MS)) throw error;
            if (options.quotaConflictRetry) options.quotaConflictRetry(attempt + 1);
            await pause(10 * 2 ** attempt + Math.floor(Math.random() * 20));
          }
        }
      };
      await serialized(cfg.table + '|' + spec.counterPrefix + cfg.account, commit, options.verification);
      const warnings = () => reportWarnings(db, cfg, windows, options, endpoint);
      if (spec.backgroundWarnings) void warnings().catch(() => {});
      else await warnings();
      // A late acknowledgement at a window boundary must not authorize a send in the next window.
      const finished = (options.quotaClock || Date.now)();
      if (finished >= Math.min(day + DAY, period.end, cfg.hourly ? hour + HOUR : Infinity)) return { ok: false, reason: R('window-changed') };
      return { ok: true };
    } catch (error) {
      if (error?.name === 'QuotaDeadline') return { ok: false, reason: 'verification-deadline' };
      if (error?.name === 'TransactionCanceledException') {
        const reasons = error.CancellationReasons || [];
        if (reasons[0]?.Code === 'ConditionalCheckFailed') return { ok: false, reason: R('stopped') };
        const failed = windows.filter((_, i) => reasons[i + 1]?.Code === 'ConditionalCheckFailed').map(([w]) => w);
        if (failed.length && failed.every(w => w === purpose && purposeCap != null && !['daily', 'billing', 'hourly'].includes(w)))
          return { ok: false, reason: R('purpose-exhausted') };
        if (failed.length) return { ok: false, reason: R('exhausted'), window: failed[0] };
      }
      // The error kind is kept (never its message) so an unexplained refusal can be diagnosed from the logs
      // (hands-on test, 3 Dec 2026: four refusals within 70 ms, no timeout, cause unknown).
      return { ok: false, reason: R('unavailable'), detail: errorKind(error) };
    }
  }

  async function reserve(endpoint, options = {}) {
    const env = options.env || process.env;
    const e = spec.endpoints[endpoint];
    const purpose = spec.purposeOf(endpoint, options);
    const ledger = options.spendLedger;
    const separated = options.separateHttpSpend === true;
    const unitCost = Number(env[spec.envPrefix + 'UNIT_MICRO_USD']) || spec.defaultUnitMicroUsd || 0;
    const attribute = (ok, units, reason) => ledger?.add({ provider: spec.provider, endpoint, purpose, units, ok, reason: reason || null,
      ...(separated ? { phase: 'reservation' } : {}),
      costMicroUsd: ok && !separated ? units * unitCost : 0,
      audience: options.audience || null });
    if (!e) { attribute(false, 0, R('unconfigured')); return { ok: false, reason: R('unconfigured') }; }
    // Emergency kill switch in settings: refuses every request at once, no store needed.
    if (String(env[spec.envPrefix + 'KILL'] || '').trim().toLowerCase() === 'on') { attribute(false, 0, R('killed')); return { ok: false, reason: R('killed') }; }
    const enabled = env[spec.envPrefix + 'ENABLED'] === 'on';
    const units = enabled ? Number(env[spec.envPrefix + e.unitsEnv]) || 0 : Number(env[spec.envPrefix + e.unitsEnv]) || e.defaultUnits || 1;
    const accepted = { ok: true, ...(separated ? { units, purpose, costMicroUsd: units * unitCost } : {}) };
    const search = options.searchSpend;
    if (!enabled && spec.requirePersistent) { attribute(false, units, R('not-enabled')); return { ok: false, reason: R('not-enabled') }; }
    if (search && !search.take(spec.provider, units)) { attribute(false, units, R('search-cap')); return { ok: false, reason: R('search-cap') }; }
    if (!enabled) { attribute(true, units); return accepted; }
    const result = await ledgerReserve(endpoint, purpose, units, options, env);
    if (!result.ok && search) search.release(spec.provider, units);
    attribute(result.ok, units, result.reason);
    return result.ok ? accepted : result;
  }

  // What was used in this billing period, read only: { start, end, limit, used, purposes: { name: { limit, used } } }.
  // null when the guard is not configured or the counters cannot be read.
  async function usage(options = {}) {
    const cfg = config(options.env || process.env), now = (options.clock || Date.now)(), period = cfg && billingWindow(now, cfg.start, cfg.period);
    if (!period) return null;
    try {
      const db = getStore(options), at = iso(period.start), names = Object.keys(cfg.purposeCaps);
      const read = async sk => Number((await boundedSend(db, cmd('GetItemCommand', { TableName: cfg.table, Key: key(cfg.account, sk), ConsistentRead: true }), spec.label))?.Item?.used?.N) || 0;
      const [used, ...each] = await Promise.all([read('billing#' + at), ...names.map(p => read(`purpose#${p}#` + at))]);
      return { start: period.start, end: period.end, limit: cfg.billing, used, purposes: Object.fromEntries(names.map((p, i) => [p, { limit: cfg.purposeCaps[p], used: each[i] }])) };
    } catch (_) { return null; }
  }

  return { reserve, usage, config, billingWindow, _internal: { errorKind, readConfig: env => readConfig(spec, env), CONFLICT_RETRIES, QUEUE_WAIT_MS, RETRY_MIN_REMAINING_MS } };
}

module.exports = { createProviderQuota, createSearchSpend, createSpendLedger, billingWindow,
  _internal: { CONFLICT_RETRIES, QUEUE_WAIT_MS, RETRY_MIN_REMAINING_MS, readConfig, errorKind } };
