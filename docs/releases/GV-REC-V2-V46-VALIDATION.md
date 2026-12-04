# GV-REC-V2-V46: release and controlled live validation (4 December 2026)

## 1. Release
- **Code:** `main` `cc59f80` (PR #251, the calendar origin-key fix, and PR #252, V45 documentation), both merged after their CI passed.
- **Package:** `node ops/release/package-backend.cjs --output v46-cc59f80 --enable-production-accounts`.
  - SHA-256 `qktQnvG2QtUK57JKOFM6wTcb33lNKoU95ibi/JveumY=`, 4,507 files.
  - Against the V45 zip, only `services/domain/tours/generated-tour.js` (the fix) and `launch-manifest.json` (build metadata) differ.
- **Deployment:** `update-function-code` with the revision guard (the revision of V45 as `$LATEST`), then `publish-version` with the code hash.
  - Published as **Lambda version 46**. `$LATEST` has the same hash.
  - **Rollback:** version 45 (`MFUBfoojhF…`) and version 44 remain published.
- **Settings checked, unchanged:**

| Setting | Value |
|---|---|
| `PLANNER_V2` (everyone) | unset: V2 is for the team account only |
| `PLANNER_V2_TEAM_MODE`, `PLANNER_V2_TEAM_HYBRID` | `on`, `on` |
| `PLANNER_V2_FLIGHT_CALIBRATION` | `travelpayouts-cached:1.89:0.35` (unchanged) |
| Completion factor | `STAY_COMPLETION_PREFETCH = 0.9` in the code (unchanged) |
| Ignav quota | enabled, monthly; daily 670; billing 10,000; calendar purpose cap 100 |
| Calendar collection | `IGNAV_CALENDAR_COLLECT` unset (off); no schedule enabled |
| SerpApi | `SERPAPI_EXPLORE`, `SERPAPI_DEALS`, `SERPAPI_DISCOVERY` and `SERPAPI_QUOTA_ENABLED` all unset (off) |

- **Calendar resolution:** "Toronto (YYZ)", "Toronto" and "Toronto (YTZ)" all resolve to `YTO`. The stored matrix is `fare-calendar/YTO/matrix.json.gz`.

## 2. Searches
- Three searches on the owner's account: Toronto, one adult, flexible dates, at C$1,500, C$2,500 and C$3,000.
- The team opt-in (`?gvteam=v2`) was confirmed before the first search.
- Run between 07:15 and 07:21 UTC, at least 2 minutes apart.
- **Calendar confirmed after the first search:** it loaded 2,610 cells (0 in V45). The other two searches were then run.
- All three searches ran V2 (`main-cc59f80`, team mode on, prefetch model).
- Read with `ops/planner-v2/validation-report.cjs` (`--baseline` V45). The raw logs stay local in `.cache/`.

**Three searches are a check, not evidence of production readiness.**

### Spend
| | Approved | Used |
|---|---|---|
| Ignav requests | 40 (about US$0.08) | **29 (about US$0.058)**: 6, 12 and 11 |
| Nuitée requests | — | 20 (17 completed, 2 cancelled at the deadline, 1 timed out) |
| SerpApi | 0 | 0 |

## 3. Results
| | C$1,500 | C$2,500 | C$3,000 |
|---|---|---|---|
| Calendar cells loaded | 2,610 | 2,610 | 2,610 |
| Candidates within the limit (1 / 2 / 3 cities) | 19 / 0 / 0 | 94 / 349 / 13 | 6 / 132 / 273 |
| V2 verification order | FLL > YWG | **OPO>MAD** > MEX > CHI > CUN > NYC > BCN | **LIS>MAD>OPO** > FLL > MEX > BCN>LIS |
| V2 live slots | Fort Lauderdale ok, Winnipeg ok | **Porto→Madrid: itinerary guard**; Mexico City ok | **Lisbon→Madrid→Porto: itinerary guard**; Fort Lauderdale ok |
| Other checks | Fort Lauderdale, other dates (V2 #1) ok | Chicago (V2 #3) ok; Casablanca→Málaga (current): itinerary guard; Lisbon (current): time limit | Mexico City (V2 #3) ok; Lisbon→Málaga (current): itinerary guard; Cairo (current): time limit |
| **Shown** | Fort Lauderdale C$1,096; Winnipeg C$815 | Mexico City C$1,551; Chicago C$1,127 | Fort Lauderdale C$1,040; Mexico City C$1,551 |
| Engine of shown trips | V2, V2 | V2, V2 | V2, V2 |
| Budget use | 0.73, 0.54 | 0.62, 0.45 | 0.35, 0.52 |
| Total latency | 14.8 s | 26.7 s (22 s verification deadline) | 25.5 s (22 s verification deadline) |
| Ignav / Nuitée | 6 / 3 | 12 / 8 | 11 / 9 |

- **V2 against current-engine trips:** every trip shown came from V2.
  - At C$1,500 the backend also returned a current-engine Fort Lauderdale trip on other dates. The page showed two cards, and that trip was not among them.
  - The current engine's checks (two multi-city, two single-city) produced nothing shown.
- **Multi-city:** V2 put a multi-city trip first in the live order at C$2,500 and C$3,000, which the missing calendar prevented in V45.
  - Both passed the live flight check, and live flight prices were within 5% of plan.
  - Both were then rejected by the final itinerary guard (`fare-map-final-business-or-date-guard`), so no multi-city trip was shown.

## 4. Comparison with V44 and V45 (C$2,500 and C$3,000)
| Measure | V44 | V45 | V46 |
|---|---|---|---|
| Calendar cells loaded | 0 | 0 | **2,610** |
| Checks / ok | 8 / 4 | 7 / 5 | 10 / 4 |
| Multi-city in V2 slots | 0 of 4 | 0 of 4 | **2 of 4** |
| Multi-city checks / ok | 3 / 1 | 3 / 1 | 4 / 0 |
| Time-limit outcomes | 2 | 0 | 2 |
| Nuitée timeouts | 1 | 0 | 1 |
| Ignav requests | 18 | 16 | 23 |
| Median total latency | 26.3 s | 18.5 s | 26.1 s |
| V2 flights, live / planned | — | 0.44–1.00 (4 trips) | 0.56–1.05 (6 checks; 5 within 5%) |

**Latency and time-limit regression:**
- When the V2 multi-city slot fails, the page has one fewer trip.
- Verification then keeps checking current-engine trips to fill the page until the 22 s deadline, and one check is cut at that deadline (Lisbon at C$2,500, Cairo at C$3,000).
- This regression follows from the guard rejection, not from a separate latency problem.

## 5. The bottleneck: V2's stay lengths against the final itinerary guard
**What happens:** after the live flights, the itinerary is rebuilt with the live dates and checked by `evaluateTour` (`routing/route-feasibility.js`). That check rejected all four multi-city checks: two V2 slots and two current-engine trips.

**Why** (offline, no provider requests: V2 run on the fare map and the calendar, each multi-city trip passed through the same guard):
1. **Two different minimum-night rules.**
   - V2 sets stay lengths from each city's own minimum (`city-catalogue` `minNights`).
   - The guard requires 2, 3 or 4 nights per stop depending on the flight distance and duration into and out of that stop. For example, 4 nights for an ultra-long-haul stop: 6,500 km or more, or 13 hours or more door to door.
2. **Live flights tighten the guard's rule after V2 has chosen.**
   - A one-stop transatlantic flight can exceed 13 hours, which moves a stop from the 3-night tier to the 4-night tier.
   - An overnight arrival removes a night from the first stop.
3. **Measured in the replay at C$2,500 and C$3,000:**
   - only 3 of V2's 9 multi-city candidates pass the guard at the planned dates;
   - 2 still pass after an overnight arrival;
   - the main reason is `insufficient-nights-for-travel-burden`.
   - Examples: Barcelona→Lisbon planned [4, 6] nights fails as [3, 6] (Barcelona needs 4); every 3-city trip fails even at planned dates (e.g. Lisbon→Málaga→Casablanca [4, 3, 3], Casablanca needs 4).
4. **The production logs do not record which guard rule fired.** `guardReasons` is computed but not logged. The replay does not reproduce production's exact order (fare-map reads differ), so the cause for Porto→Madrid and Lisbon→Madrid→Porto is inferred from the replay, not read from the logs.

**Not a ranking or completion-factor problem:**
- The calendar works: multi-city trips now reach the slots.
- Live flight prices match the plan.
- The failure is a feasibility mismatch between discovery and the final guard. Changing ranking weights would not fix it.

**Proposed fix (FIX-4; owner approval needed; not implemented):**
- V2 applies the guard's travel-burden rule when it sets stay lengths.
- It assumes the slower live case: one-stop duration for transatlantic legs, plus one night lost to an overnight arrival.
- It drops or lengthens trips the guard would reject.
- Also log `guardReasons` in the verification attempt record, so the rule that fires can be read from production logs.

This also serves the roadmap's practical long-haul reach item (B4): discovery and the guard should share one rule.

## 6. Pricing accuracy (internal; not for publication)
**Flights, V2 checks, live / planned:**
- 1.05, 1.04 and 1.32 (C$1,500);
- 1.05, 1.01 and 0.56 (C$2,500);
- 1.00, 1.05 and 1.01 (C$3,000);
- median 1.04.
- In V45, without the calendar, the 1.89 calibration over-priced 3 of 4 flights. With the calendar, legs priced at observed calendar prices are close to live.
- Chicago (0.56) is over-priced in the same way as V45's cached legs.
- The per-leg source is logged only once PR #248 is deployed, so the calibration is not changed yet.

**Flights, current-engine checks, live / planned:** 1.69, 1.58, 1.12 and 1.65. The current engine under-prices flights to Europe and North Africa.

**Hotels, V2 checks, planned against live totals:**
- median ratio 1.04, range 0.74–1.27;
- the widest gaps are Chicago (0.74), Winnipeg (0.77) and one Fort Lauderdale stay (1.27).
- Kept internal (calibration only).

## 7. Decisions and open items
1. **0.9 completion factor and 1.89 calibration:** unchanged.
   - Nuitée on time: 17 of 20 (2 of the 3 were cancelled at the verification deadline).
   - Revisit both after FIX-4, when multi-city checks can succeed.
2. **FIX-4** (V2 stay lengths aligned with the guard, plus `guardReasons` in logs): owner approval needed for implementation, then a separate approval for deployment and a repeat validation.
3. **SerpApi:** PR #248 is merged with main at V46 and `npm test` passes (109 commands). Activation stays off; the pilot is at most 9 requests, about US$0.15, and needs its own approval.
