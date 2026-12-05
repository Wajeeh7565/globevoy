# GV-REC-V2-V49 task B: targeted Ignav calendar coverage plan (dry run; nothing collected)

**Status:** proposal for owner approval, prepared on 4 December 2026 and **corrected on 5 December 2026** (section 0).
- No Ignav request was made, and no quota, setting or account budget was changed.
- The manifest was built offline from read-only snapshots taken on 4 December 2026:
  - the Toronto fare-map partitions, December 2026 to July 2027;
  - the replay fixture's Toronto outbound rows by month, with the 27-pair Ignav calendar collected 4 December at 05:14 UTC.

**Tools:**
- `ops/planner-v2/calendar-plan/calendar-gap-plan.cjs`: pure planning logic.
- `build-calendar-manifest.cjs`: the command that writes `.cache/v49-calendar-manifest.json`.
- Tests: `tests/backend/calendar-gap-plan.test.cjs`.

## 0. Corrections on 5 December 2026
1. **Execution.** The first version assumed batches of 300 requests inside a 600 s deadline. Neither applies:
   - The calendar job runs inside the recommendations Lambda, whose timeout is **90 s**.
   - Ignav's local guard (`ignav.js`, `createGuard`) allows **60 requests a minute and 1,000 an hour per Lambda instance**. The job treats its refusal (`ignav-local-quota-exhausted`) as a stop, so any invocation ends after about 60 requests. Nothing is sent or counted past the refusal.
   - **New execution:** at most **50 exact jobs per invocation**, invocations at least **70 s apart**, at most **400 calendar requests a day**. That leaves at least 270 of the 670 account-wide daily cap for live searches. See section 6.
2. **Exact jobs.** Given a list of destinations, the existing job collects both directions for every month from the current month. It skips only fresh calendar cells, and it ignores Travelpayouts evidence. So it would have bought more than the manifest.
   - The job now accepts `jobs: [{from, to, month, kind}]`, the exact pair-months of an approved manifest.
   - It still skips fresh coverage, still honours `maxRequests` and `IGNAV_CALENDAR_MAX_REQUESTS`, and refuses an invalid list whole.
   - Without `jobs` it behaves exactly as before.
3. **Request airports.** For ten markets the registry's preferred airport is closed or has no suitable service, for example Beijing → NAY (closed 2019) and Dakar → DKR (closed to airlines 2017). The manifest now uses a validated override, and only ever one of the market's own airports (section 1).
4. **Set C is exact.** The store was read (read-only): 230 of the 601 return months are fresh, 40 are stale and 331 are missing. Set C is **371**, not "up to 601".
5. **Refresh and the 1,500 cap are reconciled.** The earlier "at most 300 a week" plus set A did not fit `calendar:1500`. Refresh is now what the monthly cap leaves after collection (section 6).
6. **Connectivity uses the owner's schedule sample.** These are route aggregates from the YYZ 12 January 2027 departures. Airports with scheduled service from YYZ score 1. Set sizes do not change; the order within them does.
7. **Ledger and settings were re-read** on 5 December (section 7).

## 1. Scope and identity
- **Origin:** market `YTO`; requests use the physical airport **YYZ**. Calendar cells keep the provider's airport codes; `YTO` is only the storage key.
- **Destinations:** the 412 production-eligible markets.
  - Each request uses the market's preferred physical airport, for example LHR for LON. There is one exception: a validated override where the registry's preferred airport is closed or lacks the service a YYZ calendar needs. An override is always one of the market's own airports, and the manifest lists each one with its reason:

    | Market | Registry airport | Requested | Reason |
    |---|---|---|---|
    | PEK | NAY | PEK | NAY closed in 2019 |
    | DSS | DKR | DSS | DKR closed to airline service in 2017 |
    | DTT | DET | DTW | No scheduled airline service at DET |
    | BUH | BBU | OTP | No scheduled airline service at BBU |
    | ORL | ORL | MCO | ORL is Orlando Executive |
    | PVG | SHA | PVG | Hongqiao is domestic-led; the sample shows YYZ→PVG |
    | ROM | CIA | FCO | Ciampino is low-cost short-haul; the sample shows YYZ→FCO |
    | MIL | BGY | MXP | Bergamo is low-cost short-haul |
    | BUE | AEP | EZE | Aeroparque is domestic and regional |
    | TCI | TFN | TFS | Tenerife North is mainly domestic |
  - **87 markets have more than one airport,** 21 of them among the markets with no evidence. Only the preferred airport is requested, so other airports stay uncovered and are not treated as "no route".
- **Months:** departures in January, February and March 2027. December 2026 is too near for planning, and the 4 December calendar already covers part of it.
- **Unit:** one Ignav calendar request = one directed airport pair × one month (up to 31 dates). Cost is US$0.002 a request: the quota guard's `defaultUnitMicroUsd` 2,000 and the rate measured in V47 and V48.

## 2. Evidence rules
| Direction-month has | Treatment |
|---|---|
| A fresh Ignav calendar cell (≤ 7 days old for months 0–2) | Covered; never requested |
| Travelpayouts cached evidence only (one cheapest date a month, calibrated 1.89) | Usable today; listed as an optional **upgrade** |
| Nothing | **Gap** |
| A return known only as a horizon-wide count (the audit did not record which months) | **Check the store** when the run is built; an upper bound, not a gap |

- **Returns are never mirrored.** A return month is covered only by return evidence for that exact direction.
- **Price is not a ranking input.** Cheap and expensive destinations are ranked by the same factors (section 4).

## 3. Recalculated requests (January to March 2027)
| Set | Requests | US$ | What it achieves |
|---|---:|---:|---|
| **A. Make markets usable:** both directions for the 163 markets with no outbound fare, and returns for the 44 outbound-only markets | **1,106** | **2.21** | Adds two-way evidence for **207 markets** that the planners cannot use today |
| B. Fill months: outbound months missing in January to March for markets already usable (365 for two-way markets, 119 for outbound-only markets) | 484 | 0.97 | Extra dates for markets that already have evidence in another month |
| C. Return months of two-way markets that the store lacks or holds stale (read 5 December: 331 missing, 40 older than 7 days; 230 fresh) | **371** | 0.74 | Exact. The 230 fresh months count as Travelpayouts evidence |
| D. Optional upgrades: Travelpayouts-only months to daily calendar prices (now including the 230 fresh store returns) | 479 | 0.96 | Better dates and stops on markets that already work |
| E. Strategic intercity proposal (section 5) | 240 | 0.48 | 40 city pairs × 2 directions × 3 months |

**Against the preliminary estimate:** 1,116 requests, about US$2.23, was 163 × 6 + 46 × 3. Set A is 1,106 for two reasons:
- Málaga (AGP) already has fresh calendar cells in both directions for January and February, which saves 4.
- Only 44 markets lack a return, not 46 (market-code count; see the V48 audit, section 7). That saves 6.

**How the set A requests divide:**
- January 368, February 368, March 370.
- In priority order (all three months per market): the first 300 requests cover 60 markets, 600 cover 115, and 900 cover 170. The December option takes January only, so its 300 requests reach 169 markets.

## 4. Priority (no price input)
`score = 0.30 connectivity + 0.25 interest + 0.20 accommodation + 0.25 multi-city usefulness`. Each term is 0–1, and the manifest lists the terms per market.

- **Connectivity:**
  - from the foundation's gateway strength and group role;
  - replaced by schedule evidence when available: an airport with scheduled service from YYZ scores 1.
  - Since 5 December, the owner's AeroDataBox Pearson sample is used for this (12 January 2027, 123 destination airports; `--scheduled`, route aggregates only). An airport with no departure in that one day is not penalised below its foundation score.
- **Interest:** the city's two strongest theme scores.
- **Accommodation:** the Agoda supply of good 3–4-star hotels (log-scaled; 50 or more scores 1).
- **Multi-city usefulness:** the foundation's readiness score, plus the number of eligible markets 150–1,500 km away in compatible region clusters.
- **Completing a market:** a request that completes a market's missing direction gets ×1.2, so it ranks above extra months for a market that already works.

**Examples:**
- **Highest-ranked markets with no evidence** (with schedule evidence): Atlanta, Cartagena, Chengdu (TFU), Jakarta, Goa, Boracay (MPH), Yogyakarta, Verona, Belfast, Busan, Kaohsiung and Newcastle. Atlanta and Cartagena rose because the sample shows direct YYZ service.
- **Lowest-ranked:** Bujumbura, Djibouti, Nouakchott and Luanda.

## 5. Strategic intercity proposal (separate approval)
- **Selection:** 40 pairs of markets that both score at least 0.6, 300–1,500 km apart, in compatible clusters. Below 300 km, rail or road usually serves the hop. Both directions are separate jobs, and fresh calendar pairs are skipped.
- **Examples:** London–Paris, Milan–Rome, Seoul–Osaka, Osaka–Tokyo, Dallas–Houston, Chicago–New York, Istanbul–Ankara, Jakarta–Yogyakarta, Bangkok–Nha Trang, Rome–Split.
- **Review before approval:**
  - Some European pairs are well served by rail (London–Paris, Milan–Rome).
  - Within Europe, Travelpayouts' free date pass already has daily intercity rows for 30 routes per city. A European pair should be bought only where the date pass lacks it.

## 6. Execution and refresh
**Limits that apply:**

| Limit | Value | Source |
|---|---|---|
| Lambda timeout | 90 s | `globevoy-recommendations` version 48 |
| Ignav local guard | 60 a minute, 1,000 an hour, per Lambda instance | `ignav.js` `createGuard`. Its refusal stops the job |
| Account daily cap | 670 (`IGNAV_QUOTA_DAILY`), shared with live searches | Ledger |
| Calendar purpose cap | Monthly (`IGNAV_QUOTA_PURPOSE_CAPS`) | Ledger |

**Execution (`schedule()`):**
- **Invocation size:** at most 50 exact jobs, about 9 s at concurrency 4. That leaves 10 of the minute for a live search that lands on the same warm instance.
- **Spacing:** at least 70 s between invocations, so at most 1,000 an hour.
- **Daily ceiling:** at most 400 calendar requests a day, so at least 270 of the 670 cap stays for live searches.
- **Events:** `build-calendar-manifest.cjs` writes one event per invocation under `.cache/v49-calendar-events/<option>/`. Each event is `{"globevoyJob":"ignav-calendar","origin":"YYZ","storeOrigin":"YTO","jobs":[…],"maxRequests":50}`.
- **Resuming** is safe: a re-run skips pair-months that are already fresh.

| Selection | Requests | Invocations | Days (≤ 400 a day) | Active minutes a day |
|---|---:|---:|---|---|
| Set A | 1,106 | 23 | 3 (400, 400, 306) | about 8 |
| Set A + C | 1,477 | 30 | 4 | about 8 |
| Intercity (E) | 240 | 5 | 1 | about 5 |

**Refresh policy, reconciled with the cap:**
- Each month is collected once, 3–5 weeks before it starts.
- After that, only pairs that searches use are refreshed: the collector's demand score and on-demand misses.
- Refresh is **whatever the monthly purpose cap leaves after that month's collection**, spread evenly by week. The cap enforces it: a refusal stops the job.

| Month | Collection | Refresh left under `calendar:1500` | Refresh a week |
|---|---:|---:|---:|
| January (full option) | 1,106 (set A) | 394 | about 90 |
| January (after the December option) | 806 | 694 | about 159 |
| February (fill: sets C and B, February–March only) | 635 | 865 | about 198 |

**Unchanged:**
- Keeping all of set A fresh on the matrix's own schedule would cost about 4,500 a month. That is not proposed.
- Cells past their limit stay as planning priors with a 10% stale margin.
- Every calendar leg stays `ESTIMATED` until live verification.

## 7. Quota and monetary limit
**Today's settings:**
- `IGNAV_QUOTA_BILLING` = 10,000 a month;
- `IGNAV_QUOTA_DAILY` = 670;
- `IGNAV_QUOTA_PURPOSE_CAPS` with `calendar:100`.

**Ledger read on 5 December 2026, about 02:40 UTC (read-only):**
- **Billing month from 1 December:** 1,211 used (US$2.42 at US$0.002), against 952 at the end of V48.
- **Calendar purpose:** 90 of 100.
- **4 December:** 475 of the daily 670.

**Settings (version 48, same as `$LATEST`):** `IGNAV_QUOTA_BILLING` 10,000; `IGNAV_QUOTA_DAILY` 670; `calendar:100`; local guard at its defaults of 60 a minute and 1,000 an hour.

**Finding:** at US$0.002 a request, **the internal billing cap of 10,000 equals US$20**, twice the US$10 dashboard limit. The dashboard limit allows 5,000 requests a month, so the internal cap would not stop spending before the dashboard did.

| Monthly allocation (proposal) | Requests | US$ |
|---|---:|---:|
| `IGNAV_QUOTA_BILLING` (aligned to the dashboard, 5% margin) | **4,750** | 9.50 |
| Calendar purpose cap: `calendar:1500` (from 100) | 1,500 | 3.00 |
| Left for live verification and booking links | 3,250 (about 105 a day) | 6.50 |

- **Daily cap:** `IGNAV_QUOTA_DAILY` stays at 670. A collection day uses at most 400 calendar requests, in invocations of 50.
- **Is raising the calendar cap justified?** Yes. 1,500 covers set A (1,106) plus about 400 for targeted refresh in the same month. Sets B–E wait for a later month.
- **Live verification reserve:**
  - **Measured need:** V48 team searches used 2–10 Ignav requests each. Guest searches have a send cap of 20.
  - **Reserve:** 3,250 a month allows roughly 300–1,500 searches.
  - **This month:** 3,789 requests remain under the US$10 dashboard limit (5,000 − 1,211).

## 7a. Options, with costs from the 5 December ledger
| Option | When | Requests | US$ | Markets | Months | Settings needed |
|---|---|---:|---:|---:|---|---|
| **December (small)** | After approval in December | 300 | 0.60 | 169 | January 2027 departures only: the 300 highest-priority set A jobs | `calendar:390` for December (90 used + 300). Billing after: 1,511 (US$3.02) |
| **January (full)** | From 1 January 2027 | 1,106 | 2.21 | 207 | January–March (set A) | `calendar:1500`; `IGNAV_QUOTA_BILLING` 4,750 |
| January, after the December option | From 1 January 2027 | 806 | 1.61 | 207 | 68 January, 368 February, 370 March | As for the full option |
| February fill (optional) | From 1 February 2027 | 635 | 1.27 | 234 | February–March (sets C and B) | Within `calendar:1500` |

- **Why the December option:** searches made in December for January travel get daily prices for the 169 highest-priority markets. It costs US$0.60, about 6 minutes of invocations on one day.
- **Freshness:** cells collected in December stay usable for planning for 28 days. That is long enough for January trips planned in December.
- **Which to approve:** either the December option followed by "January, after the December option", or the January full option alone. The total for set A is the same: 1,106 requests, US$2.21.

## 8. Approval and rollback
**Owner decisions:**
1. Choose the December option (300, US$0.60, needing `calendar:390` for December) plus January after December, or the January full option. Both total set A: 1,106 requests, US$2.21. Optionally approve the February fill (C + B, 635, US$1.27), D or E.
2. `IGNAV_QUOTA_BILLING` 10,000 → 4,750.
3. `IGNAV_QUOTA_PURPOSE_CAPS` `calendar:100` → `calendar:1500`.
4. The refresh policy in section 6: what the cap leaves, about 90–198 a week.
5. Deploy the calendar job's exact `jobs` option. It is inert until collection is enabled. Without it, the job would collect more than the manifest.

**Run** (after approval):
1. Set `IGNAV_CALENDAR_COLLECT=on` and `IGNAV_CALENDAR_APPROVED=true` (revision-guarded).
2. **For the December option only:** set `IGNAV_QUOTA_PURPOSE_CAPS=calendar:390` for December, and restore it afterwards.
3. Invoke the approved option's event files in order, one at a time, at least 70 s apart, and at most 8 a day:
   ```
   aws lambda invoke --function-name globevoy-recommendations:<version> --payload fileb://event-001.json out.json
   ```
   Stop at the first result whose reason contains `quota`, `killed` or `stopped`.
4. Read the ledger before the first invocation and after each day.
5. Unset both settings afterwards.

**Rollback:**
- `IGNAV_QUOTA_KILL=on` stops all Ignav spending at once.
- Removing the two collection settings stops collection.
- Collected cells are only planning estimates and can be ignored by unsetting `IGNAV_CALENDAR_READ` or `PLANNER_V2_TEAM_HYBRID`.

## 9. Retention and permissions
- **Storage:** the calendar is a private S3 object, `fare-calendar/YTO/matrix.json.gz`, defined in `ops/ignav/calendar-storage-template.yml`. The bucket blocks public access, uses AES-256, requires TLS and is versioned. Only the Lambda role can get and put under that prefix.
- **Retention:**
  - Cells are kept as observed, including `observedAt`, and are dropped when older than twice their freshness limit.
  - Old object versions expire after 30 days (the template's lifecycle rule), so a bad collection can be rolled back by restoring the previous version within that window.
- **Permissions:** Ignav's terms for storing and reusing cheapest-date responses internally have not been reviewed in writing in this repository. This is an **outstanding supplier permission** to confirm before a collection of this size. The 90-request pilot ran under the owner's approval.
