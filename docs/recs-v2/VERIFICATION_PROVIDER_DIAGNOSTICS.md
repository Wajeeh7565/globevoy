# C$4,000 Toronto couple supplier diagnostics

## Live pilot evidence

The November 30, 2026 private comparison had zero verified recommendations on both variants. The Stage 1 candidate used 6 Ignav and 2 Nuitée sends and took 18.627 seconds end to end. Private V28 used 23 Ignav and no Nuitée sends and took 12.273 seconds. V28 performed eight overlapping checks, all rejected at the budget stage, with 8.754 seconds in verification. There were no confirmed stays or verified trip totals to compare.

The candidate lead was Toronto–Warsaw–Belgrade–Toronto, with departures February 11, 20 and 24, 2027. The planner's flight total for both travellers was US$1,389, equivalent to C$1,889.80 using the pilot's 0.735 USD per CAD conversion. Ignav confirmed C$3,207.00 for the exact flights, an increase of C$1,317.20 (+69.7%, 1.697×). That left C$393.00 for both stays under the C$3,600 protected budget. Planned hotels were US$1,085. No live hotel price was captured. The flight delta is one complete matched itinerary. The second route was incomplete, and the available pilot evidence does not support per-leg deltas or a broader calibration claim.

| Candidate phase | Observed timing and result |
| --- | --- |
| Warsaw–Belgrade flights | Three Ignav sends ran in parallel from 11:09:02.967–03.025 UTC. All returned HTTP 200 by 11:09:06.304. Individual wall times were 3.234–3.337 seconds. |
| Warsaw–Belgrade stays | About 8.084 seconds elapsed from the last flight response to the start of the next candidate. This included itinerary checks, hotel setup and two parallel rate reads. Both returned HTTP 200 with a top-level application error, logged at the time as `rates-http-200`. The supplier codes and individual rates latency were unavailable. No room filters ran. |
| Vilnius–Baku flights | Three sends started at 11:09:14.388–14.392. One returned in 3.128 seconds and two were interrupted by the shared deadline. |
| Shared budget | Verification ended after 15.005 seconds with 8 of 20 sends used. The deadline was the limiting resource. |

Stage 1 waits for the flight batch before checking the live arrival dates and mandatory flight floor, then runs eligible stays in parallel. The next lead starts after that candidate settles. This makes the slowest hotel call or setup step part of the critical path and leaves little time for a second candidate after a slow hotel phase. Spares wait for a successful lead under the pilot strategy. Speculative parallel leads could compete for the same send budget and affect first-recommendation latency. Measure the new phase and send timings before proposing a scheduling change.

The old completion-based Ignav summary could report three sends because a cancelled attempt never returned its provider summary. The complete transport evidence showed six candidate Ignav sends with four HTTP 200 responses and two unknown statuses. The new meter counts once when dispatch is attempted, preserves a known HTTP status if the body then fails, and separates transport timeouts from shared-deadline cancellation. An unknown status means the supplier response and billing outcome are unconfirmed. Nuitée request-cache hits and joined promises do not count as new sends.

## Offline fix

The rates adapter classifies documented numeric supplier codes and keeps HTTP status independent of the application outcome. Code 2001 is inventory unavailable, 401 or 40302 is authentication or key suspension, 4000, 4002 and 40020 are request errors, 4011 and 4291 are supplier failures, and 4290 is rate limiting. HTTP fallback distinguishes authentication, bad requests, rate limiting and upstream failures when the application code is unavailable. A successful empty rates array is classified separately from invalid JSON, missing data or provider offers that fail hotel filters. Unknown application errors retain only a bounded numeric code if present. Credentials, raw messages and descriptions, payload bodies, and offer identifiers stay out of diagnostics.

The verification event records relative candidate/phase timing and each transport send's start, elapsed time, HTTP status and outcome. Safe rates classifications survive even if another stay is interrupted before the batch completes. Existing caps, the 15-second pilot verification deadline, private-room restrictions and the final 90% budget gate are preserved.

[Nuitée rates schema](https://docs.nuitee.com/reference/post_hotels-rates) · [Nuitée hotel workflow error codes](https://docs.nuitee.com/reference/api-errors-for-hotel-booking-workflow)

## One-call private diagnostic

Request explicit approval for **one Nuitée rates POST, zero Ignav sends, zero retries and zero booking/prebook calls**. The account dashboard lists standard rates as free within usage terms. Account-specific overage charges remain unconfirmed. Use an authenticated private runner with temporary read access to the existing production-mode Nuitée secret. Keep the pilot page guards in place and flight learning off.

Use Warsaw, PL, CAD, two adults and one room, with check-in February 12 and check-out February 20, 2027. February 12 is the diagnostic control date based on the planned outbound flight leaving Toronto on February 11. The prior logs do not establish the exact live Warsaw check-in. Use the repository's request constructor with nationality CA and the existing options for the recommendation path, including a 20-hotel limit, a 10-second supplier timeout and 12-second transport timeout. Run the following once from the repository root after approval. Supply the existing secret identifier through the runner's private environment and leave verbose logging off.

```powershell
@'
const n = require('./backend/services/providers/stays/nuitee/nuitee-hotel-708c');
let sends = 0;
(async () => {
  if (process.env.GV_NUITEE_SINGLE_DIAGNOSTIC !== 'approved') {
    console.log(JSON.stringify({ sends, outcome: 'approval-gate-closed' }));
    return;
  }
  const body = n._internal.searchBody({ city: 'Warsaw' }, {
    adults: 2, rooms: 1, currency: 'CAD', guestNationality: 'CA'
  }, { checkin: '2027-02-12', checkout: '2027-02-20' }, 'PL', process.env);
  body.limit = 20;
  const key = await n.getApiKey(process.env, {});
  if (n._internal.keyMode(key) !== 'production') {
    console.log(JSON.stringify({ sends, outcome: 'production-mode-key-required' }));
    return;
  }
  const result = await n.postJson(n.RATE_URL, body, key, {
    timeoutMs: 12000,
    fetch: (url, init) => {
      if (url !== n.RATE_URL || sends) throw new Error('diagnostic-send-blocked');
      sends++;
      return fetch(url, { ...init, redirect: 'error' });
    }
  });
  const offers = result.rateFailure ? 0 : result.payload.data
    .flatMap(hotel => Array.isArray(hotel?.roomTypes) ? hotel.roomTypes : [])
    .reduce((count, room) => count + (Array.isArray(room?.rates) ? room.rates.length : 0), 0);
  const pricedOffer = offers > 0 && Boolean(n._internal.selectOffer(result.payload, 'CAD', ''));
  console.log(JSON.stringify({ sends, httpStatus: result.status, elapsedMs: result.latencyMs,
    category: result.rateFailure?.category || 'offers-returned',
    supplierCode: result.rateFailure?.supplierCode, offers, pricedOffer }));
})().catch(error => {
  console.log(JSON.stringify({ sends, outcome: error?.code === 'rates-timeout' ? 'timeout' :
    sends ? 'transport-failure' : 'preflight-failure' }));
  process.exitCode = 1;
});
'@ | node -
```

A usable priced offer establishes that this account and request shape can retrieve rates for the control. A documented inventory outcome establishes the request reached the supplier workflow but leaves offer retrieval unresolved. Authentication, request, limiter and supplier categories point to distinct follow-up actions. Preserve the safe result and stop after this call. Any further control requires separate approval. Keep production and staging untouched and leave the private pilots guarded for the comparison.

## Opportunity Engine integration

Claude's `integration/opportunity-engine-rc` and this fix both modify `verification-session.js` and `generated-tour.js`. Carry this patch into the integration branch through review. Retain Claude's `verificationBudget` settings, candidate-source routing and opportunity failure scope. Preserve this patch's transport lifecycle, deadline cancellation handling and safe rate outcomes in the common session. In `finishVerification`, use the session's transport counts whenever a session exists and preserve the existing no-session summaries. Collect stay diagnostics around the shared `priceFinalTourWithNuitee` invocation so both candidate sources use the same adapter. Run the Stage 1 and Opportunity Engine integration suites after resolving the shared files.
