# GV-REC-V2 hands-on fix 2 (3 December 2026)

Fixes for what the five V43 team searches found (owner's account, 14:28–14:32 UTC, C$1,000 to C$3,000), plus the preparation for the hybrid test (`GV-REC-V2-HYBRID-ACTIVATION.md`). Flight calibration stays at `travelpayouts-cached:1.89:0.35`.

This branch changes code only. Deploying it (V44) and every setting below needs the owner's approval. No paid search was made while preparing it.

## What was found, and what changes

| Finding (V43) | Change | Files |
|---|---|---|
| V2 supplied 3 of 11 shown trips. At both C$2,500 searches its 6 trips were never checked: the current engine's tier order (international multi-city first, then the most confident trip for the "surest" slot) put them behind the current engine's trips, and the page filled first. | **V2 lane.** For a team V2 search, `PLANNER_V2_LIVE_SLOTS` (default 2, 0–3; 0 switches the lane off) page places are reserved for V2. V2's trips are checked first in V2's own order, and in the first round the current engine's lead trip is checked alongside as the fallback. A failed V2 check is replaced by the next V2 trip even if another trip passed. Passing V2 trips fill the page first, up to the reserved places. The current engine fills the rest and remains the fallback. Send cap, quota, deadline and protected budget are unchanged. | `generated-tour.js` |
| Hotel quotes took a median 6.8 s (p90 about 11.5 s) and started only after flights finished; 3 of 5 searches hit the 15 s check deadline. | **Hotel prefetch** (`PLANNER_V2_HOTEL_PREFETCH=on`, team V2 only, off by default). Each stay's rate request starts with the planned dates while the flights are checked. The hotel check reuses the request in flight when the dates are unchanged, and asks again when a check-in moved. Requests go through the search's send cap and deadline. A failed prefetch is dropped from the cache. **Longer deadline** (`PLANNER_V2_LIVE_DEADLINE_MS`, 15,000–25,000, team V2 only; unset keeps 15 s). Suggested for the test: 22,000. The page's 55 s timeout still leaves room. | `nuitee-live-stays.js` (`prefetchNuiteeStays`, shared `stopRequest`), `generated-tour.js` |
| Winnipeg on four dates took four of V2's five check places. | **One date per destination set** in V2's live-check order. The best-ranked date is kept, and the other dates stay ranked. | `v2-optimizer.js` |
| The order marked V2 flights up by 1.5× although they were already planned at 1.89×. | `projectedLive` uses factor 1 for a V2 trip whose every leg is calibrated. This affects ordering only; the live check still decides. | `verification-session.js`, `tour-mapper.js` (`flightsCalibrated`) |
| Analytics had no engine, no planned price for V2 trips and no V2 ranking; V2 and current-engine candidates could share an id. | Each recommendation records `engine`, `planned {totalUsd, flightsUsd, hotelsUsd, v2PlanningUsd}` and `ranking {poolRank, poolScore, v2Rank, v2RankingScore, v2PWithinLimit}`. Candidates record `engine`, planned flights/hotels, `rankingScore` and `pWithinLimit`. V2 candidate ids get a `v` (`<sid>-cv1`). | `analytics-v1.js`, `generated-tour.js` (`plannedTotals`, `selectionEngine`) |
| At C$1,000 the guidance was null: a hostel-bed approval suggestion fitted, so it stood in for the minimum budget. | Guidance uses only trips that meet every requirement the customer gave. Approval suggestions are still offered. | `fallback-explorer.js` |
| Logs did not separate trips planned, checked and shown. | The `planner-v2` line says `pooled` (whose trips lead the pool; was `served`) and adds `planned` (V2's order with prices, p(within limit) and ranking score), `shapes` and `onwardCities`. A team V2 search logs `component: planner-v2-live` (replaces `planner-v2-shown`) with `planned`, `verified` (each check: route, engine, rank, outcome, planned and live price), `displayed`, `v2Slots`, `deadlineMs`, `hotelPrefetch`, verification, Ignav calls and latency. It contains routes and engines only, with no identities. | `v2-optimizer.js`, `generated-tour.js` |

## Why V2 proposes mostly single-city trips (item 6)
- **Main cause: the calibration is applied to every leg.** 1.89× is the median for long-haul cached Travelpayouts fares from Toronto. A multi-city trip adds intercity legs (for example Lisbon–Málaga), which are marked up by the same factor.
  - At C$2,500, Lisbon–Málaga plans at about US$660 × 1.89 ≈ US$1,247 for flights plus about US$695 for hotels, ≈ US$1,942.
  - That is over the US$1,653 protected limit, so at α = 0.8 V2 treats it as infeasible.
  - The same trip from the current engine passed the live check at 72% of the budget.
- **Secondary cause: onward-leg coverage.** Only the 24 cheapest-reached cities' own fare partitions are read (`PLANNER_V2_CITY_READS`).
- **New diagnostics.** The `planner-v2` line's `shapes` (per city count: found, within limit, best utility, cheapest planned price) and `onwardCities` will show which cause dominates on the next searches.
- **No calibration change here, as instructed.** The hybrid test addresses the main cause without one: Ignav calendar cells are planned at their own price, not marked up as cached fares.

## Preparation for the hybrid test (no activation)
- **Team-only inputs:** with `PLANNER_V2_TEAM_HYBRID=on`, a verified team V2 search reads SerpApi discovery and the Ignav calendar as if `SERPAPI_DISCOVERY=on` and `IGNAV_CALENDAR_READ=on`. All other searches are unchanged.
- **Fix: calendar prices were labelled as cached fares.** Calendar cells loaded from the bucket reached V2 as cached Travelpayouts fares, so they would have been marked up 1.89×. They now stay `ignav-calendar` prices with their freshness.
- **Fix: the calendar was never loaded for site searches.** The loader needed a bracketed airport code, and the site sends "Toronto". It now resolves the origin the way the planners do (YTO).
- **Calendar job:**
  - It accepts `intercity` pairs and `storeOrigin`, so Ignav is asked for YYZ and the result is stored under YTO.
  - An operator can invoke it through the recommendations Lambda with `{"globevoyJob":"ignav-calendar", ...}`. It never runs from an HTTP request, and it still refuses without `IGNAV_CALENDAR_COLLECT=on`, `IGNAV_CALENDAR_APPROVED=true` and a bucket.
- **Offline checker:** `ops/planner-v2/hybrid-readiness.cjs` (readiness of the settings; calendar run plan and cost; sends nothing).

## Settings (all unset, that is off, unless the owner approves)
| Setting | Range | Suggested for the team test |
|---|---|---|
| `PLANNER_V2_LIVE_SLOTS` | 0–3, default 2 (team V2 only) | default |
| `PLANNER_V2_LIVE_DEADLINE_MS` | 15,000–25,000 (team V2 only) | 22000 |
| `PLANNER_V2_HOTEL_PREFETCH` | `on` (team V2 only) | on |
| `PLANNER_V2_TEAM_HYBRID` | `on` (team V2 only) | at the hybrid step |

## Tests
- **New file:** `tests/backend/planner-v2-hands-on-fixes-2.test.cjs` (14), registered in `scripts/run-tests.mjs`. It covers:
  - hotel prefetch (reuse, moved dates, gates, failure);
  - `projectedLive`;
  - one date per destination set;
  - shapes and planned order;
  - guidance with an approval suggestion;
  - analytics engine, prices and ranking, and candidate ids;
  - calendar rows in the fare book;
  - the hybrid team gate;
  - the Lambda job route;
  - calendar origin resolution.
- **`tests/backend/recommendation-pool.test.cjs`:**
  - engine attribution and the `planner-v2-live` line;
  - V2 lane order, page fill and the current engine's fallback check;
  - `PLANNER_V2_LIVE_SLOTS=0`;
  - a failed V2 check replaced by the next V2 trip (production verification settings);
  - the team-only deadline range.
- **`tests/backend/ignav-calendar.test.cjs`:** intercity pairs, store origin and operator events.
- **`tests/backend/planner-v2-hands-on-fixes.test.cjs`:** the log field is now `pooled`. The assertion itself is unchanged.
