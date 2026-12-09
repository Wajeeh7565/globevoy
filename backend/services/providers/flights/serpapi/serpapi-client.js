'use strict';
// GV-SERPAPI-DISCOVERY: SerpApi client for discovery (Explore, Deals). Off unless the engine's own flag is on:
//   SERPAPI_EXPLORE=on  -> google_travel_explore      SERPAPI_DEALS=on -> google_flights_deals
// Every request: spending guard (serpapi-quota.js) first, canonical parameters (sorted, so SerpApi's free
// one-hour cache is shared by identical searches), in-flight coalescing, a hard timeout (default 5 s,
// SERPAPI_TIMEOUT_MS), and a circuit breaker (3 consecutive failures -> skipped for 60 s).
// Errors never throw: the caller gets { ok:false, reason } and the search continues on today's path.
// Responses are not stored: the commercial permission for storage is unconfirmed (docs/GV-PROVIDER-SERPAPI.md).
// The API key is read through getKey() (default: SERPAPI_API_KEY) and never appears in logs or results.
const quota = require('./serpapi-quota');
const { record } = require('./serpapi-usage');

const ENGINES = { google_travel_explore: { flag: 'SERPAPI_EXPLORE', endpoint: 'explore' }, google_flights_deals: { flag: 'SERPAPI_DEALS', endpoint: 'deals' } };
const on = (env, name) => String(env[name] || '').trim().toLowerCase() === 'on';
const BREAKER_FAILURES = 3, BREAKER_OPEN_MS = 60000;

function canonical(engine, params) {
  const clean = {};
  for (const k of Object.keys(params).sort()) if (params[k] !== undefined && params[k] !== null && params[k] !== '' && k !== 'api_key' && k !== 'engine') clean[k] = String(params[k]);
  return { engine, ...clean };
}

function createSerpApiClient(deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const clock = deps.clock || Date.now;
  const getKey = deps.getKey || (env => env.SERPAPI_API_KEY);
  const reserve = deps.reserve || quota.reserve;
  const inFlight = new Map();
  const breaker = { failures: 0, openUntil: 0 };
  const health = () => ({ open: clock() < breaker.openUntil, failures: breaker.failures });

  async function send(params, key, timeoutMs, signal) {
    if (signal?.aborted) return { ok: false, reason: 'serpapi-cancelled' };
    const url = new URL('https://serpapi.com/search.json');
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('api_key', key);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener?.('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    const started = clock();
    try {
      const res = await fetchImpl(url.toString(), { signal: controller.signal, redirect: 'error' });
      const body = res.ok ? await res.json() : null;
      if (!res.ok || !body || body.error) return { ok: false, reason: res.ok ? 'serpapi-error' : 'serpapi-http-' + res.status, status: res.status, ms: clock() - started };
      return { ok: true, body, status: res.status, ms: clock() - started };
    } catch (error) {
      return { ok: false, reason: controller.signal.aborted ? 'serpapi-timeout' : 'serpapi-network', ms: clock() - started };
    } finally { clearTimeout(timer); signal?.removeEventListener?.('abort', abort); }
  }

  async function search(engine, params, options = {}) {
    const env = options.env || process.env;
    const spec = ENGINES[engine];
    if (!spec) return { ok: false, reason: 'serpapi-engine-unsupported' };
    if (!on(env, spec.flag)) return { ok: false, reason: 'serpapi-feature-off' };
    if (on(env, 'SERPAPI_QUOTA_KILL')) return { ok: false, reason: 'serpapi-quota-killed' };
    if (health().open) return { ok: false, reason: 'serpapi-circuit-open' };
    const p = canonical(engine, params);
    if (options.signal?.aborted) return { ok: false, reason: 'serpapi-cancelled' };
    const id = JSON.stringify([env.SERPAPI_QUOTA_ACCOUNT || null, p]);
    if (inFlight.has(id)) return inFlight.get(id);
    const work = (async () => {
      const key = await Promise.resolve().then(() => getKey(env)).catch(() => null);
      if (!key) return { ok: false, reason: 'serpapi-no-key' };
      if (options.signal?.aborted) return { ok: false, reason: 'serpapi-cancelled' };
      const reservation = await Promise.resolve().then(() => reserve(spec.endpoint, { ...options, env }))
        .catch(() => ({ ok: false, reason: 'serpapi-quota-unavailable' }));
      if (!reservation.ok) { record({ ...options, env }, 'blocked', { endpoint: spec.endpoint, outcome: reservation.reason }); return { ok: false, reason: reservation.reason }; }
      const timeoutMs = Math.min(Number(env.SERPAPI_TIMEOUT_MS) > 0 ? Number(env.SERPAPI_TIMEOUT_MS) : 5000, 10000);
      if (options.signal?.aborted) return { ok: false, reason: 'serpapi-cancelled' };
      const result = await send(p, key, timeoutMs, options.signal);
      if (result.ok) breaker.failures = 0;
      else if (!['serpapi-no-key'].includes(result.reason) && !options.signal?.aborted) {
        breaker.failures++;
        if (breaker.failures >= BREAKER_FAILURES) { breaker.openUntil = clock() + BREAKER_OPEN_MS; breaker.failures = 0; }
      }
      record({ ...options, env }, result.ok ? spec.endpoint + '-sent' : (result.reason === 'serpapi-timeout' ? 'timeout' : 'failed'),
        { endpoint: spec.endpoint, latencyMs: result.ms, status: result.status });
      return result;
    })();
    inFlight.set(id, work);
    try { return await work; } finally { inFlight.delete(id); }
  }

  return { search, health, _internal: { canonical, breaker } };
}

module.exports = { createSerpApiClient, ENGINES, canonical };
