# Trip bank: operator tools

Prototype for GV-REC-BREAKTHROUGH-010 (report: `docs/recs-v2/GV_REC_BREAKTHROUGH_010.md`), prepared for production in GV-TRIP-BANK-PROD-001
(`docs/releases/GV-TRIP-BANK-PROD-001.md`). Nothing here is scheduled or deployed. The daily job itself is
`backend/services/domain/trip-bank/build-job.js`; `build.cjs` is the tool of the live tests.

| File | What it does |
|---|---|
| `build.cjs` | Checks multi-city trips beforehand and writes the ones that pass. Without `--run` it only prints its plan |
| `checks.cjs` | The two supplier questions the builder asks, through the website's own adapters: one request each, no retry |
| `costs.cjs` | Monthly cost for each refresh plan. No network |
| `infra/template.yml` | Bucket, builder, disabled schedule, alarms and brake. Not deployed |
| `ticket-shape-test.cjs` | Compares one multi-city ticket with the separate one-way tickets for 24 trips. Without `--run` it only prints its plan |

Both paid runs need the owner's approval each time.

- **Trip bank:** at most 400 flight requests (US$0.80) and 600 hotel requests.
- **Ticket shape:** 96 flight requests (US$0.19).

**Where the keys are.** `build.cjs --run` never sees a key. It calls one published version of the staging function
(`ops/live/paired-staging/handler.cjs`, mode `check`), which reads the key itself and stops answering at its end time. The package must also
contain `ops/trip-bank/checks.cjs`. Mode `check-dry` answers with made-up replies and closes the network, so use it first.

`ticket-shape-test.cjs --run` reads `IGNAV_API_KEY` from the environment.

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
