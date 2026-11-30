# V30 Shuffle and analytics handoff

## Integrated release

This branch covers browser history, previous-result display, quote status, request lineage and analytics. GV-AVAILABILITY-001 owns domestic and single-city fallback selection and verification scheduling. In `generated-tour.js`, preserve the failed-route filter at queue construction and the scoped history returned in the pool envelope. The patch leaves the candidate order, 90% budget gate, private-room and date checks, send cap and deadline in the existing verifier.

The updated results HTML changes the asset versions together. Release the backend first so it can accept the optional lineage parameters and browser outcome event. The current frontend tolerates extra response fields. Release the three versioned frontend assets with the results HTML so a browser running an older cached script cannot silently drop `failedRoutes`. Roll back the affected frontend assets and HTML as a unit if needed. The new DynamoDB attributes are additive and require no table, index, IAM or TTL changes.

An empty or failed Shuffle keeps the last successful card for the same search and party. That card retains live price labels only with valid, unexpired signed evidence. The browser sends its empty or failed outcome separately. Successful results are the only entries written to the positive results cache. Explicit retries bypass that cache. A bounded, tab-local analytics outbox retries unacknowledged outcome events on reconnect or page navigation. If the browser never reconnects in that tab, it cannot upload its outcome. A hard termination before the backend wrapper returns can still require CloudWatch for server diagnosis.

## Export

```powershell
python -B ops/analytics/export-searches.py --profile default --from 2026-11-30T12:00:00-05:00 --to 2026-11-30T13:00:00-05:00 --limit 50 --format csv --out searches.csv
python -B ops/analytics/export-searches.py --profile default --cursor '<nextCursor>' --limit 50 --format csv --out searches-page-2.csv
```

The exporter reads every DynamoDB service page and sorts newest first by creation timestamp and search ID. It uses an inclusive lower bound, exclusive upper bound, and a stable continuation key. Date-only inputs use UTC. JSON includes `nextCursor`; CSV prints it to stderr. Global chronological export on the current table uses a Scan, so tighter dates narrow the results but do not reduce the underlying table reads. Pagination does not provide snapshot isolation from later edits or deletes.

Look up the original row with `parentSearchId`. `serverOutcomes` reports the generated-tour response status and count. HTTP 200 empty, HTTP errors, and verification-deadline empties can be distinguished. `browserOutcome` reports what the browser observed, including timeout, cache hit, and retaining a previous card. Browser-only records do not increment verified recommendation counts. Both timestamps and links are exportable without storing raw page identifiers or exact budgets.
