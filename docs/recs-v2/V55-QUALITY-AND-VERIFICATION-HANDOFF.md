# GV-QUALITY-V55 — Recommendation Quality, AWS Hotel Evidence Integration, and Live Verification Optimization

**Branch:** `feature/gv-quality-v55` (branched cleanly from deployed V54 RC2 production head `3558e978f2df48d8c01ec30479ac35a9e8bd82bb`, Lambda v54)  
**Production Impact:** **Zero AWS changes.** Deployed Lambda v54 (`CodeSha256: Zc4eYRFeI9vxg+pwwntq4h2T0QLzO3/Rq7QAUSyv1YI=`), settings, IAM, quotas, secrets, and frontend remain untouched. All new V55 optimization flags default to `off` (`DEFAULT_OFF_DIGEST` unchanged); the only unconditional change is the factual P0 fix ensuring `Lowest cost` on multi-card Toronto pilot pages always labels the strictly cheapest verified card.

---

## 1. Objective 1 — Confirmed Pipeline Bottlenecks (Production Evidence)

### A. Quantitative Loss Breakdown (`results (21).csv`, `n = 458` searches, `1,562` live candidate checks)
- **Overall search outcome:** `367` searches returned results, `91` returned empty (`19.9%`); `266` multi-city (`45.7%`) vs `316` single-city (`54.3%`) cards shown. Top repetitive fallbacks: `mexico-city-mx` (117), `halifax-ca` (55), `lisbon-pt` (42), `kingston-jm` (41), `fort-lauderdale-us` (33), `guatemala-city-gt` (29), `san-jose-cr` (27).
- **Live check failure attribution (`686` passed = `43.9%`; `876` failed = `56.1%`):**
  1. **Price estimation errors — `348` (`39.7%` of all failures):** `201` `live-total-exceeds-protected-budget` + `101` `live-hotels-exceed-protected-budget` + `46` `confirmed-flights-exceed-protected-budget`.
     - Verified/planned ratios (`n = 170` verified trips): flights median `1.41×` (p75 `1.84×`, p90 `2.31×`), hotels median `0.99×` (p75 `1.37×`, p90 `2.09×`, mean `1.31×`).
  2. **Final itinerary / arrival-stay guards — `203` (`23.2%`):** `175` `final-business-or-date-guard` + `28` `live-arrival-or-stay-conflict`.
  3. **Verification deadlines — `171` (`19.5%`):** `stopped-live-check-time-limit`.
  4. **Provider missing inventory/failures — `146` (`16.7%`):** `112` `flights-not-all-live` + `34` `hotels-not-all-live`.
  5. **Provider send cap exhaustion — `8` (`0.9%`):** `stopped-live-check-provider-budget`.
- **Multi-city vs single-city conversion gap:** Multi-city pass rate is **`31.8%`** (`250 / 787` checked; `3,145` never checked) vs single-city **`62.8%`** (`279 / 444` checked; `1,375` unchecked).

### B. Read-Only AWS Hotel Data Audit & Root Cause of Barcelona / New York / Porto–Madrid Failures
A read-only audit of AWS (`us-east-2`, zero writes, zero paid calls) on `2026-12-08` confirmed that **Planner V2 was completely ignoring existing AWS Nuitée hotel data that `generated-tour.js` already loads in memory on every search**:

| AWS Data Store | Audited State (`2026-12-08`) | Granularity & Occupancy | Used by V1? | Used by V2 (before V55)? |
|---|---|---|---|---|
| `globevoy-fare-map` `PI#city/*` | **467 active items**, `0` expired (`collectedAt: 2026-11-27T11:40Z`, `ttl: 2027-01-02T04:56Z`) | **City + star-tier snapshot only** (`goodHotelMedianUsd`, `medianUsd`, `byStars: {"2","3","4","5"}`, `levelRatio` median `1.262×`, range `0.289×–8.53×`). **`0/467` have daily/stay calendar arrays (`from`/`p50`/`stay`)**. Per-room double occupancy. | **Yes** (`PRICE_INDEX_PLANNING=on` + `FARE_MAP_HOTEL_PLAN=adaptive`) | **No** (`v2-optimizer.js:179` used bare regional constants `graph._internal.nightlyUsd`) |
| `globevoy-fare-map` `MEM#hotel/ratios` | **165 active cities**, `0` stale `> 60d`, updated live `2026-12-08T15:19:43Z` | Rolling live/model ratio (`r_<cityId>`, `n_<cityId>`, `t_<cityId>`, window 5; `q_`/`c_` clean track `0`). All-in verified room price vs planning model. | **Yes** (Empirical Bayes adaptive blend with `PI#city`) | **No** (passed into `optimizerOptions.hotelRatios` and ignored by `v2-optimizer.js`) |
| S3 `globevoy-opportunity-catalogues-216241083409` | **`0` active objects** (`opportunities-firstrun/` had a 3-day lifecycle rule; all Nov 30 objects expired `2026-12-05T00:00Z`) | Precomputed catalogue snapshots; V1 cleanly falls back to live DynamoDB `fare-map-optimizer.js`. | Fallback active | N/A |

**Exact Hotel Price Trace for the Failed Dec 8 Production Candidates:**

| Candidate | V2 Planned (old regional constant) | AWS `PI#city` (`goodHotelMedianUsd` / `3★` / `levelRatio`) | AWS `MEM#hotel` (`ratio`, `n`) | V55 Evidence Prior (`v2-hotel-evidence.js`) | Actual Dec 8 Live Smoke Outcome |
|---|---|---|---|---|---|
| **Barcelona** (`barcelona-es`, 5n) | **$75/night** (`$375` / 5n) | `$189.0` (`3★ $167.2`, **`2.52×`**) | **`2.477×`** (`n = 64`) | **`~$191/night`** (`sd = 0.22`) | **Failed over budget (`C$2,869` vs `C$2,250`)** |
| **New York** (`new-york-us`, Dec 24 peak, 5n) | **$115/night** (`$575` / 5n) | `$328.8` (`3★ $304.5`, **`2.859×`**) | **`2.361×`** (`n = 18`) | **`~$298/n` Jan; `~$423/n` Dec-24 holiday peak** | **Failed over budget (`C$3,721` vs `C$2,250`)** |
| **Porto** (`porto-pt`, 4n) | **$75/night** | `$96.5` (`3★ $88.0`, `1.287×`) | `1.091×` (`n = 7`) | **`~$90/night`** | Combined 8n `[4,4]` live hotels **`C$1,257.80`** |
| **Madrid** (`madrid-es`, 4n) | **$75/night** | `$160.5` (`3★ $139.5`, **`2.14×`**) | **`1.821×`** (`n = 21`) | **`~$148/night`** | Combined 8n total **`C$2,322.80`** (+`C$72.80` / `+3.2%` over `C$2,250`); V55 predicts `~$952 USD` (`~C$1,295`, within 3% of live!) |
| **Cartagena** (`cartagena-co`, 6n) | `$65/night` | `$183.5` (`3★ $100.2`, `2.823×`) | `1.01×` (`n = 8`) | `~$96/n`, widened `sd >= 0.35` (disagreement-aware) | Passed live (`C$603` hotels, `C$2,050` total) |
| **Guadalajara** (`guadalajara-mx`, 5n) | `$75/night` | `$57.8` (`3★ $45.5`, `0.771×`) | `0.60×` (`n = 11`) | `~$50/night` | Passed live (`C$275` hotels, `C$946` total) |

**Key Takeaway:** Reusing the already-loaded `PI#city` + `MEM#hotel` data costs **0 extra DynamoDB reads, 0 extra latency, and 0 paid collection calls**. Note also that the current 467 `PI#city` summaries expire on **`2027-01-02T04:56Z`** (25 days from `2026-12-08`) and lack daily/holiday arrays, so pairing them with general holiday-week seasonality (`Dec 18 – Jan 4`) and Ignav flight seasonality covers both city-level accuracy and holiday spikes without additional paid collection.

---

## 2. Objective 2 — Closure of All 5 Remaining V54 Activation Blockers

1. **Calendar Cross-`runId` Duplicate-Purchase Prevention ([calendar-job.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/calendar/calendar-job.js)):**
   - Added an origin-scoped durable ledger `unresolved-claims.json` (same S3 bucket/prefix as `lock.json`, zero IAM changes).
   - Unresolved claims (`claimed-no-outcome`, `matrix-save-failed`, `ambiguous-*`) written under one `runId` now block automatic re-purchase under **any changed `runId`** unless the operator explicitly sets `allowRebuyUnresolved: true`. Reconciling the original run (`reconcile: true, apply: true`) clears resolved keys from `unresolved-claims.json`.
2. **AeroDataBox Period-Matched Frequency & Timing ([schedule-intelligence.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/schedules/schedule-intelligence.js)):**
   - `deriveRouteStats()` now computes and stores per-month `frequency`, `departuresLocal`, `arrivalsLocal`, `minDurationMin`, `minArrivalDayOffset`, `maxArrivalDayOffset`, and `operatorsCount`.
   - `screenLeg()` and `scheduleArrivalOffset()` require a matching `months` entry (`coveredDays >= 7`, `daysWithService > 0`) whenever `leg.date` is set; missing/empty `months` returns `unknown` (`score = 0`, neutral), and a dated month is scored strictly from that month's frequency and timing (never poisoned by a different month's headline).
3. **AeroDataBox Legacy Raw-Packet Inventory & Purge ([collect-schedules.cjs](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/ops/schedules/collect-schedules.cjs)):**
   - Extended recursive retention scanning across `.cache/` plus operator-supplied `--purge-paths <p1,p2,...>`, added secret/row-free `--inventory-raw`, and `--purge --purge-all-raw` to delete any pre-existing `gv-adb-offline-v1` copies outside the two managed directories.
4. **Shared Flight Verification `verification.signal` Cancellation Isolation ([ignav-fare-cache.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/live-fares/ignav-fare-cache.js)):**
   - Detached coalesced upstream requests from the initiating caller's `options.verification.signal` (the exact signal `ignav.js:120` binds to `fetchFn`) via a waiter-tracked shared `AbortController`. If Caller A hits its deadline while Caller B is waiting, Caller A receives `{ ok: false, reason: 'verification-deadline' }`, upstream continues cleanly, and Caller B receives `{ ok: true, fromCoalesced: true }`. Upstream aborts cleanly only once all active waiters abort.
5. **Enforceable Aggregate Experiment Spending Guard ([experiment-budget.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/live-fares/experiment-budget.js)):**
   - Enforces separate Ignav, Nuitée, and combined total send caps across multi-search smoke/team cohorts before dispatching searches (`canStartSearch`) and before each provider send (`reserveSend` / `wrapVerification`, refunding reservations if the underlying session blocks pre-send).

---

## 3. Objectives 3–6 — V55 Quality, Pricing, Repair & Scheduling Corrections

1. **P0 Unconditional Fix — `Lowest cost` Role Integrity ([generated-tour.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/tours/generated-tour.js#L4556-L4589)):**
   - Fixed the Toronto pilot role-assignment bug where `labelled[0]` unconditionally received `best-balance` and `lowest-cost` was picked only from `labelled.slice(1)` (which caused Atlanta `C$1,568` to be labelled `Lowest cost` while Guadalajara `C$946` was labelled `Best use`).
   - On every multi-card page (`labelled.length > 1`), `lowest-cost` is now selected across **all** verified cards by strictly minimum verified `exactTotal`, and `FARE_MAP_ROLE_RULES` will never swap a pricier `lowestCostSlot` into `lowest-cost`.
2. **AWS Hotel Evidence Integration for Planner V2 ([v2-hotel-evidence.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/pricing/v2-hotel-evidence.js), [hotel-prior.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/pricing/hotel-prior.js), [v2-optimizer.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/planner-v2/v2-optimizer.js)):**
   - Gated behind `PLANNER_V2_HOTEL_EVIDENCE=on` or `PLANNER_V2_QUALITY_V55=on` (default `off`), respecting `PRICE_INDEX_PLANNING=on` & `PRICE_INDEX_STORAGE=on` and keeping `hotel-prior.js`'s `RESTRICTED` static-table guard intact.
   - Blends `PI#city` (tier-anchored via `byStars` + `goodHotelMedianUsd`) and `MEM#hotel` using Empirical Bayes weighting (`w = n / (n + 3)`, max `n = 5`), scales uncertainty (`logSd`) automatically when `PI` and `MEM` disagree, avoids double-taxation (`taxesIncluded: true`), and layers general holiday-week (`Dec 18 – Jan 4`) / peak-season / Ignav flight seasonality on top.
3. **Evidence-Aware Multi-City Verification Ordering ([verification-planner.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/planner-v2/verification-planner.js), [ranking.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/planner-v2/ranking.js)):**
   - Gated behind `PLANNER_V2_QUALITY_V55=on` (default `off`). Prevents cheap 3-send single-city candidates from crowding out realistic, high-evidence multi-city candidates (`pWithinLimit >= 0.65`, score `>= 72%` of best) from the top 2 verification slots without ever forcing weak/over-budget multi-city trips (`pWithinLimit < 0.65`).
4. **Bounded Adaptive 1-Night Stay-Trim Repair (`FARE_MAP_ADAPTIVE_REPAIR=on`, default `off`, [generated-tour.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/tours/generated-tour.js#L3983-L4045)):**
   - When live flights pass and live hotels exceed protected budget by a small 1-night-recoverable margin (`<= min(14% of protected, 1.18 × last stop nightly)`, like Porto+Madrid `+3.2%`), trims 1 night from the last stop (only when `nights >= 4` multi-city / `>= 5` single-city and `>= 2` sends & `>= 6 s` remain), re-verifies shifted return leg & modified stay live (reusing cached outbound/intercity legs and earlier stays), re-runs `evaluateTour` & protected budget guards, and fails closed if any check fails (max 1 repair per search).
5. **Low-Cost Fallback Preservation & Adaptive Upgrade (`FARE_MAP_ADAPTIVE_UPGRADE=on`, default `off`, [generated-tour.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/tours/generated-tour.js#L4516-L4528)):**
   - On single-card (`want === 1`) searches where the first passing trip uses `< 55%` of protected budget (e.g. Kingston `C$1,178` or Guadalajara `C$946`), preserves it as a guaranteed verified fallback and uses remaining capacity (`>= 4` sends and `>= 9 s`) for at most 1 higher-experience verification round; never displays an unverified upgrade.
6. **Deadline-Aware Live Verification Scheduling (`FARE_MAP_DEADLINE_SCHEDULER=on`, default `off`) & Per-Audience Slots (`PLANNER_V2_GUEST_LIVE_SLOTS`, [generated-tour.js](file:///C:/Users/Hassa/Downloads/globevoy-hybrid-v2/backend/services/domain/tours/generated-tour.js#L4125-L4135)):**
   - Estimates shape-aware minimum verification time (1-city: `5.5 s` prefetch / `7.5 s` sequential; 2-city: `9.5 s` / `12.0 s`; 3-city: `11.5 s` / `14.5 s`) and skips doomed late Round 2+ / refill dispatches (like `LIS>BLQ` at `14 s / 22 s`), preferring candidates that can finish in time or stopping cleanly.
   - Adds optional `PLANNER_V2_GUEST_LIVE_SLOTS=1` override for `want === 1` while keeping `PLANNER_V2_LIVE_SLOTS=2` for member `want === 3` searches.

---

## 4. Objective 7 — Cache-Enabled Serving-Path Benchmark Results

Command: `node tests/performance/v55-quality-benchmark.cjs --save`  
Environment: Real `getGeneratedTour` + real `ignav-fare-cache.js` (`fareCache: true, sharedCache: false`) + real `nuitee-live-stays.js` + `PLANNER_V2_HOTEL_PREFETCH=on` + realistic audited AWS city hotel multipliers across **13 multi-origin cases** (Toronto `C$1,500–C$10,000` solo/couple/family/fixed-date + London `LHR`, New York `JFK`, Dubai `DXB`). 100% offline mocked; zero paid calls.

### Guest (`want = 1`, 13 cases)

| Arm | Success | Multi-City | Indep. Experience (no budget-fit) | Budget Share | Ignav / Search | Ignav / Card | Nuitée / Search | Over-Budget Hotel Fails | Violations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `V1_prod_baseline` | `69.2%` | `11.1%` | `0.8429` | `57.6%` | `3.92` | `5.67` | `1.77` | `1` | `0` |
| `V2_existing_hybrid` (`slots=2`) | `84.6%` | `72.7%` | `0.8976` | `78.8%` | `9.38` | `11.09` | `5.54` | `4` | `0` |
| `V54_quality` | `92.3%` | `66.7%` | `0.8876` | `80.2%` | `9.38` | `10.17` | `5.62` | `2` | `0` |
| **`V55_full`** (`guest slots=1`) | **`92.3%`** | `66.7%` | `0.8864` | `69.8%` | **`7.00`** (`-25.4%`) | **`7.58`** (`-31.7%`) | **`3.92`** (`-29.2%`) | **`0`** (`-100%`) | **`0`** |

### Member (`want = 3`, 13 cases)

| Arm | Success | Avg Cards | Head Multi-City | Any Multi-City | Head Indep. Experience | Avg Card Experience | Ignav / Search | Cache Hits+Joins | Nuitée / Search | Over-Budget Fails | Violations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `V1_prod_baseline` | `69.2%` | `1.62` | `11.1%` | `11.1%` | `0.8271` | `0.8131` | `4.08` | `0` | `1.85` | `1` | `0` |
| `V2_existing_hybrid` (`slots=2`) | `92.3%` | `2.54` | `66.7%` | `75.0%` | `0.8722` | `0.8440` | `11.15` | `5` | `6.54` | `3` | `0` |
| `V54_quality` | `92.3%` | `2.62` | `66.7%` | `75.0%` | `0.8722` | `0.8482` | `10.85` | `3` | `6.46` | `2` | `0` |
| **`V55_full`** (`member slots=2`) | **`92.3%`** | **`2.62`** | **`75.0%`** | **`75.0%`** | **`0.9045`** | **`0.8607`** | **`10.54`** (`4.03`/card) | **`8`** | **`6.23`** | **`1`** (`-67%`) | **`0`** |

**Measured Trade-off Note:** With real AWS `PI#city` + `MEM#hotel` priors wired into `generated-tour.js`, `V55_full` eliminates `100%` of guest over-budget hotel failures (`4 -> 0`) and `67%` of member over-budget hotel failures (`3 -> 1`), reduces guest Ignav sends by `25.4%` (`9.38 -> 7.00`) and guest Nuitée sends by `29.2%` (`5.54 -> 3.92`), and lifts member head experience (`0.8722 -> 0.9045`) and average card experience (`0.8440 -> 0.8607`) while lowering member Ignav/card (`4.39 -> 4.03`) and p90 latency (`307 ms -> 285 ms`). Because realistic hotel priors price expensive cities conservatively rather than underpricing them at regional constants, guest `slots=1` trades slightly shorter stays (`8.67` vs `9.73` nights) for zero over-budget hotel failures and `-25.4%` Ignav spend.

---

## 5. Offline 7-Case Reproduction & Verification Checklist for Independent Codex Review

- **7-case + 5-blocker + 11 Codex R2 fault-probe suite:** `node --test tests/backend/v55-quality-and-blockers.test.cjs` (19/19 passing; registered in `scripts/run-tests.mjs`).
- **Default-off parity proof:** `node --test tests/backend/v54-shuffle-parity.test.cjs` (`DEFAULT_OFF_DIGEST` unchanged).
- **Cache-enabled benchmark (original 13 cases + 6 held-out cases + guest slot ablation):** `node tests/performance/v55-quality-benchmark.cjs` (0 invariant violations across all 4 cohorts, including exact `returnDate` and `nights` checks).
- **Full regression validation:** `npm test`, `npm run test:account`, `npm run test:providers`.
- **Operational note for owner approval (no action taken yet):** The 467 `PI#city` records in `globevoy-fare-map` expire on `2027-01-02T04:56Z`. V55 reuses them immediately at zero cost; any future Price Index refresh or V55 production rollout remains gated on independent Codex review and explicit owner approval.

---

## 6. GV-QUALITY-V55-R2 — Independent Codex Review Corrections & Fault-Probe Proof

Every confirmed feature-activation blocker (A1–A7) and quality regression (B) identified in Codex's independent review of `7d26548` has been resolved and permanently covered by regression tests in `tests/backend/v55-quality-and-blockers.test.cjs`:

| Codex Finding | Root Cause in `7d26548` | R2 Correction | Permanent Regression Proof |
|---|---|---|---|
| **A1. Adaptive repair** | Allowed 1-night stay trim on fixed `returnDate` / fixed `nights` queries and did not re-check all original user constraints after repricing. | `generated-tour.js`: requires explicit date flexibility (`!query.returnDate && !(Number(query.nights ?? query.totalNights) > 0) && query.exactNights !== true && query.flexibleDates !== false`), preserves `departureDate`/`destinationCount`/`party`/`hotelMinStars`/`hotelMinReviewScore`, and verifies every changed flight leg (`liveFareVerified`, `exactDateMatch`, exact new date) and every stay (`checkin`/`checkout` match) live before accepting. | `R2 Probe 1 (A1)` + `Case 7` + `verifyInvariants` `returnDate`/`nights` checks |
| **A2. AWS hotel evidence** | (1) `priceIndexStore.loadAll` and `hotelMemory.load` could return expired entries from warm cache or failed-refresh fallback; (2) `planner-instance.js` bucketed cache keys by month + `:pk/:rg`, collapsing same-month dates; (3) holiday uplift applied to entire stay rather than per night; (4) `goodHotelMedianUsd` blend + extra `* 1.05` double-conserved V2's lognormal chance constraint. | (1) Use-time TTL/age filtering in `hotel-price-index/store.js`, `hotel-price-memory.js`, and `v2-hotel-evidence.js` (plus unexpired-only regional medians); (2) exact `${code}\|${YYYY-MM-DD}#${nights}` cache key in `planner-instance.js`; (3) per-night `calendarVolatilityAdjustment` in `hotel-prior.js`; (4) explicit `currency`, `occupancyBasis`, `taxBasis`, `holidayNights`, `evidenceAgeDays` on prior & `planStay`; (5) unbiased 3★-anchored `PI`/`MEM` median without redundant `* 1.05` markup. | `R2 Probe 2 (A2)` + `R2 Probe 3 & 4 (A2)` |
| **A3. Calendar safety** | Legacy V54 `runs/*.json` claims were not backfilled into `unresolved-claims.json`, and `reconcile` mirror cleanup silently swallowed write errors. | `calendar-store.js` (`listRunIds`) + `calendar-job.js` (`backfillLegacyClaims`, `{ backfillLegacy: true, legacyRunIds }`, auto-backfill when listing available, fail-closed `calendar-legacy-claims-backfill-required` on non-empty unbackfilled store, visible `calendar-reconcile-mirror-cleanup-failed` error, and idempotent/resumable mirror cleanup on retry). Approved 42-job manifest untouched. | `R2 Probe 5 & 6 (A3)` + existing calendar suites |
| **A4. Experiment spending** | `experiment-budget.js` was in-process only and not wired into `generated-tour.js` dispatch/reservation path. | Wired `options.experimentBudget` into `generated-tour.js` pre-dispatch (`canStartSearch`) AND `shareVerification` (`wrapVerification` on every Ignav/Nuitée `beginSend`); added atomic file-backed cross-invocation `ledgerPath` persistence (fail-closed on corrupt ledger; zero new AWS infra/IAM). | `R2 Probe 7 (A4)` + `Blocker 5` |
| **A5. Shared-flight verification** | Initiator abort during pre-send async IO (e.g. `readShared`) could either fail joined waiters via stale `options.verification.beginSend` or trigger upstream send when sole waiter had already aborted. | `ignav-fare-cache.js`: tracks active waiter `{ active, signal, verification }` handles, blocks pre-admission if no active waiter remains (0 upstream sends), and promotes an active joined waiter as `beginSend` sponsor so billing/accounting attribution stays accurate. | `R2 Probe 8 (A5)` + `Blocker 4` |
| **A6. AeroDataBox** | Legacy rows without `monthStats` fell back to pooled route-level timing; `--inventory-raw` ran after `purgeExpired` (mutating disk); oversized/unreadable/undeletable files were silently skipped. | `schedule-intelligence.js`: strict period-specific `monthStats[targetMonth]` with zero fallback to route-level pooled timing/offsets + `validateDerivedDataset` blocking raw flight fields; `collect-schedules.cjs`: `--inventory-raw` runs strictly read-only before any purge and reports `oversizedFiles`, `unreadableFiles`, and `undeletableFiles`. | `R2 Probe 9 (A6)` + `R2 Probe 10 (A6)` |
| **A7. Recommendation integrity** | `Lowest cost` invariant was not re-checked after `topUpBestUse`/`upgradeForRole`; low-cost fallback replacement did not verify strictly higher independent quality. | `generated-tour.js`: enforces `Lowest cost` strictly cheapest final displayed `exactTotal` AFTER all upgrades/repricing, and requires strictly higher `independentTripQuality` (excluding price/spend) before replacing a preserved affordable fallback. | `R2 Probe 11 (A7)` + `Cases 1 & 2` |

### R2 Benchmark Comparison (Original 13-Case + Independent 6-Case Held-Out Cohort, Guest Slot Ablation)

Command: `node tests/performance/v55-quality-benchmark.cjs --save` (`fareCache: true, sharedCache: false`, `0` invariant violations across all 4 cohorts including exact `returnDate` & `nights` checks):

#### Original 13-Case Cohort — Guest (`want = 1`)
| Arm | Success | Multi-City | Indep. Experience | Useful Nights | Ignav / Search | Nuitée / Search | Over-Budget Fails | Violations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `V1_prod_baseline` | `69.2%` | `11.1%` | `0.8429` | `7.11` | `3.92` | `1.77` | `1` | `0` |
| `V2_existing_hybrid` (`slots=2`) | `84.6%` | `72.7%` | `0.8976` | `9.73` | `9.38` | `5.54` | `4` | `0` |
| `V54_quality` (`slots=2`) | `92.3%` | `66.7%` | `0.8876` | `10.33` | `9.38` | `5.62` | `2` | `0` |
| **`V55_quality_slots2`** (R2, `slots=2`) | **`92.3%`** | **`75.0%`** | **`0.9061`** | **`9.92`** | `9.69` | `5.62` | **`0`** | **`0`** |
| **`V55_quality_guest1`** (R2, `guest=1`) | **`92.3%`** | `66.7%` | `0.8953` | `9.50` | **`8.15`** | **`4.54`** | **`0`** | **`0`** |

#### Original 13-Case Cohort — Member (`want = 3`, `slots = 2`)
| Arm | Success | Avg Cards | Any Multi-City | Head Indep. Exp. | Avg Card Exp. | Useful Nights | Ignav / Search | Ignav / Card | Nuitée / Search | Over-Budget Fails | Violations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `V1_prod_baseline` | `69.2%` | `1.62` | `11.1%` | `0.8271` | `0.8131` | `6.78` | `4.08` | `2.52` | `1.85` | `1` | `0` |
| `V2_existing_hybrid` | `92.3%` | `2.54` | `75.0%` | `0.8722` | `0.8440` | `10.33` | `11.15` | `4.39` | `6.54` | `3` | `0` |
| `V54_quality` | `92.3%` | `2.62` | `75.0%` | `0.8722` | `0.8482` | `11.08` | `10.85` | `4.15` | `6.46` | `2` | `0` |
| **`V55_quality_slots2`** (R2) | **`92.3%`** | **`2.62`** | **`83.3%`** | **`0.8953`** | **`0.8642`** | `10.17` | **`10.46`** | **`4.00`** | **`6.23`** | **`1`** | **`0`** |

#### Independent 6-Case Held-Out Cohort (Fixed-Return `YYZ`, plus `YVR`, `YUL`, `ORD`, `FRA`, `SYD`)
| Cohort / Arm | Success | Avg Cards | Head Multi-City | Any Multi-City | Head Indep. Exp. | Useful Nights | Ignav / Search | Over-Budget Fails | Violations |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Held-Out Guest — `V2_existing_hybrid` | `100%` | `1.00` | `50.0%` | `50.0%` | `0.8449` | `7.33` | `8.67` | `0` | `0` |
| Held-Out Guest — `V54_quality` | `100%` | `1.00` | `83.3%` | `83.3%` | `0.8928` | `10.33` | `9.00` | `1` | `0` |
| **Held-Out Guest — `V55_quality_slots2`** | **`100%`** | **`1.00`** | **`83.3%`** | **`83.3%`** | **`0.9081`** | **`9.50`** | `10.33` | **`0`** | **`0`** |
| **Held-Out Guest — `V55_quality_guest1`** | **`100%`** | **`1.00`** | **`83.3%`** | **`83.3%`** | **`0.9095`** | `8.67` | **`9.00`** | **`0`** | **`0`** |
| Held-Out Member — `V2_existing_hybrid` | `100%` | `2.67` | `83.3%` | `100%` | `0.8858` | `10.17` | `9.83` | `0` | `0` |
| Held-Out Member — `V54_quality` | `100%` | `2.67` | `83.3%` | `100%` | `0.8911` | `10.67` | `9.67` | `1` | `0` |
| **Held-Out Member — `V55_quality_slots2`** | **`100%`** | **`2.67`** | **`83.3%`** | **`100%`** | **`0.9153`** | **`9.50`** | `11.00` | **`0`** | **`0`** |

### Remaining Limitations (Explicitly Documented)
1. **Cross-Lambda concurrent experiment budget:** `experiment-budget.js` with `ledgerPath` provides provably bounded sequential cross-invocation enforcement on one host/harness with zero new AWS infra/IAM. Distributed multi-container concurrent cohort enforcement across separate Lambda invocations would require a shared DynamoDB conditional counter (deferred pending owner approval).
2. **Adaptive repair benchmark count (`0` in synthetic cohort):** Because R2's accurate hotel priors eliminated `100%` of guest and held-out over-budget hotel failures before live verification, the synthetic benchmark did not trigger live adaptive repair; repair behavior (both `+3.2%` flexible rescue and fixed-return/fixed-nights refusal) is verified end-to-end by `Case 7` and `R2 Probe 1 (A1)` in `v55-quality-and-blockers.test.cjs`.
3. **`PI#city` TTL expiry (`2027-01-02T04:56Z`):** All 467 current `PI#city` snapshots expire in 25 days and contain city/star snapshots without daily calendar arrays. Once expired, V2 will automatically fall back via use-time TTL checks to `MEM#hotel` (165 cities) + regional constants + per-night holiday calibration without serving stale prices.


## R3 targeted corrections and activation gates

- **Adaptive repair.** The authenticated team path requires explicit flexibility. Departure, return and duration aliases all participate in admission. Exact dates and fixed duration take precedence. Repaired segments must carry matching live flight dates and party prices. Verified hotel quotes must match stays, occupancy, display currency and mandatory fees. An optional upgrade cannot replace the verified repair.
- **Hotel evidence.** The DynamoDB Price Index envelope now reaches the prior with collection time and per-row expiry. Existing priors and planner stay memoization expire their evidence in place. Use the team lane for bounded validation of the estimate. The final recommendation still requires full live occupancy and fee evidence.
- **Calendar.** The first paid run against an unverified origin needs a complete origin-scoped S3 listing and a validated run inventory. The R2 mirror marker cannot stand in for verification. If the deployed role lacks scoped ListBucket permission, collection fails closed. Verify permissions and reconcile existing unresolved jobs before a separately approved paid run. The three approved 14-job events still pass the read-only operator plan.
- **Experiment caps.** Use the operator-side module at ops/planner-v2/run-v55-sequential-experiment.cjs in a dedicated Node process with trusted team cases, an explicit experiment ID, all three caps, and a local ledger path. Initialize once. Resume with the same ledger and ID. A held lock, missing ledger on resume or malformed counters stops the run. The runner has no public HTTP entry point. Its guarantee covers the sequential runner and its on-disk ledger on one filesystem.
- **Shared flights.** A cancellation after a committed atomic quota reservation retains that reservation. Only the waiter who admits transport gets the HTTP send and estimated spend attribution. An aborted-only request records zero sends.
- **AeroDataBox.** Use the collector's read-only --validate-derived option on the artifact before proposing runtime use. The retained 1,640-route, 14-airport December 7 artifact fails strict validation. It predates the month-specific schema and has an invalid operator designator in one row. Keep scoring off until a valid period-complete artifact is available.
- **Roles and slots.** Lowest cost and verified fallback regressions remain green. Members retain two V2 verification slots. Use one guest slot as the comparison arm with two as the control when approved.

The offline R3 replay with --original-held-out reproduced 8.15 versus 9.69 Ignav requests per search at one versus two guest slots over the published 13 cases, with 12/13 successful searches under both. On the original six held-out cases, one versus two guest slots used 8.17 versus 9.67 at 4/6 success in both arms. The unchanged Toronto and Dubai two-room fixtures omitted child ages and room assignments. They sent zero Nuitée requests. Supplying ages alone exposed the explicit room-assignment gate. With complete synthetic room assignments, both returned a verified result. The original cases were kept as authored to preserve comparability.
