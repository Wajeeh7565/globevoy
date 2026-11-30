# Production deployment and rollback: Verification Stage 1 + Opportunity Engine (Nov 30, 2026)

The procedure is a direct production deployment with no staging. It follows [docs/RELEASE.md](../RELEASE.md). Each step marked **APPROVAL** needs the owner's explicit go-ahead in chat. Nothing in this document has been executed against production.

## What ships

| Item | Value |
|---|---|
| Source | `integration/opportunity-engine-rc`. It is 0 commits behind `origin/main`, merges cleanly, and fast-forwards. |
| Contents | Verification Stage 1 (Codex `738a98d`), Codex supplier diagnostics `ffc2697`, Opportunity Engine candidate source and builder, shared verification budget, flight price memory (`f6c850b`, off), Shuffle failure history |
| Target | Lambda `globevoy-recommendations` (us-east-2), new numbered version 29. The function URL is **unqualified**, so it serves `$LATEST`. |
| Behaviour at deploy | **Same as V28.** Every new setting stays unset or off: `FARE_MAP_VERIFICATION_STAGE1`, `FARE_MAP_OPPORTUNITY_CATALOGUE`, `FARE_MAP_VERIFICATION_BUDGET`, `FARE_MAP_FLIGHT_CALIBRATION=off`, `FARE_MAP_OPPORTUNITY_BUILD`. The code ships dark. Each behaviour is switched on later as its own configuration change. |
| Frontend | `frontend/scripts/trip-search.js` sends `failedRoutes` only when the backend returns them, and it only returns them when the catalogue is on. Shipping it is optional and goes through the Amplify procedure. |

## Live state now (read-only, Nov 30)

| Item | Value |
|---|---|
| `$LATEST` | Code SHA-256 `5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=` (same as V27/V28, `main-804de5b`), handler `src/lambda.handler`, nodejs24.x, 1769 MB, 90 s |
| Aliases | None |
| Rollback target | V28: `main-804de5b` plus four-city live, fallback, adaptive hotels, variety and abroad backups |

## Gates before deployment

1. **Regression (done offline):** `npm test` passes: 85 commands, 5 groups, 0 failures, on the integration head. It includes the Stage 1, Nuitée diagnostics, Opportunity Engine, builder and pilot-arm suites.
2. **Live validation (APPROVAL: paid provider spend and a pilot AWS change):** three-arm matched comparison on the private pilots by direct invoke. Nine cases, using `ops/opportunities/live-comparison.mjs`:
   - preflight first, disarmed, with 0 sends;
   - then `--execute`;
   - ceiling 27 invocations and 960 sends (per-page wrapper caps: V28 56, Stage 1 arms 20);
   - recommended approval cap `--max-sends 400`, which covers V28's observed ~23 per page.

   Pass criteria:
   - no stop rule fires (card above 90%, shared room, date or stay violation, flight-memory write, blocked endpoint, repeated group);
   - Stage 1 arms show at least as many verified cards as V28 with fewer sends;
   - median elapsed time within 20 s.
3. **Production-readiness decision (APPROVAL):** which flags to turn on after the deploy. See the decisions section.

## Deployment steps

All steps run from one terminal, signed in with `aws sso login`.

1. **Merge (APPROVAL).** Fast-forward `main` to the integration head and push. This needs a normal reviewed merge; don't squash or rebase.
   ```powershell
   git checkout main; git pull --ff-only; git merge --ff-only integration/opportunity-engine-rc; git push origin main
   ```
2. **Package from clean main.**
   ```powershell
   node ops/release/package-backend.cjs --output backend-v29-<commit> --enable-production-accounts
   ```
   Record the SHA-256 of the ZIP in base64, which is the format Lambda reports. The packager verifies the handler, the account wrapper and the S3 SDK version.
3. **Rollback copy (before any change).**
   - Download V28's code:
     ```powershell
     aws lambda get-function --function-name globevoy-recommendations --qualifier 28 --query Code.Location --output text
     ```
     Fetch that presigned URL into `.cache/prod-rollback/v28.zip`, check that its SHA-256 equals `5kNIhdHg…`, and copy it to durable private storage.
   - Save the V28 configuration (environment, handler, memory, timeout) to a private file. It contains credentials, so it never goes in Git or chat.
4. **Deploy code (APPROVAL: production change).**
   ```powershell
   aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/backend-v29-<commit>.zip --query '{Sha:CodeSha256,State:State}'
   aws lambda wait function-updated --function-name globevoy-recommendations
   aws lambda publish-version --function-name globevoy-recommendations --description "main-<commit> Stage1+OE dark"
   ```
   The configuration is unchanged, so behaviour equals V28.
5. **Smoke test (about 2 minutes, no booking).**
   - `GET /api/city-registry?limit=1` with the production Origin returns 200.
   - `OPTIONS /api/generated-tour` returns 204.
   - One Toronto C$3,000 solo page returns 200, under V28's normal provider allowance.
   - Logs show no `opportunity` or `catalogue` activity, since the flags are off.

   Any error means **rollback**.
6. **Enable behaviour (APPROVAL, per flag).** These are configuration-only changes, each followed by a smoke test. Rollback is the same command with the setting removed.
   1. `FARE_MAP_VERIFICATION_STAGE1=on` with `FARE_MAP_VERIFICATION_BUDGET=20`. This is Codex's Stage 1 under the 20-send and 15 s cap.
   2. `FARE_MAP_OPPORTUNITY_CATALOGUE=on`. This needs, in addition:
      - a live-prefix catalogue (see blockers);
      - `s3:GetObject` and `s3:ListBucket` on the production role (`infra/lambda-read-iam-policy.json`).

      Without a catalogue it falls back to the regular search (`no-catalogue-for-origin`).

## Integrated release variant (owner request, Nov 30): Stage 1 and the Opportunity Engine together

The same package and the same steps 1–5 apply. Step 6 becomes one configuration change, after the validation in [INTEGRATED_RELEASE_VALIDATION_PLAN.md](INTEGRATED_RELEASE_VALIDATION_PLAN.md) passes. Each switch can still be turned off on its own.

| Setting | Value | Turns off by |
|---|---|---|
| `FARE_MAP_VERIFICATION_STAGE1` | `on` | removing it (V28 verification) |
| `FARE_MAP_VERIFICATION_BUDGET` | `20` | removing it |
| `FARE_MAP_OPPORTUNITY_CATALOGUE` | `on` | removing it (Stage 1 regular search) |
| `FARE_MAP_OPPORTUNITY_BUCKET` | `globevoy-opportunity-catalogues-216241083409` | – |
| `FARE_MAP_OPPORTUNITY_PREFIX` | `opportunities-firstrun` (temporary 24 h catalogue) | – |
| `FARE_MAP_FLIGHT_CALIBRATION` | `off` (flight learning stays disabled) | – |
| `FARE_MAP_OPPORTUNITY_BUILD` | unset (no automatic builds) | – |

Before the Opportunity Engine switch, it also needs one IAM change (APPROVAL): `infra/lambda-read-iam-policy.json` attached to the production role `globevoy-recommendations-role-tdjd59uh`, extended to the `opportunities-firstrun/*` prefix.

The temporary catalogue expires per fare. The earliest variant expires 2026-12-01 09:55 UTC, and catalogues are rebuilt manually from the workstation, at no provider cost. An expired or missing catalogue falls back automatically to the Stage 1 search (`no-catalogue-for-origin`), so expiry degrades to Stage 1, not to an error.

## Production activation record (Nov 30, 2026, ~16:35 UTC): ACTIVE

| Step | Result |
|---|---|
| Merge | `main` fast-forwarded to `6b8279c` (Codex PR #219 fee validation included) |
| V30 dark | Code `Cvs+UsFxGp3e8gi8xPcoglc1KqXD2iD2hm4XfJTCmDI=`, version **30** published. Smoke: registry 200, CORS 204, website 200, 0 log errors. |
| Toronto read | Inline policy `globevoy-opportunity-catalogue-read-toronto` on the production role. Simulation: `opportunities-firstrun/YTO/*` allowed; LON, the live prefix and any write denied. |
| Catalogue | Refreshed 16:15Z: 456 origins, verified, 0 expired. Toronto has 247 groups, valid until 2026-12-01 13:11Z. |
| Final private validation | Toronto C$4,000 couple on the reused candidate pilot (V30 plus fee guard). Catalogue used (version `…161527`), 0 evidence violations. One verified card: Toronto → Las Vegas (Hilton at Resorts World) → Dallas, Dec 14–21, **C$2,539.37** against the C$3,600 protected limit. 17 of 20 requests (Ignav 10/10 HTTP 200; Nuitée 7, of which 2 HTTP 200 and 5 cut off at the 15 s deadline). The pilot was restored to Codex's original and disarmed afterwards. |
| Activation | One configuration change via `ops/opportunities/activate-combined.cjs`. Exactly these keys changed: `FARE_MAP_VERIFICATION_STAGE1=on`, `FARE_MAP_VERIFICATION_BUDGET=20`, `FARE_MAP_OPPORTUNITY_CATALOGUE=on`, `FARE_MAP_OPPORTUNITY_BUCKET`, `FARE_MAP_OPPORTUNITY_PREFIX=opportunities-firstrun`, `NUITEE_REQUIRE_FEE_EVIDENCE=on`. `FARE_MAP_FLIGHT_CALIBRATION` and `FARE_MAP_OPPORTUNITY_BUILD` stay unset. |
| After activation | Registry 200, CORS 204, `/`, `/results.html`, `/index.html`, `/release-manifest.json`, `/scripts/trip-search.js` all 200, 0 log errors. |
| Rollback ready | Switches off: `node ops/opportunities/activate-combined.cjs --deactivate --expected-code Cvs+UsFx… --approved`. Code: version 29/28 ZIPs; `.cache/prod-rollback/v28-rollback-5kNI.zip` (hash verified) plus saved configurations. |

**Residual risk:** the guard verifies Nuitée's fee declaration. It can't prove that a property reported every charge it makes (for example a Las Vegas resort fee). The same offers were already shown by V28 with no fee check.

**Next manual refresh:** 20:00 Toronto time (01:00Z), using `bash ops/opportunities/refresh-temporary-catalogue.sh`.

## Status (Nov 30, ~15:40 UTC)

- **Done:** `main` fast-forwarded to `6a3e1f8`, a review of the deployment triggers, and the dark deploy of **V29** (code `26co8l/EfYoWzZ8bDbOaOs294dk1WKjdNNfXfC48Bzc=`, version 29 published).
  - Trigger review: on `main`, only test/validation workflows and a local CI container build run. None has AWS credentials or deploy commands, and the Amplify app has no Git connection.
  - V29 configuration is unchanged from V28 (no new switches). Smoke test: registry 200, CORS 204, website 200, 0 log errors.
  - V28 rollback: version 28 is kept, plus `.cache/prod-rollback/v28-rollback-5kNI.zip` (hash matches) and the saved configuration.
- **Next:** the fee-evidence fix ([HOTEL_FEE_EVIDENCE_FIX.md](HOTEL_FEE_EVIDENCE_FIX.md)) needs Codex review, then a merge and a V30 dark deploy (APPROVAL). Activation adds `NUITEE_REQUIRE_FEE_EVIDENCE=on` to the settings below.

## Final combined activation (validated Nov 30; see [INTEGRATED_RELEASE_VALIDATION_RESULT.md](INTEGRATED_RELEASE_VALIDATION_RESULT.md))

Activation is one configuration change after the dark deploy and smoke test. It needs **APPROVAL**.
- Production role `globevoy-recommendations-role-tdjd59uh` gets the inline policy `ops/opportunities/infra/lambda-read-iam-policy-toronto.json`. It reads **only** the validated Toronto catalogue (`opportunities-firstrun/YTO/*`).
- Every other origin gets AccessDenied on its catalogue and falls back to the Stage 1 search (`catalogue-load-error`). This keeps consumption to the validated geography with no code change. Widening it later is a policy change only.
- Settings:
  - `FARE_MAP_VERIFICATION_STAGE1=on`
  - `FARE_MAP_VERIFICATION_BUDGET=20`
  - `FARE_MAP_OPPORTUNITY_CATALOGUE=on`
  - `FARE_MAP_OPPORTUNITY_BUCKET=globevoy-opportunity-catalogues-216241083409`
  - `FARE_MAP_OPPORTUNITY_PREFIX=opportunities-firstrun`
  - `FARE_MAP_FLIGHT_CALIBRATION=off`
  - `NUITEE_REQUIRE_FEE_EVIDENCE=on` (from V30; requires stated fees, no price threshold)
  - `FARE_MAP_OPPORTUNITY_BUILD` unset
- Independent off switches:
  - Opportunity Engine only: remove `FARE_MAP_OPPORTUNITY_CATALOGUE`, which leaves Stage 1.
  - Stage 1 only: remove `FARE_MAP_VERIFICATION_STAGE1` and `FARE_MAP_VERIFICATION_BUDGET`. Note that the catalogue then uses V28 verification, which was not validated, so remove both together.
  - Full rollback: below.

## Keeping the temporary catalogue fresh (automatic builds stay disabled)

| Item | Plan |
|---|---|
| How it expires | Per fare. Each trip variant drops when its oldest fare passes 24 h. The catalogue as a whole expires at its last valid trip (current build: earliest variant 2026-12-01 09:55Z, last 12:55Z). Expired or missing means Toronto silently uses the Stage 1 search. Never an error, never a stale price. |
| Manual schedule (until automated rebuilds) | `bash ops/opportunities/refresh-temporary-catalogue.sh` at **08:00 and 20:00 Toronto time** daily (13:00 and 01:00 UTC), and once after a collector pass completes (`META#job/full-pass-worldwide.completedAt` set). Owner: the operator on shift, signed in with `aws sso login`. A missed run is safe: Toronto falls back to Stage 1 within 24 h. The script exits non-zero if the build or the Toronto verification fails. |
| Refresh | **Operator-run rebuild from this workstation**, at least every 12 h, plus once after each collector pass completes. Command: `FARE_MAP_OPPORTUNITY_BUILD=on FARE_MAP_OPPORTUNITY_FARE_RETENTION_HOURS=24 node ops/opportunities/run-after-collector.cjs --supervised --during-collector-pass --prefix opportunities-firstrun --max-calls 25000 --rcu-per-sec 200`, then `verify-catalogues.cjs --prefix opportunities-firstrun --require YTO`. Cost: about 14k DynamoDB reads (about US$0.002), about 4 min, 0 provider calls. Publication is atomic per origin and never regresses. |
| Limit | Under the 24 h cap, coverage follows the collector. A worldwide pass runs about 20 h every 2 days, so roughly 24 h after a pass ends the Toronto fares are all older than 24 h and Toronto falls back to Stage 1 until the next pass. **Expect the Opportunity Engine active for about half of each 48 h cycle.** |
| To close the gap (APPROVAL, later) | (a) Travelpayouts confirms a longer retention, which is one setting; or (b) a daily Toronto-focused collector run; or (c) an approved small scheduled build job. None is part of today's release. |

## Rollback

| Trigger | Action | Time |
|---|---|---|
| Bad behaviour after a flag change | Remove that one setting with `update-function-configuration` using the saved environment. Code stays. | under 1 min |
| Errors after the code deploy | Restore the code with `aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/prod-rollback/v28.zip`. Then restore the saved V28 configuration with `update-function-configuration`. Then `wait function-updated` and repeat the smoke test from step 5. Check that `CodeSha256` equals `5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=`. | about 2 min |
| Frontend issue | Upload the previous Amplify zip (`docs/RELEASE.md`, "Frontend rollback"). | about 2 min |

Additional rollback notes:
- **Code and configuration roll back together.** Nothing in this release changes a database schema. The only new storage is the private catalogue bucket, which production does not read unless the flag is on.
- **Alias option (APPROVAL, later):** a `live` alias with a qualified function URL would make rollback a pointer switch. It changes the public URL, so it is not part of this release.

## Blockers

1. **AWS SSO session expired** (Nov 30). Re-run `aws sso login` before the Step B build, the rollback snapshot, the pilot preflight or any deploy step.
2. **No live-prefix catalogue.** Retention is unconfirmed, so only the temporary 24 h `opportunities-firstrun` build is approved. The Opportunity Engine flag stays off in production until:
   - Travelpayouts retention is confirmed, or a 24 h live prefix with frequent rebuilds is accepted;
   - a build host exists. The collector has 913 MB and the build needs about 3 GB.

   Stage 1 can ship independently.
3. **Third pilot arm not created.** `globevoy-verification-opportunity` needs Codex's renew mechanism, the wrapper `ops/opportunities/pilot/pilot.cjs` and one time-boxed S3 read statement (AWS change, APPROVAL). Without it, live validation compares V28 against Stage 1 only.
