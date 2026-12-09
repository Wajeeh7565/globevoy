'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');
const { makePlan, checkedManifest, UNIT } = require('./schedule-plan.cjs');
const fids = require('../../backend/services/providers/schedules/aerodatabox/aerodatabox-fids');
const collector = require('../../backend/services/domain/schedules/schedule-collector');
const normalizer = require('../../backend/services/domain/schedules/schedule-normalize');
const intelligence = require('../../backend/services/domain/schedules/schedule-intelligence');
const { _internal: disk } = require('../schedules/collect-schedules.cjs');

const DAY = 86_400_000;
const ROOT = path.resolve(__dirname, '../../.cache/gv-global-expansion-02');
const codec = new Map([...checkedManifest().values()].map(a => [a.iata, a]));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => disk.writeAtomic(file, JSON.stringify(value));
const covered = statuses => statuses === 'ok' || statuses === 'empty';
const datePart = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value)) ? value.slice(0, 10) : null;
const amounts = (a, b) => Number.isSafeInteger(a) && a >= b;
const on = (env, key) => String(env[key] || '').toLowerCase() === 'on';

function channel(account, env) {
  const rapidHost = new URL(fids.DEFAULT_BASE_URL).hostname;
  if (account.channel === 'rapidapi' && account.windowHours === 12 && env.ADB_API_KEY?.trim()) {
    const base = fids.DEFAULT_BASE_URL;
    return { base, adapter: fids, headers: { 'X-RapidAPI-Key': env.ADB_API_KEY.trim(), 'X-RapidAPI-Host': rapidHost } };
  }
  if (account.channel === 'api.market' && [12, 24].includes(account.windowHours)) {
    const adapter = fids.apiMarketAdapter(new Map([...codec.values()].map(a => [a.iata, a.icao])));
    return { base: fids.API_MARKET_BASE_URL, adapter, headers: adapter.headers(env.ADB_API_MARKET_KEY) };
  }
  throw new Error('Approved channel credentials or supported window size unavailable');
}

function validateApproval(plan, approval, now) {
  const account = approval?.account;
  const scope = approval?.mode;
  const days = [...plan.pilotWindows, ...(scope === 'pilot-and-full' ? plan.fullWindows : [])].map(w => w.localDate).sort();
  const validFrom = datePart(account?.minLocalDate), validUntil = datePart(account?.maxLocalDate);
  const checkedAt = Date.parse(account?.checkedAt);
  const cycleEnd = Date.parse(account?.cycleEndsAt);
  const needsFull = scope === 'pilot-and-full';
  const requestCeiling = needsFull ? plan.summary.maxRequests : plan.summary.pilotFidsRequests + 2 + plan.pilotWindows.length;
  const unitCeiling = needsFull ? plan.summary.maxUnits : plan.summary.pilotFidsUnits + plan.pilotWindows.length * UNIT.fids;
  const expectedRequests = needsFull ? plan.summary.expectedRequests : plan.summary.pilotFidsRequests + 2;
  const expectedUnits = needsFull ? plan.summary.expectedUnits : plan.summary.pilotFidsUnits;
  const requests = approval?.caps?.maxRequests ?? requestCeiling;
  const units = approval?.caps?.maxUnits ?? unitCeiling;
  if (approval?.schema !== 'gv-schedule-approval-v1' || approval.planHash !== plan.hash || !['pilot','pilot-and-full'].includes(scope) ||
      typeof approval.approvedBy !== 'string' || !approval.approvedBy.trim() ||
      !account || typeof account.entitlementReference !== 'string' || !account.entitlementReference.trim() ||
      !(checkedAt <= now && checkedAt >= now - DAY && cycleEnd > now) ||
      account.windowHours !== plan.summary.windowHours || account.planUnits !== plan.summary.units ||
      ![5000, 15000].includes(account.planUnits) || account.windowHours === 24 && account.channel !== 'api.market' ||
      !Number.isFinite(account.monthlyUsd) || account.monthlyUsd < 0 || account.monthlyUsd > 15 ||
      account.fidsUnits !== UNIT.fids || account.feedUnits !== UNIT.feedStatus ||
      (needsFull && plan.routeJobs.length && (account.routeStatsUnits !== UNIT.routes || account.routeStatsAvailable !== true)) ||
      !amounts(units, expectedUnits) || units > unitCeiling || !amounts(requests, expectedRequests) || requests > requestCeiling ||
      account.overageDisabled !== true || !amounts(account.remainingUnits, units) || !amounts(account.remainingHttp, requests) ||
      !amounts(account.minIntervalMs, plan.summary.minRequestSpacingMs) ||
      !validFrom || !validUntil || days[0] < validFrom || days.at(-1) > validUntil ||
      approval.rights?.internalRaw !== true || approval.rights?.internalDerived !== true ||
      !Number.isSafeInteger(approval.rights?.rawDays) || approval.rights.rawDays < 1 || approval.rights.rawDays > 7) {
    throw new Error('Approval, actual account entitlement, date coverage, retention or budget check failed');
  }
  if (needsFull && plan.routeJobs.length && plan.routeJobs[0].routeDate >= new Date(now).toISOString().slice(0, 10)) {
    throw new Error('Route-statistics lookback date must precede collection day');
  }
  return { requests, units, cycleEnd };
}

function metadataUrl(base, key) {
  const url = base + '/health/services/feeds/FlightSchedules';
  return key === 'feedAirports' ? url + '/airports' : url;
}

async function collectCampaign(plan, approval, { env = process.env, fetch = globalThis.fetch, now = Date.now, root = ROOT, limiter: providedLimiter } = {}) {
  if (!on(env, 'SCHEDULE_COLLECT') || on(env, 'SCHEDULE_COLLECT_KILL')) throw new Error('Collection is disabled');
  const budget = validateApproval(plan, approval, now());
  const auth = channel(approval.account, env);
  const host = new URL(auth.base).hostname;
  const commitment = path.join(root, plan.hash);
  const release = disk.acquireLock(path.join(root, 'collector.lock'), { now: now() });
  try {
    const ledger = collector.createLedger(disk.fileStore(path.join(commitment, 'ledger.json')));
    const totals = ledger.campaignTotals;
    const caps = { maxRequests: budget.requests, maxUnits: budget.units, maxUsd: 0 };
    const limiter = providedLimiter || collector.createRateLimiter({ now, minIntervalMs: approval.account.minIntervalMs });
    const gate = () => on(env, 'SCHEDULE_COLLECT_KILL') || !on(env, 'SCHEDULE_COLLECT') ? 'kill-switch' :
      now() >= budget.cycleEnd ? 'billing-cycle-ended' : null;
    const endpointStore = path.join(commitment, 'metadata.json');
    const meta = fs.existsSync(endpointStore) ? read(endpointStore) : {};
    const captureDir = path.join(commitment, 'captures');
    fs.mkdirSync(captureDir, { recursive: true });
    const receiptFile = path.join(commitment, 'approval.json');
    if (fs.existsSync(receiptFile)) {
      const saved = read(receiptFile);
      if (saved.channel !== approval.account.channel || saved.cycleEndsAt !== approval.account.cycleEndsAt ||
          saved.entitlementReference !== approval.account.entitlementReference) throw new Error('Existing campaign is bound to a different account or cycle');
    } else {
      write(receiptFile, { channel: approval.account.channel, cycleEndsAt: approval.account.cycleEndsAt, entitlementReference: approval.account.entitlementReference });
    }
    if (Object.values(ledger.state.windows).some(w => w.status === 'reserved')) throw new Error('An earlier request has an unsettled reservation. Reconcile it against the provider account before resuming.');
    disk.purgeExpired(captureDir, now());

    async function readOnce(key, url, units, select) {
      if (meta[key]) return meta[key];
      if (ledger.window(key)) throw new Error('Metadata requires operator reconciliation: ' + key);
      if (!collector.keyDestinationAllowed(url, [host])) throw new Error('Unexpected metadata host');
      await limiter();
      const reason = gate() || collector._internal.capCheck(totals(), { units, usd: 0 }, caps);
      if (reason) throw new Error(reason);
      ledger.count(now(), { units, usd: 0 });
      ledger.mark(key, { attempts: 1, status: 'reserved' });
      ledger.save();
      try {
        const response = await fetch(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json', ...auth.headers }, signal: AbortSignal.timeout(30000) });
        if (response.status !== 200 && response.status !== 204) throw new Error('http-' + response.status);
        const row = select(response.status === 204 ? null : await response.json());
        meta[key] = row;
        write(endpointStore, meta);
        ledger.mark(key, { status: 'ok' });
        ledger.save();
        return row;
      } catch (error) {
        ledger.mark(key, { status: 'failed' });
        ledger.save();
        throw new Error('Metadata or route-statistics request failed for ' + key, { cause: error });
      }
    }

    const health = await readOnce('feedStatus', metadataUrl(auth.base, 'feedStatus'), UNIT.feedStatus, body => {
      if (body?.service !== 'FlightSchedules' || !['OK', 'OKPartial'].includes(body?.status)) throw new Error('Schedule feed unavailable');
      return { status: body.status, from: datePart(body.minAvailableLocalDate), through: datePart(body.maxAvailableLocalDate) };
    });
    const supported = new Set(await readOnce('feedAirports', metadataUrl(auth.base, 'feedAirports'), UNIT.feedAirports, body => {
      if (!Array.isArray(body?.items) || !body.items.length || !body.items.every(icao => /^[A-Z]{4}$/.test(icao))) throw new Error('Missing schedule-airport evidence');
      return [...new Set(body.items)];
    }));
    const dated = w => (!health.from || w.localDate >= health.from) && (!health.through || w.localDate <= health.through);
    const supportedWindow = w => dated(w) && supported.has(codec.get(w.airport).icao);
    if (!plan.pilotWindows.every(supportedWindow)) return { decision: 'pilot-preflight-coverage-hold', totals: totals(), health };
    const all = [...plan.pilotWindows, ...(approval.mode === 'pilot-and-full' ? plan.fullWindows : [])];
    if (!all.every(dated)) return { decision: 'feed-date-coverage-hold', totals: totals(), health };

    const collect = windows => collector.collect({ windows, adapter: auth.adapter, baseUrl: auth.base, keyHeaders: auth.headers,
      allowedHosts: [host], fetch, env, now, ledger, approved: true, use: { units: UNIT.fids, usd: 0 },
      campaignCaps: caps, concurrency: plan.summary.maxConcurrent, maxRetries: 1, cumulativeRetries: true,
      limiter, checkSend: gate,
      async saveCapture({ window, response, fetchedAt }) {
        const retainUntil = new Date(Date.parse(fetchedAt) + approval.rights.rawDays * DAY).toISOString();
        write(path.join(captureDir, window.key.replace('|', '_').replace(':', '') + '.json'),
          { meta: { window, fetchedAt, retainUntil }, response });
      }
    });
    const pilot = await collect(plan.pilotWindows);
    const pilotValidation = validatePilot(plan, ledger, captureDir, now());
    if (!pilotValidation.ok || approval.mode === 'pilot') return {
      decision: pilotValidation.ok ? 'pilot-validated' : 'pilot-validation-hold', totals: totals(), pilot, pilotValidation
    };
    const full = await collect(plan.fullWindows.filter(supportedWindow));
    // Route history is a separate advisory evidence class, with no timing, fare or month inference.
    if (!full.stoppedBy && !full.unresolvedReservations.length) {
      for (const job of plan.routeJobs.filter(j => supported.has(j.icao))) {
        const key = ['route', job.icao, job.routeDate].join('|');
        const url = auth.base + '/airports/icao/' + job.icao + '/stats/routes/daily/' + job.routeDate;
        await readOnce(key, url, UNIT.routes, body => historicalRoutes(body, job, supported));
      }
    }
    const completeWindows = all.filter(w => covered(ledger.window(w.key)?.status));
    return { decision: full.stoppedBy || full.unresolvedReservations.length ? 'collection-held' :
      completeWindows.length < all.length ? 'collection-ended-with-gaps' : 'collection-ended',
    totals: totals(), pilotValidation, full, coverage: collector.coverage(all, ledger),
    supportedAirports: new Set(all.filter(supportedWindow).map(w => w.airport)).size };
  } finally { release(); }
}

function historicalRoutes(body, job, supported) {
  if (body && !Array.isArray(body.routes)) throw new Error('Unexpected route-statistics response');
  const destinations = new Set();
  for (const row of body?.routes || []) {
    const target = row.destination?.icao;
    if (target && target !== job.icao && supported.has(target)) destinations.add(target);
  }
  return { ...job, destinations: [...destinations].sort(), evidence: 'historical-route-discovery', impliesLowPrice: false };
}

function captureFor(dir, w, now) {
  const file = path.join(dir, w.key.replace('|', '_').replace(':', '') + '.json');
  if (!fs.existsSync(file)) return null;
  const data = read(file);
  return !disk.captureExpired(data.meta, now) && data.meta.window.key === w.key ? data : null;
}

function departures(w, raw) {
  return fids.movementsFromResponse(raw, { airport: w.airport, airportTimeZone: w.timeZone })
    .filter(row => row.observedSide === 'departure')
    .filter(row => {
      const dep = Date.parse(String(row.departure.scheduledUtc || '').replace(' ', 'T'));
      return dep >= Date.parse(w.windowStartUtc) && dep < Date.parse(w.windowEndUtc);
    }).map(row => {
      const target = codec.get(row.to.iata);
      return target ? { ...row, from: { ...row.from, timeZone: w.timeZone },
        to: { ...row.to, timeZone: target.timeZone } } : null;
    }).filter(Boolean);
}

function validatePilot(plan, ledger, captureDir, now) {
  const scope = collector.coverage(plan.pilotWindows, ledger);
  const counts = new Map(plan.pilotWindows.map(w => [w.airport, 0]));
  let capturedBytes = 0;
  let captures = 0;
  for (const w of plan.pilotWindows) {
    const item = captureFor(captureDir, w, now);
    if (!item) continue;
    captures++;
    capturedBytes += Buffer.byteLength(JSON.stringify(item));
    counts.set(w.airport, counts.get(w.airport) + normalizer.buildDataset(departures(w, item.response)).operations.length);
  }
  const ok = scope.complete === scope.airportDays && counts.size === 6 && [...counts.values()].every(n => n > 0);
  return { ok, ...scope, captures, capturedBytes, normalizedDepartures: Object.fromEntries(counts) };
}

function deriveCampaign(plan, { root = ROOT, now = Date.now(), stage1 = null } = {}) {
  const commitment = path.join(root, plan.hash);
  const dir = path.join(commitment, 'captures');
  const ledger = collector.createLedger(disk.fileStore(path.join(commitment, 'ledger.json')));
  const byAirport = new Map();
  for (const w of [...plan.pilotWindows, ...plan.fullWindows]) {
    if (!byAirport.has(w.airport)) byAirport.set(w.airport, []);
    byAirport.get(w.airport).push(w);
  }
  const derivedAt = new Date(now).toISOString();
  const combined = intelligence.deriveRouteStats({ operations: [], windows: [], derivedAt });
  for (const airportWindows of byAirport.values()) {
    const movements = [], byDate = new Map(), fetched = [];
    for (const w of airportWindows) {
      const group = byDate.get(w.localDate) || { airport: w.airport, localDate: w.localDate, complete: true };
      const item = captureFor(dir, w, now);
      const checkpoint = ledger.window(w.key);
      const explicitEmpty = checkpoint?.status === 'empty' && checkpoint.records === 0 && !item &&
        now - Date.parse(checkpoint.fetchedAt) < DAY;
      group.complete &&= (Boolean(item) && covered(checkpoint?.status)) || explicitEmpty;
      if (item) {
        const outOfWindow = collector.outsideWindow(item.response, w);
        group.complete &&= outOfWindow === 0;
        movements.push(...departures(w, item.response));
      }
      if (checkpoint?.fetchedAt) fetched.push(checkpoint.fetchedAt);
      byDate.set(w.localDate, group);
    }
    const days = [...byDate.keys()].sort();
    const ds = intelligence.deriveRouteStats({
      operations: normalizer.buildDataset(movements).operations,
      windows: [...byDate.values()].map(w => ({ ...w, status: w.complete ? 'ok' : 'partial' })),
      provenance: { provider: 'aerodatabox', collectedFrom: days[0], collectedTo: days.at(-1), observedAt: fetched.sort().at(-1) },
      derivedAt
    });
    combined.coverage.push(...ds.coverage);
    combined.routes.push(...ds.routes);
  }
  if (stage1) {
    const carried = intelligence.migrateDerivedDatasetToV2(stage1, { now, migratedAt: derivedAt });
    if (!carried.ok) throw new Error('Stage 1 derived dataset failed validation');
    mergeDisjointPeriods(combined, carried.dataset);
  }
  const candidateExpiry = [combined.expiresAt, stage1?.expiresAt, ...combined.routes.map(row => row.expiresAt)].filter(Boolean).sort()[0];
  combined.expiresAt = candidateExpiry;
  const report = intelligence.validateDerivedDataset(combined, { now, requireSchemaVersion: true, requirePeriodStats: true });
  if (!report.ok) throw new Error('Derived release failed V56 validation: ' + report.errors.slice(0, 5).join(', '));
  return combined;
}

// Choose one complete source per physical airport and month. Never add overlapping observations.
function mergeDisjointPeriods(target, carried) {
  const combinedByAirport = new Map();
  for (const [source, dataset] of [['current', target], ['stage1', carried]]) {
    for (const record of dataset.coverage) {
      const dates = new Map();
      for (const day of record.days) {
        const month = day.slice(0, 7);
        if (!dates.has(month)) dates.set(month, []);
        dates.get(month).push(day);
      }
      const months = combinedByAirport.get(record.airport) || new Map();
      for (const [month, days] of dates) {
        if (!months.has(month) || months.get(month).days.length < days.length) months.set(month, { source, days });
      }
      combinedByAirport.set(record.airport, months);
    }
  }
  target.coverage = [...combinedByAirport].map(([airport, months]) => {
    const days = [...months.values()].flatMap(period => period.days).sort();
    return { airport, days, fullWeek: Boolean(intelligence.frequencyRun(days)) };
  });
  const coverage = new Map(target.coverage.map(row => [row.airport, row]));
  const routePeriods = new Map();
  for (const [source, dataset] of [['current', target], ['stage1', carried]]) {
    for (const route of dataset.routes) {
      const key = route.from + '>' + route.to;
      const selected = combinedByAirport.get(route.from);
      for (const month of route.months) {
        if (selected.get(month.month)?.source !== source) continue;
        if (!routePeriods.has(key)) routePeriods.set(key, []);
        routePeriods.get(key).push({ route, month, metrics: route.monthStats[month.month] });
      }
    }
  }
  target.routes = [...routePeriods.values()].map(periods => {
    periods.sort((a, b) => a.month.month.localeCompare(b.month.month));
    const { route, month, metrics } = periods.at(-1);
    const from = coverage.get(route.from);
    return {
      ...route, ...metrics, coveredDays: from.days.length, fullWeekCovered: from.fullWeek,
      daysWithService: metrics.fullWeekCovered ? Math.min(7, month.daysWithService) : null,
      weeks: [], months: periods.map(period => period.month),
      monthStats: Object.fromEntries(periods.map(period => [period.month.month, period.metrics]))
    };
  });
}

function reusableAirportMonths(dataset) {
  if (!dataset) return [];
  return dataset.coverage.flatMap(row => {
    const months = new Set(row.days.map(day => day.slice(0, 7)));
    return [...months].filter(month => intelligence.frequencyRun(row.days.filter(day => day.startsWith(month))))
      .map(month => row.airport + '|' + month);
  });
}

function approvedStage1(stage1File, approval) {
  if (!stage1File) return null;
  if (!approval?.rights?.stage1DerivedSha256 || approval.rights.internalDerived !== true) throw new Error('Stage 1 reuse requires explicit rights and source pin');
  const bytes = fs.readFileSync(stage1File);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== approval.rights.stage1DerivedSha256) throw new Error('Stage 1 hash mismatch');
  return JSON.parse(bytes);
}

async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: {
    units: { type: 'string', default: '5000' }, start: { type: 'string', default: '2027-01' },
    months: { type: 'string', default: '6' }, rotation: { type: 'string', default: '0' },
    'route-date': { type: 'string' }, 'window-hours': { type: 'string', default: '12' },
    run: { type: 'boolean' }, purge: { type: 'boolean' }, derive: { type: 'boolean' }, approval: { type: 'string' }, stage1: { type: 'string' }
  }});
  if ([values.run, values.derive, values.purge].filter(Boolean).length > 1) throw new Error('Select one maintenance or collection action');
  const approval = values.approval ? read(values.approval) : null;
  const stage1 = approvedStage1(values.stage1, approval);
  if (stage1 && !intelligence.validateDerivedDataset(stage1, { requirePeriodStats: true }).ok) throw new Error('Stage 1 derived dataset failed validation');
  const plan = makePlan({ units: Number(values.units), start: values.start, count: Number(values.months),
    rotation: Number(values.rotation), routeDate: values['route-date'], windowHours: Number(values['window-hours']), reuseAirportMonths: reusableAirportMonths(stage1) });
  let output = { ...plan.summary, planHash: plan.hash, dryRun: true };
  if (values.purge) {
    const release = disk.acquireLock(path.join(ROOT, 'collector.lock'));
    try {
      output = { expiredCapturesPurged: fs.readdirSync(ROOT, { withFileTypes: true })
        .filter(dir => dir.isDirectory() && /^[a-f0-9]{64}$/.test(dir.name))
        .reduce((n, dir) => n + disk.purgeExpired(path.join(ROOT, dir.name, 'captures'), Date.now()), 0) };
    } finally { release(); }
  }
  if (values.run) output = await collectCampaign(plan, approval);
  if (values.derive) {
    if (approval?.rights?.internalDerived !== true || approval.planHash !== plan.hash) throw new Error('Matching derived data rights are required');
    const ds = deriveCampaign(plan, { stage1 });
    const file = path.join(ROOT, plan.hash, 'route-stats-v2.json');
    write(file, ds);
    output = { file, routes: ds.routes.length, coveredAirports: ds.coverage.length, expiresAt: ds.expiresAt };
  }
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

if (require.main === module) main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
module.exports = { main, validateApproval, collectCampaign, deriveCampaign, historicalRoutes, reusableAirportMonths };
