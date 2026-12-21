# GV-REC-RELIABILITY-005: why multi-city trips rarely appear, and what fixes it

21 December 2026. Branch `claude/rec-reliability-multicity`, from `main` ec707cf. Nothing is deployed. Every new setting is off by default, and with all of them unset the trip pool is identical to today's (tested).

Labels: **observed** = production logs, analytics or stored fares. **Replayed** = the real trip builder on frozen fares with simulated supplier replies. Replayed numbers compare versions; they do not predict live rates.

## Which code serves a visitor

globevoy.com → Lambda `globevoy-recommendations` → `/api/generated-tour` → V55 fare-map optimizer → a pool of about 20 trips → up to 8 live checks (Ignav flights, Nuitée hotels), 20 supplier requests, 15 s → page. The deployed backend matches `main` apart from its Lambda adapter.

Work that did not reach visitors: the V2 planner (its public allocation was 5 requests a day and expired 17 December), the Opportunity Catalogue (flag on, bucket empty, so it silently does nothing) and staging-only fixes. V2 already calculates arrival nights correctly; V55 did not.

## Causes, ranked

| # | Cause | Type | Evidence (observed unless stated) | Confidence |
|---|---|---|---|---|
| 1 | The planner counts nights from the departure day. Overnight flights land the next day, so the first stop loses a night and the final guard rejects the trip. `fare-map-optimizer.js:1293`, `:1313`; rejected at `generated-tour.js:4081` | Code defect | Since 19 December, 34 of 78 failed multi-city checks. They used 82 of 467 Ignav requests. Frankfurt > Dublin: in 21 of 32 searches, checked 15 times, failed 15 times | Proven; failing test written first |
| 2 | Stored dates rarely line up. The map keeps about one cheapest date per pair and month, so city A to city B is often on the wrong day | Data coverage | Toronto, C$2,500, exhaustive search: 14 workable two-city pairs; 126 if every date were known (the second number is hypothetical: it assumes similar prices on other days) | Strong |
| 3 | Flights are planned too cheap: live is a median 1.41x plan for multi-city trips since 9 December, 1.72x since 19 December. Hotels are planned too high: verified is 0.67x the index | Data and pricing | 124 multi-city and 190 single checks; 158 cities. 18 multi-city checks failed on flights, 15 on hotels | Strong as a cause. **My fix for it failed**, see below |
| 4 | One check slot always goes to the safest trip of any kind | Check order | Halifax was ranked 20th of 20 in 24 searches, checked 24 times, shown 23 times. Lisbon > Belgrade was in 24 pools and never checked | Proven |
| 5 | Fixes shipped to paths that visitors do not use | Deployment | Settings, code and bucket contents compared | Proven |
| 6 | Explore is the leftovers of the same pool, so it inherits 1 to 3 | Design | 27 Explore checks: 6 priced, 11 over budget, 6 schedule, 4 other. The link to causes 1 to 3 is a hypothesis | Medium |
| 7 | Hotel quotes are slow: median 4.8 s, p95 10.4 s, inside a 15 s limit | Provider time | 657 checks; page median 16.2 s, p95 22.9 s | Strong |
| 8 | Below about C$2,000 from Toronto, two cities rarely fit with current minimum stays | Affordability | 0 workable pairs at C$1,500, 2 at C$2,000 | Strong |

`not-checked` is not a failure. It means the trip never got one of the few check slots (407 of 470 multi-city appearances at C$2,000–3,000).

## What changed

| Setting | Effect | Recommendation |
|---|---|---|
| `FARE_MAP_ARRIVAL_AWARE=on` | Plans each stay from the arrival date with the final guard's own rule | Enable first |
| `FARE_MAP_ONWARD_ESTIMATES=on` | Plans the A to B flight on a workable day of the same month at 1.3x the stored price, marked as an estimate. The live check still decides | Enable with it |
| `FARE_MAP_MULTI_FIRST_CHECKS=on` | The safe slot prefers a trip abroad to one at home | Optional. No multi-city gain; fewer domestic cards, 0.6 points more empty pages |

No signature, expiry, reserve, budget, request or time limit changed. No frontend change.

## Before and after (replayed)

17 cases (Toronto solo C$500–4,000, couples C$3,000 and 4,000, four adults C$3,000 and 5,000, Vancouver and Montreal C$2,000–3,000), 72 pages each, six date choices.

| Average of the 17 cases | Today | Stay fix | Stay fix + onward dates |
|---|---|---|---|
| Pages with an international multi-city trip | 29% | 33% | **43%** |
| Pages with a multi-country trip | 27% | 32% | **35%** |
| Empty pages | 15.3% | 13.8% | 14.1% |
| Cards per page (of 3) | 1.67 | 1.76 | 1.69 |
| Checks wasted on the stay guard, per page | 0.34 | 0 | 0 |
| Supplier requests per page | 10.6 | 10.1 | 10.6 |
| Check time p50 / p95 | 11.2 / 13.9 s | 11.2 / 13.8 s | 11.2 / 13.8 s |

The gain in multi-city pages is 14 points (resampling the cases gives 7 to 21). On an earlier 10-case run it held with hotels 25% dearer (43% to 62%) and flights 20% dearer (34% to 51%), with estimated legs also 25% dearer in the fixed runs (all three settings on).

| Case | Multi-city pages, today → both fixes | Empty pages |
|---|---|---|
| Toronto C$1,000 / 1,500 | 0 → 0 / 0 → 0 | 51 → 51 / 4 → 1 |
| Toronto C$2,000 / 2,500 | 0 → 26 / 44 → 67 | 0 → 3 / 3 → 1 |
| Toronto C$3,000 / 4,000 | 78 → 83 / 88 → 90 | 4 → 0 / 3 → 1 |
| Couple C$3,000 / 4,000 | 0 → 32 / 58 → 86 | 3 → 1 / 6 → 6 |
| Four adults C$3,000 / 5,000 | 0 → 0 / 0 → 7 | 25 → 25 / 4 → 8 |
| Vancouver C$2,000 / 2,500 / 3,000 | 0 → 25 / 31 → 78 / 75 → 96 | 0 → 4 / 10 → 7 / 10 → 1 |
| Montreal C$2,000 / 2,500 / 3,000 | 17 → 4 / 25 → 49 / 79 → 90 | 21 → 19 / 8 → 6 / 8 → 6 |

**Regressions.** Montreal C$2,000 shows fewer multi-city pages (17% to 4%). Four adults at C$5,000 see more empty pages and fewer cards (2.0 to 1.6). Toronto and Vancouver at C$2,000 lose some good single-city cards. Toronto C$3,000 shows fewer multi-country pages (78% to 68%) although multi-city rises. C$500 stays empty.

**Repetition** improves only a little: at Toronto C$2,500 the most repeated destination falls from 31% to 19% of pages, but the number of distinct routes stays at about 17.

**Explore** (pool-level estimate, Toronto C$2,500): ideas likely to price rise from 14 to 18, or to 27 of 44 with `FARE_MAP_EXPERIENCE_POOL_SIZE=40`. That size was not tested through full pages, and the current response is capped at 32 ideas. At C$2,000 about 20 distinct ideas exist; at C$1,500 about 8.

## Tried and rejected: planning at live-like prices

Raising planned flights and lowering planned hotels looked obviously right and made results worse: added to the supported fixes, multi-city pages fell from 62% to 52% (10 cases). Vancouver C$2,500 fell from 47% to 8% when it joined the stay fix without onward dates. One average correction removes many trips that would have passed. It is kept on `claude/rec-exp-live-costing` as a record. Do not enable it.

## Tests to stop repeating

- SerpAPI Explore/Deals: it added eligible leads and no new shortlisted trip.
- Raising a flat price factor (above).
- A bigger collector machine: about 1.32M stored items, 1 to 1.5 days old. Volume is not the limit; date alignment is.
- More V2 or catalogue tuning before that path serves visitors.

## Traces (Toronto C$2,000–3,000, 32 searches since 19 December, observed)

- **Repeated winner, Halifax:** pool rank 20, uses 48% of the budget, takes the safe slot, passes 24 of 24, shown 23 times.
- **Successful multi, Belgrade > Dusseldorf:** in 22 pools, rank 1 in 21. 10 passed and were shown, 7 failed on live hotel prices, 1 ran out of time, 4 unchecked.
- **Never checked, Lisbon > Belgrade:** in 24 pools at ranks 8 to 17. About three trips are checked per page, so it was never reached.
- **Explore failure:** 6 of 27 checks ended in `schedule`. The logs do not hold the itinerary behind each one, so I cannot prove they are cause 1. Missing evidence: guard reasons on Explore checks.

## Resource inventory

| Resource | Status | Where it enters a decision |
|---|---|---|
| EC2 fare collector (t3.micro) | Working. Runs every 2 days and stops itself; last start 20 December. A stopped machine is normal | Fills the fare map |
| DynamoDB fare map (Travelpayouts fares) | Used. Fresh; weak on date alignment and too cheap | Builds every trip |
| Ignav exact one-way fares | Used on every check | Confirms flights |
| Ignav cheapest-dates calendar | **Built, never used in production.** Bucket holds one 24-file Toronto test from 8 December | None yet |
| Ignav whole-trip search (1 to 4 legs) | **Available, not integrated** | None yet |
| Flight Price Memory / calibration | Off in production | None |
| Duffel YYZ pilot | Experimental | None for visitors |
| Nuitée / LiteAPI | Used: live rates, hotel memory, Price Index. Slowest step; one missing stay removes the whole trip | Confirms hotels, plans hotel cost |
| Agoda, Stay22 | Links only | Handoff |
| AeroDataBox schedules | Collected in a pilot, used by V2 only | None in V55 |
| S3 Opportunity Catalogue | Enabled but **empty** | None |
| Gemini curator, V2 planner | Not on the public path | None |
| Bank of Canada FX, city registry | Used | Conversion, stay rules |
| Questionnaire | Used only to reorder Explore. It does not change the three main picks | Explore order |
| City taste priors | Not used. 469 rows, 315 active, 302 with enough data. Bergamo is filled with Milan's scores | None |
| Stravl | Not used. Its README allows commercial use | None |
| Booking.com MDT | Excluded from product work | None |
| Travelpayouts White Label | Permission reported by Wajeeh. Not integrated. The official help page describes multi-segment links; the format still needs testing | None |

Not re-verified here: AeroDataBox counts, the 811k and 1,944-sample figures, C2 registry totals, the 703 nonstop ideas, Statistics Canada, Trivago, TripWorld.

## Outside options (official pages read 21 December 2026 unless noted)

| Rank | Option | Finding |
|---|---|---|
| 1 | [Ignav cheapest dates](https://ignav.com/docs/cheapest-dates) | Up to 31 dates per request; [US$2 per 1,000](https://ignav.com/pricing) for new subscriptions. Directly attacks cause 2. Code exists |
| 2 | [Ignav whole-trip search](https://ignav.com/docs/search) | Prices 1 to 4 legs as one journey. One request instead of three. Whether it is cheaper is unknown |
| 3 | [Nuitée min-rates](https://docs.nuitee.com/reference/post_hotels-min-rates) | Faster cheapest-room lookup, but the price can differ from the full rates call. Useful as a pre-filter only |
| 4 | [Travelpayouts multi-city links](https://support.travelpayouts.com/hc/en-us/articles/5711895629714) | A labelled "search this route again" after a failed check. Not proof of a price. Their [real-time multi-city API](https://support.travelpayouts.com/hc/en-us/articles/30565016140434) needs 50,000 monthly users (search summary) |
| 5 | [Duffel](https://duffel.com/pricing) | US$3 per order; US$0.005 per search beyond 1,500 per order. Costly for a site that sends bookings elsewhere |
| 6 | [AeroDataBox](https://aerodatabox.com/pricing) | From US$19 a month direct; derived-work licence from US$499. Route facts, no fares |
| 7 | [OAG](https://developers.oag.com/), [Cirium](https://developer.cirium.com/apis/cirium-sky-api/schedules) | OAG: 14-day trial, then a quote. Cirium: route schedules on contract plans (search summary). No fares |
| – | Kiwi Tequila | Secondary sources say new access is by approval. Not confirmed on an official page |
| – | Amadeus Self-Service | [Closed 17 July 2026](https://www.phocuswire.com/amadeus-shut-down-self-service-apis-portal-developers) (press report) |

Rail/GTFS was not researched. Even an ideal API cannot make a C$1,000 two-city trip affordable, shorten GlobeVoy's minimum stays, or hold a price until booking.

## Hubs and personalization

- **Mehdi's hubs** help variety and trip quality, and fit cause 2 because hub-to-gem flights are the missing dates. They do not fix causes 1 or 4. The live layover rule is on and prefers a nonstop that costs up to 15% more (the default). 30% was not modelled: the fare map stores only the cheapest fare, not the nonstop beside it.
- **ML / Vamsi** can improve order and relevance once enough trips pass. It cannot create feasible trips. The reported gain (75.3% to 76.2% of pairs) is small and I did not reproduce it.

## One go/no-go experiment (needs approval; not run)

**Question:** do full date calendars produce more verified multi-city trips than today's fare map?

- **Control:** 20 fixed Toronto and Vancouver searches (C$2,000–4,000) with both fixes on. **Treatment:** the same searches plus calendars for about 300 onward and return pair-months.
- **Measure:** verified multi-city trips per live check. On the same trips, also compare whole-trip price with the sum of one-way fares.
- **Cap:** 800 Ignav requests, about US$1.60 at the new-subscription price; GlobeVoy's own rate may differ. Hotel checks stay within existing limits.
- **Go:** at least 25% more verified multi-city trips per check and no rise in empty pages. **Stop:** at 800 requests, over 5% supplier errors, or no gain after the first 10 searches.

## Validation and rollback (needs approval)

1. Deploy this branch to staging, still in simulation, flags off. Confirm responses match today's.
2. Turn on the first two flags in staging simulation.
3. With a separate approval for live requests: 40 searches, at most 20 requests each. Require zero `fare-map-final-business-or-date-guard` failures for a short stay, no over-budget trip, and no more empty pages than a control run.
4. Production: deploy with flags off, then turn on the two flags. Watch multi-city share, empty pages and p95 for 48 hours.

**Rollback:** unset the flags on the Lambda (no redeploy), or revert the commit.

## Reproduce

Frozen inputs are local and git-ignored: `.cache/reliability-005/` (fares for 21 December and non-secret flags).

```
node --test tests/backend/v55-reliability-005.test.cjs
node tests/performance/reliability-replay.cjs --snapshot .cache/reliability-005/snapshot-2026-12-21.json.gz --settings .cache/reliability-005/settings.json --seeds 72 --months ,2027-01,2027-02,2027-03,2027-04,2027-05 --budgets 2000,2500,3000,4000
```

Add `--env FARE_MAP_ARRIVAL_AWARE=on --env FARE_MAP_ONWARD_ESTIMATES=on` for the fix.

Tests: backend, providers, performance, syntax, frontend, account, repo, web, release and browser groups pass, plus the UI-023 journey at 390 and 1440 px (Explore, price check, retry). `web`, `release` and `browser` first failed because `web/node_modules` and the web build were missing on this computer, not because of this change.

Limits: the page replay does not vary questionnaire answers or returning-visitor history, and does not replay Explore's exact-price check. Families with children were approximated by four adults. Stale fares, expired quotes and changed prices are covered by existing tests, not by the replay. The live site, real prices and bookings were not tested.
