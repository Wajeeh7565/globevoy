'use strict';
// GV-DATA-DATES-003 — collector date pass (EC2, after the main fare-map pass; not scheduled).
//
// The main pass keeps one cheapest fare per origin, destination and month. For each origin
// and month this pass takes the N cheapest routes already in the fare map and asks
// Travelpayouts' free /v2/prices/month-matrix for every day of the month, in BOTH
// directions (out and home), with the number of stops. Rows go to their own keys
// (pk "D#<ORIGIN>#<YYYY-MM>", sk "<DEST>", one item per route-month, 7-day TTL), so the existing
// fare-map rows, reads and Lambda are unchanged; the search reads them per route when it
// plans a flight home (FARE_MAP_ROUTE_DATES=on).
//
// Bounded: --routes per origin-month (default 30), --max-requests per run (default 60,000),
// paced at --per-minute (default 250; the endpoint allows 300). Free API; DynamoDB writes
// only (about 9 rows per route-month measured on 2,051 routes).

const dates = require('./fare-map-dates');
const store = require('./fare-map-store');
const ingest = require('./fare-map-ingest');

async function writeItems(items, { env, dynamo, sleep }) {
  const table = store.tableName(env);
  if (!table) throw new Error('FARE_MAP_TABLE not configured');
  const db = dynamo || store._internal.client({});
  let written = 0;
  for (let i = 0; i < items.length; i += 25) {
    let req = { [table]: items.slice(i, i + 25).map(Item => ({ PutRequest: { Item } })) };
    for (let attempt = 0; attempt < 5 && req; attempt++) {
      const out = await db.send(store._internal.cmd('BatchWriteItemCommand', { RequestItems: req }));
      const left = out?.UnprocessedItems?.[table];
      written += req[table].length - (left?.length || 0);
      req = left?.length ? { [table]: left } : null;
      if (req) await sleep(100 * 2 ** attempt);
    }
  }
  return written;
}

// Months to cover: the current month only while at least 10 days are left, then the next
// ones, `count` in all.
function passMonths(count, nowMs) {
  const d = new Date(nowMs), left = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() - d.getUTCDate();
  const all = ingest.upcomingMonths(count + 1, nowMs);
  return (left >= 10 ? all.slice(0, count) : all.slice(1, count + 1));
}
const PROGRESS_SK = 'date-pass';
// The same worldwide origin catalogue as the main collector (fare-map-worldwide-plan.js):
// the registry's origins first, then the selectable airports it adds. 'added' is the
// airports only, 'legacy' the registry only.
function originSet(name = 'worldwide', nowMs = Date.now()) {
  const legacy = ingest.originCodesFromRegistry(require('../../../data/unified-city-registry-1000.json'));
  if (name === 'legacy') return legacy;
  const plan = require('./fare-map-worldwide-plan').buildWorldwidePlan(require('../../../data/selectable-origins.json'), legacy, nowMs);
  const all = [...new Set(plan.tasks.map(t => t.origin))], old = new Set(legacy);
  return name === 'added' ? all.filter(o => !old.has(o)) : [...legacy, ...all.filter(o => !old.has(o))];
}
const listKey = origins => require('node:crypto').createHash('sha256').update(origins.join(',')).digest('hex').slice(0, 12);
async function loadProgress({ env, dynamo, sk = PROGRESS_SK }) {
  const table = store.tableName(env); if (!table) return null;
  const db = dynamo || store._internal.client({});
  const out = await db.send(store._internal.cmd('GetItemCommand', { TableName: table, Key: { pk: { S: 'META#job' }, sk: { S: sk } } }));
  try { return out?.Item?.state?.S ? JSON.parse(out.Item.state.S) : null; } catch { return null; }
}
async function saveProgress(state, { env, dynamo, sk = PROGRESS_SK }) {
  const table = store.tableName(env); if (!table) return;
  const db = dynamo || store._internal.client({});
  await db.send(store._internal.cmd('PutItemCommand', { TableName: table, Item: { pk: { S: 'META#job' }, sk: { S: sk }, state: { S: JSON.stringify(state) }, updatedAt: { S: new Date().toISOString() } } }));
}

async function runDatePass(options = {}) {
  const env = options.env || process.env, clock = options.clock || Date.now, sleep = options.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const origins = options.origins || originSet(options.originSet || 'worldwide', clock());
  // One saved position per origin list, so runs over different lists never mix positions.
  const progressSk = options.origins || (options.originSet && options.originSet !== 'legacy') ? `${PROGRESS_SK}-${listKey(origins)}` : PROGRESS_SK;
  // Routes collected less than FARE_MAP_DATE_FRESH_HOURS ago (default 36) are not asked again:
  // a resumed or overlapping run costs no duplicate requests, the next 2-day cycle refreshes.
  const freshMs = (Number(options.freshHours ?? env.FARE_MAP_DATE_FRESH_HOURS) || 36) * 3600000;
  const isFresh = options.isFresh || (options.dryRun ? null : async (a, b, m) => {
    const table = store.tableName(env); if (!table) return false;
    const out = await (options.dynamo || store._internal.client({})).send(store._internal.cmd('GetItemCommand', { TableName: table, Key: { pk: { S: `D#${a}#${m}` }, sk: { S: b } }, ProjectionExpression: 'observedAt' }));
    const t = Date.parse(out?.Item?.observedAt?.S); return Number.isFinite(t) && clock() - t < freshMs;
  });
  const months = options.months || passMonths(Number(options.monthCount) || 6, clock());
  const perOD = Math.max(1, Math.min(200, Number(options.routes) || 30));
  const maxRequests = Math.max(1, Number(options.maxRequests) || 200000);
  const deadline = Number(options.maxMinutes) > 0 ? clock() + Number(options.maxMinutes) * 60000 : Infinity;
  const interval = 60000 / Math.max(1, Math.min(300, Number(options.perMinute) || 250));
  const read = options.readRoutes || ((o, m) => store.readRoutesFrom(o, m, { env, dynamo: options.dynamo, maxPages: 2, limit: 1000, nowMs: clock() }));
  const log = options.log || (() => {});
  // Resume an unfinished pass (same months) unless fresh; a finished one starts over.
  const saved = options.dryRun || options.fresh || options.resume === false ? null : await loadProgress({ env, dynamo: options.dynamo, sk: progressSk }).catch(() => null);
  const resume = saved && !saved.completedAt && saved.months?.join() === months.join() ? saved : null;
  const startAt = resume ? resume.originIndex : 0, startedAt = resume?.startedAt || new Date(clock()).toISOString();
  const stats = { origins: origins.length, months: months.length, monthList: months, startOrigin: startAt, requests: 0, skippedFresh: 0, routesWithDates: 0, routesEmpty: 0, items: 0, rows: 0,
    withStops: 0, withDuration: 0, written: 0, errors: {}, stoppedBy: null, originsWithDates: 0, destinations: 0, startedAt };
  const dests = new Set(), originsHit = new Set(); let next = 0, buffer = [];
  const flush = async () => { if (!buffer.length) return; if (!options.dryRun) stats.written += await writeItems(buffer, { env, dynamo: options.dynamo, sleep }); buffer = []; };
  const progress = async (originIndex, completed) => { await flush(); if (options.dryRun) return;
    await saveProgress({ months, originIndex, startedAt, completedAt: completed ? new Date(clock()).toISOString() : null, last: { requests: stats.requests, items: stats.items, rows: stats.rows } }, { env, dynamo: options.dynamo, sk: progressSk }).catch(() => {}); };
  const done = new Set();
  // GV-DATA-DATES-004 (options.homeOrigins / --home-origins, off when not given): the top-N rule
  // covers each origin's cheapest (mostly short) routes, so the flights HOME that long trips need
  // (Prague > Toronto) are almost never collected: Toronto is not among Prague's 30 cheapest and
  // Prague not among Toronto's. For each listed home city, first fetch the way home from every
  // destination of its own monthly fares (up to options.homeRoutes per city and month, default
  // 200), cheapest first; then the usual pass. Same pacing, request cap, freshness skip and storage.
  const homes = (options.homeOrigins || []).map(x => String(x).trim().toUpperCase()).filter(x => /^[A-Z]{3}$/.test(x));
  const perHome = Math.max(1, Math.min(1000, Number(options.homeRoutes) || 200));
  if (!resume || resume.originIndex === 0) for (const h of homes) for (const m of months) {
    let fares = [];
    try { fares = await read(h, m); } catch { stats.errors['read-error'] = (stats.errors['read-error'] || 0) + 1; continue; }
    const list = [...new Map(fares.filter(f => f.destination && f.destination !== h).sort((a, b) => a.priceUsd - b.priceUsd).map(f => [f.destination, f])).values()].slice(0, perHome);
    stats.homeRoutesPlanned = (stats.homeRoutesPlanned || 0) + list.length;
    for (const f of list) if (!(await fetchOne(f.destination, h, m))) return finish();
  }
  for (let oi = startAt; oi < origins.length; oi++) {
    const o = origins[oi];
    for (const m of months) {
      let fares = [];
      try { fares = await read(o, m); } catch { stats.errors['read-error'] = (stats.errors['read-error'] || 0) + 1; continue; }
      const top = [...new Map(fares.filter(f => f.destination && f.destination !== o).sort((a, b) => a.priceUsd - b.priceUsd).map(f => [f.destination, f])).values()].slice(0, perOD);
      for (const f of top) for (const [a, b] of [[o, f.destination], [f.destination, o]]) {
        if (!(await fetchOne(a, b, m, oi))) return finish();
      }
    }
    if ((oi + 1) % 25 === 0) { await progress(oi + 1, false); log({ event: 'progress', origin: oi + 1, of: origins.length, requests: stats.requests, items: stats.items, written: stats.written, errors: stats.errors }); }
  }
  await progress(origins.length, true);
  return finish();
  // One route-month: false when the pass must stop (request cap, time budget, provider errors).
  async function fetchOne(a, b, m, oi = 0) {
      {
        const key = `${a}>${b}@${m}`; if (done.has(key)) return true; done.add(key);
        if (isFresh) { let fresh = false; try { fresh = await isFresh(a, b, m); } catch { fresh = false; } if (fresh) { stats.skippedFresh++; return true; } }
        if (stats.requests >= maxRequests || clock() >= deadline) { stats.stoppedBy = stats.requests >= maxRequests ? 'max-requests' : 'time-budget'; await progress(oi, false); return false; }
        const wait = next - clock(); if (wait > 0) await sleep(wait); next = clock() + interval;
        stats.requests++;
        const r = await dates.fetchRouteDates({ origin: a, destination: b, month: m, token: options.token, fetch: options.fetch, clock });
        if (!r.ok) { stats.errors[r.reason] = (stats.errors[r.reason] || 0) + 1;
          if (r.reason === 'rate-limited') { await sleep(60000); next = clock(); }
          if (r.reason === 'provider-http-error' && (stats.errors[r.reason] || 0) > 200 && stats.routesWithDates === 0) { stats.stoppedBy = 'provider-errors'; await progress(oi, false); return false; }
          return true; }
        if (!r.records.length) {
          stats.routesEmpty++;
          // GV-DATA-DATES-005 (options.recordEmpty / --record-empty, off by default): store an empty
          // marker (same key, no dates, same 7-day expiry) so a resumed or overlapping run skips the
          // route instead of asking again; searches read it as "no dates", as before.
          if (options.recordEmpty) { buffer.push({ pk: { S: `D#${a}#${m}` }, sk: { S: b }, d: { S: '' }, n: { N: '0' }, observedAt: { S: new Date(clock()).toISOString() }, ttl: { N: String(Math.floor(clock() / 1000) + dates.TTL_DAYS * 86400) } }); stats.emptyMarkers = (stats.emptyMarkers || 0) + 1; if (buffer.length >= 100) await flush(); }
          return true;
        }
        stats.routesWithDates++; stats.items++; stats.rows += r.records.length;
        stats.withStops += r.records.filter(x => x.stops != null).length; stats.withDuration += r.records.filter(x => x.durationMinutes != null).length;
        originsHit.add(a); dests.add(b);
        if (options.sample && !stats.sample) stats.sample = r.records.slice(0, 3);
        buffer.push(dates.toRouteItem(r.records, clock()));
        if (buffer.length >= 100) await flush();
        return true;
      }
  }
  function finish() { stats.originsWithDates = originsHit.size; stats.progressKey = progressSk; stats.destinations = dests.size; stats.finishedAt = new Date(clock()).toISOString(); return stats; }
}

module.exports = { runDatePass, passMonths, originSet, _internal: { writeItems, loadProgress, saveProgress, listKey } };
