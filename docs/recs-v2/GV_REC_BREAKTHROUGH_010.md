# GV-REC-BREAKTHROUGH-010: check trips before the customer asks

22 December 2026. Branch `claude/rec-breakthrough-010`, built on 009. Everything new is **off by default**. Nothing was pushed, merged or
deployed. Production and staging were not touched.

## In simple English

GlobeVoy guesses trips from old saved prices and finds out whether they are real **while the customer waits**. More than half of the guesses
fail. We kept improving the guessing. The better idea is to stop guessing: check trips quietly **beforehand**, keep the ones that pass, and
start every search from them. I call it the **trip bank**. The final live check before a trip is shown stays exactly as it is.

A working prototype exists. In a simulation built from our own recorded supplier prices, 72 searches gave:

| 72 searches (36 requests, 2 sets of visitors) | V55 today | V55 + trip bank |
|---|---|---|
| Trips shown | 105 | **151** |
| Pages with three trips | 11 | **28** |
| Empty pages | 10 | **2** |
| Trips with more than one country | 24 | **62** |
| Different cities | 40 | **53** |
| Live checks that passed | 105 of 244 | **152 of 219** |
| First Explore click worked | 16 of 62 | **43 of 70** |
| Typical search time | 16.4 and 15.7 s | **14.3 and 14.1 s** |
| Supplier requests | 1,087 | 1,216 (12% more) |
| Pages where a city appears twice | 2 | 12 (worse) |

36 pages got more trips and 5 got fewer. 28 got more multi-country trips and 2 got fewer. The Explore line also includes the new Explore
order from 009.

**This is a simulation, not live proof.** The bank and the test use the same model of prices, which favours the bank. The live test that
would settle it is prepared below and needs approval.

## 1. Why GlobeVoy struggles

1. **It plans with prices that are too low.** A saved fare for the exact day is 1.30 times too low in the middle, and 1.60 when the day is
   estimated. A multi-city trip adds three or four such fares, so the error builds up.
2. **It learns the truth too late.** A search has about 16 seconds and 20 supplier requests: three to five trips can be checked. V55 passed
   105 of 244 checks in this simulation, and about 60% live.
3. **It forgets what it learned.** A trip that passed for one customer passes again 15 to 21 hours later 32 times out of 33. We threw that
   knowledge away after every search.
4. **The catalogue built for this was never connected.** Production reads a temporary folder that AWS empties after three days, nobody
   scheduled the builder, and when the folder is empty the search silently carries on without it. It would not have helped anyway: it held
   unchecked trips made from the same low fares, and most broke the website's own comfort rules.
5. **Some requests cannot be met by anybody.** With realistic prices from Toronto there is almost no comfortable multi-city trip for C$1,500, and only
   4 to 12 a month at C$2,000 for one traveller (none for two). At C$3,000 for one there are 200 to 750 a month. No algorithm changes that.
6. **We only add up one-way tickets.** Nobody has measured whether one multi-city ticket is cheaper. See idea 3.

So yes, the architecture was limiting us: not the algorithm that ranks trips, but the moment at which trips are checked.

## 2. Ideas, ranked by likely effect

| # | Idea | Status | Why |
|---|---|---|---|
| 1 | **Trip bank:** check trips beforehand, spend each request where it teaches most, reuse every flight in several trips | Prototype works | Table above |
| 2 | **Wider price calendar:** Ignav Calendar for more cities, above all flights *between* cities outside Europe | Needs approval (paid) | Calendar prices are 1.05 times too low, not 1.30. Today it knows 108 cities from Toronto but only 62 city pairs, mostly European |
| 3 | **One ticket for the whole trip:** Ignav prices up to four flights in one request | Test prepared | Could replace three requests with one, and may be cheaper. Unknown until measured |
| 4 | **Learn from every search:** put each trip that passes a customer's live check into the bank | Next step, small | Free: the check is already paid for |
| 5 | **Tell the customer the truth about budget:** "For C$2,000 we found one-city trips; multi-country usually starts near C$2,500" | Product decision | Fixes what no algorithm can |
| 6 | **Hub and hidden-gem strategy:** cheap hub first, short hop to a lesser-known city | Inside the bank | Every flight to a hub is reused by many trips: the full bank paid for 373 flight prices and reused them 723 times |
| 7 | **Machine learning:** predict which trips pass, then which ones people click | Later | There are too few searches and booking clicks so far. A bank also produces the training data |

**Tried and not recommended**

- **Calendar prices on their own, without a bank:** 55 trips against 56, multi-country 8 against 13. Better prices without more time to check
  do not help. The calendar is worth paying for only as food for the bank.
- **AI agents that plan trips:** in published tests a language model alone produced a valid plan 0.6% of the time, against about 97% when a
  solver did the planning ([paper](https://arxiv.org/html/2402.01622v4)). Use AI to understand wishes and to describe trips, never to choose
  flights or prices.

## 3. How the prototype works

1. **List.** Every comfortable two- and three-city trip for a month, on calendar prices, or on saved fares raised by their measured error.
2. **Choose.** For each need (month, budget, travellers) take the trip with the best mix of chance to fit, more than one country, appeal, new
   cities and new parts of the world, per request spent.
3. **Check.** Flights first; stop as soon as the trip cannot fit. Then hotels from the real landing day. Then the comfort rules again.
4. **Keep** the route, dates, flight prices and the budgets it fitted. **No hotel price, name or rate is kept.** Trips expire after 36 hours.
5. **Search.** Matching trips are checked live first, and their hotels are asked together with their flights, because the landing day is
   known. V55 fills every remaining place. With no match, the V55 answer is returned unchanged.

| Bank for Toronto, January to March | 100 requests | 200 | 400 (used 373) |
|---|---|---|---|
| Different trips | 11 | 27 | 64 |
| Cities / countries | 14 / 11 | 34 / 23 | 63 / 37 |
| Trips shown in 36 searches (V55: 56) | not run | 68 | 77 |
| Multi-country shown (V55: 13) | not run | 28 | 37 |

The 100 column was built before the region balance below was added. The two bank rows at the bottom were measured before the last page-order fix;
with it the full bank shows 77 trips, 32 of them multi-country.

**By budget** (both sets of visitors):

| Budget | Trips, V55 | Trips, bank | Multi-country, V55 | Multi-country, bank |
|---|---|---|---|---|
| C$1,500 | 16 | 18 | 0 | 0 |
| C$2,000 | 20 | 22 | 0 | 0 |
| C$2,500 | 16 | 22 | 3 | 4 |
| C$3,000 | 24 | 31 | 6 | 10 |
| C$4,000 | 17 | 26 | 7 | 22 |
| C$5,000 | 12 | 32 | 8 | 26 |

**Corrected on the way:** old catalogue trips broke the comfort rules; hotels were priced from the departure day; the first bank was three
quarters Europe only (now 34 of 64, with Africa, Asia and Latin America in the rest); one page could offer the same city twice.

**Questionnaire.** The bank already orders trips by enjoyed themes (`interests=beach,food`). The website keeps those answers in the
browser tab and does not send them, so this has no effect until the page passes them on.

## 4. What our existing resources can do

| Resource | Verdict |
|---|---|
| Ignav one-way and Calendar | Enough for the bank. Its [terms](https://ignav.com/terms) allow keeping prices |
| Nuitée | Enough for hotels. We may not keep its rates; the bank keeps only "this trip fitted C$3,000". **Ask Nuitée to confirm that in writing** |
| Travelpayouts saved fares | Useful to find places, not to promise prices |
| EC2 collector | Right place to run the builder. It is small, but the work is mostly waiting for replies |
| Existing catalogue code | Reused: storage, versions, expiry, loading |
| Duffel | Leave as it is. Free up to 1,500 searches per booking, then US$0.005 each ([source](https://help.duffel.com/hc/en-gb/articles/4412912264466-What-is-Excess-Search)); we have far too few bookings for that ratio |
| AeroDataBox | Not needed for this |

## 5. What to buy

**Nothing new.** A higher Ignav limit is the only spending I would support, and only after the live test.

| Offer | Decision | Reason |
|---|---|---|
| Aviasales live search | No | Requires 50,000 monthly users, and only searches started by a user ([rules](https://support.travelpayouts.com/hc/en-us/articles/30565016140434-Aviasales-Flight-Search-API-real-time-and-multi-city-search)) |
| Skyscanner | No | About 100,000 monthly users expected ([source](https://ignav.com/docs/skyscanner-api-access)) |
| Kiwi Tequila / Nomad | Ask, do not wait | Orders cities by itself, but is for approved partners only ([source](https://www.vervotech.com/hub/integrations/tequila-api/)) |
| Amadeus self-service | No | Closed in July 2026 ([source](https://www.phocuswire.com/amadeus-shut-down-self-service-apis-portal-developers)) |
| Travel MCP servers (Kiwi, Ignav, Nuitée) | No | The same prices through a chat tool; slower and harder to control than the direct connection |
| SerpAPI | No | Paid trial already done |

## 6. Costs per month

Ignav costs US$2 per 1,000 requests ([price list](https://ignav.com/pricing)). Customer searches use 9.8 flight requests each (175 live test searches).

| Item | Requests a month | US$ |
|---|---|---|
| Customer searches today (estimate) | not published here | not published here |
| Bank, half size, every day | 6,000 | 12 |
| Bank, full size, every day | 11,200 | 22 |
| Calendar, today's size, weekly | 2,100 | 4 |
| Calendar, wider, weekly | 5,500 | 11 |

- **Recommended start:** half-size bank and today's calendar, about **US$16 a month more**. With the customer searches this
  is **above the present limit of 10,000 requests**, so the limit must be raised first.
- **Hotels:** Nuitée is free on the assumption of about one booking per 5,000 searches ([source](https://docs.nuitee.com/reference/api-pricing-usage-costs)).
  A bank adds 6,000 to 11,000 hotel requests a month. Ask Nuitée before scheduling it.
- **AWS:** a few small files and a job on the existing machine; I expect cents, not measured.

## 7. Limits

- **Toronto only.** No other city has a dated calendar. Most searches start there.
- **C$2,000 and below gain little.** That is the reason for idea 5.
- **Exact dates and children** use the normal search.
- **Slow hotels remain.** 22 of 126 banked checks failed because a hotel reply took over 12 seconds; without those, 100 of 104 passed. The simulation cannot show what the
  six-second hotel limit does about that.
- **A city can appear twice on one page** (12 of 53 pages with two or more trips). It was 24 before the page-order fix.
- **Popular bank trips repeat** between customers. Each visitor gets a different order, but the bank is 64 trips.
- **Explore:** with the new order it offers fewer ideas (378 against about 480 per 36 searches).

**A mistake to report.** While trying the builder in practice mode, 40 requests left this computer for Ignav with a fake key. All were
refused (401). No real key or customer data was in them. Practice mode now closes the network, and a test checks it.

## 8. Live tests, prepared and not run

| Test | Question | Most it can cost |
|---|---|---|
| **A. Ticket shape** (`ops/trip-bank/ticket-shape-test.cjs`) | Is one multi-city ticket cheaper than three one-way tickets? 24 trips, both ways, same moment | 96 requests, US$0.19 |
| **B. Real trip bank** (`ops/trip-bank/build.cjs`), then 25 searches on V55 and the same 25 with the bank, 15 to 24 hours later | Does the gain exist with real prices? | 400 flight and 600 hotel requests, then 1,000 requests: at most US$2.80 |

Spent so far: about US$2.90 of the US$10 limit. Test B needs what 009 needed: an isolated staging version, a temporary read permission for the
two keys, an end time, and staging returned to normal afterwards. Test A needs the Ignav key, which I do not have.

**Decide before looking:** go on if the bank shows at least 20% more trips *and* twice the multi-country trips, with no more empty pages. If fewer
than 75% of banked trips pass, stop and find out why.

## 9. Roadmap

1. **Now:** review `release/rec-explore-hotel-limit` (six-second hotel limit and Explore order, both off).
2. **After approval:** tests A and B.
3. **If B passes (about a week of work):** builder on the collector, daily, half size; a permanent storage folder with its own read permission
   and an **alarm when it is empty or old**, so it cannot fail silently again; written answer from Nuitée; Ignav limit raised.
4. **Then:** bank on for team members only, then a share of Toronto visitors, compared with V55. One setting switches it off.
5. **Later:** learn from every search, wider calendar, Vancouver and Montreal, questionnaire answers sent to the search, whole-trip tickets if A says
   so, machine learning when there is enough data.

## Evidence and checks

- **Simulation:** 36 Toronto requests (January to March 2027, C$1,500 to C$5,000, one or two adults), production V55 settings, learned hotel prices
  and recorded fare map. Flights use exact live prices where we have them, otherwise calendar or saved prices times the measured error. Every
  version sees the same prices and recorded reply times. The bank sees prices from 20 hours earlier, moved by the drift we measured.
- **Code:** `backend/services/domain/trip-bank/`, small additions in the opportunity files, `generated-tour.js` and `nuitee-live-stays.js`.
  Settings: `FARE_MAP_TRIP_BANK`, `FARE_MAP_TRIP_BANK_BUCKET`.
- **Tests:** repo, backend, providers, account, performance, syntax, release, frontend and web all pass. The browser group was not run; three of its
  account tests already failed before this work.
- **Research behind the design:** trip design as an optimisation problem ([1](https://optimization-online.org/?p=16550),
  [2](https://pure.bit.edu.cn/en/publications/travel-itinerary-problem/)), what to refresh with a limited budget
  ([PNAS 2018](https://www.erichorvitz.com/Crawl_1801519115.full.pdf)), recommending to people we know little about
  ([Booking.com](https://arxiv.org/pdf/1607.07904)).

## Live test, 23 December 2026

These are live supplier prices. Everything above this section about the trip bank is simulation.

**Result: the bank did not meet the "go on" rule fixed beforehand.** The trips it stored did hold up.

| 21 paired Toronto searches | V55 | With the bank | Rule | Met |
|---|---|---|---|---|
| Trips shown | 50 | 57 (+14%) | +20% | No |
| Multi-country trips | 16 | 22 (+38%) | 2 times | No |
| Empty pages | 1 | 0 | no more | Yes |
| Banked trips that passed the live check | - | 49 of 53 (92%) | 75% | Yes |
| Full pages | 12 | 16 | | |
| Multi-city trips | 20 | 50 | | |
| All live checks passed | 50 of 73 | 57 of 63 | | |
| Median search time | 14.5 s | 10.2 s | | |
| Live flight price against the plan (median) | 1.38 | 1.00 | | |
| Different trips shown | 22 | 21 | | |
| Trips with Portugal | 4 | 30 | | |
| Explore clicks priced live within budget | 7 of 21 | 11 of 21 | | |
| Explore ideas per page | 18.0 | 23.7 | | |

Every trip shown in both versions had live flight and live hotel prices.

- **Stopped early.** Nuitée answered 429 (code 4290) twice, on the Explore click of pair 21 in the bank version. The runner stopped itself.
  Pairs 22 to 25 (C$4,500 and C$5,000) were not run and were not retried. All featured trips of pair 21 had finished.
- **Requests:** 740 (475 flight, 265 hotel), about US$0.95 for flights. With the bank, the whole test cost about US$1.64.
- **Changed before the first search:** Explore got its own 8 requests; the saved fares were refreshed for January as well (see below).

**Why few multi-country trips.** Of the 61 stored combinations 54 cross a border, but the page sorted its list again by estimated prices, so
cheap one-country trips such as Fort Lauderdale and Boston went first. Corrected on this branch: the first round now follows the bank's own
order. Offline, on the same 25 requests, multi-country trips went from 23 to 34 with 63 and 62 trips shown. Not tested live.
At C$2,000 to C$2,200, and for two adults up to C$3,000, the bank held no multi-country trip at all.

**Why so much Portugal.** 31 of the 61 stored combinations include it. The optional limit per city (`maxPerCity`) is for the next bank.

### Correction to the simulation above

The saved fares used in the simulation had no January date prices, because the refresh covered February to April only. V55 depends on them.
Without January (48 searches): 68 trips against 89 (+31%), and 11 multi-country trips against 34. Use these instead of 105 against 151.
The live result was smaller again.

## Live retest, 24 December 2026

Live supplier prices, 25 complete pairs, the bank 18.9 hours old, no refusal. Plan and rule fixed the day before in `ops/trip-bank/README.md`.

**Result: better than the first test, and still short of the rule on two points.**

| 25 paired Toronto searches | V55 | With the bank | Rule | Met |
|---|---|---|---|---|
| Trips shown | 58 | 68 (+17%) | +20% (70 trips) | No |
| Multi-country trips | 27 | 48 (1.8 times) | 2 times (54) | No |
| Empty pages | 0 | 0 | no more | Yes |
| Banked trips that passed the live check | - | 58 of 64 (91%) | 75% | Yes |
| Full pages | 12 | 18 | | |
| Multi-city trips | 27 | 59 | | |
| Different trips shown | 26 | 34 | | |
| Cities, countries | 33, 20 | 40, 25 | | |
| Trips with Portugal | 11 | 12 | | |
| All live checks passed | 58 of 89 | 68 of 75 | | |
| Median search time | 15.3 s | 11.9 s | | |
| Live flight price against the plan (median) | 1.41 | 1.01 | | |
| Explore clicks priced live within budget | 5 of 25 | 17 of 25 | | |
| Explore ideas per page | 19.4 | 25.2 | | |

Every trip shown in both versions had live flight and live hotel prices.

- **By pair:** more multi-country trips on 15 pages, fewer on 2, the same on 8. More trips on 10 pages, fewer on 3, the same on 12.
- **The first 21 pairs**, as in the first test: 48 to 56 trips, 18 to 38 multi-country. Pairs 22 to 25: 10 to 12 trips, 9 to 10 multi-country.
- **Requests:** 921 (603 flight, about US$1.21, and 318 hotel). With the bank (400 flight, 241 hotel), about US$2.01.
- **Hotel requests** stayed at 33 or fewer a minute, counted by the minute a search started. One got no answer.

**What kept it below the rule.** Seven bank pages showed two trips. On each, one of the first three trips failed its check, and the page had
taken 11.7 to 14.8 seconds by then, mostly waiting for hotels, so no replacement was checked. The six-second hotel limit
(`NUITEE_SEARCH_SECONDS`, off by default) aims at this wait. It has not been tested together with the bank.

**Still weak:** two adults (the bank held 0 to 4 trips a month for each budget), C$2,000 to C$2,200, and Boston, which was in 14 of 68 trips.

## Third live test, 24 December 2026: bank with the six-second hotel limit

Live supplier prices, 25 new searches (`ops/trip-bank/live-searches-2.csv`), 25 complete pairs, same bank as the retest. Rule fixed beforehand.

**Result: the rule was not met.** The gain is real and repeats, and it is smaller than the rule asks for.

| 25 paired Toronto searches | V55 | Bank + six seconds | Rule | Met |
|---|---|---|---|---|
| Trips shown | 62 | 70 (+13%) | +20% (75 trips) | No |
| Multi-country trips | 27 | 43 (1.6 times) | 2 times (54) | No |
| Empty pages | 0 | 0 | no more | Yes |
| Banked trips that passed the live check | - | 53 of 61 (87%) | 75% | Yes |
| Full pages | 13 | 20 | | |
| Different trips shown | 21 | 31 | | |
| Cities, countries | 30, 21 | 38, 23 | | |
| All live checks passed | 62 of 93 | 70 of 81 | | |
| Median search time | 14.1 s | 8.9 s | | |
| Slowest tenth of hotel replies, from | 9.6 s | 6.4 s | | |
| Explore clicks priced live within budget | 11 of 25 | 18 of 25 | | |
| Explore ideas per page | 19.6 | 24.3 | | |

**Both tests of this bank together (50 pairs):** trips 120 to 138 (+15%), multi-country 54 to 91 (1.7 times), full pages 25 to 38, Explore clicks
priced live 16 to 35.

- **The trips target was close to the ceiling here.** A page shows three trips at most, so 25 pages hold 75. V55 showed 62, and 62 plus 20% is 75:
  every page would have had to be full. That is a remark about the rule, not a reason to count this as a pass.
- **One-country banked trips push out better ones.** All banked trips go before V55's own, also when they stay in one country and V55 has a
  multi-country trip ready. In the 50 pairs, 17 one-country banked trips were shown on pages where V55 had a multi-country trip.
- **Two adults gain nothing in variety.** One adult: 45 to 84 multi-country trips (40 pages). Two adults: 9 to 7 (10 pages).
- **Hotel wait:** short pages fell from 7 to 5 against the retest, on other searches. Two of the five had a trip without live hotel prices.
- The split by adults and the one-country finding were looked for after the results were known. They are leads to test, not proof.

**Requests:** 965, and 17 in a first start that stopped because the temporary permission had not reached every server. 633 flight requests in
all, about US$1.27. All live testing together: about US$7.82 of US$10, if hotel searches are free.

### Two corrections to this section, after a recount on 24 December

- Money: the exact sum is US$7.81 (3,907 flight requests). 7.82 came from adding rounded parts.
- One-country banked trips: 17 were on pages where V55 had a multi-country trip; 13 of them, one for one, took the place of one.

Full detail: [GV_TRIP_BANK_LIVE_TESTS.md](GV_TRIP_BANK_LIVE_TESTS.md).
