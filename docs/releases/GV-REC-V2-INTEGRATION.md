# GV-REC-V2 integration: V2-013, V2-014, V2-023 (flag off)

Branch `feat/v2-integration`, stacked on `feat/planner-v2`. Nothing here changes production while `PLANNER_V2` is unset: `generated-tour.js` then calls the current engine exactly as before.

Machine learning (Bradley–Terry) is deferred. Ranking uses fixed, hand-set weights only, and nothing here trains or labels.

## Pipeline (`backend/services/domain/planner-v2/`)

| Step | File | What it does |
|---|---|---|
| Data | `fare-book.js` | One per-date fare view over the Ignav calendar, SerpApi Explore/Deals rows and the fare map's cached rows (precedence: fresh calendar, SerpApi, cached exact date, stale calendar +10%, cached month moved ×1.3, mirrored return ×1.15) |
| Cities | `city-catalogue.js` | The 444 registry destinations: stay limits, attractiveness, preference fit, season heuristic |
| Instance | `planner-instance.js` | Party fare units, calibration per source, hotel prior and accommodation plan, neighbours from fare coverage, admissible floors |
| Search | `planner-search.js` + `planner-core.js` | Admissible pruning, progressive candidate stages with stage skipping, Pareto DP, beam fallback on a cut, honest scope |
| Ranking | `ranking.js` | Deterministic score with the current engine's weights plus V2 factors; MMR diversity; a pluggable `model` for later |
| Verification order | `verification-planner.js` | Which trips get a paid live check, in rounds, re-planned after failures (V2-013) |
| Fallback | `fallback-explorer.js` | Automatic alternatives, approval-only suggestions, cause diagnosis, budget guidance |
| Response | `tour-mapper.js`, `v2-optimizer.js` | V2 trips built by the current engine's `makeTour`, then served through the same live verification (V2-023) |

### Modes (`PLANNER_V2`)
- **off (default):** V2 does not run. The current engine is called exactly as before.
- **shadow:** both run. The current engine's result is served unchanged, and `diagnostics.plannerV2` carries V2's summary, which is also logged:
  - optimality and scope;
  - timings;
  - cause and guidance;
  - the top three routes.
- **on (owner approval only):** V2's tours, in verification order, lead the pool, and the current engine's pool follows them as the fallback.
  - A V2 error, timeout or empty result serves the current engine's result.
  - A V2 tour that is over the protected budget is never offered.
- **Every mode logs what was served:** `served` (`v2`, `current` or `none`), `fallbackReason` (`shadow`, `v2-failed`, `current-unsupported`, `no-v2-tour`, `v2-empty`) and, in on mode, `mapping`: trips in the verification order, tours built, dropped trips counted by reason, and up to three over-budget examples (route, V2 planning price, rebuilt tour total, flights, hotels, usable budget).
- **Guidance on the results page:** when neither engine has a trip and the current engine gave no minimum budget, V2's estimate fills `requested.suggestedMinimumBudgetUsd` (`suggestedMinimumBudgetSource: planner-v2-estimate`), which the page's existing "trips start at about ..." message shows. Nothing is offered from it.

### Guarantees and limits
- **Customers:** guests and signed-in customers take the same path, because nothing depends on the account.
- **No paid requests:** V2 itself makes none. It reads only:
  - the fare map's cached rows, through the same reader as the current engine;
  - the calendar matrix and SerpApi rows already supplied to the search;
  - the hotel prior and calibration.
- **Flight calibration (`PLANNER_V2_FLIGHT_CALIBRATION`, off when unset):** `source:ratio[:sd]` pairs, for example `travelpayouts-cached:1.89:0.35`. A listed source's flights are planned at plan × ratio with that log-scale spread; other sources are unchanged. Ratio 0.5–4, sd 0.05–1 (default 0.35); malformed values and restricted sources (Nuitée, LiteAPI, the Price Index) switch the whole setting off. The summary and log line report it as `calibration`.
- **Live checks:** paid checks are made only by the existing live verification (Ignav flights, Nuitée hotels), under the existing quota and spending guard.
- **Deadline:** `PLANNER_V2_DEADLINE_MS`, 2,500 ms by default. The budget splits like this:
  - loading may use up to half;
  - the search gets what remains;
  - the fallback runs only with time left.
- **Reads:** the origin's partitions, plus the `PLANNER_V2_CITY_READS` (default 24) cheapest-reached cities' own partitions, for onward legs.
- **Return flights:** cities without an observed flight home are planned with a mirrored outbound price, ×1.15 with a wider spread, as the current engine plans mirrored returns. They are verified live like every other leg.
- **Honesty:** `scope.optimality` is one of:
  - `exact`: everything was searched;
  - `exact-within-candidates`: the DP finished on fewer cities, neighbours or dates than exist;
  - `truncated`: cut by the deadline or the label cap.

  A truncated or restricted search is never described as globally optimal.

### Joint optimisation
One search decides all of these together, so there is no choosing destinations first and combining them afterwards:
- destinations, how many, and their order;
- departure and return dates, intercity dates, and nights in each city;
- flight and accommodation costs, with their uncertainty;
- party size;
- preferences and budget.

Every label carries cost mean and variance, utility, days and stops, and the budget is a chance constraint (P(total ≤ 90% of budget) ≥ α, α = 0.8).

### Scalability
1. **Admissible pruning:** a city is dropped only if even its cheapest flight in, cheapest minimum stay and cheapest flight out together exceed the limit.
2. **Progressive expansion:** the best 20 cities first, then 40, 80, 160, 320 and 640. After each stage the search jumps to the largest stage predicted to fit in half the time left.
   - **The predictor:** t × √(N/n).
   - **Why √:** neighbours are capped, so labels grow far slower than cities. Measured: 20 to 300 cities took the labels from 65k to 85k.
3. **Reuse:** prices are memoised and reused by every stage.
4. **Long windows:** with windows longer than 14 days, the first departure is limited to the 4 cheapest dates per city and month.
5. **Limits:** a label cap and the deadline. When a stage is cut, the bounded beam runs on that stage and its trips join the result.
6. **Hot path:** nested caches and incremental label keys made the expansion about twice as fast.

### Ranking (`ranking.js`)
**Weights from the current engine (EXP):**

| Factor | Weight | Notes |
|---|---|---|
| fit | .30 | Budget use; the band is the current engine's `USE_BAND`, 80–95% of spendable |
| abroad / all abroad | .15 / .05 | |
| countries | .12 | |
| same country | −.40 | Penalty |
| hotel | .22 | |
| thin hotels | −.12 | Penalty |
| flight | .08 | |
| stay | .10 | |
| size | .08 | |
| estimated | −.12 | Penalty |
| detour | −.30 | Penalty |
| similarity | .9 | Used for MMR diversity |

**V2 additions:**

| Factor | Weight |
|---|---|
| attractiveness | .20 |
| preference | .10 |
| season | .06 |
| long flights | −.06 |
| risk (1 − p) | −.10 |
| accommodation suitability | .05 |

Lowest price never decides the order on its own. `createRanker({ model })` accepts any function of the same feature vector, which is where a Bradley–Terry model would go later.

### Verification planner (V2-013)
For each trip it computes **p(pass) × value × novelty × quickness ÷ √(new sends)**:
- **p(pass)** is the calibrated probability of being within the protected budget.
- **Quickness** is 0.5 for each stay beyond the first. Hotel quotes are the slow part of the live check (about 9–10 s each in the first hands-on session), so one-stay trips are checked first when otherwise similar. No trip is removed.
- **Failures discount related trips:** a trip that shares a city with a failed trip has its p halved, because live prices are correlated.
- **Rounds** add trips until the expected passes cover the trips still wanted plus 0.3.
- **Long windows:** with windows longer than 14 days, the first departure is limited to the 4 cheapest dates per city and month.
- **Limits:** at most 8 checks, at most 20 provider requests, and the deadline.
- **One date per destination set** enters the live-check order (the other dates stay ranked).
- **V2 lane in the live check (team V2):** `PLANNER_V2_LIVE_SLOTS` (default 2) page places are reserved for V2's trips. They are checked first in V2's order, alongside the current engine's lead trip as the fallback, and a failed V2 check is replaced by the next V2 trip. Optional for team V2: `PLANNER_V2_LIVE_DEADLINE_MS` (15–25 s) and `PLANNER_V2_HOTEL_PREFETCH=on`. See `GV-REC-V2-HANDS-ON-FIX-2.md`.

### Intelligent fallback
- **Automatic:** these still meet every stated requirement:
  - other dates and destinations inside the window;
  - a cheaper accommodation tier when no hotel standard was set;
  - departure airports the customer allowed (`altOrigins`).
- **Approval required:** these change a requirement:
  - a shorter trip;
  - fewer cities;
  - a hostel bed;
  - a larger budget, with the smallest budget that would work.
- **Automatic, near the budget:** when nothing fits at the planner's confidence (α = 0.8), a retry at α = 0.5 offers trips whose median estimate fits. They go to the live check like every trip; the cause is `near-budget`.
- **Budget guidance** ignores approval suggestions (it uses only trips that meet every stated requirement). When nothing fits at all, a guidance-only run gives the smallest working budget. It runs right after the near-budget retry, before the optional alternatives (so a short deadline cannot skip it), at 3× the budget and at least US$1,500 (the current engine's rule). It is a US$ estimate of the cheapest trip that run found, not a proven minimum, and nothing from that run is offered.
- **Causes:** `provider-failure`, `quota-exhausted`, `insufficient-data`, `deadline`, `near-budget`, `infeasible`, `too-few-candidates`.
- **The budget is never exceeded, and no mandatory constraint is relaxed silently.**

## Tests
| File | What it covers | Tests |
|---|---|---|
| `tests/backend/planner-v2-integration.test.cjs` | Off/shadow/on through `generated-tour`, failure fallback, impossible budget, deterministic ranking, shared sends | 7 |
| `tests/backend/planner-v2-hands-on-fixes.test.cjs` | Flight calibration setting, guidance on low budgets and on the page, served/dropped log detail, quicker trips first, quota error kind | 9 |
| `tests/backend/planner-v2-oracle.test.cjs` | Oracle pruning exact against naive enumeration; no engine violates the budget | 2 |

The benchmark is described in `docs/recs-v2/GV_REC_V2_BENCHMARK.md`.
