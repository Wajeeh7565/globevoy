# Discovery 003 — implementation and release decision

**Keep `PLANNER_V2_DATE_EVIDENCE_GUARD` unset.** The implemented guard is ready for review. It improved exact-date completion volume on the available historical fare map, while producing **zero lift in distinct exact-date two-city sets**. This misses the **10%** promotion gate. Do not enable the gateway allocation. Review the [independent city-intelligence draft](https://github.com/Wajeeh7565/globevoy/pull/246) separately. The release path for FIX-3 remains independent.

## Date guard

The path uses the existing [`runV2`](../../backend/services/domain/planner-v2/v2-optimizer.js), [planner search](../../backend/services/domain/planner-v2/planner-search.js) and [selector](../../backend/services/domain/planner-v2/date-evidence.js). It leaves the 24 affordability partition slots, phase ordering, neighbour cap and four monthly starts intact. Fixed dates bypass the selector. When none of the four starts supports a modeled, budget-compatible two-city continuation, it may replace one lower-ranked date with a fresh observed outbound, onward and directional return. It keeps the cheapest outbound date and computes the minimum feasible modeled single-city total among the baseline starts with the same party-aware fare/stay model and protected budget quantile as the solver. If the fourth date uniquely holds that minimum, the refined implementation attempts another lower-ranked date before sacrificing it. Budget and date validation at checkout remain in the existing engine. The selector never certifies inventory, elapsed airport connection time or a final fare.

[`fare-book.evidence`](../../backend/services/domain/planner-v2/fare-book.js) distinguishes observed, stale, inferred, mirrored and missing evidence without changing fare precedence. Travelpayouts uses the available snapshot/collector timestamp and a three-day evidence threshold. It may not provide the original market observation timestamp. Ignav uses existing calendar freshness and rejects rows with unknown provenance where supplied. SerpApi and synthetic/moved/mirrored values cannot qualify as witnesses. The bounded precheck requires known intercity duration of six hours or less and at most one stop, with the same effective nights. It uses only already-read data and is limited to a shared 60 ms precheck allowance, stopping at least 100 ms before the search deadline when the search has that headroom. The diagnostic counts distinct swapped city/date starts across progressive stages. Deadline exhaustion reuses baseline starts for unevaluated work. Inactive mode retains baseline candidate selection.

## Real and synthetic replay

The existing **29 November 2026 06:46 UTC** fare-map snapshot was matched to the checksum in [GlobeVoy’s earlier overlap study](TORONTO_CACHED_OPPORTUNITY_OVERLAP.md). It was replayed as of capture. The runner explicitly uses flight `partitions` and `dates` only and supplies the same synthetic US$72 base lodging prior to all arms. Restricted Nuitée Price Index and stored lodging data were not used. No matching permitted V44 Ignav export was found in the inspected workspace or Downloads. The handoff path was requested. Hence this tests historical recorded Travelpayouts, with sparse/thin observations in some markets, and leaves the combined real Ignav + fare-map gate open. No provider collection or requests were made.

Use the [offline replay entry point](../../ops/planner-v2/discovery-002-offline.cjs) after fetching the FIX-3 Git object. With no argument it uses fictional Toronto/Montréal fares and city profiles. For authorized historical flight-only replay, pass `--snapshot <path-to-snapshot.json.gz>`. Inputs stay local. The historical test covered Toronto, Vancouver, and London, each with six profiles spanning fixed and flexible dates, low to high budgets, solo/pair, and multiple interests. The promotion cohort for authorized replay is flexible medium/high, including mixed duration, with the fixed/low controls assessed separately. Metrics below sum per-query distinct counts; the same city set in another query is counted again. Prices and sends are model outputs. An exact fare date is still observed opportunity evidence, not live availability.

| Historical metric | Baseline | Refined date guard |
| --- | ---: | ---: |
| All queries | 18 | 18 |
| Candidate sets | 905 | 903 |
| Exact two-city sets | 30 | 30 |
| Exact two-city completions including alternate dates | 195 | 206 |
| City / country occurrences across queries | 463 / 180 | 461 / 180 |
| Flexible medium/high exact two-city sets | 29 | 29 |
| Flexible medium/high exact two-city completions | 194 | 205 |
| Partition read keys | 750 | 750 |
| p95 local elapsed time, one sample | 338.8 ms | 326.4 ms |
| Exact-set target at +10% | 32 required in flexible cohort | 29 observed |

No query truncated. The refined guard made three substitutions on London profiles. The original implementation made two and also produced zero distinct-set lift. Allowing the next lower-ranked date when the fourth is protected recovered additional date combinations, but the retained routes were still existing city sets. Low/fixed profiles retained their baseline results. The real sample p95 remained within the proposed 100 ms incremental limit. Small synthetic timing samples are noisy: two runs of the original algorithm measured roughly +30 ms and +102 ms for the difference of p95s. Report the local figures as exploratory rather than as a deployment performance gate. For any further promotion, use repeated warm and cold runs and the authorized joined dataset.

### Factorial check

The actual [FIX-3 verification module](https://github.com/Wajeeh7565/globevoy/commit/031ff61906c808dc4767e44d792fc8231ca70251) is loaded from the pinned Git object offline. Both algorithms see the same ranked input within each discovery arm. FIX-3 with prefetch disabled is asserted to reproduce the old order. With prefetch on, caps stay at eight planned checks and 20 logical sends per search. These are planned requests only.

| Discovery and verifier | Historical logical sends | Synthetic logical sends | Synthetic multi-city in first two slots |
| --- | ---: | ---: | ---: |
| Baseline, existing verifier | 273 | 188 | 13 |
| Baseline, FIX-3 with prefetch | 275 | 196 | 16 |
| Date guard, existing verifier | 273 | 188 | 13 |
| Date guard, FIX-3 with prefetch | 275 | 196 | 16 |

The synthetic mechanism test increased exact two-city sets from 124 to 130 and had 16 exact-evidence selections among the first two slots with either verifier setting. The historical experiment offers no comparable breadth lift. Source shape and saturation matter. Neither factorial compares conversion or completed live orders.

### Gateway and city decisions

The adaptive gateway policy was kept in the local replay only. Its conservative acceptance check compares every baseline retained exact affordable itinerary key with the proposal and accepts a 0–2-slot replacement only when all are preserved and distinct exact two-city sets increase. It accepted **0 of 12** synthetic profiles. The offline check is an oracle for experimentation and evaluates both existing replay arms. It does not describe a serving policy with additional reads. No gateway PR was opened.

The city PR covers 24 existing places, with 25 sourced facts and 23 planner-eligible pilot cities. The PDX identity join and neutral unknown interests are separate from date selection. Effective stay ranges were identical in all 442 direct foundation joins. Read [the city audit and tests](https://github.com/Wajeeh7565/globevoy/pull/246) independently.

## Acceptance and next configuration

- Date guard: **off**. Keep 24 affordability partitions and four dates. A joined, authorized as-of replay must show at least 10% more distinct exact sets in the frozen flexible cohort, preserve low-budget availability and strict budgets, and stay within unchanged reads, verification caps and the p95 overhead limit. Choose one fixture source per timestamp rather than joining a later Ignav observation into an earlier snapshot.
- Gateway allocation: **off**. Preserve the exact affordable itinerary protection gate, and require a distinct-set gain under the same serving limits before opening a runtime PR.
- City evidence: review and validate independently. It is a rank signal when active V2 reads this catalogue. No numerical city ratings, catalogue expansion or stay changes were made.
- SerpApi: keep inactive. It cannot satisfy the observed-directional gate. Account-specific persistent and ML rights remain unverified.
- Checks: repository validation; 33 targeted tests covering dates, planner integration, calendar, and oracle; and 11 targeted city/integration tests. The two draft PRs target Discovery 002 for a clean review diff. Integrate onto the approved release base separately. No deployment or merge took place.
