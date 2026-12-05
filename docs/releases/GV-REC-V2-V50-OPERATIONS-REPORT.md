# GV-REC-V2-V49/V50: deployment, data coverage and provider readiness

5 December 2026.

**What changed in production:** only the V49 deployment (Task A).

**Not done:**
- no other merge or deployment;
- no experiment activated;
- no paid collection;
- no quota change.

**Pull requests:** the code changes are in three separate PRs (section 8).

## 1. Deployment (Task A)
| | Value |
|---|---|
| Release | PR #277 merged; `main` `f651da3`, the same tree as the release candidate `47e4013` |
| Package | 4,516 files; SHA-256 `+jn7emls2H7TGTcjH3lN41P/kqYDk80Hw0EXXfUzHSE=` (7 files added and 12 changed against V48; settings file unchanged) |
| Lambda | `globevoy-recommendations` **version 49** = `$LATEST`, the same code hash. Runtime `nodejs:24.mainline.v139` |
| Rollback point | Version 48, `WkN5zPm0zSFbLVyRFYuZulVcchVS0k62HCCBLf6Du/A=` (versions 44–47 also kept) |
| Configuration | 68 keys, settings hash `0a59baf82da55676`, unchanged |
| Still off | `NUITEE_RATE_DEADLINE`, the balanced-archive settings, `IGNAV_CALENDAR_COLLECT`, `PLANNER_V2_DATE_PASS` and SerpApi |
| Agoda city-key fix | On (default) |
| Re-checked | 06:31 UTC: configuration identical to the post-deploy capture |

**Smoke test** (guest, Toronto, C$2,500, 1 adult, 06:11 UTC):
- **Result:** Halifax, 8–13 January 2027, C$908, all live (WestJet nonstop both ways, a 4-night hotel).
- **Search:** 17.7 s; 314 MB memory; no errors or timeouts; `algorithmVersion` `main-f651da3`.
- **Live checks:** 5 checks, 1 trip shown and 2 rejected by the business/date guard.
- **Ignav:** 12 sends, all HTTP 200, 3.1–6.1 s, about US$0.024.
- **Nuitée:** 3 sends, all HTTP 200, no timeouts. Three priced stays with 19, 20 and 13 hotels.

No regression was seen, so there was no rollback.

## 2. Coverage (Tasks B and D)
**Data:** a read-only refresh of the Toronto fare keys at 06:35 UTC (counts only), under production eligibility.

| Production scope, 412 markets | 4 Dec | 5 Dec | 5 Dec with city-code identity (PR #280) |
|---|---:|---:|---:|
| Two-way | 205 | 202 | 203 |
| Outbound only | 44 | 45 | 52 |
| No usable fare | 163 | 165 | 157 |

- **The identity fix adds:** outbound evidence for YUL, DCA, PEK, KEF, HBE, XIY and TFU, and an observed return for PVG (filed under SHA). No return is mirrored.
- **Outside the eligible set (5 Dec):**
  - 45 estimate-only registry cities have two-way fares (40 on 4 December);
  - 98 dynamic candidates have a return (83 on 4 December).

  Row lists are in the Codex handoff (section 6).

## 3. Ignav manifest and spend (Task D)
**Ledger** (read-only, 06:31 UTC):
- billing month 1,223 (the 1,211 baseline plus 12 smoke-test sends);
- today 12;
- calendar purpose 90.

**Manifest:** rebuilt with the airport corrections (PR #281), fresh fare keys and fresh store-return checks. The fixture's calendar cells are from 4 December.

| Option | Requests | US$ | Markets | Months |
|---|---:|---:|---:|---|
| December small | 300 | 0.60 | 170 | Jan 2027 |
| January full (core, set A) | 1,117 | 2.23 | 210 | Jan–Mar 2027 |
| January after December | 817 | 1.63 | 210 | Jan–Mar 2027 |
| February fill | 751 | 1.50 | 247 | Feb–Mar 2027 |

- **Other sets:** set B 482; store checks 588; Travelpayouts upgrades 253; intercity 240.
- **Pacing:**
  - 50 requests per invocation, at 70 s spacing (under 60 a minute);
  - about 9 s per invocation, inside the 90 s timeout;
  - at most 400 a day, keeping 270 of the 670 daily cap for live checks.
- **Targeting:** ordered by connectivity, interests, accommodation and multi-city usefulness, not price.
- **No collection was run.**

**Quota reconciliation (owner decision):**

| Production setting | Value | Note |
|---|---|---|
| `IGNAV_QUOTA_BILLING` | 10,000 | US$20 at US$0.002. **Above the US$10 dashboard limit** |
| `IGNAV_QUOTA_PURPOSE_CAPS` | `calendar:100` | 10 calendar requests left in December |
| `IGNAV_QUOTA_DAILY` | 670 | |

- **Brief's assumption:** the brief assumes 4,750 and `calendar:1500`.
- **To honour the dashboard limit:** set the billing cap to 4,750 or lower (5,000 at most).
- **To run any option:** raise the calendar cap. That needs about 390 for the December option, and at least 1,117 in January.
- **Not changed:** neither setting.

## 4. Accommodation (Task E)
**Details:** `GV-REC-V2-V50-ACCOMMODATION.md` (PR #282).

- **The 11 markets:**
  - Alexandria (ALY) and Medan (MES) are mapped to their summary rows;
  - Xi'an's SIA row is too weak to use (no ratings, 29 reviews);
  - Bergamo appears only under Milan;
  - the other seven have verified Agoda cities but no summary row, so they need a rebuild from the feed export.

  Nothing was fabricated.
- **The six-city fix:** confirmed in version 49. Montreal, Beijing, Shanghai, Washington, Reykjavik and Dakar now find hotel supply.
- **Nuitée 8 s experiment:** ready, and V49 is already logging the control-arm counts (hotels, offers, usable offers, priced stays, timeouts and verified success).
- **Price Index:** the rows collected on 28 November expire on 2 January 2027 (35-day TTL). Whether this matches the permitted retention is for the owner to confirm.

## 5. AeroDataBox (Task F)
### Timezone revalidation
- **Authoritative rules:** IANA tzdb 2026f (27 October 2026) puts three zones on permanent time:

| Zone | Offset | Release |
|---|---|---|
| America/Vancouver | −07 | 2026b |
| America/Edmonton | −06 | 2026c |
| America/Winnipeg | −05 | 2026e |

- **Local runtime:** Node 24.15.0 carries **tzdata 2026a**, which still applies winter standard time in all three zones.
- **Result on the 426-record sample (836 timestamps):**
  - under 2026a, 779 match and 57 differ by exactly 60 minutes (Vancouver 21, Edmonton 26, Winnipeg 10);
  - under 2026f, all 836 match.
- **Verdict:** the provider's local times are correct, and the discrepancies came from the outdated tzdata. This agrees with Codex PR #275.
- **AWS runtime:** the tzdata of `nodejs:24.mainline.v139` cannot be read without running code there.
  - **Proposal:** in the next release, log `process.versions.tz` once at initialisation.
  - Until then, treat locally computed wall times in these zones as suspect.
- **Customer impact:** none seen. Only the schedule normaliser converts UTC to local time; customer flight times come from the fare providers.
- **Correction to the V49 note:** it advised treating provider local times as untrusted. That should now read: prefer the provider's local time when it is consistent with UTC and current tzdata.

### Normalised schema (426 rows)
- All 23 fields are present on every row.
- The 16 incomplete rows lack only arrival data.
- `fromCountry` and `providerUpdatedUtc` are always null.
- `carrierRole` is unknown for 364 rows; the operator is known for 62.

### 7-day Toronto pilot and targeted plan (ready, not run)
**Pilot:** YYZ departures and arrivals, 3 time windows a day for 7 consecutive days (about 42 requests). Arrivals cover the return direction.

**Targeted sampling:**
- **Long-distance gateways:** for example LHR, CDG, FRA, AMS, LIS, MAD, IST, DXB, DOH, ICN, NRT/HND, MEX and BOG. Sample their departures to Group 1 and Group 2 onward cities.
- **Dates:** the same January–March 2027 dates as the fare manifest, so schedules and fares match.
- **Seasons:** one weekday and one weekend day a month, plus one summer sample.
- **No seasonal frequency from one day.**

**Carriers:** separate operating and marketing carriers with `codeshareStatus`, and de-duplicate codeshares by departure time and aircraft.

**Needs owner confirmation first:** units per request (the airport departures/arrivals endpoint), plan cost, rate limits, retention and commercial-use terms. No purchase, collection or upload was made.

## 6. Codex handoff (Task G)
**File:** `gv-v50-codex-handoff.json`, in the shared session notes, outside Git. It contains:
- **Market rows:** 412 market rows with stable `market` and `cityId`, plus:
  - Toronto status off and with city codes;
  - `statusValidUntil` (evidence time plus 7 days);
  - the provider city code and airport correction;
  - the request airport and calendar jobs by tier;
  - the Agoda summary key.
- **Corrections:** the metro and airport corrections, with the rejected codes.
- **Lists:** 45 estimate-only cities with two-way fares and 98 dynamic candidates with returns.
- **Other evidence:** the manifest options, ledger and coverage, and the schedule revalidation (counts only).

**Excluded:** prices, Nuitée data, hotel price memory, the Price Index, raw AeroDataBox records, credentials and customer identifiers.

**Limitations:**
- Date-pass (`D#`) partitions were not refreshed, because the date pass is off.
- The calendar cells are from 4 December.

## 7. Experiments (Task H): ready, one at a time
Run **at most one** at a time. Each needs its own owner approval.

| Experiment | Permission scope | Cost ceiling | Stop at once if | Success | Rollback |
|---|---|---|---|---|---|
| **Nuitée 8 s deadline** | Set `NUITEE_RATE_DEADLINE` in ABBA blocks (16 team searches) | Ignav ≤ 160 requests (US$0.32); Nuitée ≤ 320 sends (rate search listed as free) | Zero-hotel stays rise more than 2 points, any 5xx increase, or verified success drops in the first B block | The coverage checks in the V49 report, section 4a (hotels, offers, empty stays, priced stays, verified success), **and** faster p90 or fewer timeouts | Unset the setting |
| **Date pass** | `PLANNER_V2_DATE_PASS=on` (team V2 only); reads already-collected `D#` partitions, at most 24 a search | DynamoDB reads only; no provider calls | A team search slower than 30 s at p90, or fewer verified trips | More V2 price-evidence rows and more departure dates, with verified success no lower (V48 phase C: 36,998 rows, 4 of 4 checks) | Unset |
| **SerpApi 9-request pilot** | 9 SerpApi Google Flights requests for named routes, from an operator tool only, never the customer path | 9 requests on the owner's plan (price not verified here) | Any error or terms concern | Each result compared with the Ignav fare for the same route and date; recorded as agreement, not as prices | None needed: no setting changes |
| **AeroDataBox expansion** | The 7-day YYZ pilot, then gateway samples (section 5) | About 42 requests for the pilot; units and price to be confirmed | Units used above the approved number, or a terms concern | Schedules for all fare-manifest months, with return and onward coverage per gateway | Stop collecting; raw data stays local |
| **Ignav targeted calendar** | One manifest option (section 3) via `IGNAV_CALENDAR_COLLECT` operator events | The option's request count (for example 300 = US$0.60), after the quota reconciliation | Ledger above the approved count, 60 a minute reached, or the daily reserve below 270 | Markets moving from outbound-only or none to two-way, measured with the same coverage script | Unset `IGNAV_CALENDAR_COLLECT`; the collected rows are ordinary fare evidence |

## 8. Pull requests
| PR | Content | Default effect | Checks |
|---|---|---|---|
| #280 `fix/v50-metro-fare-identity` | Fares under provider city codes | Off (`FARE_MAP_METRO_FARE_IDENTITY`) | Repository and backend groups pass; 7 new tests |
| #281 `fix/v50-airport-identity` | Primary-airport corrections and calendar request identities | On once deployed (`ROUTE_AIRPORT_CORRECTIONS=off` to roll back) | Repository and backend groups pass; 6 new tests |
| #282 `fix/v50-agoda-city-keys` | Two more Agoda summary keys, and the accommodation report | On once deployed (`FARE_MAP_AGODA_CITY_KEYS=off` to roll back) | Repository and backend groups pass |

None is merged. Merging or deploying needs separate approval.

## 9. Owner decisions
1. **Quotas:** reconcile the Ignav billing cap (10,000) with the US$10 limit, and set the calendar purpose cap for the chosen manifest option.
2. **Pull requests:** merge and deploy #281 and #282 (behaviour changes on by default). #280 is inert until its setting is used.
3. **Activation:** `FARE_MAP_METRO_FARE_IDENTITY=v2` once calendar returns exist for the newly covered markets.
4. **Durham and Raleigh on RDU:** this applies under local defaults only.
5. **Xi'an:** whether to use its weak Agoda summary row.
6. **Agoda feed:** supply the feed export again so the summary can be rebuilt for the seven missing cities.
7. **Price Index retention:** confirm that 35 days is permitted.
8. **AeroDataBox:** confirm units, cost, rate limits, retention and commercial terms before the pilot.
9. **Runtime tzdata:** add the one-line `process.versions.tz` log to the next release.
10. **Experiments:** choose the first one to run.
