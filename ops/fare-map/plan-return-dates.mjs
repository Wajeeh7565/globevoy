#!/usr/bin/env node
// GV-REC-RELIABILITY-006: which Ignav calendar months would add a flight home our free stored dates do not have?
// Plan only. Reads a local snapshot (ops/fare-map/add-onward-dates.mjs) and writes event files for
// ops/ignav/run-calendar-events.cjs. It makes no provider, AWS or network call; collecting needs the owner's approval.
//
//   node ops/fare-map/plan-return-dates.mjs --snapshot <snapshot.json.gz> [--budget-cad 2500] [--fx 0.7347]
//     [--months 2027-01,2027-02,2027-03] [--max 400] [--out .cache/return-dates-plan]
//
// A job is one directed airport pair and month. A city is included when a stored fare out exists for that month, the
// trip would still fit the protected budget at live-like prices (fare out x 1.5 home, both x 1.5 live, shortest stay),
// and no daily date home is stored for that month or the next.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const optimizer = require('../../backend/services/domain/fare-map/fare-map-optimizer')._internal, graph = require('../../backend/services/domain/routing/global-route-graph');

export function gaps(snapshot, { budgetUsd, months, homes = { YTO: 'YYZ', YVR: 'YVR', YUL: 'YUL' } }) {
  const rows = new Map(optimizer.rows().filter(optimizer.eligible).map(r => [optimizer.code(r), r]));
  const stored = new Set([...Object.keys(snapshot.packedDates || {}), ...Object.keys(snapshot.dates || {}).filter(k => snapshot.dates[k]?.length)]);
  const next = m => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };
  const spend = budgetUsd * 0.9, out = [];
  for (const [home, airport] of Object.entries(homes)) for (const month of months) {
    const cheapest = new Map();
    for (const f of snapshot.partitions[home + '|' + month] || []) if (f.priceUsd > 0 && f.priceUsd < (cheapest.get(f.destination) ?? Infinity)) cheapest.set(f.destination, f.priceUsd);
    for (const [city, price] of cheapest) {
      const row = rows.get(city), u = row?.unifiedRegistry; if (!row || city === home) continue;
      const nights = Math.max(2, Number(u.destination?.minimumRecommendedNights) || 2) + 1;
      const use = (1.5 * 2.5 * price + 1.1 * nights * graph._internal.nightlyUsd(row)) / spend;
      if (use > 1.1 || [month, next(month)].some(m => [home, airport].some(h => stored.has(`${city}>${h}|${m}`)))) continue;
      out.push({ home, from: u.origin?.preferredAirportCode || row.primaryAirportCode || city, to: airport, month, cityId: u.cityId, use: +use.toFixed(2) });
    }
  }
  return out.sort((a, b) => a.use - b.use || a.cityId.localeCompare(b.cityId) || a.month.localeCompare(b.month));
}
export function events(jobs, size = 14) {
  const list = [];
  for (const home of [...new Set(jobs.map(j => j.home))]) {
    const mine = jobs.filter(j => j.home === home);
    for (let i = 0; i < mine.length; i += size) { const part = mine.slice(i, i + size); list.push({ globevoyJob: 'ignav-calendar', origin: part[0].to, storeOrigin: home, runId: `rel006-home-${home}-${1 + i / size}`, maxRequests: part.length, jobs: part.map(({ from, to, month }) => ({ from, to, month, kind: 'return' })) }); }
  }
  return list;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const file = arg('--snapshot'); if (!file) { console.error('--snapshot is required'); process.exit(2); }
  const snapshot = JSON.parse(zlib.gunzipSync(fs.readFileSync(file))), max = Number(arg('--max', 400));
  const all = gaps(snapshot, { budgetUsd: Number(arg('--budget-cad', 2500)) * Number(arg('--fx', 0.7347)), months: arg('--months', '2027-01,2027-02,2027-03').split(',') });
  const jobs = all.slice(0, max), list = events(jobs), out = arg('--out', '.cache/return-dates-plan');
  fs.mkdirSync(out, { recursive: true });
  for (const e of list) fs.writeFileSync(path.join(out, e.runId + '.json'), JSON.stringify(e, null, 1));
  const by = Object.fromEntries([...new Set(all.map(j => j.home))].map(h => [h, { gaps: all.filter(j => j.home === h).length, planned: jobs.filter(j => j.home === h).length, cities: new Set(jobs.filter(j => j.home === h).map(j => j.cityId)).size }]));
  console.log(JSON.stringify({ dryRun: true, gaps: all.length, requests: jobs.length, estimatedUsdAt0_002: +(jobs.length * 0.002).toFixed(2), events: list.length, by, out }, null, 1));
}
