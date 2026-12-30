'use strict';
// One simulated GlobeVoy: the search, the Explore check and the background checker of one checkout of the code, unchanged, on
// recorded fares, with a table in memory, simulated suppliers (world.cjs) and a clock that moves by itself (clock.cjs).
// V55's own answer for a request does not depend on the day or on the bank, so it is worked out once and kept on disk; every
// version starts from exactly the same answer.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), { createHash } = require('node:crypto');
const clock = require('./clock.cjs'), { createWorld, suppliers, hash } = require('./world.cjs'), { createTable } = require('./table.cjs');
const DAY = 86400000, CAD = 0.735, short = x => createHash('sha256').update(x).digest('hex').slice(0, 20);

function createSite({ root, world: worldFile, snapshot, settings, cache, seed = 1, start, planNow, flags = {}, faults, origin = 'Toronto (YYZ)' }) {
  const D = path.join(root, 'backend/services/domain') + '/';
  clock.install(start); let r = hash('random' + seed); Math.random = () => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return r / 4294967296; };
  const saved = JSON.parse(fs.readFileSync(settings, 'utf8')), key = 'benchmark'.padEnd(64, '0');
  const env = { ...saved, ENABLE_FARE_MAP_OPTIMIZER: 'true', ENABLE_GENERATED_TOUR_651A: 'true', FARE_MAP_TABLE: 'recorded', FARE_MAP_OPPORTUNITY_CATALOGUE: 'off', FARE_MAP_REQUIRE_LIVE: 'true', FARE_MAP_SHOW_ESTIMATES: 'false', FARE_MAP_OLD_ENGINE_FALLBACK: 'false',
    ENABLE_IGNAV_FLIGHTS: 'true', IGNAV_API_KEY: 'none', ENABLE_NUITEE_LIVE_STAYS: 'true', NUITEE_SECRET_ID: 'none', NUITEE_REQUIRE_FEE_EVIDENCE: 'on', NUITEE_WHITELABEL_DOMAIN: 'example.invalid', IGNAV_CALENDAR_BUCKET: '',
    AWS_LAMBDA_FUNCTION_NAME: 'globevoy-recommendations', BOOKING_EVIDENCE_SIGNING_KEY: key, IGNAV_CONTROL_TABLE: 'none', NUITEE_CONTROL_TABLE: 'none', ...flags };
  for (const [p, x] of [['IGNAV', { LINK_UNITS: '1', FARE_UNITS: '1' }], ['NUITEE', { POST_UNITS: '1' }]]) for (const [k, v] of Object.entries({ ENABLED: 'on', APPROVED: 'true', ACCOUNT: 'benchmark', PERIOD: 'monthly', PERIOD_START: '2026-12-01T00:00:00Z', DAILY: '600', BILLING: '6000', WARN_PERCENT: '50,80,95', ...x })) env[p + '_QUOTA_' + k] = v;
  for (const k of Object.keys(process.env)) if (/^(FARE_MAP|IGNAV|NUITEE|TRIP_BANK|ENABLE_|PRICE_INDEX)/.test(k)) delete process.env[k];
  Object.assign(process.env, env);

  const table = createTable({ snapshot, root }), sent = [], logs = []; let closed = {}, phase = 'search';
  const world = createWorld(worldFile, { seed, faults }), net = suppliers(world, { now: clock.now, sent: { push: x => { x.phase = phase; sent.push(x); } }, closed: p => closed[p] || null }); globalThis.fetch = net;
  const info = console.info; console.info = (...a) => { logs.push(a); }; console.warn = () => {}; // the product's own log lines are data here
  const { getGeneratedTour } = require(D + 'tours/generated-tour'), selective = require(D + 'discovery/selective'), optimizer = require(D + 'fare-map/fare-map-optimizer');

  // How sure the new version was of each Explore idea, for measuring only.
  const sure = new Map(), ideaKey = x => x.dates.join() + x.stops.map(s => s.code).join(); let C = null; try { C = require(D + 'trip-bank/compete'); } catch (_) { /* older version */ }
  if (C?.join) { const join = C.join; C.join = (...a) => { const r = join(...a); sure.clear(); if (r?.tripBank) { const g = r.tripBank.gallery; r.tripBank.gallery = (...b) => { const l = g(...b); for (const t of l) sure.set(ideaKey({ dates: t.legs.map(x => x.departureDate), stops: t.stops.map(s => ({ code: s.airportCode || s.code })) }), { p: r.tripBank.chance(t), bank: C.banked(t) }); return l; }; } return r; }; }
  // V55, worked out once per request.
  const real = optimizer.search, memo = new Map(), stamp = short(JSON.stringify([fs.statSync(snapshot).size, planNow, Object.entries(env).filter(([k]) => /^(FARE_MAP|PRICE_INDEX|HOTEL)/.test(k) && !/TRIP_BANK/.test(k)).sort()]));
  optimizer.search = async (q, o) => {
    const k = JSON.stringify(Object.fromEntries(Object.entries(q).filter(([n]) => !n.startsWith('__')).sort())), id = short(stamp + k), file = cache && path.join(cache, id + '.json.gz');
    let text = memo.get(k);
    if (!text) {
      if (file && fs.existsSync(file)) text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
      else { text = JSON.stringify(await real(q, { ...o, now: planNow })); if (file) { fs.mkdirSync(cache, { recursive: true }); const t = file + '.' + process.pid; fs.writeFileSync(t, zlib.gzipSync(text, { level: 4 })); try { fs.renameSync(t, file); } catch (_) { fs.rmSync(t, { force: true }); /* another run just wrote the same answer */ } } }
      memo.set(k, text); if (memo.size > 40) memo.delete(memo.keys().next().value);
    }
    return JSON.parse(text);
  };
  const priceIndex = new Map(table.body.priceIndex.map(x => [x.cityId, x])), hotelRatios = new Map(table.body.memory);
  const inject = extra => ({ env: process.env, dynamo: table.dynamo, fareMap: { env: process.env, readRoutes: table.readRoutes, dynamo: table.dynamo, hotelRatios, priceIndex, allowCityExpansion: true, verificationPool: true }, fareCache: false, getSecretValue: async () => JSON.stringify({ apiKey: 'prod_benchmark' }), ...extra });
  const line = t => { const cc = t.stops.map(s => String(s.countryCode || '').toUpperCase()), l = t.displayBudget?.lineItems || {}; return { c: t.stops.map(s => s.cityId), cc, n: t.stops.map(s => s.nights), usd: l.exactTotal ?? null, d: t.legs[0].departureDate }; };

  // One customer's search. q: { month, budget, adults, visitor, more }.
  async function search(q, extra = {}) {
    phase = 'search'; const from = sent.length, t0 = clock.now(); let telemetry = null, bank = null;
    const query = Object.fromEntries(Object.entries({ mode: 'generated-tour', recommendationScope: 'generated-multicity-tour', origin, currency: 'CAD', budget: q.budget, adults: q.adults, passengers: q.adults, month: q.month, children: '0', tripLength: 'auto', adaptiveDuration: 'true', dateMode: 'flexible', flexible: 'true', pool: '1', poolShow: '3', seenRoutes: '[]', visitorId: q.visitor, varietySeed: q.visitor, ...q.more }).map(([k, v]) => [k, String(v)]));
    const mark = logs.length, result = await clock.until(getGeneratedTour({ ...query, __gvRequestOrigin687B: 'https://globevoy.com' }, { includeChoices: true, anonymousWeb: true, ...inject(extra), getRemainingTimeInMillis: () => 88000 - (clock.now() - t0), onVerification: v => { telemetry = v; }, bankLog: x => { bank = JSON.parse(x); } })).catch(e => ({ error: String(e?.message || e).slice(0, 200) }));
    const cards = [...new Map([result?.tour, ...(result?.tours || [])].filter(Boolean).map(t => [t.tourId, t])).values()], mine = sent.slice(from); logs.length = mark;
    return { result, out: { ms: clock.now() - t0, reason: result?.reason || result?.error || null, trips: cards.map(line), checks: (telemetry?.attempts || []).map(a => ({ c: a.cities, ok: a.shown === true || a.reason === 'ok', why: a.reason, plan: a.planned && [a.planned.flightsUsd, a.planned.hotelsUsd, a.planned.protectedUsd], live: a.live && [Math.round(a.live.confirmedFlightMinor / 100 * CAD) || null, a.live.allStaysQuoted ? a.live.hotelsUsd : null] })), flights: mine.filter(s => s.provider === 'flights').length, stays: mine.filter(s => s.provider === 'hotels').length, bank, ideas: (result?.supplement?.explore?.ideas || []).length } };
  }
  // The customer's click on one Explore idea of that answer. EXPLORE_SENDS: another request allowance for it, to compare.
  async function click(result, idea) {
    phase = 'explore'; const from = sent.length, t0 = clock.now(), mark = logs.length, r = await clock.until(selective.handle({ rawPath: '/api/explore-selection', headers: { origin: 'https://globevoy.com', 'content-type': 'application/json' }, requestContext: { http: { method: 'POST' } }, body: JSON.stringify({ token: result.supplement.explore.token, key: idea.key }) },
      { getRemainingTimeInMillis: () => 88000 - (clock.now() - t0) }, {}, (a, b) => getGeneratedTour(a, { ...b, ...inject(), ...(process.env.EXPLORE_SENDS ? { liveCheckMaxSends: Number(process.env.EXPLORE_SENDS) } : {}), getRemainingTimeInMillis: () => 88000 - (clock.now() - t0) })));
    const b = JSON.parse(r.body), note = logs.slice(mark).find(a => a[0] === 'GV_EXPLORE_021'), mine = sent.slice(from); logs.length = mark;
    return { ok: b.ok === true, why: b.ok ? null : b.reason, code: note ? JSON.parse(note[1]).code || null : null, total: b.tour?.displayBudget?.lineItems?.exactTotal ?? null, ...(b.verified ? { over: b.verified.over / b.verified.limit } : {}), ms: clock.now() - t0, flights: mine.filter(s => s.provider === 'flights').length, stays: mine.filter(s => s.provider === 'hotels').length };
  }
  // One run of the background checker, through the website's own supplier adapters. saved: which fares it may plan with.
  let inputs = null, listed = null, only = null;
  async function build({ everyHours = 4, settings: more = {}, options, calendar = true, usage, context, kill = 0, only: part = null } = {}) {
    phase = 'builder'; only = part; const P = require(D + 'trip-bank/plan');
    // The fares do not change during a benchmark, so the trips that exist on them are listed once.
    if (!listed) { listed = new Map(); const list = P.listTrips; P.listTrips = a => { if (!listed.has(a.month)) listed.set(a.month, list(a)); const r = listed.get(a.month); return only ? { ...r, trips: r.trips.filter(only) } : r; }; }
    const I = require(D + 'trip-bank/inputs'), J = require(D + 'trip-bank/build-job'), checks = require(D + 'trip-bank/supplier-checks'), mark = logs.length, from = sent.length, t0 = clock.now(), e = { ...process.env, TRIP_BANK_BUILD: 'on', TRIP_BANK_BUILD_APPROVED: 'true', IGNAV_QUOTA_ENABLED: 'off', NUITEE_QUOTA_ENABLED: 'off', ...more };
    if (!inputs) {
      const savedRows = []; for (const [k, p] of Object.entries(table.body.packedDates || {})) { const [pair, m] = k.split('|'), [from_, to] = pair.split('>'); if (m >= '2027-01' && m <= '2027-04') for (const x of p.d.split(';')) { const [date, usd, stops, minutes] = x.split(','); if (Number(usd) > 0) savedRows.push({ from: from_, to, date, priceUsd: Number(usd), stops: stops === '' || stops == null ? null : Number(stops), durationMinutes: Number(minutes) || null, source: 'travelpayouts-month-matrix' }); } }
      for (const [k, list] of Object.entries(table.body.partitions)) { const [from_, m] = k.split('|'); if (m >= '2027-01' && m <= '2027-04') for (const r of list) if (r.departureDate) savedRows.push({ from: from_, to: r.destination, date: r.departureDate, priceUsd: r.priceUsd, stops: r.stops, durationMinutes: r.durationMinutes, source: r.source }); }
      const cells = Object.entries(world.calendar).map(([k, usd]) => { const [from_, to, date] = k.split('|'); return { from: from_, to, date, priceUsd: usd, source: 'ignav-calendar' }; }), args = { priceIndex, memory: hotelRatios, ...(options?.ids ? { ids: options.ids } : {}) };
      inputs = { args, savedRows, cells, world: new Map() };
    }
    const loadInputs = async ({ origin: o, now }) => { const k = String(calendar) + (options?.ids?.length || ''); if (!inputs.world.has(k)) inputs.world.set(k, I.world({ origin: o, saved: inputs.savedRows, calendar: calendar ? inputs.cells : [], ...inputs.args, ...(options?.ids ? { ids: options.ids } : {}) })); const w = inputs.world.get(k), at = new Date(now - DAY).toISOString(); for (const f of w.rows) f.observedAt = at; return { ...w, stayLevel: new Map(w.stayLevel) }; };
    // The first departure day every version may plan is the same: ten days after planNow.
    const minLeadDays = Math.round((planNow - clock.now()) / DAY) + 10, run = J.handler({ globevoyJob: 'trip-bank', everyHours }, context, { env: e, dynamo: table.dynamo, clock: clock.now, loadInputs, log: () => {}, options: { ...options, minLeadDays }, usage: usage || (async () => ({ start: clock.now() - DAY, end: clock.now() + 30 * DAY, limit: 1e6, used: 0, purposes: {} })),
      checkLeg: l => checks.checkLeg(l, { env: e, key: 'none', fetch: net }), checkStay: x => checks.checkStay({ ...x, city: x.city.name, country: x.city.countryCode }, { env: e, key: 'none', fetch: net }) });
    // kill: the function is stopped after so many ms, in the middle of whatever it was doing.
    const out = await clock.until(kill ? Promise.race([run, new Promise(z => { setTimeout(() => z({ ok: false, state: 'killed' }), kill); })]) : run);
    logs.length = mark; const mine = sent.slice(from); return { ...out, ms: clock.now() - t0, flights: mine.filter(s => s.provider === 'flights').length, hotels: mine.filter(s => s.provider === 'hotels').length };
  }
  return { root, D, env: process.env, sureOf: idea => sure.get(ideaKey(idea)) || null, build, table, world, sent, clock, search, click, net, setClosed: v => { closed = v; }, setPhase: v => { phase = v; }, restore: () => { console.info = info; } };
}
// The page shows ideas of several cities first, otherwise in the order given (frontend/scripts/customer-choices.js).
const pageOrder = ideas => [...ideas.filter(i => i.stops.length > 1), ...ideas.filter(i => i.stops.length < 2)];
module.exports = { createSite, pageOrder, DAY };
