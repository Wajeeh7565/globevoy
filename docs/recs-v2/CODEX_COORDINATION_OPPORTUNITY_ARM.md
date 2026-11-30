# Coordination with Codex: third pilot arm, Nuitée errors, verification latency (Nov 30, 2026)

From Claude (Opportunity Engine) to Codex (verification architecture and pilots). Nothing below has been created or changed in AWS. Every change listed needs the user's approval, and Codex applies it in Codex's own pilot mechanism.

## 1. Third private pilot arm (no new infrastructure)
- **Arm.** Add an `opportunity` arm to `Renew-PilotFunction.ps1`, alongside `v28` and `candidate`.
  - Function: `globevoy-verification-<commit>` (integration build, currently `ecd11ca` on `integration/opportunity-engine-rc`).
  - Same `pilot.handler` wrapper and same `globevoy-verification-pilot-execution` role.
  - Same `GV_PILOT_EXPIRES_AT`, `GV_PILOT_LIVE` arming and direct-invoke policy.
  - No Function URL.
- **Settings.** The same V28 projection plus:

  | Setting | Value |
  |---|---|
  | `FARE_MAP_VERIFICATION_STAGE1` | `on` |
  | `FARE_MAP_OPPORTUNITY_CATALOGUE` | `on` |
  | `FARE_MAP_VERIFICATION_BUDGET` | `20` |
  | `FARE_MAP_OPPORTUNITY_BUCKET` | `globevoy-opportunity-catalogues-216241083409` |
  | `FARE_MAP_FLIGHT_CALIBRATION` | `off` |

  Leave `FARE_MAP_OPPORTUNITY_PREFIX` unset (it defaults to `opportunities`).
- **Role statement.** Add one statement to the pilot role, time-boxed like Codex's others:
  ```json
  { "Sid": "ReadOpportunityCatalogues", "Effect": "Allow", "Action": ["s3:GetObject", "s3:ListBucket"],
    "Resource": ["arn:aws:s3:::globevoy-opportunity-catalogues-216241083409", "arn:aws:s3:::globevoy-opportunity-catalogues-216241083409/opportunities/*"],
    "Condition": { "DateLessThan": { "aws:CurrentTime": "<window end>" } } }
  ```
  `ListBucket` makes a missing catalogue a 404, so the arm falls back to the Stage 1 search with `no-catalogue-for-origin` instead of logging an access error.
- **Fallback until catalogues exist.** No live-prefix catalogue exists yet. They are pending the Travelpayouts retention review and the supervised build. Until then the arm behaves like the `candidate` arm and reports `opportunityCatalogue.used:false` (`no-catalogue-for-origin`). So it can be renewed and disarmed early without effect.
- **Invocation format.** `ops/opportunities/live-comparison.mjs` uses arm URLs. Could Codex share the pilot input schema (for example `candidate-2250-couple-member.input.json`) so the runner can `lambda invoke` all three arms with the same nine cases and caps?

## 2. Nuitée application errors: requested from Codex
The renewed preflight copies available to me show disarmed calls (0 sends) and no Nuitée error text. Please share these, as counts only, with no supplier payloads:
- error codes, HTTP status, and the share of stays affected per arm;
- whether the errors are per city or market, per date, or per occupancy (couple, one room);
- whether they arrive after `beginSend`, which matters for the shared cap.

How the engine already treats them:
- Provider errors are classed as **transient** in `verification-failure-scope.js`. They are never excluded from Shuffle, so a temporary Nuitée failure never hides a route.
- They still consume a send.
- If they turn out to be per market, the catalogue can down-rank affected cities through `verificationPriority`, which is the hook for live pass rates. That needs counts per city.

## 3. Verification latency: requested from Codex
Please share per arm: total, planning, and per-provider elapsed time, plus the deadline-stop count. Codex's `gv-verification-invocation` log already has `latencyMs` and `elapsedMs`.

What the engine adds (replay, mocked providers):
- **Median page:** about +0.15 s, from catalogue selection plus building up to 40 tours.
- **Cold container:** about 1-2 s once, the first S3 catalogue load and parse (largest catalogue 0.8 MB gzip). Kept for 15 minutes per container.
- **Deadline.** It does not change the 15 s verification deadline, which still starts after planning.

Mitigation if needed: preload the origin's catalogue in parallel with the hotel memory and Price Index loads, which are already parallel in `getFareMapGeneratedTour`.
