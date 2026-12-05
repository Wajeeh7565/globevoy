# V49 offline planner review

The default V48 archive and verification selector remain the serving path. The rehearsal calls the new components explicitly and uses the existing shared chance constraint, FIX-4 and request limits.

## Candidate archive

The replay compares the legacy global utility-plus-Pareto archive with three capped alternatives: utility plus a bounded Pareto reserve, adaptive reservations by trip shape, and shape reservations with route deduplication and evidence-backed interest and comfort protection. The bounded variants compact both completed labels and the retained cross-stage union. The balanced variant protects a lowest-cost and strongest-utility item per available shape, with separate known-interest and known-comfort leaders. Its ordinary route entries use a four-product unordered city-set cap. Explicit anchors and the Pareto sample may exceed the route cap, within the 400-trip global cap. The small rolling buffer keeps at most twice that many records before compaction. The Pareto sample preserves extremes when space permits and evenly samples between them when the reserve is insufficient. Bounded search reports an approximation. It cannot promise retention of the original unbounded exact frontier.

## Verification

The experimental selector anchors the cheapest guard-accepted trip within the protected budget. It evaluates a bounded shortlist from the common candidate pool, considering rank, destination novelty, route similarity, trip shapes, budget chance, known interests, flight and lodging factors and expected verification demand. Relative to the strongest currently affordable alternative, the maximum allowed rank-score drop is 0.12 and the maximum modeled probability drop is 0.08. All selections must pass the same hard affordability threshold. The selector uses the existing request-key model, at most eight modeled checks and 20 unique sends, and one checked date per unordered city set. These are diagnostic plans.

## Reproduce

```text
node ops/planner-v2/v49-replay.cjs <authorized snapshot> <checkout of PR264>/ops/planner-v2/destination-coverage
node ops/planner-v2/v49-admission-review.cjs <authorized coverage handoff>
node --test tests/backend/planner-v49-offline.test.cjs
```

The replay accepts the normalized Toronto handoff or the existing compressed historical snapshot. It keeps cutoff, travel window, affordability partitions, date cap, search limits and verification limits common within a cohort. The optional date-pass allowance is separate from the 24 incumbent affordability slots. The selector-only and archive-only ablations help identify ranking effects. The E arm requires expanded schedule-fare evidence. F currently measures only its fares, archive, selector and collector components. The independent schedule draft produces price-independent temporal leads.

The admission review requires stable IDs and makes absent fare, accommodation, timetable and gateway evidence explicit. It can assess the owner's row-level packets when available. Toronto and Niagara Falls have separate planning identities.

## Controlled validation proposal

Start with archive-only shadow measurements on a newly sealed evidence cohort. Check price floor, per-shape diversity, runtime and guard rejections. Compare the selector next under the current per-search cap, with interest, feasibility, hotel failures and send counts reported. Evaluate date pass independently on/off, then combine only the benefits that hold up. Test dynamic destinations once their identity and provider evidence pass review. The schedule and interest lane requires matching directional evidence and a common cutoff before comparison. Activate the customer-facing four-option design only after Stage 1 meets its owner-approved acceptance criteria.

Any live validation needs owner authorization and the existing deployment controls. Use fresh isolated sessions per arm and independently verify that stable search results, existing route history and failed-route memory are empty or explicitly disabled for that experiment. Pin version, search, account scope, query order, freshness, budget and provider caps. Log cache disposition and route-exclusion count at entry. Compare a cold cache to a cold cache and keep a separate deliberately warmed control. A validation lead should confirm request and error telemetry before interpreting any missing tour as model failure.

Today rollback means leaving the optional archive hooks unused and running V48 verification. The existing date-pass flag can stay off. Any future serving integration should introduce separate disabled-by-default archive and selector controls, plus a tested rollback to the current V48 behavior. The collector and schedule experiments have no production activation path in this change.
