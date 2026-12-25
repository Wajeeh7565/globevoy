# Trip bank: operator tools

The trip bank remembers trips that passed live flight and hotel checks in the last 36 hours, and the search tries those first. Release document,
settings and costs: `docs/releases/GV-TRIP-BANK-PROD-002.md`. The code is in `backend/services/domain/trip-bank/`. Nothing here is scheduled or
deployed.

| File | What it does |
|---|---|
| `brake.cjs` | **Emergency stop** and state of the bank: `status`, `on --by <name>`, `off --by <name>`. Uses your AWS sign-in and touches one row |
| `costs.cjs` | Supplier requests, monthly cost, limits and hotel bookings for any number of searches. No network |
| `infra/template.yml` | The background checker: one small function and a schedule, off by default. Also the alarms for the checker and the website, and an optional AWS budget |
| `benchmark/` | The offline benchmark; see its own README |
| `compare.cjs` | Adds up a paired live test by the original rule below |
| `checks.cjs` | The two supplier questions of the live tests, used by `ops/live/paired-staging` |
| `ticket-shape-test.cjs` | Compares one multi-city ticket with the separate one-way tickets for 24 trips, 96 flight requests (US$0.19). Without `--run` it only prints its plan. Needs the owner's approval each time; reads `IGNAV_API_KEY` from the environment |

## When an alarm sends an e-mail

| Alarm | What to look at | What customers notice |
|---|---|---|
| `globevoy-trip-bank-not-running` | The checker has not finished a run for a day. Its log group `/aws/lambda/globevoy-trip-bank-builder` | Nothing at first. After 36 hours only trips found by customers' own searches are left, then V55 alone |
| `globevoy-trip-bank-attention` | The word after `attention` in the log line, see below | Usually nothing |
| `globevoy-trip-bank-empty-pages` | More than one search in five without a trip in six hours. Brake on if it began with the bank | Fewer or no trips |
| `globevoy-trip-bank-stepped-aside` | Failing live checks or slow storage; searches use V55 by themselves | Pages as before the bank |
| `globevoy-trip-bank-supplier-refusals`, `-monthly-limit`, `-flights-a-day` | The spending guard and its counters. The checker stops first; customers keep the 5% reserve | Fewer trips once a limit is reached |
| `globevoy-trip-bank-website-errors`, `-website-slow` | The website function itself; it can also have a cause outside the bank | Errors or long waits |

| Word | Meaning | Do |
|---|---|---|
| `failing-checks` | Fewer than half of the bank's trips passed today. Searches ignore the bank by themselves until it is better | Read `brake.cjs status`; if it lasts a day, brake on |
| `empty-pages` | Many searches without a trip in the last day | Compare with the usual number; brake on if it began with the bank |
| `flights-month-nearly-used`, `stays-month-nearly-used` | 90% of the month is used. The checker has stopped or nearly stopped by itself | Nothing for the bank. Look at customers' use |
| `no-flights-counter`, `no-stays-counter` | The spending guard's counter could not be read, so nothing was asked | Compare the guard's settings with the website's |
| `supplier refused: <number>`, `closed: <reason>`, `five answers lost in a row` | A supplier said no, or did not answer. The run ended | Look at the supplier's status; the next run tries again |
| `error-<name>` | The table did not answer, or a fault | Read the log |

## The live tests of December 2026

The tools that built the banks of these tests (`build.cjs`, `coverage.cjs`, the bank file) were replaced in GV-TRIP-BANK-PROD-002. They are kept in
commit `548842c`, with the results in `docs/recs-v2/GV_TRIP_BANK_LIVE_TESTS.md`. The rules below stay as they were written before each test.

## The approved live test (fixed on 23 December 2026, before any real result)

- `live-searches.csv`: 25 Toronto searches, each on V55 (`baseline`) and on V55 with the bank (`bank`), started at the same moment.
- **Go on** if the bank shows at least 20% more trips and twice the multi-country trips, with no more empty pages.
- **Stop and explain** if fewer than 75% of the banked trips checked pass.
- The only setting that differs is `FARE_MAP_TRIP_BANK=on`. At most 400 + 600 requests for the bank and 1,000 for the searches (US$2.80).

**Added on 23 December 2026 at the owner's request, before any search was compared (GV-REC-EXPLORE-011):**

- Every page checks **both** parts with live flight and hotel prices: the featured trips, and a click on the first Explore More idea.
- Explore has its own 8 requests (`--explore-cap 8`), the same for both versions, so a search that used its 20 no longer skips the check.
- The total stays at 1,000 requests. The runner stops before passing it.
- With the bank on, Explore also offers the other checked trips and V55's own trips. Featured trips are the same with and without this.
- Reported beside the main rule, not part of it: ideas per page, different cities, and clicks priced live.

## The approved retest (fixed on 23 December 2026, before any new result)

Same 25 searches, same rule, same caps (400 + 600 requests for the bank, 1,000 for the searches, US$2.80), searches 15 to 24 hours after the
bank is built. The first test missed the rule (see `docs/recs-v2/GV_REC_BREAKTHROUGH_010.md`). Changed since then, and nothing else:

1. The first round takes checked trips in the bank's own order, multi-country first.
2. The new bank holds no city in more than 12 trips (`--max-per-city 12`).
3. At most about 40 hotel requests a minute (`--hotels-per-minute 40`), for both versions. Nuitee refused at about 54.

Reported beside the rule, not part of it: trips with Portugal, different cities and trips, Explore ideas and clicks. The four pairs the first
test did not reach (C$4,500 and C$5,000) are also reported separately, because the two tests are compared on the first 21.

## The approved third test (fixed on 24 December 2026, before any of its results)

The retest missed two points of the rule (see `docs/recs-v2/GV_REC_BREAKTHROUGH_010.md`). Now `bank` means the bank **and** the six-second hotel limit
(`FARE_MAP_TRIP_BANK=on`, `NUITEE_SEARCH_SECONDS=6`), against V55 as it is.

- `live-searches-2.csv`: 25 **new** searches, pairs 101 to 125, so the result does not depend on the 25 used twice. Same number per month, party
  size and budget level; month, party and exact budget were dealt again by a seeded shuffle. No search repeats an earlier one.
- Same rule. Same bank as the retest, still 15 to 24 hours old. At most 1,000 requests (US$2.00), and at most about 40 hotel requests a minute.
- Two things differ at once, so the result cannot say how much each one gave.
- This is the third test of the same idea. A pass on one of three should be read with that in mind.
