# GV-EXPLORE-HOTELS-001: hotel checks of Explore More

30 December 2026. Branch `feature/explore-hotel-recovery`, on top of `main` at `9c3701e`. **Not deployed and never tried live.** Three settings, all off by
default. With all of them off the website sends the same requests and gives the same answers as before. The page itself is not changed.

## What went wrong

| Finding, from the recorded checks of December 2026 | Consequence |
|---|---|
| Hotels are asked only after the flights have answered. Flights take 3.5 s (median), hotels 5.9 s, one hotel answer in ten more than 9.8 s | Most Toronto checks end after 15 s, so a normal but slow hotel answer comes too late |
| A lost hotel answer was reported as "Hotel rates couldn't be confirmed" | The page showed no "try again", although a second click usually works |
| Hotels in a few cities cost far more than the model, and vary more. The website already learns this per city, but Explore ignored it when it rated a card | With 1.2 to 2.2 times the planned hotels left after the live flights, 79% of the trips to those cities passed, against 99% elsewhere |
| A trip that failed on the budget threw its verified prices away | Clicking the same card again paid for the same answer again |

## What each setting does

| Setting | What it does |
|---|---|
| `EXPLORE_HOTEL_RECOVERY=on` | Asks hotels together with the flights. Asks a lost hotel answer once more. Lets an answer that is on its way finish up to 6 s after the time limit. Names a passing fault as one, so the page's own "try again" appears. Keeps the verified price of a trip that is over budget |
| `EXPLORE_HOTEL_MARGIN=on` | Rates cards with a learned hotel price level of 1.5 or more carefully, and raises their price estimate. Only the choice, order and estimate of Explore cards change |
| `EXPLORE_HOTEL_ALTERNATIVES=on` | If a trip is just over budget with every price verified: one request for 20 other hotels for its dearest stay. Only hotels rated 7 or higher, and of the customer's wanted stars and score when given. **Its benefit is an assumption until a live test** |

## The rules for a second request

- At most two requests for one stay in one check, early ones included, and only for the stay that failed.
- **Asked again:** no answer in time, a lost connection, a supplier fault (5xx), an unreadable reply.
- **Never asked again:** no room, no offer, over budget, too many requests, a refused key, an invalid request, any refusal by our own quota.
- Only with at least 1.5 s left in the check and room in its request limit (20). Every request passes the same quota counters and brakes as before.
- A check may last 6 s longer: 21 s where the limit is 15 s (Toronto, C$1,000 to C$4,000), 31 s where it is 25 s. The page waits 88 s.

## What another hotel must keep

Checked on 30 December 2026. Three gaps were found in the third setting and closed, each with a test that failed first.

| What the customer chose | Kept by another hotel |
|---|---|
| City, dates, nights, number of travellers and rooms | Yes, it is the same question to the supplier |
| Budget, currency, all fees known | Yes, the same checks as for the first hotel |
| No hostel | Yes. **Gap closed:** one traveller alone could be moved from a hotel to a hostel |
| Minimum stars and minimum review score | Yes. **Gaps closed:** the minimum did not reach the Explore check, and the other stays of the trip were not held to it |
| Rating | At least 7, also when the customer set no minimum |

The website offers no choice of stars or score today; the two fields exist in the interface only. **Not promised,** because no customer can choose it and the page
shows the terms: the other hotel may be non-refundable or without breakfast where the first was not. The first search of a trip is unchanged. The signed Explore card
does not carry a cabin, a wish for few stops or a number of destinations; this was so before.

## Over budget with verified prices

The answer stays a refusal (`409`, `reason: "budget"`) without a trip and without booking evidence. It also carries `verified`: `affordable: false`,
flights, hotels, total, limit, amount over, and how long the prices are valid (30 minutes at most). It is only given when every flight and every stay is
live, dated, in the customer's currency and complete with fees. The same signed card gets the same answer while it is valid, without a new request.
This is kept in the memory of one server copy and never used for another search: `docs/recs-v2/GV_REC_V2_STRATEGY.md` rules out a store of hotel prices. The
log gets a range such as `5-15%`, never a price. The page ignores the new field today.

## Results: SIMULATED

Real product code, invented supplier answers with the recorded reply times and failure rates (`ops/trip-bank/benchmark`). Five sets of customers.

**The same cards, same moment, same supplier answers, clicked in both versions:**

| | Today | Recovery | Recovery + other hotels |
|---|---|---|---|
| Cards that end with a verified, affordable trip | 70% | 71.8% | 72.9% |
| Hotel part answered, of the checks that reached it | 90% | 92.5% | 92.6% |
| Wait, median / nine in ten below | 8.4 s / 13.3 s | 6.9 s / 11.0 s | 6.9 s / 11.5 s |
| Hotel requests per card | 1.39 | 1.79 | 1.84 |
| Flight requests per card | 2.61 | 2.61 | 2.61 |
| Cards that worked before and fail now | | 0 | 0 |

**The whole page, where the careful rating also changes which cards are offered:**

| | Today | Recovery | + careful rating | + other hotels |
|---|---|---|---|---|
| Cards that end with a verified, affordable trip | 70.3% | 72.7% | **75.5%** | 76.6% |
| Cards that fail on the budget | 11.0% | 11.4% | 9.3% | 8.2% |
| Cards on a page / cities | 14.7 / 16.7 | 14.4 / 16.4 | 14.6 / 16.6 | 14.6 / 16.6 |

Recovery with the careful rating was better in all five sets (3 to 7 points). Recovery alone is worth about 2 points; its clearest gain is the shorter wait. Most of the hotel failures that are left are real: the supplier has no room, and those are not asked again.

A second calculation used only recorded reply times: hotels answered in time in 92.4% of the Toronto checks with today's order and 99.6% with the new one.
It assumes that a repeated request takes as long as any other.

**Requests and money.** About 0.4 more hotel requests per opened card, no more flight requests. For 500 opened cards a month that is about 200 hotel requests, 3.3% of
GlobeVoy's own monthly limit of 6,000. Nuitee publishes no price per request; with the assumption of `ops/trip-bank/costs.cjs` it would be US$1.17. No AWS resource is added.

### A whole simulated month

The table above opens cards in a small, controlled set of searches. In whole months of 810 visitors with the first two settings on, the share of opened cards that work rises less: from 59.5% to
63.0% (three sets of visitors, about 3,700 cards), from 63.9% to 66.6% when full hotels stay full, and from 65.6% to 67.5% with recorded real prices (one set, within the uncertainty). The usual wait
falls by about 2 seconds in the first two and by 1.5 seconds in the last. Recommended trips, cities, empty pages and flight requests stay the same; hotel requests change by less than 1%.

## Limits of these numbers

- A simulation shows that the code works and compares versions. It does not prove what customers will see.
- The price spread of the expensive cities was set by hand and is milder than the recorded pattern.
- Repeating a run on a busy computer moved about 2 cards in 700.
- What other hotels cost was never recorded. The result of that setting rests on an invented spread. With a less friendly one it gave 72.6% instead of 72.9%.
- Nuitee documents `offset` for the hotels of a request, not which hotels come next. That needs a small live test.
- The website offers no choice of hotel class today. When a trip is over budget, today's search already accepts the cheapest confirmed hotel of any rating; this is unchanged.

## Files

`backend/services/domain/discovery/hotel-recovery.js` holds every rule. Small hooks: `discovery/selective.js`, `live-fares/nuitee-live-stays.js`,
`tours/generated-tour.js`, `trip-bank/compete.js`, `trip-bank/search.js`. The benchmark learned repeated requests, cities without rooms, expensive cities and other
hotels. Tests: `tests/backend/explore-hotel-recovery.test.cjs`, `tests/backend/explore-hotel-recovery-search.test.cjs`,
`tests/release/gv-prod-018/hotel-recovery.test.cjs`.

**The 200-city work.** The consolidated 200-city version replaces the whole trip bank folder, so these settings do not reach it by themselves. A combined version
is prepared on its own branch, `feature/trip-bank-200-explore-recovery`.

## If it goes live

1. Deploy with all settings off. 2. `EXPLORE_HOTEL_RECOVERY` and `EXPLORE_HOTEL_MARGIN` on, after the owner's approval. 3. Watch the Explore log for `timeout`,
`hotel`, `budget` and the hotel counter. **To go back, remove the setting;** nothing is stored. `EXPLORE_HOTEL_ALTERNATIVES` only after its own live test.
