# GV-REC-V2 hands-on fix 1 (3 December 2026)

Fixes for what the first hands-on session found with `PLANNER_V2_TEAM_MODE=on` for the owner's account (V42, 13:42–13:46 UTC; the records are in `GV-REC-V2-TEAM-TESTING.md`). No V2 trip reached the results page in that session.

This branch changes code only. Deploying it (a new Lambda version) and setting `PLANNER_V2_FLIGHT_CALIBRATION` each need the owner's approval.

## What was found, and what changes

| Finding | Change | Files |
|---|---|---|
| A search where V2 ranked trips but none was served could not be explained from the logs. | The `planner-v2` log line now says what was served (`served`, `fallbackReason`) and, in on mode, `mapping`: trips in the verification order, tours built, dropped trips counted by reason, and up to three over-budget examples (route, V2 planning price, rebuilt tour total, flights, hotels, usable budget). | `v2-optimizer.js` (`decide`) |
| The low-budget search ended `infeasible` with no budget guidance. Two causes: the guidance run came after the optional alternatives and could miss the deadline, and 3× a very low budget still found nothing. | Guidance runs right after the near-budget retry, at 3× the budget and at least US$1,500 (the current engine's rule). When neither engine has a trip and the current engine gave no figure, the estimate fills the page's existing "trips start at about ..." message. Nothing is offered from it. | `fallback-explorer.js`, `v2-optimizer.js` (`withGuidance`) |
| Live flights were 1.3–2.1× the planned flight cost (median about 1.75×, 9 checks), in line with GV-FLIGHT-MEM-002's 1.89× over 84 route-dates. Planning on the raw cached fare picks trips that then fail the live check. | Optional setting `PLANNER_V2_FLIGHT_CALIBRATION="source:ratio[:sd],..."`. Unset means no change. Restricted sources are refused. Flights only; no ML. | `flight-calibration.js` (new), `v2-optimizer.js` |
| 7 of 12 hotel requests were cancelled: hotel quotes take about 9–10 s and multi-stay trips ran out of the 15 s check. | The verification order multiplies by 0.5 for each stay beyond the first, so one-stay trips are checked first when otherwise similar. No trip is removed. | `verification-planner.js` |
| Saved results could hide V2: the results page reuses a saved result for the same search for 10 minutes (15 with a verified quote) and sends that search's failed routes, all keyed only by the search and sign-in state. A V2 test search could show a saved current-engine result, or skip routes the current engine had failed. | A browser opted in with `?gvteam=v2` keeps its saved results, shown routes and failed routes under separate keys. Without the opt-in every key is unchanged. Needs a frontend release. | `frontend/scripts/trip-search.js` |
| The logs showed which engine supplied the candidates, not which engine supplied the trips finally shown. | Pool pages add `diagnostics.displayedTrips` (route, role, engine, live total) and an `engine` on each `poolCandidates` row. A team V2 search also logs `component: planner-v2-shown`: the shown trips' engines, each checked candidate's engine and outcome, verification, Ignav calls and usage, and verification latency (routes and engines only). | `generated-tour.js` |
| Four concurrent Ignav quota refusals (`ignav-quota-unavailable`, within 70 ms) had no recorded cause. | The refusal carries `detail`, the error's kind in kebab case (for example `transaction-canceled-exception`), never its message. It reaches the Ignav usage log. | `provider-quota.js`, `ignav.js`, `ignav-usage.js` |

## Not yet confirmed
- **Why V2 trips were dropped.** The likely causes are that rebuilding a trip as a tour (current hotel and flight estimates) puts it over the protected budget, or that the current engine marked the search unsupported. The new `mapping` and `fallbackReason` fields will show which on the next search. The local reproduction against the production fare map was not run (read-only DynamoDB access from this machine was not permitted in the session).
- **The quota refusal's cause.** The next refusal will be logged with its kind.
- **The calibration ratio.** 1.89 comes from 84 route-dates in late November and 9 hands-on checks. It is a starting value for the team test, not a fitted model.

## Tests
- New: `tests/backend/planner-v2-hands-on-fixes.test.cjs` (9 tests), registered in `scripts/run-tests.mjs`.
- Updated: `tests/backend/ignav-quota-concurrency.test.cjs` now expects the refusal's `detail` as well as its reason.
- Added: one test each in `tests/frontend/trip-search.test.cjs` (opt-in keeps saved results apart) and `tests/backend/recommendation-pool.test.cjs` (engine attribution and the `planner-v2-shown` line).

## Rollout (each step needs the owner's approval)
1. Merge, then publish the frontend (Amplify) and a new `globevoy-recommendations` version from `main` and point the alias at it. V42 is the rollback.
2. Optional: set `PLANNER_V2_FLIGHT_CALIBRATION=travelpayouts-cached:1.89:0.35`. Removing the setting switches it off. `FARE_MAP_FLIGHT_CALIBRATION` (the current engine's flight memory) is a separate decision.
3. Repeat two or three of the hands-on searches with the owner's account, then read the `planner-v2` lines for `served`, `fallbackReason`, `mapping`, `guidance` and `calibration`.
