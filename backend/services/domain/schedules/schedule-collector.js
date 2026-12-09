'use strict';

// GV-REC-V2-V49 task D: provider-independent schedule collection layer. NOT wired to the Lambda, a schedule or AWS.
//
// Plans airport x local-date windows (12 h by default, split further where a DST change would make a window longer
// than the provider's maximum), then collects them through a provider adapter with:
//   - a ledger of requests, API units and money, counted separately and per UTC month, plus per-window status
//     (the ledger is what makes a run resumable: a window already "ok" is never requested again);
//   - durable reservations: every paid attempt is counted and its window marked 'reserved' and the ledger saved BEFORE
//     the request is sent. A window still 'reserved' at the start of a run means an earlier run stopped between send and
//     record (crash, kill): it is reported in unresolvedReservations and never resent unless the operator releases it
//     (releaseReserved: true) after checking the provider dashboard;
//   - key headers are attached only to a URL whose protocol and host exactly match allowedHosts (https only);
//   - caps on requests, units and US$ per month, checked before every send (retries included);
//   - a kill switch (SCHEDULE_COLLECT_KILL=on) read before every send;
//   - a dry run by default. Sending needs SCHEDULE_COLLECT=on in the environment AND approved: true from the caller;
//   - a rate limiter (minimum interval between sends);
//   - bounded retries for 429, 5xx and transport errors only, each retry counted;
//   - partial-coverage tracking: every planned window ends ok, empty, failed or skipped, with a reason.
// An empty window (no flights, HTTP 204) is coverage, not proof that a route does not operate.

const { localToUtc, wall, validZone } = require('./schedule-normalize');

const DAY = 86400000;
const on = (env, name) => String(env?.[name] || '').trim().toLowerCase() === 'on';

function dates(from, to) {
  const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
const addMinutes = (local, minutes) => new Date(Date.parse(local + ':00Z') + minutes * 60000).toISOString().slice(0, 16);

// Windows cover each local day [00:00, 24:00) without overlap. The request's toLocal is the window end minus one
// minute (the provider range is inclusive); windowStartUtc/windowEndUtc are the half-open UTC interval.
function planWindows({ airports, fromDate, toDate, windowHours = 12, maxHours = 12 }) {
  if (!(windowHours > 0 && windowHours <= maxHours && 24 % windowHours === 0)) throw new Error('windowHours must divide 24 and be at most ' + maxHours);
  const windows = [];
  for (const a of airports) {
    if (!/^[A-Z]{3}$/.test(a.code || '') || !validZone(a.timeZone)) throw new Error(`airport ${a.code}: IATA code and IANA time zone required`);
    for (const d of dates(fromDate, toDate)) {
      const cuts = [];
      for (let h = 0; h < 24; h += windowHours) cuts.push([h, h + windowHours]);
      const queue = cuts.map(([s, e]) => [addMinutes(d + 'T00:00', s * 60), addMinutes(d + 'T00:00', e * 60)]);
      while (queue.length) {
        const [startLocal, endLocal] = queue.shift();
        const startUtc = localToUtc(startLocal, a.timeZone), endUtc = localToUtc(endLocal, a.timeZone);
        if ((endUtc - startUtc) / 3600000 > maxHours) {
          const mid = addMinutes(startLocal, Math.round((Date.parse(endLocal + 'Z') - Date.parse(startLocal + 'Z')) / 120000));
          queue.unshift([startLocal, mid], [mid, endLocal]);
          continue;
        }
        windows.push({ key: `${a.code}|${startLocal}`, airport: a.code, timeZone: a.timeZone, localDate: d,
          fromLocal: startLocal, toLocal: addMinutes(endLocal, -1),
          windowStartUtc: new Date(startUtc).toISOString(), windowEndUtc: new Date(endUtc).toISOString() });
      }
    }
  }
  return windows;
}

// Ledger state is plain JSON; `store` persists it ({ load(), save(state) }). memoryStore() is for tests and dry runs.
function memoryStore(initial = null) { let s = initial; return { load: () => s, save: v => { s = JSON.parse(JSON.stringify(v)); } }; }
function createLedger(store) {
  const state = store.load() || { schema: 'gv-schedule-ledger-v1', months: {}, windows: {} };
  const month = ms => new Date(ms).toISOString().slice(0, 7);
  return {
    state,
    totals: ms => state.months[month(ms)] || { requests: 0, units: 0, usd: 0, unitsUnknown: 0 },
    campaignTotals: () => Object.values(state.months).reduce((sum, row) => ({
      requests: sum.requests + row.requests, units: sum.units + row.units,
      unitsUnknown: sum.unitsUnknown + row.unitsUnknown, usd: sum.usd + row.usd
    }), { requests: 0, units: 0, unitsUnknown: 0, usd: 0 }),
    count(ms, use) {
      const m = state.months[month(ms)] ||= { requests: 0, units: 0, usd: 0, unitsUnknown: 0 };
      m.requests += 1;
      if (use.units == null) m.unitsUnknown += 1; else m.units += use.units;
      if (use.usd != null) m.usd = Number((m.usd + use.usd).toFixed(6));
    },
    window: key => state.windows[key] || null,
    mark(key, row) { state.windows[key] = { ...(state.windows[key] || {}), ...row }; },
    save: () => store.save(state)
  };
}

function capCheck(totals, use, caps) {
  if (caps.maxRequests != null && totals.requests + 1 > caps.maxRequests) return 'request-cap';
  if (caps.maxUnits != null && (use.units == null || totals.units + use.units > caps.maxUnits)) return use.units == null ? 'units-unknown' : 'unit-cap';
  if (caps.maxUsd != null && (use.usd == null || totals.usd + use.usd > caps.maxUsd + 1e-9)) return use.usd == null ? 'price-unknown' : 'usd-cap';
  return null;
}

function createRateLimiter({ minIntervalMs = 1000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  let last = -Infinity;
  let next = Promise.resolve();
  return () => {
    const slot = next.then(async () => {
      const wait = last + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      last = now();
    });
    next = slot.catch(() => {});
    return slot;
  };
}

const DONE = ['ok', 'empty'];
const isReserved = (ledger, w) => ledger.window(w.key)?.status === 'reserved';

// Exact credential destination: https, no userinfo, no explicit port, hostname equal to one allowed host.
function keyDestinationAllowed(url, allowedHosts) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && u.port === '' && (allowedHosts || []).includes(u.hostname);
}

function estimate(windows, ledger, use, { minIntervalMs = 1000, releaseReserved = false } = {}) {
  const reserved = releaseReserved ? 0 : windows.filter(w => isReserved(ledger, w)).length;
  const pending = windows.filter(w => !DONE.includes(ledger.window(w.key)?.status) && (releaseReserved || !isReserved(ledger, w)));
  return {
    windows: windows.length, alreadyCollected: windows.length - pending.length - reserved, reserved, requests: pending.length,
    units: use.units == null ? null : pending.length * use.units, usd: use.usd == null ? null : Number((pending.length * use.usd).toFixed(4)),
    minDurationSeconds: Math.round(pending.length * minIntervalMs / 1000)
  };
}

async function collect(options) {
  const { windows, adapter, fetch: fetchImpl, keyHeaders = {}, env = process.env, ledger, caps = {}, use, approved = false,
    maxRetries = 2, backoffMs = 2000, timeoutMs = 30000, maxConsecutiveFailures = 3, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), limiter = createRateLimiter({ now, sleep }),
    saveCapture = async () => {}, baseUrl, allowedHosts = null, releaseReserved = false, concurrency = 1,
    campaignCaps = null, cumulativeRetries = false, checkSend = () => null } = options;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('Invalid collector concurrency');
  const plan = estimate(windows, ledger, use, options);
  const send = on(env, 'SCHEDULE_COLLECT') && approved === true && options.dryRun !== true;
  if (!send) return { dryRun: true, reason: options.dryRun === true ? 'dry-run' : !on(env, 'SCHEDULE_COLLECT') ? 'collection-off' : 'not-approved', plan };
  if (typeof fetchImpl !== 'function') throw new Error('fetch required');
  const hasKey = Object.keys(keyHeaders).length > 0;
  if (hasKey && !Array.isArray(allowedHosts)) throw new Error('allowedHosts required when key headers are given');
  const result = { dryRun: false, plan, sent: 0, retries: 0, ok: 0, empty: 0, failed: 0, skipped: 0, stoppedBy: null, provider: null, unresolvedReservations: [] };
  // GV-V54 Phase 2: stop on refused credentials (401/403) and after maxConsecutiveFailures failed windows in a row, so a
  // bad key or an outage never spends the whole plan; every request has a timeout; the provider's rate-limit headers
  // (counts only) are kept from the last response for reconciliation with the provider dashboard.
  let consecutiveFailures = 0, blockedUntil = -Infinity;
  const collectWindow = async w => {
    if (DONE.includes(ledger.window(w.key)?.status)) return;
    if (isReserved(ledger, w) && !releaseReserved) { result.unresolvedReservations.push(w.key); return; }
    let attempt = cumulativeRetries ? (ledger.window(w.key)?.attempts || 0) : 0;
    if (attempt >= maxRetries + 1 || (cumulativeRetries && ledger.window(w.key)?.terminal)) return;
    let done = false;
    while (!done && !result.stoppedBy) {
      if (on(env, 'SCHEDULE_COLLECT_KILL')) { result.stoppedBy = 'kill-switch'; break; }
      const url = adapter.fidsUrl({ airport: w.airport, fromLocal: w.fromLocal, toLocal: w.toLocal, baseUrl });
      if (hasKey && !keyDestinationAllowed(url, allowedHosts)) throw new Error('Request host is not the allowed provider host; the key is not sent.');
      do {
        const delay = blockedUntil - now();
        if (delay > 0) await sleep(delay);
        await limiter();
      } while (blockedUntil > now() && !result.stoppedBy);
      if (result.stoppedBy) break;
      const capped = (on(env, 'SCHEDULE_COLLECT_KILL') ? 'kill-switch' : null) || checkSend(w) ||
        (campaignCaps && capCheck(ledger.campaignTotals(), use, campaignCaps)) || capCheck(ledger.totals(now()), use, caps);
      if (capped) { result.stoppedBy = capped; break; }
      // Durable reservation: counted, marked and saved before the send. If saving fails, nothing is sent.
      ledger.count(now(), use);
      ledger.mark(w.key, { status: 'reserved', reservedAt: new Date(now()).toISOString(), attempts: attempt + 1, airport: w.airport, localDate: w.localDate });
      ledger.save();
      result.sent++; if (attempt > 0) result.retries++;
      const fetchedAt = new Date(now()).toISOString();
      let status = null, body = null, error = null, retryAfterMs = 0;
      try {
        const res = await fetchImpl(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json', ...keyHeaders }, signal: AbortSignal.timeout(timeoutMs) });
        status = res.status;
        const retryAfter = res.headers?.get?.('retry-after');
        if (retryAfter) retryAfterMs = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - now());
        if (status === 429 && retryAfterMs) blockedUntil = Math.max(blockedUntil, now() + retryAfterMs);
        const limits = {};
        for (const [k, v] of (typeof res.headers?.[Symbol.iterator] === 'function' ? res.headers : [])) if (/^x-ratelimit-/i.test(k) && /^\d+$/.test(String(v))) limits[k.toLowerCase()] = Number(v);
        if (Object.keys(limits).length) result.provider = { ...limits, at: new Date(now()).toISOString() };
        if (status === 200) body = JSON.parse(await res.text());
      } catch (e) { error = e?.code || e?.name || 'transport-error'; }
      if (status === 200 && body && (Array.isArray(body.departures) || Array.isArray(body.arrivals))) {
        const records = ['departures', 'arrivals'].reduce((n, k) => n + (Array.isArray(body[k]) ? body[k].length : 0), 0);
        await saveCapture({ window: w, response: body, fetchedAt });
        ledger.mark(w.key, { status: records ? 'ok' : 'empty', records, fetchedAt, attempts: attempt + 1, airport: w.airport, localDate: w.localDate });
        result[records ? 'ok' : 'empty']++; done = true; consecutiveFailures = 0;
      } else if (status === 204) {
        ledger.mark(w.key, { status: 'empty', records: 0, fetchedAt, attempts: attempt + 1, airport: w.airport, localDate: w.localDate });
        result.empty++; done = true; consecutiveFailures = 0;
      } else if (status === 401 || status === 403) {
        ledger.mark(w.key, { status: 'failed', reason: `http-${status}`, fetchedAt, attempts: attempt + 1, airport: w.airport, localDate: w.localDate });
        result.failed++; result.stoppedBy = 'credentials-refused'; done = true;
      } else if (status === 429 && retryAfterMs > timeoutMs) {
        ledger.mark(w.key, { status: 'failed', reason: 'retry-after-exceeds-bound', fetchedAt, attempts: attempt + 1 });
        result.failed++; result.stoppedBy = 'rate-limited'; done = true;
      } else if ((status === 429 || status >= 500 || error) && attempt < maxRetries) {
        ledger.mark(w.key, { status: 'failed', reason: error || `http-${status}`, fetchedAt, attempts: attempt + 1 });
        attempt++; ledger.save(); await sleep(Math.max(backoffMs * attempt, retryAfterMs || 0));
        continue;
      } else {
        ledger.mark(w.key, { status: 'failed', reason: error || `http-${status}`, terminal: !error && status !== 429 && !(status >= 500), fetchedAt, attempts: attempt + 1, airport: w.airport, localDate: w.localDate });
        result.failed++; done = true;
        if (++consecutiveFailures >= maxConsecutiveFailures) result.stoppedBy = 'consecutive-failures';
      }
      ledger.save();
    }
    if (!done) { ledger.mark(w.key, { status: 'skipped', reason: result.stoppedBy }); result.skipped++; ledger.save(); }
  };
  let cursor = 0;
  let failure;
  async function worker() {
    try {
      while (cursor < windows.length && !result.stoppedBy) await collectWindow(windows[cursor++]);
    } catch (error) {
      failure ||= error;
      result.stoppedBy ||= 'checkpoint-error';
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, windows.length) }, worker));
  if (failure) throw failure;
  if (result.stoppedBy) {
    for (const w of windows.slice(cursor)) {
      const existing = ledger.window(w.key);
      if (existing?.status === 'reserved' || DONE.includes(existing?.status) || existing?.status === 'failed') continue;
      ledger.mark(w.key, { status: 'skipped', reason: result.stoppedBy });
      result.skipped++;
    }
    ledger.save();
  }
  result.coverage = coverage(windows, ledger);
  return result;
}

// Per airport and local date: planned windows and how many were collected. Partial days are reported, not hidden.
function coverage(windows, ledger) {
  const days = new Map();
  for (const w of windows) {
    const k = w.airport + '|' + w.localDate, s = ledger.window(w.key)?.status || 'pending';
    const d = days.get(k) || { airport: w.airport, localDate: w.localDate, planned: 0, collected: 0, failed: 0, skipped: 0, pending: 0 };
    d.planned++;
    if (s === 'ok' || s === 'empty') d.collected++; else if (s === 'failed') d.failed++; else if (s === 'skipped') d.skipped++; else d.pending++;
    days.set(k, d);
  }
  const list = [...days.values()].map(d => ({ ...d, complete: d.collected === d.planned }));
  return { airportDays: list.length, complete: list.filter(d => d.complete).length, partial: list.filter(d => !d.complete && d.collected > 0).length, missing: list.filter(d => d.collected === 0).length, days: list };
}

// Owner-schedule packet (gv-adb-offline-v1) for Codex's normaliser. Airports need a planner market and an IANA zone;
// endpoints with no market are left out and counted, so Codex's adapter reports them as unresolved.
// A window the owner (or another authorized source) already captured, given by its local start and exclusive local end
// (each at most 12 h apart). Same shape as planWindows, so owner files and collected captures share every later step.
function ownerWindow({ airport, timeZone, fromLocal, toLocal, maxHours = 12 }) {
  const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  if (!/^[A-Z]{3}$/.test(airport || '') || !validZone(timeZone)) throw new Error(`airport ${airport}: IATA code and IANA time zone required`);
  if (!LOCAL.test(fromLocal || '') || !LOCAL.test(toLocal || '')) throw new Error('fromLocal and toLocal must be YYYY-MM-DDTHH:mm');
  const startUtc = localToUtc(fromLocal, timeZone), endUtc = localToUtc(toLocal, timeZone);
  if (!(endUtc > startUtc) || (endUtc - startUtc) / 3600000 > maxHours) throw new Error(`window ${fromLocal}..${toLocal}: must be positive and at most ${maxHours} h`);
  return { key: `${airport}|${fromLocal}`, airport, timeZone, localDate: fromLocal.slice(0, 10), fromLocal, toLocal: addMinutes(toLocal, -1),
    windowStartUtc: new Date(startUtc).toISOString(), windowEndUtc: new Date(endUtc).toISOString() };
}

// Rows of a capture whose own-airport scheduled UTC instant lies outside the window's half-open UTC interval. A non-zero
// count means the stated window does not match the response (Codex's adapter rejects such rows as uncovered).
function outsideWindow(response, window) {
  const start = Date.parse(window.windowStartUtc), end = Date.parse(window.windowEndUtc);
  let n = 0;
  for (const [side, own] of [['departures', 'departure'], ['arrivals', 'arrival']]) for (const f of response?.[side] || []) {
    const t = Date.parse(String(f?.[own]?.scheduledTime?.utc || '').trim().replace(' ', 'T'));
    if (!(t >= start && t < end)) n++;
  }
  return n;
}

function toOwnerPacket({ captures, asOf, from, to, marketFor, identitySource = 'globevoy-registry-airport-code' }) {
  const airports = new Map(), unresolved = new Set();
  const addAirport = (code, zone, country) => {
    if (!code || airports.has(code) || unresolved.has(code)) return;
    const city = marketFor(code);
    if (!city || !validZone(zone)) { unresolved.add(code); return; }
    airports.set(code, { code, city, timezone: zone, identitySource, ...(country ? { countryCode: country } : {}) });
  };
  for (const c of captures) {
    addAirport(c.window.airport, c.window.timeZone, null);
    for (const side of ['departures', 'arrivals']) for (const f of c.response?.[side] || []) {
      for (const p of [f.departure?.airport, f.arrival?.airport]) if (p?.iata) addAirport(p.iata, p.timeZone, p.countryCode);
    }
  }
  return {
    packet: { schema: 'gv-adb-offline-v1', authorizedOffline: true, asOf, from, to, airports: [...airports.values()],
      captures: captures.map(c => ({ response: c.response, fetchedAt: c.fetchedAt, airport: c.window.airport, windowStartUtc: c.window.windowStartUtc, windowEndUtc: c.window.windowEndUtc })) },
    unresolvedAirports: [...unresolved].sort()
  };
}

module.exports = { planWindows, ownerWindow, outsideWindow, memoryStore, createLedger, createRateLimiter, estimate, collect, coverage, toOwnerPacket, keyDestinationAllowed, _internal: { capCheck, dates, wall } };
