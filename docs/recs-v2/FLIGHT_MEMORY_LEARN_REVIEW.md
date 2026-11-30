# Flight price memory: learn-mode safety review and integration notes (Nov 30, 2026)

Branch `flight-calibration` (Claude). Not merged, not deployed; production stays on Lambda version 28. Owner split: Claude owns flight price memory and calibration; Codex owns analytics instrumentation and the verification architecture (including rejection before live hotel pricing).

## What learn mode does
`FARE_MAP_FLIGHT_CALIBRATION=learn`: after each live flight check (including checks that then fail the budget), each leg that came back live is stored as one observation: live party price / the leg's original cached party price. The search never reads the memory in learn mode, so recommendations cannot change. `on` (not to be activated yet) would plan a leg from evidence only when its route or bucket has at least 5 observations; legs without evidence stay exactly as version 28 plans them (the earlier 1.6 prior was removed).

## Review items
| Concern | How it is handled | Evidence |
|---|---|---|
| Single MEM#flight item (400 KB limit) | Replaced: one small item per observation, pk `FLOBS#<YYYY-MM-DD>`, 45-day TTL. No item grows. | test "concurrent searches never lose observations" |
| Concurrent read-modify-write losing observations | Append-only writes, no read before write. | 10 concurrent recorders -> 10 items |
| Write latency | Writes start right after each flight check, in parallel with hotel pricing; the page awaits at most 300 ms at the end (writes already in flight). Learn mode adds no read. | replay: page time median 513 ms vs 513 ms (v28), 40/40 identical pages; test "flush waits at most its limit" |
| Silent storage failures | Per-search counts in `diagnostics.flightMemory` `{observed, written, failed, timedOut}`; one structured log line per search on failure (`component: flight-price-memory, event: write-failed, reason`). Failures never affect the search. | test "failures are counted and logged once" |
| Duplicates from cached fare replies | Item key = hash(route, departure date, adults, children, currency, live price, cached price): the same cached Ignav reply served again overwrites the same item. | test "repeated cached replies count once" |
| Currency, party, date, airport normalization | Both prices are USD party totals of the same leg; only legs live for the same date and position are used; routes are keyed by the planner's fare-map codes (YTO), not the live airport (YYZ); travellers and currency are part of the identity. | tests "denominator", "only live legs for the same date and position" |
| Denominator / feedback loop | Denominator = the original cached fare, before the estimated-date buffer (x1.3 / x1.5) and before any calibration; calibration lives only in the optimizer's safe cost and never changes the planned legs. Estimated-date legs are learned separately. | test "denominator is the original cached fare" |
| Calibration vs validation separation | Analytics split by date: Nov 28 searches (calibration, 48 legs) vs Nov 29 (validation, 21 legs; 5 route-dates recur, the duplicate case above). Ratios learned on Nov 28 only predict the Nov 29 Toronto live outcomes 12 of 14 (current plan 4 of 14). The replay's flight truth uses the validation set only. | docs/recs-v2/PRICE_GAP_INVESTIGATION_NOV30.md |
| Paid requests | None added: observations come from checks the page makes anyway. | replay: Ignav requests 748 vs 748 |

## Storage and permissions
- Writes: `BatchWriteItem` (<= 25 items per call, typically 2-4 per live check); reads in `on` mode only: `Query` of the last 14 day partitions, cached 10 minutes, 1 s limit. The Lambda role is documented with `BatchWriteItem`, `PutItem`, `GetItem` and `Query` on the fare-map table (docs/GV-FAREMAP.md); **verify the live role read-only before deploying** (not checked: AWS session expired). No new permission is needed.
- Volume estimate: ~3 items per live check, ~3 checks per search; ~250 bytes each. At 1,000 searches/day: ~9,000 small writes/day, a few US cents per month on demand; expired by TTL after 45 days.
- Not handled yet (needed before `on`): compaction. `on` reads up to 14 partitions per Lambda copy every 10 minutes; fine at today's volume, but an offline daily aggregate (e.g. by the collector) should replace it at scale.

## Integration with Codex's work (shared file: backend/services/domain/tours/generated-tour.js)
Four touch points, all small; if Codex restructures the verification flow, keep them:
1. `getFareMapGeneratedTour(query, options)` is a thin wrapper: creates the recorder, calls `getFareMapGeneratedTourCore(query, {...options, flightRecorder})`, then `await flightRecorder.flush()` and sets `result.diagnostics.flightMemory`. Codex's changes go into `...Core`.
2. Memory load (only in `on` mode) next to hotel memory and the Price Index: `flightRatios` passed to `optimizer.search`.
3. After each live flight check: `flightRecorder.observe(plannedTour, checkedTour, party)` where `plannedTour` is the candidate before the check and `checkedTour` the tour returned by the Ignav adapter (legs with `liveFareVerified` and `providerDateEvidence.sourceType: 'LIVE'`). Today this sits in `attempt()` right after `applyIgnavLiveFares`. A redesigned verification step should call it once per flight check, before any hotel pricing or budget decision, so failed checks are learned too.
4. Analytics (Codex): `diagnostics.flightMemory` `{observed, written, failed, timedOut}` per search is the field to record; observation items are in the fare-map table under `FLOBS#<day>` for offline analysis.

No other shared-file changes on this branch. The optimizer change is confined to the safe cost in `completeRoute` (on mode only).

## Verdict
Learn mode is safe to deploy from the engine's side: it cannot change recommendations, adds no paid requests, adds no reads and at most a bounded 300 ms wait (measured: none), loses no observations under concurrency, deduplicates cached replies and reports failures. Two checks remain before deploying: confirm the Lambda role's `BatchWriteItem` permission on the fare-map table (read-only IAM check), and agree the integration points above with Codex's branch so a later merge keeps the `observe` call in the verification step.
