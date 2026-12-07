#!/usr/bin/env node
'use strict';
// GV-V54 Phase 2 task E: offline replay of the flight-quality (layover) rule against the Ignav live-fare cache.
// No provider request. Reads the LIVE#ignav rows of the fare-map table (each keeps up to 12 itineraries per leg, including
// the cheapest acceptable one, see keepForSelection) and reports, for each candidate setting, how many legs the rule would
// re-pick, how many would lose every acceptable itinerary, the price premium and the hours saved. Aggregates only: no
// itinerary, fare or booking field is printed or written.
//
//   node ops/evidence/layover-rule-replay.cjs [--table globevoy-fare-map] [--region us-east-2] [--out <file>]
//     [--variants 240:1,240:2,360:2,480:2,720:2]   (max connection minutes : max stops)
//     [--as-of <ISO time>] [--max-age-hours 168] [--allow-stale] [--snapshot <file> | --write-snapshot <file>]
//
// Restricted output (GV-V54 P2 review): the report is checked against REPORT_ALLOW (aggregate fields only; no URL or
// token-like string) before it is printed or written; --out and any snapshot must be under .cache/ when inside the
// repository. Freshness: the newest cache row (savedAt) must be at most --max-age-hours old at --as-of (default 168 h),
// otherwise the run is refused, or flagged stale with --allow-stale. Reproducible replay: rows are replayed in sorted
// order, the report records the SHA-256 of the cache rows and every parameter, and generatedAt is --as-of. A live run
// saves the cache rows as a snapshot (it holds raw itineraries, so it is restricted like the output: default
// .cache/evidence/ignav-live-snapshot-<hash>.json); --snapshot <file> --as-of <recorded asOf> reproduces the report exactly.
const fs = require('fs');
const path = require('path');
const guard = require('./restricted-output.cjs');
const R = require('../../backend/services/domain/live-fares/flight-quality-rule');

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] == null || argv[i + 1].startsWith('--') ? true : argv[++i];
  return o;
}

const quantile = (values, p) => {
  const b = [...values].sort((x, y) => x - y);
  return b.length ? Math.round(b[Math.min(b.length - 1, Math.floor(b.length * p))] * 10) / 10 : null;
};

// Pure: the replay of one variant over parsed cache results.
function replay(results, maxConnectionMin, maxStops) {
  const rule = R.layoverRule({ FARE_MAP_LAYOVER_RULE: 'on', FARE_MAP_MAX_CONNECTION_MIN: maxConnectionMin, FARE_MAP_MAX_STOPS: maxStops });
  const verdicts = {}, premium = [], saved = [];
  let repicked = 0, lost = 0;
  for (const r of results) {
    const verdict = R._internal.check(r.cheapest, rule);
    verdicts[verdict] = (verdicts[verdict] || 0) + 1;
    const out = R.applyRule(r, rule);
    if (!out.cheapest) { lost++; continue; }
    // Unchanged unless the cheapest broke the rule or a nonstop within the premium replaced it.
    if (verdict === 'ok' && out.cheapest.partyTotalAmount === r.cheapest.partyTotalAmount) continue;
    repicked++;
    premium.push((out.cheapest.partyTotalAmount / r.cheapest.partyTotalAmount - 1) * 100);
    saved.push(((Number(r.cheapest.durationMinutes) || 0) - (Number(out.cheapest.durationMinutes) || 0)) / 60);
  }
  return { maxConnectionMin, maxStops, legs: results.length, cheapestVerdicts: verdicts, repicked, lostLegs: lost,
    lostPct: results.length ? Math.round(lost / results.length * 1000) / 10 : null,
    premiumPct: { p50: quantile(premium, 0.5), p90: quantile(premium, 0.9) }, hoursSaved: { p50: quantile(saved, 0.5), p90: quantile(saved, 0.9) } };
}

const VARIANT_FIELDS = ['maxConnectionMin', 'maxStops', 'legs', 'cheapestVerdicts.*', 'repicked', 'lostLegs', 'lostPct',
  'premiumPct.p50', 'premiumPct.p90', 'hoursSaved.p50', 'hoursSaved.p90'];
const REPORT_ALLOW = Object.freeze([
  'version', 'generatedAt', 'cacheRows', 'usableLegs', 'savedFrom', 'savedTo',
  ...VARIANT_FIELDS.map(k => 'variants[].' + k),
  'freshness.asOf', 'freshness.maxAgeHours', 'freshness.stale', 'freshness.staleSources[]', 'freshness.oldestObservedAt',
  'freshness.newestObservedAt', 'freshness.newestAgeHours', 'freshness.rowsOlderThanMaxAge',
  'reproducibility.asOf', 'reproducibility.rerun', 'reproducibility.parameters.variants[]', 'reproducibility.parameters.maxAgeHours',
  'reproducibility.parameters.allowStale', 'reproducibility.parameters.table', 'reproducibility.parameters.region',
  'reproducibility.parameters.pk', 'reproducibility.inputs.cacheRows.source', 'reproducibility.inputs.cacheRows.snapshot',
  'reproducibility.inputs.cacheRows.sha256', 'reproducibility.inputs.cacheRows.count'
]);
const PK = 'LIVE#ignav';
// Only the fields the replay reads are kept from a cache row; sorted by key so the replay order is fixed.
const cacheRow = i => ({ sk: String(i.sk?.S ?? ''), savedAt: i.savedAt?.N ?? null, result: i.result?.S ?? null });
const sortRows = rows => [...rows].sort((a, b) => a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : String(a.savedAt) < String(b.savedAt) ? -1 : String(a.savedAt) > String(b.savedAt) ? 1 : String(a.result) < String(b.result) ? -1 : String(a.result) > String(b.result) ? 1 : 0);

// Pure: the aggregate report over DynamoDB items (or snapshot rows). Deterministic for the same rows and options.
function buildReport(items, { asOf, variants = [[240, 1], [240, 2], [360, 2], [480, 2], [720, 2]], maxAgeHours = 168, allowStale = false,
  table = 'globevoy-fare-map', region = 'us-east-2', source = 'snapshot', snapshot = null } = {}) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now)) throw new Error('asOf must be an ISO timestamp');
  const rows = sortRows(items.map(i => i && i.sk && typeof i.sk === 'object' ? cacheRow(i) : i));
  const savedStamps = rows.map(r => Number(r.savedAt)).filter(Number.isFinite);
  const range = guard.range(savedStamps);
  const f = guard.freshness({ cache: range }, { asOf, maxAgeHours, allowStale });
  const results = rows.map(r => { try { return JSON.parse(r.result); } catch (_) { return null; } }).filter(r => r && r.ok && r.cheapest);
  const report = { version: 'gv-v54p2-layover-replay-v2', generatedAt: new Date(now).toISOString(), cacheRows: rows.length, usableLegs: results.length,
    savedFrom: range.oldestObservedAt, savedTo: range.newestObservedAt,
    variants: variants.map(([m, s]) => replay(results, m, s)),
    freshness: { asOf: f.asOf, maxAgeHours: f.maxAgeHours, stale: f.stale, staleSources: f.staleSources,
      oldestObservedAt: range.oldestObservedAt, newestObservedAt: range.newestObservedAt, newestAgeHours: f.sources.cache.newestAgeHours,
      rowsOlderThanMaxAge: savedStamps.filter(t => now - t > Number(maxAgeHours) * 3600000).length },
    reproducibility: { asOf: new Date(now).toISOString(),
      rerun: 'node ops/evidence/layover-rule-replay.cjs --snapshot <cacheRows.snapshot> --as-of <asOf> with the parameters below gives identical output',
      parameters: { variants: variants.map(([m, s]) => `${m}:${s}`), maxAgeHours: Number(maxAgeHours), allowStale: !!allowStale, table, region, pk: PK },
      inputs: { cacheRows: { source, snapshot: snapshot ? path.basename(snapshot) : null, sha256: guard.sha256(guard.canonical(rows)), count: rows.length } } } };
  return guard.assertAllowed(report, REPORT_ALLOW);
}

async function main() {
  const a = args(process.argv.slice(2));
  // Path checks come before any read.
  const out = typeof a.out === 'string' ? guard.restrictedOutputPath(a.out) : null;
  const asOf = typeof a['as-of'] === 'string' ? new Date(a['as-of']).toISOString() : new Date().toISOString();
  const variants = String(a.variants || '240:1,240:2,360:2,480:2,720:2').split(',').map(v => v.split(':').map(Number));
  const opts = { asOf, variants, maxAgeHours: a['max-age-hours'] === undefined ? 168 : Number(a['max-age-hours']), allowStale: !!a['allow-stale'],
    table: a.table || 'globevoy-fare-map', region: a.region || 'us-east-2' };
  let rows;
  if (typeof a.snapshot === 'string') { rows = JSON.parse(fs.readFileSync(a.snapshot, 'utf8')); opts.source = 'snapshot'; opts.snapshot = a.snapshot; }
  else {
    const { DynamoDBClient, QueryCommand } = require('@aws-sdk/client-dynamodb');
    const client = new DynamoDBClient({ region: opts.region });
    const items = []; let key;
    do {
      const r = await client.send(new QueryCommand({ TableName: opts.table, KeyConditionExpression: 'pk = :p',
        ExpressionAttributeValues: { ':p': { S: PK } }, ExclusiveStartKey: key }));
      items.push(...(r.Items || [])); key = r.LastEvaluatedKey;
    } while (key);
    rows = sortRows(items.map(cacheRow));
    const snap = guard.restrictedOutputPath(typeof a['write-snapshot'] === 'string' ? a['write-snapshot']
      : path.join(guard.REPO, '.cache', 'evidence', `ignav-live-snapshot-${guard.sha256(guard.canonical(rows)).slice(0, 12)}.json`));
    fs.mkdirSync(path.dirname(snap), { recursive: true });
    fs.writeFileSync(snap, JSON.stringify(rows));
    opts.source = 'dynamodb'; opts.snapshot = snap;
  }
  const text = JSON.stringify(buildReport(rows, opts), null, 1);
  if (out) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, text + '\n'); } else console.log(text);
}

if (require.main === module) main().catch(e => { console.error(e.name || 'Error', e.message); process.exit(1); });
module.exports = { replay, buildReport, REPORT_ALLOW };
