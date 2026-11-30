# Toronto recommendations integration and release candidate

**Decision on 30 November 2026** — Ready for branch review. The first isolated live test requires approval and a provider allowance. Run it with Verification Stage 1 on and flight learning off. Keep both settings off by default in the review package. Flight learning remains blocked by disabled table TTL and unresolved provider retention permission. Calibrated planning is outside this release.

## What is integrated

The branch combines verification Stage 1 (`000cc3f`) and Claude’s flight-memory safety review (`c5e4f6a`). The published v28 code comparator is `804de5b`. The two implementation reports remain available alongside this review. [Flight memory safety review](FLIGHT_MEMORY_LEARN_REVIEW.md) · [Verification Stage 1 and Stage 2 design](VERIFICATION_STAGE1_AND_STAGE2.md)

1. The generated-tour wrapper creates one recorder per search and flushes in-flight writes with the existing 300 ms limit.
2. The planner continues to accept `flightRatios`. In `learn` mode it performs zero flight-memory queries and prices candidates as before.
3. Exact live leg observations are handed to the recorder after flight checking, before the protected-budget and hotel decisions, including eligible legs from partial or rejected checks. Quotes returned after verification cancellation are excluded.
4. The wrapper publishes `observed`, `written`, `failed` and `timedOut` in `diagnostics.flightMemory` and attaches the same snapshot to Toronto’s invocation analytics. Detailed exact-input and live-stay-cost fields keep their independent opt-ins.

The Toronto verification session retains the 15 s verification deadline, the combined 20-send limit, provider cancellation, common verified lead, private-room requirements and exact 10% reserve in CAD. At C$2,000 a verified international single city can rescue an exhausted multi-city search. Above C$2,000 the published card must be multi-city. The 15 s timer starts after planning and the recorder can add up to 300 ms of bounded flush time to the response.

### Final release preparation

- `FARE_MAP_VERIFICATION_STAGE1=on` opts Toronto CAD C$1,000–4,000 into the pilot. An omitted setting or `off` restores the V28 planning flags, visitor seed behavior, live-check queue and budget gate. `FARE_MAP_FLIGHT_CALIBRATION` is independent and defaults to `off`. The candidate reports the Stage 1 setting in the configuration fingerprint.
- Stage 1 uses the existing Nuitée rate request with room mapping. An exact `mappedRoomId` match to inline room metadata can establish a recognizable private-room name for a rate called “Deluxe” or “Standard”. The filter checks every requested room and rejects known hostel properties, shared labels or mapped bed types, and explicit occupancy mismatches. Opaque numeric property types and rooms without affirmative private-room evidence remain ineligible. Capacity or a bed type alone cannot establish exclusive use. The live test needs to measure how often the rate feed supplies usable mapping and a named class. No hotel-content calls were added. [Nuitée room metadata](https://docs.liteapi.travel/docs/room-details)
- First-pass rejection counts are grouped by attempt and stop. Logs carry reason counts for hostel property, shared room, unconfirmed property class, occupancy mismatch and unconfirmed private room, with no provider IDs, room labels or guest details in those counts. A stay with only rejected private-room candidates reports `no-confirmed-private-room`. A cache-based cheapest-room or upgrade pass does not count the original offers again in that attempt.
- The search waits for the bounded flight-memory flush when the core succeeds or throws. Flush and diagnostic sink failures cannot replace the original search exception. An offline injected failure verifies that an in-flight observation finishes and the original exception propagates.

## Replay methodology and historical context

The pinned integration replay at `78697ba` used the same mock quote/measurement harness against v28, flight learning only, Verification Stage 1 only and the combined source. Each profile covered 13 Toronto budgets, one and two adults, one room and both guest and member modes. That gives 26 search inputs and 52 pages per variant. Each page started with cold modeled quote caches. Variety was disabled to isolate policy and verification effects. The snapshot is the Nov 29 06:46 UTC fare snapshot from the earlier audit. It has zero missing requested monthly partitions for solo and four for couples, plus 24 and 84 unresolved date-key accesses respectively.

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

The original integration passed 80 default commands, six release checks and 17 focused tests. Final release preparation passed **81 commands** across five groups, **44 focused tests** and **six release checks**. The new tests cover the default and explicit off switch, in-flight writes on search failure, mapped private rooms and per-stay rejection analytics. The broader cached opportunity study is documented separately. [Toronto cached overlap](TORONTO_CACHED_OPPORTUNITY_OVERLAP.md)

## Deployment prerequisites and observation economics

| Check | Evidence and release decision |
| --- | --- |
| Effective Lambda role and item key permissions | Renewed the existing AWS CLI session and used only read APIs and IAM simulation. V28 and `$LATEST` both use `globevoy-recommendations-role-tdjd59uh`. Its inline table policy grants `BatchWriteItem`, `PutItem`, `GetItem` and `Query` on the exact Ohio table without a leading-key condition. IAM simulated all four as allowed for `FLOBS#2026-11-30`, with no missing context. The role has no permissions boundary and the table has no resource policy. IAM simulation cannot establish an actual write outcome. Check the real candidate role when the isolated target is authorized and identified. [DynamoDB IAM actions and condition keys](https://docs.aws.amazon.com/service-authorization/latest/reference/list_dynamodb.html) |
| TTL and table configuration | AWS reported `globevoy-fare-map` active in `us-east-2`, Standard class, on-demand, with string partition key `pk` and sort key `sk`, and no indexes, stream or replicas reported. Point-in-time recovery was disabled. `DescribeTimeToLive` returned **`DISABLED`** with no attribute. The recorder writes numeric `ttl` at observation time plus 45 days, but those writes would not expire automatically today. Before any learning, obtain separate approval for the table-wide TTL effect, assess existing dated-fare and other expiring item classes, confirm TTL `ENABLED` on `ttl` and account for asynchronous deletion and backups or exports. [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) |
| Provider terms | Ignav’s public terms permit historical flight data retention and lawful analysis. Public docs separately describe freshness of current fare reuse and account-scoped booking handoff. The observation contains normalized prices and route/date evidence, without booking tokens or customer IDs. The item also stores the raw-price denominator from Travelpayouts. Public Aviasales material describes cached search data and recommends short-lived partner caching. Confirm affiliate-specific permission to retain that denominator and derived observations for 45 days. Confirm any Ignav account amendments. Keep Nuitée stay-price telemetry off until its account terms cover retention and use. The signed account terms were unavailable for this review. [Ignav terms](https://ignav.com/terms) · [Ignav freshness](https://ignav.com/docs/faq) · [Travelpayouts data API](https://support.travelpayouts.com/hc/en-us/articles/203956163-Aviasales-Data-API) · [Travelpayouts cache FAQ](https://support.travelpayouts.com/hc/en-us/articles/204529267-FAQ-about-Aviasales-API) · [Nuitée terms](https://www.liteapi.travel/terms/) |
| Storage and writes | The measured field-length estimate, with an extra 100 bytes per item and decimal-string values for numbers, was 265–266 bytes on average and at most 268 for this fixture. This is under a single 1 KB write unit. A repeated `BatchWriteItem` put still consumes write capacity even when the key already exists. At 1,000 searches/day and the replay's 50/50 audience/party mix, 5.40–6.12 writes/search yields about 162,000–184,000 monthly writes, or **US$0.10–0.12/month** in write charges. With around 2.2 unique keys/search and 45 days retained, storage is about 26 MB, roughly **US$0.007/month** gross before free tier. Treat these figures as scoped estimates excluding indexes, streams, backups, replicas, throttling retries and logs. Warm traffic can change the ratio of puts to distinct items. The verified Ohio Standard on-demand price list is US$0.625 per million writes, US$0.125 per million read units and US$0.25 per charged GB-month. Corrects the earlier rough estimate of “a few cents” as a rate/capacity assumption, with no assertion about the actual account bill. [Ohio DynamoDB price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonDynamoDB/current/us-east-2/index.json) · [Write and storage sizing](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/CapacityUnitCalculations.html) |

The production role also simulated allowed `Query` and `GetItem` for representative `F#`, `D#` and `MEM#` keys. The existing staging role simulated implicit deny for those reads and for the `FLOBS#` actions on the production table. An isolated test target needs an authorized fare-data source and verified read access. On the production table, the read-only backup and export list checks returned zero results.

The 26 MB estimate assumes working expiration. With TTL disabled, storage would continue to accumulate. The daily observation key is shared by all live searches when `learn` is active, so enabling it on normal traffic would go beyond Toronto. Same-day duplicate quote identities overwrite one item. Cross-day reobservations can create additional keys.

## Controlled release and rollback plan

The standard local build produces a Lambda review ZIP with both release flags off and a non-deployable frontend fixture. Use `node ops/release/package-backend.cjs --output ci-recs-integrated-backend --enable-production-accounts` and set `GLOBEVOY_OUTPUT_NAME=ci-recs-integrated-frontend` for `node tests/release/build-production-frontend-fixture.mjs`. A production artifact must come from the approved clean source after promotion.

1. **Before live testing.** Approve an authenticated, traffic-isolated target and a ceiling in USD and provider requests for both arms. The current production Function URL is unqualified and has no aliases. Both `$LATEST` and immutable version 28 had code hash `5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=` when checked. Preserve the version, configuration reference and matching frontend artifact. Record the exact target and selected configuration without storing credentials. Leave the collector as configured.
2. **Stage 1 safety test.** Use the same V28 non-secret search settings plus `FARE_MAP_VERIFICATION_STAGE1=on` and `FARE_MAP_FLIGHT_CALIBRATION=off` on the authenticated candidate. Keep exact input and stay-cost telemetry off; audit the exact totals in the controlled test itself. Confirm the effective flags and the absence of observation writes. Use stable visitor IDs with visitor variety on.
3. **Eight page calls maximum, after approval.** Run four interleaved V28/candidate pairs over matched windows. Use C$2,000 couple guest for fallback, C$2,250 couple member for rescued inventory, C$2,750 solo member for extras, and C$4,000 couple guest for the stress loss. The four candidate calls cap at 80 dispatches. Include the V28 sends in the total allowance. Record availability, verified count and role, exact quote and budget compliance, route and dates, elapsed time, cache events, actual sends, billed units and private-room rejection counts. Review missing or conflicting room evidence in the approved session without retaining raw supplier payloads. Skip automatic retries and link lookups. Record repeat and Shuffle stability in a separately authorized follow-up with its own allowance, using the same visitor and recording route exclusions.
4. **Stop and roll back.** Stop on a shared or hostel room shown, a confirmed private room rejected solely for lacking an English room label, a budget or date violation, unexpected flight-memory writes, a provider allowance breach, or a material lead regression. First turn `FARE_MAP_VERIFICATION_STAGE1` off on the candidate and leave learning off. Confirm effective flags and the legacy path before any resumed test. Full rollback restores the preserved V28 artifact and config on the unqualified `$LATEST` target, or repoints an explicitly versioned integration to immutable V28 if the approved release changed routing. Restore the paired frontend if promoted and verify the restored function hash, settings and known response. Spend for any confirmation search remains subject to approval.
5. **Separate learning decision.** Keep learning off for this test and initial release. A later learn-only pilot requires written provider retention approval, an approved table TTL change and confirmation, an actually selected target with effective IAM, and storage and deletion checks. Calibrated planning requires a separate decision.

### Reproducing the comparison

Use `tests/performance/recommendation-investigation.cjs` from this branch as the common harness against the pinned source trees. Pass the same `--fare-snapshot`, `--origins "Toronto (YYZ)"`, `--budgets 1000,1250,1500,1750,2000,2250,2400,2500,2600,2750,3000,3500,4000`, `--adults 1` or `2`, `--truth booked` and `--json`. Apply `production` then `variants.release` from `ops/fare-map/replay-settings.json`, enable `FARE_MAP_ABROAD_BACKUPS=on`, set `FARE_MAP_VISITOR_VARIETY=off`, and use `FARE_MAP_FLIGHT_CALIBRATION=learn` only on the learning and combined trees for this mocked study. Set `FARE_MAP_VERIFICATION_STAGE1=on` to replay the pilot on the flag-enabled source. For stress add `--flight-truth <Nov-29-holdout.json>`. For the extras sensitivity set `FARE_MAP_POOL_SPARE_STRATEGY=0` on the combined tree. All providers and observation storage are mocked. Keep the input data in access-controlled storage.
