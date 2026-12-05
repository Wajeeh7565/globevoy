# V51 archive acceptance and operating plan

V51 still traverses the price search once. Within each arrival expansion it sends only the highest-utility completed label, breaking utility ties on modeled cost, to the ordered-route index. The incumbent archive still sees every complete label. Route storage keeps the V50 bounds. The treatment reuses the same per-request feasibility cache and leaves incumbent diagnostics intact. Bounded zone formatter reuse retains exact date-based offsets.

Node 24.22.3, two concurrent isolated worker processes, eight replicates of six Toronto workloads, and the authorized November fixture produced 48 pairs per mode. The fixture filters immutable rows once per partition after first read. Each sample is an isolated process with a warm-up. Paired p95 wall overhead was **+78.4 ms shadow** and **+72.2 ms team**. Per-thread CPU p95 overhead was **+78 ms** in each mode. Peak paired RSS grew at most **1.03%**. All 96 treatment trials passed, and all 48 shadow plans matched the incumbent. The difficult January search kept V50's **33, 93 and 86** ordered one-, two- and three-city routes and reduced the planned requests from **20 to 18**. Timeouts, prices and send envelopes were checked with existing thresholds.

```powershell
$env:V50_WORKERS = '2'
$env:V50_REPETITIONS = '8'
node ops/planner-v2/archive-load-replay.cjs <local-authorized-snapshot.gz>
```

The largest residual sampling categories are search expansion and leg feasibility. The warmed fixture measures local planner CPU and avoids injecting repeated snapshot-filter overhead into the request model. AWS fetch latency, runtime contention and live sends still require an owner-approved controlled trial.

Keep both archive controls off outside that trial. Start with an external shadow replay. Compare the same code build, evidence, cohort, users, windows and provider envelope. If all local and environment-specific checks pass, an owner may authorize only `PLANNER_V2_BALANCED_ARCHIVE_TEAM=on` for verified team scope. Watch paired planner latency, peak RSS, completion, useful shapes, global and shape-specific protected floors, provider sends and guest equivalence.

End the trial on a failed gate. Set `PLANNER_V2_BALANCED_ARCHIVE_TEAM=off` and `PLANNER_V2_BALANCED_ARCHIVE_SHADOW=off` for immediate incumbent behavior. Keep admission, itinerary scoring and verification-selection experiments independent.
