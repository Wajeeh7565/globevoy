# GV-REC-RELIABILITY-009: flight prices, variety, multi-country trips and Explore

22 December 2026. Built on 008. No new supplier request, no product code change, nothing deployed.

**Method.** The trip builder replayed 25 searches (four Canadian cities, C$500 to C$5,000) with the supplier prices recorded in the 75
staging searches of 008. Flights with a real price for that exact flight and day: 71% for V55, 79% with the three settings, 97% for 007. The
others used a real price of the same route on another day, or one drawn from the real live/saved ratios, so differences of one or two trips
between versions mean nothing. V55 in the replay gave 64 trips and 65 of 103 checks passed; the live website gave 61 and 61 of 103. These are
replayed results, not live ones.

## Recommendation

Release three existing settings together, on V55: `NUITEE_SEARCH_SECONDS=6` (008), `FARE_MAP_ARRIVAL_AWARE=on` (005) and
`FARE_MAP_LIKELY_FIRST=on` (006). Replay with the measured reply times:

| 25 searches | V55 today | V55 + 6 s | V55 + three settings | 007 + 6 s |
|---|---|---|---|---|
| Trips shown | 47 | 59 | 59 | 58 |
| Pages with 3 trips | 7 | 13 | 12 | 13 |
| Multi-country trips | 3 | 5 | 8 | 7 |
| Multi-city trips | 5 | 7 | 10 | 14 |
| Different cities / countries | 25 / 10 | 30 / 14 | 33 / 16 | 33 / 14 |
| Explore clicks that worked | 6 of 11 | 6 of 14 | 14 of 17 | 14 of 16 |
| Checks failed on price / time | 27 / 17 | 27 / 5 | 19 / 5 | 19 / 6 |
| Median search | 16.5 s | 13.2 s | 13.1 s | 13.8 s |
| Supplier requests | 350 | 347 | 334 | 353 |

The other five 007 settings add multi-city trips but no more trips, countries or working Explore clicks here. Hold them.

## 1. Flight prices

239 distinct flights with a live price, against the saved fare the plan started from. Median 1.39; total money 1.59.

| Flight | Flights | Live / saved fare (median) |
|---|---|---|
| Saved fare for that day | 149 | 1.33 |
| Day estimated from another day of the month | 90 | 1.60 |
| Long flight out, saved day | 40 | 1.51 |
| Medium flight out, saved day | 48 | 1.22 |
| Long flight home, estimated day | 29 | 2.10 (the plan adds 1.3, or 1.5 for a mirrored fare) |

The saved fares are the lowest price anyone found, days earlier. Refusing bad connections adds little: the median chosen fare equals the
cheapest on sale; in 144 of 437 flight records the cheapest was refused, mostly for a long layover.

Tried and rejected (each learned from other searches than the one tested):

- **Planning at realistic fares** (`FARE_MAP_FLIGHT_CALIBRATION=on`): price failures 30 to 11, but multi-country trips 6 to 0 and cities 31
  to 21. It refuses trips that would have passed. Keep it off.
- **A separate ratio per flight type, for check order only:** over three visitors with 007, trips 199 to 192, multi-country 28 to 32. Not kept.
- **The same ratio in the pool score:** no gain. Not kept.

Better saved fares remain the real cure for this part; see the Ignav Calendar proposal in 007.

## 2. Multi-country trips

- 6 of 28 passed on the live website; 18 of the 28 failed on price.
- They cost more than many budgets. 53 were priced live for one adult: the budget needed was C$1,673 at least and C$2,773 in the middle.
  2 fit C$2,000, 18 fit C$2,500, 35 fit C$3,000. Trips the planner chose to check, so not every possible trip.
- `FARE_MAP_ARRIVAL_AWARE` alone raised them from 6 to 9 in the replay without time limits, because trips that lose a night to an
  overnight flight no longer use up the checks.

## 3. Variety

The live website showed 33 cities in 68 places; Winnipeg took 11 and Cancun 8. With realistic budgets few trips fit, and time limits then drop
the ones that take longer to check. Faster hotel replies and `FARE_MAP_ARRIVAL_AWARE` both help (25 to 33 cities).

## 4. Explore More

In the live tests: production 5 of 13 clicks worked, corrected 007 12 of 15. Production failures were 5 on price and 3 on an overnight
flight. The three 007 failures were all flights costing 1.6 to 1.8 times the plan. "Not clicked" rows in the 008 files are this test's own
20-request limit, not a customer failure. The two settings above gave 12 of 14 in the replay without time limits, against 5 of 12.

## Next

A live check of V55 with the three settings against V55 today, side by side in staging, before any release.
