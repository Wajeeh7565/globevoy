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

`{ "apiKey": "<RapidAPI key>", "host": "aerodatabox.p.rapidapi.com" }`. The collector reads it into memory and never
prints, logs or stores it; a secret that is not that JSON shape is refused with a fixed message (no parser output, which
can echo the value). The key is sent only to `https://aerodatabox.p.rapidapi.com` exactly: the secret host and any
`--base-url` must match that hostname (https, default port, no userinfo; no suffix or substring match), and redirects
are refused.

## Run safety

- One collector per ledger: `<ledger>.lock` is created exclusively. A lock whose process has gone is reported as stale
  and removed only with `--break-stale-lock`; a lock held by a running process is never broken.
- Each paid request is counted and reserved in the ledger (atomic temp-file + rename) before it is sent. A reservation
  with no recorded outcome (crash or kill mid-request) is reported and not resent; after checking the RapidAPI
  dashboard, `--release-reserved` sends those windows again.

## Data handling

- Raw FIDS responses stay under `.cache/schedules/captures/` for at most 7 days from `fetchedAt` (`--retain-days` may
  only shorten it). Expired captures, and any with a missing or invalid `fetchedAt`/`retainUntil`, are purged at the
  start of every invocation (plan, run, `--quality`, `--packet`, `--derive`, `--purge`) and are never read; an owner
  manifest fetched more than 7 days ago is refused.
- `--derive` counts an airport-day as covered only when the union of its windows spans the whole local day (overlaps
  and duplicates count once); where captures overlap, the later fetch wins its window so a re-timed flight is counted
  once. Weekly frequency uses the latest fully covered week; every week and each local-date month are reported.
- Derived aggregates (`--derive`, `route-stats.json`: counts, local times of day, durations, frequency class) are kept
  separately and carry `evidence: published-schedule, isTicketOrSeat: false`. A schedule is not proof of seats or price.

## Plan limits (Pro, US$8/month)

5,000 API units and 20,000 requests per month, 2 requests/s. The FIDS airport endpoint costs 2 units per call (Tier 2),
confirmed from the `x-ratelimit-api-units-*` response headers.
