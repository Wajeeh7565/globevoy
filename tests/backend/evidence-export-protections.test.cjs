'use strict';
// GV-V54 Phase 2 review: restricted export protections, input freshness and reproducible replay for
// ops/evidence/priced-export.cjs and ops/evidence/layover-rule-replay.cjs. No provider or AWS request: the pure builders
// are fed synthetic inputs that deliberately carry raw supplier fields, booking tokens and URLs.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const guard = require('../../ops/evidence/restricted-output.cjs');
const priced = require('../../ops/evidence/priced-export.cjs');
const layover = require('../../ops/evidence/layover-rule-replay.cjs');

const REPO = path.resolve(__dirname, '../..');
const AS_OF = '2027-01-10T12:00:00.000Z';
const HOURS = 3600000;
const at = h => new Date(Date.parse(AS_OF) - h * HOURS).toISOString();
const SECRETISH = /:\/\/|bookingToken|booking_token|deepLink|rawPayload|supplierPayload|tok_[a-z0-9]/i;

// ---- priced export -------------------------------------------------------------------------------------------------
const handoff = { markets: [
  { cityId: 'lisbon-pt', market: 'LIS', fareCityCode: 'LIS', requestAirport: 'LIS', status: 'twoWay' },
  { cityId: 'porto-pt', market: 'OPO', fareCityCode: 'OPO', requestAirport: 'OPO', status: 'twoWay' }
] };
const cell = (from, to, date, priceUsd, observedAt) => ({ from, to, date, priceUsd, observedAt, stops: 1, maxStops: 2, durationMinutes: 600,
  bookingToken: 'tok_abc123', deepLink: 'https://supplier.example/book?t=tok_abc123', rawPayload: { fare: 'raw' } });
const matrix = { generatedAt: at(2), cells: [
  cell('YYZ', 'LIS', '2027-01-20', 400, at(3)),
  cell('LIS', 'OPO', '2027-01-23', 60, at(4)),
  cell('OPO', 'YYZ', '2027-01-27', 420, at(5)),
  cell('YYZ', 'OPO', '2027-02-02', 450, at(6))
] };
const tableRows = [
  { cityId: 'lisbon-pt', market: 'LIS', direction: 'return', from: 'LIS', to: 'YYZ', kind: 'monthly', month: '2027-01', date: null, price: 380,
    source: 'travelpayouts', observedAt: at(10), expiresAt: new Date(Date.parse(AS_OF) + 48 * HOURS).toISOString(), stops: 1, durationMinutes: 560,
    bookingToken: 'tok_zzz', link: 'https://www.aviasales.example/search/YYZ1001LIS1', supplierPayload: '{"raw":true}' }
];
const input = (over = {}) => ({
  handoffBytes: Buffer.from(JSON.stringify(handoff)), handoffName: 'handoff.json',
  matrixBytes: zlib.gzipSync(Buffer.from(JSON.stringify(matrix))), tableRows, tableSource: 'snapshot',
  asOf: AS_OF, params: { twoWayOnly: false, includeRows: false, maxAgeHours: 72, allowStale: false, table: 'globevoy-fare-map', region: 'us-east-2' },
  ...over
});
const leafPaths = (v, p = '') => v && typeof v === 'object'
  ? (Array.isArray(v) ? v.flatMap(x => leafPaths(x, p + '[]')) : Object.entries(v).flatMap(([k, x]) => leafPaths(x, p ? p + '.' + k : k)))
  : [p];

test('priced export: by default the output holds aggregates only, with no supplier payload, token or URL', () => {
  const out = priced.buildExport(input());
  assert.equal(out.rows, undefined, 'per-date rows are not written unless --include-rows is given');
  assert.doesNotMatch(JSON.stringify(out), SECRETISH);
  assert.doesNotThrow(() => guard.assertAllowed(out, priced.OUTPUT_ALLOW));
  assert.equal(out.counts.rows, 5);
});

test('priced export: --include-rows writes only allow-listed normalised row fields', () => {
  const out = priced.buildExport(input({ params: { ...input().params, includeRows: true } }));
  assert.equal(out.rows.length, 5);
  for (const r of out.rows) for (const k of Object.keys(r)) assert.ok(priced.ROW_FIELDS.includes(k), k);
  assert.doesNotMatch(JSON.stringify(out), SECRETISH);
  assert.doesNotThrow(() => guard.assertAllowed(out, priced.OUTPUT_ALLOW));
});

test('the output allow-list refuses unknown fields, URLs and token-like strings', () => {
  assert.throws(() => guard.assertAllowed({ coverage: { freshRows: 1 }, bookingToken: 'x' }, priced.OUTPUT_ALLOW), /not allowed/);
  assert.throws(() => guard.assertAllowed({ scope: 'see https://supplier.example/x' }, priced.OUTPUT_ALLOW), /URL/);
  assert.throws(() => guard.assertAllowed({ scope: 'eyJhbGciOiJIUzI1NiJ9eyJzdWIiOiIxMjM0NTY3ODkwIn0abcdefgh' }, priced.OUTPUT_ALLOW), /token-like/);
});

test('output paths: inside the repository only under .cache/; outside the repository allowed', () => {
  assert.throws(() => guard.restrictedOutputPath(path.join(REPO, 'docs', 'export.json')), /\.cache/);
  assert.throws(() => guard.restrictedOutputPath(path.join(REPO, 'export.json')), /\.cache/);
  assert.throws(() => guard.restrictedOutputPath(path.join(REPO, '.cache', '..', 'ops', 'x.json')), /\.cache/);
  assert.equal(guard.restrictedOutputPath(path.join(REPO, '.cache', 'evidence', 'x.json')), path.join(REPO, '.cache', 'evidence', 'x.json'));
  assert.equal(guard.restrictedOutputPath(path.join(os.tmpdir(), 'x.json')), path.join(os.tmpdir(), 'x.json'));
});

test('priced export: inputs older than the maximum age are refused, or flagged with --allow-stale', () => {
  const old = { ...matrix, cells: matrix.cells.map(c => ({ ...c, observedAt: at(100) })) };
  const stale = input({ matrixBytes: zlib.gzipSync(Buffer.from(JSON.stringify(old))) });
  assert.throws(() => priced.buildExport(stale), /older than 72 h/);
  const flagged = priced.buildExport({ ...stale, params: { ...stale.params, allowStale: true } });
  assert.equal(flagged.freshness.stale, true);
  assert.equal(flagged.freshness.sources.matrix.newestObservedAt, at(100));
  const fresh = priced.buildExport(input());
  assert.equal(fresh.freshness.stale, false);
  assert.equal(fresh.freshness.maxAgeHours, 72);
  assert.equal(fresh.freshness.sources.matrix.newestObservedAt, at(3));
  assert.equal(fresh.freshness.sources.table.newestObservedAt, at(10));
});

test('priced export: a rerun over the same inputs, in any order, gives identical output with recorded hashes and parameters', () => {
  const a = priced.buildExport(input({ params: { ...input().params, includeRows: true } }));
  const shuffled = { ...matrix, cells: [...matrix.cells].reverse() };
  const b = priced.buildExport(input({ params: { ...input().params, includeRows: true }, tableRows: [...tableRows].reverse() }));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const c = priced.buildExport(input({ params: { ...input().params, includeRows: true }, matrixBytes: zlib.gzipSync(Buffer.from(JSON.stringify(shuffled))) }));
  assert.deepEqual(c.rows, a.rows, 'row order does not depend on input order');
  const rep = a.reproducibility;
  assert.equal(rep.asOf, AS_OF);
  assert.equal(a.builtAt, AS_OF);
  assert.match(rep.inputs.handoff.sha256, /^[0-9a-f]{64}$/);
  assert.match(rep.inputs.matrix.sha256, /^[0-9a-f]{64}$/);
  assert.match(rep.inputs.tableRows.sha256, /^[0-9a-f]{64}$/);
  assert.equal(rep.inputs.tableRows.sha256, b.reproducibility.inputs.tableRows.sha256, 'table hash is order-independent');
  assert.deepEqual(rep.parameters.months, ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05']);
  assert.equal(rep.parameters.includeRows, true);
  assert.equal(rep.parameters.maxAgeHours, 72);
});

// ---- layover replay ------------------------------------------------------------------------------------------------
const seg = (from, to, dep, arr, durationMinutes) => ({ from, to, departLocal: dep, arriveLocal: arr, durationMinutes });
const fare = (amount, durationMinutes, segments) => ({ usableFare: true, partyTotalAmount: amount, currency: 'CAD', durationMinutes, stops: segments.length - 1, segments,
  bookingToken: 'tok_secret', bookingUrl: 'https://supplier.example/checkout?t=tok_secret' });
const longLayover = fare(600, 1980, [seg('VLC', 'LIS', '2027-01-19T06:00', '2027-01-19T06:45', 105), seg('LIS', 'YYZ', '2027-01-20T05:15', '2027-01-20T08:00', 525)]);
const shortConnection = fare(690, 840, [seg('VLC', 'LIS', '2027-01-19T06:00', '2027-01-19T06:45', 105), seg('LIS', 'YYZ', '2027-01-19T09:15', '2027-01-19T12:00', 525)]);
const item = (sk, result, hoursAgo) => ({ pk: { S: 'LIVE#ignav' }, sk: { S: sk }, savedAt: { N: String(Date.parse(at(hoursAgo))) }, result: { S: JSON.stringify(result) } });
const items = [
  item('VLC#YYZ#2027-01-19', { ok: true, cheapest: longLayover, itineraries: [longLayover, shortConnection], raw: { supplier: 'payload' } }, 5),
  item('LIS#YYZ#2027-01-19', { ok: true, cheapest: shortConnection, itineraries: [shortConnection] }, 30),
  item('BAD#ROW', 'not json', 1)
];
const replayOpts = { asOf: AS_OF, variants: [[240, 1], [720, 2]], maxAgeHours: 168, allowStale: false, table: 'globevoy-fare-map', region: 'us-east-2' };

test('layover replay: the report is aggregates only and passes its allow-list', () => {
  const report = layover.buildReport(items, replayOpts);
  assert.doesNotMatch(JSON.stringify(report), SECRETISH);
  assert.doesNotThrow(() => guard.assertAllowed(report, layover.REPORT_ALLOW));
  for (const p of leafPaths(report)) assert.doesNotMatch(p, /segments|itiner|cheapest\.|booking|url/i, p);
  assert.equal(report.usableLegs, 2);
});

test('layover replay: a cache older than the maximum age is refused, or flagged with --allow-stale', () => {
  const old = items.map(i => ({ ...i, savedAt: { N: String(Date.parse(at(400))) } }));
  assert.throws(() => layover.buildReport(old, replayOpts), /older than 168 h/);
  const flagged = layover.buildReport(old, { ...replayOpts, allowStale: true });
  assert.equal(flagged.freshness.stale, true);
  const fresh = layover.buildReport(items, replayOpts);
  assert.equal(fresh.freshness.stale, false);
  assert.equal(fresh.freshness.newestObservedAt, at(1));
  assert.equal(fresh.freshness.oldestObservedAt, at(30));
});

test('layover replay: reruns are identical regardless of row order, with input hash and parameters recorded', () => {
  const a = layover.buildReport(items, replayOpts);
  const b = layover.buildReport([...items].reverse(), replayOpts);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(a.generatedAt, AS_OF);
  assert.match(a.reproducibility.inputs.cacheRows.sha256, /^[0-9a-f]{64}$/);
  assert.equal(a.reproducibility.inputs.cacheRows.count, 3);
  assert.deepEqual(a.reproducibility.parameters.variants, ['240:1', '720:2']);
  assert.equal(a.reproducibility.parameters.maxAgeHours, 168);
  const changed = layover.buildReport([...items, item('X#Y#2027-01-19', { ok: true, cheapest: shortConnection, itineraries: [shortConnection] }, 2)], replayOpts);
  assert.notEqual(changed.reproducibility.inputs.cacheRows.sha256, a.reproducibility.inputs.cacheRows.sha256);
});
