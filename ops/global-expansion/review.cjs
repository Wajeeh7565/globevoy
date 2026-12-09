'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { migrateDerivedDatasetToV2 } = require('../../backend/services/domain/schedules/schedule-intelligence');

const DAY_MS = 86_400_000;
const C2_AIRPORT_ROLE_CORRECTIONS = new Map([['gvdi-uz-khiva', ['UGC', 'localAirports', 'surfaceGateways']],
  ['gvdi-co-salento', ['PEI', 'localAirports', 'surfaceGateways']], ['gvdi-gl-nuuk', ['GOH', 'surfaceGateways', 'localAirports']]]);
const PHYSICAL_IATA = /^[A-Z]{3}$/;
const ICAO = /^[A-Z]{4}$/;
const HOUR_MS = 3_600_000;
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const normalizedName = name => String(name).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const nameKey = row => row.countryCode + '/' + normalizedName(row.displayName);

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function expectedAirportRoles(reference) {
  const airport = reference.airport;
  const roles = {
    localAirports: airport.local_airports.map(entry => entry.iata),
    alternativeAirports: airport.alternative_physical_airports.map(entry => entry.iata),
    surfaceGateways: airport.ground_transfer_airports.map(entry => entry.iata)
  };
  const correction = C2_AIRPORT_ROLE_CORRECTIONS.get(reference.destination_id);
  if (correction) {
    const [code, from, to] = correction;
    roles[from] = roles[from].filter(candidate => candidate !== code);
    roles[to].push(code);
  }
  return roles;
}

function reviewRegistry({ registryBytes, masterBytes, release }) {
  requireCondition(release.schema === 'gv-registry-expansion-review-v1' && release.activationAllowed === false,
    'Unexpected or active expansion release');
  requireCondition(sha256(registryBytes) === release.registrySha256, 'Registry hash mismatch');
  requireCondition(sha256(masterBytes) === release.sourceMasterSha256, 'Frozen C2 hash mismatch');
  const registry = JSON.parse(registryBytes);
  const master = JSON.parse(masterBytes);
  requireCondition(registry.records.length === 1000, 'Expected the sealed 1,000-record base');
  requireCondition(master.destinations.length === 500, 'Expected 500 frozen destinations');
  const candidates = new Map(master.destinations.filter(row => !row.registry.existing_city_shape)
    .map(row => [row.destination_id, row]));
  requireCondition(candidates.size === 85 && release.entries.length === candidates.size, 'Expansion identities are incomplete');
  const ids = new Set(registry.records.map(row => row.cityId));
  const names = new Set(registry.records.map(nameKey));
  for (const entry of release.entries) {
    const reference = candidates.get(entry.cityId);
    requireCondition(reference && !ids.has(entry.cityId) && !names.has(nameKey(entry)),
      'Duplicate or unknown destination: ' + entry.cityId);
    requireCondition(entry.countryCode === reference.country_iso2 && entry.country === reference.country &&
      entry.displayName === reference.canonical_city_name && entry.latitude === reference.latitude &&
      entry.longitude === reference.longitude && entry.timeZone === reference.time_zone,
    'Identity drift: ' + entry.cityId);
    requireCondition(Number.isFinite(entry.latitude) && Math.abs(entry.latitude) <= 90 &&
      Number.isFinite(entry.longitude) && Math.abs(entry.longitude) <= 180, 'Invalid coordinates: ' + entry.cityId);
    requireCondition(entry.originEligible === false && entry.destinationEligible === false &&
      entry.bookable === false && entry.prototypeEnabled === false && entry.status === 'research-only',
    'Activation is forbidden in the review release: ' + entry.cityId);
    requireCondition(entry.c2Quarantine === (reference.registry.action === 'requires_manual_review'),
      'Frozen identity hold changed: ' + entry.cityId);
    requireCondition(entry.providerKeys && Object.keys(entry.providerKeys).length === 0,
      'Provider keys require a separate accepted registry release: ' + entry.cityId);
    requireCondition([entry.localAirports, entry.alternativeAirports, entry.surfaceGateways].every(list =>
      Array.isArray(list) && list.every(code => PHYSICAL_IATA.test(code)) && new Set(list).size === list.length),
    'Invalid typed airport list: ' + entry.cityId);
    requireCondition(!entry.surfaceGateways.some(code => entry.localAirports.includes(code)) &&
      (!entry.surfaceGateways.length || entry.requiresGatewayTransfer === true || entry.localAirports.length > 0),
    'Invalid local/gateway role: ' + entry.cityId);
    requireCondition(!reference.airport.historical_code_transitions.some(({ former }) =>
      [entry.localAirports, entry.alternativeAirports, entry.surfaceGateways].some(codes => codes.includes(former))),
    'Historical airport used as a live reference: ' + entry.cityId);
    requireCondition(Object.entries(expectedAirportRoles(reference)).every(([role, codes]) =>
      JSON.stringify([...codes].sort()) === JSON.stringify([...entry[role]].sort())),
    'Airport role lacks frozen or reviewed evidence: ' + entry.cityId);
    requireCondition(entry.minimumRecommendedNights === reference.stay_nights.minimum &&
      entry.maximumRecommendedNights === reference.stay_nights.maximum_useful &&
      Number.isInteger(entry.minimumRecommendedNights) && entry.minimumRecommendedNights > 0 &&
      entry.minimumRecommendedNights <= entry.maximumRecommendedNights, 'Invalid stay range: ' + entry.cityId);
    ids.add(entry.cityId);
    names.add(nameKey(entry));
  }

  // Entries stay beside the canonical base, outside the legacy airport-keyed runtime indexes.
  return {
    schema: 'gv-registry-migration-dry-run-v1',
    baseSha256: release.registrySha256,
    sourceMasterSha256: release.sourceMasterSha256,
    preservedExistingRecords: registry.records.length,
    proposedRegistryRecords: ids.size,
    runtimeEligibleAdditions: 0,
    inserts: release.entries
  };
}

const PLANS = [
  { plan: 'RapidAPI Pro', hours: 12, price: 8, units: 5_000, requests: 20_000, horizon: 180, rate: 2, bandwidth: 10_240 },
  { plan: 'RapidAPI Ultra', hours: 12, price: 40, units: 50_000, requests: 200_000, horizon: 210, rate: 4, bandwidth: 10_240 },
  { plan: 'RapidAPI Mega', hours: 24, price: 200, units: 500_000, requests: 7_166_666, horizon: 365, rate: 8, bandwidth: 10_240, unitOverage: 0.0004, requestOverage: 0.0003 },
  { plan: 'API.Market Ultra 2', hours: 24, price: 75, units: 150_000, horizon: 365, horizonAccountConfirmationRequired: true, rate: 4 },
  { plan: 'API.Market Mega', hours: 24, price: 187.50, units: 500_000, horizon: 365, horizonAccountConfirmationRequired: true, rate: 5, unitOverage: 0.00037 },
  { plan: 'Direct Starter', hours: 12, price: 19, units: 40_000, horizon: 180, rate: 5 },
  { plan: 'Direct Growth', hours: 24, price: 99, units: 400_000, horizon: 365, rate: 10 },
  { plan: 'Direct Scale', hours: 48, price: 499, units: 4_000_000, horizon: 365, rate: 20 }
];

function observationPeriods(firstMonth, monthCount, fullMonth) {
  requireCondition(/^\d{4}-(0[1-9]|1[0-2])$/.test(firstMonth) &&
    Number.isInteger(monthCount) && monthCount > 0 && monthCount <= 12, 'Invalid observation dates');
  const [year, month] = firstMonth.split('-').map(Number);
  return Array.from({ length: monthCount }, (_, i) => {
    const start = new Date(Date.UTC(year, month - 1 + i, 1));
    const end = new Date(Date.UTC(year, month + i, 1));
    const secondMonday = 8 + (8 - start.getUTCDay()) % 7;
    if (fullMonth) return { from: start.toISOString().slice(0, 10), until: end.toISOString().slice(0, 10), days: (end - start) / DAY_MS };
    start.setUTCDate(secondMonday);
    return { from: start.toISOString().slice(0, 10), until: new Date(+start + 7 * DAY_MS).toISOString().slice(0, 10), days: 7 };
  });
}

function countFidsWindows(airports, periods, hours) {
  const byZone = new Map();
  for (const { timeZone } of airports) {
    requireCondition(typeof timeZone === 'string' && timeZone.length > 0, 'Missing airport time zone');
    byZone.set(timeZone, (byZone.get(timeZone) ?? 0) + 1);
  }

  let total = 0;
  for (const [timeZone, airportCount] of byZone) {
    const formatter = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' });
    const offsetAt = instant => {
      const label = formatter.formatToParts(instant).find(part => part.type === 'timeZoneName').value;
      if (label === 'GMT') return 0;
      const [, sign, h, m] = /^GMT([+-])(\d\d):(\d\d)$/.exec(label);
      return (sign === '+' ? 1 : -1) * (+h * 60 + +m) * 60_000;
    };
    const utc = wall => {
      const before = offsetAt(wall - DAY_MS);
      const after = offsetAt(wall + DAY_MS);
      const candidates = [wall - before, wall - after].filter(value => value + offsetAt(value) === wall);
      return candidates.length ? Math.min(...candidates) : wall - before;
    };
    for (const period of periods) {
      const limit = hours * HOUR_MS;
      const end = Date.parse(period.until);
      for (let start = Date.parse(period.from); start < end; start += limit) {
        const stop = Math.min(end, start + limit);
        // The API plan caps UTC elapsed time. A full wall-clock window that crosses a fall-back needs two pages.
        total += Math.ceil((utc(stop) - utc(start)) / limit) * airportCount;
      }
    }
  }
  return total;
}

function budget({ schedule, manifestBytes, firstMonth, monthCount, fullMonth, asOf }) {
  requireCondition(schedule.schema === 'gv-schedule-intelligence-release-v1' &&
    schedule.activationAllowed === false && schedule.materializedSchedulePayload === null, 'Expected an offline schedule manifest');
  requireCondition(sha256(manifestBytes) === schedule.manifestSha256, 'Airport manifest hash mismatch');
  const airports = schedule.airports;
  const [header, ...rows] = manifestBytes.toString('utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  requireCondition(header.startsWith('icao,iata,iata_aliases,time_zone,') && rows.length === airports.length,
    'Invalid canonical airport manifest');
  requireCondition(rows.every((row, index) => {
    const [icao, iata, , timeZone] = row.split(',', 5);
    const airport = airports[index];
    return icao === airport.icao && iata === airport.iata && timeZone === airport.timeZone;
  }), 'Airport payload does not match the manifest');
  const physicalIds = new Set(airports.map(airport => airport.icao));
  requireCondition(airports.length && physicalIds.size === airports.length &&
    new Set(airports.map(airport => airport.iata)).size === airports.length &&
    airports.every(a => ICAO.test(a.icao) && PHYSICAL_IATA.test(a.iata)), 'Duplicate or malformed physical airport');
  const periods = observationPeriods(firstMonth, monthCount, fullMonth);
  const airportDays = airports.length * periods.reduce((sum, period) => sum + period.days, 0);
  const lastDayAhead = Math.round((Date.parse(periods.at(-1).until) - Date.parse(asOf)) / DAY_MS) - 1;
  requireCondition(Number.isInteger(lastDayAhead), 'Invalid as-of date');
  return {
    asOf, airportCount: airports.length, airportDays, periods,
    // Sizing assumptions per airport-day: 512 KiB wire/uncompressed ceiling scenario, 64 KiB compressed.
    modeledPayloadBytes: airportDays * 512 * 1024,
    modeledGzipBytes: airportDays * 64 * 1024,
    plans: PLANS.map(plan => {
      const fidsRequests = countFidsWindows(airports, periods, plan.hours);
      const retryAllowance = Math.ceil(fidsRequests / 20);
      const httpRequests = fidsRequests + 1; // Schedule feed list preflight.
      const apiUnits = 2 * fidsRequests;
      const maximumHttpRequests = httpRequests + retryAllowance;
      const maximumUnits = apiUnits + 2 * retryAllowance;
      const exceedsQuota = maximumUnits > plan.units && !plan.unitOverage ||
        maximumHttpRequests > (plan.requests ?? Infinity) && !plan.requestOverage;
      const providerPrice = (requests, units) => plan.price +
        (plan.unitOverage ?? 0) * Math.max(0, units - plan.units) +
        (plan.requestOverage ?? 0) * Math.max(0, requests - (plan.requests ?? Infinity));
      return { ...plan, fidsRequests, httpRequests, apiUnits, retryAllowance, maximumHttpRequests, maximumUnits,
        withinHorizonAtStart: lastDayAhead <= plan.horizon, fitsSingleCycleWithReserve: !exceedsQuota,
        providerUsdBeforeBandwidth: apiUnits > plan.units && !plan.unitOverage || httpRequests > (plan.requests ?? Infinity) && !plan.requestOverage
          ? null : Number(providerPrice(httpRequests, apiUnits).toFixed(4)),
        approvalCeilingUsdBeforeBandwidth: exceedsQuota ? null : Number(providerPrice(maximumHttpRequests, maximumUnits).toFixed(4)),
        modeledBandwidthOverageUsd: plan.bandwidth == null ? null : Number((Math.max(0, airportDays / 2 - plan.bandwidth) * 0.001).toFixed(4)),
        theoreticalMinimumSeconds: Math.ceil(httpRequests / plan.rate)
      };
    })
  };
}

function main(argv) {
  const { positionals: [action], values: args } = parseArgs({ args: argv, allowPositionals: true, options: {
    registry: { type: 'string' }, master: { type: 'string' }, release: { type: 'string' },
    manifest: { type: 'string' }, from: { type: 'string' }, months: { type: 'string' },
    'full-month': { type: 'boolean' }, 'as-of': { type: 'string' }, stage1: { type: 'string' }
  } });
  const read = path => fs.readFileSync(path);
  const json = path => JSON.parse(read(path));
  if (action === 'registry') return reviewRegistry({ registryBytes: read(args.registry), masterBytes: read(args.master), release: json(args.release) });
  if (action === 'budget') return budget({ schedule: json(args.release), manifestBytes: read(args.manifest),
    firstMonth: args.from, monthCount: Number(args.months), fullMonth: args['full-month'], asOf: args['as-of'] });
  if (action === 'stage1') {
    const dataset = json(args.stage1);
    const result = migrateDerivedDatasetToV2(dataset);
    // Report migration compatibility without reproducing provider data.
    return { ok: result.ok, errors: result.errors, warnings: result.warnings, coverage: result.coverageSummary,
      routeCount: dataset.routes?.length };
  }
  throw new Error('Expected registry, budget or stage1');
}

if (require.main === module) {
  try {
    const result = main(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.ok === false) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
module.exports = { reviewRegistry, budget, observationPeriods, sha256 };
