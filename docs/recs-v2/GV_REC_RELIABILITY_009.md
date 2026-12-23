# GV-REC-RELIABILITY-009: flight prices, variety, multi-country trips and Explore

22 December 2026. Built on 008. No product code change, nothing deployed to production.

**Method.** The trip builder replayed 25 searches (four Canadian cities, C$500 to C$5,000) with the supplier prices recorded in the 75
staging searches of 008. Flights with a real price for that exact flight and day: 71% for V55, 79% with the three settings, 97% for 007. The
others used a real price of the same route on another day, or one drawn from the real live/saved ratios, so differences of one or two trips
between versions mean nothing. V55 in the replay gave 64 trips and 65 of 103 checks passed; the live website gave 61 and 61 of 103. These are
replayed results, not live ones.

## Live test, 23 December 2026 (replaces the recommendation first written here)

50 live staging searches: 25 on V55 and the same 25 on V55 with `NUITEE_SEARCH_SECONDS=6`, `FARE_MAP_ARRIVAL_AWARE=on` and
`FARE_MAP_LIKELY_FIRST=on`. Both versions of a search started at the same moment. 690 supplier requests (494 Ignav, 196 Nuitée), about
US$0.99. Production was not touched; staging is back on its normal version.

| 25 searches each | V55 | V55 + three settings |
|---|---|---|
| Trips shown | 62 | 60 |
| Pages with 3 trips / no trip | 15 / 1 | 13 / 1 |
| Multi-country trips | 9 | 7 |
| Different cities / countries | 32 / 15 | 33 / 16 |
| Explore clicks that worked | 8 of 15 | 13 of 15 |
| Checks failed on price / overnight / time | 28 / 8 / 1 | 24 / 1 / 2 |
| Median search | 14.5 s | 11.2 s |
| Slowest tenth of hotel replies | 9.5 s | 6.0 s |
| Supplier requests | 353 | 337 |

- **Speed:** 18 searches faster, 3 slower; 2.0 s less in the middle.
- **Explore:** where both versions were clicked, the new one was better 7 times and worse once. Small sample.
- **Trips:** no gain. 2 pages had one more trip, 4 had one fewer, 19 the same. The replay below expected 47 to 59. It used the slow hotel
  replies of 22 December; on 23 December only one V55 check ran out of time.

**Why the pages differ.** With simulated suppliers and the same fares, `NUITEE_SEARCH_SECONDS=6` and `FARE_MAP_LIKELY_FIRST` leave all 25
pages identical to V55. `FARE_MAP_ARRIVAL_AWARE` changes 20 of 25 and cuts the pool of trips by 19% (244 to 197). It counts nights from an
*assumed* landing day before the real flight is known, so it can remove trips that would pass. V55 priced Cabo San Lucas (search 4) and
Halifax (search 23) live; the new version never checked them.

### Recommendation

1. Release `NUITEE_SEARCH_SECONDS=6` and `FARE_MAP_LIKELY_FIRST=on` on V55. With simulated suppliers all 25 main pages are the same as V55. In
   the replay Explore went from 16 of 37 to 29 of 39 working clicks over three visitors. This pair was not live-tested on its own.
2. Hold `FARE_MAP_ARRIVAL_AWARE` until it moves such trips to the back of the queue instead of removing them.
3. Hold the other 007 settings.

## Replay before the live test

Measured reply times of 22 December.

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
20-request limit, not a customer failure. `FARE_MAP_ARRIVAL_AWARE` with `FARE_MAP_LIKELY_FIRST` gave 12 of 14 in the replay without time limits, against 5 of 12.
