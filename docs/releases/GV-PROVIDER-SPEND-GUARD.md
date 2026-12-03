# GV-PROVIDER-SPEND-GUARD: shared spending protection for Ignav and SerpApi

**Status:** offline only, not deployed. Nothing changes in production until this branch is merged and deployed, and every new control stays off until its settings are set.

## What changed
- `backend/services/providers/shared/provider-quota.js` is the validated Ignav quota (including the 3 December concurrency hotfix), with every provider-specific value moved into a spec.
- `flights/ignav/ignav-quota.js` is now the Ignav spec. Its settings, row keys, reasons, exports and **configuration fingerprint are unchanged**. The test pins the production fingerprint `b6a56fc7…`, so the existing stop row stays valid.
- `flights/serpapi/serpapi-quota.js` is the SerpApi spec:
  - settings `SERPAPI_QUOTA_*`, table `SERPAPI_CONTROL_TABLE` (it can be the Ignav control table);
  - rows `SERPAPI#<account>` and `SERPAPISTOP#<account>`;
  - endpoints `explore` and `deals`, 1 unit each by default;
  - purposes `discovery`, `surprise` and `prefetch`.

## Controls (per provider)
| Control | Setting | Default | In fingerprint |
|---|---|---|---|
| Billing period (monthly or N days) | `<P>BILLING`, `<P>PERIOD`, `<P>PERIOD_START` | required when enabled | yes |
| Daily | `<P>DAILY` | required when enabled | yes |
| Hourly (new) | `<P>HOURLY` | off | only when set |
| Per purpose | `<P>PURPOSE_CAPS="surprise:200,prefetch:300"` | off | no (as before) |
| Cost units per endpoint | `<P>FARE_UNITS`/`LINK_UNITS` (Ignav), `<P>EXPLORE_UNITS`/`DEALS_UNITS` (SerpApi) | required when enabled | yes |
| Per search (new) | in code: `createSearchSpend({ ignav: N, serpapi: N })` passed as `options.searchSpend` | off | n/a |
| Emergency kill switch (new) | `<P>KILL=on` | off | no |
| Stop row (existing) | `<P>STOP#<account>` row, `enabled` + fingerprint | — | — |

`<P>` is `IGNAV_QUOTA_` or `SERPAPI_QUOTA_`.

- **Kill switch:** refuses every request for that provider immediately, with no DynamoDB call, and works even when the ledger is disabled. Use it when the stop row cannot be reached.
- **Per-search cap:** checked before the ledger. A reservation the ledger refuses gives its allowance back.

## Concurrency, deadline and idempotency
These are the same as GV-IGNAV-QUOTA-CONCURRENCY, now applied to every provider:
- Reservations run one at a time per account and instance. Each provider has its own queue.
- Conflict-only retries are limited to 4, with jitter and a new token each time.
- An ambiguous commit is retried with the same token, so it is counted once.
- Queued work is dropped at the verification deadline, and no retry starts with less than 1.5 s remaining.
- A late acknowledgement that crosses a daily, billing or hourly boundary is refused (`window-changed`).

## Monitoring and attribution
- `options.spendLedger = createSpendLedger()` records one row per decision: provider, endpoint, purpose, units, ok, reason, estimated cost and audience.
- `summary()` gives the totals per provider and purpose, and the refusals by reason.
- Cost per unit comes from `<P>UNIT_MICRO_USD`. The defaults are Ignav 2,000 µUSD and SerpApi 15,000 µUSD. These are estimates for attribution, not billing figures.
- Quota warnings at `<P>WARN_PERCENT` are logged through each provider's usage log (`IGNAV_USAGE_LOG`, `SERPAPI_USAGE_LOG`), operational fields only.

## Refusal reasons
- `<provider>-quota-unconfigured`
- `-exhausted` (with `window`: daily, billing or hourly)
- `-purpose-exhausted`
- `-stopped`
- `-unavailable`
- `-window-changed`
- `-killed`
- `-search-cap`
- `verification-deadline`

## Activation (each step needs owner approval)
1. **SerpApi permissions:** deploy `ops/serpapi/quota-policy-template.yml` with the control table ARN and attach the policy to the Lambda role.
2. **Stop row:** write `SERPAPISTOP#<account>` with `enabled=true` and the fingerprint printed by `serpapi._internal.config(env).fingerprint`.
3. **Settings:** set `SERPAPI_QUOTA_*` with `SERPAPI_QUOTA_ENABLED=on`, before any SerpApi feature flag is switched on.
4. **Concurrency check:** run `ops/ignav/quota-concurrency/run.cjs` with `serpapi-quota.js` against a dedicated test account first. This works because the harness takes the module path.

**Ignav hourly cap:** adding one changes the Ignav fingerprint, so its stop row must be rewritten at the same time.

## Tests
- `tests/backend/provider-spend-guard.test.cjs` (12):
  - the fingerprint is pinned;
  - malformed settings fail closed;
  - the disabled path is unchanged;
  - kill switch;
  - SerpApi concurrency and row isolation from Ignav;
  - exact daily cap;
  - hourly window and boundary;
  - purpose caps;
  - per-search caps and their release;
  - attribution;
  - conflict retries and ambiguous commits.
- **Existing tests:** `ignav-cost-controls` and `ignav-quota-concurrency` (19) pass unchanged.
