'use strict';

const { createHash } = require('node:crypto');

const POLICY_VERSION = 'toronto-verification-v1';
const DEFAULT_DEADLINE_MS = 15000;
const DEFAULT_MAX_SENDS = 20;
const IGNAV_200_MICRO_USD = 2000;

// Shared verification budget outside the Toronto pilot (and the pilot's own cap):
// FARE_MAP_VERIFICATION_BUDGET="<sends>[/<deadlineMs>]", e.g. "20" or "20/15000". Unset or
// invalid: no budget (pages outside the pilot behave exactly as before, the pilot keeps 20).
// Sends 6-60, deadline 5-30 s.
function verificationBudget(env = process.env) {
  const m = String(env.FARE_MAP_VERIFICATION_BUDGET || '').trim().match(/^(\d{1,2})(?:\/(\d{4,5}))?$/);
  if (!m) return null;
  const sends = Number(m[1]), deadlineMs = m[2] ? Number(m[2]) : null;
  if (sends < 6 || sends > 60 || (deadlineMs != null && (deadlineMs < 5000 || deadlineMs > 30000))) return null;
  return { sends, deadlineMs };
}

function verificationStage1Enabled(env = process.env) {
  return String(env.FARE_MAP_VERIFICATION_STAGE1 || '').trim().toLowerCase() === 'on';
}

function budgetMinor(query = {}) {
  const amount = Number(query.budget);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
}

// GV-AVAILABILITY-001 (FARE_MAP_FALLBACK_TIERS=on; off by default): the recommendation order is
// international multi-city, international single-city, domestic multi-city, domestic
// single-city, at every budget, by the departure country. Off: the earlier rule (C$2,000+ needs
// two cities; up to C$2,000 one international single may follow).
function fallbackTiersOn(env = process.env) { return String(env?.FARE_MAP_FALLBACK_TIERS || '').trim().toLowerCase() === 'on'; }
// GV-AVAILABILITY-002 (FARE_MAP_AVAILABILITY_FIRST=on, needs FARE_MAP_FALLBACK_TIERS=on): a
// verified recommendation is the first objective; international multi-city and budget use come
// after. projectedLive is the planned trip priced the way live checks have come back: flights x
// FARE_MAP_RESCUE_FLIGHT_FACTOR (default 1.5; 130 production checks Nov 29-30, live/planned
// median 1.55, p25 1.32) and hotels x FARE_MAP_RESCUE_HOTEL_FACTOR (default 1.1). It only orders
// checks; the exact 90% gate on live prices still decides.
function availabilityFirstOn(env = process.env) { return fallbackTiersOn(env) && String(env?.FARE_MAP_AVAILABILITY_FIRST || '').trim().toLowerCase() === 'on'; }
function rescueFactors(env = process.env) {
  const f = Number(env?.FARE_MAP_RESCUE_FLIGHT_FACTOR), h = Number(env?.FARE_MAP_RESCUE_HOTEL_FACTOR);
  return { flight: f >= 1 && f <= 3 ? f : 1.5, hotel: h >= 1 && h <= 2 ? h : 1.1 };
}
function projectedLive(tour, env = process.env) {
  const k = rescueFactors(env), f = Number(tour?.totalFlightEstimateUsd), h = Number(tour?.totalHotelEstimateUsd);
  // A V2 trip whose flights are already planned at the calibrated live/plan ratio is not marked up a second time.
  // Ordering only: the live check still decides against the protected budget.
  const flight = tour?.plannerV2?.flightsCalibrated === true ? 1 : k.flight;
  return Number.isFinite(f) && Number.isFinite(h) ? f * flight + h * k.hotel : null;
}
// Confidence that a trip passes its live check: headroom under the protected limit at live-like
// prices, less a little per flight leg (each can fail its date/business guard), an estimated
// return date and a mirrored return. Never budget use. null when the trip does not project to fit.
function rescueConfidence(tour, env = process.env) {
  const use = projectedUse(tour, env);
  if (use == null || use > 1) return null;
  const legs = tour.legs || [];
  return (1 - use) - 0.05 * legs.length - (legs.some(l => l?.providerDateEvidence?.dateEstimated) ? 0.15 : 0) - (tour.fareMap?.mirroredReturn ? 0.05 : 0);
}
// Share of the protected limit (usableTripBudgetUsd) the projected live price uses; null if unknown.
function projectedUse(tour, env = process.env) {
  const p = projectedLive(tour, env), limit = Number(tour?.usableTripBudgetUsd);
  return p != null && limit > 0 ? p / limit : null;
}
// GV-REC-RELIABILITY-006 (FARE_MAP_LIKELY_FIRST=on, off by default). On distinct production plans (9-21 Dec 2026) a
// trip projected at up to 1.1 of the protected limit passed on price about 89% of the time, above it 24%. Past that line an
// onward flight on an ESTIMATED day is not proposed, and Explore lists the idea after the others. Check order and limits
// are unchanged (checking such trips last was tried and cost cards at C$1,500).
const LIKELY_USE = 1.1;
function likelyFirstOn(env = process.env) { return String(env?.FARE_MAP_LIKELY_FIRST || '').trim().toLowerCase() === 'on'; }
function unlikelyToPrice(tour, env = process.env) { const use = projectedUse(tour, env); return use != null && use > LIKELY_USE; }
function budgetHardeningOn(env, team) {
  return Boolean(team) && String(env?.FARE_MAP_BUDGET_HARDENING || '').trim().toLowerCase() === 'on';
}

function torontoPolicy(query = {}, origin, env = process.env, hardened = false) {
  const originLabel = String(origin?.airportCode || origin?.originCode || origin?.code || query.originCode || query.origin || '').trim();
  const amount = budgetMinor(query);
  if (!/^(?:YYZ|YTO|YTZ|Toronto(?:\s*\((?:YYZ|YTO|YTZ)\))?)$/i.test(originLabel) ||
      String(query.currency || '').toUpperCase() !== 'CAD' || !amount || (!hardened && (amount < 100000 || amount > 400000))) return null;
  const tiers = hardened || fallbackTiersOn(env);
  return {
    requireMulti: !tiers && amount > 200000,
    allowInternationalSingle: tiers || amount <= 200000,
    fallbackTiers: tiers,
    protectedMinor: Math.floor(amount * 9 / 10)
  };
}

function confirmedFlightFloorMinor(candidate, repriced, currency) {
  const legs = repriced?.legs || [];
  const endpoint = node => node?.airportCode || node?.code;
  if (legs.length !== candidate.legs?.length) return 0;
  return legs.reduce((sum, leg, index) => {
    const plan = candidate.legs[index];
    const evidence = leg.providerDateEvidence;
    const amount = evidence?.providerPartyTotalAmount;
    const exact = leg.liveFareVerified === true && evidence?.sourceType === 'LIVE' &&
      evidence.productionEligible === true && evidence.exactDateMatch === true &&
      evidence.departureDate === plan.departureDate && leg.departureDate === plan.departureDate &&
      endpoint(leg.from) === endpoint(plan.from) && endpoint(leg.to) === endpoint(plan.to) &&
      evidence.providerCurrency === currency && Number.isFinite(amount) && amount > 0;
    return sum + (exact ? Math.round(amount * 100) : 0);
  }, 0);
}

const dollars = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;

function plannedCosts(tour) {
  return {
    flightsUsd: dollars(tour.totalFlightEstimateUsd), hotelsUsd: dollars(tour.totalHotelEstimateUsd),
    totalUsd: dollars(tour.estimatedTotalUsd), protectedUsd: dollars(tour.usableTripBudgetUsd)
  };
}

function liveStayCosts(tour) {
  const stops = tour?.stops || [];
  const amounts = stops.map(stop => stop.hotel?.nuiteeLiveRate?.totalUsd).filter(Number.isFinite);
  return { hotelsUsd: amounts.length ? dollars(amounts.reduce((sum, amount) => sum + amount, 0)) : null,
    allStaysQuoted: stops.length > 0 && amounts.length === stops.length };
}

// GV-REC-V2-V52 (NUITEE_STAY_GRACE_MS, 0-6000, default 0 = unchanged): when the deadline arrives while a candidate
// whose flights already passed is waiting only for its hotel quotes, those quotes get up to graceMs more to answer.
// During the grace no new send starts and no other candidate moves on (remainingMs() is 0), so it never adds a
// provider request; graceMs is also bounded by hardLimitMs (the search's remaining time). Budget rules are unchanged.
function staysGraceMs(env = process.env) {
  const n = Math.round(Number(env.NUITEE_STAY_GRACE_MS));
  return Number.isFinite(n) && n > 0 ? Math.min(6000, n) : 0;
}

// GV-REC-V2-V52: why a candidate's hotels did or did not verify, kept apart so a provider or deadline timeout is never
// read as "no hotel available" (counts analytics and experiment reports; it changes no decision).
//   ok           - the candidate verified
//   timeout      - a hotel quote was cut off (client timeout or the search deadline) before it answered
//   provider-error - a hotel quote failed in transport or came back as an error reply (authentication, invalid
//                    request, rate limit, 5xx, malformed); not evidence about availability
//   over-budget  - the stays were priced, and the trip came in over the protected limit
//   unavailable  - the supplier answered with no inventory (nuitee-rate-outcome: inventory-unavailable, empty-offers)
//   rejected     - offers came back, and none passed the stay rules (private room, class, fees)
//   not-reached  - no hotel quote was sent (the candidate stopped earlier, or quotes came from cache)
//   other-stage  - hotel quotes answered, and the candidate failed for a reason outside the stays (itinerary guard)
const NO_INVENTORY = new Set(['inventory-unavailable', 'empty-offers']);
function hotelOutcome(attempt, nuiteeRows) {
  const reason = String(attempt.reason || '');
  if (reason === 'ok') return 'ok';
  if (nuiteeRows.some(r => r.outcome === 'timeout' || r.outcome === 'deadline-cancelled' || r.outcome === 'cancelled' || !r.outcome)) return 'timeout';
  if (nuiteeRows.some(r => r.outcome === 'transport-error' || (r.rateFailure && !NO_INVENTORY.has(r.rateFailure.category)))) return 'provider-error';
  if (!nuiteeRows.length) return 'not-reached';
  if (/exceeds?-protected-budget/.test(reason)) return 'over-budget';
  if (nuiteeRows.some(r => r.rateFailure && NO_INVENTORY.has(r.rateFailure.category))) return 'unavailable';
  if (/hotel|stay/.test(reason)) return 'rejected';
  return 'other-stage';
}

function createVerificationSession({ deadlineMs = DEFAULT_DEADLINE_MS, maxSends = DEFAULT_MAX_SENDS, graceMs = 0, hardLimitMs = Infinity } = {}) {
  const started = Date.now();
  const deadline = started + Math.max(0, deadlineMs);
  const grace = Math.max(0, Math.min(Number(graceMs) || 0, 6000, Number.isFinite(hardLimitMs) ? hardLimitMs - deadlineMs : Infinity));
  let graceUsed = 0;
  const controller = new AbortController();
  const attempts = [];
  const requests = [];
  let pendingSends = 0;
  const cacheEvents = [];
  const remainingMs = () => Math.max(0, deadline - Date.now());
  const remainingSends = () => maxSends - requests.length - pendingSends;
  const stopReason = () => !remainingMs() || controller.signal.aborted ? 'verification-deadline' :
    remainingSends() <= 0 ? 'verification-provider-budget' : null;
  function finish(request, outcome, rateFailure) {
    if (request.outcome) return;
    request.outcome = outcome;
    request.latencyMs = Date.now() - request.started;
    if (rateFailure) request.rateFailure = rateFailure;
  }
  function cancelPending(outcome) {
    for (const request of requests) finish(request, outcome);
  }
  let timer;
  // Candidates in the stays stage with a hotel quote still pending (flights already passed).
  const inStays = new Set();
  const waitingOnStays = () => attempts.filter(a => inStays.has(a.attempt) && requests.some(r => r.attempt === a.attempt && r.provider === 'nuitee' && !r.outcome));
  const expired = new Promise(resolve => {
    const stop = () => {
      cancelPending('deadline-cancelled');
      controller.abort();
      resolve({ stage: 'verification', reason: 'stopped-live-check-time-limit' });
    };
    timer = setTimeout(() => {
      if (grace > 0 && waitingOnStays().length) {
        graceUsed = grace;
        for (const a of waitingOnStays()) a.graceMs = grace;
        timer = setTimeout(stop, grace);
      } else stop();
    }, remainingMs());
  });

  function startCandidate(tour, reservedSends, maxCandidateSends) {
    const attempt = { attempt: attempts.length + 1, poolRank: tour.poolRank ?? null,
      cities: (tour.stops || []).map(stop => stop.cityId), legs: (tour.legs || []).map(leg => ({
        from: leg.from?.airportCode || leg.from?.code, to: leg.to?.airportCode || leg.to?.code, date: leg.departureDate })),
      planned: plannedCosts(tour), live: {}, stage: 'flights', reason: null, shown: false,
      timing: { startedMs: Date.now() - started } };
    attempts.push(attempt);
    let sends = 0, pending = 0;
    const verification = {
      attempt,
      signal: controller.signal,
      remainingMs,
      stopReason,
      cache(provider, layer) { cacheEvents.push({ attempt: attempt.attempt, provider, layer }); },
      beginSend(provider) {
        const permit = verification.reserveSend(provider);
        return permit.blocked ? permit : permit.dispatch();
      },
      reserveSend(provider) {
        const blocked = stopReason() || (remainingSends() <= reservedSends || sends + pending >= maxCandidateSends ? 'verification-provider-budget' : null);
        if (blocked) return { blocked };
        pendingSends++;
        pending++;
        let active = true;
        function release() {
          if (!active) return false;
          active = false;
          pendingSends--;
          pending--;
          return true;
        }
        return {
          release,
          dispatch() {
            if (!release()) return { blocked: 'verification-provider-budget' };
            if (!remainingMs() || controller.signal.aborted) return { blocked: 'verification-deadline' };
            const request = { attempt: attempt.attempt, provider, status: null, started: Date.now(), outcome: null };
            requests.push(request);
            sends++;
            return {
              headers(status) { if (!request.outcome && Number.isInteger(status)) request.status = status; },
              finish(outcome, rateFailure) { finish(request, outcome, rateFailure); }
            };
          }
        };
      }
    };
    return verification;
  }

  async function run(work) {
    if (!remainingMs()) return { stage: 'verification', reason: 'stopped-live-check-time-limit' };
    return Promise.race([Promise.resolve().then(work), expired]);
  }

  async function verify(tour, { verifyFlights, verifyStays, reservedSends = 0, maxCandidateSends = Infinity }) {
    const verification = startCandidate(tour, reservedSends, maxCandidateSends);
    const timing = verification.attempt.timing;
    const outcome = await run(async () => {
      const flights = await verifyFlights(tour, verification);
      if (verification.signal.aborted) return { stage: 'verification', reason: 'stopped-live-check-time-limit' };
      timing.flightsMs = Date.now() - started - timing.startedMs;
      if (flights.reason) return flights;
      if (!remainingMs()) return { stage: 'verification', reason: 'stopped-live-check-time-limit' };
      timing.staysStartedMs = Date.now() - started;
      inStays.add(verification.attempt.attempt);
      const result = await verifyStays(tour, flights, verification).finally(() => inStays.delete(verification.attempt.attempt));
      if (!verification.signal.aborted) timing.staysMs = Date.now() - started - timing.staysStartedMs;
      return result;
    });
    timing.elapsedMs = Date.now() - started - timing.startedMs;
    verification.attempt.stage = outcome.stage || (outcome.reason ? verification.attempt.stage : 'verified');
    verification.attempt.reason = outcome.reason || 'ok';
    return { ...outcome, verification };
  }

  function snapshot(estimatedPoolSize, shownCount) {
    if (!remainingMs()) cancelPending('deadline-cancelled');
    const usage = {};
    for (const provider of ['ignav', 'nuitee']) {
      const sends = requests.filter(row => row.provider === provider);
      const http200 = sends.filter(row => row.status === 200).length;
      usage[provider] = {
        sends: sends.length, http200, unknownStatus: sends.filter(row => row.status == null).length,
        timedOut: sends.filter(row => row.outcome === 'timeout').length,
        cancelled: sends.filter(row => row.outcome === 'deadline-cancelled' || row.outcome === 'cancelled').length,
        cache: Object.fromEntries(['memory', 'shared', 'joined', 'request'].map(layer => [layer,
          cacheEvents.filter(row => row.provider === provider && row.layer === layer).length])),
        estimatedCostMicroUsd: provider === 'ignav' ? http200 * IGNAV_200_MICRO_USD : null
      };
    }
    return { policy: POLICY_VERSION, deadlineMs, maxSends, elapsedMs: Date.now() - started,
      estimatedPoolSize, verifiedShownCount: shownCount, stopReason: stopReason() || undefined,
      usage, attempts: attempts.map(attempt => ({ ...structuredClone(attempt),
        providerRequests: requests.filter(row => row.attempt === attempt.attempt).map(row => ({
          provider: row.provider, status: row.status, outcome: row.outcome || 'pending',
          startedMs: row.started - started, latencyMs: row.latencyMs ?? null, rateFailure: row.rateFailure
        })),
        sends: Object.fromEntries(['ignav', 'nuitee'].map(provider => [provider,
          requests.filter(row => row.provider === provider && row.attempt === attempt.attempt).length])),
        hotelOutcome: hotelOutcome(attempt, requests.filter(row => row.provider === 'nuitee' && row.attempt === attempt.attempt)) })),
      ...(grace ? { staysGraceMs: grace, graceUsedMs: graceUsed } : {}) };
  }

  return { verify, run, remainingSends, remainingMs, stopReason, snapshot, close() { clearTimeout(timer); cancelPending('cancelled'); controller.abort(); } };
}

function stableVisitorSeed(query = {}) {
  const visitor = [query.varietySeed, query.visitorId, query.gid].find(value =>
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value));
  const identity = visitor || JSON.stringify([query.origin, query.currency, query.budget, query.departureDate,
    query.returnDate, query.month, query.adults, query.children, query.rooms]);
  return createHash('sha256').update(`gv-variety-v1:${identity}`).digest('hex').slice(0, 24);
}

// GV-REC-WEEK1 (FARE_MAP_STABLE_RESULTS=on, off by default): the same search on the same UTC day gets
// the same seed for every visitor, so the first page does not change between identical searches.
// The visitor id is ignored on purpose; "Show other trips" still rotates through unseen routes.
function stableSearchSeed(query = {}, now = Date.now()) {
  const day = new Date(Number(now) || Date.now()).toISOString().slice(0, 10);
  const identity = JSON.stringify([String(query.origin || '').trim().toLowerCase(), String(query.currency || '').toUpperCase(),
    query.budget, query.departureDate, query.returnDate, query.month, query.adults, query.children, query.rooms, day]);
  return createHash('sha256').update(`gv-stable-v1:${identity}`).digest('hex').slice(0, 24);
}

module.exports = { likelyFirstOn, unlikelyToPrice, staysGraceMs, hotelOutcome, POLICY_VERSION, DEFAULT_DEADLINE_MS, DEFAULT_MAX_SENDS, budgetMinor, verificationStage1Enabled, verificationBudget, budgetHardeningOn, torontoPolicy, fallbackTiersOn, availabilityFirstOn, rescueFactors, projectedLive, projectedUse, rescueConfidence,
  confirmedFlightFloorMinor, liveStayCosts, createVerificationSession, stableVisitorSeed, stableSearchSeed };
