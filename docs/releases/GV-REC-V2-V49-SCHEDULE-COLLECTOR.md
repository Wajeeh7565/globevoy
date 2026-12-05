# GV-REC-V2-V49 task D: automated schedule collector (AeroDataBox adapter), built and tested offline

**Status:** code, tests, an infrastructure template and a pilot plan.
- No AeroDataBox request was made and no subscription was bought.
- No infrastructure was deployed, and no provider data was uploaded or committed.
- Collection needs `SCHEDULE_COLLECT=on`, an operator approval (`--run --approved-by --plan`) and a request cap. Without all three it is a dry run.

## 1. Why
**Price sources give prices only.** The Ignav calendar and Travelpayouts carry no flight times, flight numbers or operators. The V48 winter check found price-fresh cells with no schedule behind them (for example YYZ→YWG on 12 January).

**Schedules are the input for:**
- Mehdi's flight-intelligence strategy: connectivity, convenient times and operating carriers, independent of price;
- the calendar plan's connectivity score (task B).

## 2. The owner's manual sample (YYZ, 12 January 2027)
**As reported by the owner:**

| Item | Count |
|---|---|
| Records | 426 |
| Destination airports | 123 |
| Airline identities | 37 |
| Countries | 49 |
| Records with codes and UTC timestamps | 410 |
| Incomplete records | 16 |
| Local-time discrepancies | 57 |
| Explicit operator records | 62 |
| Unknown codeshare status | 364 |
| Exact duplicate keys | 0 |
| Tier 2 airport-wide requests | 3 |

**Validated on the owner's original files (4 December 2026).** The owner supplied the three original responses (00:00–08:00, 08:00–20:00 and 20:00–24:00 Toronto time; 51 + 302 + 73 departures). They stay in the owner's local folder, outside Git; nothing was uploaded and no request was made.
- `--quality --owner-manifest <file>` reads them in place. The manifest gives each file's local window; nothing is copied.
- **All ten reported counts are reproduced exactly:** 426 records, 123 destination airports, 37 airlines, 49 countries, 410 complete, 16 incomplete, 57 local-time discrepancies, 62 explicit operators, 364 unknown codeshare status, 0 duplicate keys.
- **0 rows lie outside their stated window.** The UTC windows are half-open and contiguous: 05:00–13:00, 13:00–01:00 and 01:00–05:00.
- **The 16 incomplete records** all lack an arrival airport (`missing-arrival`).
- **The 57 discrepancies are one provider error.** Every one is an arrival local time exactly 60 minutes ahead of the time computed from UTC. They are all in three zones: America/Edmonton (26: YEG, YYC, YMM), America/Vancouver (21: YVR, YLW, YXX) and America/Winnipeg (10: YWG). Every record to those airports is affected. UTC is right: block times computed from it are plausible (YVR 5 h 23 min, YYC 4 h 30 min, YWG 2 h 49 min). The provider's local times for those zones are therefore not used.
- **Operations:** 410 operations, 61 with an explicit operator. The sample has no `IsCodeshared` listings, so codeshare grouping did not merge any records.

**Codex's adapter on the same packet** (`owner-schedule.cjs`, commit `af1adf2`, unchanged):
- It accepts 387 rows: 53 `published` (operator known) and 334 `provider-timed`.
- It rejects 39 rows as unresolved endpoints: the 16 with no arrival airport, and 23 flights to 12 airports with no planner market (below).
- It flags 55 rows with clock problems. These are the 57 above, minus the YMM and YXX flights it rejected. It finds 0 conflicts.

**Destination identity** (123 airports):
- 89 belong to eligible markets.
- 22 belong to registry markets that are not eligible.
- 12 have no planner market. They are listed, not guessed:
  - Canada: YSB, YTS, YXU, YAM, YQG, YMM, YQY, YXX;
  - CMH (Columbus);
  - sun destinations: LIR (Liberia, Costa Rica), POP (Puerto Plata) and HUX (Huatulco).
- 12 eligible markets are served from YYZ through an airport other than the registry's preferred one, for example NYC through LGA and EWR, ORL through MCO, DTT through DTW, ROM through FCO, and PEK through PEK (the preferred airport is NAY, which is closed).

Route-level aggregates are in the shared notes (`gv-v49-adb-yyz-20270112-coverage.json`), outside Git; they hold no per-flight rows.

**What the sample implies for design:**
- **85% of records have no codeshare status.** Operations can therefore rarely be tied to an operating carrier. The collector groups listings with identical endpoints and UTC times into one operation and marks its operator as unresolved. It never picks one.
- **13% of records have a local time that disagrees with the UTC time.** UTC is kept as the truth. The provider's local time is kept as given and flagged, never corrected silently.
- **4% of records are incomplete.** They are kept and labelled, for example `missing-arrival`, and never read as a missing route.

## 3. What was built
| Part | File | Role |
|---|---|---|
| Adapter | `backend/services/providers/schedules/aerodatabox/aerodatabox-fids.js` | See below |
| Collection layer | `backend/services/domain/schedules/schedule-collector.js` | See below |
| Normaliser | `backend/services/domain/schedules/schedule-normalize.js` | See below |
| Operator command | `ops/schedules/collect-schedules.cjs` | Dry run, plan and cost, `--run`, `--quality`, `--packet`, `--purge`. Writes only under `.cache/schedules/`; there is no upload |
| Infrastructure template | `ops/schedules/schedule-storage-template.yml` | Not deployed. See section 5 |
| Tests | `tests/backend/schedule-collector.test.cjs` (9 tests, registered) | See below |

**Adapter:**
- builds the airport-wide FIDS request for an absolute local date and time range: `/flights/airports/iata/{IATA}/{from}/{to}`, both directions, codeshares included, cargo and private flights excluded;
- enforces the 12 h maximum and https;
- maps replies to the provider-independent movement shape.
- Units per call and the price of a unit come from the plan and are never assumed.

**Collection layer:**
- plans 12 h local windows, split where a daylight-saving change would make one longer than 12 h;
- keeps a ledger that counts requests, units and US$ separately, by UTC month;
- applies caps on all three, checked before every send including retries. A money cap refuses to send when the price is unknown;
- has a kill switch, `SCHEDULE_COLLECT_KILL=on`, checked before every send;
- applies a rate limit;
- retries up to 2 times for 429, 5xx and transport errors only;
- resumes from the ledger;
- reports coverage per airport-day: complete, partial or missing.

**Normaliser:**
- checks UTC instants and IANA time zones, and computes local wall times;
- flags provider local times that disagree;
- flags missing arrivals and implausible durations (under 20 min or over 20 h);
- assigns carrier roles: operating, marketing or unknown;
- dedupes exact duplicate keys, keeping the latest provider revision;
- groups codeshare listings into operations;
- produces the quality statistics in section 2;
- gives route evidence as `observed`, `not-observed-in-covered-windows` or `not-covered`. **There is no "does not operate" outcome.**

**Tests cover:**
- the URL;
- DST windows;
- normalisation and codeshare grouping;
- dry run by default;
- kill switch and caps;
- retries;
- resume;
- empty windows treated as coverage, not absence;
- the packet format;
- the template's guarantees.

## 4. Coordination with Codex
**Codex's branch `codex/gv-v49-schedule-offline`** (`owner-schedule.cjs`) already turns owner captures in the `gv-adb-offline-v1` packet into planner schedule evidence.

**This collector feeds it:**
- `--packet` writes exactly that format: `airports[]` with planner market, IANA zone and identity source, and `captures[]` with the original response, `fetchedAt` and the authorized UTC window.
- Codex's adapter is used unchanged. There is one normaliser for the planner (Codex's) and one quality report for collection (this one), over the same captures.

**Identity rules shared with Codex:**
- YYZ belongs to market YTO.
- Airports are physical codes.
- A destination airport with no planner market is listed as unresolved, not guessed. Codex then rejects its flights as unresolved endpoints.

**Schema points to confirm with Codex before Pilot 1** (points 1 and 3 hold on the owner sample: unknown status rows are `provider-timed`, and 0 rows fall outside their windows):
1. Codex keeps rows with no `codeshareStatus` as `provider-timed` (operator unknown), and this report counts them as `unknownCodeshare`. Both treat them as unconfirmed operations.
2. Codex excludes `IsCodeshared` rows from frequencies. This collector keeps them as listings of an operation. Both avoid double counting.
3. Windows are half-open in UTC (`[start, end)`), and the provider's local range ends one minute before the next window.

## 5. Storage, retention and licensing
**Local by default.** Captures stay under `.cache/schedules/` on the operator machine. Git ignores the folder.

**Each capture records its licence:**
- provider, plan ID and approver;
- purpose: `internal-planning`;
- `redistribution: false`;
- `retainUntil`, 90 days by default.

`--purge` deletes expired captures.

**AWS (template only, not deployed):**
- **Bucket:** private, TLS only, encrypted and versioned.
  - `raw/` expires after 90 days.
  - `normalized/` expires after 365 days.
  - Old versions expire after 7 days.
- **Cap counter:** a DynamoDB table.
- **Collector policy:** limited to those prefixes, that table and one key secret, with **no delete permission** and no compute or schedule.

**Not permitted until approved:**
- uploading provider data to AWS;
- sharing raw rows with anyone outside the team, or in chat or Git.
- The AeroDataBox terms for storage and internal derived use must be confirmed first.

## 6. Pilot plan and cost
**Units and price:**
- A call is a Tier 2 call. The units per Tier 2 call and the unit price depend on the owner's plan, so the tables show requests and units at 2 units per call. **Confirm the 2 units per call against the plan.**
- Money is units × the plan's unit price. The command prints it once `--usd-per-unit` is given and refuses a money cap without it.

**Window count:** 12 h windows give 2 requests per airport-day, in both directions. The owner's manual sample used 3 requests for one day.

| Pilot | Scope | Requests | Units (at 2) | Run time at 1 request/s | Pass criteria |
|---|---|---:|---:|---|---|
| 1 | YYZ, 7 days (e.g. 12–18 Jan 2027) | **14** | 28 | ~15 s | All 7 days complete. Quality counts within 10% of the manual sample for 12 January. The Codex packet loads with no unresolved YYZ endpoint |
| 2 | YYZ + 10 gateways (LIS, OPO, MAD, BCN, AGP, CMN, FCO, CDG, LHR, AMS), 7 days | **154** | 308 | ~3 min | ≥ 95% of airport-days complete. Return directions are visible (gateway→YYZ). Unresolved airports are listed |
| 3 | Up to 100 airports (eligible gateways ranked by the calendar plan's connectivity), 7 days | **1,400** | 2,800 | ~25 min | Same as Pilot 2, plus the cost per new route against Ignav and Travelpayouts coverage |

**Refresh:** schedules change slowly, so a 7-day sample every 4 weeks is enough for planning. That is about 1,400 requests a month at Pilot 3 scale. Daily full coverage would be about 6,000 a month and is not proposed.

**Runbook for Pilot 1 (after approval):**
1. Run the dry run and confirm 14 requests.
2. Run `SCHEDULE_COLLECT=on ADB_API_KEY=… node ops/schedules/collect-schedules.cjs --airports YYZ:America/Toronto --from 2027-01-12 --to 2027-01-18 --units-per-call 2 --usd-per-unit <plan> --max-requests 20 --max-usd <cap> --run --approved-by <owner> --plan <id>`.
3. Run `--quality`, then `--packet`.
4. Codex runs `owner-schedule.cjs` on the packet.

**Rollback:**
- `SCHEDULE_COLLECT_KILL=on`, or unset `SCHEDULE_COLLECT`.
- Delete `.cache/schedules/`.
- Nothing in production reads these files.

## 7. Owner decisions
1. The AeroDataBox plan: units per Tier 2 call, unit price, and the monthly unit allowance.
2. Written confirmation of the storage and internal-use terms.
3. Approval of Pilot 1: 14 requests, with a cap.
4. A separate approval later to deploy the template and allow uploads.
