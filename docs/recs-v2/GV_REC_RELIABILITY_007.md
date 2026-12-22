# GV-REC-RELIABILITY-007: large tests, missing hotels, staging load and what still blocks live tests

21 December 2026. Branch `claude/rec-reliability-007`, built on 006. Production is unchanged. Staging answers with its original code. Every new setting is off by default.

Labels: **observed** = production logs, the customer export or a supplier reply. **Simulated** = the real trip builder on stored fares with simulated supplier replies. Simulated numbers compare versions. They do not predict live rates.

## Result

The seven 006 settings help multi-city trips in every large simulated test. They do not fix low budgets, they make a search slower, and nothing has been proven with live prices yet.

- Searches showing an international multi-city trip: 37.6% to 43.4% over 10,500 searches, 45.9% to 58.4% on replayed customer searches.
- The whole multi-city gain comes from two settings: `FARE_MAP_LEG_DATES` and `FARE_MAP_ONWARD_ESTIMATES`.
- New here: the reason Aruba and similar places never have hotels, with a fix.
- The time gate set in 006 (at most 300 ms more at p95) **failed**: 615 ms more on staging.

## What was run

| Phase | Asked for | Done |
|---|---|---|
| 1. Offline | 10,000 searches | 10,500 searches with today's settings and the same 10,500 with the seven 006 settings. 15 origins, 12 budgets, 1 to 4 adults, open dates or January to June |
| 1. Replay | Customer file and AWS data | 604 of 648 customer searches replayed. 44 left out: no budget, or an airport with no stored fares. 348 production searches read from the logs (1,301 live checks) |
| 1. Browser and demo | Outstanding tests | Run. One known failure, below |
| 2. Staging | 500 to 1,000 searches | 500 searches run twice, 1,000 calls, at 5, 10, 20 and 40 at once |
| 3. Hotel names | Up to 100 lookups | 100 used, plus 37 price requests. Test key, no charge |
| 3. Live searches | Up to 40 | **0. Blocked**, see below |
| 3. Ignav Calendar | 317 lookups | **0. Blocked**, see below |

Live spending: US$0 of US$10.

## Root causes

| Problem | Cause | Evidence | Status |
|---|---|---|---|
| Multi-city trips refused at the end | Nights were counted from take-off. An overnight flight removes one | Observed: 81 of 467 multi-city checks (17%). Simulated: 0 with the fix | Fixed in 005 (`FARE_MAP_ARRIVAL_AWARE`), off |
| Aruba, Grand Cayman and others never have a hotel | We ask Nuitée for the island. Nuitée files hotels under the town | Observed: Aruba 55 of 55 checks failed, Grand Cayman 19 of 19, Sint Maarten 13 of 13 | Fixed here (`NUITEE_MARKET_NAMES`), off |
| Trips turn out over budget | The stored fare is lower than the live fare | Observed: the live flight total is 1.56 times the estimate for multi-city checks and 1.32 times for one city (medians) | Partly. See Calendar |
| The same cities repeat | Few onward and home dates are stored, so few trips can be built | Observed: Halifax was 106 of 839 trips shown, Mexico City 69 as a single-city trip | Better with 006 |
| Low budgets show little | Few real trips fit | Simulated: at C$1,000 58.5% of searches are empty; at C$500 95%. Observed: 52% empty under C$1,500 | Not a code fault |
| Explore More often fails | Ideas were over budget or did not fit flight times at live prices | Observed: 27 clicks, 6 priced, 11 over budget, 6 schedule | 006 settings aim at this. Not proven live |

### Hotel names

Of 16 places tested with a real price request, today's name returned no hotel for 13. The reviewed name returned hotels for 15. Fourteen names are kept in `backend/data/nuitee-market-names.json`. Tenerife and Delhi were left out because today's name already returns hotels there.

The evidence rule is as strict as before: the reply must carry exactly the town that was requested (new test). Prices were checked on one set of dates with a test key. Caribbean hotels are expensive (Aruba from C$1,315 for four nights), so low budgets will still not fit.

### Estimated and live prices

Observed. Actual price divided by the estimate:

| | Compared | Median | Within 15% |
|---|---|---|---|
| Flights, multi-city, every live check | 443 | 1.56 | 12% |
| Flights, one city, every live check | 766 | 1.32 | 21% |
| Flights, multi-city, trips shown | 136 | 1.39 | 18% |
| Hotels, multi-city, trips shown | 136 | 1.09 | 24% |
| Hotels, one city, trips shown | 328 | 0.91 | 36% |
| **Ignav Calendar, one flight** | 219 | **1.05** | **69%** |

Trips that were shown look closer to the estimate because the others were refused.

**Correction to 006.** It said almost no Ignav Calendar data had been collected. That was wrong: 13,821 prices for 308 airport pairs were collected between 4 and 9 December. Production does not read them, and they are expiring: 1,679 were usable on 21 December and 408 will be on 24 December.

## Before and after

### 10,500 searches (simulated)

| | Today | 006 settings | Change |
|---|---|---|---|
| Searches with an international multi-city trip | 37.6% | 43.4% | **+5.8**, 893 gained and 282 lost, p < 0.001 |
| Searches with a multi-country trip | 35.3% | 38.4% | +3.1, p < 0.001 |
| Searches with no trips | 18.7% | 18.0% | -0.7, p 0.003 |
| Trips per search (of 3) | 1.67 | 1.74 | |
| Multi-city checks that pass | 49.6% | 59.7% | |
| Different routes | 1,651 | 1,813 | |
| Supplier requests per search | 11.25 | 11.52 | |

Multi-city by origin: Vancouver 21.6 to 40.2, Lahore 34.0 to 44.1, Philadelphia 13.9 to 23.8, Calgary 29.5 to 38.8, Chicago 35.0 to 43.7, New York 30.8 to 37.5, Dubai 53.6 to 59.9, Sydney 43.0 to 48.8, London 79.9 to 84.8, Delhi 59.9 to 63.6, Montreal 28.1 to 31.2, Paris 80.8 to 83.7, Toronto 30.0 to 32.0. Ottawa and Istanbul: no clear change. Three adults: no clear change.

**Worse:** at C$1,500, searches with no trips rise from 18.6% to 20.4% (p 0.002). At C$500 they rise from 94.9% to 96.4% (p 0.06).

### Customer searches replayed (604, simulated)

Multi-city 45.9% to 58.4%, multi-country 44.5% to 54.3%, trips inside the home country 0.72 to 0.23 per search, Halifax from 33% of trips shown to under 12%. Searches with no trips do not change (2.6% and 2.3%).

### The C$1,500 loss

The new settings try more new cities. At C$1,500 many of them are Sint Maarten, Aruba, Santiago and Grand Cayman, which never return hotels under today's names. With `NUITEE_MARKET_NAMES` on as well:

| C$1,500, 1,278 searches | Today | 006 settings | 006 + hotel names |
|---|---|---|---|
| No trips | 18.6% | 20.4% | 19.3% (against today p 0.25) |
| Multi-city | 13.4% | 15.4% | 15.5% |
| Trips per search | 1.65 | 1.63 | **1.82** |

At C$1,000 searches with no trips go from 58.5% to 55.3% and then 53.2%. **Turn the hotel names on before, or together with, the 006 settings.**

### Which setting does the work (500 searches)

| | Multi-city | No trips | Trips per search |
|---|---|---|---|
| Today | 40.0% | 16.2% | 1.80 |
| All seven | 46.8% | 16.2% | 1.82 |
| Without the city sweep | 46.0% | 17.6% | 1.75 |
| Without onward dates and estimates | 40.0% | 16.0% | 1.82 |

The onward dates carry the multi-city gain. The city sweep was expected to do more; here it mainly fills empty slots, and the difference is not clear (p 0.09).

### Ignav Calendar, 291 Toronto searches (simulated)

| | Multi-city searches | Change | p |
|---|---|---|---|
| Today | 34.0% | | |
| Today + calendar | 36.4% | +2.4 | 0.25 |
| 006 settings | 36.1% | +2.1 | 0.36 |
| 006 settings + calendar | 39.5% | **+5.5** | 0.007 |

Only the combination is a clear gain.

### Hotel names (simulated, customer searches)

Compared with the 006 settings alone: cards per search 1.97 to 2.08, empty searches 2.3% to 1.5% (p 0.06), checks lost to missing hotels 138 to 48 of about 1,934. Multi-city does not change (+0.2 points). This fills empty slots; it is not a multi-city fix. It assumes the new names return hotels in production. Low budgets gain more, see above.

## Staging load

An isolated version of `globevoy-recommendations-staging` with no network, no tables and no secrets. Reads were given a fixed 5 ms delay, so real database time is not measured.

| | Today | 006 settings |
|---|---|---|
| Errors | 0 of 500 | 0 of 500 |
| Trip-building time, median and p95 | 1.14 s, 1.76 s | 1.50 s, 2.38 s |
| Whole page, median and p95 | 13.3 s, 16.2 s | 14.3 s, 16.5 s |
| Most supplier requests in one search | 20 | 20 |
| Searches with a multi-city trip | 40.0% | 47.0% (p < 0.001) |
| Trips over budget | 0 | 0 |

Speed did not fall between 5 and 40 at once. Production peaked at 8 at once.

**The time gate failed.** Trip building is 615 ms slower at p95 (limit 300 ms). Leaving out the city sweep does not remove the cost. Most of the profiled extra work is in the stay-length rule and in building more trips. The page limits are unchanged, so nobody waits past them, but the owner should decide whether about one second more on a typical page is worth the gain.

`$LATEST` on staging was checked afterwards and is the original code.

## The simulator is too kind

Replaying the customer searches with today's settings gives 1.99 trips and 2.6% empty. The customers really got 1.40 trips and 14.4% empty (since 15 December: 1.57 and 9.0%, against 1.85 and 4.5% simulated). Expect a smaller gain live than in the tables above.

## Not done, and why

1. **Live staging searches and Calendar lookups.** The request said to confirm quotas first. Ignav's price is US$2 per 1,000 requests and it publishes no rate limit, but the account's monthly spending limit is only visible to the account owner. December use is about 4,635 requests (about US$9.27). The repository says the limit is US$10. If that is still true, about 365 requests remain, and a test of 800 could stop live prices for customers.
2. **No staging function can run this test today.** The isolated one has no supplier key or fare table. `globevoy-staging-live-pricing` runs a different trip builder and cannot read the fare map. Giving either one access needs a permission change in AWS, which was not approved.
3. **Calendar collection** runs through the production function and writes to production storage. That conflicts with leaving production untouched.
4. **Real database time** of the city sweep. Same permission gap.

## Tests

Passing: `repo`, `backend` (1,030 tests), `frontend`, `web`, `providers`, `account`, `performance`, `syntax`, `release`. Run earlier in this task and passing: the browser tests, `demo` and `demo-browser`.

`handoff-candidate` (booking hand-off, 9 tests) fails on `main` too. It covers a fix that is not merged. On `main`, a guest whose browser storage is blocked or full sees "This trip isn't saved in this browser". This is a separate task.

## Looked at and not changed

- **Skipping the hotel request when little money is left.** None of about 57 such multi-city checks passed, but only 11 of those pages ran out of time, so there is little to gain.
- **Keeping flight distances and times between searches** to win back speed: no measurable gain, removed.
- **Las Vegas resort fees.** 11 of 13 Las Vegas stays shown without a fee are from 30 November, the day the fee rule went live. Today's code counts the fee on a real supplier reply.
- Flight calibration, SerpAPI and the settings listed in 006 were not tested again.

## Recommendations, in order

1. Confirm the Ignav monthly spending limit.
2. Approve one staging role that can read the fare map and use supplier keys, so the live comparison can run.
3. Then turn on, in this order and with a check after each: `NUITEE_MARKET_NAMES`; `FARE_MAP_ARRIVAL_AWARE`; `FARE_MAP_LEG_DATES` + `FARE_MAP_ONWARD_ESTIMATES` + `FARE_MAP_LIKELY_FIRST` (these three belong together); the rest.
4. Refresh the Ignav Calendar and let the planner read it, together with the 006 settings. The 317 lookups in the plan cost about US$0.63.
5. Test Ignav's combined multi-city search (one request for up to four flights in place of one request per flight). It may cut requests and price gaps for multi-city trips. Not tested; 20 to 40 requests, about US$0.08.
6. Do not buy another API yet. The Calendar is already included and its prices are much closer to live prices than what the planner uses now.

## Rollback

Unset the settings. No data change is needed. Staging needs nothing: versions 1 and 2 are not used by any address and can be deleted later.

## Reproduce

```
node tests/performance/reliability-scenarios.cjs --snapshots ca=<file>,us=<file>,... --settings <flags.json> --out <dir> --variant "today=" --variant "fixes=FARE_MAP_CITY_SWEEP=on,..."
node --test tests/backend/nuitee-market-names.test.cjs
```

The CSV files hold results from real customer searches, so they are kept outside the repository.
