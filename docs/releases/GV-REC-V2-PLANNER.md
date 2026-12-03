# GV-REC-V2-012: V2 joint trip planner (prototype, flag off)

**Status:**
- Offline prototype under `backend/services/domain/planner-v2/`.
- `PLANNER_V2` is off by default, and nothing in the search route calls it yet.
- The current engine is unchanged and remains the planner and the fallback.

## What it optimises jointly
The planner chooses all of the following together:
- the destinations, and the number of cities (1 to `maxCities`, default 3);
- their order;
- the departure date (any day in the window) and the return date;
- every intercity date (each leg leaves the day the previous stay ends);
- the nights in each city (within the city's own minimum and maximum, and the trip's `minDays`–`maxDays`).

It prices flights (party total, from the Ignav calendar, calibrated) and stays (accommodation plan from the hotel prior) as **distributions**. A trip is kept only if P(total ≤ 0.9 × budget) ≥ α (default 0.8).

**Utility** = Σ value(city, month) × g(nights) − leg and stop penalties. g is concave, so the first nights in a city count most (depth 0.6–0.95 per city).

**Output:**
- the best trip;
- the best trip for each number of cities;
- the Pareto front of planning cost against utility;
- 6 recommendations, diversified by MMR over shared cities, countries and month.

All of it is deterministic. Every leg and stay is `estimateOnly` and `verificationRequired`: trips still pass through live verification before a confirmed price is shown.

## Two searches, one expansion (`planner-core.js`)
**Pareto-state DP (label setting)**
- A label is a partial trip that ends on arrival in a city.
- **Key:** (city, arrival date, set of cities visited).
- **Dominance:** within a key, a label survives unless another is no worse on **all** of: mean cost, cost variance, utility (which includes stops), and days used. "Days used" means the other label started no earlier, and either on the same day or with the minimum trip length already met, so every extension stays open to it.
- **What is not done:** the state is not reduced to the cheapest route for each city and date. A dearer arrival with more value, less price risk or a different visited set survives. The test "the state is not cheapest route per city and date" builds exactly that trap.
- **Pruning:** a label is dropped when even the cheapest flight home on any date would break the chance constraint. This bound is admissible.
- **Exactness:** without the ε option the DP is exact for the given instance. The label cap (2M) only guards memory, and reaching it is reported (`stats.capped`).
- **ε option:** `epsilon` adds ε-dominance, with a bounded loss.

**Bounded beam:** the same expansion, but only the `beamWidth` best partial trips survive after each city. They are ranked by utility minus a cost penalty.

**Memory:** complete trips are kept in a bounded archive: the exact Pareto front plus the 400 best by utility. An earlier version that kept every complete trip ran out of memory (2 GB) on 30 cities.

**Speed:** day arithmetic is memoised. It took 55% of the time before; after the change, a 30-city search took 2.2 s instead of 4.0 s.

## Data (`planner-instance.js`)
**Flights:**
- Calendar cell × the party's fare units (traveller rules).
- × the calibrated live/plan ratio for `ignav-calendar` when calibration has at least 20 observations. Otherwise ratio 1 with spread 0.25.
- Stale cells get +10% and a wider spread.
- Stops are the cell's stops, else the `max_stops` sent.

**Stays:** `planStay`, which uses the hotel prior and the rooms and occupancy rules.

**Neighbours:** the 10 cheapest destinations by median calendar fare from each city.

## Experiment (`tests/performance/planner-v2-experiment.cjs`, 3 December 2026)
**Setup**
- Instances: seeded synthetic, 8 per row (4 seeds × budgets of US$2,200 and US$3,500).
- Days: minimum 5, maximum 14.
- Exact DP is the reference.
- Prices and values are synthetic, so the gaps are in synthetic utility.

| Scenario | Method | Gap mean / max | Found optimum | Pareto recall | Top-6 overlap | ms mean / max |
|---|---|---|---|---|---|---|
| 15 cities, 14 days, ≤3 cities | DP exact | 0 / 0 | 100% | 100% | 100% | 316 / 588 |
| | DP ε=0.05 | 0 / 0 | 100% | 95% | 100% | 280 / 564 |
| | beam 100 | 2.7% / 7.5% | 38% | 42% | 23% | 12 / 16 |
| | beam 400 | 1.0% / 7.1% | 50% | 75% | 50% | 29 / 42 |
| | beam 1600 | 0.9% / 7.1% | 63% | 90% | 79% | 85 / 131 |
| 25 cities, 21 days, ≤3 cities | DP exact | 0 / 0 | 100% | 100% | 100% | 944 / 1,548 |
| | DP ε=0.05 | 0 / 0 | 88% | 94% | 83% | 811 / 1,402 |
| | beam 400 | 1.7% / 6.5% | 50% | 54% | 29% | 56 / 78 |
| | beam 1600 | 1.6% / 5.5% | 50% | 78% | 48% | 141 / 270 |
| 12 cities, 10 days, ≤4 cities | DP exact | 0 / 0 | 100% | 100% | 100% | 1,445 / 4,297 |
| | DP ε=0.05 | 0.1% / 0.7% | 75% | 95% | 83% | 1,042 / 2,982 |
| | beam 400 | 0.4% / 2.3% | 63% | 68% | 50% | 37 / 58 |
| | beam 1600 | 0.3% / 2.3% | 63% | 84% | 71% | 133 / 212 |

The full rows are in `.cache/planner-v2/experiment-2026-12-03.json`. Beam 25 is in the file too; it was worst on every measure.

**Correctness checks:**
- **Against exhaustive enumeration** (6 small seeded instances): the DP matched the exhaustive optimum and the full Pareto front exactly on every one.
- **Size probe** (30 cities, 21 days):
  - Up to 3 cities: about 277k labels, 2.2 s.
  - Up to 4 cities: the DP reached the 2M-label cap (18 s, reported as capped). ε=0.05 still needed 1.5M labels (30 s).
  - On the same instance, beam 200 took 64 ms and its best was 1.6% below the DP's.

**Findings**
1. **The beam drops good trips.** Even at width 1,600 it missed the optimum in 37–50% of runs, by up to 7%. Its top 6 shared only 48–79% with the optimal top 6. Wider beams improve slowly, at rising cost.
2. **Exact DP is affordable for up to 3 cities.** It took 0.3–1.5 s on 15–25 cities over a 14–21-day window.
3. **Four cities is the limit.** Fine on 12 cities (1.4 s mean), but on 30 cities the state space (city × date × visited set) outgrows a Lambda budget. ε-dominance does not fix that, because the fronts are already small; the number of states is the issue.
4. **Recommendation:**
   - Use exact DP for 1–3 cities.
   - For 4 cities, run the DP over a smaller neighbour set (about 6) or under a label/time budget with the cap reported.
   - Keep the beam as the fallback inside V2 when the DP is capped.

   This keeps the DP's quality where trips are commonly planned. The production-scale figures (about 500 cities, 180 days) need the real calendar matrix and are part of V2-014.

## Tests (`tests/backend/planner-v2.test.cjs`, 9)
- **Exactness:** the DP matches the exhaustive optimum and the Pareto front on 6 seeds; dominance prunes more than 1,000 labels.
- **Every trip returned** meets:
  - the chance constraint (and a stricter α leaves fewer trips);
  - the day window and the stay limits;
  - legs leave the day the stays end;
  - everything is marked as an estimate.
- **The trap:** a dearer arrival with more value wins, the cheaper trip stays on the front, and a narrow cost-weighted beam misses it.
- **Joint dates:** the cheap departure, intercity and return dates are chosen together, changing the split of nights.
- **Behaviour:** concave stays; deterministic, diverse recommendations; the label cap is reported.
- **Flag:** off never runs; shadow serves the current engine; on serves V2; an error or no feasible trip falls back.
- **Instance from GlobeVoy data:** party fare units, calibration, the stale margin and spread, `max_stops`, neighbours, and stays from the hotel prior.

## Remaining (each step needs approval where noted)
- **V2-014 harness:** V1 against V2 on identical scenarios with the real calendar matrix (needs calendar data, so paid collection needs approval).
- **Response mapping:** map V2 trips to the current tour response shape for shadow mode (V2-023).
- **Verification planner** (V2-013): p(pass) from calibration.
- **Live hook:** wire `planWithFallback` into the search route in shadow mode (owner approval).
- **Ranking:** Bradley–Terry preference learning (the next assignment) replaces the hand-set city value weights in utility.
