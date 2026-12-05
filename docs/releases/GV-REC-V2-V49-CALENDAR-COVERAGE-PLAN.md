# GV-REC-V2-V49 task B: targeted Ignav calendar coverage plan (dry run; nothing collected)

**Status:** proposal for owner approval, prepared on 4 December 2026.
- No Ignav request was made, and no quota, setting or account budget was changed.
- The manifest was built offline from read-only snapshots taken on 4 December 2026:
  - the Toronto fare-map partitions, December 2026 to July 2027;
  - the replay fixture's Toronto outbound rows by month, with the 27-pair Ignav calendar collected 4 December at 05:14 UTC.

**Tools:**
- `ops/planner-v2/calendar-plan/calendar-gap-plan.cjs`: pure planning logic.
- `build-calendar-manifest.cjs`: the command that writes `.cache/v49-calendar-manifest.json`.
- Tests: `tests/backend/calendar-gap-plan.test.cjs`.

## 1. Scope and identity
- **Origin:** market `YTO`; requests use the physical airport **YYZ**. Calendar cells keep the provider's airport codes; `YTO` is only the storage key.
- **Destinations:** the 412 production-eligible markets.
  - Each request uses the market's preferred physical airport, for example LHR for LON.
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
| C. Return months to check against the store (205 two-way markets) | ≤ 601 | ≤ 1.20 | Upper bound. Most will be covered once the store is read |
| D. Optional upgrades: Travelpayouts-only months to daily calendar prices | 249 | 0.50 | Better dates and stops on markets that already work |
| E. Strategic intercity proposal (section 5) | 240 | 0.48 | 40 city pairs × 2 directions × 3 months |

**Against the preliminary estimate:** 1,116 requests, about US$2.23, was 163 × 6 + 46 × 3. Set A is 1,106 for two reasons:
- Málaga (AGP) already has fresh calendar cells in both directions for January and February, which saves 4.
- Only 44 markets lack a return, not 46 (market-code count; see the V48 audit, section 7). That saves 6.

**How the set A requests divide:**
- January 368, February 368, March 370.
- In priority order: the first 300 requests cover 59 markets, 600 cover 115, and 900 cover 169.

## 4. Priority (no price input)
`score = 0.30 connectivity + 0.25 interest + 0.20 accommodation + 0.25 multi-city usefulness`. Each term is 0–1, and the manifest lists the terms per market.

- **Connectivity:**
  - from the foundation's gateway strength and group role;
  - replaced by schedule evidence when available: an airport with scheduled service from YYZ scores 1.
  - The owner's AeroDataBox Pearson sample (123 destination airports) is the intended input for this, but it is not in the repository or on this machine. It can be passed as `evidence.scheduled` once supplied.
- **Interest:** the city's two strongest theme scores.
- **Accommodation:** the Agoda supply of good 3–4-star hotels (log-scaled; 50 or more scores 1).
- **Multi-city usefulness:** the foundation's readiness score, plus the number of eligible markets 150–1,500 km away in compatible region clusters.
- **Completing a market:** a request that completes a market's missing direction gets ×1.2, so it ranks above extra months for a market that already works.

**Examples:**
- **Highest-ranked markets with no evidence:** Chengdu (TFU), Jakarta, Goa, Boracay (MPH), Yogyakarta, Verona, Belfast, Atlanta, Busan, Kaohsiung, Newcastle and Kunming.
- **Lowest-ranked:** Nuku'alofa, Abidjan, Praia and Luanda.

## 5. Strategic intercity proposal (separate approval)
- **Selection:** 40 pairs of markets that both score at least 0.6, 300–1,500 km apart, in compatible clusters. Below 300 km, rail or road usually serves the hop. Both directions are separate jobs, and fresh calendar pairs are skipped.
- **Examples:** London–Paris, Milan–Rome, Seoul–Osaka, Osaka–Tokyo, Dallas–Houston, Chicago–New York, Istanbul–Ankara, Jakarta–Yogyakarta, Bangkok–Nha Trang, Rome–Split.
- **Review before approval:**
  - Some European pairs are well served by rail (London–Paris, Milan–Rome).
  - Within Europe, Travelpayouts' free date pass already has daily intercity rows for 30 routes per city. A European pair should be bought only where the date pass lacks it.

## 6. Collection time and refresh
- **Rate:** the 4 December pilot made 90 requests in about a minute at concurrency 4, which gives about 0.7 s per request.
- **Time per set:**
  - set A: about 13 minutes;
  - set A plus B: about 19 minutes.
- **Running it:** the job runs inside the Lambda with a 600 s deadline. Run it in batches of at most 300 (4 invocations for set A); each batch is resumable because the collector skips fresh months.
- **Refresh policy** (`calendar-matrix.js`): months 0–2 weekly, months 3–6 every two weeks.
  - Keeping all of set A fresh would cost about 4,500 requests a month. **That does not fit the budget** (section 7).
  - **Proposed:** collect each month once, about 3–5 weeks before it starts. After that, refresh only pairs that searches use: the collector's demand score and on-demand misses, at most 300 requests a week.
  - Cells past their limit stay as planning priors with a 10% stale margin. Every calendar leg stays `ESTIMATED` until live verification.

## 7. Quota and monetary limit
**Today's settings:**
- `IGNAV_QUOTA_BILLING` = 10,000 a month;
- `IGNAV_QUOTA_DAILY` = 670;
- `IGNAV_QUOTA_PURPOSE_CAPS` with `calendar:100`.

**Ledger read on 4 December, end of V48:**
- billing month from 1 December: 952 used, of which 90 were calendar requests;
- 3 December: 455 (a validation day);
- 4 December: 216.

**Finding:** at US$0.002 a request, **the internal billing cap of 10,000 equals US$20**, twice the US$10 dashboard limit. The dashboard limit allows 5,000 requests a month, so the internal cap would not stop spending before the dashboard did.

| Monthly allocation (proposal) | Requests | US$ |
|---|---:|---:|
| `IGNAV_QUOTA_BILLING` (aligned to the dashboard, 5% margin) | **4,750** | 9.50 |
| Calendar purpose cap: `calendar:1500` (from 100) | 1,500 | 3.00 |
| Left for live verification and booking links | 3,250 (about 105 a day) | 6.50 |

- **Daily cap:** `IGNAV_QUOTA_DAILY` stays at 670. A collection day uses up to 300 calendar requests in batches.
- **Is raising the calendar cap justified?** Yes. 1,500 covers set A (1,106) plus about 400 for targeted refresh in the same month. Sets B–E wait for a later month.
- **Live verification reserve:**
  - **Measured need:** V48 team searches used 2–10 Ignav requests each. Guest searches have a send cap of 20.
  - **Reserve:** 3,250 a month allows roughly 300–1,500 searches.
  - **This month:** collecting set A in December would leave about 2,900 for the rest of December (5,000 − 952 − 1,106). That is enough at recent non-validation usage (about 100–200 a day), but tight.
  - **Recommendation:** run set A at the start of a billing month (from 1 January 2027). January departures would then be collected late, so collect January's set A rows first.

## 8. Approval and rollback
**Owner decisions:**
1. Approve set A (1,106 requests, about US$2.21). Optionally also approve B, C, D or E.
2. `IGNAV_QUOTA_BILLING` 10,000 → 4,750.
3. `IGNAV_QUOTA_PURPOSE_CAPS` `calendar:100` → `calendar:1500`.
4. The refresh policy in section 6.

**Run** (after approval):
1. Set `IGNAV_CALENDAR_COLLECT=on` and `IGNAV_CALENDAR_APPROVED=true` (revision-guarded).
2. Invoke `{"globevoyJob":"ignav-calendar", ...}` with the manifest's set A jobs, 300 per invocation.
3. Read the ledger before and after each batch.
4. Unset both settings afterwards.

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
