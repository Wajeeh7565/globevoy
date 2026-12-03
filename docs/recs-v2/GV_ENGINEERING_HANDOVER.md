# GlobeVoy engineering handover (3 December 2026, night: V2 integration)

This is for the next engineer or agent (Codex or Claude) picking this up. It covers the state after checkpoint 1, the quota reactivation, the Week 1 release (V41), and the offline sprint that followed it. Read `AGENTS.md`, `docs/START_HERE.md` and `docs/recs-v2/GV_REC_CHECKPOINT_1.md` first. The checkpoint doc is on `main`, and its V41 record is on `docs/v41-deployment`.

## Production
- **Lambda:** `globevoy-recommendations` (us-east-2) serves `$LATEST` = **version 41**, which is `main` 5923702 (PR #226, Week 1).
  - **Code:** CodeSha256 `mdyQZPWvMWF7ZbXsusF52dez3KTygGLP8hXjTvJZ75A=`. Deployed 10:33 UTC, 3 December.
  - **Settings:** 57 keys, hash `371847fdb5f3f5fa`. Every Week 1 setting is absent (off).
- **Ignav quota:** `IGNAV_QUOTA_ENABLED=on` since 10:30 UTC, 3 December (owner approval).
  - **Ledger:** reconciled with logged use before switching on. After the V41 smoke: billing period 2026-12-01 at 416, day 2026-12-03 at 135.
  - **Stop row:** `IGNAVSTOP#globevoy-ignav-production` is enabled, fingerprint `b6a56fc7…`.
  - **Dashboard limit:** the owner's Ignav dashboard limit (USD 10, about 5,000 requests) is below the ledger's 10,000 cap and is the binding outer limit. Do not change it.
- **Rollback:**
  - **Code:** the V40 zip, `globevoy-v40/.cache/v40-e3643d8.zip`, CodeSha256 `/quFrx…+Q=`.
  - **Quota:** `IGNAV_QUOTA_ENABLED=off`.
  - Do not roll back to V39 while the cap is on.

## Waiting (time or the owner)
1. **Step C acceptance**, 24 h, until about 10:35 UTC on 4 December:
   - 0 new errors;
   - p95 latency and Ignav requests per search no worse;
   - quota outcomes only `ok`.
2. **Step D**, `dedupe-stable`:
   - `node ops/release/activate-week1.cjs --step dedupe-stable --dry-run --expected-code mdyQZPWvMWF7ZbXsusF52dez3KTygGLP8hXjTvJZ75A= --approved` first;
   - then `--activate`;
   - then hold 48 h.
3. **Checkpoint 2:** `member-fill`, then `layover-rule`, one at a time. **Short trips stay off.**
4. **Step A** (Price Index off): awaiting the owner's decision. Do not touch it.
5. **SerpApi:** written permission, then settings and a shadow run. **Paid Ignav calendar collection:** approval (`docs/releases/GV-IGNAV-CALENDAR.md`, "Remaining"). **V2 planner shadow mode:** approval.

## Branches (stacked; each is one task; all pushed; none merged unless noted)
| Branch | Head | Builds on | Task | Doc |
|---|---|---|---|---|
| `gv-rec-week1` (PR #226) | **merged** as 5923702 | main | Week 1 | `docs/recs-v2/GV_REC_CHECKPOINT_1.md` |
| `docs/v41-deployment` | e9e3dd3 | main 5923702 | V41 deployment record (step C) | checkpoint doc, section 5 |
| `feat/provider-spend-guard` | 72ff948 | 667fa5d | Shared Ignav and SerpApi spending guard | `docs/releases/GV-PROVIDER-SPEND-GUARD.md` |
| `feat/price-basis` | 139be50 | 72ff948 | Price-basis normalisation | `docs/releases/GV-PRICE-BASIS.md` |
| `feat/serpapi-discovery` | dc2a3b6 | 139be50 | Explore and Deals discovery | `docs/releases/GV-SERPAPI-DISCOVERY.md` |
| `feat/ignav-calendar` | b5a2160 | dc2a3b6 | Calendar matrix, priorities, collector | `docs/releases/GV-IGNAV-CALENDAR.md` |
| `feat/hybrid-benchmark` | 3173146 | b5a2160 | Six-engine offline benchmark | `docs/recs-v2/GV_HYBRID_BENCHMARK.md` |
| `feat/discovery-nonblocking` | 4841506 | 3173146 | The search never waits for SerpApi; a value- and cost-aware provider plan | GV-SERPAPI-DISCOVERY, "GV-DISCOVERY-NONBLOCKING" |
| `feat/ignav-calendar-adapter` | 6d10760 | 4841506 | Ignav cheapest-dates adapter, matrix store, scheduled job, freshness review | `docs/releases/GV-IGNAV-CALENDAR.md` |
| `feat/price-calibration` | fd43421 | 6d10760 | V2-011 calibration, V2-020 hotel prior, accommodation planning | `docs/releases/GV-REC-V2-CALIBRATION-AND-HOTEL-PRIOR.md` |
| `feat/planner-v2` | 776f037 | fd43421 | V2-012 joint planner, DP versus beam experiment | `docs/releases/GV-REC-V2-PLANNER.md` |
| `feat/v2-integration` | (this PR) | 776f037 | V2-013/014/023: data, scalable search, ranking, verification planner, fallback, response mapping and `generated-tour` wiring (`PLANNER_V2` off), oracle and V1-vs-V2 benchmark, release plan, this handover | `docs/releases/GV-REC-V2-INTEGRATION.md`, `docs/recs-v2/GV_REC_V2_BENCHMARK.md`, `docs/releases/GV-REC-V2-RELEASE-PLAN.md` |

The stacked branches still start from 667fa5d (the PR #226 head before the merge). Rebasing them onto `main` 5923702 should be trivial, because the merge added nothing beyond 667fa5d.

**Production effect when merged:** none. Every new path is off by default:
- **Discovery:** SerpApi discovery needs `SERPAPI_DISCOVERY` on.
- **Calendar:** reading it needs `IGNAV_CALENDAR_READ=on` and a bucket. Collecting needs `IGNAV_CALENDAR_COLLECT=on`, `IGNAV_CALENDAR_APPROVED=true`, a bucket and an enabled schedule (the template is DISABLED).
- **Calibration, hotel prior and planner:** the search route calls V2 only when `PLANNER_V2` is `shadow` or `on`; it is off. Off is the old call, byte for byte.
- **Flight price memory:** it now records `source`. Cached-fare behaviour is unchanged, and it is only active with `FARE_MAP_FLIGHT_CALIBRATION`.

## Key design decisions (this sprint)
- **Explore latency:**
  - The optimizer no longer waits for SerpApi on its first reads. Discovery rows that arrive later join the next depth.
  - An optional bounded wait (`discoveryWaitMs`, at most 5 s) and an optional second pass (`SERPAPI_DISCOVERY_SECOND_PASS=on`) exist.
  - Providers are chosen by expected new destinations per region, against the per-search dollar cap and a minimum budget for Deals.
- **Calendar contract:** taken from Ignav's public OpenAPI (`POST /api/fares/cheapest-dates`), not assumed.
  - The response gives no stops and no duration, so they stay null and the `max_stops` sent is the bound.
  - Non-USD prices and `no_price` dates are rejected.
  - Each request is charged as a fare with purpose `calendar`.
- **Freshness:**
  - **Stale is a planning estimate**, with a 10% margin and the observed price kept, never an observation.
  - **The 28-day optimizer limit is a ceiling;** in practice rows older than twice their policy age (14 days for near months) are dropped first.
- **Calibration:**
  - Sources are never pooled.
  - Means shrink route to bucket.
  - The source mean is not shrunk toward 1.0: that understated live prices in testing.
  - Fewer than 20 observations: no claim.
- **Hotel prior:**
  - Built only from licensed tables or GlobeVoy's own constants; restricted sources are refused in code.
  - Every tier of a city comes from the same evidence.
  - Seasonality from Ignav fares is a bounded proxy.
- **Accommodation:**
  - Rooms come from the traveller rules, and totals go through price-basis.
  - Dorm beds are offered only when asked for, and only for adults.
  - Taxes are estimated at 12% when unknown, and say so.
- **Planner:**
  - Pareto DP over (city, date, visited set), with dominance on cost, variance, utility and days. It is never "cheapest per city and date".
  - The experiment: the beam misses the optimum in 37–50% of runs even at width 1,600. Exact DP takes 0.3–1.5 s for up to 3 cities, and 4 cities on large instances needs a smaller neighbour set or a cap.

## Tests (all registered in `scripts/run-tests.mjs`, backend group)
| File | Tests |
|---|---|
| `tests/backend/provider-spend-guard.test.cjs` | 12 |
| `tests/backend/price-basis.test.cjs` | 10 |
| `tests/backend/serpapi-discovery.test.cjs` | 13 |
| `tests/backend/ignav-calendar.test.cjs` | 18 |
| `tests/backend/price-calibration.test.cjs` | 11 |
| `tests/backend/planner-v2.test.cjs` | 9 |
| `tests/backend/planner-v2-integration.test.cjs` | 7 |
| `tests/backend/planner-v2-oracle.test.cjs` | 2 |

The backend group passes on `feat/planner-v2`: 68 commands, 0 failures. `test:repo` passes too.

- **Experiment:** `node tests/performance/planner-v2-experiment.cjs` (about 1 minute, written to `.cache/planner-v2/`).
- **V1 versus V2 benchmark:** `node tests/performance/v2-benchmark.cjs --save full` (about 20 minutes; `--quick` about 2; `--scale` for the worldwide run). Results go to `.cache/v2-benchmark/`; the summary is in `docs/recs-v2/GV_REC_V2_BENCHMARK.md`. Synthetic simulation only.

## Costs this sprint
- **Ignav:** 20 fare requests for the reactivation smoke and 8 for the V41 smoke, about US$0.06 in total.
- **No other spend:** no SerpApi requests, no Ignav calendar requests, no new AWS resources.

## How to continue
- Work from `feat/planner-v2`, which contains everything. Run `node scripts/run-tests.mjs backend` and `npm run test:repo`.
- **Never:**
  - commit `.cache/`, credentials or raw supplier responses;
  - run live supplier calls, merges, deploys or setting changes without the owner's approval;
  - publish Nuitée-relative percentages;
  - use Nuitée prices or the Price Index for estimates or ML.
- **Next:**
  - **V2 shadow** (owner approval): `PLANNER_V2=shadow` only; see the release plan, step 2.
  - **Release blockers** (release plan, section 9): a run-time calibration loader from flight-price-memory observations, a permitted hotel table, a traffic split for controlled activation, real (shadow) evidence.
  - **Bradley–Terry preference learning:** deferred by the owner. The hook is `createRanker({ model })` in `ranking.js`; it must not train on restricted supplier data.
