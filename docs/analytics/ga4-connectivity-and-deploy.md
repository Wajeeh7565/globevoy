# GA4 live connectivity, npm audit, and the two separate deployments

Branch `gv-analytics-dec2`. Nothing in this document has been deployed. Each deployment needs separate approval.

## 1. Live GA4 Data API connectivity test (2026-12-01)

The repository owner ran this on their machine with Application Default Credentials (ga4-setup.md section B). The result below is **reported by the owner**; this session had no Google credentials and did not run it.

```powershell
node ops/analytics/ga4/ga4-report.mjs --property 566694199 --days 7
```

| Check | Result |
|---|---|
| Authentication (ADC), Data API enabled, property access | **Succeeded.** No `NO_CREDENTIALS`, `API_DISABLED` or `PERMISSION_DENIED` |
| Reports returned | Totals, traffic sources, countries, device categories, top pages, events: all six requests succeeded |
| Data | **All empty.** This is expected: the GA4 tag (`frontend/runtime/ga4.js`) is not deployed yet, so the property has received no hits |
| Quota | 199,994 of 200,000 daily core tokens left, so the run used about 6 tokens (one per report) |

What this proves: the Cloud project, the API, the credentials and the property id are all correct. The only missing piece is data collection, which starts after the frontend deployment in section 3 and after visitors click Allow.

Re-check 24–48 hours after the frontend deploy:
```powershell
node ops/analytics/ga4/ga4-report.mjs --days 7
```

## 2. npm audit: 6 moderate findings (no fix applied)

Where: `ops/analytics/ga4` only. This is the local report tool. It is **not** part of the website package (`package-production.mjs` copies `frontend/` and the Next export) or of the Lambda package (`ops/release/backend-dependencies` has only the DynamoDB and S3 clients).

| Package (installed) | Why it is flagged | Path |
|---|---|---|
| minimatch 9.0.9 | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) (denial of service from crafted glob patterns), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) (`escape()` mismatch) | the root cause |
| glob 10.5.0 | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), plus it depends on minimatch | via rimraf |
| rimraf 5.0.10 | depends on glob | listed in `google-gax` dependencies |
| google-gax 5.0.8, gaxios 7.x, gcp-metadata 8.1.4 | flagged only because they depend on rimraf | `@google-analytics/data` 5.2.2 (the latest) |

The six findings are one problem: a single chain from `google-gax` through rimraf and glob to minimatch.

Assessment:
- **No fix within the allowed versions.** `npm audit fix --dry-run` reports 0 packages added, changed or removed. The fix needs glob 13 and minimatch 10 or later, which are major-version jumps under rimraf 5. `@google-analytics/data` 5.2.2 is already the latest, so updating our direct dependency cannot fix it.
- **Not reachable here.** A search of the `google-gax` and `gaxios` build code finds no use of `rimraf`; it is a listed dependency that this tool never calls. The advisories need an attacker-controlled glob pattern or `escape()` input. The script never passes file patterns, and it reads only command-line arguments typed by the operator.
- **Exposure:** a local, operator-run, read-only reporting script. No server, no browser bundle, no untrusted input.

Recommendation: **accept the risk and leave as is**. Do not run `npm audit fix --force`, because that would install major versions that `google-gax` was never tested with. Re-check when Google ships a new `google-gax`:
```powershell
npm outdated --prefix ops/analytics/ga4
```
```powershell
npm audit --prefix ops/analytics/ga4
```
If a fix is ever required sooner, the option is an `overrides` entry in `ops/analytics/ga4/package.json` (`"glob": "^13", "minimatch": "^10"`). Re-run the live report afterwards to prove nothing broke. That is a deliberate change for a separate review, not done here.

## 3. Deployment A: GA4 frontend tag (website only)

Changes: `frontend/runtime/ga4.js`, one `<script>` on 15 classic pages, the privacy paragraph, and `web/app/layout.tsx`. No backend, Lambda setting or DynamoDB change. The recommendation code is untouched.

Before you start:
1. In GA4, under Admin > Data streams > stream 16459194188 > Enhanced measurement, turn **off**:
   - history-based page views;
   - Site search;
   - Outbound clicks.

   Leave Google signals off (ga4-setup.md section A).
2. Approval to deploy the website.

Steps (follows docs/RELEASE.md, *Frontend release*):
1. Open a PR from `gv-analytics-dec2` into `main`, get it reviewed, merge it, then run `git checkout main && git pull`.
2. Run `npm test`, then the browser group.
3. Package with the full command in docs/RELEASE.md step 3. Use a new `GLOBEVOY_OUTPUT_NAME`, e.g. `production-site-ga4-1`.
4. Run the ancestry check against `https://globevoy.com/release-manifest.json`. **It must PASS.**
5. Keep the currently live zip as the rollback copy.
6. In Amplify, open `globevoy` > `main` > *Deploy updates* and upload the zip. Use one terminal only.
7. Verify:
   - `/release-manifest.json` shows the merge commit;
   - a private window on https://globevoy.com shows the banner;
   - DevTools > Network filtered on `collect` shows **nothing before Allow**;
   - after Allow, requests go to `G-9S8FY4GKGD` and `dl=` holds only the origin and path;
   - GA4 > Realtime shows the visit;
   - the staging site shows no banner;
   - home, search, results, trip and booking pages still work.
8. Rollback: upload the previous zip.

## 4. Deployment B: verified emails in `globevoy-analytics-users` (backend only)

Changes: `analytics-v1.js`, `verified-email.js`, and `lambda.js` (passes the lookup). It does nothing until **both** gates below are set. No website change.

Before you start:
1. Approval for the IAM change and for the Lambda deploy.
2. Check that the Lambda runtime provides `@aws-sdk/client-cognito-identity-provider`. The Node.js 18+ managed runtimes bundle the AWS SDK v3, but `backend-dependencies` packages only DynamoDB and S3. Run:
   ```powershell
   aws lambda get-function-configuration --function-name globevoy-recommendations --region us-east-2 --query Runtime
   ```
   It must be `nodejs18.x` or later. If not, add the client to `ops/release/backend-dependencies/package.json` in a reviewed change.

Steps:
1. Merge to `main` (the same PR as A is fine, because both changes are inert until enabled).
2. Package with `ops/release/package-backend.cjs` from a clean `main` checkout. Publish a **new Lambda version** and leave `GV_ANALYTICS_STORE_EMAIL` unset. Note the previous version for rollback.
3. Smoke test with email still off: run a signed-in search on globevoy.com and check that a Users row updates as before (loginCount, searchCount). Recommendations must be unchanged.
4. **IAM (gate 1).** Add an inline policy to the `globevoy-recommendations` execution role:
   ```json
   {"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"cognito-idp:AdminGetUser",
     "Resource":"arn:aws:cognito-idp:us-east-2:216241083409:userpool/us-east-2_gr7p2ySyA"}]}
   ```
5. **Setting (gate 2).** Add `GV_ANALYTICS_STORE_EMAIL=on` to the Lambda's environment. Use `--environment` with the **full** existing variable map, because the command replaces the map, not merges it. Then publish a version.
6. Verify:
   - a team member who is signed in runs one search;
   - their Users row in `globevoy-analytics-users` now has `email`, `emailSource: cognito-verified` and `emailUpdatedAt`;
   - the existing `loginCount` and `searchCount` went up by the usual amount and did not reset;
   - CloudWatch has no `email: lookup-failed` lines;
   - Searches rows contain no `@`.
7. Rollback (fastest first):
   - remove `GV_ANALYTICS_STORE_EMAIL`, which stops new lookups;
   - point production back to the previous Lambda version;
   - remove the IAM statement.

   Emails already stored stay on their rows until removed. Removing them needs approval, because nothing here deletes records.

Failure behaviour: if the lookup fails (no IAM permission, a timeout of 600 ms, or an unverified email), the analytics row is still written without an email and retried on the next identify. Searches and recommendations are never affected.

## 5. Order and independence
A and B can ship in either order and roll back independently. Doing A first starts the GA4 data sooner. B needs the IAM change, which is the one infrastructure change in this work.
