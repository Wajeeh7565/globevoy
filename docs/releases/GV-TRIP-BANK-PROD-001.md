# GV-TRIP-BANK-PROD-001: production readiness of the 61-city Toronto trip bank

25 December 2026. Branch `release/trip-bank-prod-001`, from `main` at `3bff9f3`. Local work only: nothing deployed, no AWS change, no supplier
request. Every new setting is off.

## Answer

**A limited rollout is justified for one group only: one adult, C$2,500 or more, whole month, from Toronto.** It is not justified for couples or
low budgets, and it is not a pass of the original test: both live comparisons missed their fixed rule.

**It cannot be switched on today.** Four things come first, each needing the owner's approval:

1. A staging validation of the daily job and the fallback (at most US$2.60 of flight requests).
2. A refresh of the fare calendar. Its prices are from 4 to 9 December and are refused after 30 days, so builds stop between 3 and 8 January.
3. Higher flight limits. Today's 10,000 requests a month do not hold a daily build.
4. The AWS resources in `ops/trip-bank/infra/template.yml`.

**Cost: about US$37 a month extra** with a daily build, if hotel requests stay free. If Nuitee billed them, a bad case is about US$110.

## Tested before, and new here

| Part | Status |
|---|---|
| How trips are checked and chosen for the bank, order on the page, Explore More with the bank, 36-hour limit | **Live tested** (23 and 24 December, `docs/recs-v2/GV_TRIP_BANK_LIVE_TESTS.md`). Same code as `16b667f` |
| Six-second hotel limit (`NUITEE_SEARCH_SECONDS=6`) | Live tested, but with the bank only in the third test. Off; judged separately below |
| Who gets the bank, share of visitors, comparison group | **New**, offline tests only |
| Fallback to V55, brake, quality gate, read-back before a bank becomes current | **New**, offline tests only |
| Daily builder in its own function, stopping and going on | **New**, offline rehearsal only |
| Counts for monitoring, alarms, AWS template | **New**. Template passes `cfn-lint`; never deployed |

**The bank's recommendations are unchanged.** In an offline replay of 36 Toronto searches, this branch at 100% gave the same trips on 36 of 36
pages as the tested commit. That is a simulation: it proves the wiring, not a live result.

**Tried and dropped.** A setting that put V55's multi-country trips ahead of one-country banked trips. In the replay it gave 94 trips instead of
96, 25 full pages instead of 27, and still replaced all 11 V55 multi-country trips. It was removed.

**Not carried over from the experiments:** `FARE_MAP_ARRIVAL_AWARE`, `ONWARD_ESTIMATES`, `MULTI_FIRST_CHECKS`, `CITY_SWEEP`, `CHECK_MEMORY`,
`LIKELY_FIRST`, `SAFE_SLOT_VARIETY`, `NUITEE_MARKET_NAMES`, the extra Explore failure code and the changed empty-page answer. The live tests
compared V55 with V55 plus the bank, without these.

## What the live tests showed

50 pairs, Toronto, featured trips and one Explore click on every page. V55, then V55 with the bank.

| Group | Pairs | Trips shown | Multi-country | Full pages | Middle time | Explore clicks priced |
|---|---|---|---|---|---|---|
| All | 50 | 120 → 138 (+15%) | 54 → 91 (1.7×) | 25 → 38 | 14.9 → 11.4 s | 16 → 35 |
| **One adult, C$2,500 or more** | 30 | 76 → 85 (+12%) | 42 → 77 (1.8×) | 18 → 25 | 15.3 → 11.3 s | 10 → 25 |
| One adult, under C$2,500 | 10 | 20 → 26 | 3 → 7 | 2 → 6 | | |
| Two adults, C$2,500 or more | 7 | 17 → 20 | 9 → 7 | 4 → 6 | | |
| Two adults, under C$2,500 | 3 | 7 → 7 | 0 → 0 | | | |

No page was empty in either version.

**The third test also had the six-second hotel limit on.** This plan keeps that limit off, so the second test is the closest evidence. For one
adult with C$2,500 or more:

| Test | Pairs | Trips | Multi-country | Full pages | Middle time | Slowest tenth |
|---|---|---|---|---|---|---|
| **Second: bank alone** | 16 | 41 → 45 (+10%) | 24 → 41 (1.7×) | 10 → 13 | 15.4 → 11.7 s | 24.1 → 12.5 s |
| Third: bank and six-second limit | 14 | 35 → 40 (+14%) | 18 → 36 (2×) | 8 → 12 | 15.3 → 9.6 s | 16.9 → 13.8 s |

**The original rule was +20% trips and twice the multi-country trips, with no more empty pages. Neither test met it.** The bank did meet the
75% pass rule (111 of 125 banked trips passed). The rule and the results stay as they were written.

**Why a limited rollout is still reasonable:** no measure got worse for the chosen group, V55 is the fallback for everything, and the remaining
doubt is about size, which only real searches can settle.

**What weakens the case:**

- The group was chosen after seeing the results. 30 pairs are few.
- Two adults saw fewer multi-country trips (9 → 7). Low-budget banked trips passed less often (15 of 22).
- The bank often swaps one good V55 multi-country trip for another (13 times in 50 pairs).
- Production has the opportunity catalogue setting on; the tests ran with it off. If that catalogue is still being filled, production's V55
  differs from the tested one. The fallback is today's path either way. To be read from AWS before rollout.

## How it works

1. **Every morning** (07:00 to 09:45 UTC) a separate function builds a new bank. A build needs about 40 minutes and one run may last 15, so it
   saves its place after every trip and the next call goes on. Flights already paid for are never asked again.
2. **The new bank must pass a gate:** at least 30 combinations, 20 multi-country, 20 cities, 60% of the previous bank's size, no broken trip.
3. **It is written under its own name, read back and compared.** Then one small file is switched. Until that moment customers use the old bank.
4. **An old bank stops by itself after 36 hours.**
5. **Each search** by an eligible visitor in the chosen share asks for the bank. Banked trips get the same live flight and hotel check as every
   other trip before they are shown. The bank never supplies a displayed price.

**V55 answers instead, exactly as today,** when the search is not eligible, the bank is missing, older than 36 hours, damaged, not gate-checked,
slower than 1.5 seconds to read, stopped by the brake, or holds nothing for the request. In the replay with a failed bank, 36 of 36 pages and
their request counts were the same as `main`.

**Hotel prices** are never stored: not in the bank, not in the saved progress, not in the logs.

### Offline rehearsal of the daily job (simulation, no request sent)

| Start | Calls | Combinations | Multi-country | Cities |
|---|---|---|---|---|
| 23 December, prices of that day | 3 | 69 | 63 | 67 |
| 24 December | 3 | 61 | 54 | 62 |
| 30 December, prices not refreshed | 4 | 65 | 58 | 62 |
| 4 January, prices not refreshed | 3 | 47 | 43 | 48 |

The real build of 23 December held 62 combinations in 61 cities. **Cities change from day to day**, so "61 cities" is a size, not a fixed list.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `FARE_MAP_TRIP_BANK` | off | Master switch |
| `FARE_MAP_TRIP_BANK_PERCENT` | 0 | Share of eligible visitors. A visitor keeps the same version; raising it only adds visitors |
| `FARE_MAP_TRIP_BANK_COMPARE` | off | With 0%: only records the comparison group |
| `FARE_MAP_TRIP_BANK_ADULTS` | 1 | `1` or `1,2` |
| `FARE_MAP_TRIP_BANK_MIN_CAD` | 2500 | Smallest budget |
| `FARE_MAP_TRIP_BANK_BUCKET` | none | Private storage |
| `TRIP_BANK_BUILD`, `TRIP_BANK_BUILD_APPROVED` | off | The builder refuses without both, and without its own allowance in the spending guard |

## Monthly cost

Use measured in the live tests: one build takes up to 400 flight and 413 hotel requests; an eligible search with an Explore click takes 13.7
flight and 6.2 hotel requests on V55, 12.3 and 8.2 with the bank. `node ops/trip-bank/costs.cjs --searches N --percent P` recalculates.

| Plan | Hours with a bank | Flight requests | Hotel requests | Expected | If hotels are billed | Status |
|---|---|---|---|---|---|---|
| **Every day** | 100% | 14,275 | 12,571 | **US$36.91** | US$110.45 | Built |
| Adaptive: full build every second day, same trips checked again between | 100% | 11,033 | 7,838 | US$29.56 | US$75.41 | Not built |
| Every second day | 75% | 8,188 | 6,285 | US$23.38 | US$60.15 | Schedule change |
| Three a week | 64% | 7,318 | 5,387 | US$21.45 | US$52.96 | Schedule change |
| Weekly | 21% | 3,839 | 1,796 | US$13.72 | US$24.22 | Schedule change |

**Daily plan, per day and month:**

| Item | A day | A month |
|---|---|---|
| Flight requests for builds (400 a day at US$0.002) | US$0.80 | US$24.35 |
| Weekly calendar refresh at December's size, 2,100 requests | US$0.14 | US$4.20 |
| AWS: compute, 15 metrics, alarms, one secret, storage | US$0.28 | US$8.36 |
| Hotel requests, 413 a day | US$0.00, see below | US$0.00, see below |
| **Total** | **US$1.21** | **US$36.91** |

- **Customer searches** cost US$0.027 in flight requests on V55 and US$0.025 with the bank. The bank saves about US$2.70 per 1,000 searches, so
  it does not pay for itself in requests.
- **Hotel requests are not assumed free.** [Nuitee](https://docs.nuitee.com/reference/api-pricing-usage-costs) allows 5,000 rate searches for each
  booking; above that they "may be billed", with no published price. The daily plan needs **three hotel bookings a month** to stay inside it, on
  top of what customers' searches need. The bad case uses their published flight surcharge (EUR 0.005 a search) as a stand-in. Ask Nuitee.
- **Flight price** from [Ignav](https://ignav.com/pricing): US$2.00 per 1,000. Requests with no result are billed too.
- **AWS** is an estimate from public prices, before any free allowance, and mostly not confirmed for Ohio.

**Recommendation: daily.** The other plans leave the second evening without a bank, and at this size the saving is US$14 a month. The adaptive
plan would save US$7 and shows customers the same trips two days running.

**Limits needed:**

| Limit | Today | Needed |
|---|---|---|
| Ignav requests a month (spending guard) | 10,000 | 22,000 |
| Ignav requests a day (spending guard) | 670 | 1,300 |
| Ignav dashboard limit | US$10 | US$45 |
| Builder's own allowance (`trip-bank`) | none | 12,500 a month |
| Calendar's own allowance | as set | 2,500 a month |

Raise the limits **before** the first build. Otherwise builds use up the customers' allowance.

## The six-second hotel limit, separately

`NUITEE_SEARCH_SECONDS=6` asks Nuitee to search a city's hotels for six seconds instead of ten. Two live sources:

| Source | Ten seconds | Six seconds |
|---|---|---|
| 30 paired hotel requests (GV-REC-RELIABILITY-008), middle reply | 9.4 s | 5.6 s |
| Same test, usable hotels returned (middle) | 17.5 | 17.5 |
| Third trip bank test, slowest tenth of replies | 9.6 s | 6.4 s |
| Third trip bank test, "no rooms" replies | 0 of 154 | 4 of 191 |

It is clearly faster and usually returns as many hotels. It may lose a few: two of the four "no rooms" replies left a page one trip short. But the
second test had two such replies with ten seconds, so four is too few to call. It was never tested with the bank as the only difference.

**Keep it off during this rollout.** Changing two things at once would make the results unreadable. It is ready for its own test afterwards.

## Explore More pricing fix (`feature/gv-explore-price-001`)

**Compatible, with one small conflict** in `discovery/selective.js`. In a throwaway merge, all tests of both features passed. The merge rule:
take the bank's order first, then let the fix drop or lower ideas that no longer fit. The two have not been live tested together. Release one,
watch it for a week, then the other.

## Staging validation (needs approval)

Isolated staging version, own bucket, production untouched, staging back in simulation afterwards even after a failure.

| Step | Checks | Most flight requests |
|---|---|---|
| 1. Made-up replies | Schedule, stopping and going on, gate, brake, every fallback | 0 |
| 2. One real build | Published, under 60 minutes, no hotel price stored | 400 |
| 3. 12 real eligible searches, bank against V55 | Banked trips pass live; time; counts arrive in CloudWatch | 500 |
| 4. Second real build next day | Old bank stays until the new one is current | 400 |
| **Total** | | **1,300 = US$2.60**, and at most 1,500 hotel requests |

**Pass:** all fallbacks answer with V55, no failed search, both banks published, at least 75% of the banked trips checked pass. This checks that the
system works; it is too small to judge recommendations.

## Rollout

Steps are counted in searches, not days. A very small share takes very long to say anything.

| Step | Share | Until |
|---|---|---|
| 0. Compare only | 0% | 3 daily banks published in a row, counts arrive |
| 1. First visitors | 10% | 10 banked searches or 7 days, no rollback condition met |
| 2. Fair comparison | 50% | 85 searches in each group, or 4 weeks |
| 3. All eligible | 100% | Only if step 2 passes |

**Why 85 a group:** to see a difference of 0.3 trips a page four times out of five takes about 45 searches a group with the spread of the live
tests, and about 85 if real searches vary a third more, which is likely.

**Rule for step 3, fixed now:** multi-country trips per page at least 1.5 times the comparison group, trips per page not lower, empty pages not
more, at least 75% of banked trips passing, middle time not slower. The original rule (+20% and twice) is reported beside it. Couples and lower
budgets stay on V55 until they have their own test.

## Monitoring

One line per search of either group, with counts only: group, trips, multi-country trips, checks, passes, time, budget band. No visitor,
destination, date or exact budget.

| Alarm, over a day | Live tests | Action |
|---|---|---|
| Fewer than half of the banked trips pass (10 or more checked) | 89% passed | **Automatic brake** |
| 2 or more empty pages and over 10% | 0 of 50 | **Automatic brake** |
| Slowest tenth over 22 s (5 or more searches) | 14.4 s | **Automatic brake** |
| No new bank in a day | | E-mail; V55 takes over at 36 hours |

**Roll back by hand if:** a wrong or expired price is shown, a banked trip cannot be booked at the price shown, flight spending passes US$2.50 in a
day, or multi-country trips per page fall below the comparison group after 30 searches in each.

**With few searches the alarms may see too little in a day.** Read the counts by hand every day in step 1 and twice a week in step 2.

## Rollback

| Way | How | Takes effect |
|---|---|---|
| **Brake** | Call the builder with `{"globevoyJob":"trip-bank-brake","on":true}` | Within a minute, no release |
| **Share to zero** | `FARE_MAP_TRIP_BANK_PERCENT=0` | When Lambda has taken the setting |
| **Switch off** | Remove `FARE_MAP_TRIP_BANK` | Same; the bank is not even read |
| **Previous package** | Saved backend package, as in `PRODUCTION.md` | A normal release |

Only a named person can release the brake: `{"globevoyJob":"trip-bank-brake","on":false,"by":"<name>"}`. An alarm can only stop.

## Offline tests

| Group | Result |
|---|---|
| Repository, providers, accounts, release, web, syntax | 46 commands, all passed |
| Backend | 127 commands, 1,041 tests, all passed |
| Frontend, performance | 17 commands, 149 tests, all passed |
| Browser: sign-in, saving, booking, White Label, consent, prices | All passed after `npm run build:web` |
| Demo site (3 files, 8 tests) | **Not run**: they need the local Docker demo. They stop the same way on `main` |

No failure comes from this branch. One existing test keeps an exact list of files that may read the stored hotel price summaries; the bank builder
was added to that list, with a new check that it only reads. No frontend or website file changed.

**Replay of 36 recorded Toronto searches (simulation):**

| Setting | Compared with | Same pages |
|---|---|---|
| Everything off | `main` | 36 of 36 |
| On, but the bank fails | `main` | 36 of 36 |
| On for everyone, as tested | commit `16b667f` | 36 of 36 |
| On with the default limits: one adult, C$2,500 or more | the tested bank | 12 of 12 |
| Same, couples and lower budgets | `main` | 24 of 24 |

## Remaining risks

1. **The benefit may be smaller than measured.** Only 16 pairs tested exactly what is proposed, the group was chosen afterwards, and prices were
   those of one December week.
2. **The calendar ages out.** Without a refresh there is no bank after about 8 January, and searches return to V55.
3. **Hotel billing is unknown** until Nuitee answers.
4. **Nothing new has run in AWS:** access rights, alarms calling the brake, the schedule, and the counts line in Lambda's log format.
5. **Builder capacity.** The template reserves two runs. An account with a very small Lambda limit refuses that; check it first.
6. **Only Toronto.** Every other origin stays on V55.
7. **Current AWS settings were not read**: the sign-in had expired. Catalogue setting, memory, limits and free capacity must be checked first.

## Order of approvals

1. Staging validation, at most US$2.60.
2. Ignav limits and a calendar refresh.
3. Merge with everything off, then the AWS resources with the schedule disabled.
4. Schedule on, step 0.
5. Step 1, then each larger share on its own.
