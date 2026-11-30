'use strict';
// Bounded, read-only expansion of collector data for the catalogue builder.
//
// The recorded replay snapshot only holds the partitions the optimizer happened to read
// (738 origins). The builder needs every reachable origin: it starts from every eligible
// registry origin and follows every destination it finds (closure), reading for each code and
// each of the next 6 months the monthly fares (F#<code>#<month>, the production read path)
// and the daily date rows (one Query on D#<code>#<month>). Price Index summaries come from the
// existing loader.
//
// Safety: the client refuses anything except Query / GetItem / BatchGetItem; hard limits on
// calls, consumed read units (paced per second) and wall time; output is a snapshot-format
// body, so the same generator and replay tools read it. planExpansion() estimates the same run
// without any AWS call.
const store = require('../fare-map/fare-map-store');
const dates = require('../fare-map/fare-map-dates');

const READ_ONLY = new Set(['QueryCommand', 'GetItemCommand', 'BatchGetItemCommand']);
const LIMITS = Object.freeze({ maxCalls: 40000, maxRcu: 400000, rcuPerSec: 400, timeBudgetMs: 90 * 60000, months: 6, concurrency: 8 });
// On-demand reads in us-east-2 (list price, USD per million read request units).
const USD_PER_MILLION_RRU = 0.125;

function readOnlyClient(dynamo, meter) {
  return {
    async send(command) {
      const name = command?.constructor?.name;
      if (!READ_ONLY.has(name)) throw new Error('read-only expansion refused ' + name);
      if (meter.limitHit) throw new Error('expansion limit reached: ' + meter.limitHit);
      if (command.input && name === 'QueryCommand') command.input.ReturnConsumedCapacity = 'TOTAL';
      meter.calls++;
      const r = await dynamo.send(command);
      const units = Number(r?.ConsumedCapacity?.CapacityUnits ?? r?.ConsumedCapacity?.[0]?.CapacityUnits) || 0.5;
      meter.rcu += units;
      await meter.pace(units);
      return r;
    }
  };
}

function monthsFrom(now, n) {
  const d = new Date(now), out = [];
  for (let i = 0; i < n; i++) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
  return out;
}

// seeds: origin codes to start from; eligible(code): whether a destination may be expanded.
async function expandSnapshot({ dynamo, env = process.env, now = Date.now(), seeds, eligible = () => true, limits = {}, loadPriceIndex = null, log = () => {} }) {
  const L = { ...LIMITS, ...limits }, t0 = Date.now(), table = store.tableName(env);
  if (!table) throw new Error('FARE_MAP_TABLE is required');
  const meter = { calls: 0, rcu: 0, limitHit: null, windowStart: Date.now(), windowRcu: 0,
    async pace(units) {
      this.windowRcu += units;
      if (this.calls >= L.maxCalls) this.limitHit = 'max-calls';
      else if (this.rcu >= L.maxRcu) this.limitHit = 'max-rcu';
      else if (Date.now() - t0 > L.timeBudgetMs) this.limitHit = 'time-budget';
      const elapsed = Date.now() - this.windowStart;
      if (this.windowRcu >= L.rcuPerSec) { if (elapsed < 1000) await new Promise(r => setTimeout(r, 1000 - elapsed)); this.windowStart = Date.now(); this.windowRcu = 0; }
    } };
  const db = readOnlyClient(dynamo, meter), months = monthsFrom(now, L.months);
  const partitions = {}, dateRows = {}, queued = new Set(), queue = [], failed = [];
  const push = c => { if (/^[A-Z]{3}$/.test(c || '') && !queued.has(c)) { queued.add(c); queue.push(c); } };
  seeds.forEach(push);
  let done = 0;
  async function readCode(code) {
    for (const m of months) {
      if (meter.limitHit) return false;
      try {
        const fares = await store.readRoutesFrom(code, m, { env, dynamo: db, maxPages: 2, limit: 1000, nowMs: now, includeDated: true });
        if (fares.length) partitions[code + '|' + m] = fares;
        for (const f of fares) if (eligible(f.destination)) push(f.destination);
        const r = await db.send(store._internal.cmd('QueryCommand', { TableName: table, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: `D#${code}#${m}` } } }));
        for (const it of r?.Items || []) {
          if (Number(it?.ttl?.N || 0) * 1000 <= now) continue;
          const rows = dates.fromRouteItem(it); if (rows.length) dateRows[`${code}>${it.sk.S}|${m}`] = rows;
          if (eligible(it.sk.S)) push(it.sk.S);
        }
      } catch (e) { if (meter.limitHit) return false; failed.push({ code, month: m, error: String(e.message || e).slice(0, 120) }); }
    }
    return true;
  }
  while (queue.length && !meter.limitHit) {
    const batch = queue.splice(0, L.concurrency);
    const ok = await Promise.all(batch.map(readCode));
    done += ok.filter(Boolean).length;
    batch.forEach((c, i) => { if (!ok[i]) queue.unshift(c); });
    if (done % 100 < L.concurrency) log(`expanded ${done} codes, ${queue.length} queued, ${meter.calls} calls, ${Math.round(meter.rcu)} RCU`);
  }
  const priceIndex = loadPriceIndex ? [...(await loadPriceIndex(db)).values()] : [];
  return {
    kind: 'globevoy-fare-snapshot', version: 3, source: 'opportunity-builder-expansion', takenAt: new Date(now).toISOString(),
    partitions, dates: dateRows, priceIndex, memory: [],
    coverage: { seeds: seeds.length, codesRead: done, codesPending: queue.length, complete: !queue.length && !meter.limitHit, failedReads: failed.length, failed: failed.slice(0, 20) },
    usage: { calls: meter.calls, rcu: Math.round(meter.rcu), limitHit: meter.limitHit, ms: Date.now() - t0, estimatedUsd: Math.round(meter.rcu * USD_PER_MILLION_RRU / 1e6 * 10000) / 10000 }, limits: L
  };
}

// No AWS call: expected calls and read units from the code count and the average partition
// sizes of a recorded snapshot (or defaults).
function planExpansion({ codes, months = LIMITS.months, snapshot = null }) {
  const parts = snapshot ? Object.values(snapshot.partitions || {}) : [];
  const avgFares = parts.length ? parts.reduce((n, p) => n + p.length, 0) / parts.length : 400;
  const dateKeys = snapshot ? Object.keys(snapshot.dates || {}) : [];
  const avgDatePerCode = snapshot && parts.length ? dateKeys.length / new Set(Object.keys(snapshot.partitions).map(k => k.split('|')[0])).size / months : 30;
  // ~220 bytes per F# item and ~700 per D# item; eventually consistent: 0.5 RRU per 4 KB.
  const fRcu = Math.max(0.5, Math.ceil(avgFares * 220 / 4096) * 0.5), dRcu = Math.max(0.5, Math.ceil(avgDatePerCode * 700 / 4096) * 0.5);
  const calls = codes * months * (avgFares > 1000 ? 3 : 2), rcu = codes * months * (fRcu + dRcu);
  return { codes, months, avgFaresPerPartition: Math.round(avgFares), avgDateRowsPerQuery: Math.round(avgDatePerCode), calls, rcu: Math.round(rcu), estimatedUsd: Math.round(rcu * USD_PER_MILLION_RRU / 1e6 * 10000) / 10000, minutesAt400Rcu: Math.round(rcu / 400 / 60 * 10) / 10 };
}

module.exports = { LIMITS, READ_ONLY, expandSnapshot, planExpansion, monthsFrom, _internal: { readOnlyClient } };
