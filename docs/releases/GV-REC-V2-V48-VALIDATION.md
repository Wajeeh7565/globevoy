# GV-REC-V2-V48: release and controlled validation (4 December 2026)

## 1. Release
- **Merged to main:** #260 (flight quality), #257 (date-pass reader, off by default) and #261 (activation step). The release is main `e11f3a2`.
- **Lambda:** `globevoy-recommendations` version **48**, code `WkN5zPm0zSFbLVyRFYuZulVcchVS0k62HCCBLf6Du/A=`.
  - Deployed with the revision guard.
  - Versions 47, 46 and 45 are kept for rollback.
- **Settings after the release:** unchanged, 68 keys. `PLANNER_V2_DATE_PASS`, SerpApi, calendar collection and `FARE_MAP_LAYOVER_RULE` are unset.
- **Unchanged:** V2 access is team-only, with the existing quotas, the 1.89 calibration and the strict budget rules.
- **Current engine (V1) non-regression:**
  - **Offline:** 1,916 of 1,916 cached-fare selections are identical with and without the shared live-cache change.
  - **Live:** one guest search (C$2,500, signed out by mistake) returned Mexico City at C$1,116, all live, in 18.4 s, using 10 Ignav and 4 Nuitée requests.

## 2. Phase B: flight quality only (date pass off)
**Searches:** two team searches, Toronto, 1 adult, flexible dates, at C$2,500 and C$3,000.

**Engines:** a team page shows up to three trips. Planner V2 fills up to two live slots and the current engine (**V1**) one. Each trip below is labelled **V2** or **V1**. The flight-quality rule and the date pass apply only to V2.

| | C$2,500 | C$3,000 |
|---|---|---|
| Candidates by cities (1 / 2 / 3) | 410 / 118 / 0 | 6 / 294 / 109 |
| Live checks | Barcelona (V2): live hotels over the protected budget. Cancun (V2): ok. Mexico City (**V1**): ok. Boston (V2): time limit | Porto→Madrid (V2), Mexico City (V2), Lisbon→Cairo (**V1**): all **hotels not all live** (3 Nuitée rate timeouts at 12 s) |
| Displayed | **Cancun (V2)**, 7 nights, C$2,052 (nonstop 4 h 20 and nonstop 4 h 05; Westin C$1,491; budget use 0.82). **Mexico City (V1)**, 5 nights, C$1,116 | **None** ("could not confirm live prices") |
| Latency | 26.2 s (verification deadline) | 20.1 s |
| Requests | Ignav 6, Nuitée 5 | Ignav 7, Nuitée 8 |

**What the rule did (every live V2 leg):**
- No chosen leg has more than one stop or a connection of 4 h or more. No stopover was offered as a connection.
- **Porto→Madrid:** the cheapest itinerary, C$76 with a 19 h connection, was rejected. The **C$85 nonstop (70 min)** was chosen, a premium of C$9. This is the V47 defect, now fixed.
- **Barcelona→Toronto:** the C$533 itinerary (30 h with a long layover) was rejected for C$578 (14 h 35, 1 stop), a premium of C$45.
- **Toronto→Mexico City:** the **C$421 nonstop** was preferred to the C$403 one-stop (within 15%), a premium of C$18.
- **Additional cost of quality across the phase:** C$72 on 3 of 14 checked legs.
- **Flight live/planned median (V2 trips):**
  - **1.03** across all 5 trips (V47: 1.07);
  - **0.50** without the 3 trips where the rule changed a choice;
  - small sample.

**Result:** the documented pass criteria are met:
- no shown V2 leg breaks the rule;
- every changed leg is logged with its premium;
- no trip is over budget;
- median latency is 23.1 s, within 26.1 s.

**Not a flight finding:** the empty C$3,000 page came from Nuitée rate timeouts, a hotel-provider issue.

## 3. Phase C: date pass on (`PLANNER_V2_DATE_PASS=on` only)
**Activation:** with the guarded tool (`activate-week1.cjs --step v2-date-pass`, dry run first). The same two searches followed.

| | C$2,500 | C$3,000 |
|---|---|---|
| Fare book rows | 7,711 cached + **36,998 date pass** = 44,709. The log reports the sum as `cached`. 24 partitions: 6 European cities × 4 months, 1 truncated | same |
| Candidates by cities (1 / 2 / 3) | 335 / 191 / 0 | 5 / 205 / 361 |
| Live checks | Nashville (V2) ok, Cancun (V2) ok, Mexico City (**V1**) ok | Lisbon→Paris (V2) ok, Fort Lauderdale (V2) ok, Fort Lauderdale→Santo Domingo (**V1**) ok |
| Displayed | **Nashville (V2)**, 5 nights, C$1,146 (two nonstops); **Mexico City (V1)**, C$1,116; **Cancun (V2)**, C$2,093 | **Lisbon→Paris (V2)**, 9 nights, C$2,375; **Fort Lauderdale (V2)**, 3 nights, C$944; **Fort Lauderdale→Santo Domingo (V1)**, 9 nights, C$2,694 |
| Latency | 16.4 s | 23.4 s |
| Requests | Ignav 2, Nuitée 3 | Ignav 8, Nuitée 7 |

**Results:**
- **Checks:** V2 4 of 4 and V1 2 of 2. Multi-city: one V2 (Lisbon→Paris) and one V1 (Fort Lauderdale→Santo Domingo, not affected by the date pass). No Nuitée timeouts.
- **Rule premium:** Lisbon→Paris paid **C$17** for a 7 h 15 one-stop over a 14 h 30 itinerary with a long layover. That route has no nonstop in the response, and 7 h 15 for a 2½ h route remains a comfort weakness.
- **Flight live/planned median (V2 trips):** 0.78.

**Against the documented criteria:**

| Criterion | Result |
|---|---|
| 1. Partitions ≤ 24, truncation reported | Pass (24, 1 truncated) |
| 2. A multi-city trip shown at C$3,000 | Pass (Lisbon→Paris) |
| 2. A multi-city trip checked at C$2,500 | **Fail.** Porto→Madrid ranked 6th; the 2 V2 slots went to single cities. This was also true in phase B, so it is not caused by the date pass |
| 3. Date-pass intercity legs checked by the rule | Pass (LIS→CDG). A separate live/planned figure for date-pass legs needs the per-leg planned price, which the log does not yet carry |
| 4. Mexico City checked in the first round | **Not evaluable** (see below) |
| 5. Latency and budget | Pass (median 19.9 s; no trip over budget) |

**What the date pass can and cannot explain:**
- **What it reads:** departures from six European cities reached from Toronto, four months each. These rows add intercity legs between European cities and flights home from Europe. They add no destination from Toronto.
- **What it cannot have produced:** Nashville, Cancun and Fort Lauderdale are single-city trips planned from Toronto's own fares. Their appearance is not a date-pass effect.
  - At C$2,500, Nashville took the V2 slot that Barcelona held in phase B, because Barcelona's phase B failure was remembered (below).
  - Single-city candidates also changed (410 → 335). This is because more two-city trips compete for the same 400-place archive, not because of new single-city fares.
- **V2 multi-city at C$3,000:** Lisbon→Paris is the one result that the date pass can plausibly have enabled. Both cities are among the date-pass cities, and its Lisbon→Paris leg is intercity. The log does not record each leg's source, so this is not proven. Logging the leg source is a follow-up.
- **Not evidence for the date pass:** the C$3,000 page going from empty to three trips. Phase B's page was empty because of Nuitée timeouts, and phase C skipped phase B's failed routes.
- **Live comparison:** this is two searches, with prices and provider latency moving in between. The controlled measure of the date pass's contribution remains the offline replay (section 4).

**Confounder:** the results page remembers routes that failed for price or availability for 30 minutes and sends them as `failedRoutes`. Phase C therefore skipped phase B's failures: Barcelona at C$2,500, and Porto→Madrid and Mexico City at C$3,000. Part of phase C's improvement at C$3,000 is that memory, not the date pass. A clean repeat needs a fresh browser session, or the memory cleared, before each phase.

**Decision:** the criteria were not all met, so the documented rollback was applied. `--deactivate` removed `PLANNER_V2_DATE_PASS`, and the settings hash returned to the V48 baseline (`0a59baf82da55676`). **The date pass is off.** Re-activation needs owner approval, a clean repeat, and a decision on criterion 2 at C$2,500, which the date pass does not address.

## 4. The 437 → 242 two-city reduction (C$3,000)
**Offline replay with the same inputs** (a local fare copy from earlier on 4 December, before the live phases; its counts differ from the live counts because the inputs differ):
- feasible two-city trips 437 → 242, three-city 0 → 176;
- two-city routes 17 → 10 and two-city cities 11 → 5;
- ranked cities 9 → 8; single-city trips preserved.
- **Lost:** strong routes such as Barcelona→Lisbon and New York→Miami.

**Live today:** two-city trips 294 → 205, three-city 109 → 361, single-city 6 → 5.

**Cause:** V2's archive keeps the top 400 trips by utility plus the Pareto front. Three-city trips score higher on utility and crowd two-city trips out of the archive. Affordable and comfortable two-city options are therefore lost before ranking. This happens because of the archive cap, not because they are infeasible.

**What reached the page:** a two-city trip (Lisbon→Paris) was still displayed, and the single-city lane (Fort Lauderdale, Mexico City in the current engine) was preserved. The reduction narrows the choice; it did not empty the page.

**Recommended next change (not made):** a per-shape and per-route quota in the archive. For example, reserve a share for each city count and at most N trips per unordered city set. Then measure route and city diversity, single-city preservation and displayed trips again offline before any live run.

## 5. Spend (phases B and C)
| Provider | Phase B | Phase C | Total | Limit |
|---|---:|---:|---:|---:|
| Ignav | 23 (10 guest + 13 team) | 10 | **33** (≈ US$0.066) | 60 |
| Nuitée | 17 (4 + 13) | 10 | **27** | 40 |
| SerpApi | 0 | 0 | 0 | 0 |
| Calendar collection | 0 | 0 | 0 | 0 |

The Ignav ledger was read before each phase. The billing count went from 919 at the start of phase B to 952 at the end: +33, which matches the usage logs.
