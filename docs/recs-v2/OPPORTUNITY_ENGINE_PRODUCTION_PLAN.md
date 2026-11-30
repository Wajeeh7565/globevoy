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

**What was not done.** Nothing was deployed, no AWS resource was changed, no paid provider request was made, and staging was not used. Price calibration stays off.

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

## 2. Coordination with Codex's private Lambda pilot (no duplicate resources)

Codex's RC plan asks for one authenticated, traffic-isolated candidate target for its Stage 1 safety test, plus a provider allowance covering both arms. None exists yet: the production Function URL is unqualified, with no aliases, and the RC records `$LATEST` = version 28. To avoid duplicates:

- **One candidate target for everything.** Use the single isolated function or alias that Codex's plan requests; its name is to be agreed with Codex, for example `globevoy-recommendations-candidate`, with an IAM-authenticated Function URL. Publish two immutable versions of the same `integration/opportunity-engine-rc` code with these aliases:

  | Alias | Settings | Purpose |
  |---|---|---|
  | `stage1` | `FARE_MAP_VERIFICATION_STAGE1=on` | Codex's arm |
  | `stage1oe` | the same plus `FARE_MAP_OPPORTUNITY_CATALOGUE=on`, `FARE_MAP_VERIFICATION_BUDGET=20`, `FARE_MAP_OPPORTUNITY_BUCKET=<bucket>` | Engine arm |

  Production V28 stays untouched as the third arm.
- **Shared infrastructure, nothing new.** Use the same fare table (read-only use), the same collector EC2 instance and role (extended with one policy, no new instance) and the same secrets. The only new resource is the catalogue bucket; Codex's plan creates none.
- **Candidate role.** It needs Codex's prerequisites (fare-table read for `F#`/`D#`/`MEM#`/`PI#`, verified by IAM simulation) plus `lambda-read-iam-policy.json`. Attach that policy only to the candidate's role, never to the production role, until promotion.
- **Settings.** Flight learning stays off (`FARE_MAP_FLIGHT_CALIBRATION=off`), as the RC requires. Visitor variety stays on with stable visitor IDs.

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

### Step A: AWS infrastructure (one-time; approval: AWS changes)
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

### Step B: supervised first catalogue build (approval: DynamoDB reads, about US$0.002)
1. On the collector machine, with `sudo touch /etc/globevoy/hold` so it stays on:
   1. Update `/opt/globevoy` to the approved commit.
   2. Run `node ops/opportunities/run-after-collector.cjs --plan`. Expect about 972 codes, about 11.7k calls and about 17.5k RCU.
2. Run the build:
   ```
   FARE_MAP_OPPORTUNITY_BUILD=on FARE_MAP_OPPORTUNITY_BUCKET=<bucket> node ops/opportunities/run-after-collector.cjs --supervised
   ```
   - It writes only `opportunities-firstrun/`.
   - It is limited to 15,000 calls at 200 RCU/s.
   - It builds only if `META#job/full-pass` has completed with no `lastError`; `--supervised` implies `--force`.
3. Watch `ConsumedReadCapacity` on `globevoy-fare-map` and any production search latency alarms. Stop (Ctrl-C) on any throttling.
4. Verify:
   ```
   node ops/opportunities/verify-catalogues.cjs --bucket <bucket> --prefix opportunities-firstrun
   ```
   Gates:
   - `ok: true`;
   - 0 unbacked legs;
   - Toronto, London, Paris, Dubai, New York, Singapore and Sydney all published;
   - expansion `coverage.complete: true` in `_builder/runs/*.json`.

   Expect many more than 404 origins built: the expansion reads every reachable origin, which the replay snapshot did not.
5. Then the first live-prefix build:
   1. `node ops/opportunities/run-after-collector.cjs --force` (writes `opportunities/`).
   2. Verify again without `--prefix`.
   3. Set `FARE_MAP_OPPORTUNITY_BUILD=on` in `/etc/globevoy/fare-map.env`.
   4. Install the updated `globevoy-fare-map.service`.
   5. `systemctl daemon-reload`.
   6. Remove the hold.

**Rollback:** `FARE_MAP_OPPORTUNITY_BUILD=off`. Catalogues expire in the Lambda after 3 days, and the regular search serves every request.

### Step C: isolated candidate target (approval: Lambda changes, shared with Codex)
1. Create or confirm the single candidate function agreed with Codex (section 2). Use the package rebuilt from the approved commit. Attach `lambda-read-iam-policy.json` to its role only.
2. Publish version `stage1` and version `stage1oe` with the settings from section 2, and create aliases with IAM-authenticated Function URLs.
3. Confirm the effective flags with a configuration read, and the code hash against the local build manifest.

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
   Use `GLOBEVOY_ARM_HEADERS` for the authenticated aliases. Output goes to `~/Downloads`, never the repository.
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
