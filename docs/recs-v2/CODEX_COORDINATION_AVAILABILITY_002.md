# GV-AVAILABILITY-002: coordination note for Codex

Branch `gv-availability-002` (from `main` `ff51223`, V32). This is backend only. No frontend, analytics or Shuffle file changes.

## What changes (switch `FARE_MAP_AVAILABILITY_FIRST=on`; needs `FARE_MAP_FALLBACK_TIERS=on`; off by default)

| Area | File | Change |
|---|---|---|
| Shared rule | `backend/services/domain/live-fares/verification-session.js` | Adds `availabilityFirstOn`, `rescueFactors`, `projectedLive`, `projectedUse` and `rescueConfidence`. Projected live price = planned flights × 1.5 + planned hotels × 1.1 (`FARE_MAP_RESCUE_FLIGHT_FACTOR` / `_HOTEL_FACTOR`). These factors are calibrated on 130 production checks (live/planned flights median 1.55). They only order checks; the exact 90% gate on live prices still decides. |
| Optimizer | `backend/services/domain/fare-map/fare-map-optimizer.js` | `output.rescueBackups`: up to 6 trips from every complete trip found (any tier, shape or length, cheapest variants included) that project to fit. They are ranked by confidence, never by budget use. `diagnostics.availability` gives counts by tier. |
| Scheduler | `backend/services/domain/tours/generated-tour.js` | The queue puts trips that realistically fit first, then applies tier order. The guest first round reserves slot 2 for the most confident trip. Refill: a check that fails while others run starts the next confident trip, if the late-start guard, sends left after in-flight checks, and the 8-check limit allow. The 20-request cap and 15 s deadline are unchanged. |
| Recovery | `generated-tour.js` `noTripMessage` | If nothing verified and some trip was priced live in full but came in over the gate, `noTrip` names it, with its live total, the amount over, and a suggested budget (`liveOverBudget`). Otherwise it says "search again or try another month". The existing `noTrip` rendering in `results.js` shows this, so no frontend change is needed. |

## Touch points with Codex's work

- `poolFailedRoutes`, `failedRoutes`, `shuffle=1`/`parentSid`, the cache and analytics are untouched.
- Refilled checks go through the same `shareVerification`, so failed-route scopes and analytics attempts are recorded as before.
- `noTrip.liveOverBudget` is a new optional field. The analytics exporter can ignore it. If you want it in browser outcomes, it is safe to log (destination names, a total and currency; no identifiers).
- Request: please review the refill accounting in `generated-tour.js`. It subtracts each in-flight check's full sends from the sends left. Also check whether your Shuffle "kept previous" path needs anything for the new `noTrip` messages.

## Evidence used

- Production analytics exports (`results (4).csv`, `results (5).csv`), plus `gv-verification-invocation` logs from Nov 29–30: 46 searches, 130 live checks.
- Pass rate by planned share of the protected limit: under 70%, 86–93%; 70–89%, 30–39%; 90% and above, 23%.
- 24% of checks fail the final business/date guard in about 50 ms, with no request.
- Nuitée latency: median 5.6 s, p90 9.8 s. A Toronto guest gets one round inside 15 s.
