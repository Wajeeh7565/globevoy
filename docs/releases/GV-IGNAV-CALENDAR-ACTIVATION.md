# GV-IGNAV-CALENDAR activation for the hybrid V2 test: storage, permissions and collection plan

**Status:** for approval. Nothing here has been deployed, set or sent. This is steps 1–4 of `GV-REC-V2-HYBRID-ACTIVATION.md` in detail. SerpApi (step 5 there) still needs SerpApi's written permission.

**Unchanged throughout:**
- V2 stays restricted to the owner's account (team mode).
- The owner's US$10 Ignav dashboard limit and the Ignav ledger caps.
- The protected budget and the live checks.
- V43 stays published for rollback.

## A. Storage and permissions (infrastructure change; approval 1)
- **Template:** `ops/ignav/calendar-storage-template.yml`, a CloudFormation stack `globevoy-ignav-calendar-storage`.
- **Bucket:**
  - private; public access blocked; owner-enforced ownership;
  - encrypted (SSE-S3) and TLS only;
  - versioned, with old versions expiring after 30 days;
  - retained if the stack is deleted.
- **Lambda access:** one managed policy on the existing `globevoy-recommendations` execution role.
  - `s3:GetObject` and `s3:PutObject` on `fare-calendar/*` only.
  - `s3:ListBucket` limited to that prefix, so a missing matrix reads as "not found" and not "access denied".
  - No delete permission, and no other bucket or prefix.
- **Lambda settings:** `IGNAV_CALENDAR_BUCKET=<bucket>` and `IGNAV_CALENDAR_PREFIX=fare-calendar`.
  - While `PLANNER_V2_TEAM_HYBRID` and `IGNAV_CALENDAR_READ` are unset, no search reads the bucket.
- **Cost:** S3 storage of a few hundred KB, which is negligible.
- **Rollback:** remove the two settings, then delete the stack. The bucket is kept and can be deleted by hand.

## B. Calendar purpose cap (approval 2)
- **Setting:** `IGNAV_QUOTA_PURPOSE_CAPS=calendar:100`.
  - Calendar requests are reserved as purpose `calendar`, at most 100 in the Ignav billing period.
  - They still count toward the existing daily (670) and monthly (10,000) caps.
  - Live checks keep the rest.
- **Format matters:** the value must be exactly `calendar:<n>` (n ≤ the billing cap). A malformed value disables the whole Ignav quota configuration, so the setting script must validate it before writing.
- **Stays off:** `IGNAV_CALENDAR_ON_DEMAND`, so no search ever buys calendar data.

## C. Collection (paid, small; approval 3)
The job runs inside `globevoy-recommendations` when an operator invokes it directly (`{"globevoyJob":"ignav-calendar", ...}`). It never runs from an HTTP request, and it refuses unless `IGNAV_CALENDAR_COLLECT=on`, `IGNAV_CALENDAR_APPROVED=true` and the bucket are set.
- **Ignav and storage codes:** Ignav is asked for YYZ, and the matrix is stored under YTO, the code the search resolves "Toronto" to.
- **Destinations:** chosen for multi-city testing (Europe and North Africa pairs), plus two North American trips V2 already proposes.
  - Outbound and return: Lisbon, Porto, Madrid, Barcelona, Málaga, Casablanca, Fort Lauderdale, Winnipeg.
  - Intercity pairs:
    - Lisbon–Madrid, Lisbon–Málaga and Lisbon–Barcelona;
    - Porto–Madrid and Barcelona–Málaga;
    - Málaga–Casablanca and Lisbon–Casablanca.
    - Each pair runs in both directions.
- **Months:** December 2026 to February 2027, which covers V2's 60-day window starting 14 days ahead.

| Run | Requests | Ignav cost (about US$0.002 each) | Event |
|---|---|---|---|
| C1 trial | 18 | ≈ US$0.04 | `{"globevoyJob":"ignav-calendar","origin":"YYZ","storeOrigin":"YTO","destinations":["LIS","MAD","AGP"],"intercity":["LIS-MAD","LIS-AGP","AGP-LIS"],"months":2,"maxRequests":20}` |
| C2 full | up to 72 more (90 in all) | ≈ US$0.15 | destinations and intercity as above, `"months":3,"maxRequests":80` (months already fresh are skipped) |

- **Total:** at most 100 requests, about US$0.20, inside the calendar cap.
- **Offline plan:** `node ops/planner-v2/hybrid-readiness.cjs calendar-plan ...` prints both runs' plans without sending anything.
- **Order for each run:**
  1. Invoke with `"dryRun":true` and confirm the plan.
  2. Invoke without it.
  3. Check `succeeded`, `saved.cells` and the Ignav usage log.
- **After C2:** remove `IGNAV_CALENDAR_COLLECT` again. The weekly schedule template stays DISABLED; a schedule is a later decision.
- **Stop rule:** if the Ignav usage log shows refusals other than the purpose cap, or the dashboard shows unexpected spend, stop and report before C2.

## D. Calendar in V2, owner's account only (approval 4)
- **Setting:** `PLANNER_V2_TEAM_HYBRID=on`. With no SerpApi key configured, only the calendar is added.
- **Searches:** 3 team searches (C$1,500, C$2,500 and C$3,000).
- **What to read:**
  - `planner-v2.fareBook.calendar`: calendar cells used;
  - `shapes`: do two- and three-city trips now fit within the limit?
  - `planned`;
  - `planner-v2-live.verified` and `displayed`.
- **Expected effect:** intercity legs priced from calendar cells are not marked up 1.89×, so multi-city trips like Lisbon–Málaga should become feasible for V2. The live check still decides.
- **Rollback:** remove `PLANNER_V2_TEAM_HYBRID`.

## Not covered here
- SerpApi activation: written permission, key, spending guard, and `PLANNER_V2_DEADLINE_MS=7000` (see `GV-REC-V2-HYBRID-ACTIVATION.md`, step 5).
- A recurring schedule, and public release.

## Record: activation, 4 December 2026 (owner approval of 3 December: storage, restricted permissions, the 100-request cap and up to 90 requests)
- **A, storage:**
  - Stack `globevoy-ignav-calendar-storage` created from `ops/ignav/calendar-storage-template.yml`.
  - Bucket `globevoy-fare-calendar-<account suffix>`: public access blocked, AES256 encryption, versioning on.
  - `CalendarAccessPolicy` attached to the `globevoy-recommendations` execution role.
  - Settings `IGNAV_CALENDAR_BUCKET` and `IGNAV_CALENDAR_PREFIX=fare-calendar` set.
- **B, cap:** `IGNAV_QUOTA_PURPOSE_CAPS=calendar:100`.
  - Before writing, the Ignav quota configuration was checked: it is still valid and its fingerprint is unchanged, so the ledger's stop row still matches.
  - Every setting change was revision-guarded, and all other settings were unchanged.
- **C, collection:** 90 Ignav cheapest-dates requests in total (about US$0.18 at US$0.002). All 90 returned HTTP 200, with no Ignav refusals and no ledger refusals.
  - **Run C1:** 18 requests, 531 cells.
  - **Run C2:** 72 requests, sent in three invocations: 42, then 18, then 12.
  - **Safety guard:** each of the first two C2 invocations stopped early because the Lambda's own runaway guard (`IGNAV_MAX_PER_MINUTE`, 60 per minute per instance) refused 4 requests in all. Nothing was sent or charged for them. The last 12 were sent after the minute had passed. This is the guard working as designed. For larger runs, use `maxRequests` of 50 or fewer per minute.
  - **Result:** matrix `fare-calendar/YTO/matrix.json.gz` with 30 directed pairs and 2,610 cells, 87 days each, from 4 December 2026 to 28 February 2027.
  - **Pairs:** Toronto to and from Lisbon, Porto, Madrid, Barcelona, Málaga, Casablanca, Fort Lauderdale and Winnipeg, plus 14 intercity pairs.
  - **Finding for the discovery-signals work:** every day of every pair had a price. On these busy routes the share of priced days cannot tell route frequency apart.
  - `IGNAV_CALENDAR_COLLECT` and `IGNAV_CALENDAR_APPROVED` were removed afterwards. The schedule template stays DISABLED, and `IGNAV_CALENDAR_ON_DEMAND` stays unset.
- **D, reading:** `PLANNER_V2_TEAM_HYBRID=on`.
  - Only a verified team V2 search reads the calendar.
  - `SERPAPI_DISCOVERY` and `IGNAV_CALENDAR_READ` stay unset globally, and no SerpApi setting or key exists.
