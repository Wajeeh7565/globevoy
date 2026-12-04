# GV-REC-V2-V47: release and controlled live validation (4 December 2026)

## 1. Release
- **Code:** `main` `c9bdf18`: PR #256 (FIX-4: Planner V2 and the final itinerary guard share one feasibility policy) and PR #255 (V46 report and roadmap), both merged after their CI passed.
- **Package:** `node ops/release/package-backend.cjs --output v47-c9bdf18 --enable-production-accounts`.
  - SHA-256 `pKlT+xchnba1SYGVE4oEXxEFHVJJVrO6zOzasMky+TA=`, 4,509 files.
  - Two more files than V46: `routing/stay-burden.js` and `planner-v2/feasibility.js`.
- **Deployment:**
  - `update-function-code` with the revision guard (V46's revision as `$LATEST`);
  - `publish-version` with the code hash;
  - published as **Lambda version 47**. `$LATEST` has the same hash.
- **Rollback:** version 46 (`qktQnvG2…`), version 45 and version 44 remain published.
- **Settings checked, unchanged:**

| Setting | Value |
|---|---|
| `PLANNER_V2` (everyone) | unset: V2 is for the team account only |
| `PLANNER_V2_TEAM_MODE`, `PLANNER_V2_TEAM_HYBRID` | `on`, `on` |
| `PLANNER_V2_FLIGHT_CALIBRATION` | `travelpayouts-cached:1.89:0.35` (unchanged) |
| `PLANNER_V2_GUARD_FEASIBILITY`, `PLANNER_V2_ASSUMED_LONGHAUL_STOPS` | unset: the FIX-4 defaults apply (on; 1) |
| `FARE_MAP_VERIFICATION_BUDGET`, `FARE_MAP_ROUTE_DATES` | `20`, `on` |
| Ignav quota | enabled, monthly; daily 670; billing 10,000; calendar purpose cap 100 |
| Calendar collection (`IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED`, `IGNAV_CALENDAR_ON_DEMAND`) | unset (off) |
| SerpApi (`SERPAPI_EXPLORE`, `SERPAPI_DEALS`, `SERPAPI_DISCOVERY`, `SERPAPI_QUOTA_ENABLED`) | unset (off) |

## 2. Allowances before the searches
Read from the Ignav control table, consistent read:

| Ledger | Used | Limit |
|---|---|---|
| Billing month (from 1 December) | 904 | 10,000 |
| Today | 168 | 670 |
| Calendar purpose (December) | 90 | 100 |

- **Nuitée:** no request ledger. Each search is capped by the verification budget (20 sends).
- **Approved for this validation:**
  - Ignav: at most 30 requests (about US$0.06);
  - Nuitée: at most 20 requests;
  - SerpApi: none.

## 3. Searches
- **Who and where:** the owner's account with the team opt-in (`?gvteam=v2`), searching from Toronto, one adult, with flexible dates over the next 6 months.
- **Budgets:** C$2,500 at 09:12 UTC, then C$3,000 at 09:15 UTC, at least 2 minutes apart.
- **Engine:** both searches ran V2 (`main-c9bdf18`, team mode on, prefetch model).
- **How they were read:** with `ops/planner-v2/validation-report.cjs`. The raw logs stay local.

**Two searches are a check, not evidence of production readiness.**

### Spend
| | Approved | Used |
|---|---|---|
| Ignav requests | 30 (about US$0.06) | **15 (about US$0.03)**: 9 and 6 |
| Nuitée requests | 20 | **13**: 12 completed, 1 cancelled at the verification deadline |
| SerpApi | 0 | 0 |

## 4. Results
| | C$2,500 | C$3,000 |
|---|---|---|
| Calendar cells loaded | 2,610 | 2,610 |
| Candidates within the limit (1 / 2 / 3 cities) | 427 / 115 / 0 | 6 / 294 / 109 |
| FIX-4 check: complete trips accepted / rejected | 487 / 55 (all `too-much-of-trip-is-spent-in-transit`) | 408 / 1 (same rule) |
| V2 verification order | BCN > MEX > CHI > BOG > GUA > **OPO>MAD [4,4]** | **OPO>MAD [5,5]** > MEX > FLL > LIS>CMN>AGP [4,3,4] |
| V2 live slots | Barcelona: live hotels over the protected budget; Mexico City ok | **Porto→Madrid ok**; Mexico City ok |
| Other checks | Chicago (V2 #3): cut at the verification deadline; Casablanca→Málaga (current engine): itinerary guard | Lisbon→Málaga (current engine): itinerary guard |
| **Shown** | Mexico City C$1,547 | **Porto → Madrid, 8 nights, C$2,552**; Mexico City C$1,547 |
| Engine of shown trips | V2 | V2, V2 |
| Budget use (flights and hotels / budget) | 0.62 | 0.85 and 0.52 (0.79 and 0.48 in US$ at the planner's rate) |
| Total latency | 28.0 s (22 s verification deadline) | 23.1 s |
| V2 planner | 2.8 s | 2.4 s |
| Ignav / Nuitée | 9 / 6 | 6 / 7 |

**The multi-city trip shown:**
- **Porto → Madrid:** Toronto, 2–12 February 2027, one adult, 4 nights in Porto and 4 in Madrid.
- **Flights:** live C$1,150. Toronto→Porto C$502 (1 stop, 9 h 45 m); Porto→Madrid C$77 (1 stop, 19 h 05 m); Madrid→Toronto C$571 (1 stop, 12 h 20 m).
- **Hotels:** live C$1,402.
- **Total:** C$2,552 with C$300 spending money, within C$3,000.
- **Checks:** it passed the live flight check, the live hotel check, the final itinerary guard and the budget check, then was displayed.

## 5. Acceptance criteria (from the FIX-4 proposal)
| # | Criterion | Result |
|---|---|---|
| 1 | At least one multi-city trip in a V2 slot passes the flight, hotel, itinerary and budget checks and is shown | **Met:** Porto→Madrid at C$3,000 |
| 2 | No V2 slot rejected by the guard for too few nights or too little usable time | **Met:** no V2 trip was rejected by the guard. The two guard rejections were current-engine trips (section 6). |
| 3 | No shown trip over budget; median live/planned flight price within ±10% | **Met:** no trip over budget; flight median 1.07 (section 7) |
| 4 | Median total latency at most 26.1 s (V46); at most one verification cut at the deadline across the two searches | **Met:** median 25.6 s; one cut (Chicago at C$2,500) |
| 5 | C$1,500 not rerun | Met |

**Decision:** V47 stays live; rollback is not needed.

## 6. Guard rejections, now readable from the logs
FIX-4 logs each guard rejection with rule codes and per-stop figures. Both rejections in this validation were **current-engine** trips, which FIX-4 does not change.

| Search | Trip (engine) | Rules | Per stop (nights / required, usable h / required) |
|---|---|---|---|
| C$2,500 | Casablanca→Málaga (current) | `insufficient-nights-for-travel-burden`, `insufficient-usable-destination-time` | Casablanca 2 / 3, 38.7 / 44 h (11.6 h in, 6,146 km); Málaga 6 / 3, 135.5 / 44 h |
| C$3,000 | Lisbon→Málaga (current) | same two rules | Lisbon 2 / 3, 39.0 / 44 h (11.1 h in); Málaga 6 / 4, 134.8 / 56 h (13.4 h out) |

Both current-engine trips put 2 nights at the first transatlantic stop. These rejections confirm the V46 diagnosis with logged data. The current engine has the same mismatch V2 had before FIX-4 (follow-up, not in this release).

## 7. Pricing accuracy (internal; not for publication)
**Flights, V2 checks, live / planned:**
- Barcelona 1.05; Mexico City 1.00 and 1.08; Porto→Madrid 1.17.
- Median 1.07.
- The Porto→Madrid gap comes from the live onward leg (see section 8).

**Flights, current-engine checks, live / planned:** Casablanca→Málaga 1.69; Lisbon→Málaga 1.20.

**Hotels, V2 checks, planned against live totals:**
- Mexico City 1.04 and 1.12; Porto→Madrid 1.10.
- **Barcelona 2.35:** the live hotels were well above the plan and over the protected budget, so the trip was not shown.
- Kept internal (calibration only). Barcelona's hotel prior should be reviewed before the next calibration change.

## 8. Observations and follow-ups
1. **C$2,500 had no multi-city trip in a live slot.**
   - Porto→Madrid [4, 4] passed FIX-4 and had the highest ranking score.
   - The verification planner placed it sixth: it needs more provider requests (5 sends) and its within-limit probability was 0.874.
   - This is the verification order's cost-and-confidence trade-off, not a guard rejection.
2. **Live onward leg quality.**
   - The live check chose a 1-stop, 19-hour Porto→Madrid itinerary for C$77.
   - The guard accepted it: Madrid then has 4 nights and the ultra-long-haul tier.
   - The fare collector's date pass records nonstop Porto→Madrid fares of 70–75 minutes on that route in February 2027.
   - The live leg selection should prefer reasonable short-haul options; to be designed separately. It does not weaken the guard.
3. **Current-engine multi-city trips** still fail the guard (section 6). Sharing the FIX-4 policy with the current engine is a separate change.
4. **Barcelona hotel prior** (2.35× live/planned) caused the C$2,500 slot loss.
