# Trip bank: operator tools

Prototype for GV-REC-BREAKTHROUGH-010. Report: `docs/recs-v2/GV_REC_BREAKTHROUGH_010.md`. Nothing here is scheduled or used by the website.

| File | What it does |
|---|---|
| `build.cjs` | Checks multi-city trips beforehand and writes the ones that pass. Without `--run` it only prints its plan |
| `checks.cjs` | The two supplier questions the builder asks, through the website's own adapters: one request each, no retry |
| `ticket-shape-test.cjs` | Compares one multi-city ticket with the separate one-way tickets for 24 trips. Without `--run` it only prints its plan |

Both paid runs need the owner's approval each time.

- **Trip bank:** at most 400 flight requests (US$0.80) and 600 hotel requests.
- **Ticket shape:** 96 flight requests (US$0.19).

**Where the keys are.** `build.cjs --run` never sees a key. It calls one published version of the staging function
(`ops/live/paired-staging/handler.cjs`, mode `check`), which reads the key itself and stops answering at its end time. The package must also
contain `ops/trip-bank/checks.cjs`. Mode `check-dry` answers with made-up replies and closes the network, so use it first.

`ticket-shape-test.cjs --run` reads `IGNAV_API_KEY` from the environment.
