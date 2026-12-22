'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { budgetMinor } = require('../domain/live-fares/verification-session');
const { normalizeParty } = require('../domain/pricing/traveller-pricing');
const { safeRateOutcome } = require('../providers/stays/nuitee/nuitee-rate-outcome');

const CAPTURE_VERIFICATION = Symbol('captureVerification');
const SETTINGS = [
  'ENABLE_FARE_MAP_OPTIMIZER', 'ENABLE_FARE_MAP_OPTIMIZER_PREVIEW', 'FARE_MAP_REQUIRE_LIVE', 'FARE_MAP_VERIFICATION_STAGE1',
  'FARE_MAP_STRICT_MULTI_CITY', 'FARE_MAP_SINGLE_CITY_FALLBACK', 'FARE_MAP_VISITOR_VARIETY',
  'FARE_MAP_EXPERIENCE', 'FARE_MAP_GUEST_ORDER', 'FARE_MAP_ROLE_RULES', 'FARE_MAP_BEST_USE_TOPUP',
  'FARE_MAP_ABROAD_BACKUPS', 'FARE_MAP_HOTEL_PLAN', 'FARE_MAP_FLIGHT_CALIBRATION',
  'FARE_MAP_ROUTE_DATES', 'FARE_MAP_LEG_DATES', 'FARE_MAP_READ_CONCURRENCY', 'FARE_MAP_SEARCH_MS',
  'FARE_MAP_POOL_SPARE_STRATEGY', 'FARE_MAP_REFRESH_ROTATION', 'ENABLE_IGNAV_FLIGHTS',
  'IGNAV_FARE_COALESCE', 'IGNAV_QUOTA_ENABLED', 'IGNAV_SHARED_LEASE', 'IGNAV_TIMEOUT_MS',
  'ENABLE_NUITEE_LIVE_STAYS', 'NUITEE_HOTEL_CLASS', 'NUITEE_REQUIRE_FEE_EVIDENCE', 'HOTEL_UPGRADE_POLICY', 'CAD_TO_USD'
];
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const code = value => typeof value === 'string' && /^[a-z0-9-]{1,80}$/i.test(value) ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
const month = value => typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) ? value : null;
const ROOM_REJECTION_REASONS = ['hostel-property', 'shared-room', 'property-class-unconfirmed',
  'occupancy-mismatch', 'private-room-unconfirmed'];

// GV-REC-V2-FIX-4: the final itinerary guard's reasons for a rejected check: rule codes and per-stop numbers only.
const finite = v => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : null);
function guardRecord(g) {
  return { rules: (g.rules || []).map(code).filter(Boolean).slice(0, 12), eligibilityBlocked: !!g.eligibilityBlocked,
    dateConsistent: typeof g.dateConsistent === 'boolean' ? g.dateConsistent : null, nights: finite(g.nights),
    stops: (g.stops || []).slice(0, 6).map(s => ({ nights: finite(s.nights), minimumNights: finite(s.minimumNights), usableHours: finite(s.usableHours),
      minimumUsefulHours: finite(s.minimumUsefulHours), inboundHours: finite(s.inboundHours), outboundHours: finite(s.outboundHours) })) };
}

function privateRoomRejections(rows) {
  return rows?.slice(0, 4).map(row => ({
    stop: row.stop,
    counts: Object.fromEntries(ROOM_REJECTION_REASONS.filter(reason => Number.isSafeInteger(row.counts[reason]) &&
      row.counts[reason] > 0).map(reason => [reason, row.counts[reason]]))
  }));
}

function stayRateFailures(rows) {
  return rows?.slice(0, 4).flatMap(row => {
    const safe = safeRateOutcome(row);
    return safe && Number.isInteger(row.stop) && row.stop >= 0 && row.stop < 4 ? [{ stop: row.stop, ...safe }] : [];
  });
}

function configurationFingerprint(env, algorithmVersion, telemetry) {
  return hash(JSON.stringify([algorithmVersion, env.AWS_LAMBDA_FUNCTION_VERSION || null, telemetry.policy,
    telemetry.deadlineMs, telemetry.maxSends, SETTINGS.map(key => [key, env[key] ?? null])]));
}

// GV-REC-RELIABILITY-008: this event is written for every origin, but always said Toronto, CA, CAD. Only an airport code from
// the search is recorded, never the text the customer typed.
function place(query) {
  const text = String(query.origin || ''), airport = /\(([A-Z]{3})\)\s*$/.exec(text)?.[1] || null;
  const currency = /^[A-Z]{3}$/.test(String(query.currency || '')) ? query.currency : 'CAD';
  const toronto = airport ? ['YYZ', 'YTO', 'YTZ'].includes(airport) : /^toronto\b/i.test(text);
  return { origin: toronto ? 'Toronto' : airport || 'other', market: currency === 'CAD' ? 'CA' : null, currency };
}

function invocation({ event, context, query, env, algorithmVersion, searchId, status, latencyMs, tripBudgetBand, telemetry }) {
  const exact = env.GV_ANALYTICS_EXACT_VERIFICATION_INPUTS === 'on';
  const stays = env.GV_ANALYTICS_VERIFICATION_STAY_COSTS === 'on';
  const { adults, children, infants, rooms } = normalizeParty(query);
  return {
    event: 'gv-verification-invocation', schemaVersion: 1,
    invocationId: hash('gv-invocation:' + (context.awsRequestId || event.requestContext?.requestId || randomUUID())), searchId,
    algorithmVersion, lambdaVersion: code(env.AWS_LAMBDA_FUNCTION_VERSION) || (env.AWS_LAMBDA_FUNCTION_VERSION === '$LATEST' ? '$LATEST' : null),
    configurationFingerprint: configurationFingerprint(env, algorithmVersion, telemetry), status, latencyMs,
    inputs: {
      ...place(query), tripBudgetBand, adults, children, infants, rooms,
      audience: /^(1|true|yes)$/i.test(String(query.pool || '')) ? Number(query.poolShow) === 1 ? 'guest' : 'member' : 'single',
      dateMode: date(query.departureDate) || date(query.returnDate) ? 'specific' : 'flexible',
      ...(exact ? { budgetMinor: budgetMinor(query), departureDate: date(query.departureDate), returnDate: date(query.returnDate),
        departureMonth: month(query.month || query.departureMonth),
        nights: Number.isInteger(Number(query.totalNights ?? query.nights)) ? Number(query.totalNights ?? query.nights) : null } : {})
    },
    verification: {
      ...(telemetry.cohort === 'nuitee-v1' ? { cohort: 'nuitee-v1' } : {}),
      // GV-V54: the hotel-reliability arm, recorded only when a control is active (absent: today's record unchanged).
      ...(Number.isFinite(telemetry.staysGraceMs) ? { staysGraceMs: telemetry.staysGraceMs, graceUsedMs: telemetry.graceUsedMs ?? 0 } : {}),
      ...(Number.isInteger(telemetry.earlyStays) && telemetry.earlyStays > 0 ? { earlyStays: telemetry.earlyStays, earlyStaysUsed: telemetry.earlyStaysUsed ?? 0 } : {}),
      policy: telemetry.policy, deadlineMs: telemetry.deadlineMs, maxSends: telemetry.maxSends, elapsedMs: telemetry.elapsedMs,
      estimatedPoolSize: telemetry.estimatedPoolSize, verifiedShownCount: telemetry.verifiedShownCount, stopReason: telemetry.stopReason,
      usage: telemetry.usage,
      flightMemory: telemetry.flightMemory,
      attempts: telemetry.attempts.slice(0, 10).map(row => ({
        attempt: row.attempt, poolRank: row.poolRank, cities: row.cities.map(code).filter(Boolean),
        legs: row.legs.map(leg => ({ from: code(leg.from), to: code(leg.to), ...(exact ? { date: date(leg.date) } : {}) })),
        planned: row.planned, stage: code(row.stage), reason: code(row.reason),
        projectedOver: row.projectedOver, flightOutcome: code(row.flightOutcome), flightOutcomes: row.flightOutcomes?.map(code),
        stayOutcomes: row.stayOutcomes?.map(code), privateRoomRejections: privateRoomRejections(row.privateRoomRejections),
        ...(Array.isArray(row.stayAvailability) ? { stayAvailability: row.stayAvailability.slice(0, 6).map(countsOnly) } : {}),
        stayRateFailures: stayRateFailures(row.stayRateFailures), timing: row.timing,
        providerRequests: row.providerRequests?.map(request => ({ ...request, rateFailure: safeRateOutcome(request.rateFailure) })),
        sends: row.sends, shown: row.shown,
        live: { currency: row.live.currency, confirmedFlightMinor: row.live.confirmedFlightMinor,
          allStaysQuoted: row.live.allStaysQuoted, ...(stays ? { hotelsUsd: row.live.hotelsUsd, totalMinor: row.live.totalMinor } : {}) },
        ...(stays ? { firstLiveHotelsUsd: row.firstLiveHotelsUsd, finalLive: row.finalLive } : {}),
        ...(row.guard ? { guard: guardRecord(row.guard) } : {})
      }))
    }
  };
}

// V49: per-stay availability for the Nuitee rate-deadline experiment. Non-negative integers only; anything else is null.
function countsOnly(s) {
  const n = v => Number.isInteger(v) && v >= 0 && v <= 100000 ? v : null;
  return { hotels: n(s?.hotels), offers: n(s?.offers), usable: n(s?.usable), providerTimeoutS: n(s?.providerTimeoutS) };
}

module.exports = { CAPTURE_VERIFICATION, invocation };
