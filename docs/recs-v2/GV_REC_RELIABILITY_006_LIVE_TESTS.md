# GV-REC-RELIABILITY-006: live tests waiting for approval

Nothing here has been run. Each step needs its own yes from Wajeeh. Production settings do not change in any step. Run them in order and stop at the first failed gate.

| Step | Question | Most it can use | Pass | Stop |
|---|---|---|---|---|
| 0. Staging, simulation | Do the settings run in Lambda, and what do the extra reads cost in time? | No provider request. Needs a staging deployment | Search time rises by at most 300 ms at p95; no errors | Any error, or more than 300 ms |
| 1. Hotel names | Does Nuitée know Aruba, Grand Cayman and the cities without evidence under another name? | 100 hotel-list lookups, no rate or booking request. Confirm the plan's price for these first | At least one paused city gets a working name | 5 errors in a row |
| 2. Live staging comparison | Do more live checks pass? | 20 searches, each run with today's settings and with all seven: 40 searches, at most 20 supplier requests each, 800 in total | Verified multi-city trips rise, and empty pages do not | 800 requests, any booking-evidence failure, or a rise of 3 or more empty pages |
| 3. Calendar flights home | Do bought dates add verified cities beyond the free ones? | 317 Ignav calendar requests, about US$0.63 at US$0.002 each | At least 10 more cities priced across the same 20 searches | Any ambiguous or failed event (the runner stops itself) |

## Settings for step 0 and 2

`FARE_MAP_ARRIVAL_AWARE=on`, `FARE_MAP_LEG_DATES=on`, `FARE_MAP_ONWARD_ESTIMATES=on`, `FARE_MAP_LIKELY_FIRST=on`, `FARE_MAP_CHECK_MEMORY=on`, `FARE_MAP_CITY_SWEEP=on`, `FARE_MAP_SAFE_SLOT_VARIETY=on`

Staging must use its own fare-map table, or `FARE_MAP_CHECK_MEMORY` must stay unset there. Otherwise simulated hotel failures would be written to the memory that production reads later.

Searches for step 2: Toronto C$1,500, 2,000, 2,500 and 3,000; Vancouver C$2,000 and 2,500; Montreal C$2,000 and 2,500; a couple from Toronto at C$3,000 and 4,000. Two date choices each. Twenty pairs can show a large change only; treat a small difference as "not proven".

## Step 3

The plan is made offline. Collection also needs `IGNAV_CALENDAR_COLLECT=on` and `IGNAV_CALENDAR_APPROVED=true` on the function, set by the owner.

```
node ops/fare-map/plan-return-dates.mjs --snapshot <snapshot.json.gz> --out .cache/return-dates-plan
node ops/ignav/run-calendar-events.cjs .cache/return-dates-run .cache/return-dates-plan/*.json
```

The second command only counts. Requests start only when `--run` is added.

## Going back

Unset the seven settings on staging. Delete the staging item `MEM#checks` if its memory should start again.
