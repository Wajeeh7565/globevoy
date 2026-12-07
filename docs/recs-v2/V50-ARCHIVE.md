# V50 balanced archive

V50 keeps the V49 controls and incumbent verification planner. The planner observes complete route labels already visited by the incumbent search. It retains a bounded number per trip shape and materializes only the strongest label per ordered route. The resulting candidates pass the shared stay, travel and protected-budget checks before joining the incumbent candidates in the 400-trip archive. The comparator rejects a loss of an incumbent shape or of the global or per-shape modeled price floor, an increased planned send count, a truncated search or insufficient deadline headroom.

The incumbent search, dominance checks, automatic fallbacks, 24-slot affordability allocation and four-date cap for broad windows continue to govern the search. The archive changes which alternatives survive within that search. A higher number of ordered routes measures offline candidate coverage.

## Reproduction and approval

Use Node 24 and the authorized November 29 snapshot. The input stays local. Replays use isolated warmed processes, the same cutoff and six workloads. Each condition runs three times per workload at two-worker contention.

```powershell
$env:V50_WORKERS = '2'
$env:V50_REPETITIONS = '3'
node ops/planner-v2/archive-load-replay.cjs <local-snapshot.gz>
```

Across two runs, paired p95 wall overhead was 89.78 and 68.85 ms in team mode and 127.58 and 76.57 ms in shadow mode. The maximum paired RSS increases were 1.29% and 1.47% in team mode and 1.27% and 1.32% in shadow mode. Both treatments passed archive safeguards for all 18 trials per run. The same planned trips were returned in all shadow trials. The representative crowded January case moved from 42 to 93 distinct ordered two-city routes and from 20 to 18 planned sends. This is local two-worker evidence. Customer-path shadow missed the 100 ms limit in one replay.

Keep both settings unset or `off`. Compare shadow outputs in replay workers outside customer traffic. Team checks require owner approval, an isolated server-verified team scope and identical control and treatment inputs. Use a dedicated comparison with production-equivalent build and concurrency before considering activation. Controls remain separate from the offline verification experiment.

For an approved, isolated test, enable only `PLANNER_V2_BALANCED_ARCHIVE_TEAM=on`. Check peak RSS, planner p95, source reads, deadline completion, both prices floors and planned/actual sends against the control. End the test and set both flags to `off` if paired p95 exceeds 100 ms, peak RSS grows over 10%, the incumbent affordability floor or useful trip shape is lost, sends increase, or non-team output changes. The fallback is V48-style planning with the current main baseline and incumbent verifier.
