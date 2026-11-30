# Opportunity Engine V1: integration preparation (Nov 30, 2026)

Branch `opportunity-engine-v1`. It follows [OPPORTUNITY_ENGINE_V1.md](OPPORTUNITY_ENGINE_V1.md).

Everything here is offline. Nothing was deployed, no AWS resource or setting was touched, no paid provider call was made, and Codex's branch was left alone. The new path is behind `FARE_MAP_OPPORTUNITY_CATALOGUE=on`, which is off by default. With it off, the replay is identical to the previous commit: 8 of 8 Toronto cases match on routes shown, Ignav and hotel sends, outcomes and prices.

## What was implemented

| Piece | Where | Behaviour |
|---|---|---|
| Versioned catalogues with atomic publication | `opportunity-catalogue-store.js` | See [Catalogue store](#catalogue-store). |
| Expiry aligned with the collector | same | See [Catalogue store](#catalogue-store). |
| Catalogue generation for any origin | `opportunity-generator.js`, `ops/opportunities/build-catalogues.cjs` | See [Catalogue generation](#catalogue-generation). |
| Candidate-source adapter, off by default | `opportunity-candidate-source.js`, one guarded call in `generated-tour.js` | See [Candidate-source adapter](#candidate-source-adapter). |
| Shuffle history | adapter + `generated-tour.js` (pool mode) | See [Shuffle history](#shuffle-history). |
| Itinerary variants | `opportunity-engine.js` | See [Itinerary variants](#itinerary-variants). |
| Arrival rule | engine | Each stay leaves at least 2 days between arrival and the next departure. A leg of 5,500 km or more, or 15 hours or more, lands the next day. This is the live check's own rule, and it removed most `live-arrival-or-stay-conflict` failures. |
| Best Use target | engine | Selection aims the cached cost at 85-90% of the entered budget (94.4-100% of spendable; `FARE_MAP_TARGET_BAND` overrides it). The optimizer's protected-budget rules still decide. |
| Price-sensitivity tiers | engine + adapter | Experimental and unvalidated. They are reported in diagnostics only and never used for selection. Selecting on them in an earlier run lowered live budget use from about 70% to about 60%. |
| Tests | `tests/opportunities/*.test.cjs` | 17 unit tests, registered in the backend group. `npm test` runs 80 of 80 commands and passes; `npm run test:repo` passes. |
| Offline evaluation | `recommendation-investigation.cjs --opportunity-catalogue <dir>`, `BENCH_SHUFFLE_PAGES=N`, `opportunity-replay-compare.cjs` | The production live-verification code runs with mocked providers, with the flag off and on. |

### Catalogue store
- **Layout.** Each version is written as chunks first, then a manifest holding the sha256 of every chunk, then `CURRENT.json`.
- **Publishing.** The `CURRENT.json` pointer is written with a conditional request: If-Match on the ETag that was read, or If-None-Match: * when there is no pointer yet. An older build never replaces a newer one, so concurrent builders cannot roll a catalogue back.
- **Integrity.** Readers verify the checksums.
- **Backends.**
  - S3, with the SDK loaded lazily and the client injectable; tested against a fake client.
  - Local directory.
  - Memory.
- **Catalogue lifetime.** A catalogue stays usable for 3 days: the 2-day collector interval plus 1 day of grace. The old 24-hour expiry would have discarded usable catalogues between collector runs.
- **Variant staleness.** On read, a variant is dropped once:
  - one of its monthly fares is older than 3 days (the optimizer's rule);
  - or one of its daily rows is older than 7 days;
  - or its first departure has passed.

### Catalogue generation
- **Supported origins.** Every registry origin with `origin.eligible` is a candidate.
- **Priority.**
  1. Popularity counts, when supplied (for example searches per origin from analytics).
  2. Otherwise connectivity, measured as fresh first legs.
- **Bounds.**
  - Maximum number of origins.
  - Total time budget.
  - State limit per origin; an origin that hits it is marked partial.
  - Catalogue cost cap.
  - At least 20 first legs per origin.
- **Memory.** One origin is held in memory at a time.

### Candidate-source adapter
- **Selection.** The catalogue picks up to 40 unseen destination groups.
- **Building tours.** The optimizer's own `makeTour` turns each group into a tour (same hotel quote, traveller pricing, reserve and presentation). The optimizer's own `roleCandidates`, `buildPool` and `pickDiverse` then assemble the response.
- **Guard before verification.** The route-feasibility guard (`evaluateTour`) runs before a candidate can consume provider sends.
- **Budget.** Planned cost is the stricter of the tour total and the catalogue's own estimate.
- **Top-up.** If fewer than 8 groups are planned, the pool is topped up with the regular search's trips.
- **Fallbacks.** The adapter falls back to the regular search when there is:
  - no catalogue for the origin;
  - an expired catalogue;
  - a load error;
  - nothing that fits the budget.
- **Unchanged downstream.** Verification is the existing Ignav and Nuitée code: the private-room rule, the 10% reserve, the protected-budget gates and the send and check limits are all untouched.

### Shuffle history
- Groups the visitor has already seen (`seenRoutes`, `diversityExcludedRoutes`) and groups that failed live checks (`failedRoutes`) are excluded by unordered city set. The cycle restarts only when fewer than 3 unseen groups remain.
- The response returns `diagnostics.opportunityCatalogue.failedRoutes` for the page to send back.

### Itinerary variants
Each group keeps several variants:
- the cheapest for each trip length;
- the cheapest flights for each trip length (larger parties pay flights per person but share rooms, and flight uncertainty only scales flights);
- the cheapest for each departure month.

Retrieval picks the best variant for each request's party and budget.

## Generation run (Nov 29 snapshot, uncalibrated)

| Metric | Value |
|---|---|
| Eligible origins | 965 |
| Built and published | 404 |
| Skipped: fewer than 20 fresh first legs (snapshot coverage) | 537 |
| Skipped: no opportunity | 24 |
| Destination groups | 228,206 |
| Total time | 85 s on one core (enumeration 50 s; slowest origin 1.2 s; no origin hit the state limit) |
| Catalogue size | 22.5 MB gzip in total; the largest is 0.8 MB (Paris) |

Estimated cost of S3 storage (list prices, not measured):
- About 1,600 PUTs per rebuild, roughly US$0.008, or about US$0.12 a month for a rebuild every 2 days.
- Storage is under 0.1 GB with a week of versions.
- Reads per Lambda container are 3-4 GETs per origin per 15-minute reload, which is negligible.
- There are no DynamoDB writes.

## Replay comparison: flag off vs on

Setup:
- Snapshot: Nov 29.
- Settings: production + release.
- Verification: production code with mocked providers (`--truth booked`).
- Pages per case: a signed-out page, a signed-in page, then 4 Shuffle pages.

Columns:
- **Cards:** all pages.
- **Countries:** distinct countries shown.
- **In band:** cards whose live total is 85-90% of the entered budget.
- **Over reserve:** cards above 90%.
- **Synthesized dates:** cards with a mirrored or estimated return date.
- **Sends:** Ignav plus Nuitée requests.

| Scope | Mode | Cards | Repeats | Countries | Americas cards (Toronto) | In band | Over reserve | Synthesized dates | Failed checks | Sends | Sends per card |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Toronto, solo (8 budgets C$1,500-6,000) | off | 85 | 0 | 105 | 18 | 15 | 0 | 12 | 78 | 599 | 7.0 |
| | on | 99 | 0 | 160 | 34 | 21 | 0 | 4 | 40 | 797 | 8.1 |
| Toronto, couple | off | 55 | 1 | 63 | 18 | 10 | 0 | 15 | 39 | 384 | 7.0 |
| | on | 77 | 1 | 87 | 41 | 22 | 0 | 5 | 33 | 600 | 7.8 |
| London / New York / Sydney, solo (C$2,000-6,000) | off | 163 | 0 | 180 | - | 17 | 0 | 9 | 79 | 1,124 | 6.9 |
| | on | 167 | 0 | 272 | - | 37 | 0 | 2 | 85 | 1,575 | 9.4 |
| London / New York / Sydney, couple | off | 140 | 0 | 155 | - | 22 | 0 | 10 | 60 | 995 | 7.1 |
| | on | 155 | 0 | 212 | - | 45 | 0 | 2 | 66 | 1,348 | 8.7 |

Per-case tables (`.cache/opp/cmp-*.md`) are regenerated by the commands at the end.

### What the comparison shows
- **Quality and diversity improve.**
  - About 50% more countries shown.
  - About twice as many cards land in the 85-90% Best Use band.
  - Average live budget use rises in most cases. For example, London solo C$3,000 goes from 49% to 69%, and Sydney couple C$6,000 from 64% to 77%.
- **Real dates.** Almost no shown card relies on synthesized dates. The ones that remain come from fallback or top-up cases at C$1,500-2,000.
- **Toronto Americas and Caribbean.** Americas cards double: 18 to 34 solo, and 18 to 41 for couples.
  - Toronto solo catalogue at C$4,000: 27 Americas groups plausible on the experimental tier (22 pairs and 5 triples over 22 cities). 12 of them include Mexico, Central America or the Caribbean (one registry cluster), and 3 include South America.
  - At C$6,000: 91 Americas groups.
  - Every Americas route the optimizer built on its own used synthesized return dates (real-dated: 0 at every budget).
- **Budget compliance.** No card exceeded the 10% reserve in either mode.
- **Verification consumption is higher: +15-35% sends per card.** Catalogue trips are more often 3-city or long-haul. They need more Ignav legs, and at Sydney and New York they fail live checks more often.
  - With a hard 20-send meter (Codex's release candidate), that means fewer spare checks per page.
  - The guard before verification and the arrival rule already halved Toronto solo failed checks (78 to 40).
- **Residual regressions.**
  - Sydney solo C$2,000: 1 member card versus 3.
  - New York couple C$4,000: 2 versus 3.
  - In both, the catalogue's groups pass planning but fail live checks; the top-up only triggers below 8 planned groups.
- **Latency.** The median signed-in page takes 0.55-0.74 s with the flag on versus 0.41-0.57 s off. The worst cases (2.6 s) include the cold catalogue load and parse in the replay process.

## Remaining integration blockers
1. **The catalogue builder needs complete inputs.** The snapshot covers only the 738 cities the optimizer read, which is why 537 origins were skipped. Production needs a read-only pass over every reachable origin's `F#` and `D#` partitions after each collector run, for example on the collector's EC2 instance after the pass. That pass is not built or scheduled.
2. **AWS setup (needs your approval):**
   - an S3 bucket and prefix with a lifecycle rule for old versions;
   - IAM for the builder (`s3:PutObject` and `s3:GetObject` on the prefix, DynamoDB read);
   - IAM for the Lambda (`s3:GetObject`);
   - `FARE_MAP_OPPORTUNITY_BUCKET` on the function.
   - Also confirm that the Lambda runtime provides `@aws-sdk/client-s3`. The package ships no `node_modules`, and the SDK is loaded only when a bucket is set.
3. **The frontend must echo `failedRoutes`.** Today failures are excluded only within a request and through the pool's own spares. Across Shuffle pages, the page has to send back `diagnostics.opportunityCatalogue.failedRoutes`. This is not implemented in `frontend/` or `web/`.
4. **Verification budget.** The extra sends per card have to be reconciled with Codex's shared 20-send meter and Toronto policy on `codex/recs-integrated`, which owns the verification architecture. Options:
   - weight selection toward fewer legs when the meter is tight;
   - learn per-route live failure rates from analytics and deprioritise high-risk groups.
   
   Both need agreement with Codex. Their branch also edits `generated-tour.js`, so the one guarded call here will need a merge.
5. **No saving in DynamoDB reads yet.** The adapter still runs the regular search for the response envelope and as the fallback. Skipping it when a fresh catalogue serves the request needs the envelope (`requested`, policies) built separately. That is a follow-up once the contract is agreed.
6. **Price tiers are not validated.** The p50/p75 tiers rest on 48-64 mostly-Toronto observations. They must be validated against representative live outcomes, by origin and region, before they influence anything. Until then, thousands of estimated opportunities are candidates for verification, not bookable trips.
7. **The replay truth is simulated.** Live prices and availability come from the replay's model (`--truth booked`). Real pass rates, especially for the long-haul and 3-city trips the catalogue favours, need the controlled live test.

## Reproduce
```
node ops/opportunities/build-catalogues.cjs --fare-snapshot <snap.json.gz> --out .cache/opportunities
BENCH_SHUFFLE_PAGES=4 node tests/performance/recommendation-investigation.cjs --json --fare-snapshot <snap> --origins "Toronto (YYZ)" --budgets 1500,...,6000 --adults 1 --truth booked <production+release --env flags> [--opportunity-catalogue .cache/opportunities --env FARE_MAP_OPPORTUNITY_CATALOGUE=on] > run.json
node tests/performance/opportunity-replay-compare.cjs off.json on.json --md
node tests/performance/opportunity-engine-benchmark.cjs --fare-snapshot <snap> --truth <fixture> --origins "Toronto (YYZ)"   # catalogue-level counts incl. Americas
```
