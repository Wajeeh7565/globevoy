# Opportunity Engine + Verification Stage 1: integration branch (Nov 30, 2026)

**Branch.** `integration/opportunity-engine-rc` (execution plan: [OPPORTUNITY_ENGINE_PRODUCTION_PLAN.md](OPPORTUNITY_ENGINE_PRODUCTION_PLAN.md)) combines two branches:
- Codex's latest release candidate, `codex/recs-integrated@738a98d` (Verification Stage 1 + flight learning);
- `opportunity-engine-v1@42f9263`.

Both source branches and every existing worktree are untouched.

**What was not done.** Nothing was deployed. No AWS resource was created or changed, no paid provider call was made, and staging was not used. Pricing calibration stays off.

**Flags.** Every new behaviour is behind a default-off flag:

| Flag | Where | Effect when `on` |
|---|---|---|
| `FARE_MAP_VERIFICATION_STAGE1` | Codex's | Toronto CAD C$1,000-4,000 pilot |
| `FARE_MAP_OPPORTUNITY_CATALOGUE` | Lambda | Catalogue chooses the planned groups |
| `FARE_MAP_OPPORTUNITY_BUILD` | Collector machine | Builds and publishes catalogues |

**Parity with flags off:**
- The replay is identical to the pinned V28 source tree (`804de5b`): 64 of 64 cases (Toronto: 8 budgets × solo and couple; 6 other origins: 4 budgets × solo and couple).
- With only Stage 1 on, results are identical to Codex's RC: 16 of 16 Toronto cases.

`npm test` (84 commands) and `npm run test:repo` pass.

## What was implemented

1. **Stage 1 integration.** The catalogue's candidate source plugs into the RC's single optimizer call. Its `verificationPool` option, the `singleCityBackups` and the response envelope come from the regular search, so Stage 1 runs unchanged. That covers:
   - the shared 20-send meter and the 15 s deadline;
   - the protected 90% gate in CAD minor units;
   - the Nuitée private-room rule, the flights-first rejection and the international single-city fallback.

   In the replay, no page in the pilot exceeded 20 sends and no deadline stop occurred.
2. **Less provider consumption.** All three steps reorder candidates; none adds or removes a trip.
   - **Pre-verification guard on live-shaped itineraries.** The route-feasibility guard now evaluates each candidate with arrival-adjusted nights: a leg of 5,500 km or more, or 15 hours or more, lands the next day. That is how the live check sees the trip, so travel-burden rejections are caught before any flight send.
   - **Priority bands.** The adapter keeps the optimizer pool's own order within three priority bands. The score combines:
     - sends needed (Ignav legs + Nuitée stays), weight 0.3;
     - route evidence (known stops and duration), weight 0.3;
     - cached-cost headroom below the protected 90%, weight 0.4.
   - **Stage 1 send budgeting.** For Toronto pilot pages, the candidates after the lead are ordered so each next check fits what the cap leaves for the remaining cards. This avoids one 3-city check (7 sends) exhausting the meter.
3. **Frontend Shuffle history** (`frontend/scripts/trip-search.js`, test in `tests/frontend/trip-search.test.cjs`).
   - **Shown routes.** As before, `seenRoutes` lists routes already shown for this search and audience (last 60).
   - **Failed routes.** The page now also sends `failedRoutes`: routes whose live check failed for the same search (guest and member pages share them).
   - **Scoped expiry.** Each failed route carries its own expiry, set by the server's `poolFailedRoutes`:

     | Failure | Excluded for |
     |---|---|
     | Price | 30 min |
     | Availability | 30 min |
     | Schedule or business rule | 6 h |
     | Deadline, send budget, provider error or incomplete evidence | Never excluded |

     Nothing is excluded permanently, and other searches are unaffected. The classification is in `verification-failure-scope.js`.
   - **Flag-off.** The request is unchanged when nothing has failed, and `poolFailedRoutes` is absent when the flag is off.
4. **Automatic builder after the collector** (`opportunity-builder.js`, `ops/opportunities/run-after-collector.cjs`). The collector unit gains one more `ExecStart` line (`ops/fare-map/ec2/globevoy-fare-map.service`):
   - systemd runs it only if both collector passes exited successfully;
   - it is limited to 95 minutes;
   - a failed build never fails the collection.

   The builder itself:
   - builds only when `META#job/full-pass` has a `completedAt` (and no `lastError`) newer than its last build;
   - publishes catalogues, popular origins first;
   - records `_builder/LAST.json` and a run report.

   A partial expansion publishes what it built but is retried at the next boot. It is off until `FARE_MAP_OPPORTUNITY_BUILD=on` is set in `fare-map.env`.
5. **Infrastructure** (prepared files, not applied).
   - `ops/opportunities/infra/catalogue-bucket.yaml`: a private, SSE-S3, TLS-only bucket with ownership enforced and public access blocked. Lifecycle: catalogue versions expire after 10 days, builder reports after 30, incomplete uploads after 1. Retention policy: Retain.
   - `builder-iam-policy.json`: S3 put/get/list on `opportunities/*`, and DynamoDB `Query`/`GetItem` only, limited by leading keys to `F#*`, `D#*`, `PI#city` and `META#job`.
   - `lambda-read-iam-policy.json`: S3 get/list on `opportunities/*`. List access makes a missing catalogue a 404, not a 403.
   - **SDK packaging.** `@aws-sdk/client-s3@3.922.0` is added to the locked backend dependencies at the same version as DynamoDB's; only the lockfile was regenerated, and existing package versions are unchanged. The package build fails if the S3 SDK is missing and records `s3SdkVersion` in `launch-manifest.json`.
6. **Bounded read-only snapshot expansion** (`opportunity-inputs.js`).
   - **Coverage.** It starts from every eligible registry origin and follows every eligible destination it finds. For each code and the next 6 months it reads `F#` partitions (the production read path) and `D#` rows (one Query).
   - **Read-only.** The client refuses anything except Query, GetItem and BatchGetItem; a test checks that PutItem is refused.
   - **Limits.** 40,000 calls, 400,000 RCU, paced at 400 RCU/s, and 90 minutes.
   - **Plan-only mode.** `run-after-collector.cjs --plan` estimates the run with no AWS call: 972 codes × 6 months, about 11.7k calls and 17.5k RCU, roughly US$0.002 per build at list price.

   It was not executed against AWS.
7. **Three-way comparison.** `tests/performance/opportunity-three-way.sh` and `opportunity-multi-compare.cjs` run V28 (pinned tree), Stage 1 alone and Stage 1 + OE with the same snapshot, `--truth booked` mocks and harness. Each case has a guest page, a member page and 3 Shuffle pages.

## Results (Nov 29 snapshot; mocked providers)

**Setup.**
- Toronto: C$1,000-5,000 (8 budgets; the Stage 1 pilot covers C$1,000-4,000).
- London, Paris, Dubai, New York, Singapore and Sydney: C$2,000, 3,000, 4,000 and 6,000.
- Party: solo and couple.

**Columns.**
- **Member cards:** first member page.
- **Cards:** member page plus 3 Shuffle pages.
- **Countries:** countries shown across pages, summed per case.
- **In band:** verified total at 85-90% of the entered budget.
- **Over reserve:** above 90%.
- **Synthesized:** shown cards on mirrored or estimated dates.
- **Failed:** failed live checks, excluding our own limits.
- **Sends:** Ignav + Nuitée.

| Scope | Variant | Guest | Member cards | Cards | Repeats | Countries | Americas cards | Mean use | In band | Over reserve | Synthesized | Failed | Sends | Sends per card |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Toronto solo | V28 | 8 | 21 | 64 | 0 | 84 | 17 | 72.7% | 13 | 0 | 16 | 48 | 447 | 6.98 |
| | Stage 1 | 8 | 20 | 66 | 0 | 86 | 25 | 71.6% | 9 | 0 | 18 | 64 | 454 | 6.88 |
| | **Stage 1 + OE** | 8 | **21** | **74** | 0 | **111** | **39** | 73.3% | 10 | 0 | **7** | **28** | 535 | 7.23 |
| Toronto couple | V28 | 6 | 17 | 37 | 1 | 43 | 16 | 75.7% | 12 | 0 | 19 | 28 | 257 | 6.95 |
| | Stage 1 | 7 | 16 | 36 | 0 | 47 | 16 | 76.4% | 16 | 0 | 17 | 11 | 251 | 6.97 |
| | **Stage 1 + OE** | 7 | **18** | **49** | 0 | **53** | **33** | 77.5% | 15 | 0 | **7** | **3** | 340 | 6.94 |
| 6 origins solo | V28 = Stage 1 | 24 | 72 | 278 | 0 | 380 | 20 | 61.6% | 28 | 0 | 19 | 94 | 1,944 | 6.99 |
| | **Stage 1 + OE** | 24 | 72 | 280 | 0 | **532** | 25 | **71.8%** | **63** | 0 | **2** | **23** | 2,410 | 8.61 |
| 6 origins couple | V28 = Stage 1 | 24 | 71 | 254 | 0 | 331 | 13 | 67.8% | 42 | 0 | 20 | 63 | 1,766 | 6.95 |
| | **Stage 1 + OE** | 24 | 72 | 275 | 0 | **435** | 17 | **75.7%** | **81** | 0 | **2** | **24** | 2,252 | 8.19 |

Stage 1 is Toronto-only, so outside Toronto "Stage 1" equals V28. Per-origin rows can be regenerated with `--md --rows`.

### Improvements
- **Toronto (inside the Stage 1 pilot):**
  - Member cards stay level for solo and rise for couples: 21/20/21 solo and 17/16/18 couple (V28/Stage 1/Stage 1+OE).
  - Shuffle has more to show: 74 versus 66 cards solo, 49 versus 36 couple.
  - Countries: 111 versus 86. Americas and Caribbean cards: 39 versus 25 solo, 33 versus 16 couple.
  - Synthesized-date cards drop from 17-18 to 7.
  - Failed live checks fall from 64 to 28 solo and 11 to 3 couple, so less of the shared meter is wasted.
- **Six other origins:**
  - 35-40% more distinct countries.
  - Mean verified budget use rises from 61.6% to 71.8% solo and 67.8% to 75.7% couple.
  - More than twice as many cards in the 85-90% band: 63 versus 28 solo, 81 versus 42 couple.
  - Synthesized-date cards drop from 19-20 to 2.
  - Failed checks fall from 94 to 23 solo and 63 to 24 couple.
- **Everywhere:**
  - No card above the 10% reserve and no repeated group in Shuffle.
  - The pilot never exceeded 20 sends per page and hit no deadline.
- **Effect of the step 2 ordering** (Stage 1+OE before vs after, same fixtures):
  - Toronto solo: member cards 15 → 21, failed checks 68 → 28, sends per card 9.7 → 7.2.
  - Sydney solo: failed checks 51 → 8, sends per card 11.3 → 8.5.

### Regressions and costs
- **More sends per card outside the pilot: +1.2 to +1.6** (8.6 versus 7.0 solo, 8.2 versus 7.0 couple).
  - Catalogue trips are more often 3-city: 7 sends per check instead of 5.
  - These origins have no Stage 1 meter, so the extra is not capped. With about 2,400 versus 1,944 sends over the same 24 solo cases, provider consumption rises about 24%.
  - Bringing this down needs either Stage 1's meter for all origins, or per-route live pass-rate data (analytics) to rank 3-city trips by their real success rate.
- **Toronto solo sends per card are slightly higher:** 7.23 versus 6.88. Meter-limited stops: 4 versus 2 pages.
- **Toronto pilot pages often reach the 20-send cap** (4 solo and 3 couple pages hit it, versus 2 and 2 with Stage 1 alone). Three cards are still shown on most of them, but there is less room for spares.
- **Simulated prices.** Prices and availability come from the replay's mock (`--truth booked`): one-segment flights, modelled hotel truth. Real pass rates, especially for 3-city and long-haul trips, are unmeasured.

## Remaining production blockers
1. **AWS setup (needs approval):**
   - create the bucket from `catalogue-bucket.yaml`;
   - attach `builder-iam-policy.json` to the collector instance role and `lambda-read-iam-policy.json` to the Lambda role;
   - set `FARE_MAP_OPPORTUNITY_BUCKET` on both;
   - `FARE_MAP_OPPORTUNITY_BUILD=on` in `/etc/globevoy/fare-map.env`;
   - deploy the updated unit file to the collector machine.

   The account ID in the policies is the one already used by the collector policy. The bucket name is suffixed with it.
2. **First expansion run.** The builder has only been run against fakes. The first real run should be supervised: run `--plan` on the machine, then a build with `--force` while watching RCU against the 400 RCU/s pacing.
3. **Isolated Lambda test (needs approval).** Run the integration build as a separate, version-pinned function or alias with `FARE_MAP_OPPORTUNITY_CATALOGUE=on`. Measure real pass rates, sends per card and the frontend `failedRoutes` loop, alongside Codex's Stage 1 pilot plan. The RC's prerequisites still apply: flight-learning IAM and TTL, and provider retention terms. Only that test can confirm the replay's improvements.
4. **Provider consumption outside Toronto.** Decide whether to extend a send meter beyond the pilot, or to cap catalogue 3-city share per page, before enabling the catalogue for other origins.
5. **Analytics.** Per-route live pass rates should feed candidate priority. This is Codex's analytics instrumentation, and the hook is the `verificationPriority` object in each candidate's `fareMap.opportunity`.
6. **DynamoDB reads are not reduced.** The adapter still runs the regular search for the envelope and as the fallback.
7. **Price tiers are not validated.** They remain diagnostics-only and are not used for selection.
8. **The Next.js app (`web/`) has no trip-search Shuffle.** Only the classic frontend sends history.

## Promotion and rollback
- **Promotion path:** this branch → approved isolated Lambda test → direct promotion to `main` → production. Promote with both new flags off, so the deploy is behaviourally V28 (proven by replay parity). Then enable per flag:
  1. `FARE_MAP_VERIFICATION_STAGE1` (Codex's pilot).
  2. The builder, `FARE_MAP_OPPORTUNITY_BUILD`.
  3. `FARE_MAP_OPPORTUNITY_CATALOGUE`.
- **Rollback per layer:**
  - Set `FARE_MAP_OPPORTUNITY_CATALOGUE=off`: the next request uses the regular search, and there are no persistent effects.
  - Set `FARE_MAP_OPPORTUNITY_BUILD=off`: published catalogues simply expire after 3 days.
  - Repoint the alias to the preserved V28 version for a full rollback (Stage 1 has no separate setting beyond its own flag).
  - The frontend change is inert when the server sends no `poolFailedRoutes`.

## Reproduce
```
node ops/opportunities/build-catalogues.cjs --fare-snapshot <snap.json.gz> --out .cache/opportunities
git worktree add --detach <v28-tree> 804de5b && cp tests/performance/recommendation-{investigation,benchmark}.cjs <v28-tree>/tests/performance/
tests/performance/opportunity-three-way.sh <out-prefix> <v28-tree> <snap.json.gz> .cache/opportunities "v28 off s1 s1oe"
node tests/performance/opportunity-multi-compare.cjs v28=<p>-tor-v28-1.json s1=<p>-tor-s1-1.json s1oe=<p>-tor-s1oe-1.json --md [--rows] [--parity v28,off]
node ops/opportunities/run-after-collector.cjs --plan --snapshot <snap.json.gz>
```
