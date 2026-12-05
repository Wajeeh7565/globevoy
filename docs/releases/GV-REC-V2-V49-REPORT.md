# GV-REC-V2-V49: data coverage, provider reliability and infrastructure (consolidated report)

**Date:** 4–5 December 2026 (UTC). **Baseline:** production V48 (Lambda version 48, `main` `e11f3a2`).

**What was not done in V49:**
- no production change or deployment;
- no provider activated;
- no paid request (the AeroDataBox sample was supplied by the owner);
- no quota, budget, retention or setting change;
- no implementation PR merged.

Every item below is offline work, ready for review or approval. The release candidate is `release/v49-rc` (see `GV-REC-V2-V49-RELEASE-CANDIDATE.md`).

## 1. Deliverables
| Task | PR | Head | Contents |
|---|---|---|---|
| A. V48 audit | #265 `docs/v48-coverage-audit` | `0366a08` | Market-code reconciliation (412 markets: 205 two-way, 44 outbound only, 163 no usable fare); final review adds fares filed under city codes (section 6) |
| A. V48 record and roadmap | #266 `docs/roadmap-v48` | `47757f2` | Every trip labelled V1 or V2; V49 milestone and status, with the corrections in this report |
| B. Calendar coverage plan | #269 `feat/v49-calendar-gap-manifest` | `410c319` | Exact job lists, guard-respecting execution, December and January options; 10 + 20 tests |
| C. Nuitée audit, fix and experiment | #270 `feat/v49-nuitee-rate-deadline` | `e42097c` | `NUITEE_RATE_DEADLINE` (off by default), per-stay availability counts, the 8 s experiment tool and design; 15 tests |
| D. Schedule collector | #271 `feat/v49-schedule-collector` | `5ab93b9` | AeroDataBox adapter, normaliser, owner-capture intake; validated on the owner's sample; 10 tests |
| Agoda city keys | #276 `fix/v49-agoda-metro-keys` | `3512a64` | Hotel-supply lookup by stable city ID for six markets; 5 tests |
| Balanced archive integration (Codex) | #273 `codex/gv-v49-archive-integration` | `507a7cf` | Two team-only switches, both off by default; no selector. Reviewed (section 5) |
| Offline archive and selector (Codex) | #267 `codex/gv-rec-v2-v49-offline` | — | Offline replay only. Not in the release candidate |
| E. SerpApi | #248, #262 | `c277e41`; `f71875e` | Guards re-checked; permission record awaited; disabled |
| Report | #272 `docs/v49-report` | this commit | This file |

## 2. Coverage: current and proposed (Toronto, 412 eligible destination markets)
| Evidence | Now (4 December) | After set A of the calendar plan (proposed) |
|---|---|---|
| Two-way fare evidence | 205 | up to 412 (207 more), January–March 2027 |
| Outbound only | 44 | 0 (returns collected, never mirrored) |
| No usable Toronto fare | 163: 154 with no evidence under any code; 3 under an airport alias; 6 under a city code (section 6) | 0 at the request airport; 21 markets have more airports, which stay uncovered |
| Hotel supply (Agoda, ≥ 5 good 3–4-star hotels) | 338 by market code | Montreal, Beijing, Shanghai, Washington and Reykjavik gain their supply with #276 |
| Hotel planning level (Price Index) | 295, all expiring 2 January 2027 at 04:56 UTC | unchanged; owner decision (section 8) |
| Live hotel evidence (learned) | 100 | grows only through live checks |
| Flight schedules | none stored | owner's one-day YYZ sample (offline); Pilot 1 proposed |

## 3. Costs, quotas and the ledger
**Ignav ledger, read on 5 December UTC (read-only):**
- billing for the month 1,211 requests (US$2.42);
- calendar purpose 90 of 100; daily on 4 December 475 of 670.
- Settings: `IGNAV_QUOTA_BILLING` 10,000 (US$20, above the US$10 dashboard limit), `IGNAV_QUOTA_DAILY` 670, `IGNAV_QUOTA_PURPOSE_CAPS` `calendar:100`.

**Calendar execution, corrected.** The first plan assumed batches of 300 per invocation. The real limits are:
- the Lambda timeout of 90 s;
- the local guard of 60 requests a minute and 1,000 an hour per instance;
- the daily cap of 670.

A guard refusal stops the invocation. The plan now sends exact job lists of 50 per invocation, about 70 s apart, at most 400 a day, keeping 270 a day for live checks.

| Option | Requests | US$ | Markets | Invocations and days |
|---|---:|---:|---:|---|
| December (small), January departures only | 300 | 0.60 | 169 | 6 invocations, 1 day; needs `calendar:390` for December; billing after: 1,511 (US$3.02) |
| January (full), set A | 1,106 | 2.21 | 207 | 23 invocations over 3 days (400, 400, 306); 394 left for refresh in January |
| January, after the December option | 806 | 1.61 | 207 | 694 left for refresh (about 159 a week) |
| February fill (sets C and B) | 635 | 1.27 | 234 | within `calendar:1500`; 865 left for refresh |

- **Set C, read from the store.** Of 601 cached returns: 230 fresh, 40 stale, 331 missing. By month: January 121 present and 77 missing; February 85 and 113; March 64 and 141.
- **Proposed quota:** billing cap 4,750 (US$9.50, under the US$10 limit), `calendar:1500`, about 3,250 left for live checks and booking links.
- **Request airports.** Ten registry preferred airports are closed, have no airline service or lack Toronto service (section 6). The plan requests the market's main airport instead (PEK, DSS, DTW, OTP, MCO, PVG, FCO, MXP, EZE, TFS), only from the market's own airports. The registry is unchanged.

**Nuitée:** rate searches add no spend. The experiment is capped at 320 Nuitée sends and 160 Ignav requests (US$0.32). Price Index: no recollection proposed.

**AeroDataBox:** the owner's sample needed no request. Pilots: 14, 154 and 1,400 requests (Tier 2; units and price from the owner's plan).

## 4. Verified findings
- **Price Index:** 467 summaries are 467 distinct cities (295 eligible). Production `PRICE_INDEX_RETENTION_DAYS` is unset, so the default 35 days applies. All 467 were rewritten on 28 November 2026 at 04:56 UTC and **all expire on 2 January 2027 at 04:56 UTC**. The earlier "1 January" date is corrected.
- **Nuitée timeouts:** V48 rate replies cluster at 9.5–11.3 s, just above the provider's 10 s search limit, which explains the three 12 s client aborts.
- **Owner's AeroDataBox sample (YYZ, 12 January 2027, three original responses, 426 departures):**
  - The collector's normaliser reproduces all ten owner counts: 426 records, 123 destinations, 37 airlines, 49 countries, 410 complete, 16 incomplete, 57 local-time discrepancies, 62 with an operator, 364 unknown codeshare status, 0 duplicates. 0 rows fall outside the stated windows.
  - **All 57 discrepancies** are provider arrival local times exactly 60 minutes ahead in the Edmonton, Vancouver and Winnipeg zones. UTC is correct. Wall times must be computed from UTC.
  - **Destination identity:** 89 airports map to eligible markets, 22 to registry cities that are not eligible, and 12 are unresolved (CMH, HUX, LIR, POP, YAM, YMM, YQG, YQY, YSB, YTS, YXU, YXX).
  - Codex's intake accepts 387 rows and rejects 39 (16 with no arrival airport, 23 to the 12 unresolved airports), with 55 clock corrections and 0 conflicts.
  - **Price-independent discovery:** 11 eligible markets have departures but lack two-way fare evidence. YUL, DCA, ATL, PEK, CTG, KEF, PVG and TLV have no evidence; SAL, MID and SAN are outbound only.
  - **Frequency (operations that day per destination):** 1 → 50; 2 → 24; 3–4 → 24; 5–9 → 15; 10 or more → 10. One day only, so weekly frequency is unknown.
  - 87 of 412 eligible markets are observed. Not observed never means not operated.
- **Agoda keys:** fixed in #276 (section 6).

**Assumptions still to verify:** 0.7 s per calendar request at concurrency 4; 2 AeroDataBox units per call; the 270-a-day live reserve; that an 8 s Nuitée limit keeps hotel coverage (the experiment tests this).

## 5. Reliability and integration
**Nuitée 8 s deadline experiment** (#270, prepared, needs approval):
- **Design:** ABBA, 4 fixed Toronto queries per block, 16 searches, 8 per arm.
- **Measured from analytics counts only:** timeouts, hotels and usable offers per stay, priced stays, verified itinerary success, Nuitée and search latency.
- **Decision rule:** accept only if coverage holds (median hotels per stay ≥ 95% of control and 10th percentile ≥ 90%; median usable offers ≥ 95%; no more zero-hotel stays) as well as timing. Faster replies never offset lost coverage. With fewer than 8 searches or 20 stays per arm, the verdict is "insufficient evidence".
- **V48 baseline (control):** 6 searches, 30 sends, 3 timeouts; 19 of 22 stays priced; 5 of 6 searches verified; Nuitée p50 10.0 s, p90 11.3 s.

**Balanced archive** (Codex #273, reviewed):
- `PLANNER_V2_BALANCED_ARCHIVE_SHADOW` and `_TEAM`, explicit `on` only, for verified team only. Both are off by default.
- The trial is bounded at 650 ms. It falls back to V48 on truncation, price-floor or shape loss, higher sends or an error.
- No selector import or switch: the experimental verification selector stays out of runtime.
- **Checks:** with both switches off, the hands-on V2 output is byte-identical to `main` (and also with shadow on for a non-team request). Its own 3 tests and the backend group (79 commands) pass.
- **Review points:** the deadline is cooperative, so measure overage in shadow. Shadow doubles planner CPU for team searches.

## 6. Data-quality issues
1. **Agoda supply keys (fix in review, #276).** Six markets were filed under YMQ, BJS, SHA, WAS, REK and DKR. Montreal moves from rank 387 to 65 of 443, Reykjavik from 388 to 17; the opportunity world grows from 375 to 380 cities. Dakar has only one good hotel, so it stays excluded. Saint-Louis (Senegal) no longer borrows Dakar's hotels. Eleven other markets have no summary entry at all and need a summary rebuild.
2. **Fare-side city codes (not fixed).** Toronto fares for YUL, DCA, PEK, KEF, HBE and XIY are filed under YMQ, WAS, BJS, REK, ALY and SIA, all outbound only. Three more markets have fares under an airport alias (CTU, ASR, SHA). The optimizer and V2 read by market code, so these are dropped; production usability is unchanged at 163 without a fare. This needs its own change, off by default, with an offline replay. #276 does not change Toronto fare-map output for this reason.
3. **Registry preferred airports.** PEK→NAY (closed 2019), DSS→DKR (closed to airlines 2017), DTT→DET and BUH→BBU (no scheduled service), ORL→Orlando Executive, and others that are secondary (PVG→SHA, ROM→CIA, MIL→BGY, BUE→AEP, TCI→TFN). The calendar plan overrides these for requests; the registry needs a reviewed fix.
4. **Price Index expiry.** All 467 summaries expire together on 2 January 2027.
5. **Nuitée city mapping.** There is none; every live search resolves the city by name.
6. **Provider schedule local times.** 13% of the owner's sample disagree with UTC (section 4).

## 7. Outstanding supplier permissions
| Supplier | Needed | Status |
|---|---|---|
| Ignav | Storing and reusing cheapest-date responses internally at the proposed scale | Not recorded in writing in the repository |
| Nuitée | Storing Price Index summaries; storing static hotel IDs; overage terms for rate searches | No written confirmation in the repository |
| AeroDataBox | Storage on GlobeVoy infrastructure; internal derived use; retention | Not confirmed. The owner's sample stays local, outside Git |
| SerpApi | The written scope in `GV-SERPAPI-V2-INTEGRATION.md` section 4 | Grant reported, not supplied |

## 8. Owner decisions
1. **Ignav:** choose the December option (300, US$0.60, with `calendar:390` for December) or not; approve January set A (806 or 1,106 requests); set `IGNAV_QUOTA_BILLING` to 4,750 and `calendar:1500` from January; approve the refresh policy.
2. **Nuitée:** approve the 8 s experiment (16 searches; at most 320 Nuitée sends and 160 Ignav requests). Decide before 2 January 2027 whether Price Index summaries expire or are retained; retention needs written terms, and no new requests are proposed.
3. **AeroDataBox:** confirm units, price and storage terms; approve Pilot 1 (14 requests).
4. **SerpApi:** supply the written permission.
5. **Release candidate:** approve merging the V49 PRs (section 9). Approve the Agoda fix deployment separately: it is the only change that is on by default.
6. **Balanced archive:** approve a shadow window in a team-only lane, or leave both switches off.

## 9. Deployment and rollback
See `GV-REC-V2-V49-RELEASE-CANDIDATE.md` for the integrated branch, combined regression results and exact steps. In short:
- **Docs and ops tooling** (#265, #266, #269, #271, #272): merging deploys nothing at runtime.
- **Agoda keys (#276):** active on deploy. Rollback: `FARE_MAP_AGODA_CITY_KEYS=off`, or publish version 48.
- **Nuitée (#270):** inert until `NUITEE_RATE_DEADLINE=on`. Rollback: unset it.
- **Archive (#273):** inert until a switch is `on`. Rollback: switch it off.
- **Calendar collection:** separate from any deployment; run only with the approved option and settings. `IGNAV_QUOTA_KILL=on` stops all Ignav spending at once.

## 10. Checks
- `npm run test:repo` passes on every branch.
- **Backend group:** 79 commands on #269, #271, #273 and #276; 81 on #270.
- **New or changed tests:** calendar plan 10 and Ignav calendar 20; Nuitée deadline 7, audit 2 and experiment 6; schedule collector 10; Agoda keys 5; archive rollout 3.
- **One existing assertion replaced (#276, for review):** `planner-v2-hands-on-fixes.test.cjs` compared the minimum of two different top-12 trip sets. It now checks every leg exactly.
- **Release group:** `production-config.test.mjs` fails locally on every branch, including unmodified `main`, because `web/node_modules/typescript` is not installed in these worktrees. It is not a regression.
- **CI:** green on all heads at the time of writing, except those just updated, which re-run.
