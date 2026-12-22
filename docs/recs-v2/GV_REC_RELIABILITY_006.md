# GV-REC-RELIABILITY-006: variety, repeated cities, wasted checks, Explore and the 005 regressions

21 December 2026. Branch `claude/rec-reliability-006`, built on 005. Nothing is deployed. Every setting is off by default; with all of them unset the trips are the same as today (tested).

Labels: **observed** = production logs or stored fares. **Replayed** = the real trip builder on stored fares with simulated supplier replies. Replayed numbers compare versions; they do not predict live rates.

## Corrections to 005

1. **005 overstated the gain.** Its simulator passed expensive trips too often: multi-city trips projected above 1.2 of the limit passed about half the time in simulation and 12% in production. With a stricter setting, multi-city pages go from 23% to 35%, not 29% to 43%. That setting is close to production but not an exact match (it is somewhat harsher on cheap multi-city trips).
2. **005 missed free data.** The collector already stores daily fares between cities. Production uses daily dates only for flights home. This should come before paying for Ignav calendar.
3. **005 missed two dead hotel markets.** Aruba was checked 52 times and Grand Cayman 17 times without one live hotel (observed, 9 to 21 December).

## Causes found

| Cause | Evidence | Fix |
|---|---|---|
| Most reachable cities were never offered. The search keeps few first stops and rarely finds a stored flight home for the rest | Distinct one-city and multi-city trips likely to price, over 12 searches: Toronto C$1,500 5, C$2,000 15, C$2,500 32 (replayed) | `FARE_MAP_CITY_SWEEP` |
| Failed checks were bought again | 84 of 657 checks repeated a known failure; none of the 84 passed (observed) | `FARE_MAP_CHECK_MEMORY` |
| The "safest" trip was always the same city | One-city trips passed on price 90% of the time at 0.85 of the limit or less, and 91% between 0.85 and 1.1 (observed), so the cheapest is not safer | `FARE_MAP_SAFE_SLOT_VARIETY` |
| Trips past 1.1 of the limit rarely pass | Multi-city plans: 77% pass between 0.85 and 1.1, 29% between 1.1 and 1.2, 12% above (observed, small groups of 14 to 35) | `FARE_MAP_LIKELY_FIRST` |
| Explore sold ideas that could not pass | 27 clicks: 6 priced, 11 over budget, 6 schedule (observed) | `FARE_MAP_LIKELY_FIRST`, `FARE_MAP_ARRIVAL_AWARE` |

## Settings

| Setting | What it does | Status |
|---|---|---|
| `FARE_MAP_ARRIVAL_AWARE=on` (005) | Counts nights from the landing day | Recommended |
| `FARE_MAP_LEG_DATES=on` (already existed) | Uses the stored daily fares between cities | Recommended |
| `FARE_MAP_ONWARD_ESTIMATES=on` (005) | Estimates an onward day when none is stored | Recommended, only with `LIKELY_FIRST` |
| `FARE_MAP_LIKELY_FIRST=on` | Drops an *estimated-date* trip projected above 1.1 of the limit. Explore lists likely ideas first and leaves out unlikely ones when 8 or more likely ideas remain | Recommended |
| `FARE_MAP_CHECK_MEMORY=on` | Pauses a city after two "no hotels" replies in a row (1 day per reply, at most 7; one live hotel clears it). Skips a plan refused on price in the last 24 hours at the same or a smaller budget. `learn` records only | Recommended; start with `learn` |
| `FARE_MAP_CITY_SWEEP=on` | Pairs stored daily fares out and home for affordable cities the search left out. At most 48 cities, 3 queries and 96 small reads. No supplier request | Recommended |
| `FARE_MAP_SAFE_SLOT_VARIETY=on` | Treats one-city trips that fit as equals: abroad first, then an order that differs by visitor and stays the same for one visitor | Recommended |

The Explore log line `GV_EXPLORE_021` now also holds the exact failure code. The reply to the browser is unchanged.

No signature, expiry, reserve, budget, request or time limit changed. No frontend change.

## Before and after (replayed)

17 cases, 72 pages each, stricter simulator, dead hotel markets included in both columns. "All" = the seven settings.

| Average | Today | All |
|---|---|---|
| Pages with a multi-city trip | 23% | **35%** |
| Pages with a multi-country trip | 20% | 25% |
| Empty pages | 12.6% | **10.6%** |
| Cards per page (of 3) | 1.76 | 1.86 |
| Cards for a trip at home | 0.46 | 0.31 |
| Checks lost to the stay rule, per page | 0.27 | 0 |
| Different routes shown per case | 12.3 | **16.1** |
| Pages holding the most repeated route | 39.8% | 37.9% |
| Supplier requests per page | 10.7 | 10.6 |

With the older, easier simulator (36 pages per case): multi-city 31% to 41%, empty 12.9% to 10.5%.

| Case | Multi-city %, today → all | Empty % | Cards | Most repeated route % |
|---|---|---|---|---|
| Toronto C$500 | 0 → 0 | 100 → 100 | 0 → 0 | – |
| Toronto C$1,000 | 0 → 0 | 44 → 28 | 0.69 → 0.88 | 39 → **64** |
| Toronto C$1,500 | 0 → 0 | 4 → 0 | 2.06 → 1.97 | 56 → **83** |
| Toronto C$2,000 | 0 → 0 | 0 → 0 | 2.57 → 2.61 | 47 → 36 |
| Toronto C$2,500 | 38 → 61 | 0 → 1 | 2.14 → 2.01 | 40 → 19 |
| Toronto C$3,000 | 71 → 83 | 0 → 3 | 2.03 → 1.97 | 31 → 17 |
| Toronto C$4,000 | 85 → 97 | 0 → 0 | 2.39 → 2.40 | 28 → 17 |
| Couple C$3,000 | 0 → 15 | 0 → 0 | 2.78 → 2.47 | 63 → 63 |
| Couple C$4,000 | 46 → 69 | 4 → 1 | 1.99 → 2.11 | 49 → 17 |
| Four adults C$3,000 | 0 → 0 | 15 → 18 | 0.92 → 0.94 | 68 → 74 |
| Four adults C$5,000 | 0 → 0 | 1 → 0 | 1.90 → 2.31 | 35 → **60** |
| Vancouver C$2,000 | 0 → 22 | 0 → 0 | 2.86 → 2.49 | 65 → 71 |
| Vancouver C$2,500 | 6 → 46 | 3 → 4 | 1.67 → 2.08 | 56 → 31 |
| Vancouver C$3,000 | 49 → 88 | 11 → 7 | 1.33 → 1.88 | 26 → 29 |
| Montreal C$2,000 | 6 → 0 | 18 → 13 | 1.29 → 1.51 | 29 → 24 |
| Montreal C$2,500 | 17 → 46 | 10 → 4 | 1.74 → 1.99 | 28 → 24 |
| Montreal C$3,000 | 65 → 64 | 4 → 1 | 1.51 → 1.94 | 17 → 15 |

**The 005 regressions.** Fixed: four adults at C$5,000 (empty 0%, 2.31 cards). Not fixed: Montreal C$2,000 still loses its few multi-city pages; Toronto C$3,000 still shows fewer multi-country pages (71% to 64%); Vancouver C$2,000 still shows fewer cards.

**New trade-off.** At Toronto C$1,000 and C$1,500 and for four adults at C$5,000 the most common city appears more often. It mostly fills a slot that was empty or held another trip at home: at C$1,500 it is Winnipeg, one of very few trips that fit. More variety there needs cheaper supply, not another ordering rule.

**More cities to choose from** (likely to price, 12 searches): Toronto C$1,500 5 → 10, C$2,000 15 → 26, C$2,500 32 → 56, Vancouver C$2,000 17 → 18.

## Tried and not recommended

- A new pass-probability model: no better than the current ordering on later data (0.835 against 0.828).
- `FARE_MAP_FLIGHT_CALIBRATION`: a route's last live price stops helping after about 48 hours; this setting averages 14 days.
- `FARE_MAP_MEMBER_FILL`: little gain, more empty pages at Vancouver C$2,500.
- Checking every unlikely trip last: cost cards at Toronto C$1,500.
- `FARE_MAP_MULTI_FIRST_CHECKS`: adds nothing measurable once rotation is on.

## Ignav Calendar

The visitor path already accepts calendar fares when `IGNAV_CALENDAR_READ=on` and a bucket is set (existing test). The city sweep now uses them for flights home too (new test). It has no effect today because almost nothing has been collected.

After using the free data, 317 airport-pair months are worth buying for flights home from Toronto, Vancouver and Montreal, January to March, C$2,500: about US$0.63 at US$0.002 each. `ops/fare-map/plan-return-dates.mjs` writes the plan and makes no request.

## Limits

- No live provider call was made, so no live improvement is claimed.
- The replay reads stored data instantly. The sweep's extra database time must be measured in staging.
- Evidence covers 9 to 21 December. Pass rates near the 1.1 line rest on small groups.
- Hotel names: 414 cities in the planner have no recorded Nuitée evidence. Many may work; nobody has checked.
- Two searches saving check memory at the same moment can lose one observation. It is then learned on the next check.

## Rollback

Unset the settings; no data or code change is needed. The memory is one item (`MEM#checks`) that is ignored when `FARE_MAP_CHECK_MEMORY` is unset.

## Reproduce

```
node ops/fare-map/add-onward-dates.mjs            # read-only AWS; adds stored dates to a snapshot
node tests/performance/reliability-matrix.cjs --seeds 72 --args "--multi-stress 1.2 --spread 0.7" --variant "today=" --variant "all=..."
node --test tests/backend/v55-reliability-006.test.cjs
```

Live tests that need approval are in [GV_REC_RELIABILITY_006_LIVE_TESTS.md](GV_REC_RELIABILITY_006_LIVE_TESTS.md).
