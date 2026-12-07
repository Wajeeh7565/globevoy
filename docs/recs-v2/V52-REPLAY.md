# V52 offline recommendation replay

The replay uses the December 5 post-collection handoff to establish the 412-market scope, including the 90 additions relative to the 203 city-code-normalized V50 markets. It uses priced calendar exports directly. Replaying the before and after calendar files at one cutoff measures the collection change. Other fare snapshots run independently. Monthly coverage counts inform the inventory audit and remain separate from priced feasibility.

Run from the repository root with local authorized files. The commands write to local storage and use fixture readers. Keep provider evidence and generated records outside Git.

```text
node ops/planner-v2/v52-pipeline.cjs <output-prefix> <post-collection-handoff.json> <calendar-before.json.gz> <calendar-after.json.gz> <v49-market-metadata-or-dash> [independent-snapshot ...]
node ops/planner-v2/v52-archive-check.cjs <main-checkout> <calendar-after.json.gz> <post-collection-cutoff> [independent-snapshot ...]
node ops/planner-v2/v52-admission.cjs <post-collection-handoff.json> <calendar-after.json.gz> [v49-market-metadata-or-dash] [owner-aggregate-or-dash] [proof-manifest]
node ops/planner-v2/v52-dataset-check.cjs <accepted-pipeline.json> <eligible-market-handoff.json>
```

## Pipeline measurements

- The scope trace uses the search's own admissibility bounds, expansion order and chosen dates. The completion observer stores markets from the best closed label of each arrival expansion. Labels in one such expansion share the same ordered city route. A missing protected completion remains a scoped observation when departure, neighbor or search limits apply.
- Date-pair counts describe direct calendar-compatible days and the planner's modeled stay rule. A market can also appear as an onward stop. The travel product, airport connection, hotel availability and end-to-end chronology still require dated evidence.
- Rank once per destination set in the offline proposal so repeat dates and reversed orderings cannot consume the shortlist input limit. Keep the ordinary serving ranking. Accept a revised verification plan only when it improves coverage and preserves the affordable anchor, existing sends, protected trip shapes, relevance and expected passes. The fallback portfolio exchange also preserves the original trip shapes.
- Preserve V51's lowest protected Savings choice. Keep opt-in budget runs independent. Log each Comfort and Adventure rejection against its Balanced reference. Calendar stop caps never attest connections. Adventure requires bounded documented onward duration and retains useful time at the original stops.

## Dataset and proof review

Run the dataset checker from Gemini's candidate checkout with the same accepted pipeline output and proposed eligible market handoff. A nonzero result requests review of the listed changes or a scope mismatch. Keep stable city IDs, assume dated fares are directional, review aliases by physical airport ownership, and preserve the existing handoff fields. A tourism profile and supply summary allow planning review. A candidate needs a dated, physically scoped package before controlled admission.

Each optional proof manifest has a top-level asOf and markets. Each market entry has market, cohortId, outbound, return and package. Each fare leg carries id, cohortId, from, to, departureLocalDate, departureUtc, arrivalUtc, observedAt, physicalScope, evidencePurpose, operatorConfirmed, stops, protected where connecting, fareBasisCompatible, fareUnits, totalUsd, currency, and source. The package references both leg IDs and identifies cohortId, adults, submittedUsd, protectedLimitUsd, and its stay. The stay covers the inbound local arrival through the return departure, identifies cityId and occupancyAdults, and carries checkIn, checkOut, totalUsd, allFeesIncluded, observedAt, source and observationId. Use one evidence cutoff and an independent compatible fare cohort. Never use a mirrored leg or a calendar request's search limit as operating evidence.

## Archive acceptance

The equivalence tool uses the protected production-style request limits and local fixture readers. Compare the same packaged runtime, IANA zone version, deadline, immutable fare data and actual target concurrency before any authorization for a team trial. Preserve the V51 paired p95 overhead limit of 100 ms, peak RSS growth limit of 10%, protected floors globally and per shape, shape availability and the incumbent send envelope. Keep both archive flags off by default. Roll back by setting both flags off and checking incumbent reads, shapes and shortlist outcomes. Keep production guests outside the trial.
