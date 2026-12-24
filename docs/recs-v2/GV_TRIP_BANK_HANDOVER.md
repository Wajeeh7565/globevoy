# Trip bank: handover for review and further work

24 December 2026. Branch `claude/trip-bank-codex-review`. Not merged, not deployed. Everything new is off by default.

This repository is public. Keep supplier replies, keys, customer data, private addresses and account names out of it.

## What it is

Trips are checked with live prices **beforehand** and kept for 36 hours. A search starts from the ones that fit, and every trip still gets the
usual live flight and hotel check before it is shown. No hotel price is stored. Report: [GV_REC_BREAKTHROUGH_010.md](GV_REC_BREAKTHROUGH_010.md).

## Where things are

| Part | File |
|---|---|
| Building, choosing and loading a bank | `backend/services/domain/trip-bank/trip-bank.js` |
| Banked trips in the candidate list, order, Explore list | `backend/services/domain/opportunities/opportunity-candidate-source.js` |
| First round takes checked trips in the bank's order | `backend/services/domain/tours/generated-tour.js` (`checkedBefore`) |
| Explore More order when a bank is on | `backend/services/domain/discovery/selective.js` (`varied`) |
| Builder, bank contents, comparison summary | `ops/trip-bank/build.cjs`, `coverage.cjs`, `compare.cjs` |
| Paired live comparison (isolated staging version) | `ops/live/paired-staging/` |
| Tests | `tests/backend/trip-bank.test.cjs` |

Settings: `FARE_MAP_TRIP_BANK=on` and `FARE_MAP_TRIP_BANK_BUCKET`. Without them the website behaves as before. No bucket exists yet.

## State of the evidence

- **First live test (21 pairs): the rule was not met.** Trips 50 to 57 (+20% needed), multi-country 16 to 22 (double needed). 49 of 53 banked
  trips passed their live check.
- **Then changed:** bank order kept in the first round; at most 12 trips per city; hotel requests paced.
- **Retest (25 pairs, 24 December): better, still short of the rule.** Trips 58 to 68 (+17%, 20% needed), multi-country 27 to 48 (1.8 times, 2
  needed), no empty pages, 58 of 64 banked trips passed. Explore clicks priced live: 5 to 17.
- **Third test (25 new searches, bank with `NUITEE_SEARCH_SECONDS=6`): rule not met.** Trips 62 to 70 (+13%), multi-country 27 to 43 (1.6 times), 53 of
  61 banked trips passed, median search 14.1 to 8.9 s. Do not turn the bank on.

## Please do not

- Start a live run without the owner's approval. It uses paid requests and the same supplier keys and quotas as customers.
- Commit the bank itself, `requests.ndjson` or the pairs file. They hold supplier replies and stay on the owner's computer.
- Turn the bank on in staging or production, or weaken the live check, the price evidence or the expiry times.

## Known problems, good places to start

1. **One-country banked trips go before V55's multi-country trips.** 17 were shown on pages where V55 had a multi-country trip (50 pairs). The order is
   set in `opportunity-candidate-source.js` and in the first round of `generated-tour.js`.
2. **Low budgets and two adults.** At C$2,000 to C$2,200, and for two adults up to C$3,000, the first bank had no multi-country trip.
3. **Same places.** 31 of the first bank's 61 combinations include Portugal; in the second, 24 of 62 include Spain. The limit is per city; there is none per country.
4. **March pages show few banked trips** even when 10 or more fit. Only two reached the page list in several searches; `engine.retrieve` is the first place to look (not confirmed).
5. **Toronto only.** Other cities have no dated price calendar.
6. **Hotel supplier limit.** Nuitee's limit is per minute and not published. It refused at about 54 requests a minute.
7. **No schedule, storage or monitoring** for a daily bank. The monthly flight request limit must be raised first.

## Before merging

- Main has moved on since this branch began (white-label work). A trial merge on 23 December had no conflicts, but the tests have not been run on the merged result.
- The branch also holds the 009 work it is built on. 005 to 008 were published earlier.
- `release/rec-explore-hotel-limit` (six-second hotel search, Explore order) is a separate local branch and is not included as a release.

## Checks

`npm run test:repo`, `npm run test:backend`, and the opportunity tests in `tests/opportunities/`. None of them contact a supplier.
