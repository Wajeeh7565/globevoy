# GlobeVoy public V2 release candidate

The accepted baseline is `13627ff4bf84118f2e2e9ddc5538627a05892cfd`. PR #311 remains frozen at `0fc5b0c3216ecd7a911ec588e5322c5156dc31ad`. This branch is for independent acceptance. A PR or source merge does not authorize AWS changes or deployment.

## Serving and safeguards

- `PUBLIC_V2_SERVING` defaults off. The Function URL handler uses the AWS request source address and production Cognito signature, issuer, client, expiry and scope checks. Browser IDs and query options cannot set the audience or team lane. All generated-tour calls in the enabled lane consume durable admission. The global UTC daily limit and six requests per minute per IPv4 address or IPv6 /64 commit atomically before JWT verification. Valid signed-in requests also have a four-per-minute account limit. Denied account admissions conservatively consume the network/global admission. Missing settings, untrusted source context and DynamoDB failures fail closed. A limit returns 429, and invalid credentials return 401 without a guest downgrade.
- Both audiences use the original V2 and V55 candidate engines in one shared verification pool. There is no second legacy/live hotel pricing pass. Guests and members using the new browser contract can receive up to four supported roles. This keeps the 20-send combined ceiling, the eight-candidate limit, exact protected-budget check, fixed itinerary constraints and current-session evidence. Comfort uses the existing cache-only construction. The response uses signed booking evidence and omits unsigned offers. Above-budget consent is ignored in the public lane even if the flex switch is enabled by mistake.
- Existing Ignav DynamoDB provider controls remain in place. Global Nuitée enforcement uses the same transactional implementation and its own enabled control record, configuration fingerprint, daily and billing-period limits. The Nuitée transport reserves before sending when the guard is enabled. Persistent accounting also applies to other invocations using that transport. Reservation failures or uncertainty do not permit an HTTP send.
- C2 joins by canonical city and country. Existing provider mappings and city eligibility remain authoritative. When approved and enabled, C2 season and interest matching and period-matched gateway/onward connectivity adjust the actual V2 candidate order by bounded amounts. They never create fares, invent bookable inventory or alter exact verification. Missing schedule coverage stays neutral. The worldwide expansion worktree remains on `d450414`; this release uses its documented aggregate interface and existing frozen C2, without importing research-only cities or new provider mappings.
- The classic frontend requests the versioned contract and uses existing Cognito credentials. Guests can open itinerary and booking. Signed-in users can save and restore offers in the same browser under the same account. The separate React multicity route retains its existing contract.

## Required activation configuration

**Admission (correction, 2026-12-10).** With public V2 on, every `/api/generated-tour` search first passes the network
limit (six a minute per IPv4 address or IPv6 /64) and, when signed in, token verification and the account limit (four a
minute). Only then does it take one unit of the V2 daily allocation (`PUBLIC_V2_REQUESTS_PER_DAY`, UTC day). When the
allocation is full the search is served by V55 (response field `publicV2Fallback`), not rejected. Rate-limit denials
remain 429, invalid sign-in remains 401, and admission storage failures remain 503. Provider quotas apply to both lanes.

Preserve `PLANNER_V2_QUALITY_V55=on`, `FARE_MAP_BUDGET_HARDENING=on`, two member slots, existing layover and stop settings, and the existing Ignav limits of 670 daily and 4,750 monthly. Published version 56 has the same rollback code as the prior production observation. Its different settings are expected. Capture and restore effective live `$LATEST` settings.

| Setting | Initial deployment | Approved public activation |
| --- | --- | --- |
| `PUBLIC_V2_SERVING` | off | on |
| `EXPERIENCE_PORTFOLIO_V56` | off | on |
| `CATALOGUE_OVERLAY_C2_V56`, `GATEWAY_DISCOVERY_V56` | off | on using the verified derived data |
| `EXPERIENCE_PORTFOLIO_FLEX_V56`, `SCHEDULE_PRESCREEN` | off | off |
| `FARE_MAP_VERIFICATION_BUDGET` | Preserve `20` | `20` |
| `PUBLIC_V2_REQUESTS_PER_DAY` | Leave unset | Owner-approved volume |
| `PUBLIC_V2_ALLOCATION_EXPIRES_AT` | Leave unset | Owner-approved UTC expiry, at most seven days ahead (for example `2026-12-17T19:00:00Z`). Missing, invalid, too distant or past: public V2 is off and V55 serves every search. Renew with a new approved expiry. |
| `PUBLIC_V2_ADMISSION_TABLE` | Leave unset | Defaults to `IGNAV_CONTROL_TABLE`. Confirm the key schema, atomic update permissions and TTL. |
| `NUITEE_CONTROL_TABLE`, `NUITEE_QUOTA_*` | Leave disabled | Approve existing supplier limits and bootstrap the matching quota control row and IAM access. |
| `SCHEDULE_STATS_PATH` | Leave unset | `/var/task/data/globevoy-derived-schedules-v2.json` for the approved aggregate package. |

Required Nuitée quota fields are `ENABLED=on`, `APPROVED=true`, `ACCOUNT`, `PERIOD`, `PERIOD_START`, `DAILY`, `BILLING`, `WARN_PERCENT` and `POST_UNITS`. Use the supplier-approved values. The quota stop row uses `pk=NUITEESTOP#<account>` and `sk=control`, with boolean `enabled` and the configuration fingerprint from the runtime quota parser. Confirm permissions for DynamoDB conditional updates, transactions and warning reads. Verify the Lambda environment byte budget without disclosing settings that contain secrets. Nothing here assigns quota increases or approves spend.

The production control table already has string `pk` and `sk` keys and enabled `ttl`. Read-only IAM simulation with transactional context allowed the current Ignav counter and denied the tested new admission and Nuitée keys. Approve least-privilege access to the `GVV2#` admission prefix and the intended Nuitée account counter/control records before activation. For transactions DynamoDB checks the underlying item action and partition key. [AWS transaction IAM permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html)

## Artifacts and release sequence

The retained derived schedule source hash is `1b30dd74eef8b58e63b38e5cea14d888b63bc6e0fe8a3d512b9a294a5c0be07e`. Coverage is 321 routes across five sampled months from Toronto and Lisbon. Expiry is `2027-03-09T06:07:27.418Z`. Package an approved copy with `node ops/release/package-backend.cjs --output <exact-head-name> --enable-production-accounts --schedule-stats <retained-json>`. The packager strictly validates and migrates the source to schema version 2. Its manifest records both digests and expiry. The schedule aggregate is included only in local authorized release packages.

1. Obtain independent acceptance and exact-head GitHub CI. Verify the intended limits, control records and schedule artifact in the production account using read-only checks. Obtain explicit deployment approval.
2. Use one approved direct production window. Upload the approved backend first with public flags off. The Function URL targets unqualified `$LATEST`; use the live revision as a compare-and-set precondition. Confirm code hash and state before publishing the approved `main` frontend artifact. Leave EventBridge disabled.
3. Run static, CORS, validation and account smoke tests. Any provider-backed searches and Shuffle need explicit approval. Enable public features only after the smoke gate and explicit activation approval. Monitor quota denials, availability and budget reconciliation.
4. Roll back by disabling the new public controls, restoring the verified V55 code and frontend if needed, and comparing the effective settings to the secure pre-change snapshot. Preserve both V55 flags as on. Confirm the Lambda rollback digest `P9LwJTEKfRieieKYrqowGEsIIGiO97zybF+UUYbeoK4=` and the previous Amplify release manifest for `903bdcfe8395cdf4516b796c2fa41559f2283d9a`.
