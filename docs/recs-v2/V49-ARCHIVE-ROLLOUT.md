# V49 balanced archive rollout

The switches are backend environment controls. Both use an explicit `on` value and default to off. The verified team token is resolved on the server by the existing V2 team-access path.

| Control | Authorized path | Result |
|---|---|---|
| Both off | Existing V48 modes | The normal V48 plan runs once. |
| `PLANNER_V2_BALANCED_ARCHIVE_SHADOW=on` | Verified team in V2 shadow or on | Run a paired archive trial over the same loaded book. The incumbent plan serves. |
| `PLANNER_V2_BALANCED_ARCHIVE_TEAM=on` | Verified team in V2 on | Use a passing archive plan. Otherwise serve the incumbent plan. |

The trial uses the same affordability book and date caps, a separate FIX-4 guard cache, and the existing verifier planner. The automatic fallback stays available. The trial stops after the available headroom up to 650 ms. A truncated run, price-floor loss, loss of an incumbent shape, higher price floor within a shape, higher modeled sends or an exception keeps the V48 plan. The deadline is cooperative, so measure wall-time overage even for abandoned trials. The experimental selection algorithm has no serving switch or import in this release change.

## Controlled validation

1. Run the internal replay with a permitted immutable fare cohort. Compare the off, shadow and team paths from one code version. Collect status, planner wall time, peak RSS, retained heap, partition reads, shapes, global and per-shape price floors, planned checks and sends. Include low budgets, expensive dense windows, fixed dates, one and two adults, and insufficient coverage.
2. With release approval, use a separate team-only instance or traffic lane. Keep the production verification cap and existing FIX-4 and date-pass settings fixed. Start with shadow on and team activation off. Pair each baseline with its trial from the same book and collect aggregate diagnostics without customer, session or raw fare identifiers. Check mode/role combinations with authorized team and guest in that lane.
3. Review at least 100 paired searches with at least 20 crowded cases. Compare p50/p95/p99 and CPU saturation under an expected concurrent request profile. Proposed performance gates are p95 additional planner wall time at most 100 ms in the approved lane, p95 peak RSS growth at most 10%, no sustained heap growth, and no tail over the existing hard serving budget. Require no price-floor loss, shape loss or added sends in accepted pairs. Count truncations and skipped trials in the denominator and review earned coverage gains against the added work before activation.
4. If shadow passes review, explicitly approve a bounded team activation window. Enable the team switch for authenticated team users only. Track V48 fallback by reason, verification failures, completion, actual provider requests and time to a usable itinerary. No wider rollout follows from this plan.
5. Roll back by switching `PLANNER_V2_BALANCED_ARCHIVE_TEAM` off. Switch shadow off as well for a load, timeout or memory incident. Confirm incumbent output and verify guest requests have no archive diagnostics. The date-pass flag remains independently controlled.

Run `node ops/planner-v2/archive-load-replay.cjs <authorized gzip snapshot>` for local measurements. The fixture stays outside Git.
