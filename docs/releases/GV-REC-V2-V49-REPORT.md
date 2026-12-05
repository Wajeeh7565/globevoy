# GV-REC-V2-V49: data coverage, provider reliability and infrastructure (consolidated report)

**Date:** 4 December 2026. **Baseline:** production V48 (Lambda version 48, `main` `e11f3a2`).

**What was not done in V49:**
- no production change;
- no provider activated;
- no paid request;
- no quota or budget change;
- no deployment;
- no implementation PR merged.

Every item below is offline work, ready for review or approval.

## 1. Deliverables
| Task | Branch / PR | Commit | Contents |
|---|---|---|---|
| A. V48 audit | #265 `docs/v48-coverage-audit` | `d1217e6` | Market-code reconciliation (412 markets; 205 two-way, 44 outbound-only, 163 no fare); cohort definitions for 75/77 cities and 82/86 routes |
| A. V48 record and roadmap | #266 `docs/roadmap-v48` | `b0305e7`, `9d29433` | Every trip labelled V1 or V2 (Fort Lauderdale→Santo Domingo is V1); what the date pass can and cannot explain; V49 milestone and status |
| B. Calendar coverage plan | `feat/v49-calendar-gap-manifest` (PR to open) | `1e12a1d` | `ops/planner-v2/calendar-plan/` planner and manifest command, 7 tests, `GV-REC-V2-V49-CALENDAR-COVERAGE-PLAN.md` |
| C. Nuitée audit and fix | `feat/v49-nuitee-rate-deadline` (PR to open) | `8714687` | `NUITEE_RATE_DEADLINE` (off by default), read-only coverage audit, 9 tests, `GV-REC-V2-V49-NUITEE-COVERAGE-AND-RELIABILITY.md` |
| D. Schedule collector | `feat/v49-schedule-collector` (PR to open) | `80668e8` | AeroDataBox adapter, collection layer, normaliser, operator command, storage template (not deployed), 9 tests, `GV-REC-V2-V49-SCHEDULE-COLLECTOR.md` |
| E. SerpApi | #248 `feat/serpapi-v2-integration`; #262 `ops/serpapi-pilot-experiment` | `c277e41`; `f71875e` | Both merged with `main` at V48; guards re-checked; permission record table; pilot isolation |
| F. Codex handoff | Shared notes, outside Git | n/a | `gv-v49-codex-handoff.json` and `.md`, plus `gv-v49-calendar-manifest-summary.json` |
| Report | `docs/v49-report` | this commit | This file |

## 2. Coverage: current and proposed (Toronto, 412 eligible destination markets)
| Evidence | Now (4 December) | After set A of the calendar plan (proposed) |
|---|---|---|
| Two-way fare evidence | 205 | up to 412 (207 more), for Jan–Mar 2027 at the preferred airport |
| Outbound only | 44 | 0 (returns collected, never mirrored) |
| No Toronto fare | 163 (160 with no evidence; 3 only through aliases) | 0 at the preferred airport; 21 of them have more airports, which stay uncovered |
| Hotel supply (Agoda, ≥ 5 good 3–4-star hotels) | 338 | unchanged |
| Hotel planning level (Price Index) | 295, all expiring 1 January 2027 at default retention | unchanged; decision needed (section 8) |
| Live hotel evidence (learned) | 100 | grows only through live checks |
| Flight schedules | none stored | Pilot 1: YYZ, 7 days |

## 3. Costs and quotas
**Ignav calendar:**
- Set A is 1,106 requests, US$2.21. That replaces the preliminary 1,116 (US$2.23): Málaga is already fresh, and 44 markets lack a return, not 46.
- Optional sets:
  - B (fill months): 484 requests, US$0.97;
  - C (check the store): up to 601, US$1.20;
  - D (upgrades): 249, US$0.50;
  - E (intercity): 240, US$0.48.
- **Run time:** about 13 minutes, in 4 invocations of 300 requests.

**Ignav quota:**
- `IGNAV_QUOTA_BILLING` is 10,000 requests, which is US$20, above the US$10 dashboard limit.
- **Proposed:**
  - billing cap 4,750 (US$9.50);
  - `calendar:1500`;
  - 3,250 left for live checks and booking links (about 105 a day).
- December has used 952 so far. Set A should run from 1 January 2027.

**Nuitée:**
- Rate searches: no new spend.
- Price Index: US$0.02 a request, hard cap 100 a month. No recollection is proposed.
- Hotel-ID mapping: `/data/hotels` is listed as free; about 441–900 requests, after terms are confirmed.

**AeroDataBox:** Tier 2 calls; units per call and the unit price come from the owner's plan.

| Pilot | Requests | Units at 2 per call |
|---|---:|---:|
| 1 | 14 | 28 |
| 2 | 154 | 308 |
| 3 | 1,400 per 7-day sample | 2,800 |

**SerpApi:** 9 requests, about US$0.15, in the isolated pilot only.

## 4. Verified findings and assumptions
**Verified (from data in hand):**
- 412 eligible destination markets by market code. Six codes are shared with gateway satellites, and four alias codes exist.
- The 467 Price Index summaries are 467 distinct cities:
  - 295 eligible, 80 in the registry but not eligible, 92 in the dynamic catalogue, 0 unmatched;
  - all written on 27 November 2026 at 11:40 UTC.
- In the V48 logs, Nuitée rate replies cluster at 9.5–11.3 s, just above the provider's 10 s search limit. That explains the three 12 s client aborts.
- The internal Ignav billing cap is twice the dashboard limit.
- Six eligible markets are missing from the Agoda supply lookup because of a key mismatch (section 6).
- Both SerpApi branches merge with `main` and keep all guards.

**Assumptions (to verify before relying on them):**
- An 8 s provider limit loses few useful hotels. A live check is needed.
- Calendar requests take about 0.7 s each at concurrency 4. This comes from the 90-request pilot.
- 2 AeroDataBox units per Tier 2 call.
- Each Price Index `collectedAt` is its observation time. It may instead be a store-load time.
- The production `PRICE_INDEX_RETENTION_DAYS` is the default 35 days. Confirming it needs AWS.
- The live-check reserve of 3,250 Ignav requests a month is enough. This is based on V48's 2–10 requests per search.

## 5. Reliability improvements
**Nuitée rate deadline sharing** (`NUITEE_RATE_DEADLINE=on`, off by default):
- Nuitée's search limit is set to stop 3.5 s before the client's limit: 8 s inside 12 s.
- No limit is raised.
- A request that cannot fit the remaining live-check time is not sent or counted.
- Reply size is now logged.
- Stays without a live rate keep their estimate and are never labelled live.
- Retries were considered and rejected: a retry needs about 10 s more, which the 22 s deadline cannot give.

**Schedule collection:**
- caps on requests, units and US$, checked before every send;
- a kill switch, a dry run by default and resume from the ledger;
- bounded retries for 429 and 5xx only;
- per-day coverage;
- "not observed" never becomes "does not operate".

## 6. Data-quality issues
1. **Agoda summary keys.** The optimizer's `cityAccommodation` looks up the Agoda summary by market code only. The summary keys PEK, PVG, YUL, KEF, DCA and DSS under BJS, SHA, YMQ, REK, WAS and DKR. These cities therefore rank with the default hotel quality and a stay-tier cap of 0. **This needs a fix** (separate change, with an offline before/after).
2. **Price Index expiry.** All 467 summaries expire on the same day under default retention.
3. **Nuitée city mapping.** There is none: `nuitee-city-catalogue-evidence.json` has 0 records, and every live search resolves the city by name.
4. **Return evidence.** The fare snapshot holds return months as a count only. Set C of the calendar plan is an upper bound until the store is read.
5. **Estimate-only cities.** 11 of the 40 estimate-only cities with a return fare have no accommodation evidence of any kind.
6. **Owner's schedule sample.** 85% of records have no codeshare status, and 13% have provider local times that disagree with UTC.

## 7. Outstanding supplier permissions
| Supplier | Needed | Status |
|---|---|---|
| Ignav | Storing and reusing cheapest-date responses internally at the proposed scale | Not recorded in writing in the repository |
| Nuitée | Storing Price Index summaries (production stores and reads them today); storing static hotel IDs; overage terms for rate searches | No written confirmation in the repository |
| AeroDataBox | Storage on GlobeVoy infrastructure; internal derived use; retention | Not confirmed; uploads blocked until then |
| SerpApi | The written scope in `GV-SERPAPI-V2-INTEGRATION.md` section 4 | Grant reported, not supplied |

## 8. Owner decisions
1. **Ignav:**
   - approve set A (1,106 requests, US$2.21) from 1 January 2027;
   - set `IGNAV_QUOTA_BILLING` 10,000 → 4,750;
   - set `calendar:100` → `calendar:1500`;
   - approve the refresh policy (collect once, then refresh only pairs in demand, at most 300 a week).
2. **Nuitée:**
   - approve a live check of `NUITEE_RATE_DEADLINE`: two searches, at most 20 Nuitée and 20 Ignav requests;
   - decide before 1 January whether Price Index summaries expire or are retained (retention only with written terms; no new requests);
   - approve or decline the hotel-ID mapping A/B (about 10 rate requests, after terms).
3. **AeroDataBox:**
   - confirm the plan's units and price, and the storage terms;
   - approve Pilot 1 (14 requests, with a cap);
   - give a separate later approval for the storage template.
4. **SerpApi:** supply the written permission. Then approve the matched baseline and the 9-request pilot as their own run.
5. **Agoda key fix:** approve it as a separate change.

## 9. Deployment and rollback
**Docs and ops tooling:** merging #265, #266, the calendar plan and the report deploys nothing.

**Nuitée fix:**
- **Deploy:** the standard revision-guarded deploy. The code is inert until `NUITEE_RATE_DEADLINE=on`.
- **Rollback:** unset the setting, or publish version 48.

**Schedule collector:** no runtime path uses it. Its template is not deployed; to roll back, detach the policy and delete the stack.

**Calendar collection:**
- **Enable:** set `IGNAV_CALENDAR_COLLECT=on` and `IGNAV_CALENDAR_APPROVED=true` for the run.
- **Rollback:** `IGNAV_QUOTA_KILL=on` stops all Ignav spending at once. Collected cells are estimates only, and the reader can be turned off.

**SerpApi:** four independent off switches: `SERPAPI_KILL`, `SERPAPI_QUOTA_KILL`, removing `SERPAPI_EXPLORE`, and the stop row.

## 10. Checks
- **`npm run test:repo`:** passes on every branch.
- **Backend group:**
  - calendar plan branch: 79 commands pass;
  - Nuitée branch: 79 commands pass;
  - schedule branch: 79 commands pass;
  - SerpApi pilot branch: 80 commands pass.
- **New tests:** calendar plan 7; Nuitée rate deadline 7; accommodation audit 2; schedule collector 9. The existing 28 Nuitée live-stay tests pass unchanged.
- **Release group:** `production-config.test.mjs` fails locally on every branch, including unmodified `main` `e11f3a2`, because `web/node_modules/typescript` is not installed in these worktrees. It is not a regression. The packaging, Docker-target and ancestry release tests pass.
- **CI:**
  - #265 and #266 passed (#266 re-runs on `9d29433`);
  - #248 was running at the time of writing;
  - #262 targets #248's branch, so CI does not run on it;
  - the three new branches get CI when their PRs to `main` are opened.
