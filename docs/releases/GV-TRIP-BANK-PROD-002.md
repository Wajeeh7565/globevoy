# GV-TRIP-BANK-PROD-002: the 61-city trip bank for every customer

25 December 2026. Branch `release/trip-bank-prod-002`, on top of `548842c` (PROD-001) and `main` at `3bff9f3`. **Live since that day.** The text from
"Answer" on is the release plan as it was approved. Without the switch the website is V55 exactly as before.

## Live since 25 December 2026, 14:18 UTC: on for every customer

Everything else in this guide was written before the release and is simulated unless it says otherwise. These are the live results.

- **Released:** the website's code is `506fbac` (package `ca563e29...`), first with the switch off, then `FARE_MAP_TRIP_BANK=on` for everybody. No other
  setting changed. The checker runs every 4 hours.
- **The checking cycle:** 16 trips checked, **15 passed (94%)**; one failed a comfort rule. 38 flight and 24 hotel requests, no refusal, no error. 18 cities
  in 11 countries, 9 multi-city, 8 multi-country, 3 for couples. All 39 stored flights carry their own price check; nothing outlives 36 hours.
- **Six searches with free dates** (Toronto for one at three budgets, Toronto for two at two budgets, Vancouver): 16 trips, all priced live and inside the
  protected budget, 7 of them multi-country. Four pages had three trips, two had two.
- **Fixed dates go to V55,** as planned. The first pair of dates found nothing; the version before this release finds nothing for them either. A second
  pair found a trip.
- **Explore:** 4 of 6 live checks gave a price. One failed on the flight times and one on the budget.
- **Too few searches to prove an improvement over V55.** They show that the release works.
- **The sample is small.** Step 5 below asked for 20 checked trips after a day; the owner replaced that with one cycle, and it checked 16.
- **Vancouver** started with an empty memory: 25.6 s, above the 25 s of the table below. The version before this release needed 24.3 s for the same
  search and found one trip. Asked again, the live version gave three trips in 3.1 s from what the first search had checked. One comparison, not proof.

**Seen on the first day:** the checker prepares trips from Toronto; other departures start empty and learn from their own searches. The `empty-pages` alarm counts fixed-date searches, so a
few of them on a quiet day can set it off. It did, during these tests.

## Answer

**CONDITIONAL GO.** The code is complete and tested offline, and it costs less than the target. It has never run live, so it goes live in two moves:
first with the switch off, then for everybody at once after one day of real results from the background checker.

**The conditions:**

1. **The owner's approval** of the steps below.
2. **One day of the checker in production, customers untouched,** with at least 75% of its trips passing. This is the first live test of the new code.
3. **Hotel bookings.** About two a month at 810 searches keep hotel requests inside Nuitee's free amount. V55 alone needs one.

No limit has to change to start. When traffic comes near **900 searches a month**, raise the hotel limit from 6,000 to 8,000 (see below).

| Question | Answer |
|---|---|
| Extra cost a month | **About US$2 at 810 searches with today's limits**, US$6 at most. The target was US$20 to US$25 |
| Flight requests at 810 searches | 8,163 with today's hotel limit, at most 9,500. **10,000 is enough** up to about 1,000 searches; V55 alone needs more from 1,080 |
| Cheapest plan that holds | The checker looks every 4 hours and refreshes only what adds most |
| Cities of the 61 that reach a page | 58 in the simulation (V55: 42 of the same 61) |

## The owner's decision, 25 December 2026

Approved: merge, deploy with the switch off, **one complete checking cycle at once instead of 24 to 36 hours**, then on for everybody when at least
75% of its trips pass and nothing critical is seen. All limits stay as they are. Changes made for it, after the commit approved for the website's code
(`506fbac`; no file under `backend/` changed since):

- **The package must hold the schedule file production uses.** `SCHEDULE_STATS_PATH` points to `data/globevoy-derived-schedules-v2.json`, which is not in
  the repository. Step 2 below now takes it from the running package. Without it the release would have removed that file from the live site.
- **More alarms:** empty pages, bank stepped aside, supplier limits and refusals, flight requests a day, website errors and slow answers, and an optional
  AWS budget. At list price they add up to US$2.50 a month to the cost tables below; ten metrics and ten alarms an account are free.
- **The e-mail address is optional.** Without one the alarms show in CloudWatch only.
- **Two hotel worst cases, one price.** Without any booking and at the assumed US$0.00585: 5,700 requests with today's limit of 6,000 are US$33.34; 6,703
  requests with a limit of 8,000 are US$39.21. The tables below use 8,000. **The limit stays 6,000, so US$33.34 is the number that applies.**

## What customers get (simulation)

Six versions, 24 random seeds never used for tuning, 8 days each: **7,200 searches for each version, 43,200 in all**. The same customers, prices,
reply times and faults for everybody. "Usual" is the real mix of budgets and parties; 5,184 searches a version.

| Version | Trips a page | Three trips | No trip | Multi-country | Explore checks that work | Ideas | Half ready | 95 of 100 | Flights | Hotels |
|---|---|---|---|---|---|---|---|---|---|---|
| A. V55 today | 2.27 | 43% | 3% | 0.56 | 38% | 15.5 | 12.3 s | 19.2 s | 9.6 | 3.7 |
| B. First bank for everybody, new bank daily | 2.67 | 75% | 3% | 1.89 | 60% | 20.6 | 9.8 s | 15.0 s | 8.6 | 5.3 |
| C. PROD-001's daily plan (one adult, C$2,500 or more) | 2.50 | 62% | 3% | 1.26 | 53% | 18.5 | 10.2 s | 15.1 s | 9.2 | 4.4 |
| D. New search, half of the cities each day (48 hours) | 2.63 | 71% | 2% | 1.63 | 76% | 13.5 | 10.0 s | 15.0 s | 8.4 | 5.0 |
| E. New search, adaptive checker | 2.62 | 70% | 2% | 1.58 | 76% | 13.3 | 10.0 s | 15.0 s | 8.3 | 5.0 |
| **F. Final: E and customers' own checks** | **2.73** | **79%** | **2%** | **1.87** | **82%** | 16.5 | **9.8 s** | **15.0 s** | 8.4 | 5.3 |

F reaches B's quality with **75 flight requests a day in the background instead of 311**.

**How much of this needs the checker?** Less than expected. Eight of the seeds again, 1,728 searches a line:

| Checker, flight requests a day | Trips a page | Three trips | Multi-country | Explore checks that work | Cities |
|---|---|---|---|---|---|
| V55, no bank | 2.26 | 43% | 0.57 | 39% | 63 |
| 0: only customers' own checks | 2.70 | 77% | 1.20 | 72% | 71 |
| 15 | 2.72 | 79% | 1.59 | 78% | 79 |
| 28 (what 6,000 hotel requests leave at 810 searches) | 2.71 | 77% | 1.67 | 78% | 80 |
| 50 | 2.73 | 79% | 1.77 | 81% | 87 |
| **75 (chosen as the most)** | 2.73 | 80% | 1.86 | 81% | 86 |
| 110 | 2.74 | 80% | 1.92 | 81% | 86 |

Full pages come mostly from remembering what customers' searches already paid for. The checker adds multi-country trips and variety. So when the
month's requests get tight and the checker stops, most of the gain stays. This depends on customers asking for similar trips, as they did in the
simulation.

**By group** (trips a page, share of pages with three trips):

| Group | V55 | First bank for all | Final |
|---|---|---|---|
| One adult, under C$1,500 | 1.38, 21% | 1.38, 21% | **1.73, 39%** |
| One adult, C$1,500 to 2,499 | 2.42, 50% | 2.73, 76% | **2.75, 78%** |
| One adult, C$2,500 or more | 2.23, 38% | 2.82, 85% | **2.85, 86%** |
| Two adults, under C$2,500 | 2.35, 50% | 2.34, 49% | **2.72, 77%** |
| Two adults, C$2,500 or more | 2.33, 47% | 2.77, 80% | **2.82, 83%** |

**What stays impossible:** C$500 and C$750 for one adult, C$500 to C$1,000 for two. Almost every page is empty, with and without the bank: flights and a
hotel do not fit. Nothing is invented for them. Couples under C$2,500 get more trips, but almost no multi-country ones.

**Variety:** 85 cities and 47 countries in eight days (V55: 63 and 37). The ten most shown places fill 46% of the places on pages (V55: 63%).
Trips only in Europe rise from 9% to 33% of all; the first bank had 39%.

**Explore More:** 82% of price checks work, 74% or more at every place in the list, 79% for two adults. Weakest: three or four cities (58% and 55%)
and budgets under C$1,500 (67%). The list did not get shorter than today's: 16.5 ideas against 15.5. An allowance of 10, 14, 20 or 26 requests for a
click gave the same results; no click needed more than seven. It stays as it is.

### How far to trust this

| Kind | What it says |
|---|---|
| **Live, measured** (50 pairs, first bank, December) | 120 to 138 trips, 54 to 91 multi-country, 25 to 38 full pages, Explore 16 to 35 of 50 |
| **Simulation of the same 50 pairs** | V55 almost exactly right. The bank too friendly: multi-country about a third too high, Explore about 80% instead of 70% |
| **Final version** | Simulation only. Real numbers will be lower than the table; the order of the versions is more certain than their size |

The original rule of the live tests (20% more trips and twice the multi-country trips) was missed by the first bank and is not claimed here.
New goals, written down separately: three trips on two of three pages; 70% of Explore checks; no more empty pages than V55.

### Other checks (all simulated)

**The 50 recorded live searches again, final version, three seeds:** 2.78 to 2.90 trips a page (live: V55 2.40, first bank 2.76), 42 to 45 full pages of 50
(live 25 and 38), 41 to 46 of 50 Explore checks (live 16 and 35), 8.6 to 8.8 flight and 5.5 to 5.6 hotel requests a page. No page was empty.

**Bad days,** 324 searches each, three days after the fault begins:

| What goes wrong | V55, trips and empty pages | Final, trips and empty pages |
|---|---|---|
| Nothing | 2.30, 1% | 2.77, 1% |
| Live flights 20% dearer | 2.15, 1% | 2.73, 1% |
| Live hotels 25% dearer | 2.16, 1% | 2.68, 1% |
| Hotel replies twice as slow | 1.30, 17% | 1.44, 16% |
| Lost replies: 10% of flights, 15% of hotels | 1.41, 16% | 1.54, 10% |
| 15% of routes without a flight | 1.91, 3% | 2.38, 1% |
| 25% more flights land the next day | 2.25, 2% | 2.65, 2% |
| Checker stops; its trips expire after 36 hours | same as normal | 2.76, 1% |
| Checker cut short, or every second run dies | same as normal | 2.76 and 2.77, 1% |
| All saved trips damaged | same as normal | 2.79, 1% |
| The table does not answer, or the brake is on | same as normal | 2.30, 1%: **exactly V55** |
| The month's flight allowance is gone, for one day of three | 1.53, 34% | 1.83, 35% |

On that last day no version can show a trip, because no live price can be asked. It is the one fault without a fallback, today and with the bank.

**Other departure cities,** without a checker, 60 searches each. V55 beside the final version:

| From | Trips a page | Pages with three trips | Flight requests |
|---|---|---|---|
| Montreal | 1.48, 1.78 | 25%, 53% | 7.0, 5.6 |
| Vancouver | 1.52, 1.67 | 27%, 43% | 8.3, 6.6 |
| Calgary | 1.13, 1.55 | 17%, 42% | 7.4, 5.7 |

The same few searches came again and again in this test, which suits a memory. Cities with little traffic will gain less. Other origins use the same
code and were not simulated.

## How it works

1. **One shared memory of checked trips.** Every trip that passes a live flight and hotel check is remembered for 36 hours, whoever paid for the
   check: a customer's search or the background checker. It is a few rows a day in the fare-map table the website already uses.
2. **Every search runs V55 in full, as today.** At the same time it reads the memory. The best trips of both are checked live first: how likely a
   trip is to pass, how many countries and cities it has, how well it uses the budget, how often its places were shown lately, and few places in
   common with the trips already chosen.
3. **Nothing is shown without its own live flight and hotel check.** A remembered trip is only a better guess. When a check fails, the best
   remaining trip takes its place, within the same limits as today: 20 requests, 8 checks, 15 seconds.
4. **A failure is remembered too,** as the trip and a rounded budget, so the next customer's requests are not spent on it.
5. **The background checker** runs six times a day for a minute or two and checks the few trips that add most to what is there. It plans only
   through the 61 cities. It gets only what customers' searches, the price calendar and a 5% reserve leave of the month.
6. **Explore More** offers remembered trips beside V55's own ideas, takes flight prices already seen in the same search, and puts trips that are
   likely to pass first. Weak ideas are used only to fill the list.

**Who gets it:** any number of adults, any budget, every supported departure city and currency. **V55 alone answers** when the customer fixes
dates, nights, region, stops, stars or cities, travels with children or an unusual number of rooms, or when the departure city is unknown.

**The checker works for Toronto only.** From other cities the memory is filled by customers' own searches.

**Prices.** Flight prices may be kept ([Ignav's terms](https://ignav.com)); a price is only used again for the same route, date, number of travellers
and currency, and the checker buys it again after 12 hours. Hotel prices are never stored, not even as a total: only that a trip fitted a round
budget.

## Refresh plans (simulation, final code)

Nine days, four seeds, the checker alone without help from customers. "Three ready" is the share of customers who find three checked trips waiting,
averaged over all hours of the day. All prices expire 36 hours after the oldest one, and nothing resets that clock.

**Every plan with the same money,** 75 flight requests a day, about US$4.60 a month:

| Plan | Three ready | At least one | Two or more countries | Worst hour | Hours with little | Cities ready |
|---|---|---|---|---|---|---|
| **Adaptive, every 4 hours (chosen)** | **83%** | 94% | 71% | **80%** | 0% | 42 |
| Adaptive, every 8 hours | 82% | 93% | 70% | 78% | 0% | 40 |
| Adaptive, every 12 hours | 80% | 91% | 71% | 77% | 0% | 36 |
| Adaptive, once a day | 78% | 90% | 70% | 71% | 0% | 35 |
| Adaptive and rotating | 81% | 91% | 72% | 73% | 0% | 40 |
| Everything new, every day | 77% | 90% | 71% | 70% | 0% | 34 |
| Everything new, every 32 hours | 80% | 92% | 71% | 79% | 0% | 40 |
| Everything new, every 36 hours | 81% | 92% | 72% | 80% | 0% | 42 |
| Everything new, every 48 hours | 66% | 74% | 56% | **0%** | **21%** | 39 |
| Everything new, every 72 hours | 37% | 40% | 32% | 0% | 57% | 24 |
| Half of the cities each day (48 hours) | 75% | 88% | 69% | 64% | 0% | 35 |
| Half each day, by demand | 76% | 88% | 72% | 70% | 0% | 34 |
| Half each day, by region | 73% | 84% | 69% | 58% | 0% | 36 |
| Half each day, by shared routes | 73% | 84% | 69% | 57% | 0% | 38 |
| Only what soon expires | 65% | 86% | 72% | 61% | 0% | 8 |

**More money helps less and less:**

| Flight requests a day | 15 | 25 | 50 | 75 | 100 | 150 | 200 |
|---|---|---|---|---|---|---|---|
| Adaptive, three ready | 46% | 53% | 75% | 83% | 86% | 88% | 89% |
| Everything new, every day | | 54% | 71% | 77% | 82% | 86% | 88% |
| Half of the cities each day | | 55% | 69% | 75% | 79% | 82% | 84% |
| Adaptive, two adults under C$2,500 | 17% | 24% | 40% | 47% | 51% | 54% | 55% |

- **The 48-hour rotation works, but never full.** Each half is 48 hours old before its turn comes again, so for 12 hours of every 48 it is empty.
  To reach 80% it needs about 110 requests a day, the adaptive plan about 68.
- **A complete rebuild every 48 hours leaves the bank empty** for about a fifth of the time.
- **Demand-weighted turns** are a little better than simple turns; turns by region or by shared routes are a little worse.
- **Weighing the cost of each check** changed nothing, because most checks cost nearly the same.
- **Every 36 hours exactly** looks as good here, but then one late or failed run leaves nothing. With six runs a day, one failure hardly shows.
- **Couples get 30% of the checks at least.** With 20, 30, 40 and 50% (an earlier run of the same plan): three ready 82, 83, 83, 82% for all; couples with
  C$2,500 or more 64, 72, 79, 84%; one adult under C$1,500 26, 23, 21, 17%. Above the floor, the share follows what customers ask.

## Costs, limits and bookings

`node ops/trip-bank/costs.cjs` prints this for any number of searches, prices, limits or bookings.

| Kind of number | Which |
|---|---|
| **Published price** | Ignav US$2 per 1,000 requests, empty answers are billed. Nuitee free within 5,000 rate searches for each booking. AWS list prices |
| **Measured** | V55: 8.3 flight and 4.8 hotel requests a search. First bank live: 7% fewer flight and 30% more hotel requests |
| **Simulated** | Explore click: 2.8 flight and 1.7 hotel requests. Checker: 75 flight and 56 hotel requests a day, run time, table use |
| **Assumed** | 0.3 Explore clicks a search. 1,050 calendar requests a month. **US$0.00585 for each hotel request beyond the free amount** |
| **Unknown** | What Nuitee really charges beyond the free amount: it says it "may" bill and publishes no price. Real booking rate |

Up to 1,000 searches this uses today's flight limit of 10,000 and a hotel limit of 8,000. Above that the limits must grow for V55 alone too.
Retries and lost replies are inside the measured requests a search.

| Customer searches a month | 100 | 500 | 810 | 1,000 | 2,500 | 5,000 | 10,000 |
|---|---|---|---|---|---|---|---|
| 1. V55 today, US$ | 3.76 | 10.40 | 15.55 | 18.70 | 43.60 | 85.10 | 168.10 |
| 2. V55 today, flight requests | 1,880 | 5,200 | 7,773 | 9,350 | 21,800 | 42,550 | 84,050 |
|    V55 today, hotel requests | 480 | 2,400 | 3,888 | 4,800 | 12,000 | 24,000 | 48,000 |
| 3. **Extra for the trip bank, US$** (AWS at list price) | **6.04** | **5.55** | **4.98** | **1.41** | **-2.87** | **-5.73** | **-11.47** |
| 4. Extra flight requests | 2,225 | 1,992 | 1,727 | 150 | -1,452 | -2,905 | -5,810 |
|    Extra hotel requests | 1,856 | 2,432 | 2,815 | 1,988 | 3,600 | 7,200 | 14,400 |
| 5. **Everything together, US$** (AWS at list price) | **9.80** | **15.95** | **20.52** | **20.11** | **40.73** | **79.36** | **156.63** |
| 6. All flight requests | 4,105 | 7,192 | 9,500 | 9,500 | 20,348 | 39,645 | 78,240 |
| 7. Price calendar | 1,050 | 1,050 | 1,050 | 1,050 | 1,050 | 1,050 | 1,050 |
| 8. Customers' flight checks | 688 | 3,440 | 5,572 | 6,879 | 17,198 | 34,395 | 68,790 |
| 9. All hotel requests | 2,336 | 4,832 | 6,703 | 6,788 | 15,600 | 31,200 | 62,400 |
| 10. Checker, flight requests | 2,283 | 2,283 | 2,198 | 731 | 0 | 0 | 0 |
|     Checker, US$ without AWS | 4.57 | 4.57 | 4.40 | 1.46 | 0.00 | 0.00 | 0.00 |
| 11. Explore More, flight requests | 84 | 420 | 680 | 840 | 2,100 | 4,200 | 8,400 |
| 12. Lambda, US$ | 0.62 | 0.60 | 0.55 | 0.13 | -0.18 | -0.36 | -0.71 |
| 13. Table, US$ | 0.15 | 0.16 | 0.16 | 0.17 | 0.04 | 0.07 | 0.15 |
| 14. Alarms and logs, US$ | 0.81 | 0.81 | 0.81 | 0.81 | 0.00 | 0.00 | 0.00 |
| 16. Flight limit needed | 4,321 | 7,571 | 10,000 | 10,000 | 21,418 | 41,732 | 82,358 |
|     Hotel limit needed | 2,459 | 5,086 | 7,055 | 7,146 | 16,421 | 32,842 | 65,684 |
| 17. Flight requests left of 10,000 | 5,895 | 2,808 | 500 | 500 | -10,347 | -29,645 | -68,240 |
| Hotel bookings needed | 1 | 1 | 2 | 2 | 4 | 7 | 13 |
| Needed bookings per 100 searches | 1.00 | 0.20 | 0.25 | 0.20 | 0.16 | 0.14 | 0.13 |
| Worst case without a booking, US$ more | 13.67 | 28.27 | 39.21 | 39.71 | 91.26 | 182.52 | 365.04 |


The hotel cost in the last line is on top of everything, for a month without one booking.
Minus means a saving: from about 1,000 searches the checker has no requests left, and each search needs fewer flight requests than V55.

**If hotel requests were billed,** US$ a month for the whole website, at the assumed price:

| Bookings in the month | 500 searches | 810 | 1,000 | 2,500 | 5,000 | 10,000 |
|---|---|---|---|---|---|---|
| 0 | 28.27 | 39.21 | 39.71 | 91.26 | 182.52 | 365.04 |
| 1 | 0.00 | 9.96 | 10.46 | 62.01 | 153.27 | 335.79 |
| 2 | 0.00 | 0.00 | 0.00 | 32.76 | 124.02 | 306.54 |
| 3 | 0.00 | 0.00 | 0.00 | 3.51 | 94.77 | 277.29 |
| 5 | 0.00 | 0.00 | 0.00 | 0.00 | 36.27 | 218.79 |
| 10 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 72.54 |

**Flight limit.** 10,000 a month is enough up to about 1,000 searches. V55 alone passes it at about 1,080, so growing traffic needs a larger limit
with or without the bank. At 2,500 searches the least is 21,500, about US$43 a month in all.

**Hotel limit.** 6,000 is GlobeVoy's own setting. At 810 searches it leaves the checker 28 requests a day instead of 72, which costs little quality,
and the extra cost is then **US$1.93** instead of US$4.98. At about 960 searches customers alone reach it (V55 without the bank: 1,250). Raise it to
8,000 before that, about at 900 searches a month. It costs nothing while two hotel bookings a month come in.

**What each extra amount would buy** at 810 searches (AWS at list price, hotel requests free):

| Extra US$ a month | Checker requests a day | Three trips ready | Flight limit needed | Hotel limit needed |
|---|---|---|---|---|
| **2 (today's limits)** | 28 | about 55% | 8,600 | 6,000 |
| **5 (chosen as the most)** | 72 | about 82% | 10,000 | 7,100 |
| 15 | 216 | about 89% | 14,600 | 10,500 |
| 20 | 289 | hardly more | 16,900 | 12,300 |
| 25 | 361 | hardly more | 19,300 | 14,000 |
| 30 | 433 | hardly more | 21,600 | 15,700 |
| 37 | 534 | hardly more | 24,800 | 18,200 |
| 50 | 722 | hardly more | 30,800 | 22,700 |

"Three trips ready" is the checker alone. On customers' pages even 0, 28 and 75 a day differ little (first table above). **Spending US$20 to US$25 is
possible but buys nothing a customer would notice.**

**Cost of one trip shown,** flight requests, calendar and AWS, at 810 searches: V55 0.85 US cents, final version 0.80. Requests for one trip shown,
flights and hotels together: V55 5.8, final 5.0 (simulation).

## Production-ready, experimental and unverified

| Part | State |
|---|---|
| Live flight and hotel checks, 90% budget rule, 36-hour limit, spending guard, booking evidence | **Production-ready**: today's code, unchanged |
| Idea: trips checked beforehand pass more often and give more multi-country trips | **Proven live** in 50 pairs with the first bank, for its size and week; it missed its original rule |
| Shared memory, choosing between V55 and the bank, remembered failures, landing-day rule | **Tested offline only** |
| Background checker, schedule, alarms, access rights in AWS | **Tested offline only.** The AWS file passes `cfn-lint` and was never deployed |
| Corrected Explore More prices (GV-EXPLORE-PRICE-001) with the bank | **Tested offline only** |
| Daily bank file, percentages, visitor groups of PROD-001 | **Replaced.** Kept in commit `548842c` |

## Settings

| Where | Setting | Value |
|---|---|---|
| Website function | `FARE_MAP_TRIP_BANK` | Not set = off, V55 exactly as today. `on` = for everybody. The only switch |
| Checker function | all of them | Set by `ops/trip-bank/infra/template.yml`; `BuildApproved` and `ScheduleState` keep it stopped until changed |

The website's spending guard needs **no** change. The checker's own part (`trip-bank:2400` flight and `1900` hotel requests a month) belongs to its
own function and is not part of the numbers both functions must share. Account, period start, daily and monthly numbers must be the same in both.

**AWS resources, all new, all in one stack** (`ops/trip-bank/infra/template.yml`): the checker function (1,769 MB, Node 24, no public address), its
own role, a schedule every four hours, a log group, one alert topic, eight log counters, nine alarms and an optional AWS budget. No new table, no bucket, and no new right for
the website function.

| Template parameter | Value |
|---|---|
| `CodeBucket`, `CodeKey` | The ZIP of step 2 |
| `ControlTable`, `CalendarBucketName`, the two secrets | Those of the website function |
| `IgnavQuota...`, `NuiteeQuota...` | Copied from the website function, number by number |
| `DailyFlights`, `DailyStays` | 75 and 60 |
| `BuildApproved`, `ScheduleState` | `false` and `DISABLED` at first |

**Later: raising the hotel limit to 8,000,** at about 900 searches a month. The spending guard compares its numbers with a stop row in the control table. When they differ it
refuses **every** hotel request. So three things change together, at a quiet hour: `NUITEE_QUOTA_BILLING` of the website, `NuiteeQuotaBilling` of the
stack, and the stop row with the new fingerprint (`docs/releases/GV-PROVIDER-SPEND-GUARD.md`). Set `NuiteePurposeCaps` no higher than `trip-bank:1900`.
Go back the same way. `set-lambda-settings.cjs` refuses these settings on purpose, so this is a separate, approved step. Until then the checker only
works less.

## Going live, step by step

Nothing here has been done. Each block needs the owner's approval. No staging and no percentages: a dark release first, then everybody at once.

**1. Before.** Save today's state; this is the rollback package.

```powershell
node ops/release/set-lambda-settings.cjs --show
aws lambda publish-version --function-name globevoy-recommendations --region us-east-2 --description "before GV-TRIP-BANK-PROD-002" --query "[Version,CodeSha256]"
```

Download that version's ZIP to `.cache/prod-rollback/` and check its hash against `CURRENT_BASELINE.md`.

**2. Package and deploy with the switch off.** Customers see no change.

```powershell
node ops/release/package-backend.cjs --output gv-trip-bank-prod-002 --enable-production-accounts --schedule-stats <data/globevoy-derived-schedules-v2.json from the running package>
aws lambda update-function-code --function-name globevoy-recommendations --region us-east-2 --zip-file fileb://.cache/gv-trip-bank-prod-002.zip --revision-id <revision read just before>
```

Compare the new package with the running one file by file first: nothing may be missing. Wait for `LastUpdateStatus=Successful`, compare `CodeSha256`, make one search as a guest and one signed in.

**3. Create the checker, still stopped.** The same ZIP, from the release bucket.

```powershell
aws cloudformation deploy --region us-east-2 --stack-name globevoy-trip-bank --template-file ops/trip-bank/infra/template.yml --capabilities CAPABILITY_IAM --parameter-overrides file://<private parameter file>
```

Copy the guard's numbers from the website function. When the Ignav secret holds JSON, give the parameter as `<arn>:SecretString:<field>`. Confirm
the e-mail subscription.

**4. Start the checker** with `BuildApproved=true` and `ScheduleState=ENABLED`. Customers still see V55 alone. It costs about US$0.15 a day.

**5. After 24 to 36 hours look at the result.** `node ops/trip-bank/brake.cjs status` shows the first live numbers of the new code. Go on when
at least 20 trips were checked, some of them for two travellers, **75% of them passed**, and no alarm came. With fewer than 20, wait one more day. When
too few pass, stop here: nothing has changed for customers.

**6. Switch on for everybody.**

```powershell
node ops/release/set-lambda-settings.cjs --expected-code <sha256 of step 2> --set FARE_MAP_TRIP_BANK=on --apply --approved-by <name>
```

## Checks after switching on

| When | Check | Stop if |
|---|---|---|
| First 15 minutes | Three searches from Toronto: one adult C$2,500, two adults C$4,000, one adult C$1,250. One from another city. One with exact dates | A page fails, is slower than 25 s, or shows a trip without live prices |
| First 15 minutes | Open one Explore More idea and check its price; continue one trip to booking | The price or the dates change without notice |
| First hour | `brake.cjs status`: searches counted, `healthy: true` | Not healthy |
| First day | Flight requests in the guard's counter | More than 670 a day |
| Each day for a week | `brake.cjs status`; empty pages; e-mails | More than one page in five is empty, or fewer than half of the bank's trips pass |
| After 200 searches | Compare trips a page, multi-country trips and Explore success with the week before | Fewer trips or fewer multi-country trips than before |

**Customer pages to try once:** search, results, Explore More, trip page, saved trips, sign-in and sign-out, booking links to the White Label, Nuitee
and Agoda with their affiliate marks, C$ and US$, phone and computer. No website file changes in this release.

## Emergency stop and rollback

| Way | How | Works after |
|---|---|---|
| **Brake** | `node ops/trip-bank/brake.cjs on --by <name>` | A minute at most. V55 alone; the checker asks nobody |
| **Switch off** | `node ops/release/set-lambda-settings.cjs --expected-code <sha256> --unset FARE_MAP_TRIP_BANK --apply --approved-by <name>` | When Lambda has taken the setting, usually seconds |
| **Previous package** | `aws lambda update-function-code` with the ZIP saved in step 1 | A minute or two |
| **Stop the checker only** | `ScheduleState=DISABLED` in the stack | The next run does not start |

The rows of the memory can stay in the table: without the switch nobody reads them, and none is used after 36 hours. Removing the stack removes
nothing the website needs.

**It also steps back by itself:** no storage, a slow answer (1 second), damaged rows, or fewer than half of its trips passing over a day, and V55
answers alone, without a delay and without an extra request.

## What limits remain

- **The new code has never run live.** Its own numbers are simulated. The first live proof is the checker's first day.
- **The simulation is friendlier to a bank than life.** Expect fewer multi-country trips and fewer working Explore checks than in the table.
- **Very low budgets** stay without trips: C$500 and C$750 for one adult, up to C$1,000 for two.
- **Couples under C$2,500** get almost no multi-country trips.
- **Four-city trips in Explore** fail almost every second time.
- **The checker serves Toronto only.** Other cities learn from their own customers and start empty.
- **Three of the 61 cities** did not reach a page: Baku, Buenos Aires and Kathmandu. Baku reached Explore More.
- **Slow hotel replies** remain the worst ordinary fault, with and without the bank: about one page in six is empty.
- **When the month's flight limit is used up,** no trip can be shown, because no live price can be asked. The checker stops first and leaves 5% free.
- **Nuitee's charge beyond the free amount is unknown.** Ask for it in writing before traffic grows.

## Tests

| Group | Commands | Result |
|---|---|---|
| repo, providers, account, release, web, syntax | 46 | all pass |
| backend | 129 | all pass, 1,067 tests |
| frontend, performance | 17 | all pass, 149 tests |
| browser, after a website build | 7 | all pass |
| demo | 1 | `full-site-demo.test.cjs` fails, 6 tests: it needs the local Docker demo and fails the same way on `548842c` |
| AWS file | `cfn-lint` | no finding |
| Package | `package-backend.cjs` with production accounts | builds; its own checks pass; website and checker functions load from it; both stay off without their settings |

New here: `tests/backend/trip-bank-production.test.cjs`, `trip-bank-search.test.cjs`, `trip-bank-costs.test.cjs`, and a rewritten `trip-bank.test.cjs`,
because the parts of PROD-001 they tested were replaced. `hotel-price-index.test.cjs` got one more allowed reader. No other test was changed.

Reports of PROD-001, the experiments, their evidence and their rules are unchanged.
