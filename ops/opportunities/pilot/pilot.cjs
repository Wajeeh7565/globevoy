'use strict';
// Three-arm private pilot wrapper: Codex's member-4000 pilot.cjs (v28 / candidate arms, same
// guards, endpoint allowlist, send meter and fixed inputs) plus an `opportunity` arm
// (Stage 1 + Opportunity Engine catalogue under the shared 20-send budget) and the nine
// matched comparison cases, so all three arms can run the same cases. Invoke-only: no
// Function URL, fixed inputs, fails closed on any unexpected setting or after expiry.

const { AsyncLocalStorage } = require('node:async_hooks');

const B = { baselineFlights: 32, baselineTotal: 56 };
const CASES = {
  '4000-couple-member': { origin: 'Toronto (YYZ)', budget: 4000, adults: 2, cards: 3, ...B },
  'tor-2000-couple-guest': { origin: 'Toronto (YYZ)', budget: 2000, adults: 2, cards: 1, ...B },
  'tor-2250-couple-member': { origin: 'Toronto (YYZ)', budget: 2250, adults: 2, cards: 3, ...B },
  'tor-2750-solo-member': { origin: 'Toronto (YYZ)', budget: 2750, adults: 1, cards: 3, ...B },
  'tor-4000-couple-guest': { origin: 'Toronto (YYZ)', budget: 4000, adults: 2, cards: 1, ...B },
  'tor-3500-solo-member': { origin: 'Toronto (YYZ)', budget: 3500, adults: 1, cards: 3, ...B },
  'lon-3000-solo-member': { origin: 'London (LHR)', budget: 3000, adults: 1, cards: 3, ...B },
  'syd-2000-solo-member': { origin: 'Sydney (SYD)', budget: 2000, adults: 1, cards: 3, ...B },
  'nyc-4000-couple-member': { origin: 'New York (JFK)', budget: 4000, adults: 2, cards: 3, ...B },
  // Shuffle: two pages; page 2 echoes page 1's shown and failed routes as the website does.
  'tor-3000-solo-shuffle': { origin: 'Toronto (YYZ)', budget: 3000, adults: 1, cards: 3, pages: 2, ...B },
  // GV-AVAILABILITY-001 validation (owner-approved, Nov 30): fixed inputs, one page each.
  'tor-1600-solo-member': { origin: 'Toronto (YYZ)', budget: 1600, adults: 1, cards: 3, catalogueOptional: true, ...B },
  'tor-2500-couple-member': { origin: 'Toronto (YYZ)', budget: 2500, adults: 2, cards: 3, catalogueOptional: true, ...B },
  // GV-AVAILABILITY-002 validation (proposed; needs owner approval before any live call): guest pages.
  'tor-2200-solo-guest': { origin: 'Toronto (YYZ)', budget: 2200, adults: 1, cards: 1, catalogueOptional: true, ...B },
  'tor-2500-solo-guest': { origin: 'Toronto (YYZ)', budget: 2500, adults: 1, cards: 1, catalogueOptional: true, ...B },
  'tor-2500-couple-guest': { origin: 'Toronto (YYZ)', budget: 2500, adults: 2, cards: 1, catalogueOptional: true, ...B },
  'tor-1600-couple-guest': { origin: 'Toronto (YYZ)', budget: 1600, adults: 2, cards: 1, catalogueOptional: true, ...B },
  'tor-3000-solo-member': { origin: 'Toronto (YYZ)', budget: 3000, adults: 1, cards: 3, catalogueOptional: true, ...B },
  // Shuffle of the existing successful production search (C$2,000 solo, 12:01:59 Toronto time,
  // Mexico City + Guatemala City shown): one Shuffle page with that route as seen, no new first page.
  'tor-2000-solo-shuffle-existing': { origin: 'Toronto (YYZ)', budget: 2000, adults: 1, cards: 1, shuffle: true,
    seenRoutes: ['mexico-city-mx>guatemala-city-gt'], catalogueOptional: true, ...B }
};
const BUCKET = 'globevoy-opportunity-catalogues-216241083409';
const PREFIXES = ['opportunities', 'opportunities-firstrun'];
const ENDPOINTS = new Map([
  ['https://ignav.com/api/fares/one-way', 'ignav'],
  ['https://api.liteapi.travel/v3.0/hotels/rates', 'nuitee']
]);
const TABLE = 'globevoy-fare-map';
const SEED = 'gv-verification-pilot-v28-paired';

function pilotStatus(env) {
  const arm = env.GV_PILOT_ARM;
  const stage1 = env.FARE_MAP_VERIFICATION_STAGE1;
  const ends = Date.parse(env.GV_PILOT_EXPIRES_AT || '');
  const catalogue = env.FARE_MAP_OPPORTUNITY_CATALOGUE || 'off';
  const opportunityOk = stage1 === 'on' && catalogue === 'on' && env.FARE_MAP_VERIFICATION_BUDGET === '20' &&
    env.FARE_MAP_OPPORTUNITY_BUCKET === BUCKET && PREFIXES.includes(env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities');
  if (!['v28', 'candidate', 'opportunity'].includes(arm) || !['off', 'on'].includes(stage1) ||
      (arm === 'v28' && stage1 !== 'off') || (arm === 'opportunity' ? !opportunityOk : catalogue !== 'off') ||
      env.FARE_MAP_OPPORTUNITY_BUILD === 'on' || env.FARE_MAP_FLIGHT_CALIBRATION !== 'off' ||
      env.FARE_MAP_TABLE !== TABLE || env.IGNAV_SHARED_LEASE !== 'off' || env.IGNAV_QUOTA_ENABLED !== 'off' ||
      env.GV_ANALYTICS !== 'on' || env.GV_ANALYTICS_EXACT_VERIFICATION_INPUTS !== 'off' ||
      env.GV_ANALYTICS_VERIFICATION_STAY_COSTS !== 'off' || env.FARE_MAP_REQUIRE_LIVE !== 'true' ||
      env.FARE_MAP_OLD_ENGINE_FALLBACK !== 'false' || env.FARE_MAP_SHOW_ESTIMATES !== 'false' ||
      env.GLOBEVOY_USE_MOCKS !== 'false' || env.ENABLE_IGNAV_FLIGHTS !== 'true' || env.ENABLE_NUITEE_LIVE_STAYS !== 'true' ||
      !['off', 'on'].includes(env.GV_PILOT_LIVE) || !Number.isFinite(ends) || Date.now() >= ends) {
    throw Error('Pilot configuration failed validation or the test window expired');
  }
  return { arm, verification: stage1, catalogue, fallbackTiers: env.FARE_MAP_FALLBACK_TIERS === 'on', learning: 'off', armed: env.GV_PILOT_LIVE === 'on', expiresAt: env.GV_PILOT_EXPIRES_AT };
}

function limitError(code) {
  return Object.assign(new Error(code), { code });
}

function combinedEvidenceViolations(result, input) {
  if (!result || result.status?.arm !== 'opportunity' || result.status?.learning !== 'off' ||
      result.status?.verification !== 'on' || result.status?.catalogue !== 'on' || result.caseId == null) {
    return ['missing-combined-pilot-evidence'];
  }
  const problems = new Set();
  const pages = result.pages || (result.page ? [result.page] : []);
  const expectedPages = input.pages || 1;
  const sends = [result.usage?.ignav?.sends, result.usage?.nuitee?.sends];
  if (sends.some(n => !Number.isSafeInteger(n) || n < 0) ||
      sends[0] + sends[1] !== result.totalSends || result.totalSends > 20 * expectedPages) problems.add('provider-meter-invalid');
  if (pages.length !== expectedPages) problems.add('missing-page-evidence');
  for (const page of pages) {
    if (page.status !== 200 || !Array.isArray(page.cards)) problems.add('invalid-page-response');
    // Fallback-tier validation cases record catalogue use without requiring it (they validate the
    // tier fallback, which may legitimately come from the regular search).
    if (!input.catalogueOptional && (!page.catalogue?.used || !page.catalogue.version)) problems.add('catalogue-not-used');
    for (const card of page.cards || []) {
      if (!Number.isSafeInteger(card.totalMinor) || card.totalMinor <= 0 || card.totalMinor > input.budget * 90) {
        problems.add('missing-or-over-budget-total');
      }
      if (!card.legs?.length || card.legs.some(leg => !leg.live || !leg.exact || !leg.date || leg.checkedDate !== leg.date ||
          leg.currency !== 'CAD' || !Number.isSafeInteger(leg.amountMinor) || leg.amountMinor <= 0)) {
        problems.add('missing-exact-flight-evidence');
      }
      // Fallback tiers (GV-AVAILABILITY-001) allow one-city trips at any budget; every leg and stay
      // must still be complete. Without them, the strict multi-city rule above C$2,000 stands.
      const shapeOk = result.status?.fallbackTiers === true ? card.legs.length === card.stays.length + 1 : !(input.budget > 2000 && card.stays.length < 2);
      if (!card.stays?.length || !shapeOk || card.stays.some(stay =>
        !stay.live || !stay.privateRoom || !stay.checkIn || !stay.checkOut ||
        stay.checkIn !== stay.arrival || stay.checkOut !== stay.departure || stay.checkIn >= stay.checkOut ||
        stay.currency !== 'CAD' || !Number.isSafeInteger(stay.amountMinor) || stay.amountMinor <= 0 ||
        !Number.isSafeInteger(stay.mandatoryFeesMinor) || stay.mandatoryFeesMinor < 0)) {
        problems.add('missing-private-stay-evidence');
      }
    }
  }
  return [...problems];
}

function summarizePage(response, budget) {
  const body = JSON.parse(response.body || '{}');
  const tours = Array.isArray(body.tours) ? body.tours : body.tour ? [body.tour] : [];
  const protectedMinor = budget * 90;
  return {
    status: response.statusCode,
    estimatedPool: body.diagnostics?.verification?.estimatedPoolSize ?? body.poolSize ?? null,
    stopReason: body.diagnostics?.verification?.stopReason ?? body.reason ?? null,
    verificationMs: body.diagnostics?.verificationLatencyMs ?? null,
    checks: body.diagnostics?.poolChecks ?? null,
    memoryObservations: body.diagnostics?.flightMemory?.observed ?? 0,
    catalogue: body.diagnostics?.opportunityCatalogue ? { used: body.diagnostics.opportunityCatalogue.used === true,
      reason: body.diagnostics.opportunityCatalogue.reason || null, version: body.diagnostics.opportunityCatalogue.version || null } : null,
    shownRoutes: Array.isArray(body.poolShownRoutes) ? body.poolShownRoutes.map(String) : [],
    failedRoutes: Array.isArray(body.poolFailedRoutes) ? body.poolFailedRoutes.map(row => String(row?.route)) : [],
    cards: tours.map(tour => {
      const total = tour.displayBudget?.lineItems?.exactTotal;
      const totalMinor = typeof total === 'number' && Number.isFinite(total) ? Math.round(total * 100) : null;
      const legs = tour.backendLegs || tour.legs || [];
      return {
        role: tour.tourRole || null,
        totalMinor, protectedMinor, withinReserve: totalMinor !== null && totalMinor <= protectedMinor,
        legs: legs.map(leg => {
          const evidence = leg.providerDateEvidence || {};
          const checkedDate = evidence.departureDate || null;
          const quoteMinutes = Math.max(0, Math.round((Date.now() - Date.parse(evidence.observedAt)) / 60_000));
          return { origin: leg.from?.airportCode || leg.from?.code, destination: leg.to?.airportCode || leg.to?.code,
            date: leg.departureDate || null, checkedDate, live: evidence.sourceType === 'LIVE',
            exact: evidence.exactDateMatch === true, currency: evidence.providerCurrency || null, amountMinor: typeof evidence.providerPartyTotalAmount === 'number' ?
              Math.round(evidence.providerPartyTotalAmount * 100) : null,
            quoteAgeMinutes: Number.isFinite(quoteMinutes) ? quoteMinutes : null };
        }),
        stays: (tour.stops || []).map(stop => {
          const rate = stop.hotel?.nuiteeLiveRate;
          return { city: stop.cityId, country: stop.countryCode, checkIn: rate?.checkin || null,
            checkOut: rate?.checkout || null, arrival: stop.arrivalDate || null, departure: stop.departureDate || null,
            live: rate?.sourceType === 'LIVE', privateRoom: rate?.privateRoom === true, currency: rate?.currency || null,
            hotelName: stop.hotel?.hotelName || stop.hotel?.name || null, rating: stop.hotel?.rating ?? null,
            amountMinor: typeof rate?.amount === 'number' ? Math.round(rate.amount * 100) : null,
            mandatoryFeesMinor: typeof rate?.payAtHotelAmount === 'number' ? Math.round(rate.payAtHotelAmount * 100) : null };
        })
      };
    })
  };
}

function createPilot({ app, fetchImpl, probe, env }) {
  const scope = new AsyncLocalStorage();
  const consumed = new Set();

  async function fetch(input, init = {}) {
    const state = scope.getStore();
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    const endpoint = ENDPOINTS.get(url);
    if (!state || state.closed) throw limitError('pilot-fetch-outside-active-case');
    if (!endpoint || String(init.method || input?.method || 'GET').toUpperCase() !== 'POST') {
      state.blockedEndpoint++;
      throw limitError('pilot-endpoint-blocked');
    }
    const signal = init.signal ?? input?.signal;
    if (signal?.aborted) throw limitError('verification-deadline');
    // Caps are per page: a two-page Shuffle case gets the same allowance on each page.
    if (state.pageTotal >= state.limit || (endpoint === 'ignav' && state.pageFlights >= state.flightLimit)) {
      state.blockedBudget++;
      throw limitError('verification-provider-budget');
    }
    const stats = state.usage[endpoint];
    state.total++;
    state.pageTotal++;
    if (endpoint === 'ignav') state.pageFlights++;
    stats.sends++;
    stats.unknown++;
    const response = await fetchImpl(input, { ...init, redirect: 'error' });
    if (Number.isInteger(response.status)) {
      stats.unknown--;
      if (response.status === 200) stats.http200++;
      else stats.non200++;
    }
    return response;
  }

  async function handler(event = {}, context = {}) {
    const status = pilotStatus(env);
    if (Object.keys(event).length === 1 && event.preflight === true) {
      if (status.armed) throw Error('Disarm the pilot before preflight');
      return { status, ...await probe() };
    }
    const input = Object.keys(event).length === 1 && Object.hasOwn(CASES, event.caseId) && CASES[event.caseId];
    if (!status.armed || !input) throw Error('Pilot case blocked');
    if (consumed.has(event.caseId)) throw Error('Pilot case already consumed in this execution environment');
    consumed.add(event.caseId);
    const legacy = status.arm === 'v28';
    const state = { closed: false, total: 0, pageTotal: 0, pageFlights: 0, limit: legacy ? input.baselineTotal : 20,
      flightLimit: legacy ? input.baselineFlights : 20, blockedEndpoint: 0, blockedBudget: 0,
      usage: Object.fromEntries(['ignav', 'nuitee'].map(key => [key, { sends: 0, http200: 0, non200: 0, unknown: 0 }])) };
    const started = Date.now();
    try {
      const pages = [], seen = [], failed = [];
      for (let p = 0; p < (input.pages || 1); p++) {
        const eventV2 = {
          version: '2.0', rawPath: '/api/generated-tour', headers: { origin: 'https://globevoy.com' },
          requestContext: { http: { method: 'GET' }, requestId: context.awsRequestId },
          // The generated-tour API uses poolShow for card count. Omit sid to skip analytics storage.
          queryStringParameters: { origin: input.origin, currency: 'CAD', adults: String(input.adults), rooms: '1',
            budget: String(input.budget), gid: SEED, pool: '1', poolShow: String(input.cards),
            ...(seen.length || input.seenRoutes ? { seenRoutes: JSON.stringify([...(input.seenRoutes || []), ...seen]) } : {}),
            ...(input.shuffle ? { shuffle: '1' } : {}),
            ...(failed.length ? { failedRoutes: JSON.stringify(failed) } : {}) }
        };
        state.pageTotal = 0; state.pageFlights = 0;
        const response = await scope.run(state, () => app(eventV2, context));
        const page = summarizePage(response, input.budget);
        pages.push(page); seen.push(...page.shownRoutes); failed.push(...page.failedRoutes);
      }
      return { status, caseId: event.caseId, requestId: context.awsRequestId, elapsedMs: Date.now() - started,
        totalSends: state.total, usage: state.usage, blockedBudget: state.blockedBudget, blockedEndpoint: state.blockedEndpoint,
        page: pages[0], ...(pages.length > 1 ? { pages } : {}) };
    } finally {
      state.closed = true;
      console.info(JSON.stringify({ event: 'gv-stage1-pilot-sends', arm: status.arm, caseId: event.caseId,
        requestId: context.awsRequestId, total: state.total, usage: state.usage,
        blockedBudget: state.blockedBudget, blockedEndpoint: state.blockedEndpoint }));
    }
  }
  return { handler, fetch };
}

async function probe() {
  const { DynamoDBClient, GetItemCommand, QueryCommand } = require('@aws-sdk/client-dynamodb');
  const nuitee = require('./services/providers/stays/nuitee/nuitee-hotel-708c');
  const db = new DynamoDBClient({ maxAttempts: 1 });
  const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
  const fare = await db.send(new QueryCommand({ TableName: TABLE, Limit: 1, ProjectionExpression: 'pk',
    KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: 'F#YTO#' + month } } }));
  const index = await db.send(new QueryCommand({ TableName: TABLE, Limit: 1, ProjectionExpression: 'pk',
    KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': { S: 'PI#city' } } }));
  const memory = await db.send(new GetItemCommand({ TableName: TABLE, ProjectionExpression: 'pk',
    Key: { pk: { S: 'MEM#hotel' }, sk: { S: 'ratios' } } }));
  await db.send(new GetItemCommand({ TableName: TABLE, ProjectionExpression: 'pk',
    Key: { pk: { S: 'D#YTO#' + month }, sk: { S: 'LON' } } }));
  let catalogueCurrent = null;
  if (process.env.GV_PILOT_ARM === 'opportunity') {
    const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
    const prefix = process.env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities';
    catalogueCurrent = await new S3Client({ maxAttempts: 1 }).send(new GetObjectCommand({ Bucket: BUCKET, Key: prefix + '/YTO/CURRENT.json' }))
      .then(() => 'present', e => e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404 ? 'absent' : 'error-' + (e?.$metadata?.httpStatusCode || e?.name));
  }
  const key = await nuitee.getApiKey(process.env);
  return { fareMonth: month, farePresent: (fare.Count || 0) > 0, dailyReadAllowed: true,
    priceIndexPresent: (index.Count || 0) > 0, hotelMemoryPresent: Boolean(memory.Item),
    ignavConfigured: Boolean(process.env.IGNAV_API_KEY), catalogueCurrent, nuiteeProductionKeyPresent: nuitee._internal.keyMode(key) === 'production' };
}

let pilot;
exports.createPilot = createPilot;
exports.CASES = CASES;
exports.combinedEvidenceViolations = combinedEvidenceViolations;
exports.handler = (event, context) => {
  if (!pilot) {
    pilot = createPilot({ app: (...args) => require('./src/lambda').handler(...args),
      fetchImpl: globalThis.fetch.bind(globalThis), probe, env: process.env });
    globalThis.fetch = pilot.fetch;
  }
  return pilot.handler(event, context);
};
