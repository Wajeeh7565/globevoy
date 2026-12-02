# GV-HOTEL-COMPLIANCE-002 Immediate containment release

The release falls back to the existing fare-map optimizer. It uses GlobeVoy’s own regional nightly planning assumptions and the existing generic margin. The nightly amounts come from the checked-in regional tables in `global-route-graph.js`, independently of Nuitée rates or indices. An injected accommodation price provider, hotel ratio map, Price Index and catalogue loader cannot enter the generated-tour search. Planning prices remain estimates, and the existing live acceptance gates still decide which results can be shown.

The Price Index client, store, operational collection and import commands are closed, as are live-rate memory and catalogue generation. Existing rows, logs, snapshots and S3 versions remain for the separately approved cleanup. Browser results exist in the current document only. Itinerary handoff stores route identity and dates. Legacy quote caches are ignored and left on disk. The saved-trip API projects new writes and historical responses to route and revalidation metadata. Analytics keep outcome and flight-only data while dropping hotel amounts and combined quote totals. The recommendation HTTP routes send `Cache-Control: no-store`. The production package requires the new client’s transient-quote marker on the generated-tour and booking-evidence endpoints. Older open tabs get a refresh response and receive no new quote.

Fresh verified results open the existing booking checklist in the results page. Saved itinerary and booking pages display unavailable prices when they have only a route snapshot. Customers can start a fresh search from either page. That search can return different dates or destinations and consumes the normal per-page provider allowance. The old live pilot comparison and fee diagnostic are retired because they recorded quote amounts.

## Expected impact

| Area | Expected change |
|---|---|
| Availability | The existing optimizer retains fallback coverage. Routes unique to the affected catalogue can disappear. The uncalibrated hotel estimate can move candidates into or out of the verification queue. Removing second-pass cheapest or upgrade checks can lose some marginal passes and lower Best Use budget utilization. The exact 90% gate, configured hotel quality and private-room checks remain in place. |
| Latency | The planner skips the index and hotel-memory lookups, whose former concurrent wait was capped at about one second, and skips catalogue fetch and ranking. Skipping repeat hotel passes can help slow paths. End-to-end timing still depends on the selected candidates and supplier latency. |
| Provider consumption | No ranking, memory, index or catalogue calls are substituted with live calls. One permitted hotel verification pass per checked candidate replaces the repeat passes, with no increase to the configured page cap or deadline. Separate checks may request an identical stay again because rate responses are no longer reused. A full page reload issues a new search instead of using old results. Recommendation mixes can shift actual Ignav versus hotel sends, so production spend and availability should be compared only after approved traffic. |
| Saved trips and details | Route identity and dates remain available. A persisted route carries no verified quote or reusable hotel offer. A new verification is required for current prices. A reload cannot recover a prior live recommendation. In-page Shuffle can keep the preceding unexpired result in memory, with route history and parent search lineage. |

These are code-path expectations. No supplier requests were made to measure live impact.

## Deployment after approval

Use a clean checkout of the approved commit on `origin/main`. Production is the `globevoy-recommendations` function in `us-east-2` and Amplify app `dttux5e6ddtzb`, branch `main`. The current backend at preparation is V35. Re-read AWS state immediately before deployment and stop for intervening changes. Work from one terminal with PowerShell 7.4 or newer, using `$ErrorActionPreference = 'Stop'` and `$PSNativeCommandUseErrorActionPreference = $true`.

1. **Test and package.** Run `npm test`, `npm run test:account`, `npm run test:providers`, `npm run test:release`, and the release browser checks. Use the approved production account build configuration and existing activation settings per [release procedure](../RELEASE.md). Build `node ops/release/package-backend.cjs --output globevoy-hotel-containment --enable-production-accounts`. Pass the current approved `--activity-config` file only if the deployed package includes that config. Review ZIP entry paths and the manifest against V35, preserve production account configuration, and compute `Get-FileHash -Algorithm SHA256` for both ZIPs. For the website set `GLOBEVOY_OUTPUT_NAME=production-hotel-containment`, retain current production React and account options, and run `node ops/release/package-production.mjs`. Verify ancestry against the live manifest using `node ops/release/verify-live-ancestry.mjs` before attempting upload. Do not use a CI fixture package.
2. **Fence the historical AWS paths.** Apply the approved scoped denies below to the named roles. This prevents the already-installed collector or a stale Lambda version from reading the restricted DynamoDB partitions or using the affected catalogue prefixes while code rolls out. The collector keeps its Travelpayouts secret and all unrelated fare-map permissions. If the two old private verification pilots still run old code, park just those functions at zero reserved concurrency pending a compliant replacement. This keeps their infrastructure. Do not start the collector or invoke either pilot as a deployment check. At the next authorized collector maintenance window, install this release’s `ops/opportunities/run-after-collector.cjs` over the corresponding file in `/opt/globevoy` and check its SHA-256 against the approved source. Keep the IAM fence active until the installed stub and collection schedule are confirmed.
3. **Update production Lambda.** Record the preflight function revision and the existing configuration keys. Do not print or save complete environment variables to disk. Upload the containment code first, wait for it, then remove the obsolete flags from the latest configuration without touching other values. Check the ZIP hash against `CodeSha256`. Publish a new numbered version after the configuration update. The live function URL serves `$LATEST`, so the code upload affects it before publication. V35 is an evidence baseline and cannot be used as a compliant rollback.
4. **Upload the approved site ZIP.** Use Amplify’s create/upload/start sequence below. Verify the served release manifest, that the new script URLs load, and that home, sign-in and route-detail shells render with no search parameters. Do not run a production search, try Shuffle via a generated search, or open rate, booking or prebook endpoints during smoke tests.
5. **Verify without supplier calls.** Re-read the function configuration and hash, role policies, pilot concurrency and the Amplify job. Check static assets and the API CORS preflight. Run mocked verification in local fixtures, including a candidate above the protected budget, a valid private-room candidate, and analytics and storage assertions. Follow read-only DynamoDB counts and S3 version counts for the two restricted namespaces. A stable count alone cannot establish that an existing item was not overwritten. Check `MEM#hotel` last-update metadata, `PI#city` timestamps, new catalogue object versions and the absence of live price fields in new analytics and logs over subsequent normal traffic.

### Scoped AWS fence

Create the following JSON locally as `.cache/hotel-containment-deny.json` only for the approved change. The AWS account and resource ARNs were verified in the audit. Preserve every other inline and attached role policy.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Action": ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:BatchGetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:BatchWriteItem", "dynamodb:TransactGetItems", "dynamodb:TransactWriteItems"],
      "Resource": "arn:aws:dynamodb:us-east-2:216241083409:table/globevoy-fare-map",
      "Condition": {"ForAnyValue:StringEquals": {"dynamodb:LeadingKeys": ["PI#city", "MEM#hotel"]}}
    },
    {
      "Effect": "Deny",
      "Action": ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"],
      "Resource": [
        "arn:aws:s3:::globevoy-opportunity-catalogues-216241083409/opportunities/*",
        "arn:aws:s3:::globevoy-opportunity-catalogues-216241083409/opportunities-firstrun/*"
      ]
    }
  ]
}
```

```powershell
$awsScope = @('--profile','default','--region','us-east-2','--no-cli-pager')
$account = aws sts get-caller-identity @awsScope --query Account --output text
if ($account -ne '216241083409') { throw 'Wrong AWS account' }
$productionHash = aws lambda get-function-configuration --function-name globevoy-recommendations @awsScope --query CodeSha256 --output text
if ($productionHash -cne '6UlPyUcF5dw54tFA/oPQYCfe5/6GkKUTJcyfBzDupv4=') { throw 'Production changed since V35. Review before continuing.' }
$roles = @('globevoy-fare-map-collector','globevoy-recommendations-role-tdjd59uh','globevoy-verification-pilot-execution')
foreach ($releaseRole in $roles) {
    aws iam put-role-policy --role-name $releaseRole --policy-name GVHotelComplianceContainment --policy-document file://.cache/hotel-containment-deny.json @awsScope
}
# If the old private pilots have not already been parked
foreach ($pilotName in @('globevoy-verification-738a98d','globevoy-verification-v28')) {
    aws lambda put-function-concurrency --function-name $pilotName --reserved-concurrent-executions 0 @awsScope
}
```

Use IAM simulation with `dynamodb:LeadingKeys` set to `PI#city`, `MEM#hotel`, `F#YTO#2027-02`, and `META#job`, one input per simulation. Compare unrelated actions to their existing decisions. A batch mixing a restricted and unrelated key is denied as a whole, so verify the Travelpayouts batch contains only its own keys. Evaluate S3 get/put on one object under each affected prefix. The scoped fence does not remove any object or row.

### Lambda and static upload commands

```powershell
$fn = 'globevoy-recommendations'
$backendZip = (Resolve-Path '.cache/globevoy-hotel-containment.zip').Path
$siteZip = (Resolve-Path '.cache/production-hotel-containment.zip').Path
$before = aws lambda get-function-configuration --function-name $fn @awsScope --query '{RevisionId:RevisionId,CodeSha256:CodeSha256}' --output json | ConvertFrom-Json -AsHashtable
if ($before.CodeSha256 -ne '6UlPyUcF5dw54tFA/oPQYCfe5/6GkKUTJcyfBzDupv4=') { throw 'Production changed since V35. Review before continuing.' }
$expected = [Convert]::ToBase64String([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($backendZip)))
$uploaded = aws lambda update-function-code --function-name $fn --revision-id $before.RevisionId --zip-file "fileb://$backendZip" @awsScope --query CodeSha256 --output text
if ($uploaded -cne $expected) { throw 'Lambda code hash mismatch' }
aws lambda wait function-updated --function-name $fn @awsScope
```

Next run the configuration update with Python and boto3. The AWS CLI login supplies credentials through process memory. The script prints only the revision ID.

```python
import boto3, json, subprocess
cred = json.loads(subprocess.check_output(
    ["aws", "configure", "export-credentials", "--profile", "default", "--format", "process"], text=True))
c = boto3.client("lambda", region_name="us-east-2", aws_access_key_id=cred["AccessKeyId"],
    aws_secret_access_key=cred["SecretAccessKey"], aws_session_token=cred["SessionToken"])
name = "globevoy-recommendations"
cfg = c.get_function_configuration(FunctionName=name)
variables = cfg["Environment"]["Variables"]
for key in ("PRICE_INDEX_COLLECTION", "PRICE_INDEX_STORAGE", "PRICE_INDEX_PLANNING",
            "FARE_MAP_OPPORTUNITY_CATALOGUE", "FARE_MAP_OPPORTUNITY_BUILD",
            "FARE_MAP_OPPORTUNITY_BUCKET", "FARE_MAP_OPPORTUNITY_PREFIX",
            "GV_ANALYTICS_VERIFICATION_STAY_COSTS", "FARE_MAP_BEST_USE_TOPUP"):
    variables.pop(key, None)
variables["FARE_MAP_SHOW_ESTIMATES"] = "false"
variables.pop("GV_REQUIRE_TRANSIENT_QUOTE_CLIENT", None)  # The deployed package supplies "on".
result = c.update_function_configuration(FunctionName=name, RevisionId=cfg["RevisionId"],
    Environment={"Variables": variables})
print(result["RevisionId"])
```

After the configuration update succeeds, resume in the same PowerShell deployment session.

```powershell
aws lambda wait function-updated --function-name $fn @awsScope
aws lambda publish-version --function-name $fn --code-sha256 $expected --description GV-HOTEL-COMPLIANCE-002 @awsScope --query '{Version:Version,CodeSha256:CodeSha256}'
$deployment = aws amplify create-deployment --app-id dttux5e6ddtzb --branch-name main @awsScope --output json | ConvertFrom-Json
curl.exe --fail --silent --show-error --request PUT --upload-file $siteZip $deployment.zipUploadUrl
aws amplify start-deployment --app-id dttux5e6ddtzb --branch-name main --job-id $deployment.jobId @awsScope
aws amplify get-job --app-id dttux5e6ddtzb --branch-name main --job-id $deployment.jobId @awsScope --query job.summary.status --output text
```

## Compliant rollback

Keep the IAM scope and the contained frontend in place. If the contained backend regresses, set only `GV_HOTEL_RECOMMENDATIONS_PAUSED=on` using the same read/merge/revision-guarded SDK pattern, then wait for the update. The three generated-tour routes return a provider-free, non-cacheable 503 while unrelated flight and collector paths continue. If an independently validated earlier containment build exists, its two artifacts can replace the defective contained release using the same checks. The original V35 backend and old site ZIP can repopulate prohibited data and are unsuitable for rollback. Only remove the pause after the offline checks pass on a compliant artifact. Deletion and history rewriting require separate approval.
