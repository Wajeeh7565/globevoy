'use strict';
// Candidate source: the opportunity catalogue decides WHICH destination groups the existing
// fare-map optimizer may plan; the optimizer still builds, prices and ranks the tours. The
// response therefore has the optimizer's exact contract (tours, pool, roleCandidates,
// diagnostics, the 10% reserve, presentation and providerVerificationRequired), and the
// existing live verification in generated-tour.js (Ignav flights, Nuitee private rooms, the
// shared provider-send meter, the protected-budget gates) runs on it unchanged.
//
// Off by default: FARE_MAP_OPPORTUNITY_CATALOGUE=on enables it. When the flag is off this
// module is never called (generated-tour.js keeps its original call). When on but no usable
// catalogue exists for the origin, or the restricted search returns nothing, the regular
// optimizer search runs as before and the reason is reported in diagnostics.
//
// Shuffle history: the page already sends seenRoutes / diversityExcludedRoutes (ordered city
// ids). Groups the visitor has seen, plus groups that failed live verification
// (failedRoutes, echoed back from diagnostics.opportunityCatalogue.failedRoutes), are
// excluded by unordered city set until the catalogue has no unseen alternatives left.
const engine = require('./opportunity-engine');
const { currencyToUsdRate } = require('../pricing/budget-presentation');
const { normalizeParty } = require('../pricing/traveller-pricing');

const FLAG = 'FARE_MAP_OPPORTUNITY_CATALOGUE';
const DEFAULT_GROUPS = 40;

function enabled(env = process.env) { return String(env[FLAG] || '').trim().toLowerCase() === 'on'; }
function setting(env, name, def, lo, hi) { const v = Number(env[name]); return Number.isFinite(v) && v >= lo && v <= hi ? v : def; }

function parseList(raw) { if (Array.isArray(raw)) return raw; try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return String(raw || '').split(',').filter(Boolean); } }
// Ordered route key (as generated-tour.js tripKey) -> engine group id (unordered city set).
function groupIdOfRoute(route) { const ids = String(route).toLowerCase().split(/[>+]/).map(s => s.trim()).filter(Boolean); return ids.length ? engine._internal.hash(ids.sort().join('+')) : null; }
function tourRouteKey(t) { return (t?.stops || []).map(st => String(st.cityId || st.city || '').toLowerCase()).join('>'); }

function history(query = {}) {
  const shown = [...parseList(query.diversityExcludedRoutes), ...parseList(query.seenRoutes)].map(groupIdOfRoute).filter(Boolean);
  const failed = parseList(query.failedRoutes).map(groupIdOfRoute).filter(Boolean);
  return { shown, failed, excluded: [...new Set([...shown, ...failed])] };
}

// Selected variants -> fares in the collector's own shapes: monthly legs as F# partition
// rows (readRoutes), daily legs as D# date rows (routeDates / legDates).
function faresFor(selection) {
  const monthly = new Map(), daily = new Map(), seen = new Set();
  for (const s of selection) for (const v of s.group.variants.values()) for (const l of v.legs) {
    const date = engine._internal.isoDay(l.day), month = date.slice(0, 7), id = l.from + l.to + date + l.daily;
    if (seen.has(id)) continue; seen.add(id);
    const row = { origin: l.from, destination: l.to, month, departureDate: date, priceUsd: l.priceUsd, stops: l.stops, durationMinutes: l.minutes, observedAt: new Date(l.observedAt).toISOString(), source: l.daily ? 'travelpayouts-month-matrix' : 'travelpayouts-cached' };
    const map = l.daily ? daily : monthly, key = l.daily ? `${l.from}>${l.to}|${month}` : `${l.from}|${month}`;
    if (!map.has(key)) map.set(key, []); map.get(key).push(row);
  }
  return { monthly, daily };
}

function plusMonth(date) { const d = new Date(Date.parse(date.slice(0, 10) + 'T00:00:00Z') + 31 * 86400000); return d.toISOString().slice(0, 7); }

let rowIndex = null;
function registryRow(code, I) {
  if (!rowIndex) { rowIndex = new Map(); for (const r of I.rows().filter(I.eligible)) { const c = I.code(r); if (c && !rowIndex.has(c)) rowIndex.set(c, r); } }
  return rowIndex.get(code) || null;
}
function edge(l) {
  const date = engine._internal.isoDay(l.day);
  return { origin: l.from, destination: l.to, month: date.slice(0, 7), departureDate: date, priceUsd: l.priceUsd, monthCheapestUsd: l.priceUsd, stops: l.stops, durationMinutes: l.minutes, observedAt: new Date(l.observedAt).toISOString(), source: l.daily ? 'travelpayouts-month-matrix' : 'travelpayouts-cached' };
}

const LONG_HAUL_KM = 5500, LONG_HAUL_MIN = 15 * 60;
function arrivalAdjusted(tour, v) {
  const stops = (tour.stops || []).map((st, i) => {
    const leg = tour.legs?.[i] || {}, cached = v.legs[i] || {};
    const late = Number(leg.distanceKm) >= LONG_HAUL_KM || Number(cached.minutes) >= LONG_HAUL_MIN;
    return late ? { ...st, nights: Math.max(0, Number(st.nights) - 1) } : st;
  });
  return { ...tour, stops, totalNights: stops.reduce((n, st) => n + (Number(st.nights) || 0), 0) };
}

// Verification cost and risk of one planned state, used only to ORDER candidates so the
// shared provider-send budget goes first to trips most likely to pass:
//   sends     Ignav legs + Nuitee stays the check will need (fewer first),
//   evidence  share of legs whose stops and duration the collector reported (daily rows),
//   headroom  planned cost below the protected 90% (live prices run above cached ones).
// No price calibration is used; headroom is cached-cost slack only.
function verificationPriority(st, spendable) {
  const legs = st.edges.length, stays = st.cities.length, sends = legs + stays;
  const evidence = st.edges.filter(e => Number.isFinite(e.stops) && Number.isFinite(e.durationMinutes)).length / legs;
  const headroom = Math.max(0, 1 - st.cost / spendable);
  const score = 0.4 * Math.min(1, headroom / 0.25) + 0.3 * evidence + 0.3 * Math.max(0, 1 - (sends - 3) / 4);
  return { sends, evidence: Math.round(evidence * 100) / 100, headroom: Math.round(headroom * 1000) / 1000, score: Math.round(score * 1000) / 1000 };
}

// Optimizer-native planning state for one catalogue variant: the tour is built by the
// optimizer's own makeTour (same hotel quote, traveller pricing, reserve and presentation as
// a beam-search tour); cost is the stricter of the optimizer tour total and the catalogue's
// Price-Index-level estimate, so the protected-budget rule is never looser than either.
function stateFor(sel, v, ctx) {
  const { I, origin, budgetUsd, query, options, party } = ctx;
  const cities = v.order.map(c => registryRow(c, I)); if (cities.some(c => !c)) return null;
  const edges = v.legs.map(edge), key = 'opp-' + sel.group.id + '-' + v.legs[0].day;
  const state = { key, cities, edges };
  const tour = I.makeTour(state, origin, budgetUsd, query, { accommodationProvider: options.accommodationProvider, now: ctx.now, durationChoices: [v.legs.at(-1).day - v.legs[0].day] });
  if (!tour) return null;
  // The live path rejects tours that fail the route-feasibility guard only AFTER flight checks;
  // apply the same guard first so such candidates never consume provider sends.
  // Evaluated on the itinerary as the live check will see it: a long-haul leg (>= 5,500 km or
  // >= 15 h) lands the next day, so that stay loses a night (same convention as the live
  // arrival rule). Catches travel-burden rejections that would otherwise cost flight sends.
  if (ctx.guard) { const g = ctx.guard(arrivalAdjusted(tour, v), query); if (!g.accepted) { ctx.guardRejected.push(String((g.reasons || [])[0] || 'guard').replace(/:.*$/, '')); return null; } }
  const catalogueUsd = engine.variantCost(v, party, null, 'cached');
  tour.selectionSource = 'opportunity-catalogue';
  tour.fareMap = { ...tour.fareMap, opportunity: { groupId: sel.group.id, tier: sel.tier, priceTiers: ctx.priceTiers, cachedEstimateNotBookable: true, variants: sel.group.variants.size, ...(v.passed ? { checkedBefore: true, ...(v.lands ? { landingDates: v.lands.map((n, i) => engine._internal.isoDay(v.legs[i].day + n)) } : {}) } : {}) } };
  const st = { key, cities, edges, tour, cost: v.passed ? catalogueUsd : Math.max(Number(tour.estimatedTotalUsd) || 0, catalogueUsd), estimatedDate: 0, preferencePenalty: 0, detour: 1 };
  st.priority = verificationPriority(st, ctx.spendable);
  tour.fareMap.opportunity.verificationPriority = st.priority;
  return st;
}

// query: the request as generated-tour.js receives it. options: the optimizer options.
// deps: {optimizer, loadCatalogue(originText) -> catalogue|null|{expired}, env}
// Same trips, with the first ones sharing no city where possible; the given order decides everything else.
function spread(trips, first = 6) {
  const rest = trips.slice(), front = [], ids = t => (t.stops || []).map(st => st.cityId);
  while (rest.length && front.length < first) { const used = new Set(front.flatMap(ids)), i = rest.findIndex(t => !ids(t).some(x => used.has(x))); front.push(rest.splice(Math.max(0, i), 1)[0]); }
  return [...front, ...rest];
}

// Trips whose set of cities is not in the list yet, each set once.
function otherTrips(list, more) {
  const key = t => (t.stops || []).map(st => st.cityId).sort().join('+'), have = new Set(list.map(key));
  return more.filter(t => { const k = key(t); if (!k || have.has(k)) return false; have.add(k); return true; });
}

async function search(query, options = {}, deps = {}) {
  const optimizer = deps.optimizer || require('../fare-map/fare-map-optimizer');
  const I = optimizer._internal, env = deps.env || options.env || process.env;
  // The regular search supplies the response envelope (requested, policies, diagnostics)
  // and is the fallback whenever the catalogue cannot serve the request.
  const base = await optimizer.search(query, options);
  const fallback = (reason, extra = {}) => { base.diagnostics = { ...(base.diagnostics || {}), opportunityCatalogue: { used: false, reason, ...extra } }; return base; };
  if (!base?.requested) return fallback('optimizer-returned-no-request');
  const spendable = Number(base.requested.usableTripBudgetUsd), budgetUsd = Math.round(spendable / 0.9);
  const p = normalizeParty(query), party = { adults: p.flightFareUnits || p.adults || 1, rooms: p.rooms || 1 };
  let catalogue;
  try { catalogue = await deps.loadCatalogue(query.origin || query.originCode, query, { budgetUsd, adults: party.adults, now: options.now || Date.now() }); } catch (e) { return fallback('catalogue-load-error:' + (e.code || e.message)); }
  if (!catalogue) return fallback('no-catalogue-for-origin');
  if (catalogue.expired) return fallback('catalogue-expired');
  if (!(spendable > 0)) return fallback('invalid-budget');
  const h = history(query), groups = setting(env, 'FARE_MAP_OPPORTUNITY_GROUPS', DEFAULT_GROUPS, 3, 200);
  const priceTiers = catalogue.manifest?.priceTiers || (catalogue.model ? 'experimental-unvalidated' : 'uncalibrated');
  // Price-sensitivity tiers are experimental until validated against live outcomes: selection
  // uses cached costs only (model withheld); the tier is computed separately for diagnostics.
  const pick = engine.retrieve({ ...catalogue, model: null }, { budgetUsd, party, seen: h.shown, failed: h.failed,
    pageSize: groups, minUnseen: String(query.shuffle) === '1' ? 0 : 3, targetBand: env.FARE_MAP_TARGET_BAND || '85-90' });
  if (catalogue.model) for (const sel of pick.page) sel.tier = engine.scoreGroup({ ...sel.group, variants: new Map([['x', sel.variant]]) }, { spendUsd: spendable, party }, catalogue.cities, catalogue.model)?.tier || 'cached-only';
  const origin = require('../routing/global-route-graph').resolveAnyOrigin(query.origin || query.originCode);
  const ctx = { I, origin, budgetUsd, query, options, party, now: options.now || Date.now(), priceTiers, spendable, guard: deps.guard === undefined ? require('../routing/route-feasibility').evaluateTour : deps.guard, guardRejected: [] };
  const states = [];
  for (const sel of pick.page) { const st = stateFor(sel, sel.variant, ctx); if (st && st.cost <= spendable) states.push(st); }
  const info = { version: catalogue.manifest?.version, builtAt: catalogue.manifest?.builtAt, priceTiers, tier: 'cached-estimate-not-bookable', selectedGroups: pick.page.length, plannedGroups: states.length, eligibleGroups: pick.eligible, unseenGroups: pick.unseen, cycleRestarted: pick.cycleRestarted, excludedShown: h.shown.length, excludedFailed: h.failed.length, preVerificationGuardRejected: ctx.guardRejected.length, guardReasons: ctx.guardRejected.reduce((a, r) => (a[r] = (a[r] || 0) + 1, a), {}) };
  if (!states.length) return fallback('no-catalogue-opportunity-fits', { attempt: info });
  const originCC = String(origin.countryCode || '').toUpperCase(), budgetSettings = { abroadFirst: budgetUsd >= opt(optimizer).MULTI_CITY_FROM_USD, multiCountry: true };
  const roleCandidates = I.roleCandidates(states, spendable, { variants: false, explore: false, lowest: states, origin, originCountry: originCC, preferAbroad: true });
  const pool = I.buildPool(states, spendable, { env, ...budgetSettings, variants: false, explore: false, origin, originCC, multiCity: true, size: Number(options.poolSize) || 20 });
  // Verification order: the optimizer's pool order (diversity, Best Use) within three priority
  // bands, so the shared send budget is spent on likely passes first. Band 0: priority >= 0.6;
  // band 1: >= 0.4; band 2: the rest. The pool's membership is unchanged.
  const band = t => { const p = t.fareMap?.opportunity?.verificationPriority?.score; return p == null ? 1 : p >= 0.6 ? 0 : p >= 0.4 ? 1 : 2; };
  pool.sort((a, b) => band(a) - band(b) || (a.poolRank || 0) - (b.poolRank || 0));
  // Trip bank: trips that passed a full check go first, those covering more than one country before the rest. Among equals
  // each visitor gets their own stable order, so the same few trips are not shown to everybody.
  const banked = t => t.fareMap?.opportunity?.checkedBefore === true;
  if (pool.some(banked)) {
    const seed = require('../live-fares/verification-session').stableVisitorSeed(query) || '', turn = t => engine._internal.hash(seed + '|' + tourRouteKey(t));
    const lands = t => new Set((t.stops || []).map(st => st.countryCode)).size > 1 ? 0 : 1;
    // What the traveller said they enjoy (query.interests, e.g. "beach,food"): the average score of the trip's cities for those
    // themes, in whole points, so near-equal trips still rotate.
    const themes = String(query.interests || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean).slice(0, 6), score = require('./opportunity-world').themeScore;
    const taste = t => themes.length ? Math.round((t.stops || []).reduce((n, st) => n + themes.reduce((m, k) => m + score(st.cityId, k), 0) / themes.length, 0) / t.stops.length) : 0;
    pool.sort((a, b) => (banked(a) ? 0 : 1) - (banked(b) ? 0 : 1) || (banked(a) ? lands(a) - lands(b) || taste(b) - taste(a) || turn(a).localeCompare(turn(b)) : 0));
    // The first ones share no city with each other where possible, so one page does not offer the same trip twice in other words.
    const others = pool.filter(t => !banked(t)); pool.splice(0, pool.length, ...spread(pool.filter(banked)), ...others);
  }
  // Verification Stage 1 (Toronto pilot: one shared send cap per page): after the lead, put
  // first the candidates whose checks fit what the cap leaves for the remaining cards, so the
  // meter is not spent on one 3-city check and leaves no room for the next card.
  const vs = require('../live-fares/verification-session');
  // Also for any page under the shared budget (FARE_MAP_VERIFICATION_BUDGET).
  const shared = vs.verificationBudget(env), pilotPage = options.verificationPool && vs.torontoPolicy(query, base.requested?.origin, env);
  if (!pool.some(banked) && (pilotPage || (shared && /^(1|true|yes)$/i.test(String(query.pool || ''))))) {
    const cap = Number(deps.liveCheckMaxSends ?? options.liveCheckMaxSends) || shared?.sends || Number(vs.DEFAULT_MAX_SENDS) || 20, want = 3;
    const sendsOf = t => t.fareMap?.opportunity?.verificationPriority?.sends ?? ((t.legs || []).length + (t.stops || []).length);
    const head = pool.splice(0, 1), per = (cap - (head[0] ? sendsOf(head[0]) : 0)) / (want - 1);
    const fit = pool.filter(t => sendsOf(t) <= per), rest = pool.filter(t => sendsOf(t) > per);
    pool.splice(0, pool.length, ...head, ...fit, ...rest);
    info.stage1SendBudget = { cap, scope: pilotPage ? 'toronto-pilot' : 'shared-budget', perRemainingCard: Math.round(per * 10) / 10, fitting: fit.length };
  }
  pool.forEach((t, i) => { t.poolRank = i + 1; });
  const byCost = states.slice().sort((a, b) => a.cost - b.cost || a.key.localeCompare(b.key));
  const alternatives = byCost.slice(1).map(s => ({ ...s, preferencePenalty: s.cities.reduce((n, c) => n + (byCost[0].cities.some(x => I.code(x) === I.code(c)) ? 75 : 0), 0) }));
  const tours = [byCost[0], ...I.pickDiverse(alternatives, 2)].map((s, i) => ({ ...s.tour, tourRole: ['lowest-cost', 'best-balance', 'most-memorable'][i], tourRoleLabel: ['Lowest cost', 'Diverse alternative', 'Another route idea'][i] }));
  // Few catalogue groups fit (low budgets, sparse origins): top up with the regular search's
  // own trips so the page never has fewer candidates than without the catalogue.
  const minGroups = setting(env, 'FARE_MAP_OPPORTUNITY_MIN_GROUPS', 8, 0, 50), size = Number(options.poolSize) || 20;
  let toppedUp = 0;
  // GV-TRIP-BANK-PROD-001 (FARE_MAP_TRIP_BANK_ORDER=protect; not part of the live tests): the normal search's best trips through
  // more than one country go ahead of banked trips that stay in one country, so a surer trip does not push out a richer one.
  const abroad = t => new Set((t.stops || []).map(st => st.countryCode)).size > 1;
  if (deps.protectV55 && pool.some(banked) && pool.filter(t => banked(t) && abroad(t)).length < 3) {
    const richer = otherTrips(pool, (base.pool || []).filter(t => abroad(t) && !h.excluded.includes(groupIdOfRoute(tourRouteKey(t))))).slice(0, 3).map(t => ({ ...t, fareMap: { ...t.fareMap, protectedV55: true } }));
    const at = pool.findIndex(t => !(banked(t) && abroad(t))); pool.splice(at < 0 ? pool.length : at, 0, ...richer);
    pool.forEach((t, i) => { t.poolRank = i + 1; }); info.protectedV55 = richer.length;
  }
  if (states.length < minGroups) {
    const have = new Set(pool.map(t => groupIdOfRoute(tourRouteKey(t))));
    for (const t of base.pool || []) { if (pool.length >= size) break; const id = groupIdOfRoute(tourRouteKey(t)); if (!have.has(id) && !h.excluded.includes(id)) { have.add(id); pool.push({ ...t, poolRank: pool.length + 1 }); toppedUp++; } }
    if (roleCandidates && base.roleCandidates) for (const [role, list] of Object.entries(base.roleCandidates)) roleCandidates[role] = [...(roleCandidates[role] || []), ...list.filter(t => !(roleCandidates[role] || []).some(x => tourRouteKey(x) === tourRouteKey(t)))];
  }
  // GV-REC-EXPLORE-011: with a trip bank, Explore More is offered every other checked trip and the normal search's own trips as
  // well, not only what is left of this short list. Used for Explore alone; the featured trips come from the list as before.
  const explorePool = pool.some(banked) ? otherTrips(pool, [...states.map(s => s.tour), ...(base.pool || [])]) : null;
  return { ...base, tours, pool, ...(explorePool?.length ? { explorePool } : {}), ...(roleCandidates ? { roleCandidates } : {}), reason: null, diagnostics: { ...(base.diagnostics || {}), opportunityCatalogue: { used: true, ...info, optimizerPoolReplaced: (base.pool || []).length, toppedUpFromOptimizer: toppedUp } } };
}
function opt(o) { return { MULTI_CITY_FROM_USD: Number(o.MULTI_CITY_FROM_USD) || 1500 }; }

// After live verification: the routes whose checks failed, for the page to echo back as
// failedRoutes so Shuffle does not offer them again.
function failedRoutes(checkedTours = [], acceptedTours = []) {
  const ok = new Set(acceptedTours.map(tourRouteKey));
  return [...new Set(checkedTours.map(tourRouteKey).filter(k => k && !ok.has(k)))];
}

// Cached loader for a Lambda container: one catalogue per origin, reloaded after reloadMs.
function cachedLoader(store, { resolveOrigin, reloadMs = 15 * 60000, now = () => Date.now() } = {}) {
  const cache = new Map();
  return async originText => {
    const origin = resolveOrigin(originText); if (!origin) return null;
    const hit = cache.get(origin.homeCode);
    if (hit && now() - hit.at < reloadMs) return hit.value;
    const value = await store.load(origin.homeCode, { now: now() });
    cache.set(origin.homeCode, { at: now(), value }); return value;
  };
}

// Default loader for a Lambda: S3 bucket from FARE_MAP_OPPORTUNITY_BUCKET (prefix
// FARE_MAP_OPPORTUNITY_PREFIX, default "opportunities"); none configured -> no catalogue.
let defaultLoaderCache = null;
function defaultLoader(env = process.env) {
  const bucket = String(env.FARE_MAP_OPPORTUNITY_BUCKET || '').trim();
  if (!bucket) return async () => null;
  if (defaultLoaderCache?.bucket === bucket) return defaultLoaderCache.load;
  const S = require('./opportunity-catalogue-store'), W = require('./opportunity-world');
  const store = S.catalogueStore(S.s3Backend({ bucket }), { prefix: String(env.FARE_MAP_OPPORTUNITY_PREFIX || 'opportunities') });
  defaultLoaderCache = { bucket, load: cachedLoader(store, { resolveOrigin: W.resolveOrigin }) };
  return defaultLoaderCache.load;
}

module.exports = { spread, otherTrips, defaultLoader,  FLAG, enabled, search, history, groupIdOfRoute, tourRouteKey, failedRoutes, faresFor, cachedLoader };
