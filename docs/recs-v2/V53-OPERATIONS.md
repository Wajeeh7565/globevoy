# GV-REC-V2-V53: integration, production readiness and customer experience

Prepared 7 December 2026. Nothing was merged, deployed or enabled. No paid provider request was made. The investigation used
production logs, IAM, S3 and DynamoDB read-only.

## 1. Release candidate (Task A)

**Branch:** `integration/v53-rc` (`51666c7`)

It merges, in order:

1. `origin/main` `9bfbec8`;
2. #284 `fix/v51-runtime-tzdata` `2a2eb63`;
3. #289 `codex/gv-v52-integrated` `4328f6d`, which replaces #285, #286 and #287;
4. #288 `fix/ignav-calendar-time-budget` `2d81903`;
5. #291 `fix/v52-nuitee-early-stays` `8f2f862`;
6. #292 `docs/v52-operations`.

**Conflicts:** only `scripts/run-tests.mjs` (registration lines from #288, #291 and #292). Every registration is kept.

**#290 (Codex, stacked on #289)** is reviewed but not included. Its runtime edits are inert unless an offline caller passes them:

- `ranking.rank` gains `groupOf`, which defaults to `null`;
- `v2-optimizer` gains `observeStages` and `observeScope`, which are only active when `options.observeStages` is passed;
- `brief-options` changes region-family matching, but only the `ops/` scripts and tests import `brief-options`.

So #290 keeps its offline boundary. It can merge after #289 without changing serving.

| Check | Result |
|---|---|
| `npm test` (5 groups) | PASS, 131 commands |
| `npm run test:repo` | PASS |
| Release group (package, Docker targets, ancestry, auth domain, account build, production config, frontend-only) | PASS, 7 commands (the worktree needs `web/node_modules`; without it `production-config` fails on unchanged `main` too) |
| Disabled-mode equivalence (V2 on the 4 Dec fixture, guest and team, C$1,500 to C$5,000, 28 time-zone probes) | Identical to `main` |
| Guest and member behaviour | Every new control is unset in production (below), and the equivalence above holds |

**Package:** `.cache/v53-rc-51666c7.zip`, 4,525 files. Lambda console SHA-256 (base64): `8b6VoITPqcGmJOz/oZ3Yo2v7t9NwDCClI5urKbsXdD4=`. Built with `--enable-production-accounts`.

**Configuration:**

- Production has 68 settings, with configuration hash `859fa196a9bfa28ef48847a0` (SHA-256 of sorted names and values, first 24 hex). Recompute it before deployment; a different value means the configuration drifted.
- These settings are unset and must stay unset at deployment: `NUITEE_EARLY_STAYS`, `NUITEE_STAY_GRACE_MS`, `NUITEE_RELIABILITY_SCOPE`, `PLANNER_V2_BALANCED_ARCHIVE_TEAM`, `PLANNER_V2_BALANCED_ARCHIVE_SHADOW`, `IGNAV_CALENDAR_COLLECT`, `IGNAV_CALENDAR_APPROVED`.
- The analytics `configurationFingerprint` includes the commit (`algorithmVersion`), so it changes with any new code. Compare the new value against its first production invocations, not against version 50's `4f35e12a10edbbc802f233d9`.

**Deployment** (owner approval required):

```powershell
cd C:\Users\Hassa\Downloads\globevoy-v53int
aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/v53-rc-51666c7.zip --publish --query "[Version,CodeSha256]"
# Expect CodeSha256 = 8b6VoITPqcGmJOz/oZ3Yo2v7t9NwDCClI5urKbsXdD4=; then one guest smoke search and one team smoke search.
```

**Rollback:** version 50 is `main` `9bfbec8`, CodeSha256 `QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=`. Version 49 is the earlier rollback.

The function URL serves `$LATEST`, so rolling back means deploying the version 50 code again:

```powershell
aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://C:/Users/Hassa/Downloads/globevoy-v51int/.cache/v51-9bfbec8.zip --publish --query "[Version,CodeSha256]"
# Expect QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=
```

## 2. Root cause of what customers actually saw (Task B)

**Source:** 69 production searches from 4 to 6 December (`gv-verification-invocation` events), covering 245 candidate checks. 51 were guest searches and 18 member or team searches. Sanitized per-search rows for Codex are in `gv-v53-search-diagnostics.json` in the shared notes. They contain no ids, no exact budgets and no dates (production does not log dates).

**Engine.** Guests use the V1 fare-map engine with one trip per page (`want=1`). "Show other trips" pages through spares.

Member and team pages use several cards. Team searches add a V2 lane: 2 slots, a 22 s deadline and the V2 hotel prefetch. 6 of the 69 searches were V2 team searches.

Each search checks a candidate pool of 2 to 31 trips, and verifies up to 8 of them live.

**Outcome of every live check:**

| Outcome | Checks | Meaning |
|---|---|---|
| Shown | 84 | Verified and displayed |
| Verified, not shown | 48 | Passed spares; a guest page shows only one trip |
| Over the protected budget after live prices | 35 | Live hotels (18) or live totals exceed the protection. The hotel estimate is too low for those cities |
| Rejected by the travel-burden guard after live flights | 30 | 29 of them multi-city. Rules: `insufficient-nights-for-travel-burden`, `insufficient-usable-destination-time`, `too-much-of-trip-is-spent-in-transit` |
| Live flight unavailable | 24 | No live fare for a leg. All three C$10,000 to C$15,000 guest searches on 4 December ended empty for this reason |
| Not started (time limit) | 17 | The late-start guard skipped them near the 15 s guest deadline |
| Hotel timeout | 4 | A Nuitée quote was cancelled or timed out |
| Hotel not confirmed | 3 | Quotes answered, and no offer passed the stay rules |

**Halifax at about C$1,100 on a C$2,000 to C$3,000 budget, and Mexico City again and again:**

1. **The guest pool is narrow and deterministic for a budget band.** At C$2,000 to C$3,000 the pool held 22 to 25 trips. The same head candidates were checked in the same order each time:
   - Prague>Lisbon, Mexico City and Marrakech>Warsaw (pool 25);
   - Mexico City, Halifax and Kingston (pool 22).

   Of 51 guest pages, Mexico City was shown 11 times and Halifax 9 times: 39% of guest results.
2. **The higher-value candidates fail live checks, so the fallback wins.**
   - International multi-city heads failed the travel-burden guard (for example a 2-night first stop that needs 3 nights or 44 usable hours) or came in over budget on live hotels.
   - Halifax (planned US$775, about C$1,080) and Mexico City (planned US$663 to US$851) are the realistic domestic or near-international fallback tier. The page shows them because they are what passed, not because the engine prefers cheap trips.
   - The protected limit for that band was US$1,323 to US$1,654, so the shown trip used about half of it.
3. **The C$2,500 page is not the cheapest trip.** It is the first tier that survived verification. Better utilization therefore needs fewer late failures, not a different sort order.

**Repetitive or empty multi-city.**

- 107 multi-city checks produced 24 shown trips (22%).
- 29 multi-city checks failed the travel-burden guard only after their flights were bought. That cost 71 Ignav requests and 4 Nuitée quotes that could not produce a result.
- Five searches showed nothing:
  - three guest C$10,000 to C$15,000 searches (every leg flight-unavailable, on exotic chains such as Cairo>Aktau and Daegu>Da Nang);
  - one member C$3,000 to C$4,000 search where all three candidates lost hotels to timeouts;
  - one guest C$3,000 to C$4,000 search that hit the time limit.

**Where promising alternatives were lost** (the categories the assignment asked about):

| Stage | Evidence |
|---|---|
| Never loaded or never generated | Not observable for guests in production (only the pool size is logged). The fixture replay cannot reproduce exact searches without dates |
| Rejected by budget or feasibility protection before live checks | Not logged |
| Rejected by the travel-burden guard after live flights | 30 checks: **the largest avoidable loss** |
| Removed during ranking, or not selected for verification | Not logged for guests. For team, `planner-v2-live` logs the planned V2 list (6 events) |
| Rejected by live flight verification | 24 checks |
| Over budget after live prices | 35 checks |
| Lost to hotel timeouts | 4 checks (with 17 Nuitée sends cancelled by the deadline, and 5 client timeouts) |
| Removed in final assembly | 48 passed spares were not shown because `want=1` |

**Exact causes for Codex** (offline fixes, each default off and measured separately):

1. **Apply the travel-burden and usable-time guard before verification**, using planned flight durations, or stop generating 2- or 3-night stops behind long-haul legs. This removes about 30 doomed checks per 69 searches and frees their sends for the next candidate.
2. **Calibrate hotel estimates for the cities that fail `hotels-exceed-protected-budget`** (18 checks). The Price Index is already used in planning. The miss is the per-city level for Lisbon, Barcelona, Kingston, Dallas and Guatemala City.
3. **Rotate guests through the verified spares** (48 passed and not shown), or show a second verified trip. The repetition is a display rule, not a lack of verified trips.
4. **Do not head the pool with exotic C$10,000+ chains** whose legs have no live fares (Cairo>Aktau, Daegu>Da Nang>Bangkok).

To observe the never-generated and ranking stages in production, the owner can enable `GV_ANALYTICS_EXACT_VERIFICATION_INPUTS=on`. It logs exact dates and budget, so it needs a privacy decision. Without it, these stages can only be replayed offline on synthetic inputs.

## 3. Nuitée reliability in the integrated release (Task C)

**Production, 4 to 6 December** (247 Nuitée sends): 225 answered (p50 6.1 s, p90 10.4 s, max 12.0 s), 17 were cancelled by the deadline and 5 timed out. This matches V52.

**Findings:**

- **The team prefetch makes early stays redundant for team searches.** With `PLANNER_V2_HOTEL_PREFETCH=on` (production), every team candidate's stays already start with its flights (`early=!v2HotelPrefetch` in `generated-tour.js`). `NUITEE_EARLY_STAYS` therefore adds nothing to a team search.
  - A team-only experiment of early stays would measure nothing. The release now records `earlyStaysCoveredByV2Prefetch` when that happens.
  - Guest checks, 73% of all checks, had **no** early sends (0 of 161). That is where early stays would matter.
- **Changed flight dates waste prefetched hotel quotes.** Of 15 team checks with prefetched stays, 7 quoted hotels again after flights moved a check-in. That is 9 extra Nuitée sends out of 22 prefetched. Early stays reuse the same prefetch, so expect the same rate.
  - Each extra send is metered by the send cap. It can take a send a later candidate would have used.
- **The planner's completion model vs scheduling.** The V52 offline model assumed hotels start at flight start for early candidates. Production confirms the prefetch starts at about 200 ms, with flights at about 300 ms.
  - The 98% completion figure is still simulated. **It is not a measured production result.**
- **Grace.** Pending quotes are preserved during the grace period, and no new send starts (tests: `nuitee-stay-grace.test.cjs`, grace verifies with no new send; hard limit respected).
- **Classification (fixed in #291, `8f2f862`).** `hotelOutcome` now uses Nuitée's own rate categories:

  | Outcome | Cause |
  |---|---|
  | `provider-error` | Transport failure, authentication failure, invalid request, rate limit, 5xx or malformed reply |
  | `over-budget` | The stays were priced and the trip came in over the protected limit |
  | `unavailable` | Only `inventory-unavailable` or `empty-offers` |
  | `rejected` | Offers came back and failed the stay rules |
  | `other-stage` | Hotels answered and the itinerary guard failed |
  | `timeout` | Takes precedence over all of the above |

  Previously, an HTTP 5xx with a hotel-stage reason was counted as no availability.

**Experiment design** (owner approval; team only, matched inputs, arms alternate per search):

| Arm | Settings (team scope only) | What it measures |
|---|---|---|
| A: control, guest-like | `PLANNER_V2_HOTEL_PREFETCH=off` | Hotels start after flights, as for guests |
| B: early stays | A + `NUITEE_EARLY_STAYS=on`, `NUITEE_EARLY_STAYS_MAX=2` | Early start for the first two candidates |
| C: grace | A + `NUITEE_STAY_GRACE_MS=3000` | Finishing pending quotes |
| D: both | B + C | Combined |
| (E) current | `PLANNER_V2_HOTEL_PREFETCH=on` | Today's team behaviour (prefetch for all) |

- **Size:** 8 matched searches per arm, so 32 searches for A to D (40 with E).
  - Toronto, C$2,000, C$2,500 and C$3,000.
  - Flexible dates; one and two adults; single-city and multi-city.
  - The same 8 inputs in every arm.
- **Measures:**
  - verified trips per search;
  - Nuitée answered, timeout, provider-error and cancelled counts;
  - grace used (ms);
  - extra Nuitée sends after date changes;
  - Ignav and Nuitée sends per search;
  - latency;
  - protected-budget violations, which must be 0.
- **Stop conditions:** more than 20 sends in any search, or any budget violation.
- **Maximum cost:** 40 × 20 Ignav sends = 800 requests, US$1.60 at US$0.002 each. About 270 are expected (6.7 a search). Nuitée rate searches are listed as free. Split it over two days to stay inside the 270-a-day live reserve.
- **Guest effect:** guest effect needs `NUITEE_RELIABILITY_SCOPE=all`, a public rollout setting. It is not proposed until the team result is positive.

## 4. Archive gates (Task D)

**Machine run (not Lambda):** the paired `off`/`shadow`/`team` replay from #289, run on this Windows machine. 2 concurrent workers, 6 replicates, 9 workloads, 54 pairs per arm, November fixture `globevoy-fare-snapshot-v4`. The run added three C$5,000 stress cases: January; February with two adults; rolling.

| Gate | Shadow | Team | Verdict |
|---|---|---|---|
| Paired p95 overhead ≤ 100 ms | +264 ms | +318 ms | **Fail on this machine** (medians +60 to +235 ms) |
| Peak RSS growth ≤ 10% | 34.2% (one replicate of `two-adults-rolling`, the others ≤ 1%) | 1.3% | **Shadow needs a rerun** |
| No protected-budget violation | 0 | 0 | Pass |
| No lost useful shape or protected floor | No shape lost | No shape lost; **3-city floor US$2,284 → US$2,400** in `jan-high-budget` (C$4,000) | **Team fails** |
| No request-envelope increase | Max +0 | Max +0 | Pass |
| Disabled and shadow selections equivalent | 54 of 54 identical | n/a | Pass |
| Guest behaviour unchanged | Archive requires verified team V2 (`archiveMode`) | | Pass |

**C$5,000 stress:**

- January and February-with-two-adults fall back safely: `request-envelope-regression`, not selected, sends unchanged at 14 and 17.
- Rolling C$5,000 is selected, with 20 → 19 sends.

**Verdict:** not ready for team activation.

- The protected 3-city floor regression at C$4,000 is a code finding for Codex. The runtime gate selected that plan despite a higher shape floor.
- The overhead must be re-measured on Lambda (1,769 MB, Node 24) before any decision. That run needs either the staging function or Docker. Docker was not running here, and deploying to staging is an infrastructure change for the owner.

**Archive-only activation and rollback** (only after the gates pass on Lambda):

1. Set `PLANNER_V2_BALANCED_ARCHIVE_SHADOW=on` for one day. Then set `PLANNER_V2_BALANCED_ARCHIVE_TEAM=on`.
2. Change no other experiment at the same time.
3. **Rollback:** unset both settings.

## 5. Calendar collection readiness (Task E)

- **Safeguards verified in the release:** the integrated suite passes the 9 paid-safety tests. They cover:
  - the per-origin lease;
  - resumable run records;
  - per-round saves;
  - two-failure storage stop;
  - the 20 s reserve;
  - quota across killed runs;
  - partial completion.

  The runner sets `AWS_MAX_ATTEMPTS=1` and a 120 s read timeout.
- **Remaining window:** a provider response that arrives after a round starts but before that round's save is paid and not recorded.
  - If the invocation dies in that window, the resume buys those pair-months again: at most one round of 4 (concurrency 4), about US$0.008.
  - The quota ledger still counts both purchases. Ignav offers no idempotency key, so **exactly-once billing is not claimed**.
- **IAM:** the production role's `CalendarAccessPolicy` allows `s3:GetObject` and `s3:PutObject` on `arn:aws:s3:::globevoy-fare-calendar-083409/fare-calendar/*`, plus `s3:ListBucket` on that prefix.
  - That covers `fare-calendar/YTO/lock.json` and `fare-calendar/YTO/runs/*.json`.
  - Conditional writes (`If-None-Match`, `If-Match`) need no extra action, and the lock is released by an overwrite (no `DeleteObject`). No IAM change is needed.
  - Only `matrix.json.gz` exists today.
- **Deferred jobs**, re-planned against the current matrix: 111 jobs in 8 events (the December LIS→OPO month is dropped as ending). Plan mode: at most 111 requests, about US$0.22.
  - `v53-cal-001` contains every targeted gap: LIS→OPO January to March, CMN→LIS March, and YYZ↔LIS, OPO→YYZ, YYZ→CMN, YYZ↔YWG and BCN→YYZ for March. Then 3 high-value outbound jobs.
  - Events 002 to 008 hold the remaining January and March markets.
  - The files are in the session scratchpad: `v53/deferred/v53-cal-00N.json`.

## 6. Priced evidence for Codex (Task F)

`gv-v53-priced-evidence.json` (shared notes, outside Git, 5.1 MB) has 12,345 rows for the 293 two-way markets, December 2026 to May 2027:

| Source | Rows | Kind |
|---|---|---|
| Travelpayouts cached | 2,434 | Monthly cheapest (with that fare's date) |
| Travelpayouts month matrix | 4,198 | Date-pass rows (exact dates, stops and duration when known) |
| Ignav cheapest dates | 5,713 | Calendar cells (physical airports) |

- **Fields in each row:**
  - `cityId`, `market`, `direction`, physical `from`/`to`, and `torontoSideIsMetro` (YTO is a metro code);
  - `kind`, local `date`, `month`, `price`, `currency`, `source`;
  - `observedAt`, `expiresAt`, `fresh`, `stops`, `durationMinutes`.
- Limitations are listed in the file. Expired rows were excluded at read, and some rows expire within hours of the build. Retention follows the table TTL (7 days) for Travelpayouts; Ignav calendar terms allow reuse.

**Reconciliation:**

- **Now:** 287 of the 293 markets still have fresh priced evidence in both directions. Six lost a direction as rows expired: BOD, SPU, LCA and GND are return-only; BOJ is outbound-only; SID has no rows.
- **90 vs 93:**
  - 90 markets became two-way: 64 from none and 26 from outbound-only.
  - 93 is those 90 plus 2 that became outbound-only and 1 that became return-only.
  - The one return-only market is USM (Koh Samui), with calendar return cells and no outbound row.

## 7. Gemini's destination corrections (Task G)

Gemini's work is uncommitted in `globevoy-gemini` (branch `audit/gemini-destination-data`). I read it without changing it.

- **What it changes:**
  - it modifies `unified-city-registry-1000-668b.json` and `city-intelligence-510c.json`;
  - it adds five V52 datasets, a validator, ops scripts, five audit documents and one test-runner line.
- **Manifest:** 553 factual changes over 513 destinations. It also recalibrates 500 entries and has 11 airport, 22 accommodation and 52 Group 1 review items.

| Category | Count | Status |
|---|---|---|
| 1. Geographic coordinates | 69 (mostly airport to city centre) | The #292 validator accepted 64 latitude and 63 longitude changes; 11 large moves need owner review. Every source URL is a site home page (`geonames.org/`), not a record, so "verified" is not traceable per row |
| 2. Time zones and naming | 25 time zones, 2 display names, 3 aliases, 3 text fixes | All 25 time zones and both display names were accepted |
| 3. Airports needing provider coordination | 4 airport-code cleanups, 1 gateway, 11 recommendations | 8 accepted, 1 owner decision, 4 stale (`chicago-us`, `fort-lauderdale-us`, `miami-us`, `cincinnati-us`: Gemini's "from" no longer matches), 2 no-change. Fare city codes and Agoda keys must change together (V50 rule) |
| 4. Regional classification | 448 region-cluster + 59 world-region changes | Not mechanical facts: they change grouping and the guest pool. Replay before adoption |
| 5. Subjective tourism enrichment | 500 theme-score recalibrations (510C) plus `destination-interests-v52.json` | Subjective. Changes ranking, so it needs an A/B against interest relevance |
| 6. Group 1 and Group 2 | 52 Group 1 proposals | Owner decision (validator routes them there) |
| 7. New connectivity datasets | `regional-connectivity-v52.json`, `destination-roles-v52.json` | New inputs with no runtime consumer yet. Review the schema with Codex |

**Gemini's three reported backend failures were not reproduced.**

- The unchanged `main` and `main` with Gemini's files copied on top both pass all 88 backend commands.
- In the other groups, both fail the same single command (`validate-gv-live-712c`, missing `typescript` in a fresh worktree without `npm install`). That failure is environmental: with `web/node_modules` present it passes 16 of 16.
- The overlay therefore adds no failures. Gemini's audit documents do not name the three failures, so ask Gemini for the commands.

**Recommended order:**

1. Time zones and display names (category 2).
2. Coordinates in one batch, with a distance and travel-burden replay.
3. Airports with provider coordination.
4. Regional and theme changes, each as its own default-off experiment.
5. Group proposals at the owner's decision.

Never merge the whole dataset as one change.

## 8. Live acceptance plan (Task H)

**Cases:** Toronto (YTO), 7 budgets: C$1,000, 1,500, 2,000, 2,500, 3,000, 4,000 and 5,000. Each budget runs three matched cases:

- (a) single-city, fixed dates (14 to 20 January 2027), 1 adult, culture;
- (b) multi-city, flexible January, 1 adult, food and nature;
- (c) flexible February, 2 adults, beach and relaxation.

That is 21 guest searches, run as a guest with a fresh browser profile, plus the same 21 as the team user, for 42 searches.

**Measures per search** (from `gv-verification-invocation` and the page):

- verified success;
- distinct destinations shown (over three "Show other trips" pages for guests);
- international or domestic;
- multi-city completion;
- budget use (live total divided by budget);
- interest match;
- flight and hotel failure reasons (with the new `hotelOutcome`);
- latency;
- Ignav and Nuitée sends;
- cost per verified trip.

**Baseline** from the last three days: guest searches show one trip, and 39% are Mexico City or Halifax. 22% of multi-city checks pass.

**Maximum cost:** 42 × 20 Ignav sends = 840 requests, US$1.68. About 290 are expected. Run on two days to stay inside the daily live reserve.

**Stop conditions:** more than 20 sends in a search, or a protected-budget violation. Do not adjust inputs to force a destination.

## 9. Owner approval checklist

| # | Decision | Maximum cost | Reversal |
|---|---|---|---|
| 1 | Merge #284, #288, #289, #291 and #292 (or deploy `integration/v53-rc`) and deploy the RC package | None (no new setting enabled) | Redeploy the version 50 zip |
| 2 | Run the 8 deferred calendar events (`v53-cal-001` first) with `ops/ignav/run-calendar-events.cjs --run` | 111 Ignav requests, US$0.22 | Matrix cells expire in 7 days |
| 3 | Nuitée team experiment (section 3, arms A to E) | 800 Ignav requests, US$1.60 | Unset the team settings |
| 4 | Live acceptance run (section 8) | 840 Ignav requests, US$1.68 | Read-only |
| 5 | Staging or Docker run of the archive gates on Lambda | None (no provider I/O) | Staging only |
| 6 | `GV_ANALYTICS_EXACT_VERIFICATION_INPUTS=on` to observe the pre-verification stages (privacy decision) | None | Unset |
| 7 | Gemini categories 1 to 3 (validated rows only) as a separate data PR | None | Revert the PR |
| 8 | Codex: pre-verification travel-burden guard; hotel calibration for the failing cities; guest spare rotation | None until a live trial | Default-off settings |

Not proposed: archive team activation (the gates fail), `NUITEE_RELIABILITY_SCOPE=all` (a public rollout), and any provider purchase.
