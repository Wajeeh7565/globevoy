# Public V2 acceptance corrections and activation prerequisites

## Offline correction evidence

The three new targeted regressions fail against `c82078d7e97851444286c20421b480ff80757f3d` and pass on the corrected branch. The Toronto benchmark exercises the actual planner and locally mocked provider transports. The reviewed baseline replay reproduced Maximum Savings inflation at C$2,002 for the public guest versus C$1,761 for team. The replay enables a guest-only zero V2 slot preference to test that the four-role selector ignores that single-card control.

| YYZ, C$5,000 solo | Balanced Experience | Maximum Savings | Comfort Upgrade | Maximum Adventure | Ignav + Nuitée | Checks |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Team | C$1,762 | C$1,761 | C$2,157 | C$3,848 | 11 + 8 | 4 |
| Public guest | C$1,762 | C$1,761 | C$2,157 | C$3,848 | 11 + 8 | 4 |
| Public member | C$1,762 | C$1,761 | C$2,157 | C$3,848 | 11 + 8 | 4 |

Balanced and Comfort share Thunder Bay and the verified flight selection. Comfort uses the current session's hotel rate cache. Savings stays on the unupgraded Chicago rate. London exercises public guest/member parity outside Toronto, mandatory fees and private occupancy, rejection of shared-only rooms, and rejection of live totals above the protected allowance. Explicit public budget flex remains ineffective.

Nuitée claims a shared search slot before reserving persistent quota. Concurrent candidates cannot both take the last slot. Failed quota reservations release local capacity. A cancellation after durable reservation can conservatively retain the quota debit and prevents HTTP dispatch. The local send meter counts actual transport admissions.

## Scoped IAM policy

Substitute the existing admission/control table ARN, the approved Nuitée table ARN, and the exact approved Nuitée quota account label. The two tables can be the same. Add these statements to a separate policy for the production Lambda execution role. Preserve its existing Ignav statements. The example uses the transactional context for writes and condition checks. Warning reads use a separate statement. An administrator with separately approved access performs bootstrap, so the Lambda needs no bootstrap write permission.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "dynamodb:UpdateItem",
      "Resource": "<admission-table-arn>",
      "Condition": {
        "ForAllValues:StringLike": { "dynamodb:LeadingKeys": ["GVV2#daily", "GVV2#network#*", "GVV2#account#*"] },
        "StringEquals": { "dynamodb:EnclosingOperation": "TransactWriteItems" },
        "Null": { "dynamodb:LeadingKeys": "false" }
      }
    },
    {
      "Effect": "Allow",
      "Action": "dynamodb:UpdateItem",
      "Resource": "<nuitee-table-arn>",
      "Condition": {
        "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["NUITEE#<account>"] },
        "StringEquals": { "dynamodb:EnclosingOperation": "TransactWriteItems" },
        "Null": { "dynamodb:LeadingKeys": "false" }
      }
    },
    {
      "Effect": "Allow",
      "Action": "dynamodb:ConditionCheckItem",
      "Resource": "<nuitee-table-arn>",
      "Condition": {
        "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["NUITEESTOP#<account>"] },
        "StringEquals": { "dynamodb:EnclosingOperation": "TransactWriteItems" },
        "Null": { "dynamodb:LeadingKeys": "false" }
      }
    },
    {
      "Effect": "Allow",
      "Action": "dynamodb:GetItem",
      "Resource": "<nuitee-table-arn>",
      "Condition": {
        "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["NUITEE#<account>"] },
        "Null": { "dynamodb:LeadingKeys": "false" }
      }
    }
  ]
}
```

## Nuitée quota bootstrap

1. Obtain approval for the provider's actual account label, UTC billing cycle and start, allowance, daily limit, units per request, alert thresholds, and public daily search ceiling. Prepare the approved `NUITEE_CONTROL_TABLE` and `NUITEE_QUOTA_*` values from the [release handoff](GV-PUBLIC-V2-RELEASE-HANDOFF.md). Import only those values into a local operator process.
2. From the exact candidate checkout, render the control record locally with the runtime parser. This command performs no AWS calls and prints only the control record.

   ```js
   const { config } = require('./backend/services/providers/stays/nuitee/nuitee-quota');
   const quota = config(process.env);
   if (!quota) throw new Error('Invalid or missing approved Nuitée quota configuration');
   console.log(JSON.stringify({
     pk: { S: 'NUITEESTOP#' + quota.account },
     sk: { S: 'control' },
     enabled: { BOOL: true },
     configuration: { S: quota.fingerprint }
   }, null, 2));
   ```

3. After IAM approval, simulate the underlying item actions with exact partition keys and transaction context. Check admission daily, network and account writes, Nuitée counter writes and warning reads, and the Nuitée control condition check. Include a denial check for an unrelated partition key. Confirm key schema and TTL.
4. With separate production authorization, strongly read the control record. For initial bootstrap use a conditional create that requires both keys to be absent. If a record exists, require an approved guarded update against the current fingerprint and preserve usage and stop state. Never reset daily or billing counters during a bootstrap or rollback. Verify exact keys, configuration fingerprint and enabled state with a consistent read before authorizing activation.
5. Preserve `PLANNER_V2_QUALITY_V55=on` and `FARE_MAP_BUDGET_HARDENING=on`. Start with the new public and quota flags off. Use the existing smoke, approval and rollback sequence in the release handoff. Keep the global expansion candidate separate pending Session 2 collector corrections.

No paid provider calls, deployment, production policy changes or bootstrap writes are part of this correction.
