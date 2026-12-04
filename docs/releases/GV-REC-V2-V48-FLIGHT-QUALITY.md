# GV-REC-V2-V48: flight-quality correction for Planner V2 live checks (offline; not deployed)

**Status:** implemented and tested offline on `fix/flight-quality-selection`, 4 December 2026.
- **Not deployed.** No setting changed, no provider request made.
- **Rollback switches:** `PLANNER_V2_FLIGHT_QUALITY=off`, or `FARE_MAP_LAYOVER_RULE=off`.

## 1. What happened in V47
**The case:** the C$3,000 validation search showed Porto → Madrid (2–12 February 2027).
- Its live Porto→Madrid leg on 7 February was C$77, with 1 stop and 19 h 05 min in all.
- That is a 16 h 45 min (1,005-minute) connection in Lisbon.

**Evidence:** the Ignav live-result cache for that search. It was read once, read-only. The rows stay local.
- Ignav returned **38 itineraries**, all verified.
- The cheapest was the C$77 Lisbon connection.
- Next were **nonstop flights at C$85 (70 minutes)**, then 1-stop itineraries via Lisbon at C$93 with 65–70 minute connections.

## 2. Cause
1. **The live check takes the cheapest itinerary.** `ignav.js` sorts usable itineraries by price, and `applyIgnavLiveFares` uses `cheapest`.
   - The live search sends no stop or duration limit. `max_stops` is sent only for calendar requests.
2. **The agreed layover rule was never switched on.** The rule was agreed on 30 November and built in week 1 as `FARE_MAP_LAYOVER_RULE`. Its policy:
   - prefer a direct flight within 15%;
   - a connection under 4 h is normal;
   - 4–24 h is rejected;
   - 24 h or more is flagged as a stopover.

   The rule is not among the 46 production Lambda settings, so it is off. With it on, the same response gives the C$85 nonstop.
3. **The itinerary guard does not look at connection length.** It checks nights and usable hours per stop, and Madrid still had 4 nights. The guard was right to accept the trip. Flight quality is a separate rule.
4. **The plan's evidence is not used by the live check.** V2 planned this leg from the Ignav calendar:
   - The calendar stores the cheapest itinerary with at most one stop and no duration limit, so it can include the same long connection.
   - Its stops and duration are not passed to the live check.
   - The date pass (PR #257, off) records the nonstop at 70–75 minutes. It improves the plan's price evidence, but the live check does not need it once the rule applies.

**Secondary issue, also fixed:** the 15-minute live cache stored the first 12 itineraries in provider order. When a cached result was re-used, the nonstop could be missing.
- 755 of the 1,836 cached results on 4 December had more than 12 itineraries.

## 3. Change
`live-fares/flight-quality-rule.js`:
- `layoverRule(env, { defaultOn })`.
  - **Planner V2 live checks:** the rule applies by default.
  - **Current engine:** unchanged; the rule applies only with `FARE_MAP_LAYOVER_RULE=on`, as before.
  - **Turned off by** `PLANNER_V2_FLIGHT_QUALITY=off` or `FARE_MAP_LAYOVER_RULE=off`.
- `applyRule` makes the same choice as before:
  - the cheapest acceptable itinerary, or a direct one within 15%;
  - with no acceptable itinerary, **no fare for the leg**, so the trip fails its live check. The rule is not weakened.
- `applyRule` also records the **alternatives**, without booking identifiers:
  - the chosen itinerary;
  - the cheapest of any shape, with the reason it was rejected;
  - the cheapest nonstop;
  - the two shortest acceptable itineraries;
  - the quality premium (chosen minus cheapest).

  These are diagnostics now and input for the Comfort Upgrade later. They never change the choice.
- `keepForSelection` sets what the 12-itinerary live cache keeps:
  - the cheapest acceptable itinerary;
  - the cheapest acceptable with 0, 1 or 2 stops;
  - then the cheapest of the rest, by price.

`live-fares/ignav-live-fares.js`:
- Applies the rule for `options.flightQuality === 'planner-v2'`.
- Adds `summary.flightQuality`: scope, limits, and per leg the choice, cheapest, premium and rejections.

`live-fares/ignav-fare-cache.js`: uses `keepForSelection`.

`tours/generated-tour.js`:
- Planner V2 candidates (`selectionSource === 'planner-v2'`) are live-checked with that scope.
- The verification log adds each attempt's `flightQuality` per leg.

**No extra provider request:** the rule chooses among the itineraries Ignav already returned.

## 4. Regression evidence (offline)
**Tests:** `tests/backend/flight-quality-v48.test.cjs` (6 tests, registered in `scripts/run-tests.mjs`):
- the scope and off switches;
- the V47 Porto→Madrid case, as a synthetic fixture shaped like the response: the nonstop is chosen with a premium of C$8;
- no acceptable offer gives no fare;
- cache retention past provider order;
- `applyIgnavLiveFares` for V2, for the current engine and with the rollback switch;
- `generated-tour` passes the scope only for V2 candidates.

**Suites:** the existing `flight-quality-rule`, `layover-rule-scenarios` and `ignav-live-fares` tests are unchanged and pass.

**Replay on every cached live result from 4 December** (1,836 results with a fare, all engines and routes, aggregates only):

| Measure | Value |
|---|---|
| Cheapest itinerary fails the rule | 654 (36%) |
| Choice changes under the rule | 592 (32%) |
| Quality premium when the choice changes (median / p90) | 18% / 79% |
| No acceptable itinerary (leg fails) | 132 (7%): 117 long layover, 12 too many stops, 3 stopover |

- The cached copies were cut to 12 itineraries, so the "no acceptable itinerary" count is an upper bound.

**Expected effect once deployed:**
- V2 live flight totals rise for trips whose cheapest legs have long connections.
- Some trips will fail their flight or budget check instead of being shown with a 4–24 h connection. This is the intended trade.
- The live/planned flight ratio for V2 (1.07 in V47) should be re-measured in the controlled validation.

## 5. Not in this change
- **No deployment and no setting change.** The current engine's rule is still off unless the owner approves `FARE_MAP_LAYOVER_RULE=on` (`ops/release/activate-week1.cjs --step layover-rule`).
- **Calendar collection** still stores the cheapest itinerary with at most one stop. Storing duration and connection quality per calendar cell needs a collector change and is a separate item.
- **Comfort Upgrade:** only the alternatives are recorded here.
