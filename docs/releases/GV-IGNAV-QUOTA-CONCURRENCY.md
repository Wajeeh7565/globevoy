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
3. **Unchanged:** stop row, fingerprint and exhaustion checks are never retried and keep their reasons. The ambiguous-timeout retry with the same token is as before. Settings, keys and the fingerprint are the same, so the existing stop row stays valid.

**Tests:** `tests/backend/ignav-quota-concurrency.test.cjs` uses a store that holds rows for the length of each transaction and cancels overlaps, as DynamoDB does.
- **Cases:** incident replay (6 at once), 14 in two waves, cross-instance conflicts retried, persistent conflicts failing closed, conditional failures not retried, and the daily cap exact under concurrency.
- **Against the unfixed code:** 6 of the 7 tests fail.

## Re-enabling the cap (needs owner approval)

1. Deploy this fix (backend only).
2. Before switching on, run the reservation check against the real table with **concurrent** reservations, for example 12 at once, and expect all 12 to be allowed with counters up by 12 and `TransactionConflict` retries succeeding.
3. Set `IGNAV_QUOTA_ENABLED=on` (revision-guarded). The other quota settings are still in place.
4. Watch the first searches: no `ignav-quota-unavailable`; Ignav requests per search as before; counters rising by the requests sent.

**Rollback:** `IGNAV_QUOTA_ENABLED=off`.
