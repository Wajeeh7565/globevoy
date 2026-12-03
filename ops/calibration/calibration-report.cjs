#!/usr/bin/env node
'use strict';
// GV-REC-V2-011: calibration report, planning price vs live price, per source (read-only).
//   node ops/calibration/calibration-report.cjs --file observations.jsonl          (one observation per line)
//   FARE_MAP_TABLE=<table> node ops/calibration/calibration-report.cjs --days 14     (flight price memory, Query only)
// Observations: { source, route, bucket, planUsd, liveUsd, at }. Output: a summary on stdout and the full report in
// .cache/calibration/report-<date>.json. No prices are sent anywhere; nothing is written to AWS.
const fs = require('node:fs'), path = require('node:path');
const { fitCalibration } = require('../../backend/services/domain/calibration/price-calibration');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };

(async () => {
  const file = arg('--file');
  const rows = file ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
    : await require('../../backend/services/domain/live-fares/flight-price-memory').readObservations({ env: process.env }, Number(arg('--days', 14)));
  const model = fitCalibration(rows, { minN: Number(arg('--min', 20)) });
  const report = { generatedAt: new Date().toISOString(), observations: rows.length, refused: model.refused, sources: model.report() };
  for (const s of report.sources)
    console.log(`${s.source.padEnd(22)} n=${String(s.observations).padStart(4)}  live/plan ${s.ratio}  80% ${s.interval80.join('-')}  ${s.calibrated ? 'calibrated' : 'too few to calibrate'}`);
  const out = path.join('.cache', 'calibration', `report-${report.generatedAt.slice(0, 10)}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  console.log('report:', out);
})().catch(e => { console.error(e.message); process.exit(1); });
