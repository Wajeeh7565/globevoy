# GV-V2-FLIGHT-INTELLIGENCE-004

The schedule-backed planner runs from the offline tools under `ops/planner-v2/flight-intelligence`. This branch is for review of the prototype. It installs no route, data collector, provider configuration or serving feature.

## Evidence intake

Use Node.js 22 or later and an authorized local copy of the pinned fare handoff. The built-in winter data can check the admission gate.

```text
node ops/planner-v2/flight-intelligence/matched-pilot.cjs --quality --winter <local-fare-handoff>
node ops/planner-v2/flight-intelligence/matched-pilot.cjs --quality <normalized-evidence.json> <local-fare-handoff>
```

The normalized input uses the existing matched-pilot contract, with `authorizedOffline`, `asOf`, a dated `schedule`, `fares`, `fx` and a `hotelPrior`. `seasons` defaults to `["winter"]` and can also include `"summer"` when applicable. The requested windows must be within the schedule sample. Every compared arm uses the same sample, price cohort, FIX-4 guard, 24 affordability slots, four-date limit, and eight planned checks and twenty planned sends. The admission check reports when no new matched direction/date cells exist. The result needs at least one complete new matched candidate from a scenario with all four completed arms. Each scenario remains conditional on sample coverage.

Normalize date-pass amounts to the established one-adult, one-way all-in USD basis. Preserve direction, local departure date, observation and, if known, expiry, actual stops and scope. The cohort accepts observations within three days of the common cutoff. The prototype accepts the month-matrix and date-pass source labels from PR #257, records date-pass provenance on main and applies the same Travelpayouts calibration. Date estimates and mirrored prices are ineligible for the benchmark. A city-level row may express a market prior when authorized. It cannot prove that a specific flight or combination was sold.

A protected one-stop product requires a compatible airport-pair fare, a reference to its exact operating segments, terminals, a same-ticket indicator, and a sourced applicable minimum connection time. Times must match the graph's UTC instants. A generic market calendar price cannot stand in for that record. The current screening window is 120–240 minutes for one adult, 150–240 for a larger adult party. Its ceiling uses the existing flight-quality rule. A documented nonstop prior takes precedence in a direction/date cell when both products are supplied. This keeps the current one-price-per-cell solver contract. The prototype accepts overlapping schedule evidence only. An upgrade still needs offer-level repricing and a full feasibility check.

## Evaluation contract

Alongside set counts, report exact candidate dimensions and compare top results with the price-first candidate for the same destination set. Include requested interest coverage and the number of relevant stops, elapsed minutes and each wait, usable hours under FIX-4, destination count, 80th-percentile modeled cost and headroom. For seasonal flexibility record returned dates by season for each destination set. Unobserved cells are unknown. Prices come from the replay, with protected budget and disclosed hotel priors.

Each recommendation has a stable identity including operating segments and lodging dates. Supply blinded 0–3 relevance grades under `gradesByScenario[scenarioId][candidateId]` for the union of the four displayed top lists to compute pooled NDCG at 3. Use 0 for unsuitable, 1 for weak fit, 2 for good fit and 3 for best fit. Assign grades independently of the arm using the user's interests, practical time and budget. Until the pool has complete grades and enough ranked items, the metric is null. Review top lists and destination-aligned deltas even when the destination set counts tie.

The candidate dimensions support Maximum Savings, Balanced Experience, Comfort Upgrade and Maximum Adventure. Hotel upgrades substitute one stay prior and rerun the same V2 cost quantile. Faster flight leads retain their timing and require a new quoted price. The four customer-facing options are outside this work.

## Scope of review

The baseline is merged FIX-4. Review the schedule-specific arguments and guarded branches in the shared planner, the overlap and protected-product matching, and the scorecard independently. The V48 flight-quality correction at `9acb40c` adds a V2-only default for the existing layover rule, keeps candidates during live-cache selection and emits chosen, cheapest, nonstop and short acceptable summaries. The offline adapter passes explicit settings to the same rule and continues using overlap and protection evidence. Compare V48 alternatives to the chosen offer’s actual duration and price before presenting an upgrade. The rule’s short-list label alone cannot establish a time saving.
