# GV-REC-V2-FIX-4: Planner V2 and the final itinerary guard share one feasibility policy (V47 candidate)

**Status:** implemented offline on `fix/v2-multicity-feasibility`. Not deployed. No paid searches were run for this change.

## 1. The mismatch (V46 validation, 4 December 2026)
At C$2,500 and C$3,000, V2 put a multi-city trip first in the live order: Porto→Madrid, then Lisbon→Madrid→Porto. Both passed the live flight check, and live prices were within 5% of plan. The final itinerary guard (`routing/route-feasibility.evaluateTour`) then rejected both.

There were three causes.
1. **Different minimum-night rules.**
   - V2 set stay lengths from each city's own minimum.
   - The guard requires 2, 3 or 4 nights per stop. The tier depends on the longer flight into or out of that stop, by distance or door-to-door hours.
   - The guard also requires 30, 44 or 56 usable hours. Usable hours are nights × 24, minus 58% of the inbound journey and 42% of the outbound journey.
2. **Overnight arrivals.** The live check rebuilds each stay from the live arrival date, so an overnight transatlantic arrival removes a night from the first stop.
3. **Connections and duration.**
   - Ignav calendar cells carry no stops or duration.
   - A one-stop transatlantic flight can exceed 13 hours door to door, which moves a stop into the 4-night tier.

## 2. The change
**One policy, used in two places.**
- `routing/stay-burden.js` (new) holds the guard's stop tiers and usable-hour rule. It also holds the arrival-day calculation, which uses IANA time zones (daylight saving included).
- `route-feasibility` now reads these thresholds from `stay-burden.js`. The thresholds themselves are unchanged.

**Planner V2** (`planner-v2/feasibility.js`, new):
- **Search:** each stop's minimum nights now come from its inbound and outbound flights, plus the inbound arrival day offset. The search lengthens a stay rather than producing a trip the guard would reject. The rule is applied only for the searched origin's own trips.
- **Complete trips:** each trip is rebuilt as the live check will see it. Each stay is shortened by its arrival offset, and the legs carry the assumed connections. The trip is then passed through `evaluateTour` itself, so every trip-level rule is the guard's own: stops for the trip length, short-trip rules, time in transit, backtracking and regions. Trips the guard would reject are not offered for verification.

**Flight assumptions before the live check:**
- **Stops:** the fare's own stops when known. Otherwise 1 for a leg of 3,000 km or more, and 0 for a shorter leg. Ignav searched with at most one stop.
- **Duration:** the fare's own duration when known, otherwise the guard's own distance estimate.
- **Arrival day:**
  - comes from the departure date and the two airports' time zones;
  - assumes the flight leaves at 17:00 if it is 3,000 km or more, otherwise at 09:00.

**Settings.** Both are unset in production, so the defaults apply.
- `PLANNER_V2_GUARD_FEASIBILITY` (default on). Set it to `off` to restore V46 behaviour without a redeployment.
- `PLANNER_V2_ASSUMED_LONGHAUL_STOPS` (0, 1 or 2; default 1).

**Diagnostics:**
- When the guard rejects a trip, the verification attempt now records:
  - the rule codes, without place names;
  - for each stop: nights, required nights, usable hours, required hours, and inbound and outbound hours and km;
  - total nights and the share of the trip spent in transit.
- `verification-analytics` keeps a cleaned copy of this record (codes and rounded numbers only).
- V2's summary log records:
  - how many trips were checked, accepted and rejected, by reason;
  - each trip's planned nights and the nights expected after the live check.

**Not changed:**
- the guard's travel-quality, safety and budget rules;
- the 0.9 completion factor and the 1.89 flight calibration;
- the verification budget;
- the current engine.

## 3. Replay on identical data
- **Data:** the production fare-map snapshot (100 partitions) and the stored YTO calendar (2,262 cells).
- **Search:** Toronto, one adult, flexible dates, clock fixed at the V46 validation time.
- **Method:** each complete trip from both versions is passed through the guard on the rebuilt live shape.
- **No provider requests.**

| | V46 | FIX-4 |
|---|---|---|
| C$1,500 | identical | identical |
| C$2,500, 2-city trips found / guard-feasible | 218 / 76 | 76 / 76 |
| C$2,500, 1-city guard-feasible | 312 | 460 |
| C$3,000, 2-city found / guard-feasible | 287 / 248 | 437 / 437 |
| C$3,000, 3-city found / guard-feasible | 176 / 30 | 30 / 30 |
| C$3,000, ranked trips passing the guard | 3 of 12 | 12 of 12 |
| C$3,000, multi-city in the verification order passing | 1 of 2 | 2 of 2 |
| Verification sends (C$2,500 / C$3,000) | 20 / 16 | 20 / 16 |
| V2 planner time (C$2,500 / C$3,000) | 512 / 690 ms | 579 / 650 ms |

- **Coverage:**
  - FIX-4 finds fewer raw multi-city trips at C$2,500. It loses only trips the guard would reject, and the feasible count (76) is unchanged.
  - At C$3,000 it finds more feasible 2-city trips. The search no longer spends its labels on short stays, so lengthened stays fit.
- **Affordability:** every trip in both versions is within the limit. FIX-4 does not relax the budget, and lengthened stays are priced with their extra hotel nights.
- **Example:**
  - V46 offered Barcelona→Lisbon at [4, 6] nights. Live, it became [3, 6] and was rejected.
  - FIX-4 offers [5, 5]. Live it becomes [4, 5] and passes.
  - New York→Miami [4, 4] also enters the order.
- **V46's production failures, under the new policy:**
  - every 7-night Porto→Madrid split is rejected, and [4, 4] passes;
  - Lisbon→Madrid→Porto [4, 3, 4] passes.
- **Verification demand and latency:**
  - The number of sends is unchanged (budget 20).
  - Planner time changes by at most about 70 ms.
  - Fewer rejections should remove the follow-on deadline cuts seen in V46. Only the live validation can confirm this.

**Sensitivity:**

| Variant | Effect |
|---|---|
| 0 assumed long-haul stops | Same results as 1 on this data. |
| Arrival offset off | More trips are found, but they fail live (for example Barcelona→Lisbon [3, 6]). The offset is needed. |

The assumptions are therefore not removing viable trips on this data. The offset only removes trips that the live rebuild would reject.

## 4. Tests
- `tests/backend/planner-v2-fix4-feasibility.test.cjs` (10 tests) covers:
  - the tiers;
  - the guard unchanged;
  - diagnostics without place names;
  - arrival offsets, including daylight saving;
  - the Porto→Madrid splits;
  - per-stop minimums;
  - the assumed-stops setting;
  - the planner stay rule;
  - V2 with the policy on and off;
  - the analytics cleaning.
- `npm test`: 109 commands pass.
- Combined with PR #248 (SerpApi, inactive): 110 commands pass. The conflict in `planner-v2/v2-optimizer.js` is resolved by keeping both sides.

## 5. V47 controlled live validation (proposal; needs owner approval)
**Release:**
- Merge this PR after review and CI.
- Package `main` with `ops/release/package-backend.cjs --enable-production-accounts`.
- Deploy with the revision guard, and publish it as Lambda version 47.
- Leave every setting unchanged. `PLANNER_V2_GUARD_FEASIBILITY` stays unset (on).

**Searches:**
- Owner's account, team opt-in, Toronto, one adult, flexible dates.
- Run **C$2,500 and C$3,000**, at least 2 minutes apart.
- Optionally repeat each once on another day, to see a second calendar state.

**Request cap:**

| Provider | Cap |
|---|---|
| Ignav | at most **30 requests**, about US$0.06. V46 used 12 and 11. Stop if a search exceeds 15. |
| Nuitée | at most 20 requests, the existing verification budget |
| SerpApi | 0 |

**Acceptance criteria:**
1. At least one multi-city trip in a V2 slot passes the live flight check **and** the final guard, and is shown, across the two searches.
2. No guard rejection of a V2 slot for `insufficient-nights-for-travel-burden` or `insufficient-usable-destination-time`. Any guard rejection is readable from the new `guard` diagnostics.
3. No shown trip exceeds the budget. Live flight prices are within the V46 range (median within ±10% of plan).
4. Median total latency is at most V46's 26.1 s. No more than one verification is cut at the deadline across the two searches.
5. C$1,500 is not rerun. The replay shows it is unchanged.

**Rollback:**
- Point the alias or `$LATEST` back to **version 46** (`qktQnvG2…`); versions 45 and 44 also remain published.
- Alternatively, set `PLANNER_V2_GUARD_FEASIBILITY=off` to restore V46's planning without changing the code.
- Roll back if:
  - a shown trip exceeds the budget;
  - V2 slots produce fewer shown trips than V46;
  - median latency exceeds 30 s.

The two searches are a check, not evidence of production readiness.
