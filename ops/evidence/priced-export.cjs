#!/usr/bin/env node
'use strict';
// GV-V54 Phase 2: reproducible priced-evidence export and coverage measurement for Codex. Read-only.
//
//   aws s3 cp s3://<IGNAV_CALENDAR_BUCKET>/fare-calendar/YTO/matrix.json.gz .cache/evidence/matrix.json.gz
//   node ops/evidence/priced-export.cjs --handoff <gv-v52-codex-handoff.json> --matrix .cache/evidence/matrix.json.gz \
//        --out <export.json> [--before <previous export.json>] [--two-way-only] [--table globevoy-fare-map] [--region us-east-2]
//
// Sources: Travelpayouts monthly (F#) and date-pass (D#) rows in the fare-map table (unexpired only) and Ignav calendar
// cells from the Toronto (YTO) matrix. Every price is a planning prior in USD for one adult, never a bookable price.
// Output holds provider-derived rows: keep it outside Git (.cache/ or the shared notes folder).
//
// Coverage (printed and stored under `coverage`): fresh two-way markets, directed routes, dated cells, onward intercity
// links, January-March coverage and complete dated multi-city chains (home -> A -> B -> home within 21 days, at least
// 2 nights per stop). With --before, the same figures for the previous export and the difference.
const fs = require('node:fs'), zlib = require('node:zlib');
const argv = process.argv.slice(2), opt = (n, d = null) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const HANDOFF = opt('--handoff'), MATRIX = opt('--matrix'), OUT = opt('--out'), BEFORE = opt('--before');
const T = opt('--table', 'globevoy-fare-map'), REGION = opt('--region', 'us-east-2');
if (!HANDOFF || !MATRIX || !OUT) { console.error('usage: --handoff <file> --matrix <matrix.json.gz> --out <file> [--before <file>]'); process.exit(2); }

const HOME = ['YTO', 'YYZ', 'YTZ'];
const MONTHS = ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'];
const CLASS = { monthly: 'monthly-estimate', 'date-pass': 'dated-cached', 'calendar-date': 'calendar-dated' };
const DAY = 86400000;

async function readTable(byCode, NOW) {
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

(async () => {
  const NOW = Date.now();
  const handoff = JSON.parse(fs.readFileSync(HANDOFF, 'utf8'));
  // Scope: every market in the handoff (412 in V52), so markets the calendar is filling (status none/outboundOnly) count.
  // --two-way-only restricts it to the markets the handoff already marked twoWay (the V53/V54 export scope).
  const two = argv.includes('--two-way-only') ? handoff.markets.filter(m => m.status === 'twoWay') : handoff.markets;
  const byCode = new Map(); for (const m of two) for (const c of new Set([m.fareCityCode, m.market, m.requestAirport].filter(Boolean))) byCode.set(c, m);
  const byAirport = new Map(two.filter(m => m.requestAirport).map(m => [m.requestAirport, m]));
  const matrix = JSON.parse(zlib.gunzipSync(fs.readFileSync(MATRIX)));
  const rows = [...await readTable(byCode, NOW), ...calendarRows(matrix, byAirport)];
  for (const r of rows) { r.currency = 'USD'; r.evidenceClass = CLASS[r.kind]; r.isExactDatedProduct = false; r.fresh = Date.parse(r.expiresAt) > NOW; }
  const cov = coverage(rows, NOW);
  const out = { id: 'GV-V54-PRICED-EVIDENCE', tool: 'ops/evidence/priced-export.cjs', builtAt: new Date(NOW).toISOString(), handoff: HANDOFF.split(/[\\/]/).pop(),
    matrixCells: matrix.cells.length, scope: `${two.length} handoff markets${argv.includes('--two-way-only') ? ' marked twoWay' : ''}; months ${MONTHS[0]} to ${MONTHS.at(-1)}; Toronto homes ${HOME.join(', ')}; intercity cells between those markets.`,
    limitations: ['Planning priors in USD for one adult, never bookable prices; the live check decides.',
      'Monthly rows are the cheapest fare seen in the month; chains and dated cells use dated rows only.',
      'YTO is a metro code; YYZ/YTZ and Ignav cells are physical airports.',
      'Rows past TTL (or 7 days after observation for calendar cells) are excluded. Keep this file outside Git.'],
    counts: { rows: rows.length, byKind: tally(rows, 'kind'), byDirection: tally(rows, 'direction'), fresh: rows.filter(r => r.fresh).length },
    coverage: cov, rows };
  if (BEFORE) {
    const prev = JSON.parse(fs.readFileSync(BEFORE, 'utf8'));
    const prevCov = prev.coverage || coverage(prev.rows, Date.parse(prev.builtAt));
    out.before = { builtAt: prev.builtAt, coverage: { ...prevCov, chainPairs: undefined } };
    out.change = diff(prevCov, cov);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(JSON.stringify({ counts: out.counts, coverage: { ...cov, chainPairs: cov.chainPairs.length }, before: out.before?.coverage && { ...out.before.coverage }, change: out.change }, null, 1));
})().catch(e => { console.error(e.name, e.message); process.exit(1); });

function tally(rows, k) { return rows.reduce((o, x) => (o[x[k]] = (o[x[k]] || 0) + 1, o), {}); }
function diff(a, b) {
  const out = {};
  for (const k of ['freshRows', 'twoWayMarkets', 'directedRoutes', 'datedCells', 'completeTwoCityChains']) out[k] = (b[k] ?? 0) - (a[k] ?? 0);
  out.intercityCells = (b.intercity?.cells ?? 0) - (a.intercity?.cells ?? 0);
  out.byMonth = Object.fromEntries(Object.keys(b.byMonth).map(m => [m, Object.fromEntries(Object.keys(b.byMonth[m]).map(k => [k, b.byMonth[m][k] - (a.byMonth?.[m]?.[k] ?? 0)]))]));
  return out;
}
