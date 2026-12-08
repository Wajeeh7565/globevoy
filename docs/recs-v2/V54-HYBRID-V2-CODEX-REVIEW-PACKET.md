# GV-V54 Hybrid V2 — Independent Codex Review Packet

**Prepared:** 8 December 2026
**RC Branch:** `integration/v54-hybrid-v2-rc` (branched cleanly from production `origin/main` `47e3dbd`, preserving PR #301 shared DynamoDB client)
**Reference PR #307:** Explicitly NOT merged (stale draft superseded by reviewed PRs #299–#306).
**Production / Paid API Actions Taken:** **None.** Zero production deploys, zero AWS setting mutations, zero paid Ignav/AeroDataBox/SerpApi calls.

---

## 1. Integrated PRs & Phase 1–6 Commits for Review

All 7 corrected Phase 2 PRs were verified against remote GitHub refs and merged onto `47e3dbd` in clean dependency order:

| Source | Head SHA | Scope & Review Verification |
| --- | --- | --- |
| Base `main` | `47e3dbd` | PR #301 shared DynamoDB client fix (`fare-map-store-shared-client.test.cjs` PASS) |
| PR #303 | `62e1fba` | Nuitée diagnostic `errorClass` restricted to frozen allow-list (`nuitee-live-stays.test.cjs` PASS) |
| PR #302 | `1714774` | Durable per-request S3 calendar claims, fail-closed claim write, evidence-only `--reconcile` (`ignav-calendar-claims.test.cjs` PASS) |
| PR #305 | `8857bb0` | Restricted/allow-listed, fresh, reproducible evidence exports & layover replay (`evidence-export-protections.test.cjs`, `layover-rule-replay.test.cjs` PASS) |
| PR #306 | `3df8844` | `V54-OPERATIONS.md`, guarded `set-lambda-settings.cjs` refusing secrets/quotas/infra/`PLANNER_V2`, safe SerpApi pilot (`production-settings-tooling.test.cjs` PASS) |
| PR #299 | `c647b7d` | 101 Gemini Group 1 factual destination corrections + GeoNames provenance + derived search-name tests (`factual-corrections-v54.test.cjs` PASS) |
| PR #300 | `a634b22` | V54 Shuffle flags, early travel burden, exact failure scope, archive floor guard, Nuitée V1 cohort (all default off) |
| PR #304 | `b434603` | AeroDataBox RapidAPI safety (atomic reservations, lock, exact host `https://aerodatabox.p.rapidapi.com`, 7-day retention/purge, overlap union, seasonal 7-day weeks). **Confirmed zero diff vs #304 on the 3 files overlapping with #300** (`schedule-intelligence.js`, `collect-schedules.cjs`, `schedule-intelligence.test.cjs`). |

### New Commits Added on `integration/v54-hybrid-v2-rc`

1. **`2f6c0c0` (Phase 1 — Shuffle token security fix):**
   - `backend/services/domain/tours/verified-alternatives.js`: `binding()` now strictly requires a valid anonymous browser session (`^[A-Za-z0-9_-]{32,64}$`) on both `retain()` and `take()`. Sessionless requests receive `null` and fall back to normal verification.
   - `take()` synchronously deletes the presented token **before** inspecting spares (preventing concurrent double-redemption) and mints a fresh single-use 192-bit token if a second spare remains (preserving the original 90 s TTL).
   - `frontend/runtime/api-client.js` & `frontend/scripts/trip-search.js`: While `verifiedAlternatives` config is false (default), sends **zero** `X-GV-Alternative-*` headers. Once enabled (backend CORS deployed first), sends anonymous `sessionStorage` `X-GV-Alternative-Session` on guest searches and consumes stored tokens locally before dispatch on Shuffle. Never sends a token without a session.
   - Tests: `v54-verified-alternatives.test.cjs`, `v54-shuffle-parity.test.cjs` (including concurrent `Promise.all` redemption and unchanged `DEFAULT_OFF_DIGEST`), `v54-alternative-headers.test.cjs`.
2. **`11aeec3` (Phase 4 — Frontend reliability & duplicate-request elimination):**
   - `frontend/scripts/trip-search.js`: Removed the narrow `torontoCad || refresh` guard so **any** transport/timeout/HTTP error (`!payload`) stops immediately instead of falling through to legacy `findTripsByRole()` (which caused dual `serverOutcomes` of 1+4 trips and wasted Ignav spend on Dec 8 for Toronto C$7.5k–10k and London GBP). Added in-flight request deduplication (`inFlightSearches`) and `pagehide`/`beforeunload` unload tracking to stop false `api_error` analytics during page navigation.
   - `frontend/scripts/results.js`: Defers `run()` until `prerenderingchange` when `document.prerendering === true` so browser prerenders never trigger paid searches.
   - Tests: `tests/frontend/v54-frontend-reliability.test.cjs` (4/4 PASS).
3. **`35f4f3b` + Phase 6 commit (Phases 2 & 3 — Hybrid V2 quality, efficiency & AeroDataBox runtime wiring):**
   - `backend/services/domain/schedules/schedule-intelligence.js`: Added `minArrivalDayOffset`, advisory `scoreLeg()`/`screenItinerary()` (strictly neutral `0` on `unknown`/unobserved routes, never equates frequency with cheapness), `scheduleArrivalOffset()`, and safe `loadScheduleIndex()` (only `gv-schedule-route-stats-v1`, enforces `expiresAt > now`).
   - `backend/services/domain/planner-v2/feasibility.js`: Incorporates `scheduleArrivalOffset` floor when `SCHEDULE_PRESCREEN=on` so overnight eastbound routes allocate sufficient destination-local nights before verification.
   - `backend/services/domain/planner-v2/ranking.js`: Added `FARE_MAP_TARGET_BAND` parsing (`parseTargetBand`), high-budget `ambition` & `headroom` features (gated behind `PLANNER_V2_QUALITY_V54=on`), and advisory `schedule` feature (`SCHEDULE_PRESCREEN=on`).
   - `backend/services/domain/planner-v2/v2-optimizer.js`: Added region-diversified onward city reads (`selectOnwardCities`, gated behind `PLANNER_V2_DIVERSE_READS=on` / `PLANNER_V2_QUALITY_V54=on`) and `schedulePrescreen` diagnostics (`shadow` and `on`).
   - `backend/services/domain/planner-v2/verification-planner.js`: Added shared Ignav leg bonus (`shareBonus` on candidates 2+, never penalizing lead multi-city leg count), low-`pWithinLimit` discount, and adaptive single-card Round 1 spare sizing.
   - `backend/services/domain/tours/generated-tour.js`: Wired `SCHEDULE_PRESCREEN` (`off`|`shadow`|`on`, demotes impractical without dropping) and `FARE_MAP_GUEST_ADAPTIVE_ROUND` (both default off; `DEFAULT_OFF_DIGEST` unchanged).
   - Tests: `tests/backend/v54-hybrid-quality-and-schedules.test.cjs` (6/6 PASS) + `tests/performance/v54-hybrid-v2-benchmark.cjs` (24-case matched benchmark).

---

## 2. Independent Verification Checks for Codex

Codex should independently audit:

1. **Shuffle token concurrency & CORS rollout:** Verify `verified-alternatives.js` atomic `entries.delete(token)` + token rotation preserves original `until` TTL, rejects missing/mismatched sessions, and that `trip-search.js` sends zero custom headers until `verifiedAlternatives: true` is enabled after backend CORS deployment.
2. **PR #300 vs PR #304 merge integrity:** Confirm `git diff b434603..HEAD -- backend/services/domain/schedules/schedule-intelligence.js ops/schedules/collect-schedules.cjs` adds only the Phase 3 advisory exports without weakening any PR #304 safety/retention/host-allowlist checks.
3. **Disabled-mode equivalence:** Re-run `tests/backend/v54-shuffle-parity.test.cjs` (`DEFAULT_OFF_DIGEST = 03767a47fa53a0e14da35992ab11416fe469b557605a1270907da110b1bfed7c`) and full `npm test` + `npm run test:release` with all new flags unset.
4. **Frontend `findTripsByRole` guard:** Confirm legacy non-pool responses (`payload && !payload.poolMode`) still work while transport errors (`!payload`) never fan out for any origin, currency, or budget.
5. **Phase 5 Tier A remaining 42 jobs manifest:** Inspect `.cache/v54-tier-a/remaining-manifest.json` (`v54p2-cal-013-09..11`, 14 jobs × 3 = 42 jobs, max US$0.084) against S3 `fare-calendar/YTO/matrix.json.gz` (144/186 daily intercity pair-months present) and DynamoDB quota (`calendar: 699/1090`, `monthly: 2684/4750`, `daily: 123/670`).
6. **Staged rollout safety:** Confirm all new flags (`PLANNER_V2`, `PLANNER_V2_QUALITY_V54`, `PLANNER_V2_DIVERSE_READS`, `SCHEDULE_PRESCREEN`, `FARE_MAP_EARLY_TRAVEL_BURDEN`, `FARE_MAP_EXACT_FAILURE_SCOPE`, `FARE_MAP_VERIFIED_ALTERNATIVES`, `FARE_MAP_GUEST_ADAPTIVE_ROUND`) remain **unset (off)** at initial production deployment, and rollback to Version 53 (`CodeSha256: PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`, config hash `23d94e8c07a472bc418e8fab`) is intact.

---

## 3. Staged Rollout & Rollback Procedure (Owner Approval Required)

**Reproducible V54 RC Package (built offline, zero AWS modifications):**
- **Artifact:** `.cache/v54-hybrid-v2-rc.zip` (`4,530` files, `9,360,541` bytes, `--enable-production-accounts`)
- **CodeSha256 (base64):** `ceXrKAJzWB4lG/ldAvaaaKBlRXEINz1wvJXT8Axfj68=`
- **SHA-256 (hex):** `71e5eb280273581e251bf95d02f69a68a065457108373d70bc95d3f00c5f8faf`
- **Entrypoint & offline package checks:** `src/lambda.handler`, `GV-PRODUCTION-ACCOUNT: PASS`, `PASS artifact opt-in/default-off, public API delegation and zero environment changes`

1. **Staging validation first (`globevoy-recommendations-staging`):** Note staging currently runs 512 MB / 60 s (vs prod 1,769 MB / 90 s, last modified 2026-11-12); align staging memory/timeout or validate latency/RSS there before production.
2. **Deploy inert V54 RC to production Lambda (`globevoy-recommendations`, all new flags off):** Verify `set-lambda-settings.cjs --show` matches `23d94e8c07a472bc418e8fab` (70 settings) and run 1 guest + 1 team smoke search.
3. **Run remaining 42 Tier A calendar jobs (owner approval, max US$0.084):** Execute `ops/ignav/run-calendar-events.cjs` on `v54p2-cal-013-09..11` using PR #302's durable pre-send claims.
4. **Team-account validation (`PLANNER_V2_TEAM_MODE=on`):** Enable `PLANNER_V2_QUALITY_V54=on`, `SCHEDULE_PRESCREEN=shadow` (then `on` with derived S3/bundled stats), and `GV_ANALYTICS_VERIFICATION_STAY_COSTS=on` for team testing; verify 0 budget violations, latency, and Ignav/search before any public Hybrid V2 decision.
5. **Rollback:** Redeploy Version 53 ZIP (`PRtAYfuR2tAf7E9rPcq4pjvpodgp+WwkKI78pKDEsu0=`) and unset any enabled feature flags via `ops/release/set-lambda-settings.cjs`.
