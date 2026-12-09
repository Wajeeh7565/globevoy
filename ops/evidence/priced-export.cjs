#!/usr/bin/env node
'use strict';
// GV-V54 Phase 2: reproducible priced-evidence export and coverage measurement for Codex. Read-only.
//
//   aws s3 cp s3://<IGNAV_CALENDAR_BUCKET>/fare-calendar/YTO/matrix.json.gz .cache/evidence/matrix.json.gz
//   node ops/evidence/priced-export.cjs --handoff <gv-v52-codex-handoff.json> --matrix .cache/evidence/matrix.json.gz \
//        --out .cache/evidence/<export.json> [--before <previous export.json>] [--two-way-only] [--include-rows]
//        [--as-of <ISO time>] [--max-age-hours 72] [--allow-stale]
//        [--table-snapshot <file> | --write-table-snapshot <file>] [--table globevoy-fare-map] [--region us-east-2]
//
// Restricted export (GV-V54 P2 review):
//  - The output holds aggregates only (counts, coverage, freshness, reproducibility). Per-date rows are written only with
//    --include-rows, and then only the allow-listed normalised fields in ROW_FIELDS (never a raw supplier payload, a
//    booking token or a URL). Every output is checked against OUTPUT_ALLOW before it is written.
//  - --out (and any snapshot written) must be under .cache/ when inside the repository; outside the repository is allowed.
//  - Freshness: the newest observation of the calendar matrix and of the fare-map rows must be at most --max-age-hours
//    old at --as-of (default 72 h); older inputs are refused, or flagged stale with --allow-stale.
//  - Reproducible replay: rows are sorted, the output records the SHA-256 of every input and every parameter, and
//    builtAt is --as-of. A live run saves the normalised fare-map rows as a snapshot (--write-table-snapshot, default
//    .cache/evidence/fare-map-snapshot-<hash>.json); rerunning with --table-snapshot <that file> --as-of <the recorded
//    asOf> and the same handoff and matrix gives byte-identical output.
//
// Sources: Travelpayouts monthly (F#) and date-pass (D#) rows in the fare-map table (unexpired only) and Ignav calendar
// cells from the Toronto (YTO) matrix. Every price is a planning prior in USD for one adult, never a bookable price.
// Output is provider-derived: it is written only under .cache/ or outside the repository.
//
// Coverage (printed and stored under `coverage`): fresh two-way markets, directed routes, dated cells, onward intercity
// links, January-March coverage and complete dated multi-city chains (home -> A -> B -> home within 21 days, at least
// 2 nights per stop). With --before, the same figures for the previous export and the difference.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const guard = require('./restricted-output.cjs');
const HOME = ['YTO', 'YYZ', 'YTZ'];
const MONTHS = ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'];
const CLASS = { monthly: 'monthly-estimate', 'date-pass': 'dated-cached', 'calendar-date': 'calendar-dated' };
const DAY = 86400000;

async function readTable(byCode, NOW, T, REGION) {
  const { DynamoDBClient, QueryCommand, BatchGetItemCommand } = require('@aws-sdk/client-dynamodb');
  const db = new DynamoDBClient({ region: REGION, maxAttempts: 3 });
  const nowS = Math.floor(NOW / 1000), live = i => !i.ttl || Number(i.ttl.N) > nowS;
  async function q(pk) { const items = []; let k; do { const r = await db.send(new QueryCommand({ TableName: T, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': { S: pk } }, ExclusiveStartKey: k })); items.push(...r.Items); k = r.LastEvaluatedKey; } while (k); return items.filter(live); }
  async function bget(keys) { const out = []; for (let i = 0; i < keys.length; i += 100) { let req = { [T]: { Keys: keys.slice(i, i + 100) } }; while (req && Object.keys(req).length) { const r = await db.send(new BatchGetItemCommand({ RequestItems: req })); out.push(...(r.Responses[T] || [])); req = r.UnprocessedKeys; } } return out.filter(live); }
  const expiry = (obs, ttl) => ttl ? new Date(Number(ttl) * 1000).toISOString() : new Date(Date.parse(obs) + 7 * DAY).toISOString();
  const rows = [];
  const monthly = (dir, from, to, it, mo) => ({ direction: dir, from, to, kind: 'monthly', month: mo, date: it.departureDate?.S || null, price: Number(it.priceUsd.N), source: it.source?.S || 'travelpayouts', observedAt: it.observedAt?.S || null, expiresAt: expiry(it.observedAt?.S, it.ttl?.N), stops: it.stops ? Number(it.stops.N) : null, durationMinutes: it.durationMinutes ? Number(it.durationMinutes.N) : null });
  const dated = (dir, from, to, it, mo) => String(it.d?.S || '').split(';').filter(Boolean).map(x => { const [d, p, st, du] = x.split(','); return { direction: dir, from, to, kind: 'date-pass', month: mo, date: d, price: Number(p), source: 'travelpayouts-month-matrix', observedAt: it.observedAt?.S || null, expiresAt: expiry(it.observedAt?.S, it.ttl?.N), stops: st === '' ? null : Number(st), durationMinutes: du === '' ? null : Number(du) }; });
  for (const o of HOME) for (const mo of MONTHS) {
    for (const it of await q(`F#${o}#${mo}`)) { const m = byCode.get(it.sk.S); if (m) rows.push({ cityId: m.cityId, market: m.market, ...monthly('outbound', o, it.sk.S, it, mo) }); }
    for (const it of await q(`D#${o}#${mo}`)) { const m = byCode.get(it.sk.S); if (m) for (const r of dated('outbound', o, it.sk.S, it, mo)) rows.push({ cityId: m.cityId, market: m.market, ...r }); }
  }
  const kF = [], kD = [];
  for (const c of byCode.keys()) for (const mo of MONTHS) for (const h of HOME) { kF.push({ pk: { S: `F#${c}#${mo}` }, sk: { S: h } }); kD.push({ pk: { S: `D#${c}#${mo}` }, sk: { S: h } }); }
  for (const it of await bget(kF)) { const [, c, mo] = it.pk.S.split('#'); const m = byCode.get(c); rows.push({ cityId: m.cityId, market: m.market, ...monthly('return', c, it.sk.S, it, mo) }); }
  for (const it of await bget(kD)) { const [, c, mo] = it.pk.S.split('#'); const m = byCode.get(c); for (const r of dated('return', c, it.sk.S, it, mo)) rows.push({ cityId: m.cityId, market: m.market, ...r }); }
  return rows;
}

function calendarRows(matrix, byAirport) {
  const rows = [];
  for (const c of matrix.cells) {
    if (!Number.isFinite(c.priceUsd)) continue;
    const out = HOME.includes(c.from) && byAirport.has(c.to), ret = HOME.includes(c.to) && byAirport.has(c.from);
    const inter = !out && !ret && byAirport.has(c.from) && byAirport.has(c.to);
    if (!out && !ret && !inter) continue;
    const m = byAirport.get(out ? c.to : c.from);
    rows.push({ cityId: m.cityId, market: m.market, toCityId: inter ? byAirport.get(c.to).cityId : undefined,
      direction: out ? 'outbound' : ret ? 'return' : 'intercity', from: c.from, to: c.to, kind: 'calendar-date', month: c.date.slice(0, 7),
      date: c.date, price: c.priceUsd, source: 'ignav-cheapest-dates', observedAt: c.observedAt,
      expiresAt: new Date(Date.parse(c.observedAt) + 7 * DAY).toISOString(), stops: c.stops ?? null, maxStops: c.maxStops ?? null,
      durationMinutes: c.durationMinutes ?? null });
  }
  return rows;
}

// Coverage from fresh rows only. Chains use dated rows (date-pass or calendar), never monthly estimates.
function coverage(rows, NOW) {
  const fresh = rows.filter(r => Date.parse(r.expiresAt) > NOW && (!r.date || Date.parse(r.date) >= NOW - DAY));
  const per = new Map();
  for (const r of fresh) { if (r.direction === 'intercity') continue; const p = per.get(r.cityId) || { o: 0, r: 0 }; p[r.direction === 'outbound' ? 'o' : 'r']++; per.set(r.cityId, p); }
  const twoWay = [...per.values()].filter(p => p.o && p.r).length;
  const routes = new Set(fresh.map(r => r.from + '>' + r.to));
  const datedRows = fresh.filter(r => r.date && r.kind !== 'monthly');
  const cells = new Set(datedRows.map(r => r.from + '>' + r.to + '|' + r.date));
  const inter = fresh.filter(r => r.direction === 'intercity');
  const byMonth = {};
  for (const mo of ['2027-01', '2027-02', '2027-03']) {
    const m = fresh.filter(r => r.month === mo), mp = new Map();
    for (const r of m) { if (r.direction === 'intercity') continue; const p = mp.get(r.cityId) || { o: 0, r: 0 }; p[r.direction === 'outbound' ? 'o' : 'r']++; mp.set(r.cityId, p); }
    byMonth[mo] = { twoWayMarkets: [...mp.values()].filter(p => p.o && p.r).length, datedCells: new Set(m.filter(r => r.date && r.kind !== 'monthly').map(r => r.from + '>' + r.to + '|' + r.date)).size,
      intercityCells: m.filter(r => r.direction === 'intercity').length };
  }
  // Complete dated chains: out(home->A, d1), inter(A->B, d2 >= d1+2), back(B->home, d3 >= d2+2, d3-d1 <= 21).
  const dates = dir => { const map = new Map(); for (const r of datedRows.filter(x => x.direction === dir)) { const k = dir === 'outbound' ? r.cityId : r.cityId; if (!map.has(k)) map.set(k, []); map.get(k).push(Date.parse(r.date)); } return map; };
  const outD = dates('outbound'), retD = dates('return');
  const pairs = new Map();
  for (const r of inter.filter(x => x.date)) { const k = r.cityId + '>' + r.toCityId; if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(Date.parse(r.date)); }
  let chains = 0; const chainPairs = [];
  for (const [k, d2s] of pairs) {
    const [a, b] = k.split('>'); const o = outD.get(a) || [], back = retD.get(b) || [];
    const ok = d2s.some(d2 => o.some(d1 => d2 - d1 >= 2 * DAY && back.some(d3 => d3 - d2 >= 2 * DAY && d3 - d1 <= 21 * DAY)));
    if (ok) { chains++; chainPairs.push(k); }
  }
  return { freshRows: fresh.length, twoWayMarkets: twoWay, directedRoutes: routes.size, datedCells: cells.size,
    intercity: { cells: inter.length, directedPairs: pairs.size }, byMonth, completeTwoCityChains: chains, chainPairs: chainPairs.sort() };
}

// Normalised row fields that may be written with --include-rows. Anything else (raw payloads, tokens, links) is dropped.
const ROW_FIELDS = Object.freeze(['cityId', 'market', 'toCityId', 'direction', 'from', 'to', 'kind', 'month', 'date', 'price', 'currency',
  'source', 'observedAt', 'expiresAt', 'stops', 'maxStops', 'durationMinutes', 'evidenceClass', 'isExactDatedProduct', 'fresh']);
const COVERAGE = ['freshRows', 'twoWayMarkets', 'directedRoutes', 'datedCells', 'intercity.cells', 'intercity.directedPairs',
  'byMonth.*.twoWayMarkets', 'byMonth.*.datedCells', 'byMonth.*.intercityCells', 'completeTwoCityChains'];
const FRESH_SOURCE = ['oldestObservedAt', 'newestObservedAt', 'count', 'newestAgeHours', 'stale'];
const OUTPUT_ALLOW = Object.freeze([
  'id', 'tool', 'builtAt', 'handoff', 'matrixCells', 'scope', 'limitations[]',
  'counts.rows', 'counts.byKind.*', 'counts.byDirection.*', 'counts.fresh',
  ...COVERAGE.map(k => 'coverage.' + k), 'coverage.chainPairs[]',
  'before.builtAt', ...COVERAGE.map(k => 'before.coverage.' + k),
  'change.freshRows', 'change.twoWayMarkets', 'change.directedRoutes', 'change.datedCells', 'change.completeTwoCityChains',
  'change.intercityCells', 'change.byMonth.*.*',
  'freshness.asOf', 'freshness.maxAgeHours', 'freshness.stale', 'freshness.staleSources[]',
  ...FRESH_SOURCE.map(k => 'freshness.sources.*.' + k), 'freshness.matrixGeneratedAt',
  'reproducibility.asOf', 'reproducibility.rerun', 'reproducibility.parameters.months[]', 'reproducibility.parameters.homes[]',
  'reproducibility.parameters.twoWayOnly', 'reproducibility.parameters.includeRows', 'reproducibility.parameters.maxAgeHours',
  'reproducibility.parameters.allowStale', 'reproducibility.parameters.table', 'reproducibility.parameters.region',
  'reproducibility.inputs.handoff.name', 'reproducibility.inputs.handoff.sha256', 'reproducibility.inputs.handoff.bytes',
  'reproducibility.inputs.matrix.sha256', 'reproducibility.inputs.matrix.bytes', 'reproducibility.inputs.matrix.cells',
  'reproducibility.inputs.tableRows.source', 'reproducibility.inputs.tableRows.snapshot', 'reproducibility.inputs.tableRows.sha256',
  'reproducibility.inputs.tableRows.count', 'reproducibility.inputs.before.sha256',
  ...ROW_FIELDS.map(k => 'rows[].' + k)
]);

const project = r => Object.fromEntries(ROW_FIELDS.filter(k => r[k] !== undefined).map(k => [k, r[k]]));
const byCanonical = (a, b) => { const x = guard.canonical(a), y = guard.canonical(b); return x < y ? -1 : x > y ? 1 : 0; };

function marketScope(handoff, twoWayOnly) {
  // Scope: every market in the handoff (412 in V52), so markets the calendar is filling (status none/outboundOnly) count.
  // --two-way-only restricts it to the markets the handoff already marked twoWay (the V53/V54 export scope).
  const two = twoWayOnly ? handoff.markets.filter(m => m.status === 'twoWay') : handoff.markets;
  const byCode = new Map(); for (const m of two) for (const c of new Set([m.fareCityCode, m.market, m.requestAirport].filter(Boolean))) byCode.set(c, m);
  const byAirport = new Map(two.filter(m => m.requestAirport).map(m => [m.requestAirport, m]));
  return { two, byCode, byAirport };
}
// Normalised fare-map rows, sorted: the snapshot a rerun replays.
function normaliseTableRows(rows) { return rows.map(project).sort(byCanonical); }

// Pure: build the restricted export from input bytes and normalised table rows. Deterministic for the same inputs and asOf.
function buildExport({ handoffBytes, handoffName = 'handoff.json', matrixBytes, tableRows, tableSource = 'snapshot', tableSnapshot = null,
  asOf, params = {}, beforeBytes = null }) {
  const p = { twoWayOnly: !!params.twoWayOnly, includeRows: !!params.includeRows, maxAgeHours: Number(params.maxAgeHours ?? 72),
    allowStale: !!params.allowStale, table: params.table || 'globevoy-fare-map', region: params.region || 'us-east-2' };
  const NOW = Date.parse(asOf);
  if (!Number.isFinite(NOW)) throw new Error('asOf must be an ISO timestamp');
  const handoff = JSON.parse(Buffer.from(handoffBytes).toString('utf8'));
  const matrix = JSON.parse(zlib.gunzipSync(matrixBytes));
  const { two, byAirport } = marketScope(handoff, p.twoWayOnly);
  const table = normaliseTableRows(tableRows || []);
  const freshSources = { matrix: guard.range(matrix.cells.map(c => c.observedAt)) };
  if (table.length) freshSources.table = guard.range(table.map(r => r.observedAt));
  const freshness = { ...guard.freshness(freshSources, { asOf, maxAgeHours: p.maxAgeHours, allowStale: p.allowStale }),
    matrixGeneratedAt: typeof matrix.generatedAt === 'string' ? matrix.generatedAt : null };
  const rows = [...table, ...calendarRows(matrix, byAirport)].map(project);
  for (const r of rows) { r.currency = 'USD'; r.evidenceClass = CLASS[r.kind]; r.isExactDatedProduct = false; r.fresh = Date.parse(r.expiresAt) > NOW; }
  rows.sort(byCanonical);
  const cov = coverage(rows, NOW);
  const out = { id: 'GV-V54-PRICED-EVIDENCE', tool: 'ops/evidence/priced-export.cjs', builtAt: new Date(NOW).toISOString(), handoff: path.basename(handoffName),
    matrixCells: matrix.cells.length, scope: `${two.length} handoff markets${p.twoWayOnly ? ' marked twoWay' : ''}; months ${MONTHS[0]} to ${MONTHS.at(-1)}; Toronto homes ${HOME.join(', ')}; intercity cells between those markets.`,
    limitations: ['Planning priors in USD for one adult, never bookable prices; the live check decides.',
      'Monthly rows are the cheapest fare seen in the month; chains and dated cells use dated rows only.',
      'completeTwoCityChains counts dated calendar/fare-map chains only (prior to airport chronology, party quoting, hotel pricing, and live verification), never verified bookable trips.',
      'YTO is a metro code; YYZ/YTZ and Ignav cells are physical airports.',
      'Rows past TTL (or 7 days after observation for calendar cells) are excluded. Written only under .cache/ or outside the repository.'],
    counts: { rows: rows.length, byKind: tally(rows, 'kind'), byDirection: tally(rows, 'direction'), fresh: rows.filter(r => r.fresh).length },
    coverage: cov };
  if (beforeBytes) {
    const prev = JSON.parse(Buffer.from(beforeBytes).toString('utf8'));
    const prevCov = prev.coverage || coverage(prev.rows, Date.parse(prev.builtAt));
    out.before = { builtAt: prev.builtAt, coverage: { ...prevCov, chainPairs: undefined } };
    out.change = diff(prevCov, cov);
  }
  out.freshness = freshness;
  out.reproducibility = { asOf: new Date(NOW).toISOString(),
    rerun: 'node ops/evidence/priced-export.cjs with the same --handoff and --matrix files, --table-snapshot <tableRows.snapshot>, the parameters below and --as-of <asOf> gives identical output',
    parameters: { months: MONTHS, homes: HOME, ...p },
    inputs: { handoff: { name: path.basename(handoffName), sha256: guard.sha256(handoffBytes), bytes: handoffBytes.length },
      matrix: { sha256: guard.sha256(matrixBytes), bytes: matrixBytes.length, cells: matrix.cells.length },
      tableRows: { source: tableSource, snapshot: tableSnapshot ? path.basename(tableSnapshot) : null, sha256: guard.sha256(guard.canonical(table)), count: table.length },
      ...(beforeBytes ? { before: { sha256: guard.sha256(beforeBytes) } } : {}) } };
  if (p.includeRows) out.rows = rows;
  return guard.assertAllowed(out, OUTPUT_ALLOW);
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] == null || argv[i + 1].startsWith('--') ? true : argv[++i];
  return o;
}

async function main() {
  const a = args(process.argv.slice(2));
  if (!a.handoff || !a.matrix || !a.out || a.out === true) { console.error('usage: --handoff <file> --matrix <matrix.json.gz> --out <file under .cache/ or outside the repository> [--before <file>] [--include-rows] [--as-of <ISO>] [--max-age-hours 72] [--allow-stale] [--table-snapshot <file> | --write-table-snapshot <file>]'); process.exit(2); }
  // Path checks come before any read, so a refused output never triggers a table query.
  const OUT = guard.restrictedOutputPath(a.out);
  const asOf = typeof a['as-of'] === 'string' ? new Date(a['as-of']).toISOString() : new Date().toISOString();
  const params = { twoWayOnly: !!a['two-way-only'], includeRows: !!a['include-rows'], maxAgeHours: a['max-age-hours'] === undefined ? 72 : Number(a['max-age-hours']),
    allowStale: !!a['allow-stale'], table: a.table || 'globevoy-fare-map', region: a.region || 'us-east-2' };
  const handoffBytes = fs.readFileSync(a.handoff), matrixBytes = fs.readFileSync(a.matrix);
  let tableRows, tableSource, tableSnapshot;
  if (typeof a['table-snapshot'] === 'string') { tableSnapshot = a['table-snapshot']; tableRows = JSON.parse(fs.readFileSync(tableSnapshot, 'utf8')); tableSource = 'snapshot'; }
  else {
    const { byCode } = marketScope(JSON.parse(handoffBytes.toString('utf8')), params.twoWayOnly);
    tableRows = normaliseTableRows(await readTable(byCode, Date.parse(asOf), params.table, params.region));
    tableSource = 'dynamodb';
    tableSnapshot = guard.restrictedOutputPath(typeof a['write-table-snapshot'] === 'string' ? a['write-table-snapshot']
      : path.join(guard.REPO, '.cache', 'evidence', `fare-map-snapshot-${guard.sha256(guard.canonical(tableRows)).slice(0, 12)}.json`));
    fs.mkdirSync(path.dirname(tableSnapshot), { recursive: true });
    fs.writeFileSync(tableSnapshot, JSON.stringify(tableRows));
  }
  const out = buildExport({ handoffBytes, handoffName: a.handoff, matrixBytes, tableRows, tableSource, tableSnapshot, asOf, params,
    beforeBytes: typeof a.before === 'string' ? fs.readFileSync(a.before) : null });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  const cov = out.coverage;
  console.log(JSON.stringify({ counts: out.counts, coverage: { ...cov, chainPairs: cov.chainPairs.length }, before: out.before?.coverage && { ...out.before.coverage }, change: out.change,
    freshness: { stale: out.freshness.stale, staleSources: out.freshness.staleSources }, inputs: out.reproducibility.inputs }, null, 1));
}

if (require.main === module) main().catch(e => { console.error(e.name, e.message); process.exit(1); });
module.exports = { buildExport, ROW_FIELDS, OUTPUT_ALLOW, _internal: { calendarRows, coverage, marketScope, normaliseTableRows } };

function tally(rows, k) { return rows.reduce((o, x) => (o[x[k]] = (o[x[k]] || 0) + 1, o), {}); }
function diff(a, b) {
  const out = {};
  for (const k of ['freshRows', 'twoWayMarkets', 'directedRoutes', 'datedCells', 'completeTwoCityChains']) out[k] = (b[k] ?? 0) - (a[k] ?? 0);
  out.intercityCells = (b.intercity?.cells ?? 0) - (a.intercity?.cells ?? 0);
  out.byMonth = Object.fromEntries(Object.keys(b.byMonth).map(m => [m, Object.fromEntries(Object.keys(b.byMonth[m]).map(k => [k, b.byMonth[m][k] - (a.byMonth?.[m]?.[k] ?? 0)]))]));
  return out;
}
