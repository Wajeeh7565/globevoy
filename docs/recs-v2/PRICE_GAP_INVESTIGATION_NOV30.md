# Why planned trips fail the live price check (C$1,000-4,000), Nov 30, 2026

Investigation only: no code, setting or deployment changes; no paid requests. Production stays on Lambda version 28.

## Data and method
- `results (1).csv` (analytics export): 50 records, 48 with candidates or recommendations, 537 candidates, 367 never live-checked (32% checked). Focus: the 8 Toronto searches at C$2,000-4,000 on main-804de5b (Nov 29 13:36-13:51 UTC, guests). The analytics store only the budget band; exact budgets were derived from shown trips (verified total / share of entered budget): C$2,350 (13:36), C$2,650 (13:51:01), C$3,000 (13:41:16, 13:51:49); unknown for the two 13:41 searches with no trip.
- Planner side: version 28's search rebuilt offline from the real snapshot recorded Nov 29 06:46 UTC (fares, daily dates, Price Index, hotel memory), which gives each candidate's model flights, model hotels, safe cost and dates.
- Live side: verified prices per flight leg and stay recorded in the analytics for shown trips. Failed candidates have no verified breakdown (an analytics gap).

## Findings
### 1-2. Flights, not hotels, break the budget
Same trips, same dates, planned vs live verified (US$):

| Trip | Flights planned -> live | Hotels planned -> live |
|---|---|---|
| Mexico City > Guatemala City (Jan 20/25/31) | 388 -> **718 (+85%)**: YYZ-MEX 125 -> 243, GUA-YYZ (estimated) 144 -> 335 | 825-1,010 -> 774-780 (at or below plan) |
| Cairo > Budapest (Jan 11/16/23) | 747 -> **1,151 (+54%)**: YYZ-CAI 336 -> 664 | 870 -> 809 (below plan) |

Across all 84 live-verified route-dates in the CSV that have a cached fare in the snapshot: live = **1.89x the cached fare** (median; p25 1.35, p75 2.74); 1.64x where the cache had that exact date; 87% of legs more than 15% above the cache. First legs 1.76x, between cities 2.11x, flights home 2.01x. Largest gaps: YYZ-HKT 327 -> 1,549, YYZ-CAI 336 -> 1,478, CAI-ALG 96 -> 512. (Only trips that passed have live prices, so the true gap for failed candidates is likely larger.)

Hotels are the opposite: on 83 cities with verified Nuitee prices the plan (Price Index x1.05) is a median 39% above the verified price (Nov 29 analysis); here too live hotels came in at or below plan.

Cause: the cached fares are Travelpayouts' cheapest observed prices for a route and month (often basic or low-cost fares, different carriers, possibly days old), while the live check prices what Ignav can sell now. The planner treats the cached fare as the flight price.

### 5. Buffers sit on the wrong side
The protected budget is applied consistently (spendable = 90% of the entered budget; all shown trips 84.6-88.9% of entered). But the safe cost that selects trips adds margins to hotels (Price Index x1.05 plus comfort tiers, already over-planned) and to estimated returns (x1.3, mirrored x1.5), and nothing to cached outbound and between-city flights, the legs that come in ~1.6-2x higher. Candidates are then planned at 92-100% of the safe budget (all 21 failures), so any drift fails.

The analytics' `planned.totalUsd` is the plain model estimate, not the safe cost the engine budgets with, which is why "23% over planned" and "budget use 0.92" disagree.

### 3. Why the same failing trip ranks first every time
Yerevan > Warsaw was pool rank 1 (score 0.92-1.05) in all 8 searches and failed every time. The ranking has no notion of price risk and no memory of live outcomes: a failure removes the trip only within that search. Its planned hotels grow with the budget (885 -> 1,018 -> 1,252 at C$2,350 / 2,650 / 3,000) because the pool prefers its comfort-hotel copy, which keeps it at 92-96% of the safe budget, the zone the experience score rewards and the zone most likely to fail.

Test: re-planning the 14 checked candidates we can match with flights at 1.64x cached and model hotels predicts the live outcome **12 of 14** times (all 10 failures, including Yerevan > Warsaw at every budget); the current plan, which only checks trips it believes fit, was right 4 of 14. The 2 misses (Cairo > Budapest) were 5% too pessimistic.

### 4. Fare caching works within 15 minutes
Repeat searches returned in 1.2-1.9 s with 2-5 checks each (first search 17.8 s), only possible from the Ignav fare cache (15-minute TTL, shared in DynamoDB, keyed by route, date, travellers and currency). It saves the repeated paid requests inside 15 minutes, but it caches only prices, not "this trip fails at this budget": after 15 minutes the same failing trips are checked and paid for again. (Log-level request counts not read: AWS session expired.)

### 6. Why the same inputs give different results
- Visitor variety is on, and the page sends no visitor seed, so every request is seeded at random: the pool order can change between identical requests, and "Show other trips" excludes routes from an earlier, differently ordered pool.
- Live prices move and the cache expires after 15 minutes.
- The analytics record only the budget band, so "same inputs" may be different budgets (C$2,350 vs C$2,650 here). Mexico City > Guatemala City passed at 13:36 and failed at 13:41 with the same planned US$1,213 and a slightly different budget use (0.92 vs 0.93), consistent with a lower budget.

### 7. Frontend and analytics
- The results page sends one pool request per page view (a second only when "Show other trips" exhausted the pool). The bursts (3 searches within 6 s, 2 within 2 s) carry different guest IDs: separate page loads, not duplicates from one page.
- Analytics gaps: no exact budget; the `settings` field lists 6 old switches and none of version 28's; failed candidates have no live price breakdown; no provider-request count per search; `registered` is false for all rows (signed-in collection is off).

## 8. Would a precomputed "Opportunity Engine" do better?
The evidence says the decisive problem is price estimation, not search architecture: the search already finds good candidates (6 of 8 searches had a passing trip within 2-6 checks), but it ranks and budgets them with flight prices that are ~1.6-2x too low. A precomputed engine using the same cached fares would precompute the same wrong prices. What would change outcomes:

1. **Risk-aware flight estimates (largest gain).** Learn live/cached ratios from every live check (the system already does this for hotels with hotel memory; flights have none), by route or region, leg type, lead time and carrier class, and plan flights at the calibrated expected price. Evidence: a single constant factor already predicts 12 of 14 outcomes.
2. **Budget with uncertainty.** Plan at the expected price plus a margin proportional to its uncertainty (wide for estimated returns and stale fares), aim the plan below the protected limit by that margin, and let the existing Best Use top-up raise hotels after the live check. Move margin from hotels (over-planned) to flights.
3. **Verification memory.** Remember "route + dates failed at US$X for budget B" for hours, not 15 minutes, and rank by expected value x probability of passing, so a trip that keeps failing stops being checked first.
4. **Precomputation where it pays.** Precomputing candidate pools per popular origin x budget band from collector data costs no paid requests and gives consistent, fast results; precomputing live verification would multiply Ignav spend and is not justified until estimates are calibrated. A stable visitor seed (from the guest ID) would make variety deliberate instead of random per request.

Recommended order: (1) flight price memory and calibrated planning, measured on the existing real-data replay with live outcomes from analytics as the test set; (2) verification memory; (3) analytics fixes (exact budget, active settings, failed-candidate prices, request counts); (4) precomputed pools for the top origins. Each is one coherent change, not a new set of switches.

## Built: flight price memory and calibrated planning (branch flight-calibration, not merged)
`FARE_MAP_FLIGHT_CALIBRATION` (off by default): `learn` records each live-checked leg's live price against the planned leg price (backend/services/domain/live-fares/flight-price-memory.js, item MEM#flight), including checks that then fail; `on` also plans each flight at its learned level (route blended with its bucket: leg type x cached/estimated date x distance; prior 1.6 until evidence exists).

Replay with a realistic flight truth (`--flight-truth`, measured live/cached ratios by leg type: first 1.50, between 1.63, home 2.01) and booked hotel truth; simulated verification. v28 under this truth reproduces production (62-63% of checks fail the budget at C$1,500-2,000; live Nov 29: 21 of 28).

| 1 traveller, C$ | found (guest) | Best Use guest / signed in | multi-city shown | checks failing budget | Ignav requests / search |
|---|---|---|---|---|---|
| 1,500 | 100 -> 90 | 84/84 -> 82/84 | 33 -> 29 | 62 -> 40% | 20.8 -> 11.5 |
| 2,000 | 80 -> 100 | 84/84 -> 80/81 | 74 -> 49 | 63 -> 21% | 22.1 -> 13.3 |
| 3,000 | 100 -> 100 | 84/84 -> 78/83 | 100 | 28 -> 20% | 17.1 -> 16.5 |
| 4,000 | 100 -> 100 | 85/86 -> 82/83 | 100 | 32 -> 11% | 23.0 -> 17.8 |
| 5,000 | 100 | 84/86 -> 86/85 | 100 | 18 -> 8% | 22.4 -> 18.1 |
| 7,500 | 100 | 86/87 -> 84/86 | 100 | 2 -> 0% | 22.4 -> 22.8 |

2 travellers: checks failing the budget 45-76% -> 13-32%, Ignav requests roughly halved at C$1,500-4,000, but fewer searches find a trip at C$3,000-4,000 (guest 60 -> 50%, 80 -> 70%): the flat 1.6 prior is too pessimistic for routes whose live price is close to the cache. With `learn` the search is unchanged (identical results).

Recommendation: deploy with `learn` first so production collects real per-route evidence at no cost to results; switch to `on` once memory covers the main routes (the prior then matters little), and re-run this replay with the learned memory before doing so.
