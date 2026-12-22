# GV-REC-RELIABILITY-008: real prices, production website against 007

22 December 2026. 100 searches with real Ignav and Nuitée prices, approved by the owner. The valid comparison is 25 scenarios on
the production website (V55, commit d5e2355) and the same 25 with 007 in isolated staging. Month searches (February or March 2027),
CAD, from YYZ, YVR, YUL and YYC. No bookings. Production code and settings unchanged.

**The first 50 staging searches are not valid.** The staging engine answered the learned-hotel-price reads (`PI#city`,
`MEM#hotel`) with nothing, so trips were planned without them. The 006 and 007 simulations had the same fault. Fixed in 5cd45ea:
staging V55 now checks the same first trip as production in 23 of 25 searches (9 before). An earlier version of this report blamed
57 missing settings and left the C$1,000 Toronto case open; the missing hotel prices explain both.

| 25 searches each | Production website | 007 in staging (corrected) |
|---|---|---|
| Searches with no trip | 1 | 2 |
| Trips shown | 61 | 55 |
| Searches with 3 trips | 15 | 11 |
| Searches with a multi-city trip | 6 | 8 |
| Multi-city trips | 7 | 13 |
| Searches with a multi-country trip | 5 | 5 |
| Trips abroad / in Canada | 39 / 22 | 42 / 13 |
| Different cities / countries | 33 / 15 | 31 / 12 |
| Trip checks passed | 61 of 103 | 56 of 86 |
| Failed on price / time / overnight flight | 32 / 2 / 8 | 21 / 8 / 1 |
| Explore More clicks that worked | 5 of 13 | 12 of 15 |
| Median search time | 12.4 s | 15.1 s |

Supplier use for the 25 corrected searches: 340 requests (232 Ignav, about US$0.46; 108 Nuitée, free). Limit 500.
All 100 searches: 1,394 requests (955 Ignav, about US$1.91; 439 Nuitée). The hotel-only test below added 60 Nuitée requests.

## What this does and does not show

- Shown: 007 had more multi-city trips, fewer price and overnight-flight failures, and more working Explore clicks.
- Not shown: that 007 is better overall. It showed fewer trips and fewer full pages.
- **The two sides did not meet the same hotel reply times.** Production ran minutes after the first staging runs had asked Nuitée for
  many of the same stays. 30 of its 54 shown one-city trips had an identical earlier request; their median hotel wait was 0.2 s,
  against 5.0 s for the other 24. In the corrected staging run a first request took 9.3 s (median) and a repeat 0.1 s. This favours
  production on time failures and trips shown, by an amount this test cannot separate.
- The corrected run was five hours after the production run, so prices moved too. One sample of 25.
- Settings: production's non-secret settings, compared again on the day. Its opportunity catalogue is on, but the folder is empty.

## Causes of failed trip checks (corrected 007 run, 30 of 86)

1. **Price (21).** Live flights were 1.41 times the plan for multi-city trips and 1.17 times for one city (median, all runs).
2. **Time (8).** Flights take about 3 s, then hotels about 9 s, so a 15 s search has no time to replace a trip that fails.
   Each hotel request lets Nuitée search for up to 10 s (`timeout: 10`), and 59 of 108 replies took more than 9 s.
3. **Overnight flight (1).**

Toronto searches from C$1,000 to C$4,000 get 15 s; all others get 25 s (`DEFAULT_DEADLINE_MS`, Toronto policy). In production logs of
8-21 December, 81 of 327 checks ran out of time at 15 s and 34 of 272 at 25 s (includes team and test searches). Toronto pages had
3 trips in 4 of 13 searches on both sides; elsewhere it was 11 of 12 (production) and 7 of 12 (007).

Local check of the timing only: 11 Toronto searches, reply times and prices recorded in these runs, no supplier requests. It shows
the mechanism and is not a live result.

| Setting | Trips | Full pages | Median search |
|---|---|---|---|
| Today (15 s) | 23 | 3 | 16.1 s |
| 25 s (`FARE_MAP_VERIFICATION_BUDGET=20/25000`) | 24 | 3 | 26.4 s |
| Hotels start with flights (`NUITEE_EARLY_STAYS`) | 23 | 3 | 14.0 s |
| Both | 27 | 6 | 21.5 s |
| Hotel replies within 6 s, 15 s limit | 26 | 4 | 12.6 s |
| Hotel replies within 6 s and hotels start with flights, 15 s limit | 27 | 5 | 10.7 s |

The 6 s rows assume Nuitée returns the same hotels in less time, which is not known.
More time alone is not worth the wait. The shorter Nuitée search limit was measured live next.

## Hotel-only test: Nuitée searching for 6 s instead of 10 s

60 Nuitée requests (free), approved by the owner: 30 pairs of the live trip builder's own request. Each pair has the same city, nights
and travellers, one week apart; the limit was assigned at random and no stay had been requested before.

| 30 requests each | 10 s (today) | 6 s |
|---|---|---|
| Median reply | 9.4 s | 5.6 s |
| Slowest reply | 12.0 s (stopped) | 7.7 s |
| No reply within the website's 12 s | 2 | 0 |
| Hotels returned (median) | 19 | 20 |
| Usable hotels rated 7+ (median) | 17.5 | 17.5 |

Cheapest suitable hotel, 6 s against 10 s, in the 28 pairs with both: median ratio 1.00; dearer in 12, cheaper in 10, equal in 6. The
average is 2% lower with a 95% range of 13% lower to 7% higher, so a small price difference is not ruled out.

`NUITEE_SEARCH_SECONDS=6` turns this on. It is new, unset everywhere, and leaves the check of one selected hotel at 10 s. Effect on the
same 11 Toronto searches, local check with these reply times and recorded prices (not a live result):

| | Trips | Full pages | Median search | Checks out of time |
|---|---|---|---|---|
| V55 today | 24 | 5 | 15.7 s | 6 |
| V55 with 6 s | 30 | 9 | 11.4 s | 0 |
| 007 today | 18 | 2 | 15.9 s | 9 |
| 007 with 6 s | 26 | 4 | 12.1 s | 1 |

Starting hotels with the flights as well gave 28 (V55) and 27 (007) trips and used more requests, so it is not recommended with this.

## Changes

- A pool search with no route now answers in pool mode. Before, the website took it for an older API and sent two more searches. In 38
  no-route cases the follow-up requests never checked a trip. No supplier requests were wasted; the customer waited about twice as long.
- The verification record said Toronto, CA, CAD for every search. It now records the airport code, or `other`.
- `NUITEE_SEARCH_SECONDS` (4-10, unset: 10 as before): how long Nuitée may search for a city's hotels.
- `ops/live/paired-staging/`: the engine, handler and runner for this test. Build the package with every non-secret production setting and a
  fare copy that includes `priceIndex` and `memory`.

Rollback: unset `NUITEE_SEARCH_SECONDS`, or revert the commits. With it unset, nothing here alters which trips are planned, checked or
shown.
