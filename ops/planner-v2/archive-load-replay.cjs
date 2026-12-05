'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { readFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { runV2 } = require('../../backend/services/domain/planner-v2/v2-optimizer');
const { createHash } = require('node:crypto');
const dayMs = 86400000;
const samples = [
  { name: 'jan-mid-budget', month: '2027-01', budget: 2500, themes: 'history,culture', datePass: true },
  { name: 'jan-high-budget', month: '2027-01', budget: 4000, themes: 'history,culture', datePass: true },
  { name: 'feb-high-budget', month: '2027-02', budget: 4000, themes: 'nature,food', datePass: true },
  { name: 'feb-monthly-only', month: '2027-02', budget: 4000, themes: 'nature,food', datePass: false },
  { name: 'two-adults-rolling', adults: 2, budget: 4000, themes: 'nature,culture', datePass: true },
  { name: 'fixed-dates', departureDate: '2027-01-14', returnDate: '2027-01-20', budget: 2200, datePass: false },
];

async function child(file, name, mode) {
  globalThis.fetch = () => { throw new Error('Offline benchmark'); };
  const body = readFileSync(file);
  const snapshot = JSON.parse(gunzipSync(body));
  const now = Date.parse(snapshot.takenAt);
  assert.ok(Number.isFinite(now));
  const fresh = r => Date.parse(r.observedAt) >= now - 3 * dayMs && Date.parse(r.observedAt) <= now;
  const s = samples.find(s => s.name === name);
  const at = (o, m) => o + '|' + m;
  const routeRows = new Map();
  const readRoutes = (o, m) => {
    const key = at(o, m);
    if (!routeRows.has(key)) routeRows.set(key, (snapshot.partitions[key] || []).filter(fresh));
    return routeRows.get(key);
  };
  const dateRows = new Map();
  for (const r of Object.values(snapshot.dates || {}).flat()) if (fresh(r)) {
    const key = at(r.origin, r.month);
    if (!dateRows.has(key)) dateRows.set(key, []);
    dateRows.get(key).push(r);
  }
  const env = { PLANNER_V2: 'on', PLANNER_V2_DEADLINE_MS: '2500', PLANNER_V2_FLIGHT_CALIBRATION: 'travelpayouts-cached:1.89:0.35',
    PLANNER_V2_HOTEL_PREFETCH: 'on', ...(mode === 'off' ? {} : {
      PLANNER_V2_BALANCED_ARCHIVE_SHADOW: mode === 'shadow' ? 'on' : 'off',
      PLANNER_V2_BALANCED_ARCHIVE_TEAM: mode === 'team' ? 'on' : 'off',
    }) };
  const options = { now, env, plannerV2Team: 'offline-verified-team', readRoutes,
    ...(s.datePass ? { readDatePass: (o, m) => dateRows.get(at(o, m)) || [] } : {}) };
  const query = { origin: 'Toronto (YYZ)', adults: 1, currency: 'CAD', ...s };
  const warm = await runV2(query, options);
  assert.ok(warm.ok);
  global.gc?.();
  const initial = process.memoryUsage(), before = process.resourceUsage();
  const cpu = process.threadCpuUsage(), time = performance.now();
  const result = await runV2(query, options);
  const wallMs = performance.now() - time;
  const consumed = process.threadCpuUsage(cpu);
  const end = process.memoryUsage(), usage = process.resourceUsage();
  assert.ok(result.ok);
  assert.ok(result.order.length <= 8 && result.verification.sends <= 20);
  assert.ok(result.order.every(t => t.planningUsd <= result.limitUsd && t.pWithinLimit >= 0.8));
  global.gc?.();
  console.log(JSON.stringify({ mode, case: name, wallMs, cpuMs: (consumed.user + consumed.system) / 1000, timings: result.timings,
    memory: { rssKiB: usage.maxRSS, priorMaxRssKiB: before.maxRSS, heapDeltaKiB: (end.heapUsed - initial.heapUsed) / 1024,
      retainedHeapDeltaKiB: (process.memoryUsage().heapUsed - initial.heapUsed) / 1024 },
    planned: result.order.map(t => [t.cities, t.start, t.planningUsd]), sends: result.verification.sends,
    shapes: result.shapes, scope: result.scope, archive: result.archive ?? null, reads: result.reads,
    snapshot: createHash('sha256').update(body).digest('hex'), cutoff: snapshot.takenAt }));
}

async function main() {
  const [, , file, name, mode] = process.argv;
  if (!file) throw new Error('Usage: archive-load-replay.cjs <authorized historical gzip>');
  if (name) return child(file, name, mode);
  const repetitions = Number(process.env.V50_REPETITIONS ?? 3);
  const contention = Number(process.env.V50_WORKERS ?? 1);
  assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 10);
  assert.ok([1, 2].includes(contention));
  const modes = ['off', 'shadow', 'team'], rows = [], runChild = promisify(execFile);
  const jobs = samples.flatMap(s => Array.from({ length: repetitions }, (_, i) => modes.map((_, j) =>
    ({ name: s.name, arm: modes[(i + j) % modes.length], repetition: i + 1 }))).flat());
  async function worker() {
    for (let next; (next = jobs.shift());) {
      const { stdout } = await runChild(process.execPath, ['--expose-gc', __filename, file, next.name, next.arm], { timeout: 30000 });
      rows.push({ ...JSON.parse(stdout), repetition: next.repetition });
    }
  }
  await Promise.all(Array.from({ length: contention }, worker));
  console.log(JSON.stringify({ contention, repetitions,
    note: 'Each sample uses an isolated Node process and one warm-up. Filtering the immutable fare fixture is cached after first read. maxRSS includes the fixture and warm-up. No provider I/O.', rows }, null, 2));
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
