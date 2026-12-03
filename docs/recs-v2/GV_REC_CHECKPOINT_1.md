# GV-REC-CHECKPOINT-1: first implementation checkpoint (for approval)

Prepared 3 December 2026. **Nothing here has been deployed, configured or bought.** Each production step below needs its own owner approval.

This is sprint 1 of `docs/GV-PROVIDER-IMPLEMENTATION-PLAN.md` (branch `gv-provider-serpapi`), workstreams W1, W2 and W5. It implements the start of the 2 December Final Recommendation System Proposal (`GV_REC_V2_STRATEGY.md`), which is unchanged.

## 1. Production baseline

| Part | What runs | Evidence |
|---|---|---|
| Website | `f98151e` (Amplify `dttux5e6ddtzb/main`, job 281) | Release record of 2 December (containment reversal): live manifest f98151e, 508/508 hashes |
| Backend | `f98151e` published as Lambda **version 38** (containment reversed, Price Index settings restored), then `9555f36` (analytics sign-in) | V38: release record. 9555f36: the analytics session's local release files (package, settings snapshot and rollback copy, 2 December 18:36–18:41 local). **Confirm the version number before step C**; it is not in a note I could read |
| Git | `origin/main` = `9555f36` | `git log` |

Production settings that matter here (names only, from the release record and `GV_REC_WEEK1.md`):
- `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` are **on** again. So are `FARE_MAP_OPPORTUNITY_CATALOGUE`, `FARE_MAP_BEST_USE_TOPUP` and the opportunity bucket and prefix. This conflicts with Nuitée's written answer that Price Index data may not be stored or used in our estimates.
- No `IGNAV_QUOTA_*` setting exists, so **Ignav spending is not capped**.
- None of the week 1 settings exists, so all are off.

## 2. `gv-rec-week1` against the baseline

- Before this checkpoint, the branch was 3 commits ahead of the baseline's parent `f98151e` (AVAILABILITY-004 member fill, a merge, the week 1 fixes) and 1 commit behind `main` (9555f36).
- The only file both sides changed is `scripts/run-tests.mjs`, which merged automatically.
- **Merged:** `origin/main` (9555f36) into `gv-rec-week1` as `0a7cef3` (local, not pushed).
- Compared with production, only backend domain code, tests, docs and the test runner differ. **No website file changes.** Backend files changed:
  - `domain/fare-map/fare-map-optimizer.js`;
  - `domain/live-fares/flight-quality-rule.js` (new);
  - `domain/live-fares/ignav-live-fares.js`;
  - `domain/live-fares/verification-session.js`;
  - `domain/tours/generated-tour.js`;
  - `providers/flights/ignav/ignav-quota.js`.
- None of the new settings is in `backend/config/lambda-settings.json`, so every one is off after deployment.

**Checks on the merged tree** (tree `8aff1e8`, identical to the one tested):

| Check | Result |
|---|---|
| `npm test` (default groups) | **PASS**: 91 commands across 5 groups, 0 failures |
| Offline harness, settings off, against production `main`: Toronto, C$1,500/2,000/3,000/5,000, seed 7 (`recommendation-investigation.cjs --json`) | **Identical** apart from timing fields: same trips, budget use, nights, cities, Ignav sends |
| Same, with `FARE_MAP_DEDUPE_ROUTES=on` and `FARE_MAP_STABLE_RESULTS=on` | No change in this run, as expected: there are no duplicate routes on these pages, and Toronto already used a deterministic seed. The broader run in `GV_REC_WEEK1.md` is the evidence: duplicate-route member pages 5 → 0 |

Not tested: a live production search, a deployed Lambda, AWS-side quota enforcement.

## 3. Checkpoint 1 scope (in order, each a separate approval)

| Step | Action | Acceptance criteria | Rollback |
|---|---|---|---|
| **A. Compliance** | Switch `PRICE_INDEX_STORAGE` and `PRICE_INDEX_PLANNING` off (read, merge, revision-guarded update; names only in logs). The owners also decide whether the catalogue and best-use top-up settings restored with them stay on | No Price Index read or write in CloudWatch for 24 h; searches complete; 0 errors | Restore the two settings |
| **B. Spending cap** | Provision the Ignav ledger (`ops/ignav/control-template.yml`). Seed `IGNAVSTOP#<account>` disabled, then test the stopped state. Then set `IGNAV_QUOTA_BILLING=10000`, `IGNAV_QUOTA_DAILY=670`, unit and warning settings (`GV_REC_WEEK1.md` §"Enabling"; about US$20 a month). Leave `IGNAV_QUOTA_PURPOSE_CAPS` unset | Fingerprint matches; a stop row stops Ignav calls and searches still return; counters increase per request | Remove the `IGNAV_QUOTA_*` settings |
| **C. Deploy week 1 with everything off** | Package `gv-rec-week1` at the checkpoint commit with `ops/release/package-backend.cjs`, then publish a new Lambda version. Backend only; the website is unchanged | 24 h: 0 new errors; p95 latency and Ignav requests per search unchanged against the previous 24 h | Republish the previous version (the current one, V38 or later) |
| **D. First settings** | `FARE_MAP_DEDUPE_ROUTES=on` and `FARE_MAP_STABLE_RESULTS=on` | 48 h: 0 pages with a duplicate route; same search on the same day gives the same trips; requests per search not higher; 0 budget violations | Remove the two settings |

**Checkpoint 2** (after D has held for 48 h) is the rest of week 1, one at a time:
- `FARE_MAP_MEMBER_FILL=initial`;
- then `FARE_MAP_LAYOVER_RULE=on`, counting `stopoverOpportunities`.

`FARE_MAP_SHORT_TRIPS` stays off: it opens nothing until the price work (V2-010/011) lands.

## 4. Engineering that proceeds now (branches only, no production)

Each item gets its own branch from `main`, per `AGENTS.md`:
1. **Quota guard for every paid provider** (plan 2.2–2.3): `providers/shared/provider-quota.js` generalised from `ignav-quota.js`, so Ignav's keys, behaviour and fingerprint are unchanged; SerpApi caps and the `SERPAPISTOP#` kill switch.
2. **A unit and source on every price quote** (plan 6.1): party total, per room or per bed, normalised before planning.
3. **SerpApi client and Explore and Deals adapters** (plan 3.1–3.5): synthetic fixtures only, flag off.

## 5. Approvals requested

1. Steps A and B, in that order.
2. Step C, deploying `gv-rec-week1` with every setting off. This needs the branch pushed and reviewed as a pull request. It has not been pushed.
3. Step D, 48 h after C.
4. Starting the three engineering branches in section 4.
