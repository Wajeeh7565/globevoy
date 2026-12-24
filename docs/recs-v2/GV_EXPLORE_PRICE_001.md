# GV-EXPLORE-PRICE-001: honest Explore More estimates, for review

23 December 2026. Built on `main` at `03653cd`. Not merged, not deployed. The owner decides on backend deployment after the trip bank retest.

This repository is public. Keep raw logs, search volumes, keys and customer data out of it.

## Problem

1. After live flight prices arrive, a card can keep its old saved estimate. A failure based on live flights plus *estimated* hotels is treated as
   unproven (`discoveryOutcome` in `selective.js`), so the card stays, unchanged.
2. Saved fares are too low: in the middle case live flights cost 1.24 times the plan for one city, 1.68 for two, 1.6 for three. This causes most failed checks.
3. The `GV_EXPLORE_021` log line did not say which trip was checked.

## Change

| Part | File | Active |
|---|---|---|
| Reuse this search's live flight prices in Explore estimates | `backend/services/domain/discovery/live-evidence.js` | Only with `FARE_MAP_EXPLORE_LIVE_REUSE=on` |
| Trip details in `GV_EXPLORE_021` | `backend/services/domain/discovery/check-log.js` | Always, once released |
| Connections | `selective.js`, one line in `generated-tour.js` (`discoveryFares`) | |

**Reuse.** Same airports, date and currency, from the same search and party. No supplier request is added. If every flight is known and the money left covers under 60%
of the hotel estimate, the card is replaced by the next candidate. In past checks 1 of 30 such trips fitted; between 60% and 100%, 43 of 60 did, so those
stay with the new price. Trips unlikely to fit at typical live fares go last. None of them is hidden, and the typical factor is never shown as a price.

**Log.** The three existing fields are unchanged. Added: `searchId` (the hashed one already in the logs), `position`, `shown` (estimate, currency,
whether live flights were used), `trip` (cities, airports, nights, planned costs) and `check` (stage, reason, schedule rules, confirmed flights, their share of
the limit, whether rooms were priced). Not logged: travel dates, exact budget, live hotel prices, account. `position` is the order sent by the server; the
page lists multi-city trips first. When `flights` is not `ok`, `confirmedFlightMinor` covers only the confirmed flights.

The signed offer now also carries the shown estimates and the hashed search id. Older offers still work.

## Evidence

- **Past searches, modelled:** success of the first six cards 49% to 54%, or 25% to 28% when the model is adjusted to the logged result. Outdated prices
  go to none. Under 1% of affordable trips are lost. Different cities in the first six cards go from 8.9 to 8.4. The overall over-budget rate hardly moves.
- **Real engine, simulated suppliers** (`tests/performance/explore-live-reuse-replay.cjs`, 13 searches): same featured trips and same number of supplier
  requests, off and on. It offers only six cards, so it says nothing about success rates.
- The 60% line was chosen on the same past checks it is quoted from.

## Please check

1. Can a live fare reach a card it does not belong to (party, currency, date, direction, airport)?
2. Is anything in the new log line private, or does it break the rules in `verification-analytics.js`?
3. Can an error in either new file reach the customer or change a check?
4. Does the search behave exactly as before with the switch off, apart from the log line and the two extra offer fields?
5. Is 60% a sensible line, and are cards marked "over budget" acceptable in Explore More?

## Trip bank

This branch changes nothing in the trip bank, its searches, rule or settings. **Please do not combine the two, run live searches or change supplier
settings before the retest is reported.** Both change `enrich()` in `selective.js`; whichever comes second needs a small manual merge. Bank order
(`varied`) and "unlikely trips last" would then need one agreed order.

## Tests

`npm run test:release` includes `check-log.test.cjs` and `live-reuse.test.cjs`. No test contacts a supplier.
