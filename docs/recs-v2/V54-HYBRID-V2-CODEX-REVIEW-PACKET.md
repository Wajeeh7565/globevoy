# GV-V54 Hybrid V2 (RC2) — Independent Codex Review Packet & Production-First Validation Plan

**Prepared:** 8 December 2026
**RC Branch:** `integration/v54-hybrid-v2-rc` (Draft PR [#308](https://github.com/Wajeeh7565/globevoy/pull/308), branched from production `origin/main` `47e3dbd`, preserving PR #301 shared DynamoDB client)
**Reference PR #307:** Explicitly NOT merged (stale draft superseded by reviewed PRs #299–#306).
**Deployment Strategy (Amended):** **Production-first, feature-disabled deployment** to `globevoy-recommendations` followed by **authenticated team-only Hybrid V2 validation on `globevoy.com`** (`PLANNER_V2_TEAM_MODE=on` + `PLANNER_V2_TEAM_SUBS` + `?gvteam=v2`). No separate AWS Amplify or Lambda staging environment is used for this release.
**Production / Paid API Actions Taken:** **None.** Zero merges, zero AWS deployments or mutations, zero IAM/secret/quota edits, zero paid Ignav/AeroDataBox/SerpApi requests, and zero public feature activations.

---

## 1. Finding-by-Finding Closure Matrix (Codex Review of `3353c08`)

Every confirmed finding from Codex's independent review of `3353c08` is classified below:

| # | Codex Finding | Status | Concrete Fix & Verification Evidence |
| --- | --- | --- | --- |
| 1 | **CI failure at `schedule-collector.test.cjs:211`** (Casablanca `2027-03-14` returned 24 h on Ubuntu tzdata vs 23 h on local tzdata `2026a`, skipping steps 6–21 of `validate.yml`) | **Fixed / Independently testable** | `tests/backend/schedule-collector.test.cjs`: kept Toronto DST 23 h (`2027-03-14`) + added 25 h (`2027-11-07`) and Madrid statutory 23 h / 25 h / 24 h tests; separated `Africa/Casablanca` into a dedicated test validating every Feb–Apr 2027 day against the runtime's `Intl.DateTimeFormat` IANA offset transitions (confirming one 25 h and one 23 h Ramadan transition + `planWindows` parity). `.github/workflows/validate.yml` logs `{ node, icu, tz }`. Full CI workflow verified green on replacement head. |
| 2 | **Staging resource isolation gap** (replaced by Production-First Amendment) | **Fixed (strategy amended) / Owner approval for deploy** | Full read-only AWS production audit completed (Section 2). Confirmed compatibility of all 81 baked defaults with live 70 production env vars (`IGNAV_QUOTA_ENABLED=on` wins, all new V54 flags unset/off). Local packaged Lambda validation (`tests/release/v54-packaged-lambda-local.cjs`) validates cold/warm, concurrent requests, CORS, kill switches, faults, and RSS (< 1769 MB) offline. |
| 3 | **Paid Tier A · calendar resume repurchases successful job when every `matrix.json.gz` write fails** (`calendar-job.js:262` deleted claim on `SlowDown`; existing test asserted rebuy) | **Fixed / Independently testable** | `backend/services/domain/calendar/calendar-job.js`: never deletes `claims[k]` when `v.outcome === 'cells'` and `persistMatrix()` fails. Retains `claims[k]` in `state: 'matrix-save-failed'` with bounded `recoveredCells` (<= 64 cells/job). Identical resume sends **0** duplicate requests. `reconcile({ apply: true })` restores `recoveredCells` into `matrix.json.gz` BEFORE clearing claims (fails closed if matrix save still fails), with **0** paid calls. Even if terminal run-record write also fails, pre-send `beforeRound` claim blocks re-buy. Replaced rebuy assertion in `ignav-calendar-paid-safety.test.cjs` and added single-job SlowDown, total-storage-failure, and concurrent-resume tests in `ignav-calendar-claims.test.cjs`. |
| 4 | **Paid Tier A · event envelope mismatch** (`.cache/v54-tier-a/v54p2-cal-013-09..11.json` omitted `globevoyJob`, used `origin: YTO`, omitted `kind: intercity`) | **Fixed / Requiring owner approval for paid run** | Regenerated all 3 files with exact operator envelope (`globevoyJob: 'ignav-calendar'`, `origin: 'YYZ'`, `storeOrigin: 'YTO'`, `maxRequests: 14`, `kind: 'intercity'`), verified 42/42 canonical identity parity, validated via `calendar-job.js` `isCalendarJobEvent` + `jobsOf`, and passed `node ops/ignav/run-calendar-events.cjs` in **plan mode** (`3` events, `42` maxRequests, `US$0.084`). Refresh matrix/run/quota evidence immediately before any owner-approved run. |
| 5 | **AeroDataBox · raw packet retention leak** (`--packet` wrote raw copy surviving 8-day purge) | **Fixed / Independently testable** | `ops/schedules/collect-schedules.cjs`: disabled `--packet` raw export (`CollectorError` directing operators to derived-only `--derive`) AND added `purgeExpiredRawPackets()` on every CLI path so any pre-existing `gv-adb-offline-v1` packet > 7 days old is deleted alongside expired captures. Verified with Codex's 8-day clock-advance test in `schedule-collector-safety.test.cjs`. |
| 6 | **AeroDataBox · stale/malformed evidence, cross-period scoring, stay-allocation override, and global V1 queue scope** | **Fixed / Independently testable** | `schedule-intelligence.js`: strict `validExpiryMs()` (rejects malformed/missing/past `expiresAt`), `isValidRouteRow()` (discards malformed rows without throwing), and date-matched month coverage (`coveredDays >= 7` for `leg.date.slice(0,7)` so Jan-only evidence returns `unknown`/score `0` on June trips). `feasibility.js`: removed aggregate `scheduleArrivalOffset` stay-allocation floor (stays driven solely by exact itinerary timing or `burden.arrivalDayOffset`). `generated-tour.js` & `v2-optimizer.js`: scoped `SCHEDULE_PRESCREEN` strictly to authenticated team lane (`options.plannerV2Team`). Verified in `v54-hybrid-quality-and-schedules.test.cjs`. Active schedule scoring remains **OFF** pending owner approval & date-matched seasonal stats. |
| 7 | **PR #299 · Umueri manifest provenance** (declared `city-centre` + `verified` for DNAN airport-area sign-flip) | **Fixed / Independently testable** | `backend/data/factual-corrections-manifest-v54.json` + `factual-corrections-v54.test.cjs`: updated `umueri-ng` to `coordinateReference: "airport-area-sign-flip"`, `confidence: "sign-flip-unverified-town-centre"`, `sourceUrl: "https://ourairports.com/airports/DNAN/"`, explicit `provenanceNote` preserving pre-existing airport/provider mapping untouched; `baseRegistry.canonicalSha256` hash-reversal test passes unchanged. |
| 8 | **PR #303 · Nuitée inherited prefetch/coalesced error attribution** | **Fixed / Independently testable** | `backend/services/domain/live-fares/nuitee-live-stays.js`: tagged `rateCache` promises via `WeakMap` and attached explicit `quoteSource` (`'live' \| 'prefetched' \| 'coalesced' \| 'local'`) and `stage` (`'prefetch' \| 'verify' \| 'local'`) to rate-error diagnostic rows (preserving approved `errorClass` allowlist). Verified in `nuitee-live-stays.test.cjs`. |
| 9 | **PR #305 · Dated chains vs bookable trips distinction** | **Fixed / Independently testable** | `ops/evidence/priced-export.cjs`: added explicit limitation entry clarifying `completeTwoCityChains` counts dated calendar/fare-map chains prior to airport chronology, party quoting, hotel pricing, and live verification (never verified bookable trips). `evidence-export-protections.test.cjs` 9/9 PASS. |
| 10 | **PR #306 · `set-lambda-settings.cjs` missing readiness waiter & final revision verification** | **Fixed / Independently testable** | `ops/release/set-lambda-settings.cjs`: after `update-function-configuration`, waits via `aws lambda wait function-updated-v2`, re-reads `get-function-configuration`, and verifies `State === 'Active'`, `LastUpdateStatus === 'Successful'`, matching `CodeSha256`, advancing `RevisionId`, and exact final `configurationHash`. Tested in `production-settings-tooling.test.cjs`. |
| 11 | **Frontend bfcache recovery bug** (`beforeunload`/`pagehide` latched `pageUnloading = true` permanently across persisted `pageshow`) | **Fixed / Independently testable** | `frontend/scripts/trip-search.js`: dropped `beforeunload` latch, tracked `pagehide` via `pageHideEpoch`, reset `pageUnloading = false` on `pageshow` (bfcache restore), and scoped teardown abort suppression strictly to fetches already in flight at `pagehide`. Added bfcache + retry + overlapping `normal`/`force`/`refresh` tests in `v54-frontend-reliability.test.cjs`. |
| 12 | **`FARE_MAP_TARGET_BAND` affecting V2 even with `PLANNER_V2_QUALITY_V54=off`** | **Fixed / Independently testable** | `backend/services/domain/planner-v2/v2-optimizer.js`: gated `targetBand` strictly behind `v54Quality`. Verified in `v54-hybrid-quality-and-schedules.test.cjs`. |
| 13 | **Shared Ignav verification coalescing abort isolation** | **Fixed / Independently testable** | `backend/services/domain/live-fares/ignav-fare-cache.js`: detached shared upstream lookup from initiating caller's `AbortSignal` while honoring each waiter's own `AbortSignal` independently (`awaitWithSignal`); confirmed exact party/currency/airports/dates/stops key separation and never-cache-failure behavior in `ignav-fare-cache.test.cjs`. |
| 14 | **Serving-path benchmark gap & member spend** | **Fixed (offline replay added) / Owner approval for live team benchmark** | Added `tests/performance/v54-serving-path-replay.cjs` calling actual `getGeneratedTour` with instrumented mocked Ignav & Nuitée providers, independent experience quality metric (excluding budget-fit), and equal displayed-card comparisons (Section 3). |
| 15 | **Exact-head Lambda ZIP traceability** (`.cache/v54-hybrid-v2-rc.zip` was built at `abe6682`, not final `HEAD`) | **Fixed / Independently testable** | Rebuilt exact-head `.cache/v54-hybrid-v2-rc2.zip` AFTER the final RC2 commit via `ops/release/package-backend.cjs --output v54-hybrid-v2-rc2 --enable-production-accounts` and verified locally via `tests/release/v54-packaged-lambda-local.cjs --expect-head <HEAD>`. |
| 16 | **Public Hybrid V2 activation, Shuffle headers, Tier A paid run, AeroDataBox active scoring** | **Still gated — Requiring explicit owner approval** | All remain **OFF** by default in RC2. Individual activation gates are listed in Section 5. |

---

## 2. Read-Only AWS Production Audit & Compatibility Verification

Read-only inspection of account `216241083409` (`us-east-2`) on 2026-12-08 verified:

- **Production Lambda (`globevoy-recommendations`):**
  - Runtime `nodejs24.x`, Handler `src/lambda.handler`, Memory `1769 MB`, Timeout `90 s`, State `Active`, `LastUpdateStatus: Successful`.
  - Active Version: **v53** (`CodeSha256: PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`, `RevisionId: 9029deac-28f6-47fc-91f8-947599b0f4f5`, config hash `23d94e8c07a472bc418e8fab`, 70 env vars).
  - **Function URL:** `https://7pibv4zp7tzx7qcyrymwsh44ta0wtrei.lambda-url.us-east-2.on.aws/` (`AuthType: NONE`, `InvokeMode: BUFFERED`) points directly to unqualified `$LATEST`. **Aliases:** `[]` (none). EventBridge rule `globevoy-fare-map-every-5-min` also targets unqualified `$LATEST`.
- **Production Frontend (Amplify `dttux5e6ddtzb`, `globevoy`):**
  - Branch `main`, Stage `PRODUCTION`, `repository: null` (manual ZIP upload via `package-frontend.cjs`), domains `globevoy.com` and `www.globevoy.com`.
- **API Gateway:** REST APIs: none. HTTP API `phase2-testing` (`6d75lyt478`) proxies an unrelated host (`http://16.59.74.112:8000`); production GlobeVoy uses the Lambda Function URL directly.
- **IAM Role (`globevoy-recommendations-role-tdjd59uh`):**
  - `CalendarAccessPolicy`: `s3:GetObject`, `s3:PutObject` on `arn:aws:s3:::globevoy-fare-calendar-083409/fare-calendar/*` and `s3:ListBucket` (`fare-calendar/*`). **Zero IAM changes required** for RC2 calendar claim/recovery writes (`runs/<runId>.json`).
  - `IgnavQuotaRuntimePolicy`: strictly scoped to `IGNAVSTOP#globevoy-ignav-production` and `IGNAV#globevoy-ignav-production` on `globevoy-ignav-control-IgnavControlTable-DQQ451BZ2FPK`.
  - `globevoy-fare-map-table-access`: `BatchWriteItem`, `PutItem`, `GetItem`, `Query` on `globevoy-fare-map` (note: no `DeleteItem`, consistent with `IGNAV_SHARED_LEASE=off`).
  - `GlobeVoyProductionSavedTripsAccess`: scoped exclusively to `globevoy-production-saved-trips`.
  - `GVAnalyticsVerifiedEmail`: `cognito-idp:AdminGetUser` scoped to `us-east-2_gr7p2ySyA` (`globevoy-production-users`).
  - Secrets Manager read policies: scoped to `globevoy/production/jinko-*`, `globevoy/production/nuitee-*`, `globevoy/analytics-hash-key-*`, `globevoy/providers/stay22/api-key-*`.
- **Effective Production Settings Compatibility (70 Live Env Vars + 81 Baked Defaults):**
  - Live env vars override baked defaults (`backend/services/shared/settings-file.js`): `IGNAV_QUOTA_ENABLED=on` overrides baked `off`; `FARE_MAP_GUEST_ARRIVAL_RISK=off` overrides baked `on`; `FARE_MAP_VERIFICATION_STAGE1=on` overrides baked `off`.
  - Existing team-only mechanism is **already active** in production: `PLANNER_V2_TEAM_MODE=on`, `PLANNER_V2_TEAM_HYBRID=on`, `PLANNER_V2_TEAM_SUBS` configured (values omitted), `PLANNER_V2_LIVE_SLOTS=2`, `PLANNER_V2_HOTEL_PREFETCH=on`, `PLANNER_V2_DEADLINE_MS=4000`, `PLANNER_V2_LIVE_DEADLINE_MS=22000`.
  - **All new V54 flags are unset / OFF in both live config and baked defaults:** `PLANNER_V2`, `PLANNER_V2_QUALITY_V54`, `PLANNER_V2_DIVERSE_READS`, `FARE_MAP_TARGET_BAND`, `FARE_MAP_GUEST_ADAPTIVE_ROUND`, `FARE_MAP_VERIFIED_ALTERNATIVES`, `FARE_MAP_EARLY_TRAVEL_BURDEN`, `FARE_MAP_EXACT_FAILURE_SCOPE`, `SCHEDULE_PRESCREEN`, `IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED`.
  - `CORS_ORIGIN=https://globevoy.com`.

### Isolated Lambda Version / Qualified Invocation Investigation (No-Staging Risk Analysis)
- Because the production Function URL and EventBridge rule currently point directly to unqualified **`$LATEST`** (`Aliases: []`), calling `aws lambda update-function-code --publish` immediately serves the new code to live customer traffic.
- **Can we test a qualified version before live customer traffic hits it?**
  - **Only with an explicit owner-approved alias cutover:** create alias `live -> 53`, repoint Function URL / EventBridge to `:live` (note: updating a Function URL target requires a brief alias-URL configuration or keeping Function URL on `$LATEST`), publish v54, invoke `--qualifier 54` directly via `aws lambda invoke`, then shift `live -> 54`.
  - **Critical isolation caveat:** Even a separate Lambda version or alias **shares production DynamoDB tables (`globevoy-fare-map`, `globevoy-analytics-*`, `globevoy-production-saved-trips`, `globevoy-ignav-control-*`), production S3 buckets (`globevoy-fare-calendar-083409`, `globevoy-opportunity-catalogues-*`), production Cognito (`us-east-2_gr7p2ySyA`), and production Ignav/Nuitée quotas.** Qualified invocation isolates code execution only — NOT state or provider spend!
- **Safeguards compensating for skipping staging:**
  1. Complete offline validation of the exact extracted ZIP (`tests/release/v54-packaged-lambda-local.cjs`) with blocked network, verifying cold/warm latency, RSS, CORS preflight, calendar kill switch, fault handling, and disabled defaults.
  2. Full GitHub CI green including release, Lambda ZIP, frontend ZIP, and Chromium packaged-browser checks.
  3. Inert deployment first (`0` env var changes; identical `23d94e8c07a472bc418e8fab` config hash and quota fingerprint; all new V54 flags off).
  4. Immediate rollback path via preserved v53 ZIP (`PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`).

---

## 3. Realistic Serving-Path Offline Replay Results (`tests/performance/v54-serving-path-replay.cjs`)

Executed offline through the **actual `getGeneratedTour` serving entry point** with real `ignav-fare-cache.js`, real `nuitee-live-stays.js` + `PLANNER_V2_HOTEL_PREFETCH=on`, real `evaluateTour` & protected-budget guards, 8% injected Ignav 503 faults, 4% injected Nuitée 502 faults, and 12 matched cases across Toronto (YYZ), London (LHR), New York (JFK), and Dubai (DXB) (solo, couple, family, fixed-date, low/mid/high budgets). **Zero paid calls; zero network calls.**

### Guest (`want = 1`, 12 matched cases)
| Metric | V1 prod baseline | V2 prev hybrid | V54 hybrid V2 | V54 + adaptive guest |
| --- | ---: | ---: | ---: | ---: |
| Search success rate | 8/12 (66.7%) | 11/12 (91.7%) | **11/12 (91.7%)** | 11/12 (91.7%) |
| Head multi-city rate | 0.0% | 36.4% | **45.5%** | 45.5% |
| Unique head routes | 7 | 11 | **11** | 11 |
| High-budget spend share | 39.3% | 53.4% | 52.9% | 52.9% |
| **Independent experience (excl. budget-fit)** | 0.8055 | 0.8264 | **0.8422** | 0.8422 |
| Avg useful nights | 5.75 | 8.18 | **8.82** | 8.82 |
| Ignav mock calls / search | 3.17 | 9.83 | 9.83 | 9.83* |
| Nuitée mock calls / search | 1.33 | 5.50 | 5.58 | 5.58 |
| Verified budget/date/currency violations | **0** | **0** | **0** | **0** |

*\*Serving-path finding:* `FARE_MAP_GUEST_ADAPTIVE_ROUND=on` triggered width-2 on 3 cases in the pool layer, **but** with production `PLANNER_V2_LIVE_SLOTS=2`, `generated-tour.js:4358` places 2 V2 trips + 1 V1 lead fallback (= 3 trips) in Round 1 on guest searches regardless. Therefore, `FARE_MAP_GUEST_ADAPTIVE_ROUND` does **not** reduce guest Hybrid V2 Ignav spend while `PLANNER_V2_LIVE_SLOTS=2` is set; evaluate `PLANNER_V2_LIVE_SLOTS=1` vs `2` during team-only testing before any public guest Hybrid V2 decision.

### Member (`want = 3`, 12 matched cases)
| Metric | V1 prod baseline | V2 prev hybrid | V54 hybrid V2 |
| --- | ---: | ---: | ---: |
| Search success rate | 8/12 (66.7%) | 11/12 (91.7%) | **11/12 (91.7%)** |
| Total displayed cards (avg/search) | 16 (1.33) | 27 (2.25) | **27 (2.25)** |
| Head multi-city rate | 12.5% | 72.7% | **72.7%** |
| **Independent experience (excl. budget-fit)** | 0.7975 | 0.8535 | **0.8567** |
| Avg useful nights | 7.38 | 10.55 | **10.64** |
| Ignav mock calls / search | 4.08 | 11.00 | **10.33 (-6.1% vs V2)** |
| Ignav mock calls / displayed card | 3.06 | 4.89 | **4.59 (-6.1% vs V2)** |
| Nuitée mock calls / search | 1.67 | 6.58 | **6.17 (-6.2% vs V2)** |
| Verified budget/date/currency violations | **0** | **0** | **0** |

### Equal Displayed-Card Comparison (4 member cases with identical card counts, 9 cards total)
- **V1 baseline:** `3.00` Ignav calls/card, Independent Experience `0.7982`.
- **V54 Hybrid V2:** `4.44` Ignav calls/card (+1.44 calls/card, reflecting multi-city 3-leg vs 2-leg trips and `PLANNER_V2_LIVE_SLOTS=2` dual-lane verification), Independent Experience **`0.8815`** (**+0.0833** gain, strictly excluding budget utilization).

---

## 4. Controlled Production Deployment, Team Validation & Rollback Procedure (Owner Approval Gate)

### Step A — Inert Production Deployment (Zero New Flags Enabled)
1. **Pre-deploy snapshot:** Record `node ops/release/set-lambda-settings.cjs --show` (`CodeSha256: PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`, `70` settings, `configurationHash: 23d94e8c07a472bc418e8fab`) and confirm local backup of v53 ZIP matches `PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`.
2. **Deploy exact-head backend ZIP** (built AFTER final RC2 commit; see PR #308 handoff for exact `HEAD` SHA and ZIP `CodeSha256`) to `globevoy-recommendations` with `--publish` (creating v54) and wait via `aws lambda wait function-updated-v2`.
3. **Verify zero config/quota drift:** Re-run `set-lambda-settings.cjs --show`; confirm `70` settings, `configurationHash === 23d94e8c07a472bc418e8fab`, quota fingerprint unchanged, and `CORS` OPTIONS preflight returns `204` with Shuffle headers allowed.
4. **Deploy production-only frontend ZIP** (`verifiedAlternatives: false`) to Amplify `dttux5e6ddtzb` (`main`) only after backend CORS is live.
5. **Bounded inert smoke test (max ~10–15 Ignav requests total):**
   - 1 guest search on `globevoy.com` (verify V1 behavior unchanged, 0 custom Shuffle headers, HTTP 200, valid budget/currency, clean analytics).
   - 1 authenticated team search on `globevoy.com?gvteam=v2` (verify existing team Hybrid V2 lane works cleanly, 0 budget violations).

### Step B — Authenticated Team-Only V54 Validation on `globevoy.com` (Owner Approval Required)
1. Enable team-scoped quality setting via guarded helper (which waits for `function-updated-v2` and verifies final revision + hash):
   - `node ops/release/set-lambda-settings.cjs --expected-code <RC2_CODE_SHA256> --set PLANNER_V2_QUALITY_V54=on --apply --approved-by <owner>`
   - Keep `PLANNER_V2`, `SCHEDULE_PRESCREEN`, `FARE_MAP_VERIFIED_ALTERNATIVES`, `FARE_MAP_GUEST_ADAPTIVE_ROUND`, `IGNAV_CALENDAR_COLLECT`, and `IGNAV_CALENDAR_APPROVED` **OFF**.
2. Run a **bounded matched V1 vs Hybrid V2 team validation cohort** (6 searches × 2 modes = 12 searches, capped <= 120 Ignav calls total — ~18% of daily cap 670):
   - Toronto C$2,500 solo (guest + team V2), Toronto C$5,000 solo (high-budget ambition), Toronto C$5,000 couple, London £1,800 solo, New York US$2,500 solo, fixed-date 7-night search.
   - Measure actual Ignav consumption from `globevoy-analytics-searches` / usage log, p90 latency, verified budget/date/party compliance (must be 0 violations), multi-city quality, and member Ignav/displayed-card ratio.
3. **Separate owner-approved gates (remain OFF until individually approved):**
   - **Paid Tier A 42 jobs (max US$0.084):** Refresh S3 matrix/runs + DynamoDB quota check first, then run `ops/ignav/run-calendar-events.cjs` on `.cache/v54-tier-a/v54p2-cal-013-09..11.json` with `--spacing-sec 70`.
   - **AeroDataBox `SCHEDULE_PRESCREEN=shadow`:** Only for authenticated team lane (`plannerV2Team`) once a date-matched seasonal `gv-schedule-route-stats-v1` file is loaded via `SCHEDULE_STATS_PATH`.
   - **Shuffle `FARE_MAP_VERIFIED_ALTERNATIVES=on`:** Backend flag first, verify CORS 204 live, then frontend config flip; monitor cross-worker miss rate and zero-send reuse rate.
   - **Public Hybrid V2 (`PLANNER_V2=on`):** Requires passing matched team V1 vs V2 acceptance gates (budget compliance, latency, acceptable guest/member Ignav cost/card, including `PLANNER_V2_LIVE_SLOTS` tuning).

### Step C — Controlled Rollback Procedure (Preserving v53)
1. **If frontend `verifiedAlternatives` was enabled:** disable frontend config flag and redeploy frontend ZIP **before** reverting backend CORS.
2. **Unset any V54 settings** added after deploy using `ops/release/set-lambda-settings.cjs --unset ... --apply --approved-by <owner>` (waiter + hash verification confirm restoration to `23d94e8c07a472bc418e8fab`).
3. **Restore Lambda v53 code:** `aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://<preserved-v53.zip> --region us-east-2`, wait via `aws lambda wait function-updated-v2`, verify `CodeSha256 === PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=` and `configurationHash === 23d94e8c07a472bc418e8fab`.
4. **Verify restoration:** Run 1 guest smoke check + 1 team smoke check confirming customer search functionality and quota fingerprint parity.
