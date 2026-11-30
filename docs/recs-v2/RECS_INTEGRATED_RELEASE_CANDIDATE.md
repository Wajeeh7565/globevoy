# Toronto recommendations integration and release candidate

**Decision on 30 November 2026** — Ready for branch review and offline packaging. Hold deployment until the live IAM and TTL configuration, provider retention rights, and the controlled test budget are confirmed. The proposed pilot setting is `FARE_MAP_FLIGHT_CALIBRATION=learn`. Calibrated planning is outside this release.

## What is integrated

The branch combines verification Stage 1 (`000cc3f`) and Claude’s flight-memory safety review (`c5e4f6a`). The published v28 code comparator is `804de5b`. The two implementation reports remain available alongside this review. [Flight memory safety review](FLIGHT_MEMORY_LEARN_REVIEW.md) · [Verification Stage 1 and Stage 2 design](VERIFICATION_STAGE1_AND_STAGE2.md)

1. The generated-tour wrapper creates one recorder per search and flushes in-flight writes with the existing 300 ms limit.
2. The planner continues to accept `flightRatios`. In `learn` mode it performs zero flight-memory queries and prices candidates as before.
3. Exact live leg observations are handed to the recorder after flight checking, before the protected-budget and hotel decisions, including eligible legs from partial or rejected checks. Quotes returned after verification cancellation are excluded.
4. The wrapper publishes `observed`, `written`, `failed` and `timedOut` in `diagnostics.flightMemory` and attaches the same snapshot to Toronto’s invocation analytics. Detailed exact-input and live-stay-cost fields keep their independent opt-ins.

The Toronto verification session retains the 15 s verification deadline, the combined 20-send limit, provider cancellation, common verified lead, private-room requirements and exact 10% reserve in CAD. At C$2,000 a verified international single city can rescue an exhausted multi-city search. Above C$2,000 the published card must be multi-city. The 15 s timer starts after planning and the recorder can add up to 300 ms of bounded flush time to the response.

## Replay methodology and historical context

The same mock quote/measurement harness ran against v28, flight learning only, Verification Stage 1 only and the combined source. Each profile covered 13 Toronto budgets, one and two adults, one room and both guest and member modes. That gives 26 search inputs and 52 pages per variant. Each page started with cold modeled quote caches. Variety was disabled to isolate policy and verification effects. The snapshot is the Nov 29 06:46 UTC fare snapshot from the earlier audit. It has zero missing requested monthly partitions for solo and four for couples, plus 24 and 84 unresolved date-key accesses respectively.

- **Base** uses cached fare estimates and the existing mild synthetic price model with the booked-hotel proxy. **Historical stress** uses the Nov 29 held-out fare distribution of 10 outgoing, seven intercity and four homebound live/cache ratios, ranging from 0.907 to 3.111. The harness samples deterministically by route, date and leg type against the original cached fare. It does not use the learned store to pick simulated quote prices. These are historically informed mock quotes, with synthetic room inventory, fees and timing. The evidence comes from shown or otherwise observed fares and has selection bias. Timeouts and demand spikes need separate validation.
- The historical production CSV remains a separate source. In eight recent Toronto records, six returned a result. The protected-budget reason accounted for 21 of 22 failed checks, and Yerevan–Warsaw ranked first and failed in all eight. Those records lacked the exact failed candidate prices and could not isolate provider billing or hotel-only causality. Replay availability below describes this snapshot and evidence model, with no claim about live availability. [Prior investigation](PRICE_GAP_INVESTIGATION_NOV30.md)
- Snapshot SHA-256 `cd92d6d9aed9961f163dbc44b9ad751de7a031f2a6798d8a61ffd9f8c63dd652`. Held-out ratio fixture SHA-256 `007965aa58e18cdca7bd5c427983a0bff260b2a794ff36dc3b9fbec4e78aef4e`. No provider request was used to rerun either fixture.

### Availability, sends and budget compliance

Each availability denominator is 26. Sends are totals for the 26 pages in each audience, shown as Ignav / Nuitée. Compliance covers the exact entered-currency flight and stay lines of every shown card.

| Price profile | Variant | Estimated opportunity | Mock-verified guest / member | Three-card member | Guest sends | Member sends | Over cap / shown |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Base | v28 | 25 | 23 / 23 | 16 | 88 / 39 | 218 / 96 | 0 / 81 |
| Base | Learning | 25 | 23 / 23 | 16 | 88 / 39 | 218 / 96 | 0 / 81 |
| Base | Verification | 25 | 25 / 25 | 13 | 71 / 44 | 204 / 98 | 0 / 79 |
| Base | Combined | 25 | 25 / 25 | 13 | 71 / 44 | 204 / 98 | 0 / 79 |
| Historical stress | v28 | 25 | 19 / 19 | 9 | 136 / 30 | 281 / 59 | 0 / 58 |
| Historical stress | Learning | 25 | 19 / 19 | 9 | 136 / 30 | 281 / 59 | 0 / 58 |
| Historical stress | Verification | 25 | 24 / 24 | 7 | 92 / 51 | 219 / 94 | 0 / 66 |
| Historical stress | Combined | 25 | 24 / 24 | 7 | 92 / 51 | 219 / 94 | 0 / 66 |

Learn mode preserved the exact ordered cards, quoted totals, roles and provider-send counts on all **104 paired pages per comparison**. There were zero cap violations and zero missing exact totals across the 568 shown cards in the complete four-way matrix. The C$1,000 couple search had no estimated opportunity in every run. In the historical scenario the combined code gained the C$2,000 solo and five couple leads between C$2,250 and C$2,750. It lost the C$4,000 couple lead when the shared 20 sends ran out. The v28 guest found that route on check six at 20 total sends, while the member used 26. The candidate used some of those slots to confirm that earlier hotels were over budget. This is a genuine failure case in the replay and a live-test priority. Lead route/date mismatches between guest and member fell from 7/23 to 0/25 in base and from 3/19 to 0/24 in stress, counting paired inputs that returned a card to both audiences.

### Best Use budget utilization

Vamsi and Mehdi’s benchmark is **85–90% of the entered budget**, preserving at least 10% as reserve. Percentages use the exact verified mock quote divided by the entered CAD budget and include mandatory priced fees. The existing lead top-up looks for quality improvements in the same room replies, targeting about 87% where available. The production selector can recognize a rating improvement or breakfast. The replay supplies synthetic upgrades based on modeled property supply. Unused budget is allowed when a meaningful improvement is absent. Across the combined run, **11/25** base leads and **10/24** stress leads hit the band per audience, with medians **84.6%** and **84.4%**. V28 guest/member hit **11/23 and 12/23** in base and **9/19 and 10/19** in stress. Combined model upgrades appeared on 19/25 base and 9/24 stress leads per audience. There is more verified coverage, with room to improve utilization through richer date/stay choices. This release keeps the same quality gate and does not spend to satisfy the percentage alone.

Each cell below is **guest / member** percent. Learning-only matches v28 and combined matches verification-only. A dash indicates an empty mock-verified page.

#### Base prices

| C$ | Solo v28 / learning | Solo verification / combined | Couple v28 / learning | Couple verification / combined |
| ---: | ---: | ---: | ---: | ---: |
| 1000 | 85.2 / 85.2 | 81.2 / 81.2 | — / — | — / — |
| 1250 | 84.0 / 84.0 | 79.0 / 79.0 | 83.5 / 83.5 | 83.5 / 83.5 |
| 1500 | 83.9 / 83.9 | 83.9 / 83.9 | 82.5 / 82.5 | 82.5 / 82.5 |
| 1750 | 74.0 / 71.9 | 82.9 / 82.9 | 84.2 / 84.2 | 82.0 / 82.0 |
| 2000 | 84.6 / 84.6 | 84.6 / 84.6 | 85.3 / 85.3 | 85.3 / 85.3 |
| 2250 | 86.0 / 86.9 | 87.2 / 87.2 | — / — | 86.0 / 86.0 |
| 2400 | 86.9 / 86.9 | 84.3 / 84.3 | 84.7 / 84.7 | 84.7 / 84.7 |
| 2500 | 85.9 / 85.9 | 85.9 / 85.9 | — / — | 85.1 / 85.1 |
| 2600 | 85.4 / 85.4 | 85.4 / 85.4 | 85.6 / 85.6 | 85.6 / 85.6 |
| 2750 | 83.3 / 82.9 | 83.3 / 83.3 | 86.2 / 86.2 | 86.2 / 86.2 |
| 3000 | 76.4 / 84.3 | 76.4 / 76.4 | 85.5 / 85.5 | 85.5 / 85.5 |
| 3500 | 82.8 / 82.8 | 82.8 / 82.8 | 86.8 / 86.0 | 86.2 / 86.2 |
| 4000 | 87.3 / 87.3 | 87.3 / 87.3 | 84.0 / 86.8 | 84.0 / 84.0 |

#### Historical stress

| C$ | Solo v28 / learning | Solo verification / combined | Couple v28 / learning | Couple verification / combined |
| ---: | ---: | ---: | ---: | ---: |
| 1000 | 80.4 / 80.4 | 80.4 / 80.4 | — / — | — / — |
| 1250 | 72.1 / 72.1 | 79.7 / 79.7 | 82.1 / 82.1 | 82.1 / 82.1 |
| 1500 | 84.4 / 84.4 | 84.4 / 84.4 | 81.4 / 81.4 | 81.4 / 81.4 |
| 1750 | 84.6 / 72.4 | 84.1 / 84.1 | 85.1 / 85.1 | 82.9 / 82.9 |
| 2000 | — / — | 83.2 / 83.2 | 86.1 / 86.1 | 86.1 / 86.1 |
| 2250 | 86.9 / 86.9 | 83.0 / 83.0 | — / — | 89.6 / 89.6 |
| 2400 | 86.0 / 86.0 | 89.2 / 89.2 | — / — | 84.0 / 84.0 |
| 2500 | 85.3 / 85.3 | 85.6 / 85.6 | — / — | 86.8 / 86.8 |
| 2600 | 86.2 / 86.2 | 87.1 / 87.1 | — / — | 83.5 / 83.5 |
| 2750 | 86.8 / 86.8 | 86.8 / 86.8 | — / — | 86.0 / 86.0 |
| 3000 | 84.4 / 84.4 | 84.4 / 84.4 | 86.9 / 86.9 | 86.9 / 86.9 |
| 3500 | 87.0 / 87.0 | 87.0 / 87.0 | 84.9 / 84.9 | 84.3 / 84.3 |
| 4000 | 83.6 / 86.5 | 83.6 / 83.6 | 83.0 / 83.0 | — / — |

### Geographic quality, diversity and Lowest Cost

`International` counts cards whose destinations are all outside Canada. `Multi-city` counts two or more stops. In this replay all multi-city cards in the table also traveled to more than one country. Diversity is unique ordered city routes / individual destinations / departure dates / departure ISO weeks across all shown cards. The membership totals include the first recommendation.

| Profile and audience | v28 or learning international / multi-city / cards | Verification or combined international / multi-city / cards | v28 or learning diversity | Verification or combined diversity |
| --- | ---: | ---: | ---: | ---: |
| Base guest | 21 / 15 / 23 | 25 / 18 / 25 | 14 / 16 / 13 / 11 | 8 / 11 / 7 / 6 |
| Base member | 52 / 35 / 58 | 54 / 36 / 54 | 21 / 26 / 17 / 13 | 18 / 21 / 16 / 11 |
| Stress guest | 19 / 11 / 19 | 24 / 17 / 24 | 10 / 11 / 8 / 8 | 7 / 9 / 6 / 5 |
| Stress member | 38 / 21 / 39 | 42 / 24 / 42 | 14 / 16 / 13 / 12 | 14 / 17 / 13 / 11 |

Combined international rates are 100% in this matrix. Multi-city rates are 72.0% guest and 66.7% member in base, and 70.8% and 57.1% in stress. All shown cards above C$2,000 obeyed multi-city policy. Stable ranking and the small candidate pool reduced guest route and date diversity here. Variety was intentionally disabled for the comparative pass. A future test should measure repeat and Shuffle diversity with stable visitor seeds and approved live inputs.

Lowest Cost is a member role. In base it appears on 19 v28 pages and 16 combined. Both have median **68.8%** of entered budget. Median duration moves from 10 to nine nights and 18/19 versus 16/16 are international. Under stress each has 11 cards, all international. Median spend moves from **64.0% to 70.7%** and median duration from 11 to seven nights. No Lowest Cost card received the modeled Best Use upgrade or triggered a harness route-quality flag. The stress results show weaker cost and duration value despite higher first-card availability. Hotel inventory and transit details are modeled, and the quality flags do not establish real property quality.

### Why member pages lost cards

In base, five input pairs lose a three-card result and two gain one. Three losses are empty eligible queues after singleton fallback policy, at C$1,250 solo, C$1,250 couple and C$1,500 couple. Each has fewer than three eligible routes. The other two losses, at C$2,750 and C$4,000 solo, exhaust 20 sends after first-card success. Arrival/business guards consume flight checks. At C$4,000, one candidate’s stays are only partly verified after multiple four-flight attempts. The earlier policy filled these two pages using 23 sends each. The two gains are the C$2,000 and C$2,250 solo pages. Stress exposes the same two mechanisms in different budget cells. There is no evidence the learner causes this effect.

A paired offline sensitivity trial disabled member spares through the existing setting. The first card and guest results were identical on every case. Base three-card count stayed **13/26**, with member sends decreasing from **204/98 to 189/94** and one C$4,000 solo page moving from one card to two. Stress three-card count stayed **7/26** and member sends decreased from **219/94 to 212/92**. One stress page went from two cards to one and another went from one card to two. This shows avoidable speculative spend, without three-card recovery. Keep the tested adaptive setting for the initial candidate. Consider fewer extras or per-extra capacity admission after the lead and measure the time trade-off. Keep the current card-count regressions in the canary acceptance report. Neither policy warrants additional calls or relaxation of verification on this evidence.

### Learning, latency and validation

| Profile | Variant | Observations accepted for batch writes | Unique keys across the matrix | Flight-memory queries | Mock end-to-end p50 / p95 ms, guest | Mock end-to-end p50 / p95 ms, member |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Base | v28 | 0 | 0 | 0 | 283 / 512 | 272 / 379 |
| Base | Learning | 312 | 115 | 0 | 252 / 535 | 285 / 425 |
| Base | Verification | 0 | 0 | 0 | 280 / 496 | 277 / 461 |
| Base | Combined | 281 | 114 | 0 | 263 / 529 | 273 / 387 |
| Stress | v28 | 0 | 0 | 0 | 333 / 546 | 292 / 544 |
| Stress | Learning | 434 | 142 | 0 | 333 / 606 | 326 / 482 |
| Stress | Verification | 0 | 0 | 0 | 285 / 581 | 332 / 501 |
| Stress | Combined | 318 | 115 | 0 | 322 / 542 | 335 / 525 |

Flight-memory counters include repeated writes. The mock accepted all batches with zero failures and timeouts. The base combined split is 71 guest / 210 member writes and the stress split is 92 / 226. Local p95 verification spans in the combined run were 25/15 ms in base and 30/24 ms in stress, with fast mocks. The elapsed times include local planner and recorder overhead under co-running benchmarks and do not resolve sub-100 ms performance differences. Real latency, IAM throttling, true provider consumption and billing still require controlled evidence.

The default local suite passed 80 commands across five groups. The release suite passed all six commands after installing the locked web dependencies in the integration worktree. The targeted run passed all 17 flight-memory and verification regression tests, including the new integration test for rejected-trip learning, zero observation queries, and analytics propagation. Behavioral regressions found by the replay are documented above. Both budget gates and candidate policy remain in the release candidate.

## Deployment prerequisites and observation economics

| Check | Evidence and release decision |
| --- | --- |
| Effective Lambda role and item key permissions | Repo documentation expects `dynamodb:BatchWriteItem`, `PutItem`, `GetItem`, and `Query` on `globevoy-fare-map` in `us-east-2`. The checked-in EC2 policy is collector-specific. The new learn path needs `BatchWriteItem` allowed on the actual function role and table, including `FLOBS#*` if a leading-key condition applies. The two available AWS profiles returned expired-session errors for the function and TTL metadata. The effective role, scope and table mode remain unverified. Read the v28 route target and the candidate role, then inspect effective policies or obtain a read-only IAM simulation for the exact table and `FLOBS#<UTC-day>` context. The replay performed zero reads for flight evidence. [Repository table setup](../GV-FAREMAP.md) · [DynamoDB IAM actions and condition keys](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html) |
| TTL and retention | The recorder writes numeric epoch seconds in `ttl` at observation time plus 45 days. The documented target is TTL status `ENABLED` for attribute `ttl`, with string keys `pk` and `sk`. Confirm with `DescribeTimeToLive` and `DescribeTable` against the actual resource from the function config. DynamoDB removal is asynchronous, so compare expiry semantics with the signed retention agreement and include backup or export retention in that check. [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) |
| Provider terms | Ignav’s public terms permit historical flight data retention and lawful analysis. Public docs separately describe freshness of current fare reuse and account-scoped booking handoff. The observation contains normalized prices and route/date evidence, without booking tokens or customer IDs. The item also stores the raw-price denominator from Travelpayouts. Public Aviasales material describes cached search data and recommends short-lived partner caching. Confirm affiliate-specific permission to retain that denominator and derived observations for 45 days. Confirm any Ignav account amendments. Keep Nuitée stay-price telemetry off until its account terms cover retention and use. The signed account terms were unavailable for this review. [Ignav terms](https://ignav.com/terms) · [Ignav freshness](https://ignav.com/docs/faq) · [Travelpayouts data API](https://support.travelpayouts.com/hc/en-us/articles/203956163-Aviasales-Data-API) · [Travelpayouts cache FAQ](https://support.travelpayouts.com/hc/en-us/articles/204529267-FAQ-about-Aviasales-API) · [Nuitée terms](https://www.liteapi.travel/terms/) |
| Storage and writes | The measured field-length estimate, with an extra 100 bytes per item and decimal-string values for numbers, was 265–266 bytes on average and at most 268 for this fixture. This is under a single 1 KB write unit. A repeated `BatchWriteItem` put still consumes write capacity even when the key already exists. At 1,000 searches/day and the replay's 50/50 audience/party mix, 5.40–6.12 writes/search yields about 162,000–184,000 monthly writes, or **US$0.10–0.12/month** in write charges. With around 2.2 unique keys/search and 45 days retained, storage is about 26 MB, roughly **US$0.007/month** gross before free tier. Treat these figures as scoped estimates excluding indexes, streams, backups, replicas, throttling retries and logs. Warm traffic can change the ratio of puts to distinct items. The verified Ohio Standard on-demand price list is US$0.625 per million writes, US$0.125 per million read units and US$0.25 per charged GB-month. Corrects the earlier rough estimate of “a few cents” as a rate/capacity assumption, with no assertion about the actual account bill. [Ohio DynamoDB price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/us-east-2/index.json) · [Write and storage sizing](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/CapacityUnitCalculations.html) |

The daily observation key is shared by all live searches when `learn` is active. If the candidate receives normal traffic, learning goes beyond Toronto. Keep the first test on an isolated candidate target and check observed storage consumption and batch failures before deciding its production scope. Same-day duplicate quote identities overwrite one item. Cross-day reobservations can create additional keys. Exclude operational logs and PII from the observation payload. There is no modeled financial justification to bypass unavailable permission or retention evidence.

## Controlled release and rollback plan

The pre-merge review package uses the clean integrated commit and the standard local build tools. Use `node ops/release/package-backend.cjs --output ci-recs-integrated-backend --enable-production-accounts` for the production-shaped Lambda review ZIP and set `GLOBEVOY_OUTPUT_NAME=ci-recs-integrated-frontend` when running `node tests/release/build-production-frontend-fixture.mjs`. The frontend fixture's manifest marks it as non-deployable. The actual production artifact must come from the approved clean source after promotion. The Lambda review ZIP retains the code default of learning off. Apply `learn` as a controlled environment override only after the prerequisite checks.

1. **Before authorization.** Review the integrated branch and package it locally. Restore read-only AWS access through the approved operator flow and record the actual function/alias target, role policy on the observation key namespace, TTL configuration and regional table class. Verify the signed account retention terms and authorize a provider-spend ceiling in USD and requests. Preserve the v28 code hash, immutable version, effective configuration reference and the matching frontend artifact. Release credentials and secrets remain outside Git and manifests.
2. **Isolated candidate.** After approval and the normal promotion/packaging process, use an authenticated isolated candidate target with the v28 non-secret runtime settings plus `FARE_MAP_FLIGHT_CALIBRATION=learn`. Check the effective setting before the first test. Keep precise verification input/stay-cost telemetry off unless separately authorized. Keep the public target on v28 and the collector schedule in place. Do not send estimated cards or compare a learn run against calibrated planning.
3. **Minimal paid confirmation, when approved.** Run four matched v28/candidate pairs, interleaving order on an approved near-term window. Suggested inputs are C$2,000 couple guest for fallback, C$2,250 couple member for rescued inventory, C$2,750 solo member for extras, and C$4,000 couple guest for the historical loss case. For all responses capture elapsed time, exact quote/budget checks, room class, date and route, verified count and role, cache and actual sends, flight-memory writes and billed endpoint units. Eight page calls is the initial ceiling. Four candidate calls have a combined cap of 80 provider dispatches. The v28 comparator has its own existing limits and must be included when setting the total account allowance. No automatic retry and no link lookup in this first run. Use the recorded configuration and timings to distinguish sequential warm reuse from availability changes. This smoke test checks safety and observability. A broader paired sample is necessary for availability, utilization, full-page fill and live latency estimates.
4. **Stop and rollback.** Stop on any protected-cap, room class, exact date/evidence, write authorization or retention failure, provider allowance breach, unexplained send-count discrepancy or material lead regression. A verification-only isolation can disable `learn` and confirm that `FLOBS#` writes stop. That leaves Stage 1 active. Full rollback repoints the existing approved integration to the preserved immutable v28 version, or restores the verified v28 code/config artifact if routing targets `$LATEST`. Restore the paired frontend artifact if the frontend is part of the rollout. Recheck the function version/hash, one known response, analytics mode and collector. Existing observations follow the approved retention policy. Document any need for separately approved deletion.

### Reproducing the comparison

Use `tests/performance/recommendation-investigation.cjs` from this branch as the common harness against the pinned source trees. Pass the same `--fare-snapshot`, `--origins "Toronto (YYZ)"`, `--budgets 1000,1250,1500,1750,2000,2250,2400,2500,2600,2750,3000,3500,4000`, `--adults 1` or `2`, `--truth booked` and `--json`. Apply `production` then `variants.release` from `ops/fare-map/replay-settings.json`, enable `FARE_MAP_ABROAD_BACKUPS=on`, set `FARE_MAP_VISITOR_VARIETY=off`, and use `FARE_MAP_FLIGHT_CALIBRATION=learn` only on the learning and combined trees. For stress add `--flight-truth <Nov-29-holdout.json>`. For the extras sensitivity set `FARE_MAP_POOL_SPARE_STRATEGY=0` on the combined tree. All providers and observation storage are mocked. Keep the input data in access-controlled storage and publish aggregate evidence only.
