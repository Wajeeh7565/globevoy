# GV-REC-V2 production release plan (without ML)

**Status (3 December 2026):** the code is complete behind flags and offline-validated on a synthetic benchmark. Nothing is merged, deployed or activated.

The current engine stays the planner and the safe fallback at every step. **Bradley–Terry is deferred.**

## 1. What ships, and its dependencies
The stack merges in order, each PR on the one before. Each has its own document.

| # | Branch | Needed for V2 because | Production effect when merged |
|---|---|---|---|
| 1 | `feat/provider-spend-guard` | Per-search and monthly caps for Ignav and SerpApi | None (off) |
| 2 | `feat/price-basis` | One price basis (per passenger, USD) for every source | None |
| 3 | `feat/serpapi-discovery` | Explore and Deals rows | None (`SERPAPI_DISCOVERY` off) |
| 4 | `feat/ignav-calendar` | Calendar matrix and collector | None (read and collect off) |
| 5 | `feat/hybrid-benchmark` | Benchmark (tests only) | None |
| 6 | `feat/discovery-nonblocking` | The search never waits for SerpApi | None (off) |
| 7 | `feat/ignav-calendar-adapter` | Ignav cheapest-dates adapter, store, scheduled job | None (schedule DISABLED) |
| 8 | `feat/price-calibration` | V2-011 calibration, V2-020 hotel prior, accommodation plan | None |
| 9 | `feat/planner-v2` | V2-012 joint planner | None |
| 10 | `feat/v2-integration` | V2-013, V2-014, V2-023: pipeline, ranking, fallback, wiring | None (`PLANNER_V2` off) |

`docs/v41-deployment` (the V41 record) is independent of this stack.

## 2. Settings (all absent, that is off, today)
| Setting | Default | Purpose |
|---|---|---|
| `PLANNER_V2` | off | Everyone: `shadow`, then `on` (owner approval) |
| `PLANNER_V2_TEAM_MODE` / `PLANNER_V2_TEAM_SUBS` | off / empty | Verified team accounts only (`GV-REC-V2-TEAM-TESTING.md`) |
| `PLANNER_V2_DEADLINE_MS` | 2500 | V2 compute budget (300–10,000) |
| `PLANNER_V2_CITY_READS` | 24 | Cities whose own fare partitions are read for onward legs (0–120) |
| `PLANNER_V2_WINDOW_DAYS` / `PLANNER_V2_LEAD_DAYS` | 60 / 14 | Flexible-date window |
| `PLANNER_V2_MIN_TIER` | standard | Lowest hotel tier when the customer set no standard (`budget` enables the cheaper-tier optimisation) |
| `PLANNER_V2_MAX_SENDS` | 20 | Provider requests the verification planner may plan |
| `PLANNER_V2_FLIGHT_CALIBRATION` | unset (none) | Flight live/plan ratio by fare source, e.g. `travelpayouts-cached:1.89:0.35` (owner approval) |
| `PLANNER_V2_ALGORITHM` | pareto-dp | `beam` only for experiments |
| `PLANNER_V2_LIVE_SLOTS` | 2 (team V2 only) | Page places reserved for V2 in the live check (0–3; 0 = off) (`GV-REC-V2-HANDS-ON-FIX-2.md`) |
| `PLANNER_V2_LIVE_DEADLINE_MS` | unset (15 s) | Team V2 live-check deadline, 15,000–25,000 (owner approval) |
| `PLANNER_V2_HOTEL_PREFETCH` | off | Team V2: hotel quotes start while flights are checked (owner approval) |
| `PLANNER_V2_TEAM_HYBRID` | off | Team V2 only: read SerpApi discovery and the Ignav calendar (`GV-REC-V2-HYBRID-ACTIVATION.md`) |
| `IGNAV_CALENDAR_READ`, `IGNAV_CALENDAR_BUCKET`, `IGNAV_CALENDAR_PREFIX` | off | Calendar cells join the fare book |
| `IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED` + schedule | off / DISABLED | Paid calendar collection (approval) |
| `IGNAV_QUOTA_PURPOSE_CAPS` | — | For example `calendar:3500`, so collection cannot eat the search allowance |
| `SERPAPI_DISCOVERY`, `SERPAPI_EXPLORE`, `SERPAPI_DEALS`, `SERPAPI_QUOTA_*` | off | Needs SerpApi's written permission first |

## 3. AWS resources and IAM
- **Shadow with existing data:** none. It uses the existing Lambda, fare-map table and quota ledger, so no new resources are needed.
- **Calendar reading and collection (approval):** an S3 bucket or prefix for the matrix.
  - The Lambda role needs `s3:GetObject` on that prefix.
  - The collector needs `s3:PutObject`, plus an EventBridge schedule, which ships DISABLED.
- **SerpApi (approval):** the key in Secrets Manager, readable by the Lambda role, and the spending guard's ledger keys in the existing control table.

## 4. Spending limits
- **Ignav:**
  - the owner's dashboard limit (USD 10) stays the binding outer limit;
  - the ledger cap is 10,000 a month and 670 a day;
  - V2 does not add Ignav requests of its own, and its live checks go through the same quota.
- **SerpApi:** a per-search dollar cap and a monthly cap in the spending guard, set before any activation.
- **Calendar collection:** a `calendar` purpose cap (`docs/releases/GV-IGNAV-CALENDAR.md`).

## 5. Rollout

**Owner decision, 3 December 2026:** accelerated controlled testing replaces the multi-day public shadow. The dark deploy is followed by a team shadow smoke and then team hands-on testing (`GV-REC-V2-TEAM-TESTING.md`). The public steps below come after that.

1. **Merge the stack** (owner approval, one PR at a time). Expect no behaviour change. Deploy as a normal backend release: the same Lambda, rollback to the previous version.
2. **Shadow with existing data:** `PLANNER_V2=shadow`, nothing else.
   - **Duration:** at least 3 days, or 500 searches.
   - **Watch, from the `planner-v2` log lines and `diagnostics.plannerV2`:**
     - error rate;
     - `ms` and `timings`;
     - `optimality` and truncation share;
     - the cause distribution;
     - how often V2's top route differs from the current engine's top route;
     - the Lambda's p95 duration and memory.
   - **Expected:** no change to what customers see, Ignav requests or cost.
3. **Calendar read (approval):** turn reading on for Toronto, with an approved collection run behind it. Shadow again for 3 days.
4. **On for a share of traffic (approval).** The plumbing for a percentage split is not built yet; build it or use a staged origin list. Acceptance:
   - availability not lower than the current engine;
   - 0 budget violations;
   - median live/estimate gap within 15%;
   - Ignav requests per search no more than 1.3× the current engine's;
   - p95 search time no more than +1 s.
5. **On for all traffic:** after 7 days within the acceptance criteria.
6. **SerpApi:** only after written permission, behind its own flags and caps, in shadow first.

## 6. Monitoring
- **Logs** (CloudWatch Logs Insights on the Lambda log group): the `component: planner-v2` lines give mode, ok, ms, timings, optimality, truncated, cause, guidance, calibration, top routes, and what was served (`served`, `fallbackReason`, `mapping` with dropped trips by reason). Ignav quota refusals now carry `detail`, the error's kind (never its message).
- **Diagnostics** in each response: `diagnostics.plannerV2` and `plannerV2Fallback`.
- **Quota:** quota outcomes and Ignav requests per search, both available in the ledger.
- **Alarms:** reuse the existing Lambda error and duration alarms. In on mode, add a log metric filter for `ok: false`.

## 7. Rollback
`PLANNER_V2=off` takes effect on the next invocation, with no deploy. The current engine was never removed. Code rollback is to the previous Lambda version.

## 8. Estimated monthly cost (at 1,000 searches a month)
These come from the synthetic benchmark: they are estimates, not measured spend.

| Configuration | Ignav requests per search | Ignav per month | SerpApi per month | Calendar per month | Total per month |
|---|---|---|---|---|---|
| Current engine (benchmark) | 2.7 | ~US$5 | — | — | ~US$5 |
| V2 with existing data | 4.7 | ~US$9 | — | — | ~US$9 |
| V2 + calendar (recommended first) | 7.1 | ~US$14 | — | ~US$7 (Toronto) | ~US$21 |
| V2 hybrid (+ SerpApi, once permitted) | 8.1 | ~US$16 | ~US$44 (no cache hits) | ~US$7 | ~US$67 |

- **Shadow mode adds no provider request:** the cost is Lambda compute only, about 0.1–0.3 s per search on the benchmark and up to about 4 s worldwide.
- **No new AWS resources** are needed until calendar reading.
- **Ignav volume is the constraint, not the dollars.** The US$10 dashboard limit (about 5,000 requests) holds about 190 V2 searches a month alongside 3,500 calendar requests.

## 9. Remaining blockers
1. **Calibration at run time:** `v2-optimizer` accepts a fitted calibration, but nothing loads one in production yet, so ratios stay 1 with the default spread.
   - **Needs:** a loader from flight-price-memory observations (which already record `source`), at least 20 per source.
2. **Hotel prior:** this uses GlobeVoy's regional constants only. No licensed city table is loaded yet, and Nuitée prices may not be used.
   - In the synthetic world, hotels were the larger estimate error. Real error is unknown until shadow.
3. **Live data:** no recorded or live measurement of V2 exists. Every V2 number so far is synthetic.
   - **Needs:** shadow mode with the real fare map, the first source of real evidence.
4. **Traffic split** for a controlled activation (step 4) is not built.
5. **Ignav volume:** V2 in on mode uses about 2.6× the current engine's Ignav requests per search in the benchmark. That needs a higher dashboard limit (owner) or a lower `PLANNER_V2_MAX_SENDS` before step 4.
6. **Lambda memory:** worldwide V2 searches grew the heap by up to 540 MB. Confirm the function's memory size (1,024 MB or more) before shadow, and use `PLANNER_V2_DEADLINE_MS=4000` in shadow.
7. **Approvals pending:** calendar collection, SerpApi written permission, and each activation step.

## 10. Benchmark targets (synthetic; `docs/recs-v2/GV_REC_V2_BENCHMARK.md`)
**V2 hybrid against V1:**

| Metric | V2 hybrid | V1 | Target |
|---|---|---|---|
| Availability | 97.5% | 66.3% | ≥ 95% |
| Feasibility recall | 97.5% | 66.3% | ≥ 99%, **missed** |
| Useful responses | 97.7% | 69.3% | 100%, **missed** |
| Budget violations | 0 | 0 | 0 |
| Median price error | 8.1% | 19.5% | ≤ 15% |
| Same-day consistency | 100% | 100% | ≥ 80% |
| Quality against the oracle | 91.6% | 78.8% | — |

The 2 misses are near-budget trips that V2's hotel estimate prices above the limit. The first-result p95 is bounded by the modelled live round (12 s), not by V2's compute (0.3 s).

