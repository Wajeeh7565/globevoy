# AeroDataBox through RapidAPI: least-privilege access (prepared, not applied)

GV-V54 Phase 2 task C. The schedule collector runs as an operator command (`ops/schedules/collect-schedules.cjs --secret
globevoy/production/aerodatabox`). It is not wired to the Lambda, a schedule or any AWS resource other than the secret.

## Operator or collector role (only permission needed)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadAeroDataBoxKeyOnly",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-2:<account-id>:secret:globevoy/production/aerodatabox-??????",
      "Condition": { "StringEquals": { "secretsmanager:VersionStage": "AWSCURRENT" } }
    }
  ]
}
```

- No `ListSecrets`, `DescribeSecret`, `PutSecretValue` or KMS grant beyond the default `aws/secretsmanager` key.
- Do not attach this to the `globevoy-recommendations` Lambda role: public activation stays off and the Lambda never
  calls AeroDataBox.
- If a customer-managed KMS key is later used for the secret, add `kms:Decrypt` on that key only, with
  `kms:ViaService = secretsmanager.us-east-2.amazonaws.com`.

## Secret shape

`{ "apiKey": "<RapidAPI key>", "host": "aerodatabox.p.rapidapi.com" }`. The collector reads it into memory, validates the
host against `*.rapidapi.com | *.api.market | *.aerodatabox.com`, and never prints, logs or stores it.

## Data handling

- Raw FIDS responses stay under `.cache/schedules/captures/` for at most 7 days (`--retain-days`, capped at 7) and are
  purged before every run (`--purge` also available).
- Derived aggregates (`--derive`, `route-stats.json`: counts, local times of day, durations, frequency class) are kept
  separately and carry `evidence: published-schedule, isTicketOrSeat: false`. A schedule is not proof of seats or price.

## Plan limits (Pro, US$8/month)

5,000 API units and 20,000 requests per month, 2 requests/s. The FIDS airport endpoint costs 2 units per call (Tier 2),
confirmed from the `x-ratelimit-api-units-*` response headers.
