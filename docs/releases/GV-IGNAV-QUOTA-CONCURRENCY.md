# GV-IGNAV-QUOTA-CONCURRENCY: quota incident of 3 December 2026 and hotfix

## Incident

| Time (UTC, 3 Dec 2026) | Event |
|---|---|
| ~08:10 | Ignav spending cap switched on in production (`IGNAV_QUOTA_ENABLED=on`, 10,000 a month, 670 a day). Ledger stack `globevoy-ignav-control`, quota policy attached to the Lambda role |
| 08:33:33 | Search `s_ef2af9c58ca059f167e9c710` (Toronto, C$2,500, signed in): 0 trips, "We could not confirm live prices just now" |
| 08:33:59 | Search `s_17b903ec94caf59498761948`: same |
| ~08:48 | `IGNAV_QUOTA_ENABLED=off` (revision-guarded; code unchanged, V39 `SeZmdd…`) |
| 08:49–08:50 | Next three searches: normal (14, 8 and 7 Ignav requests; Nuitée reached; no quota outcome) |

**Impact:** the two searches above, both of them from the owner's account. No other searches ran while the cap was on.

**Root cause.** Every reservation is a DynamoDB transaction on the same two counter rows (daily and billing). A search starts about six Ignav fare requests at once, and DynamoDB cancels overlapping transactions on the same row with `TransactionConflict`. `reserve()` did not retry that cancellation and mapped it to `ignav-quota-unavailable`, so it failed closed: 9 of 14 and 9 of 13 reservations were blocked.

Each trip then had one live flight leg out of two or three and was rejected (`fare-map-flights-not-all-live`). No trip reached the hotel stage, so Nuitée made 0 requests.

**Evidence**
- **Logs:** CloudWatch logged `ignav-usage blocked … ignav-quota-unavailable` for Lambda requests `93cf06c3` and `e89b28ba`.
- **DynamoDB metrics:** `TransactionConflict` = 24 in each of the minutes 08:33 and 08:34 UTC, and 0 at every other time. There were no throttles, no system errors and no permission errors.
- **Counters:** daily and billing both read 10, that is 1 operator test plus the 9 Ignav requests actually sent. So the permissions, the configuration and the fingerprint worked in the Lambda.

**Why the checks missed it.** The pre-activation check made one reservation at a time. The existing offline test's fake store answered each transaction instantly, so "concurrent" reservations never overlapped.

## Fix (`backend/services/providers/flights/ignav/ignav-quota.js`)

1. **One at a time:** reservations for one account run one at a time inside a Lambda instance, so a search never conflicts with itself. Waiting in that queue is bounded (2.5 s) and then fails closed.
2. **Retry conflicts only:** a cancellation caused only by `TransactionConflict` (another instance) is retried up to 4 times. The pause is short and jittered (10, 20, 40, 80 ms plus up to 20 ms). A cancelled transaction never commits, so each retry uses a new token.
3. **Deadline:** both respect the search's verification deadline. A reservation still queued when the deadline passes is dropped with `verification-deadline`: nothing is reserved and no request is sent. No conflict retry starts with less than 1.5 s left.
4. **Unchanged:** stop row, fingerprint and exhaustion checks are never retried and keep their reasons. The ambiguous-timeout retry with the same token is as before. Settings, keys and the fingerprint are the same, so the existing stop row stays valid.

**Tests:** `tests/backend/ignav-quota-concurrency.test.cjs` uses a store that holds rows for the length of each transaction and cancels overlaps, as DynamoDB does.
- **Cases:** incident replay (6 at once), 14 in two waves, cross-instance conflicts retried, persistent conflicts failing closed, conditional failures not retried, the daily cap exact under concurrency, queued reservations dropped at the verification deadline, no retry with too little time left, and two ambiguous-commit cases counted once.
- **Against the unfixed code:** 6 of the first 7 tests fail.

## Validation against real DynamoDB (3 December 2026)

**Setup**
- **Table:** a temporary table with the ledger's schema (`gv-quota-hotfix-test-…`), deleted afterwards. Not the production table.
- **Clients:** independent Node processes, each with its own DynamoDB client and its own queue, as separate Lambda instances would be. They all start at the same instant.
- **Calls:** no Ignav request.
- **Harness:** `ops/ignav/quota-concurrency/run.cjs`.

**Results** (latency measured from an operator machine about 27 ms from us-east-2; a single warm reservation takes about 75 ms from there)

| Run | Clients × reservations | Daily cap | Allowed | Blocked | Counters (daily / billing) | Conflict retries | Latency p50 / p95 / max |
|---|---|---|---|---|---|---|---|
| Old code (incident) | 6 × 12 | 670 | **1** | 71 unavailable | 1 / 1 | — | 288 / 508 / 524 ms |
| Fixed | 6 × 12 | 670 | **72** | 0 | 72 / 72 | 30 | 817 / 1,317 / 1,447 ms |
| Fixed: one search | 1 × 6 | 670 | 6 | 0 | 6 / 6 | 0 | 400 / 543 / 543 ms |
| Fixed: two searches | 2 × 6 | 670 | 12 | 0 | 12 / 12 | 0 | 537 / 650 / 650 ms |
| Fixed: three searches | 3 × 8 | 670 | 24 | 0 | 24 / 24 | 5 | 745 / 947 / 966 ms |
| Fixed: near the cap | 6 × 12 | 50 | 50 | 21 exhausted, 1 unavailable | 50 / 50 | 36 | 1,042 / 1,482 / 1,580 ms |
| Fixed: exactly at the cap | 2 × 6 | 12 | 12 | 0 | 12 / 12 | 1 | 537 / 706 / 706 ms |
| Fixed: one over the cap | 2 × 6 | 11 | 11 | 1 exhausted | 11 / 11 | 1 | 486 / 604 / 604 ms |

**Counter accuracy**
- The counters always equal the number of reservations allowed: no over-count and no over-spend.
- The cap is never exceeded.
- One reservation in the extreme 72-at-once run near the cap ran out of retries and failed closed.

**Latency.** The queue adds about one reservation time per reservation ahead of it.
- **From this machine:** about 75 ms each.
- **Inside AWS:** the network round trip is about 1 ms, so a reservation should take tens of milliseconds and the queue should add tens of milliseconds per search. This is an estimate, not yet measured from the Lambda.
- **In context:** an Ignav fare takes 3–10 s.

**Ambiguous transactions** (real DynamoDB, 5 reservations each). In every case the counter is 5, so a reservation is never counted twice.

| Case | Allowed | Counter |
|---|---|---|
| Committed, acknowledgement lost; same-token retry | 5 | 5 |
| Timed out while still in flight; same-token retry races it | 2 (3 failed closed; reason not captured, most likely `TransactionInProgressException`) | 5 |
| Never reached the table; same-token retry | 5 | 5 |

In the in-flight case a unit may be counted without a request being sent. That is the conservative direction.

## Re-enabling the cap (needs owner approval)

1. Deploy this fix (backend only).
2. Before switching on, run `ops/ignav/quota-concurrency/run.cjs` against the production table with a **dedicated test account** (for example `globevoy-ignav-check`), 2 × 6 reservations. Expect 12 allowed and its counters at 12. This leaves the production account's counters untouched.
3. Set `IGNAV_QUOTA_ENABLED=on` (revision-guarded). The other quota settings are still in place.
4. Watch the first searches: no `ignav-quota-unavailable`; Ignav requests per search as before; counters rising by the requests sent.

**Rollback:** `IGNAV_QUOTA_ENABLED=off`.
