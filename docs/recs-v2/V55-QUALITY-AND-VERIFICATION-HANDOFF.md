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

- **7-case + 5-blocker suite:** `node --test tests/backend/v55-quality-and-blockers.test.cjs` (10/10 passing; registered in `scripts/run-tests.mjs`).
- **Default-off parity proof:** `node --test tests/backend/v54-shuffle-parity.test.cjs` (`DEFAULT_OFF_DIGEST` unchanged).
- **Cache-enabled benchmark:** `node tests/performance/v55-quality-benchmark.cjs` (0 invariant violations across 26 guest+member runs per arm).
- **Full regression validation:** `npm test`, `npm run test:account`, `npm run test:providers`.
- **Operational note for owner approval (no action taken yet):** The 467 `PI#city` records in `globevoy-fare-map` expire on `2027-01-02T04:56Z`. V55 reuses them immediately at zero cost; any future Price Index refresh or V55 production rollout remains gated on independent Codex review and explicit owner approval.
