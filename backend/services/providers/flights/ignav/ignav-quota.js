'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { record } = require('./ignav-usage');
const { cmd } = require('../../../domain/fare-map/fare-map-store')._internal;

const DAY = 86400000;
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
    date.setUTCDate(1);
    date.setUTCMonth(anchor.getUTCMonth() + offset);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(last, anchor.getUTCDate()));
    return Number(date);
  };
  let offset = (current.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + current.getUTCMonth() - anchor.getUTCMonth();
  if (boundary(offset) > now) offset--;
  return { start: boundary(offset), end: boundary(offset + 1) };
}

function config(env) {
  const { IGNAV_CONTROL_TABLE: table, IGNAV_QUOTA_ACCOUNT: account, IGNAV_QUOTA_PERIOD: period,
    IGNAV_QUOTA_PERIOD_START: rawStart, IGNAV_QUOTA_DAILY: daily, IGNAV_QUOTA_BILLING: billing,
    IGNAV_QUOTA_FARE_UNITS: fare, IGNAV_QUOTA_LINK_UNITS: link, IGNAV_QUOTA_WARN_PERCENT: warning } = env;
  const start = Date.parse(rawStart);
  const thresholds = String(warning || '').split(',').map(s => s.trim());
  if (env.IGNAV_QUOTA_APPROVED !== 'true' || !/^[a-zA-Z0-9_.-]{3,255}$/.test(table || '') ||
      !/^[a-zA-Z0-9_.-]{1,64}$/.test(account || '') || !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(rawStart || '') ||
      !Number.isFinite(start) || iso(start).slice(0, 19) !== rawStart.slice(0, 19) ||
      !(period === 'monthly' || positive(period) && Number(period) <= 366) ||
      ![daily, billing, fare, link].every(positive) || !thresholds.every(v => positive(v) && Number(v) < 100)) return null;
  const limits = { account, period, start, daily: Number(daily), billing: Number(billing),
    fare: Number(fare), link: Number(link) };
  const fingerprint = createHash('sha256').update(JSON.stringify(limits)).digest('hex');
  // GV-REC-WEEK1: optional per-purpose shares of the billing period, e.g.
  // IGNAV_QUOTA_PURPOSE_CAPS="calendar:3500,booking-link:500" (request units). A purpose with a cap
  // gets its own counter beside the daily and billing ones, so background calendar collection can never
  // use the units live checks need. Unset: no change. Malformed: quota fails closed (unconfigured).
  const purposeCaps = {};
  for (const part of String(env.IGNAV_QUOTA_PURPOSE_CAPS || '').split(',').map(v => v.trim()).filter(Boolean)) {
    const m = /^(live|calendar|booking-link):(\d+)$/.exec(part);
    if (!m || !positive(m[2]) || Number(m[2]) > Number(billing)) return null;
    purposeCaps[m[1]] = Number(m[2]);
  }
  return { ...limits, table, fingerprint, purposeCaps, thresholds: [...new Set(thresholds.map(Number))].sort((a,b) => a-b) };
}

const CONTROL_TIMEOUT_MS = 1250;

async function boundedSend(client, command) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(() => client.send(command, { abortSignal: controller.signal })),
      new Promise((_, reject) => { timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error('Ignav quota store deadline'), { name: 'TimeoutError' }));
      }, CONTROL_TIMEOUT_MS); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const key = (account, sk) => ({ pk: { S: 'IGNAV#' + account }, sk: { S: sk } });

function counter(table, ident, limit, units, end) {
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

const warningsLogged = new Set();
async function reportWarnings(db, cfg, entries, options, endpoint) {
  const logging = { ...options, env: { ...(options.env || process.env), IGNAV_USAGE_LOG: 'on' } };
  await Promise.all(entries.map(async ([window, ident, allowance]) => {
    const token = threshold => JSON.stringify([cfg.table, cfg.fingerprint, ident.sk.S, threshold]);
    if (cfg.thresholds.every(threshold => warningsLogged.has(token(threshold)))) return;
    try {
      const row = await boundedSend(db, cmd('GetItemCommand', { TableName: cfg.table, Key: ident, ConsistentRead: true }));
      const used = Number(row?.Item?.used?.N);
      for (const threshold of cfg.thresholds) {
        const key = token(threshold);
        if (!(used / allowance >= threshold / 100) || warningsLogged.has(key)) continue;
        warningsLogged.add(key);
        if (warningsLogged.size > 256) warningsLogged.delete(warningsLogged.values().next().value);
        record(logging, 'quota-warning', { endpoint, window, used, allowance, threshold });
      }
    } catch (_) { record(logging, 'quota-warning-read-failed', { endpoint, window }); }
  }));
}

// GV-IGNAV-QUOTA-CONCURRENCY (3 December 2026 incident): every reservation updates the same two counter
// rows, and DynamoDB cancels a transaction that overlaps another one on the same row
// (TransactionConflict). A search starts about six Ignav requests at once, so most were cancelled and,
// failing closed, blocked. Two fixes, neither of which can over-spend:
//   1. reservations for one account run one at a time inside a Lambda instance (no self-conflicts);
//   2. a cancellation caused only by a conflict (other instances) is retried a few times with a short,
//      jittered pause. A cancelled transaction never commits, so the retry gets a new token.
// A conditional failure (stopped, wrong fingerprint, exhausted) is never retried. Waiting in the queue is
// bounded; a reservation that cannot start in time fails closed, as before. Both respect the search's
// verification deadline: a reservation still queued when it passes is dropped (nothing reserved), and no
// retry starts with less than RETRY_MIN_REMAINING_MS left, since the fare request itself would not finish.
const CONFLICT_RETRIES = 4;
const QUEUE_WAIT_MS = 2500;
const RETRY_MIN_REMAINING_MS = 1500;
const queues = new Map();
const deadlinePassed = verification => !!verification && (verification.signal?.aborted || (typeof verification.remainingMs === 'function' && verification.remainingMs() <= 0));
function serialized(id, task, verification) {
  const queued = Date.now();
  const run = (queues.get(id) || Promise.resolve()).then(() => {
    if (deadlinePassed(verification)) throw Object.assign(new Error('Verification deadline passed while queued'), { name: 'QuotaDeadline' });
    if (Date.now() - queued > QUEUE_WAIT_MS) throw Object.assign(new Error('Ignav quota queue wait exceeded'), { name: 'QuotaQueueTimeout' });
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
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function reserve(endpoint, options = {}) {
  const env = options.env || process.env;
  if (env.IGNAV_QUOTA_ENABLED !== 'on') return { ok: true };
  const cfg = config(env);
  if (!cfg || !['fare', 'booking-link'].includes(endpoint)) return { ok: false, reason: 'ignav-quota-unconfigured' };
  const now = (options.quotaClock || Date.now)();
  const period = billingWindow(now, cfg.start, cfg.period);
  const units = endpoint === 'fare' ? cfg.fare : cfg.link;
  if (!period || units > cfg.daily || units > cfg.billing) return { ok: false, reason: 'ignav-quota-exhausted' };
  const day = Math.floor(now / DAY) * DAY;
  const dailyKey = key(cfg.account, 'daily#' + iso(day));
  const billingKey = key(cfg.account, 'billing#' + iso(period.start));
  // Fare requests are live checks unless the caller says otherwise (options.quotaPurpose = 'calendar').
  const purpose = endpoint === 'booking-link' ? 'booking-link' : options.quotaPurpose === 'calendar' ? 'calendar' : 'live';
  const purposeCap = cfg.purposeCaps[purpose];
  if (purposeCap != null && units > purposeCap) return { ok: false, reason: 'ignav-quota-purpose-exhausted' };
  const purposeKey = purposeCap != null ? key(cfg.account, `purpose#${purpose}#` + iso(period.start)) : null;
  try {
    const db = getStore(options);
    const build = () => cmd('TransactWriteItemsCommand', {
      ClientRequestToken: randomUUID(),
      TransactItems: [
        { ConditionCheck: { TableName: cfg.table, Key: { pk: { S: 'IGNAVSTOP#' + cfg.account }, sk: { S: 'control' } },
          ConditionExpression: '#open = :yes AND #config = :config',
          ExpressionAttributeNames: { '#open': 'enabled', '#config': 'configuration' },
          ExpressionAttributeValues: { ':yes': { BOOL: true }, ':config': { S: cfg.fingerprint } } } },
        counter(cfg.table, dailyKey, cfg.daily, units, day + DAY),
        counter(cfg.table, billingKey, cfg.billing, units, period.end),
        ...(purposeKey ? [counter(cfg.table, purposeKey, purposeCap, units, period.end)] : [])
      ]
    });
    const commit = async () => {
      for (let attempt = 0; ; attempt++) {
        const command = build();
        try {
          try {
            await boundedSend(db, command);
          } catch (error) {
            // An ambiguous commit is retried using the exact same transaction and token.
            if (!['TimeoutError', 'InternalServerError', 'TransactionInProgressException'].includes(error?.name)) throw error;
            await boundedSend(db, command);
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
    await serialized(cfg.table + '|' + cfg.account, commit, options.verification);
    await reportWarnings(db, cfg, [['daily', dailyKey, cfg.daily], ['billing', billingKey, cfg.billing],
      ...(purposeKey ? [[purpose, purposeKey, purposeCap]] : [])], options, endpoint);
    // A late acknowledgement at a window boundary must not authorize a send in the next window.
    const finished = (options.quotaClock || Date.now)();
    if (finished >= Math.min(day + DAY, period.end)) return { ok: false, reason: 'ignav-quota-window-changed' };
    return { ok: true };
  } catch (error) {
    if (error?.name === 'QuotaDeadline') return { ok: false, reason: 'verification-deadline' };
    if (error?.name === 'TransactionCanceledException') {
      const reasons = error.CancellationReasons || [];
      if (reasons[0]?.Code === 'ConditionalCheckFailed') return { ok: false, reason: 'ignav-quota-stopped' };
      if (purposeKey && reasons[3]?.Code === 'ConditionalCheckFailed' && !reasons.slice(1, 3).some(r => r.Code === 'ConditionalCheckFailed'))
        return { ok: false, reason: 'ignav-quota-purpose-exhausted' };
      if (reasons.some(r => r.Code === 'ConditionalCheckFailed')) return { ok: false, reason: 'ignav-quota-exhausted' };
    }
    return { ok: false, reason: 'ignav-quota-unavailable' };
  }
}

module.exports = { reserve, _internal: { config, billingWindow, CONFLICT_RETRIES, QUEUE_WAIT_MS, RETRY_MIN_REMAINING_MS } };
