# GV-REC-V2-V45: multi-city verification release and controlled hybrid validation

**Status:** prepared for owner approval on 4 December 2026. Nothing has been merged, deployed or changed in settings, and no paid request was made. FIX-3 (`GV-REC-V2-HANDS-ON-FIX-3.md`) is the only code change.

## 1. Pull requests

| PR | Branch @ head | Content | CI | Merge state |
|---|---|---|---|---|
| [#242](https://github.com/Wajeeh7565/globevoy/pull/242) | `ops/ignav-calendar-storage` @ e18e1f8 | Calendar storage template, activation plan and activation record (docs and ops only) | Validate baseline: success | clean, 0 behind `main` |
| [#243](https://github.com/Wajeeh7565/globevoy/pull/243) | `fix/v2-multicity-verification` | FIX-3 code and tests, plus this release document and the validation report tool | 4 of 4 success at 031ff61 (validation, local-container staging, production and isolated); to re-run on the new head | clean, 0 behind `main` |
| [#244](https://github.com/Wajeeh7565/globevoy/pull/244) | `docs/product-roadmap` @ aab54bb | `docs/ROADMAP.md` only | Validate baseline: success | clean, 0 behind `main` |

- **Dependencies and conflicts:** the three branches start at `main` 87dee5c and change disjoint files, so no order creates a conflict.
- **Recommended order:**
  1. #242, because the other two link to `GV-IGNAV-CALENDAR-ACTIVATION.md`;
  2. #243, which the V45 package is built from;
  3. #244. After #243 is merged, the roadmap's "FIX-3 (in review)" line becomes stale; it is corrected in the validation record, so no extra edit is needed before merging.
- **Not part of this release:** [#239](https://github.com/Wajeeh7565/globevoy/pull/239) (V42 dark-deploy record) is also clean and can be merged independently.

## 2. FIX-3 regression review

**Unchanged** (production values read on 4 Dec; key names and safe values only):

| Control | Value | Where enforced |
|---|---|---|
| V2 send cap | `PLANNER_V2_MAX_SENDS` unset → 20 | `verification-planner` (unchanged rule; the prefetch model also obeys it, tested) |
| Checks planned | 8 | `v2-optimizer` |
| Shared per-search send budget | `FARE_MAP_VERIFICATION_BUDGET=20` (Ignav legs + Nuitée stays) | `generated-tour` live lane: a check is admitted only if all its sends fit |
| Live slots and deadline | `PLANNER_V2_LIVE_SLOTS=2`, `PLANNER_V2_LIVE_DEADLINE_MS=22000` | `generated-tour` |
| V2 planning deadline | `PLANNER_V2_DEADLINE_MS=4000` | `v2-optimizer` |
| Hotel prefetch | `PLANNER_V2_HOTEL_PREFETCH=on` (team searches only) | `generated-tour` |
| Ignav caps | daily 670, billing 10,000, calendar purpose 100, guard 60/min and 1,000/h per instance, US$10 dashboard limit | Ignav quota and guard |
| Budget protection | protected limit, final-budget check, never over budget | planner and live check (not touched) |
| Fallback | the current engine's lead trip is checked in round 0; the V2 refill continues | `generated-tour` (not touched) |
| Access | `PLANNER_V2_TEAM_MODE=on`, `PLANNER_V2` unset (team only) | settings |

**What changes:** only the order in which V2's candidates are offered to the live lane, and only with prefetch on.

**Risks, and how the validation measures them:**
1. **More Ignav requests per check.** A two-city check sends 3 legs and a three-city check 4, against 2 for a single city.
   - Total sends per search stay bounded by the shared budget (20) and the Ignav caps.
   - Expected effect: about +1 to +3 Ignav requests per search (V44: 10 and 8), roughly US$0.002–0.006.
   - *Measured:* `providers.ignav.sends` per search.
2. **Timeouts.** A multi-city check waits for its slowest hotel request.
   - In V44 the two-city checks that started at the beginning of the round finished in 13.3–13.5 s: Frankfurt–Yerevan (hotels 3.5 and 7.0 s, in parallel) and Lisbon–Cairo.
   - Both V44 time-limit outcomes were checks started in round 2 (at 12.2 and 13.3 s), not checks slowed by their stays.
   - *Measured:* time-limit outcomes and Nuitée timeouts.
3. **Less variety in the slots.** Both V2 slots can go to multi-city trips (the C$3,000 replay).
   - The current engine's lead trip is still checked in round 0, and the V2 refill uses single-city trips next in the order.
4. **Prefetch assumed when it is not running.** `v2-optimizer` reads the setting alone. The live lane also requires a verification session and no `applyNuiteeLiveStays` option.
   - Both conditions hold for team searches today. If prefetch were off in practice, multi-city checks would be optimistic (up to the V44 time-limit pattern) but still bounded by the caps.
5. **Unchanged paths:** `execute()` (benchmark only) and the sequential default, both shown by tests.

**The 0.9 factor is provisional.** It rests on 12 completed Nuitée requests from two searches. It is kept if validation meets section 5; otherwise see the decision rules there.

## 3. Rollback (verified 4 December)
- **V44:** `.cache/v44-87dee5c.zip` (kept in the `globevoy-v44` worktree) hashes to `lFaOaDhyAgYwmytG5pf+e/2W9RPTDnmfYB6BZJoPzhA=`. This equals published version 44 and the current `$LATEST`.
- **Older published versions:** 42 (`596oS6IO…`) and 43 (`qN5dTueZ…`) remain published, and their zips are kept in the `globevoy-v42` and `globevoy-v43` worktrees.
- **Rollback steps:** redeploy the V44 zip with a revision guard, then wait for the function to update. No setting change is needed (FIX-3 adds no setting).

## 4. V45 package and deployment procedure (after approval)
**Candidate check (done).** `node ops/release/package-backend.cjs --output v45-candidate-031ff61 --enable-production-accounts` from 031ff61:
- 4,507 files;
- SHA-256 `sLhJt12c7FNDxFRyIhzNJmMusXafS0sMvvmgheO5CrQ=`.

Compared file by file with the V44 zip:
- **no file added or removed**;
- **changed:** `services/domain/planner-v2/v2-optimizer.js`, `services/domain/planner-v2/verification-planner.js` and `launch-manifest.json` (build metadata);
- **unchanged:** `lambda-settings.json` and every other file.

**Release steps:**
1. **Merge** #242, #243 and #244 (owner).
2. **Build from the merge commit:**

   ```
   git worktree add --detach ../globevoy-v45 <main-merge-sha>
   cd ../globevoy-v45
   node ops/release/package-backend.cjs --output v45-<sha7> --enable-production-accounts
   ```

   Confirm that the file diff against the V44 zip is the same three files.
3. **Deploy, revision-guarded and with the hash checked:**

   ```
   aws lambda get-function-configuration --function-name globevoy-recommendations --query RevisionId
   aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/v45-<sha7>.zip --revision-id <rev>
   aws lambda wait function-updated --function-name globevoy-recommendations
   aws lambda publish-version --function-name globevoy-recommendations --code-sha256 <new sha> --description "V45 main <sha7>: GV-REC-V2-HANDS-ON-FIX-3 (prefetch-aware multi-city verification order)"
   ```

4. **Smoke check** (no search): `node ops/planner-v2/hybrid-readiness.cjs readiness` on the configuration. Expected:
   - team mode on;
   - hybrid on;
   - SerpApi off;
   - collection off.
5. **Frontend:** unchanged; no frontend deploy.

## 5. Controlled hybrid validation (3 searches, owner's account, after deployment)
**Searches:** Toronto, 1 adult, flexible dates, at **C$1,500, C$2,500 and C$3,000**.
- Signed in as the owner (team mode). Run one at a time, at least 2 minutes apart.
- **No other change:**
  - SerpApi off;
  - calendar collection off;
  - calibration 1.89;
  - same caps.
- **Expected provider use:**
  - about 9–13 Ignav requests per search, 40 at most in all, ≈ US$0.08;
  - about 8–10 Nuitée requests per search;
  - no calendar or SerpApi requests.
- **Stop rule:** stop if the Ignav usage log shows refusals other than the guard, a Nuitée error rate well above V44, or any search displays a trip over the protected budget.

**Collecting the evidence (read-only, nothing paid):**

```
aws logs filter-log-events --log-group-name /aws/lambda/globevoy-recommendations --start-time <ms> --end-time <ms> --output json > .cache/v45-validation-logs.json
node ops/planner-v2/validation-report.cjs --logs .cache/v45-validation-logs.json --budgets 1500,2500,3000 --baseline .cache/v44-report.json --json .cache/v45-report.json
```

To rebuild the baseline, run the same tool on the V44 searches of 3 December 18:53:30–18:56:30 UTC, with `--budgets 2500,3000`.

**The tool reports, per search:**
- generated and budget-feasible candidates, and the split by 1, 2 and 3 cities;
- the verification order and model, and the routes in the live slots;
- calendar cells used;
- per check: planned and live flights, planned and live hotels (internal only), the outcome and reason, and start and elapsed times;
- displayed trips and budget use;
- total, V2, Ignav and Nuitée latency;
- Ignav and Nuitée requests, with Ignav's estimated cost.

The analytics CSV adds the per-trip `plannedFlightsUsd` and `plannedHotelsUsd` and the leg sources, when needed.

**Comparison points:**
- **V44** (3 Dec, before the calendar), from the tool:

  | Measure | V44 |
  |---|---|
  | Multi-city trips in V2 live slots | 0 of 4 |
  | Checks | 8 (4 ok, 2 time limit) |
  | Multi-city checks | 3 (1 ok) |
  | Ignav requests | 18 (10 and 8) |
  | Nuitée requests | 17 (1 timed out) |
  | Median total latency | 26.3 s |

- **FIX-3 offline replay** (4 Dec, `GV-REC-V2-HANDS-ON-FIX-3.md` section 3):

  | Budget | Expected first live slot |
  |---|---|
  | C$1,500 | Fort Lauderdale |
  | C$2,500 | Lisbon–Madrid |
  | C$3,000 | Barcelona–Lisbon, then Las Vegas–Mexico City |

  Fare data changes daily, so the routes may differ. The shapes (multi-city share of the feasible pool) should be similar.

**Decision rules for the provisional 0.9 factor:**

| Result | Decision |
|---|---|
| A multi-city V2 trip reaches a live slot at C$2,500 and C$3,000; time-limit outcomes ≤ 2 of the checks across the 3 searches; Nuitée timeouts ≤ 1 per search; Ignav ≤ 13 per search | Keep 0.9 and record it. Proceed to SerpApi integration |
| Multi-city trips are checked but time out (their hotels exceed the deadline) more than once | Lower the factor (for example to 0.75, an offline change with a test), or roll back to V44. A small new test is needed before more searches |
| Multi-city trips are checked and fail on price | Correct behaviour. Keep 0.9; the planned-vs-live evidence goes to the calibration work |
| No multi-city trip reaches a slot | Inspect `planned` and `verification.model`. If the model shows `sequential`, the prefetch setting is not seen and this is a bug |

## 6. Supplier restriction (known, not resolved)
- **Nuitée** remains the primary accommodation provider, and V2 has no Price Index path (tested).
- **The current engine** still has `PRICE_INDEX_STORAGE=on` and `PRICE_INDEX_PLANNING=on`, and loads the 467 stored summaries for hotel estimates (`GV-REC-V2-HANDS-ON-FIX-3.md`, section 4). The opportunity catalogue builder also forces them on.
- **Scope:** this release does not change that. The 2 December acceptance target "restricted Nuitée paths unused" is therefore **not met** for the current engine, and stays open as a separate owner decision.
