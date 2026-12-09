'use strict';
// GV-ANALYTICS-V1 (Schema v1 / v1.1): two DynamoDB tables, Users and Searches.
//
// Off unless the Lambda setting GV_ANALYTICS=on. Every write is best-effort with a short
// timeout: analytics can never fail, slow or change a search response.
//
// Searches row (globevoy-analytics-searches, key searchId):
//   searchId  s_ + sha256(page sid)[0..24]; the results page sends its random per-page sid
//             with the search, the identify call and every feedback event, so they all
//             land on one row whatever order they arrive in.
//   userId    g_<guest id> until a verified signed-in identify call sets u_<HMAC(sub)>.
//   recommendations[], events[], bookingClicks[] appended; budget stored as a range only.
// Users row (globevoy-analytics-users, key userId): totals only, signed-in users only.
// Never stored: names, raw Cognito sub, exact budget, IP, headers, tokens, passwords.
// Email (GV-ANALYTICS-EMAIL, off unless GV_ANALYTICS_STORE_EMAIL=on): the Users row may hold the
// account's email, read server-side from Cognito for the verified token's user and only when
// Cognito marks it email_verified. Never taken from the request body. Not marketing consent.

const crypto = require('node:crypto');

const DAY = 86400;
const BANDS = [[1500, 'under_1500'], [2000, '1500_2000'], [3000, '2000_3000'], [4000, '3000_4000'], [5000, '4000_5000'], [7500, '5000_7500'], [10000, '7500_10000'], [15000, '10000_15000'], [Infinity, 'over_15000']];
const CAD_PER = { CAD: 1, USD: 1.36, EUR: 1.47, GBP: 1.72, AUD: 0.9 };
const ACTIONS = new Set(['impression', 'view', 'select', 'save', 'unsave', 'like', 'dislike', 'shuffle', 'show_other', 'book_click', 'partner_click', 'search_outcome']);
const BROWSER_OUTCOMES = new Set(['results', 'empty', 'api_error', 'timeout', 'cache_hit']);
const ROLES = /^[a-z-]{2,30}$/;

// The commit this package was built from (launch-manifest.json, written by the packager),
// so every row says exactly which code ranked it. Costs no Lambda setting space.
let manifestVersion;
function algorithmVersion(env) {
  if (env.GV_ALGORITHM_VERSION) return String(env.GV_ALGORITHM_VERSION).slice(0, 60);
  if (manifestVersion === undefined) {
    try { const m = require('../../launch-manifest.json'); manifestVersion = m.sourceCommit ? 'main-' + String(m.sourceCommit).slice(0, 7) : null; } catch (_) { manifestVersion = null; }
  }
  return manifestVersion || String(env.AWS_LAMBDA_FUNCTION_VERSION || 'unknown').slice(0, 60);
}

function config(env = process.env) {
  if (String(env.GV_ANALYTICS || '').toLowerCase() !== 'on') return null;
  return Object.freeze({
    searches: env.GV_ANALYTICS_SEARCHES_TABLE || 'globevoy-analytics-searches',
    users: env.GV_ANALYTICS_USERS_TABLE || 'globevoy-analytics-users',
    secretId: env.GV_ANALYTICS_SECRET_ID || 'globevoy/analytics-hash-key',
    storeEmail: String(env.GV_ANALYTICS_STORE_EMAIL || '').toLowerCase() === 'on',
    retentionDays: Math.min(400, Math.max(1, Number(env.GV_ANALYTICS_RETENTION_DAYS) || 396)),
    algorithmVersion: algorithmVersion(env),
    region: env.AWS_REGION || 'us-east-2'
  });
}

const sha = (s, n = 24) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, n);
const validSid = s => /^[A-Za-z0-9-]{16,64}$/.test(String(s || ''));
const searchIdFor = sid => validSid(sid) ? 's_' + sha('gv-search:' + sid) : null;
const guestIdFor = gid => validSid(gid) ? 'g_' + sha('gv-guest:' + gid, 20) : 'g_unknown';
function lineage(query, searchId) {
  if (String(query.shuffle) !== '1') return {};
  const parent = searchIdFor(query.parentSid);
  return { isShuffle: true, ...(parent && parent !== searchId ? { parentSearchId: parent } : {}) };
}
function budgetBand(budget, currency) {
  const b = Number(budget), r = CAD_PER[String(currency || 'CAD').toUpperCase()];
  if (!(b > 0) || !r) return 'unknown';
  const cad = b * r;
  return BANDS.find(([max]) => cad < max)[1];
}
const bandIndex = b => BANDS.findIndex(x => x[1] === b);
function originCode(q = {}) {
  const m = String(q.origin || '').toUpperCase().match(/\(([A-Z]{3})\)\s*$/) || String(q.originCode || q.origin || '').toUpperCase().match(/^([A-Z]{3})$/);
  return m ? m[1] : 'unknown';
}
function travellers(q = {}) {
  const n = k => Math.min(9, Math.max(0, Math.floor(Number(q[k]) || 0)));
  return { adults: Math.max(1, n('adults') || n('passengers') || 1), children: n('children'), rooms: Math.max(1, n('rooms') || 1) };
}
const num = v => Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null;
// Like num, but a missing value stays null (num(null) is 0).
const numOrNull = v => v == null || v === '' ? null : num(v);
const str = (v, n = 80) => v == null ? null : String(v).replace(/[\u0000-\u001f]/g, '').slice(0, n);

/** One entry per trip returned: the planner's estimate AND the live-verified quote the page
 *  shows (same response; nothing is re-requested). Prices in the display currency are the
 *  exact amounts on screen. Per-leg and per-hotel planner estimates are overwritten by the
 *  live quote in the response, so the planner estimate is kept for the whole trip
 *  (fareMap.scoreEvidence.costUsd) and per candidate in `candidates`. */
function recommendation(tour, searchId, position) {
  const role = ROLES.test(String(tour.tourRole || '')) ? tour.tourRole : 'none';
  const cities = (tour.cities && tour.cities.length ? tour.cities : tour.stops || []).slice(0, 9);
  const legs = (tour.legs || []).slice(0, 10);
  const db = tour.displayBudget || {}, li = db.lineItems || {};
  const budget = Number(tour.totalBudgetUsd);
  // Planned prices: the current engine's scored cost, else the planned totals the live step kept (both engines;
  // GV-REC-V2 trips have no scoreEvidence), so planned vs verified is comparable for every trip.
  const pt = tour.plannedTotals || tour.plannerV2?.planned || {};
  const plannedUsd = numOrNull(tour.fareMap?.scoreEvidence?.costUsd ?? pt.totalUsd);
  const engine = tour.selectionEngine === 'planner-v2' || tour.selectionSource === 'planner-v2' ? 'planner-v2' : 'current';
  const v2 = tour.plannerV2 || null;
  const verifiedUsd = num(tour.estimatedTotalUsd);
  const rating = h => { const r = Number(h?.rating ?? h?.reviewScore ?? h?.costEvidence?.quality?.reviewScore); return r > 0 ? num(r) : null; };
  const stays = cities.map((c, i) => {
    const h = c.hotel || {}, live = h.nuiteeLiveRate || {}, line = Array.isArray(li.stays) ? li.stays[i] : null;
    return {
      stop: i + 1, city: str(c.cityId || c.id, 60), nights: num(c.nights), hotel: str(h.name || h.hotelName, 100), rating: rating(h),
      verifiedUsd: num(live.totalUsd ?? h.totalStayUsd ?? h.estimatedStayUsd), live: h.livePriceVerified === true, source: str(live.sourceType || h.source || h.estimateSource, 30),
      price: line ? num(Number(line.room) + Number(line.mandatoryFees || 0)) : num(live.amount), room: line ? num(line.room) : null, fees: line ? num(line.mandatoryFees) : num(live.payAtHotelAmount),
      board: str(live.boardName, 40), refundable: live.refundableTag ? live.refundableTag !== 'NRFN' : null, provider: str(h.provider, 20)
    };
  });
  const flights = legs.map((l, i) => {
    const f = l.cheapestOneWay || {};
    return {
      leg: i + 1, from: str(l.fromCode || l.from?.code, 4), to: str(l.toCode || l.to?.code, 4), date: str(l.departureDate, 10), mode: str(l.mode || l.transportType, 12),
      carrier: str(f.carrier, 40), stops: f.stops == null ? (l.stops == null ? null : num(l.stops)) : num(f.stops), durationMin: num(f.durationMinutes ?? l.durationMinutes),
      verifiedUsd: num(l.amountUsd),
      price: Array.isArray(li.flights) && Number.isFinite(Number(li.flights[i])) ? num(li.flights[i]) : num(f.partyTotalAmountDisplay ?? f.displayPrice),
      live: l.liveFareVerified === true, source: str(f.source || l.estimateSource, 30)
    };
  });
  const allLive = flights.length > 0 && flights.filter(f => f.mode !== 'ground').every(f => f.live) && stays.every(s => s.live || !s.hotel);
  const v2Sources = Array.isArray(v2?.hotelProvenance)
    ? [...new Set(v2.hotelProvenance.map(p => p?.source).filter(Boolean))]
    : null;
  const upg = tour.upgradeEvidence || null;
  const origLive = tour.originalVerifiedBaseline || upg?.originalLive || null;
  return {
    recId: searchId + '-' + role, role, position,
    cities: cities.map(c => str(c.cityId || c.id, 60)).filter(Boolean), nights: num(tour.totalNights),
    engine, poolRank: num(tour.poolRank), poolScore: num(tour.poolScore),
    ranking: { poolRank: num(tour.poolRank), poolScore: num(tour.poolScore), v2Rank: numOrNull(v2?.v2Rank), v2RankingScore: numOrNull(v2?.rankingScore), v2PWithinLimit: numOrNull(v2?.pWithinLimit) },
    budgetUsedPct: budget > 0 && verifiedUsd > 0 ? Math.round(verifiedUsd / budget * 1000) / 10 : null,
    planned: {
      totalUsd: plannedUsd,
      flightsUsd: numOrNull(pt.flightsUsd),
      hotelsUsd: numOrNull(pt.hotelsUsd),
      ...(numOrNull(v2?.p50Usd ?? pt.p50Usd) != null ? { v2MedianUsd: numOrNull(v2?.p50Usd ?? pt.p50Usd) } : {}),
      v2PlanningUsd: numOrNull(v2?.planningUsd ?? pt.planningUsd),
      ...(v2Sources && v2Sources.length ? { hotelSources: v2Sources } : {})
    },
    verified: {
      totalUsd: verifiedUsd, flightsUsd: num(tour.totalFlightEstimateUsd), hotelsUsd: num(tour.totalHotelEstimateUsd),
      currency: str(db.currency, 3), total: num(li.exactTotal ?? db.tripEstimate), flights: num(db.flightEstimate), stays: num(db.accommodationEstimate),
      allLive, liveFlightLegs: num(tour.ignavLiveFares?.liveFlightLegCount), flightLegs: num(tour.ignavLiveFares?.flightLegCount),
      ...(origLive ? {
        originalLiveTotal: numOrNull(origLive.exactTotal),
        originalLiveTotalUsd: numOrNull(origLive.totalUsd),
        upgraded: Boolean(upg),
        ...(upg ? {
          upgradeKind: str(upg.kind, 30),
          upgradeDeltaDisplay: numOrNull(upg.priceDeltaDisplay),
          upgradeDeltaUsd: numOrNull(upg.priceDeltaUsd),
          upgradeRatingDelta: numOrNull(upg.improvements?.ratingDelta),
          upgradeGainedRefundable: num(upg.improvements?.gainedRefundableStays || 0),
          upgradeGainedBreakfast: num(upg.improvements?.gainedBreakfastStays || 0)
        } : {})
      } : {})
    },
    priceChangePct: plannedUsd > 0 && verifiedUsd > 0 ? Math.round((verifiedUsd - plannedUsd) / plannedUsd * 1000) / 10 : null,
    flights, stays, shown: allLive, propensity: 1
  };
}

// ---- DynamoDB marshalling (small, dependency-free) --------------------------------
function toAttr(v) {
  if (v === null || v === undefined) return { NULL: true };
  if (typeof v === 'boolean') return { BOOL: v };
  if (typeof v === 'number') return { N: String(v) };
  if (typeof v === 'string') return { S: v };
  if (Array.isArray(v)) return { L: v.map(toAttr) };
  if (v instanceof Set) return { SS: [...v].map(String) };
  return { M: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toAttr(x)])) };
}
function fromAttr(a) {
  if (!a) return undefined;
  if ('S' in a) return a.S; if ('N' in a) return Number(a.N); if ('BOOL' in a) return a.BOOL; if ('NULL' in a) return null;
  if ('SS' in a) return new Set(a.SS); if ('L' in a) return a.L.map(fromAttr);
  if ('M' in a) return Object.fromEntries(Object.entries(a.M).map(([k, x]) => [k, fromAttr(x)]));
}

let ddb, sm, secretCache;
function client(cfg) {
  if (!ddb) { const sdk = require('@aws-sdk/client-dynamodb'); ddb = { sdk, c: new sdk.DynamoDBClient({ region: cfg.region, maxAttempts: 2 }) }; }
  return ddb;
}
async function send(cfg, name, input, ms = 400) {
  const { sdk, c } = client(cfg);
  const controller = new AbortController(), t = setTimeout(() => controller.abort(), ms);
  try { return await c.send(new sdk[name](input), { abortSignal: controller.signal }); } finally { clearTimeout(t); }
}
async function hashKey(cfg) {
  if (secretCache) return secretCache;
  const sdk = require('@aws-sdk/client-secrets-manager');
  sm ||= new sdk.SecretsManagerClient({ region: cfg.region, maxAttempts: 2 });
  const r = await sm.send(new sdk.GetSecretValueCommand({ SecretId: cfg.secretId }));
  const key = String(r.SecretString || '').trim();
  if (key.length < 32) throw Error('analytics hash key too short');
  return (secretCache = key);
}
const userIdFor = (sub, key) => 'u_' + crypto.createHmac('sha256', key).update(String(sub)).digest('hex').slice(0, 32);

function expires(cfg, now) { return Math.floor(now / 1000) + cfg.retentionDays * DAY; }

/** The optimizer's feasible pool (up to 20) with each live check's outcome, from the response's
 *  diagnostics (pool mode) or its pool. Only feasible, in-budget trips exist here. */
function candidates(body, searchId) {
  const d = body.diagnostics || {};
  const key = t => (t.stops || t.cities || []).map(s => String(s.cityId || s.id || '').toLowerCase()).join('>');
  const returned = new Set([body.tour, ...(body.tours || [])].filter(Boolean).map(key));
  const list = Array.isArray(d.poolCandidates) ? d.poolCandidates : (Array.isArray(body.pool) ? body.pool.map(t => ({ poolRank: t.poolRank, route: key(t), nights: t.totalNights, plannedUsd: t.fareMap?.scoreEvidence?.costUsd ?? t.estimatedTotalUsd, poolScore: t.poolScore ?? t.fareMap?.score, budgetUse: t.budgetUse })) : []);
  // Candidate ids are unique per engine: both engines number their own pool from 1.
  return list.slice(0, 20).map((c, i) => ({
    candId: searchId + '-c' + (c.engine === 'planner-v2' ? 'v' : '') + (Number(c.poolRank) || i + 1), poolRank: Number(c.poolRank) || i + 1,
    engine: c.engine === 'planner-v2' ? 'planner-v2' : 'current', plannedFlightsUsd: numOrNull(c.plannedFlightsUsd), plannedHotelsUsd: numOrNull(c.plannedHotelsUsd),
    rankingScore: numOrNull(c.rankingScore), pWithinLimit: numOrNull(c.pWithinLimit),
    cities: String(c.route || '').split('>').filter(Boolean).slice(0, 9).map(x => str(x, 60)),
    nights: num(c.nights), plannedUsd: num(c.plannedUsd), poolScore: num(c.poolScore), budgetUse: num(c.budgetUse),
    liveCheck: c.checked ? str(c.checked, 60) : 'not-checked', returned: returned.has(String(c.route || '')), propensity: null
  }));
}

/** Live-check outcomes by category (from the response; e.g. fare-map-hotels-not-all-live). */
function liveChecks(d = {}) {
  const out = {};
  for (const r of (Array.isArray(d.fareMapLiveAttempts) ? d.fareMapLiveAttempts : []).slice(0, 20)) { const k = str(r, 60) || 'unknown'; out[k] = (out[k] || 0) + 1; }
  return out;
}

/** Build the Searches UpdateItem for one /api/generated-tour response. Order-independent. */
function searchUpdate(cfg, { query = {}, body = {}, responseStatus = 200, malformed = false, latencyMs, now = Date.now(), settings = {} }) {
  const searchId = searchIdFor(query.sid);
  if (!searchId) return null;
  const failedResponse = responseStatus !== 200 || malformed || body.ok === false;
  const seenT = new Set();
  const tours = failedResponse ? [] : [body.tour, ...(Array.isArray(body.tours) ? body.tours : [])].filter(t => t && !seenT.has(t.tourId || t) && seenT.add(t.tourId || t)).slice(0, 6);
  const slot = Math.max(0, Math.min(5, Number(query.slot) || 0));
  const recs = tours.map((t, i) => recommendation(t, searchId, slot + i + 1));
  const cands = candidates(body, searchId);
  const d = body.diagnostics || {};
  const att = Array.isArray(d.fareMapLiveAttempts) ? d.fareMapLiveAttempts : [];
  const failed = att.filter(a => a !== 'ok' && !/stopped/.test(String(a))).length;
  const liveParts = recs.filter(r => r.verified.allLive).length;
  const link = lineage(query, searchId);
  const stopReason = d.verification?.stopReason;
  const outcome = { type: [408, 504].includes(responseStatus) ? 'timeout' : failedResponse ? 'api_error' : tours.length ? 'results' : 'empty',
    at: new Date(now).toISOString(), status: responseStatus, trips: tours.length,
    ...(typeof stopReason === 'string' && /^verification-(deadline|provider-budget)$/.test(stopReason) ? { stopReason } : {}) };
  const v = {
    ':now': new Date(now).toISOString(), ':guest': guestIdFor(query.gid), ':false': false,
    ':origin': originCode(query), ':originText': str(query.origin, 80) || 'unknown',
    ':band': budgetBand(query.budget, query.currency), ':cur': str(String(query.currency || 'CAD').toUpperCase(), 3),
    ':trav': travellers(query), ':ver': cfg.algorithmVersion, ':settings': settings,
    ':lat': Math.round(Number(latencyMs) || 0), ':recs': recs, ':empty': [], ':n': recs.length, ':fail': failed,
    ':pe': { live: liveParts, estimated: recs.length - liveParts }, ':lc': liveChecks(d), ':lcm': { checks: num(d.poolChecks), rounds: num(d.poolRounds), spareUnused: num(d.poolSpareUnused) }, ':ttl': expires(cfg, now), ':zero': 0,
    ':exp': str(query.experimentId, 40) || 'none', ':cands': cands, ':outcomes': [outcome],
    ...(link.isShuffle ? { ':shuffle': true } : {}),
    ...(link.parentSearchId ? { ':parent': link.parentSearchId } : {})
  };
  return {
    searchId,
    input: {
      TableName: cfg.searches, Key: { searchId: { S: searchId } },
      UpdateExpression: 'SET createdAt = if_not_exists(createdAt, :now), userId = if_not_exists(userId, :guest), registered = if_not_exists(registered, :false), ' +
        'originCode = :origin, originCity = :originText, budgetBand = :band, currency = :cur, travellers = :trav, algorithmVersion = :ver, settings = :settings, ' +
        'experimentId = :exp, latencyMs = :lat, priceEvidence = :pe, liveChecks = :lc, liveCheckRounds = :lcm, recommendations = list_append(if_not_exists(recommendations, :empty), :recs), ' +
        'candidates = if_not_exists(candidates, :cands), events = if_not_exists(events, :empty), bookingClicks = if_not_exists(bookingClicks, :empty), refreshes = if_not_exists(refreshes, :zero), expiresAt = :ttl, ' +
        'serverOutcomes = list_append(if_not_exists(serverOutcomes, :empty), :outcomes)' +
        (link.isShuffle ? ', isShuffle = :shuffle' : '') +
        (link.parentSearchId ? ', parentSearchId = if_not_exists(parentSearchId, :parent)' : '') + ' ' +
        'ADD tripsShown :n, liveCheckFailures :fail',
      ExpressionAttributeValues: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toAttr(x)]))
    }
  };
}

/** Feedback event -> append to the search row (and Users totals for partner clicks). */
function parseFeedback(raw) {
  if (typeof raw !== 'string' || !raw || Buffer.byteLength(raw) > 2048) return null;
  let v; try { v = JSON.parse(raw); } catch (_) { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const searchId = searchIdFor(v.sid), action = String(v.action || '');
  if (!searchId || !ACTIONS.has(action)) return null;
  if (action === 'search_outcome') {
    if (!BROWSER_OUTCOMES.has(v.outcome)) return null;
    return { searchId, ev: { type: action, outcome: v.outcome, keptPrevious: v.keptPrevious === true },
      browserSearch: { userId: guestIdFor(v.gid), originCode: originCode(v), budgetBand: budgetBand(v.budget, v.currency),
        currency: /^[A-Z]{3}$/.test(String(v.currency || '')) ? v.currency : 'unknown', travellers: travellers(v),
        observedAt: Number.isSafeInteger(v.observedAt) ? v.observedAt : null,
        ...lineage(v, searchId) } };
  }
  const role = ROLES.test(String(v.role || '')) ? v.role : 'none';
  const ev = { type: action, recId: searchId + '-' + role, role, position: Number.isInteger(Number(v.rank)) && v.rank >= 1 && v.rank <= 9 ? Number(v.rank) : null };
  if (action === 'impression') {
    ev.live = ['live', 'estimate'].includes(v.live) ? v.live : null;
    ev.value = num(v.value) != null && v.value > 0 && v.value < 1e6 ? num(v.value) : null;
    ev.currency = /^[A-Z]{3}$/.test(String(v.currency || '')) ? v.currency : null;
  }
  if (action === 'partner_click') {
    ev.kind = ['flight', 'hotel'].includes(v.kind) ? v.kind : 'other';
    ev.provider = str(v.provider, 40) || 'unknown';
    ev.value = num(v.value) != null && v.value > 0 && v.value < 1e6 ? num(v.value) : null;
    ev.currency = /^[A-Z]{3}$/.test(String(v.currency || '')) ? v.currency : null;
    ev.stop = Number.isInteger(Number(v.stop)) && v.stop >= 1 && v.stop <= 9 ? Number(v.stop) : null;
    ev.clickId = /^[a-z0-9]{8,40}$/.test(String(v.clickId || '')) ? v.clickId : null;
  }
  return { searchId, ev };
}
function feedbackUpdate(cfg, { searchId, ev, browserSearch }, now = Date.now()) {
  const observed = browserSearch?.observedAt;
  const at = new Date(observed != null && observed <= now && observed >= now - DAY * 1000 ? observed : now).toISOString();
  ev = { ...ev, at };
  const isClick = ev.type === 'partner_click', isShuffle = ev.type === 'show_other' || ev.type === 'shuffle';
  return {
    TableName: cfg.searches, Key: { searchId: { S: searchId } }, ReturnValues: isClick ? 'ALL_NEW' : 'NONE',
    UpdateExpression: 'SET createdAt = if_not_exists(createdAt, :now), expiresAt = if_not_exists(expiresAt, :ttl), ' +
      (browserSearch ? 'browserOutcome = :ev' : 'events = list_append(if_not_exists(events, :empty), :ev)') +
      (browserSearch ? ', userId = if_not_exists(userId, :guest), originCode = if_not_exists(originCode, :origin), budgetBand = if_not_exists(budgetBand, :band), currency = if_not_exists(currency, :currency), travellers = if_not_exists(travellers, :trav)' : '') +
      (browserSearch?.isShuffle ? ', isShuffle = :shuffle' : '') +
      (browserSearch?.parentSearchId ? ', parentSearchId = if_not_exists(parentSearchId, :parent)' : '') +
      (isClick ? ', bookingClicks = list_append(if_not_exists(bookingClicks, :empty), :ev)' : '') + (isShuffle ? ' ADD refreshes :one' : ''),
    ExpressionAttributeValues: Object.fromEntries(Object.entries({ ':now': at, ':ttl': expires(cfg, now),
      ...(browserSearch ? { ':ev': ev } : { ':empty': [], ':ev': [ev] }),
      ...(browserSearch ? { ':guest': browserSearch.userId, ':origin': browserSearch.originCode, ':band': browserSearch.budgetBand,
        ':currency': browserSearch.currency, ':trav': browserSearch.travellers } : {}),
      ...(browserSearch?.isShuffle ? { ':shuffle': true } : {}), ...(browserSearch?.parentSearchId ? { ':parent': browserSearch.parentSearchId } : {}),
      ...(isShuffle ? { ':one': 1 } : {}) }).map(([k, x]) => [k, toAttr(x)]))
  };
}

/** Users row: read, merge, write (low traffic; one row per signed-in user). */
const EMAIL = /^[^\s@<>",;:]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/;
/** Only a Cognito-verified email is accepted; anything else is dropped. */
function verifiedEmail(r) {
  if (!r || r.emailVerified !== true) return null;
  const e = String(r.email || '').trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}
function mergeUser(old = {}, { userId, guestId, tokenIat, authTime, origin, band, currency, adults, hasSearch, email }, now = Date.now()) {
  const iso = new Date(now).toISOString(), month = iso.slice(0, 7);
  const set = (s, x) => { const out = new Set(s instanceof Set ? s : []); if (x && x !== 'unknown') out.add(x); return out; };
  // A sign-in is a new Cognito auth_time. Reloads and re-sent tokens repeat the same auth_time,
  // so they are not counted. Rows written before auth_time was stored fall back to the token rule once.
  const at = Number(authTime) || 0;
  const newLogin = !old.userId || (at && old.lastAuthTime != null ? at > Number(old.lastAuthTime)
    : Number(tokenIat) > Number(old.lastTokenIat || 0));
  const minB = [old.minBudgetBand, band].filter(b => bandIndex(b) >= 0).sort((a, b) => bandIndex(a) - bandIndex(b));
  const u = {
    userId, firstSeenAt: old.firstSeenAt || iso, lastSeenAt: iso,
    lastLoginAt: newLogin ? iso : old.lastLoginAt, loginCount: (old.loginCount || 0) + (newLogin ? 1 : 0),
    lastTokenIat: Math.max(Number(old.lastTokenIat) || 0, Number(tokenIat) || 0),
    ...((at || old.lastAuthTime != null) ? { lastAuthTime: Math.max(Number(old.lastAuthTime) || 0, at) } : {}),
    rev: (Number(old.rev) || 0) + 1,
    searchCount: (old.searchCount || 0) + (hasSearch ? 1 : 0), bookingClicks: old.bookingClicks || 0,
    maxTravellers: Math.max(old.maxTravellers || 0, adults || 0),
    minBudgetBand: minB[0] || old.minBudgetBand || 'unknown', maxBudgetBand: minB.at(-1) || old.maxBudgetBand || 'unknown'
  };
  // PutItem replaces the row: carry the stored email forward; set it from a verified lookup only.
  if (email) { u.email = email; u.emailSource = 'cognito-verified'; u.emailUpdatedAt = old.email === email ? (old.emailUpdatedAt || iso) : iso; }
  else if (old.email) { u.email = old.email; u.emailSource = old.emailSource || 'cognito-verified'; if (old.emailUpdatedAt) u.emailUpdatedAt = old.emailUpdatedAt; }
  // DynamoDB string sets cannot be empty: include only non-empty ones.
  for (const [k, s] of Object.entries({ uniqueOrigins: set(old.uniqueOrigins, origin), currencies: set(old.currencies, currency), activeMonths: set(old.activeMonths, month), linkedGuestIds: set(old.linkedGuestIds, guestId !== 'g_unknown' ? guestId : null) })) if (s.size) u[k] = s;
  return u;
}

async function recordSearch(cfg, args) {
  const u = searchUpdate(cfg, args);
  if (!u) return 'skipped';
  await send(cfg, 'UpdateItemCommand', u.input);
  return 'recorded';
}

async function recordFeedback(cfg, raw, now = Date.now()) {
  const fb = parseFeedback(raw);
  if (!fb) return 'invalid';
  const r = await send(cfg, 'UpdateItemCommand', feedbackUpdate(cfg, fb, now));
  const userId = r?.Attributes?.userId?.S;
  if (fb.ev.type === 'partner_click' && userId && userId.startsWith('u_')) {
    await send(cfg, 'UpdateItemCommand', { TableName: cfg.users, Key: { userId: { S: userId } }, ConditionExpression: 'attribute_exists(userId)', UpdateExpression: 'ADD bookingClicks :one', ExpressionAttributeValues: { ':one': { N: '1' } } }).catch(() => {});
  }
  return 'recorded';
}

async function identify(cfg, event, raw, { verify, lookupEmail, now = Date.now() } = {}) {
  let body = {}; try { body = JSON.parse(raw || '{}') || {}; } catch (_) { return 'invalid'; }
  const token = await verify(event); // throws when not a valid production access token
  const key = await hashKey(cfg);
  const userId = userIdFor(token.sub, key), guestId = guestIdFor(body.gid), searchId = searchIdFor(body.sid);
  // Read-merge-write with optimistic locking on `rev`: a concurrent identify for the same user
  // fails the condition and is retried on the fresh row, so no counter update is lost and the
  // keyed userId means one row per account.
  let email = null, lookedUp = false;
  for (let attempt = 0; ; attempt++) {
    const got = await send(cfg, 'GetItemCommand', { TableName: cfg.users, Key: { userId: { S: userId } }, ConsistentRead: true });
    const old = got?.Item ? fromAttr({ M: got.Item }) : {};
    // Backfill: look the email up only while the row has none (one Cognito read per user).
    if (cfg.storeEmail && !old.email && !lookedUp && typeof lookupEmail === 'function') {
      lookedUp = true;
      try { email = verifiedEmail(await lookupEmail(token)); } catch (e) { log({ route: 'identify', email: 'lookup-failed', error: String(e?.name || 'error').slice(0, 60) }); }
    }
    const iat = Number(token.expiresAt || token.iat) || Math.floor(now / 1000);
    const merged = mergeUser(old, { userId, guestId, tokenIat: iat, authTime: token.authTime, origin: originCode(body), band: budgetBand(body.budget, body.currency), currency: str(String(body.currency || '').toUpperCase(), 3), adults: travellers(body).adults, hasSearch: !!searchId, email }, now);
    const cond = !got?.Item ? { ConditionExpression: 'attribute_not_exists(userId)' }
      : old.rev != null ? { ConditionExpression: '#rev = :rev', ExpressionAttributeNames: { '#rev': 'rev' }, ExpressionAttributeValues: { ':rev': { N: String(old.rev) } } }
      : { ConditionExpression: 'attribute_exists(userId) AND attribute_not_exists(#rev)', ExpressionAttributeNames: { '#rev': 'rev' } };
    try { await send(cfg, 'PutItemCommand', { TableName: cfg.users, Item: toAttr(merged).M, ...cond }); break; }
    catch (e) { if (e?.name !== 'ConditionalCheckFailedException' || attempt >= 3) throw e; }
  }
  if (searchId) {
    await send(cfg, 'UpdateItemCommand', {
      TableName: cfg.searches, Key: { searchId: { S: searchId } },
      UpdateExpression: 'SET userId = :u, registered = :t, guestId = :g, createdAt = if_not_exists(createdAt, :now), expiresAt = if_not_exists(expiresAt, :ttl)',
      ExpressionAttributeValues: { ':u': { S: userId }, ':t': { BOOL: true }, ':g': { S: guestId }, ':now': { S: new Date(now).toISOString() }, ':ttl': { N: String(expires(cfg, now)) } }
    });
  }
  return 'recorded';
}

const RANK_SETTINGS = ['FARE_MAP_EXPERIENCE', 'FARE_MAP_ROUTE_DATES', 'FARE_MAP_DESTINATION_DISCOVERY', 'FARE_MAP_DYNAMIC_DESTINATIONS', 'FARE_MAP_COMFORT_MODE', 'FARE_MAP_REFRESH_ROTATION'];
const settingsSnapshot = (env = process.env) => Object.fromEntries(RANK_SETTINGS.filter(k => env[k] != null).map(k => [k.replace(/^FARE_MAP_/, '').toLowerCase(), String(env[k]).slice(0, 20)]));

const bodyOf = event => event.isBase64Encoded ? Buffer.from(String(event.body || ''), 'base64').toString('utf8') : String(event.body || '');
const log = (o) => { try { console.log(JSON.stringify({ component: 'analytics_v1', ...o })); } catch (_) {} };

/** Routes for the Lambda: POST /api/trip-feedback and POST /api/analytics/identify. Always 204. */
async function handleRoute(path, event, { corsHeaders = {}, verify, lookupEmail, env } = {}) {
  const headers = { ...corsHeaders, 'Cache-Control': 'no-store', 'Access-Control-Expose-Headers': 'X-GV-Analytics' };
  const done = s => ({ statusCode: 204, headers: { ...headers, 'X-GV-Analytics': s }, body: '' });
  const method = String(event.requestContext?.http?.method || event.httpMethod || 'GET').toUpperCase();
  if (method === 'OPTIONS') return done('preflight');
  if (method !== 'POST') return done('ignored');
  const cfg = config(env);
  if (!cfg) return done('off');
  try {
    const s = path === '/api/analytics/identify' ? await identify(cfg, event, bodyOf(event), { verify, lookupEmail }) : await recordFeedback(cfg, bodyOf(event));
    return done(s);
  } catch (e) {
    log({ route: path, status: 'failed', error: String(e?.name || e?.code || 'error').slice(0, 60) });
    return done('failed');
  }
}

/** Wraps generated-tour requests, including empty and error responses. */
function wrap(handler, { env } = {}) {
  return async function analyticsHandler(event = {}, context = {}) {
    const started = Date.now();
    const effectiveEnv = env || process.env;
    const cfg = config(effectiveEnv);
    const path = event.rawPath || event.path || '';
    const query = event.queryStringParameters || {};
    const verificationAnalytics = require('./verification-analytics');
    let telemetry;
    const innerContext = cfg && path === '/api/generated-tour'
      ? Object.assign(Object.create(context), { [verificationAnalytics.CAPTURE_VERIFICATION]: value => { telemetry = value; } })
      : context;
    let result, failure;
    try { result = await handler(event, innerContext); } catch (error) { failure = error; }
    try {
      if (telemetry) console.info(JSON.stringify(verificationAnalytics.invocation({ event, context, query, env: effectiveEnv,
        algorithmVersion: cfg.algorithmVersion, searchId: searchIdFor(query.sid), status: result?.statusCode,
        latencyMs: Date.now()-started, tripBudgetBand: budgetBand(query.budget, query.currency), telemetry })));
      const method = String(event.requestContext?.http?.method || event.httpMethod || 'GET').toUpperCase();
      if (cfg && path === '/api/generated-tour' && method === 'GET' &&
          (!context.getRemainingTimeInMillis || context.getRemainingTimeInMillis() >= 600)) {
        let body = {}, malformed = result?.statusCode === 200 && !result.body;
        if (result?.body) {
          try { body = JSON.parse(result.body); if (!body || typeof body !== 'object' || Array.isArray(body)) { body = {}; malformed = true; } }
          catch (_) { malformed = true; }
        }
        const status = await recordSearch(cfg, { query, body, malformed, responseStatus: result?.statusCode || 500,
          latencyMs: Date.now() - started, settings: settingsSnapshot(effectiveEnv) });
        log({ route: path, status });
      }
    } catch (e) { log({ route: 'search', status: 'failed', error: String(e?.name || 'error').slice(0, 60) }); }
    if (failure) throw failure;
    return result;
  };
}

module.exports = { config, wrap, handleRoute, _internal: { liveChecks, candidates, algorithmVersion, budgetBand, originCode, travellers, searchIdFor, guestIdFor, userIdFor, recommendation, searchUpdate, parseFeedback, feedbackUpdate, mergeUser, verifiedEmail, toAttr, fromAttr, settingsSnapshot, resetForTests() { ddb = sm = secretCache = undefined; }, setClientForTests(x) { ddb = x; }, setKeyForTests(k) { secretCache = k; } } };
