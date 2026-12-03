# GV-REC-V2: dark deploy, team shadow smoke, team hands-on testing

Accelerated controlled testing, as the owner asked on 3 December 2026. There is no multi-day public shadow. V2 ships dark (every flag off), then turns on **only for verified team accounts**. V1 stays the engine for everyone else and V2's fallback for the team.

Every step marked **APPROVAL** needs the owner's go-ahead in chat. The USD 10 Ignav dashboard limit stays as it is.

## Team-only activation (how it is secured)
- **Settings:**

  | Setting | Values | Meaning |
  |---|---|---|
  | `PLANNER_V2_TEAM_MODE` | off (default), `shadow`, `on` | What a verified team account gets |
  | `PLANNER_V2_TEAM_SUBS` | comma-separated SHA-256 hex | One entry per team account's Cognito `sub`, from `node ops/planner-v2/team-sub-hash.cjs <sub>`. Plain subs are ignored, so the setting never lists account ids |

  `PLANNER_V2` (everyone) stays unset, which means off.
- **The backend decides.** It verifies the request's production Cognito access token itself: the RS256 signature against the pool's published keys, plus issuer, client, scope and expiry (`production-cognito-auth.verifyAccessToken`, already used for analytics). Then it checks the hash of `sub` against the allowlist.
  - **Nothing the browser sends can turn V2 on by itself:** no header, query parameter or flag.
  - **Falls back to the global setting (off):** a missing, forged, expired or non-team token, or a verification timeout (1.5 s).
- **The browser opt-in only decides whether the token is sent:**
  - **Turn on:** visit the site once with `?gvteam=v2` while signed in. That sets `localStorage['globevoy.v2team']`, and the browser then sends the sign-in token with trip searches.
  - **Turn off:** `?gvteam=off`.
  - **Other visitors** send no token and get no extra CORS preflight.
- **Per request only:** a team search never changes what anyone else gets. Results are not cached across requests, and a test covers this.
- **Where to see it:** `diagnostics.plannerV2` (with `team: true`) in the response, and `planner-v2` log lines with `team: <12-character hash prefix>`.

## Readiness facts (read-only, 3 December 2026, 12:36 UTC)
- **Production:** `$LATEST` = V41 (`main` 5923702), CodeSha256 `mdyQZPWv…75A=`.
  - **Settings:** 57 keys, and no `PLANNER_V2*` key.
  - **Size:** 1,769 MB, 90 s timeout.
  - **Function URL:** `AuthType NONE`, no AWS-side CORS (the handler answers preflight and already allows `Authorization`).
- **V41 baseline, last 24 h:**
  - 256 invocations;
  - duration p50 8 ms, p95 17.0 s, maximum 28.2 s;
  - **maximum memory used 398 MB**;
  - 0 errors.
  - The only `ignav-quota-unavailable` lines are from the 08:33–08:34 incident.
- **V2 memory:** the synthetic worldwide run grew the heap by up to 540 MB, so the expected peak is under 1 GB against 1,769 MB.
- **Opportunity Engine:** `FARE_MAP_OPPORTUNITY_CATALOGUE` is present in production, so V2's fallback is the current engine *including* the Opportunity Engine path.
- **Release candidate (superseded by the record below):** `rc/v2-dark` (local, not pushed) = `main` 5923702 + `feat/v2-integration` e4e246f, merged cleanly.
  - **Package:** `.cache/v42-rc-3c8d2eb.zip`, built with production accounts.
  - **CodeSha256:** `GlEqhtBtr0v1U8MLUx2fM/M4CLZoK5XMGGeAB8mA16w=`.
  - **Rebuild from merged `main`** before deploying. The hash will differ, and the merged one is the one to record.

## Progress record

| Step | Status | When (UTC, 3 Dec 2026) |
|---|---|---|
| 1. Merge #229–#238 | **Done** (owner approved): merge commits, `main` = da87f29 | 12:43–12:53 |
| 2. Package from `main` | **Done**: `v42-da87f29.zip`, 4,506 files, production accounts included, handler `src/lambda.handler` | 12:54 |
| 3. Deploy dark | **Done** (owner approved): **version 42**, CodeSha256 `596oS6IOFQGcUxWETqolKLcXeFcAH1eqXFWtcQrcNiA=`, revision-guarded upload; settings unchanged (57 keys, no `PLANNER_V2*`) | 12:55 |
| 4. Dark smoke | **Pass** (owner approved, 1 paid search) | 12:55 |
| 5. Team shadow (settings) | **Applied** (owner approved, owner's account only): `PLANNER_V2_TEAM_MODE=shadow`, `PLANNER_V2_TEAM_SUBS` = 1 hash (the owner's production Cognito account, looked up by email in `us-east-2_gr7p2ySyA` and hashed locally; the sub was never printed), `PLANNER_V2_DEADLINE_MS=4000`. Revision-guarded; 60 keys, none lost, all others unchanged; code still V42 | 13:24 |
| 6. Frontend | **Done** (owner approved; owner uploaded to Amplify): `globevoy-frontend-main-da87f29.zip`, ZIP SHA-256 `c3b5401c…6f7de1`, built from `main` da87f29. Ancestry PASS (contains live 9555f36). Only source change: the team opt-in in `runtime/api-client.js`. Verified live: manifest commit da87f29 (same build), **508/508 files match** their SHA-256; home, results, multi-city, booking and React pages 200; `www` 301 to the apex; no console errors on results; non-opted-in visitors send no token | 13:27 build, verified 13:30 |
| 5. Team shadow (searches) | **Pass**: owner's 3 searches (13:32–13:35) plus one more request from the same account; 4 V2 shadow runs, all `team`, `ok`, 0 errors | 13:32–13:35 |
| 7. Team hands-on | **On** (owner approved, owner's account only): `PLANNER_V2_TEAM_MODE=on`, revision-guarded; 60 keys, none lost, all others unchanged; code still V42; preflight 204 afterwards. Rollback: set `shadow` or `off` | 13:40 |

**Dark smoke results (step 4):**
- **Preflight:** 204; allows `Authorization`; origin `https://globevoy.com`.
- **Search:** 200, 2 trips, both from the current engine (`fare-map-beam`), no `plannerV2` in the response, 16.3 s at the client.
- **Logs:** 2 invocations, 0 errors; search duration 16.0 s (V41 24 h p95: 17.0 s); peak memory **316 MB** (V41: 398 MB) of 1,769 MB; no `planner-v2` lines.
**After the shadow settings (free checks, 13:25):** preflight 204 and still allows `Authorization`. Since the V42 deploy: 56 invocations, 0 errors, p95 16.0 s, maximum 16.5 s, peak memory 387 MB, no `planner-v2` lines (no team search yet, so guests are unaffected).
**Team shadow results (owner's account, 4 requests):**

| Request (UTC) | Input | V2 ms (load / search) | Cities searched / admissible | V2 top route, p50 (USD) | Request duration | Memory | Ignav sends (served V1 verification) |
|---|---|---|---|---|---|---|---|
| 13:32:26 | C$1,500–2,000, 1 adult | 1,424 (868 / 443) | 124 / 124 of 412 | BOG 4 days, 774 | 13.0 s | 355 MB | 6 |
| 13:33:03 | C$10,000–15,000, 1 adult | 3,267 (1,026 / 2,052) | 225 / 225 | NYC>SJU 11 days, 1,657 | 30.8 s (V1 verification hit its 25 s deadline, 0 verified, 3 Ignav HTTP errors) | 389 MB | 14 |
| 13:33:19 | C$2,000–3,000, 1 adult | 1,702 (677 / 717) | 200 / 200 | SCL 7 days, 1,266 | 17.2 s | 406 MB | 8 |
| 13:34:09 | C$4,000–5,000, 2 adults | 2,333 (762 / 1,300) | 190 / 190 | YVR>CUN 12 days, 2,242 | 16.8 s | 438 MB | 7 |

- Every V2 run: `exact-within-candidates`, not truncated, 75 partitions read with 0 failures, 12 ranked, 5–6 chosen to verify, no fallback cause.
- V2 adds no provider requests in shadow; the Ignav sends above are the current engine's live check, unchanged.
- V2's compute (1.4–3.3 s) runs in addition to the current engine for team requests in shadow.

- **Rollback, if needed:** remove `PLANNER_V2_TEAM_MODE` (or set it to `off`); code rollback is version 41 (`mdyQZPWv…75A=`), still published.

**First hands-on session (owner, 13:42–13:46 UTC, CloudWatch + analytics export):** 4 searches, 7 search requests, V2 ran on all (`on`, team), 0 errors, peak memory 512 MB, request duration 1.9–21.3 s.
- **No V2-origin trip reached the screen.** Shown trips were current-engine pool trips (Mexico City, Kingston, Lisbon).
  - V2's Punta Cana trips (2): live hotels pushed them over the protected budget.
  - V2's New York > San Juan: stopped by the 15 s live-check limit before hotels were quoted.
  - The C$2,000–3,000 search: V2 ranked 12 and planned 6 checks, but no V2 trip was attempted. The likely cause is `plannerV2Fallback: no-v2-tour` (V2 tours rebuilt over the protected budget); the log line does not record it, so this is unconfirmed.
- **Low budget (under C$1,500):** V2 `infeasible` (9 admissible cities), **guidance null** although the fallback ran 1.5–1.9 s; the current engine also returned nothing. Empty page.
- **Ignav quota refusal:** one request (13:43:4x) got `ignav-quota-unavailable` on every leg (0 sends) while a concurrent request for the same search sent 6 successfully.
- **Live flights vs plan (both engines):** confirmed flights were 1.3–2.1× the planned flight cost (CAD converted at the system's own 0.734). No run-time calibration is loaded (blocker 1).
- **Hotels:** Nuitée quotes took about 9–10 s; 7 of 12 Nuitée requests were cancelled at the deadline, so at most about 3 trips are checked per search.
- **Provider use:** 15 Ignav sends and 12 Nuitée sends across the 4 searches.

## Steps
1. **Merge (APPROVAL):** the stack in order: #229 → #230 → #231 → #232 → #233 → #234 → #235 → #236 → #237 → #238.
   - Each PR's base is the one before it.
   - Merging bottom-up into `main` and retargeting each next PR to `main` keeps the history.
   - #228 (the V41 record) is independent.
   - **Expected behaviour change:** none.
2. **Package from `main`:**
   ```powershell
   node ops/release/package-backend.cjs --output v42-<commit> --enable-production-accounts
   ```
   Then keep the V41 rollback copy; it already exists as `$LATEST` = version 41.
3. **Deploy dark (APPROVAL: production change).**
   ```powershell
   aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://.cache/v42-<commit>.zip
   aws lambda wait function-updated --function-name globevoy-recommendations
   aws lambda publish-version --function-name globevoy-recommendations --description "main-<commit> V2 dark"
   ```
   No setting changes.
4. **Dark smoke (APPROVAL: paid):** `node ops/planner-v2/smoke.cjs --phase dark --execute`. It makes 1 guest Toronto C$3,000 search, about 8–14 Ignav requests.

   **Pass:**
   - preflight 204, and it allows `Authorization`;
   - search 200 with trips;
   - no `plannerV2` in the response;
   - `--logs`: 0 errors, memory under 1 GB, duration within the V41 baseline.

   **Any failure:** roll back to V41 code:
   ```powershell
   aws lambda update-function-code --function-name globevoy-recommendations --zip-file fileb://<v41.zip>
   ```
   Or re-point to version 41's code.
5. **Team shadow (APPROVAL: configuration change).**
   - **Settings:** add `PLANNER_V2_TEAM_MODE=shadow`, `PLANNER_V2_TEAM_SUBS=<hashes>`, `PLANNER_V2_DEADLINE_MS=4000`. Make the change revision-guarded, as for the quota setting.
   - **Searches:** 2–3 team searches.
     - **Either** on the site, after step 7 or with the new frontend;
     - **or** `GV_TEAM_TOKEN=<own token> node ops/planner-v2/smoke.cjs --phase team --execute`, run by the team member in their own shell.
   - **Pass:**
     - V2 summary present, with `team: true` and `ok: true`;
     - V2 `ms` within the deadline;
     - the served result is V1's (shadow);
     - memory under 1 GB;
     - 0 errors;
     - Ignav requests per search unchanged, because shadow adds none.
6. **Frontend (APPROVAL: production website).** Release `main` through the Amplify procedure (`docs/RELEASE.md`). Customers see no change: the token is sent only after `?gvteam=v2`.
7. **Team hands-on (APPROVAL: paid team usage).** Set `PLANNER_V2_TEAM_MODE=on`.
   - **What the team gets:** V2's trips, checked live with Ignav flights and Nuitée hotels, with V1's pool as the fallback.
   - **Expected cost:** about 8 Ignav requests per team search (benchmark estimate), well inside the daily cap (670) and the USD 10 dashboard limit for tens of searches a day.
   - **Review daily:** `node ops/planner-v2/smoke.cjs --logs --minutes 1440`.
8. **Rollback at any point:**
   - remove `PLANNER_V2_TEAM_MODE`, or set it to `off`: the next request is pure V1;
   - code rollback is to version 41.

## What the team should test (hands-on)
- **Origins and shapes:** several origins and budgets, one city and multi-city, flexible and fixed dates, families.
- **Low budgets:** look for an honest explanation and budget guidance.
- **Compare each trip's estimate with its confirmed live price.**
- **Report:** route, dates, the `diagnostics.plannerV2` block (developer tools, Network, `generated-tour`) and anything wrong, with screenshots.
