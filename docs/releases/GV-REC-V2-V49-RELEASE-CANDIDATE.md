# GV-REC-V2-V49: release candidate, combined regression and deployment

**Branch:** `release/v49-rc`, from `main` `e11f3a2` (production V48). **Status:** candidate only. Nothing is merged to `main`, deployed, collected or activated. Every step in section 5 needs owner approval.

## 1. What is integrated
Merged in this order, each with `--no-ff`:

| PR | Branch | Head | Runtime effect after deploy |
|---|---|---|---|
| #265 | `docs/v48-coverage-audit` | `0366a08` | None (documentation) |
| #266 | `docs/roadmap-v48` | `47757f2` | None (documentation) |
| #269 | `feat/v49-calendar-gap-manifest` | `410c319` | None until calendar collection is enabled. The job handler accepts an exact `jobs` list. Without `jobs`, behaviour is unchanged |
| #270 | `feat/v49-nuitee-rate-deadline` | `e42097c` | Inert until `NUITEE_RATE_DEADLINE=on`. Adds hotel and offer counts to the verification analytics event (counts only) |
| #271 | `feat/v49-schedule-collector` | `5ab93b9` | None. The schedule modules are packaged, but no runtime path imports them |
| #276 | `fix/v49-agoda-metro-keys` | `3512a64` | **Active on deploy.** Hotel supply for Montreal, Beijing, Shanghai, Washington, Reykjavik and Dakar is read by stable city ID |
| #273 | `codex/gv-v49-archive-integration` | `507a7cf` | Inert until `PLANNER_V2_BALANCED_ARCHIVE_SHADOW` or `_TEAM` is `on`, and then for verified team only |
| #272 | `docs/v49-report` | `d909371` | None (documentation) |

**Not integrated:**
- #267: the offline archive replay and the experimental verification selector, which stays out of runtime.
- #268, #274 and #275 (Codex schedule and hub experiments).
- #248 and #262 (SerpApi, awaiting written permission).

**Conflict:** only `scripts/run-tests.mjs` (#270 and #271 test registrations), resolved by keeping both. Every registered test file exists, and none is registered twice.

**No new provider, collection or experimental flag is enabled. No setting changes.**

## 2. Combined regression
| Check | `main` `e11f3a2` | `release/v49-rc` | Result |
|---|---|---|---|
| `npm run test:repo` | passes | passes (2 commands) | No regression |
| `npm test` (default groups) | passes, 111 commands | **passes, 118 commands** | No regression. The 7 extra commands are the new V49 test files: calendar plan, Nuitée deadline, experiment and audit, schedule collector, Agoda keys, archive rollout |
| Release group | `production-config.test.mjs` fails | `production-config.test.mjs` fails | Pre-existing local failure, not a regression: `Cannot find module '../../web/node_modules/typescript'` (web dependencies are not installed in these worktrees). CI installs them |
| Release tests after that one, run separately | all pass (3 + 3 + 6 + 4) | all pass (3 + 3 + 6 + 4) | `account-build-config`, `package-backend`, `live-ancestry`, `auth-custom-domain` |

**Output equivalence (offline, hands-on V2 probe, Toronto, C$2,500):**

| Setting | Output hash | Same as `main` |
|---|---|---|
| `main`, defaults | `c34ac651…` | — |
| Candidate, `FARE_MAP_AGODA_CITY_KEYS=off` | `c34ac651…` | **Yes, byte-identical** |
| Candidate, defaults | `6b82893e…` | No. The only difference is Montreal's hotel supply (#276) |

#273 with both archive switches off, and with shadow on for a non-team request, also gives `c34ac651…`.

**Agoda fix, offline before and after (#276):**
- V2 attractiveness rank of 443: Montreal 387 → 65, Beijing 383 → 109, Shanghai 389 → 72, Washington 406 → 161, Reykjavik 388 → 17, Dakar 415 → 423.
- Opportunity world: 375 → 380 cities.
- Toronto fare-map output: unchanged. These cities' Toronto fares are filed under city codes the optimizer drops (report, section 6).

**Package comparison** (`node ops/release/package-backend.cjs --enable-production-accounts`, local `.cache/` only):
- Candidate `670ebd7`: 4,516 files, SHA-256 (base64) `BnRnDnrcJX6l7RsgMoBTyJuNBWElxhgIFpRWLcIsbF4=`.
- `main` `e11f3a2`, built the same way: SHA-256 (base64) `tyTmYae2veSVs7L/XWwF9noMsU5d6ED7FLrdGYH8qvs=`.
- **Removed:** none. **`lambda-settings.json`:** unchanged.
- **Added (7):**
  - `fare-map/agoda-summary-keys.js`;
  - `planner-v2/archive-rollout.js`, `planner-v2/candidate-archive.js`;
  - `schedules/schedule-collector.js`, `schedules/schedule-normalize.js`, `providers/schedules/aerodatabox/aerodatabox-fids.js`;
  - `providers/stays/nuitee/nuitee-rate-deadline.js`.
- **Changed (12):**
  - `launch-manifest.json` (build metadata);
  - `analytics/verification-analytics.js`;
  - `calendar/calendar-collector.js`, `calendar-job.js`, `calendar-priorities.js`;
  - `fare-map/fare-map-optimizer.js`;
  - `live-fares/nuitee-live-stays.js`;
  - `planner-v2/planner-core.js`, `planner-search.js`, `v2-optimizer.js`;
  - `tours/generated-tour.js`;
  - `providers/stays/nuitee/nuitee-hotel-708c.js`.

The local build is not byte-reproducible against the deployed V48 code hash, because `launch-manifest.json` carries build metadata. Compare file lists, not zip hashes.

**Test changed for review (#276):** one assertion in `planner-v2-hands-on-fixes.test.cjs` compared the cheapest trips of two different top-12 sets. It is replaced by an exact per-leg check, which passes with the fix on and off.

## 3. Risks
- **Agoda keys (on by default):** five cities gain hotel supply, so V2 ranking and the opportunity world change for them. Toronto fare-map output does not change.
- **Calendar `jobs`:** an invalid list is refused (`calendar-job-jobs-invalid`) before any request.
- **Nuitée counts:** analytics events gain three integer counts per stay. No provider content is stored.
- **Archive:** with a switch on, a team search runs a second bounded planner pass, adding up to 650 ms. That is cooperative, so it can overrun slightly.

## 4. Approvals needed, in order
1. Merge #265, #266, #269, #270, #271, #276, #273 and #272 to `main` (or merge this branch). Owner.
2. Deploy, using the steps in section 5. Owner.
3. Separately, as their own approvals: calendar collection (an option from the calendar plan), the Nuitée 8 s experiment, an archive shadow window, AeroDataBox Pilot 1. None follows from the deployment.

## 5. Deployment (after approval)
1. **Build from the merge commit on `main`:**

   ```
   git worktree add --detach ../globevoy-v49 <main-merge-sha>
   cd ../globevoy-v49
   node ops/release/package-backend.cjs --output v49-<sha7> --enable-production-accounts
   ```

   Confirm the file list against the V48 build matches section 2: 7 added, 12 changed, none removed, `lambda-settings.json` unchanged.
2. **Record the rollback point.** Version 48 is published. Save the current configuration and its settings hash (V48 baseline `0a59baf82da55676`).
3. **Deploy, revision-guarded:**

   ```
   aws lambda get-function-configuration --function-name globevoy-recommendations --query RevisionId
   aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/v49-<sha7>.zip --revision-id <rev>
   aws lambda wait function-updated --function-name globevoy-recommendations
   aws lambda publish-version --function-name globevoy-recommendations --code-sha256 <new sha> --description "V49 main <sha7>: Agoda city keys; inert Nuitée deadline, calendar jobs, balanced archive"
   ```

4. **Confirm nothing else changed:**
   - the settings hash still equals the V48 baseline;
   - `NUITEE_RATE_DEADLINE`, `PLANNER_V2_BALANCED_ARCHIVE_SHADOW`, `PLANNER_V2_BALANCED_ARCHIVE_TEAM`, `IGNAV_CALENDAR_COLLECT`, `PLANNER_V2_DATE_PASS` and every SerpApi switch are unset;
   - `node ops/planner-v2/hybrid-readiness.cjs readiness` shows team mode on, hybrid on, SerpApi off and collection off.
5. **Smoke check (owner's account, one team search):**
   - Toronto, C$2,500, flexible;
   - expect V48 behaviour and provider use within V48 ranges (Ignav 2–10 requests, Nuitée up to 20 sends).
   - The verification event should carry `stayAvailability` counts and no archive diagnostics.
6. **Frontend:** unchanged; no frontend deploy.

## 6. Rollback
| Problem | Action | Effect |
|---|---|---|
| Agoda key change is unwanted | Set `FARE_MAP_AGODA_CITY_KEYS=off` (revision-guarded configuration update) | Output identical to V48 (section 2) |
| Any other regression | Publish version 48's code again with a revision guard, or point the caller back to version 48 | Full return to V48 |
| Archive trial misbehaves (only if switched on) | Switch `PLANNER_V2_BALANCED_ARCHIVE_TEAM` off, and `_SHADOW` off for load, timeout or memory | Incumbent V48 plan |
| Nuitée deadline (only if switched on) | Unset `NUITEE_RATE_DEADLINE` | V48 rate search |
| Calendar collection (only if enabled) | `IGNAV_QUOTA_KILL=on`, then unset `IGNAV_CALENDAR_COLLECT` | All Ignav spending stops at once |

No data migration is involved, and no stored data is written by the deployment itself, so rollback needs no clean-up.
