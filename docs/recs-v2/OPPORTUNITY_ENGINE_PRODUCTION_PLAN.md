# Opportunity Engine: consolidated production execution plan (Nov 30, 2026)

**Branch.** `integration/opportunity-engine-rc`, which combines:
- Codex's release candidate, `codex/recs-integrated@738a98d`;
- `opportunity-engine-v1@42f9263`;
- the integration work described in [OPPORTUNITY_ENGINE_INTEGRATION_RC.md](OPPORTUNITY_ENGINE_INTEGRATION_RC.md).

**Local review package** (flags off, accounts included, not deployed):

| Field | Value |
|---|---|
| File | `.cache/ci-opportunity-integration-backend.zip` |
| Source commit | `6f88e30` |
| SHA-256 (base64) | `J8QaIWvFUXJqV69sKaVcm7FnqdEZghAL9toxn5WTqOE=` |
| Bundled SDKs | `@aws-sdk/client-dynamodb` and `client-s3`, both 3.922.0 |

A production artifact must be rebuilt from the approved clean source after promotion.

**What was not done.** Apart from approved Step A (below), nothing was deployed and no AWS resource was changed. No paid provider request was made, staging was not used, and price calibration stays off.

## Status update: Step A complete (Nov 30, 2026, approved "Step A only")

**Bucket `globevoy-opportunity-catalogues-216241083409`** (us-east-2), created by the CloudFormation stack `globevoy-opportunity-catalogues`:

| Check | Verified state |
|---|---|
| Encryption | SSE-S3 (AES256) by default; SSE-C blocked |
| Public access | All four Block Public Access settings on; policy status not public; bucket owner enforced (no ACLs) |
| Transport | Bucket policy denies any request without TLS |
| Lifecycle | `opportunities/` expires after **7 days** (lowered from 10 so no object outlives the shortest source retention, the 7-day `D#` rows); incomplete uploads abort after 1 day; `opportunities-firstrun/` expires after 3 days. The former 30-day builder-report rule was removed: it overlapped the prefix rule, and S3 applies the earliest expiration. |
| Retention on stack delete | Retain |
| Contents | Empty |

**Builder permissions on the collector role** (`globevoy-fare-map-collector`):
- One new inline policy, `globevoy-opportunity-catalogue-builder` (`ops/opportunities/infra/builder-iam-policy-collector-role.json`), with S3 only:
  - `GetObject` and `PutObject` on `opportunities/*` and `opportunities-firstrun/*`;
  - `ListBucket` on this one bucket.
- Unconditioned `ListBucket` is required so that a missing key returns 404 instead of 403. The builder reads a missing `CURRENT.json` and `LAST.json` on its first publish.
- No DynamoDB statement was added: the existing collector policy already allows `Query` and `GetItem`. The builder's read-only use is enforced in code (its client refuses anything except Query, GetItem and BatchGetItem).

**Collector unchanged:**
- The managed policy `globevoy-fare-map-collector` is still at v1, byte-identical to the recorded copy.
- `AmazonSSMManagedInstanceCore` is unchanged.
- No permissions boundary.
- The running worldwide pass was not touched.
- `FARE_MAP_OPPORTUNITY_BUILD` is not set on the machine.

**Effective permissions (IAM simulation):**

| Role | Action | Result |
|---|---|---|
| Collector | S3 put/get on both prefixes; `ListBucket` on the bucket | allowed |
| Collector | Other prefixes, `DeleteObject`, `PutBucketPolicy`, other buckets | implicit deny |
| Collector | DynamoDB `Query` and `BatchWriteItem` on the fare table; the Travelpayouts secret | still allowed |
| Production Lambda role `globevoy-recommendations-role-tdjd59uh` | Catalogue reads | implicit deny |
| Codex's pilot role `globevoy-verification-pilot-execution` | Catalogue reads | implicit deny (deliberate until Step C) |

Evidence (policy copies, bucket configuration) is in the local `.cache/stepA/`, which is not committed. No production Lambda was changed.

## 1. What is ready (local, tested)

| Item | State | Evidence |
|---|---|---|
| Default-off parity | Flags off is identical to V28 (`804de5b`) | 64/64 replay cases |
| Stage 1 parity | Stage 1 alone is identical to the RC | 64/64 cases on the final code |
| Opportunity Engine candidate source + Stage 1 | Integrated; never exceeds the page's send cap | Replay (section 3) |
| Shared verification budget outside Toronto | `FARE_MAP_VERIFICATION_BUDGET="<sends>[/<deadlineMs>]"`, unset by default | Replay (section 3); unit test |
| Shuffle history (classic frontend) | `seenRoutes` plus scoped, expiring `failedRoutes` | `tests/frontend/trip-search.test.cjs` |
| Shuffle history (Next.js `web/`) | **Not applicable.** `web/` is served under `/react` for account, trips and booking; it never calls `/api/generated-tour` (home previews use `/api/recommendations` and `/api/multicity-tours`). The trip search and Shuffle live only in the classic results page. | Code search |
| Catalogue generation for all supported origins | 965 eligible origins evaluated; 404 built; 537 skipped (fewer than 20 fresh first legs in the snapshot); 24 skipped (no trip fits) | `verify-catalogues.cjs` |
| No hardcoded pairs | Every one of 2,457,112 catalogue legs is a collector fare row (0 unbacked); no quoted airport code or literal route in the opportunity sources | `verify-catalogues.cjs`; static test |
| S3 package, IAM, lifecycle | Bucket template, builder and Lambda policies, lifecycle (including the first-run prefix), SDK bundled and checked by the package build | `ops/opportunities/infra/*`; `ops/release/package-backend.cjs` |
| Builder after collector | systemd `ExecStart` (off until `FARE_MAP_OPPORTUNITY_BUILD=on`); read-only expansion with call, RCU and time limits; supervised mode | `tests/opportunities/opportunity-builder.test.cjs` |
| Compact live comparison | Plan-only runner with approval flag, caps and stop rules | `ops/opportunities/live-comparison.mjs` |

`npm test` passes 84/84 and `npm run test:repo` passes.

## 2. Coordination with Codex's private Lambda pilots (updated)

Codex has deployed two private pilot functions (read-only inspection):

| Function | Handler | Function URL | Runtime and limits | Live mode |
|---|---|---|---|---|
| `globevoy-verification-v28` | `pilot.handler` | None: invoke-only; the public production endpoint is not used | nodejs24.x, 1769 MB, 90 s | Armed separately (`GV_PILOT_LIVE`) |
| `globevoy-verification-738a98d` | `pilot.handler` | None | nodejs24.x, 1769 MB, 90 s | Armed separately (`GV_PILOT_LIVE`) |

- **Shared role.** Both use `globevoy-verification-pilot-execution`. Its fare-table, secret and invoke permissions carry `aws:CurrentTime` expiries (the last set ended 2026-11-30T12:08:03Z). Codex renews them per test window with `Renew-PilotFunction.ps1`, which requires separate AWS-change and spend approvals.
- **No new pilot infrastructure.**
- **Opportunity Engine arm (Step C, to agree with Codex).** Add a third arm to Codex's same mechanism: the same role, the same `pilot.handler` wrapper, the same expiry and arming model, and the same direct-invoke policy. There is no Function URL and the public production endpoint is never used. Its code is the integration build, with these settings:
  - `FARE_MAP_VERIFICATION_STAGE1=on`
  - `FARE_MAP_OPPORTUNITY_CATALOGUE=on`
  - `FARE_MAP_VERIFICATION_BUDGET=20`
  - `FARE_MAP_OPPORTUNITY_BUCKET=globevoy-opportunity-catalogues-216241083409`
  - `FARE_MAP_FLIGHT_CALIBRATION=off`

  There are two ways to do it:
  - **(a) Preferred:** a new arm value in Codex's renew script, for example `opportunity`, giving `globevoy-verification-<integration-commit>`. Codex creates it, which keeps the V28/candidate comparison intact.
  - **(b)** Re-point `globevoy-verification-738a98d` to the integration build between windows. That loses the Stage 1-only arm, so only use it if Codex agrees.
- **Pilot role addition (Step C approval).** One time-boxed statement for catalogue reads, in Codex's style:
  - `s3:GetObject` on `opportunities/*`;
  - `s3:ListBucket` on the bucket;
  - `DateLessThan` set to the window end.
- **Live comparison runner.** `ops/opportunities/live-comparison.mjs` currently calls arm URLs. For these invoke-only pilots it needs Codex's invocation input format: the pilot wrapper input such as `candidate-2250-couple-member.input.json`. Adapt it with Codex before Step D.

## 3. Offline evidence (Nov 29 snapshot, mocked providers, identical fixtures)

**Setup.**
- Toronto: C$1,000-5,000 (8 budgets).
- London, Paris, Dubai, New York, Singapore and Sydney: C$2,000-6,000 (4 budgets).
- Party: solo and couple.
- Pages per case: guest, member and 3 Shuffle pages.
- Budget: OE+B20 and OE+B24 mean Stage 1 + Opportunity Engine with `FARE_MAP_VERIFICATION_BUDGET=20` or `24`.

**Columns.**
- **Member cards:** first member page.
- **Cards:** all member pages.
- **Countries:** countries shown across pages, summed per case.
- **In band:** verified total at 85-90% of the entered budget.
- **Over reserve:** above 90%.
- **Failed:** failed live checks, excluding our own limits.
- **Max sends per page:** the most sends any single page used.

| Scope | Variant | Member cards | Cards | Countries | Mean use | In band | Over reserve | Failed | Sends | Sends per card | Max sends per page |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Toronto solo | V28 | 21 | 64 | 84 | 72.7% | 13 | 0 | 48 | 447 | 6.98 | 28 |
| | Stage 1 | 20 | 66 | 86 | 71.6% | 9 | 0 | 64 | 454 | 6.88 | 26 |
| | **OE+B20** | **22** | **75** | **111** | 73.4% | 10 | 0 | **15** | 471 | **6.28** | **20** |
| | OE+B24 | 22 | 77 | 127 | 73.8% | 15 | 0 | 15 | 536 | 6.96 | 24 |
| Toronto couple | V28 | 17 | 37 | 43 | 75.7% | 12 | 0 | 28 | 257 | 6.95 | 24 |
| | Stage 1 | 16 | 36 | 47 | 76.4% | 16 | 0 | 11 | 251 | 6.97 | 24 |
| | **OE+B20** | **18** | **48** | 49 | 77.1% | 12 | 0 | **3** | 315 | **6.56** | **20** |
| | OE+B24 | 18 | 49 | 54 | 77.2% | 14 | 0 | 2 | 341 | 6.96 | 24 |
| 6 origins solo | V28 = Stage 1 | 72 | 278 | 380 | 61.6% | 28 | 0 | 94 | 1,944 | 6.99 | 30 |
| | **OE+B20** | 70 | 243 | **457** | **72.3%** | **55** | 0 | **26** | **1,744** | 7.18 | **20** |
| | OE+B24 | 72 | 278 | 532 | 71.8% | 62 | 0 | 23 | 2,120 | 7.63 | 24 |
| 6 origins couple | V28 = Stage 1 | 71 | 254 | 331 | 67.8% | 42 | 0 | 63 | 1,766 | 6.95 | 32 |
| | **OE+B20** | 69 | 250 | **390** | **76.3%** | **85** | 0 | **23** | **1,713** | **6.85** | **20** |
| | OE+B24 | 71 | 274 | 435 | 75.8% | 81 | 0 | 23 | 2,020 | 7.37 | 24 |

Engine without any budget: 2,410 / 2,252 sends outside Toronto (+24% / +28%), and a worst page of 39 sends.

**Recommendation: `FARE_MAP_VERIFICATION_BUDGET=20`.** It is the same cap Codex's approved Stage 1 test already uses.
- **Toronto:** more cards, fewer sends per card and 3-4× fewer failed checks than Stage 1 alone.
- **Six other origins:** sends are 10% below V28 solo and 3% below for couples. Diversity rises 18-20%, Best Use band hits roughly double, and synthesized dates fall to 0-2.
- **Cost:** 2 fewer member cards out of 72 or 71 (−3%) outside Toronto, and a shorter Shuffle tail solo (243 vs 278 cards).

**Alternative: 24.** No card loss anywhere, at +9% / +14% sends versus V28 outside Toronto. The budget is a single setting and can change without a code change.

**Budget protection.** No card exceeded 90% of the entered budget in any variant, and no page exceeded its cap.

## 4. Execution plan (each step needs your approval; stop at any failed gate)

### Step A: AWS infrastructure: **COMPLETE** (Nov 30; see the status update above)
1. Deploy `ops/opportunities/infra/catalogue-bucket.yaml` in us-east-2. It creates a private, SSE-S3, TLS-only bucket with public access blocked and these lifecycle rules:

   | Objects | Expire after |
   |---|---|
   | `opportunities/` | 10 days |
   | `opportunities-firstrun/` | 3 days |
   | Builder reports | 30 days |
   | Incomplete uploads | 1 day |

   ```
   aws cloudformation deploy --region us-east-2 --stack-name globevoy-opportunity-catalogues --template-file ops/opportunities/infra/catalogue-bucket.yaml
   ```
2. Attach `builder-iam-policy.json` as an inline policy on the collector EC2 role. It grants S3 put/get/list on the two prefixes, and DynamoDB `Query`/`GetItem` with leading keys limited to `F#*`, `D#*`, `PI#city` and `META#job`.
3. Verify both before anything runs:
   - IAM simulation: `iam simulate-principal-policy` for the builder role (S3 put to both prefixes; DynamoDB `Query` on `F#YTO#2027-01`; a `PutItem` that must be denied).
   - `s3api get-bucket-lifecycle-configuration`.
   - `s3api get-public-access-block`.

**Rollback:** delete the policy; the bucket is retained and empty.

### Step B: supervised first catalogue build (ready; needs approval)

> **Update (Nov 30, after the dry run).** See [OPPORTUNITY_DRY_RUN_NOV30.md](OPPORTUNITY_DRY_RUN_NOV30.md).
> - The provider-free dry run is complete: 13,723 calls, about US$0.0018, nothing persisted.
> - The collector has only about 913 MB RAM, so the supervised build runs from the operator workstation, not on the collector. The collector-side runbook below applies only to a larger host.
> - S3 persistence waits for the Travelpayouts retention terms. A 24 h cap is supported (`FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS`) but cuts Toronto C$4,000 solo from 905 to 23 opportunities with the current 2-day collection cycle.
> - Third-arm coordination: [CODEX_COORDINATION_OPPORTUNITY_ARM.md](CODEX_COORDINATION_OPPORTUNITY_ARM.md).

**Runbook.** `ops/opportunities/step-b-supervised-build.sh <commit> [--plan-only]`, run as user `globevoy` through Session Manager. It:
1. Checks the caller is the collector role.
2. Puts the code in a **separate worktree**, `/opt/globevoy-opportunities`, pinned to the approved commit. The collector's `/opt/globevoy` checkout and its running pass are untouched.
3. Installs `@aws-sdk/client-s3@3.922.0` there only.
4. Requires the worldwide pass record `META#job / full-pass-worldwide` to show `completedAt` with no `lastError`.
5. Checks bucket access.
6. Prints the plan.
7. Builds with `--supervised`:
   - writes only `opportunities-firstrun/`, which no Lambda reads;
   - at most 25,000 DynamoDB calls, paced at 200 RCU/s, within 95 minutes;
   - no provider calls.
8. Verifies the result read-only.

The build setting is passed only to that one command. `/etc/globevoy/fare-map.env` is not edited, so automatic builds stay off.

**Pass gates** (`verify-catalogues.cjs --require YTO,LON,PAR,DXB,NYC,SIN,SYD`):
- `ok: true`, meaning:
  - no read errors and no expired catalogue;
  - 0 legs without a collector fare row;
  - 0 retention-field violations;
  - all seven required origins published.
- `coverage.complete: true` in `opportunities-firstrun/_builder/runs/*.json`.
- No DynamoDB throttling during the run.

The live-prefix build (`opportunities/`) and turning on automatic builds stay separate, later approvals.

**Remaining requirements before running Step B:**
1. **A completed collector pass.** The worldwide pass that started 2026-11-30T09:26Z was at 2,123 / 27,053 tasks at 11:08Z and is capped at 20 h. `completedAt` is empty until it finishes. Running before then is refused (`collector-pass-running`). Option: run during the following date pass, which reads collector output only. A bug was fixed here: the builder previously read `META#job/full-pass`, which the worldwide collector never updates (last completed Nov 25). It now reads `full-pass-worldwide`.
2. **Keep the machine on for the build:** `sudo touch /etc/globevoy/hold` before the pass ends. The unit otherwise powers off after the date pass. Remove the hold after Step B.
3. **Code access on the machine.** The existing read-only deploy key must be able to fetch `integration/opportunity-engine-rc`. Node 22 is already on the machine, and the code needs nothing newer.
4. **Your approvals:** Session Manager access to the collector, and the DynamoDB reads (25,000 calls at most, about US$0.003-0.01).
5. **Contractual confirmation of data retention** (see the data-retention validation below).

**Data-retention validation for catalogue storage**

What a catalogue stores (enforced by the `verify-catalogues.cjs` field allowlist):
- **City fields:** registry metadata (code, name, country, region, coordinates, stay limits), a modelled per-room nightly cost, and quality and WOW scores.
- **Leg fields:** origin, destination, date, cached USD price, stops, duration, a monthly or daily flag, and the observation time. These are copies of collector rows from the Travelpayouts Data API.
- **Variant fields:** the city order, nights and a modelled hotel total.

What it never stores: hotel IDs or names, Nuitée or Ignav quotes, live-check results, booking tokens, visitor or personal data.

Retention by source:

| Source | Source retention | Catalogue retention |
|---|---|---|
| Travelpayouts monthly fares (`F#`) | 14 days (table TTL) | At most 7 days in S3; used 3 days; variants dropped on read after 3 days |
| Travelpayouts daily rows (`D#`) | 7 days | At most 7 days in S3; used 3 days; variants dropped on read after 7 days |
| Price Index summaries (Nuitée-derived aggregates) | 35 days | Only a derived level × model per city, at most 7 days |

S3 lifecycle deletion is asynchronous and usually completes within about a day of expiry. The first-run prefix lasts at most 3 days.

**Result:** technically compliant with the existing internal retention. The catalogue never keeps any provider-derived value longer than the table or Price Index already does, and it adds no new data category. **Open (contractual, not technical):** the same confirmation Codex's RC lists. The affiliate-specific Travelpayouts/Aviasales terms must allow storing cached-fare-derived planning data for up to 7 days in a second store; public material recommends short-lived partner caching. The signed account terms were not available for review. Until that is confirmed, Step B output stays in the 3-day first-run prefix.

### Step C: Opportunity Engine pilot arm in Codex's pilot mechanism (approval: Lambda/IAM changes, done with Codex; see section 2)
1. With Codex, add the `opportunity` arm to `Renew-PilotFunction.ps1`. It uses the integration package rebuilt from the approved commit, through Codex's `pilot.handler` wrapper, the same role and time-boxed expiry, and no Function URL. Do not create a second pilot role or any public endpoint.
2. Add one time-boxed statement to `globevoy-verification-pilot-execution`: S3 `GetObject` on `opportunities/*` and `ListBucket` on the bucket, with `DateLessThan` set to the window end. It is based on `ops/opportunities/infra/lambda-read-iam-policy.json` and attached only to the pilot role, never the production role.
3. Confirm the effective settings with a configuration read that projects names and values only for non-secret settings, check the code hash against the build manifest, and keep the arm disarmed until Step D is approved.
4. Prerequisite: a live-prefix catalogue (`opportunities/`) published after Step B passes and the retention terms are confirmed. Without one the arm safely falls back to Stage 1 (`no-catalogue-for-origin`).

### Step D: compact live comparison (approval: about 30 page calls; provider allowance below)
1. Plan only, no network:
   ```
   node ops/opportunities/live-comparison.mjs
   ```
   - 9 cases: Codex's four Stage 1 safety cases, plus Toronto C$3,500 solo, London C$3,000 solo, Sydney C$2,000 solo, New York C$4,000 couple, and a 2-page Toronto Shuffle that echoes seen and failed routes.
   - 3 arms, interleaved per case: 30 page calls.
2. **Allowance requested:**
   - At most 30 page calls and 720 provider sends: 20 per candidate page, and up to 32 per V28 page as the replay maximum.
   - Ignav at US$0.002 per 200 response: at most about US$1.44 if every send were Ignav.
   - Nuitée requests are counted within the same send cap, at its contract rate.
3. Execute:
   ```
   GLOBEVOY_ARM_V28=<v28 url> GLOBEVOY_ARM_S1=<stage1 alias url> GLOBEVOY_ARM_S1OE=<stage1oe alias url> \
     node ops/opportunities/live-comparison.mjs --execute --approved-by "<you>" --max-page-calls 30 --max-sends 720
   ```
   **Superseded for the pilots:** Codex's arms are invoke-only (no URL). Before Step D, adapt the runner to call `lambda invoke` on `globevoy-verification-v28`, `globevoy-verification-738a98d` and the `opportunity` arm, using Codex's pilot input format. Keep the same cases, caps and stop rules. The public production endpoint is never used. Output goes to `~/Downloads`, never the repository.
4. **Stop rules** (automatic for budget and room; manual for the others):
   - a shared or hostel room shown;
   - a private room rejected only for its English label;
   - a card above 90% of the entered budget;
   - a date or stay violation;
   - any flight-memory write;
   - an allowance breach;
   - a material lead regression versus V28;
   - a repeated group in Shuffle.
5. **Pass criteria for promotion:**
   - no stop rule triggered;
   - Stage 1+OE has member cards at least those of Stage 1 on Toronto cases;
   - sends per card at most V28's +10% outside Toronto;
   - every shown card is within budget, with verified private rooms;
   - the catalogue is used (not falling back) on at least 6 of the 9 cases.

### Step E: promotion to main and production (approval: merge + production deploy)
1. Merge `integration/opportunity-engine-rc` into `main` as one reviewed merge, with all new flags off. This is behaviourally V28, as the replay parity proves.
2. Rebuild the package from `main`. Publish a new immutable version and preserve version 28 and its configuration. Keep the frontend change paired with it: the classic page is inert without `poolFailedRoutes`.
3. Enable in order, each after a monitored window:
   1. `FARE_MAP_VERIFICATION_STAGE1=on` (Codex).
   2. `FARE_MAP_VERIFICATION_BUDGET=20`.
   3. `FARE_MAP_OPPORTUNITY_CATALOGUE=on` with the bucket setting.

### Rollback (every layer independent)
| Layer | Rollback | Effect |
|---|---|---|
| Opportunity catalogue | `FARE_MAP_OPPORTUNITY_CATALOGUE=off` | Next request uses the regular search; no persistent state |
| Shared budget | Unset `FARE_MAP_VERIFICATION_BUDGET` | Pages outside Toronto are unmetered again; the pilot keeps 20 |
| Stage 1 | `FARE_MAP_VERIFICATION_STAGE1=off` | V28 planning and verification |
| Builder | `FARE_MAP_OPPORTUNITY_BUILD=off` | Catalogues expire after 3 days |
| Everything | Repoint to the preserved V28 version and configuration | Exact V28 |

## 5. Known limits and open items
- **Simulated pass rates.** The replay's provider truth is simulated (`--truth booked`). Real pass rates for 3-city and long-haul trips are the main unknown, and step D measures them.
- **Fewer cards outside Toronto at budget 20.** About 2 member cards per 72 are lost; 24 removes the loss at a cost of more sends.
- **DynamoDB reads are not reduced.** The adapter still runs the regular search for the envelope and as the fallback.
- **Price tiers are not validated.** They remain diagnostics only and never drive selection.
- **Analytics.** Per-route live pass rates (Codex's instrumentation) should later feed `verificationPriority`.
- **Flight learning.** It remains blocked by Codex's prerequisites (table TTL, provider retention) and stays off.
