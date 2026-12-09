# V54 Shuffle flags: early screening, exact failure scope, verified spare reuse

All three are off by default and stay off until each passes its own safety gate (owner decision). With every flag
unset, generated-tour output is unchanged (`tests/backend/v54-shuffle-parity.test.cjs`, "default off").

| Flag | Values | What it does |
| --- | --- | --- |
| `FARE_MAP_EARLY_TRAVEL_BURDEN` | unset, `shadow`, `on` | Before provider checks, runs the final feasibility guard (`route-feasibility.evaluateTour`) on the most favourable trip the live check could still produce. It keeps only the guard rules that the live check can only make worse. `shadow` counts candidates (`diagnostics.earlyTravelBurden`, each dated candidate once) and removes none. `on` removes them. It does not apply when estimates may be shown (`FARE_MAP_SHOW_ESTIMATES=true`) or to Planner V2 trips. |
| `FARE_MAP_EXACT_FAILURE_SCOPE` | unset, `on` | A failed live check excludes only the exact dated candidate (`failedChecks`), and only for definitive reasons, instead of the whole route group (`failedRoutes`). |
| `FARE_MAP_VERIFIED_ALTERNATIVES` | unset, `on` (trimmed, any case) | A Toronto-pilot guest page keeps up to two fresh verified spares (90 s, single use). The next Shuffle may show one of them without provider requests. |

## Shared rules (PR #300 review)

- **One exclusion rule on every Shuffle path.** The pool queue, member fill and spare reuse exclude the same
  candidates: an ordered route already shown (`seenRoutes`, `diversityExcludedRoutes`, unordered too with
  `FARE_MAP_DESTINATION_DISCOVERY=on`), and a failed check. With the exact scope, a failed check is the exact dated
  candidate key, and a spare carries its source candidate's key. Otherwise it is the route group. With either Shuffle
  flag on, `diagnostics.shuffleExclusions` = `{seen, failed, scope}` counts each distinct dated candidate once,
  whichever path excluded it.
- **A reused spare is a finished page trip.** It keeps its role and label, budget use, pool rank and score, planned
  totals, engine, tier and the lead upgrades. The page's public search fields are kept too. The reuse emits one
  verification record (`verifiedAlternativeReused: true`, zero sends). Reuse runs after the generated-tour kill switch
  (`ENABLE_GENERATED_TOUR_651A`).

## Rollout order: backend first

The page sends `X-GV-Alternative-Session` (anonymous `sessionStorage` ID, no account registration/login) and, on a
Shuffle with a stored token, `X-GV-Alternative-Token`. Because these are custom headers, the browser sends a CORS
preflight first. The backend must allow them before the page enables `verifiedAlternatives: true` (while disabled,
the page sends zero `X-GV-Alternative-*` headers).

1. Deploy the backend that allows these headers (`backend/lambda.js` and `backend/server.js` CORS lists), with
   `FARE_MAP_VERIFIED_ALTERNATIVES` still off.
2. Turn on `FARE_MAP_VERIFIED_ALTERNATIVES`, but only after its safety gate passes.
3. Only then set the frontend config `verifiedAlternatives: true`.

To roll back, reverse the order: turn the frontend config off first, then the backend flag.

Anonymous browser sessions are required to issue or redeem a verified-spare token; sessionless requests never receive
or redeem tokens and fall back cleanly to normal verification. Each token is a single-use, 192-bit secret bound to the
anonymous browser session and normalized search parameters, expires after 90 s, and is returned with `Cache-Control:
private, no-store`. Redeeming a token atomically invalidates it (preventing concurrent double-redemption) and mints a
fresh single-use token if a second spare remains.
