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
node ops/release/package-backend.cjs --output gv-trip-bank-prod-002 --enable-production-accounts
aws lambda update-function-code --function-name globevoy-recommendations --region us-east-2 --zip-file fileb://.cache/gv-trip-bank-prod-002.zip --revision-id <revision read just before>
```

Wait for `LastUpdateStatus=Successful`, compare `CodeSha256`, make one search as a guest and one signed in.

**3. Create the checker, still stopped.** The same ZIP, from the release bucket.

```powershell
aws cloudformation deploy --region us-east-2 --stack-name globevoy-trip-bank --template-file ops/trip-bank/infra/template.yml --capabilities CAPABILITY_IAM --parameter-overrides file://<private parameter file>
```

Copy the guard's numbers from the website function. When the Ignav secret holds JSON, give the parameter as `<arn>:SecretString:<field>`. Confirm
the e-mail subscription.

**4. Start the checker** with `BuildApproved=true` and `ScheduleState=ENABLED`. Customers still see V55 alone. It costs about US$0.15 a day.

**5. After 24 to 36 hours look at the result.** `node ops/trip-bank/brake.cjs status` shows the first live numbers of the new code. Go on when
at least 60 trips are ready, some of them for two travellers, **75% of the checked trips passed**, and no alarm came. Otherwise stop here: nothing
has changed for customers.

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
