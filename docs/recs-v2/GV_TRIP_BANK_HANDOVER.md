# Trip bank: handover for review and further work

23 December 2026. Branch `claude/trip-bank-codex-review`. Not merged, not deployed. Everything new is off by default.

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
- **Changed since, not tested live:** bank order kept in the first round; at most 12 trips per city; hotel requests paced.
- **Retest running.** A new Toronto bank is being built on 23 December and the same 25 searches follow on 24 December. The plan and the rule are
  fixed in [ops/trip-bank/README.md](../../ops/trip-bank/README.md). Its results are **not** on this branch.

## Please do not

- Start another live run, or change the rule, the 25 searches or the bank settings before the retest is reported. Both would use the same supplier keys and quotas.
- Commit the bank itself, `requests.ndjson` or the pairs file. They hold supplier replies and stay on the owner's computer.
- Turn the bank on in staging or production, or weaken the live check, the price evidence or the expiry times.

## Known problems, good places to start

1. **Low budgets.** At C$2,000 to C$2,200, and for two adults up to C$3,000, the first bank had no multi-country trip.
2. **Same places.** 31 of the first bank's 61 combinations include Portugal. The limit is per city; there is none per country.
3. **March pages show few banked trips** even when 10 or more fit. Only two reached the page list in several searches; `engine.retrieve` is the first place to look (not confirmed).
4. **Toronto only.** Other cities have no dated price calendar.
5. **Hotel supplier limit.** Nuitee's limit is per minute and not published. It refused at about 54 requests a minute.
6. **No schedule, storage or monitoring** for a daily bank. The monthly flight request limit must be raised first.

## Before merging

- Main has moved on since this branch began (white-label work). A trial merge on 23 December had no conflicts, but the tests have not been run on the merged result.
- The branch also holds the 009 work it is built on. 005 to 008 were published earlier.
- `release/rec-explore-hotel-limit` (six-second hotel search, Explore order) is a separate local branch and is not included as a release.

## Checks

`npm run test:repo`, `npm run test:backend`, and the opportunity tests in `tests/opportunities/`. None of them contact a supplier.
