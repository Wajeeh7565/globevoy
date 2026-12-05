'use strict';

// GV-REC-V2-V49 (NUITEE_RATE_DEADLINE=on; off by default): share the client's time with Nuitée's own search limit.
//
// Every rate request asks Nuitée to search its suppliers for up to `timeout` seconds (10). The client aborts at 12 s.
// In the V48 validation logs, 32 rate replies arrived at 9.5-11.3 s: the provider's 10 s limit plus 0-1.3 s to build,
// send and parse the reply. Three took longer than 12 s and were aborted, and their replies were thrown away. That
// emptied the C$3,000 page.
//
// With this switch on, the provider is asked to stop early enough for its reply to arrive inside the client's limit:
// provider seconds = floor((client ms - HEADROOM_MS) / 1000), capped at the request's own value (never raised).
// A 12 s client limit gives an 8 s provider limit. The client limit is never raised either; it is shortened to the
// search's remaining live-check time when that is less. If that time cannot hold a useful search (provider limit
// below MIN_PROVIDER_S), the request is not sent, so no paid request is spent on a reply that could not arrive.
//
// The trade-off is fewer slow suppliers in each reply. It must be measured live before it is switched on.

const FLAG = 'NUITEE_RATE_DEADLINE';
const HEADROOM_MS = 3500;
const MIN_PROVIDER_S = 4;
const MAX_PROVIDER_S = 10;

function on(env = process.env) { return String(env?.[FLAG] || '').trim().toLowerCase() === 'on'; }

function planRateAttempt({ clientTimeoutMs, remainingMs = null, requestedProviderS = MAX_PROVIDER_S } = {}) {
  const client = Number(clientTimeoutMs);
  const left = remainingMs == null ? Infinity : Number(remainingMs);
  const clientMs = Math.floor(Math.min(Number.isFinite(client) && client > 0 ? client : 0, Number.isFinite(left) ? left : Infinity));
  const requested = Number.isFinite(Number(requestedProviderS)) && Number(requestedProviderS) > 0 ? Number(requestedProviderS) : MAX_PROVIDER_S;
  const providerS = Math.min(MAX_PROVIDER_S, requested, Math.floor((clientMs - HEADROOM_MS) / 1000));
  if (!(providerS >= MIN_PROVIDER_S)) return { send: false, reason: 'rates-insufficient-time', clientMs, providerS: null };
  return { send: true, reason: null, clientMs, providerS };
}

module.exports = { FLAG, HEADROOM_MS, MIN_PROVIDER_S, MAX_PROVIDER_S, on, planRateAttempt };
