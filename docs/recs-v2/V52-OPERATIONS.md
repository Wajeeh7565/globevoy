# GV-REC-V2-V52: operations report (7 December 2026)

Nothing in V52 was merged, deployed or activated. No paid provider request was made, and no setting, secret or eligibility was changed. Production still serves Lambda version 50: `main` `9bfbec8`, CodeSha256 `QRMPf01P359l5g0UTitqeIeR8IvwQrQAo812Jx7DMp0=`.

## 1. Pull requests and commits

| PR | Branch | Head | CI | V52 role |
|---|---|---|---|---|
| #284 | `fix/v51-runtime-tzdata` | `2a2eb63` | green (4/4) | integrate |
| #285 (Codex) | `codex/gv-v51-archive` | `5a71f3f` | green (4/4) | integrate; supersedes #279 |
| #288 | `fix/ignav-calendar-time-budget` | `2d81903` | green on `5d654d6`; rerun pending for `2d81903` | integrate; completed in V52 (section 3) |
| new | `fix/v52-nuitee-early-stays` | `760e9b3` | not run yet | Nuitée reliability, default off (section 4) |
| new | `docs/v52-operations` | this commit | not run yet | this report, dataset validator |
| #286 (Codex) | `codex/gv-v51-experience` | `aff63c5` | green (4/4) | offline only; supersedes #278 |
| #287 (Codex) | `codex/gv-v51-admission` | `93fa7b5` | green (1/1) | offline admission reviewer |
| #278, #279 (Codex) | V50 branches | — | — | **superseded** by #286 and #285; close after Codex confirms |

**Integration trial:** branch `integration/v52-trial` at `ebc6c42`. It is `main` plus #284, #285 and #288; every merge was clean. It is not a release.

## 2. Combined regression (integration trial `ebc6c42`)

**Tests**
- `npm test`: **PASS**, 123 commands in 5 groups.
- `npm run test:repo`: **PASS**.
- Release tests **PASS**: `package-backend`, `docker-lambda-targets`, `live-ancestry`, `auth-custom-domain`, `account-build-config`.
- Branch runs: #288 backend group PASS (89 commands); Nuitée branch full suite PASS (121 commands) and backend group PASS (88 commands) after the scope change.

**Disabled features preserve behaviour.**
- The offline Planner V2 replay (4 December fixture, 5 December matrix, production settings, archive flags off) is **identical** on `main` and the trial. This covers guest and team runs at C$1,500, 2,500, 3,000 and 5,000, plus 28 time-zone offset checks.
- The guest engine (`tours/`, `live-fares/`, `fare-map/`) is untouched by the trial.
- `lambda.js` changes only the calendar job's dispatch.
- `archiveMode()` returns nothing unless the search is a verified team V2 search.

**Package (trial; not for deployment)**
- `.cache/v52-trial-ebc6c42.zip`: 4,520 files, 9,304,103 bytes.
- SHA-256 (hex) `1f1c24de2cb4f71fad9098ace0d9e4347a910882278b9552215b9f1d1d6f0295`.
- SHA-256 (base64, as the console shows it) `Hxwk3iy09x+tkJis4NnkNHqRCIIni5VSIVufHR1vApU=`.
- Handler `src/lambda.handler`; production accounts included.

### Deployment and rollback plan (needs owner approval)
1. The owner approves merging #284, #285 and #288 to `main`, in that order (`--no-ff`).
2. Rebuild from the merged `main` with `node ops/release/package-backend.cjs --output v52-<sha> --enable-production-accounts`.
3. The package must match the trial tree; `git diff ebc6c42 <main>` should be empty apart from merge metadata.
4. Record the rollback point:
   - version 50;
   - CodeSha `QRMPf01P…Mp0=`;
   - the current RevisionId;
   - the 68-key environment snapshot (values never printed).
5. Deploy with `update-function-code --revision-id <current>`, publish a version, and confirm CodeSha and settings are unchanged.
6. Bounded smoke tests:
   - one guest search at C$2,500 and one team search;
   - a calendar `dryRun` event: it must return `selected` and take no lease.
7. **Rollback** if any of these happen: a 5xx, a guest search with no trip where version 50 shows one, or an Ignav send above 10 a search. Re-deploy `.cache/v51-9bfbec8.zip` (CodeSha `QRMPf01P…`) with the revision guard, then publish.

**Not in this deployment:** the Nuitée branch (separate approval and experiment), Codex's #286 and #287 (offline), and any flag change.

## 3. Calendar collection reliability (#288, completed)

On 5 December, the AWS CLI's default 60 s read timeout re-invoked calendar runs that were still running or had been killed. That lost 108 paid results. The V52 code adds:

| Risk | Protection | Test |
|---|---|---|
| A timeout loses paid results | Saves after every round. No round starts with less than `max(20 s, IGNAV_TIMEOUT_MS + 5 s)` left | `time-budget` ×7 |
| Overlapping invocations, or a CLI retry while the run continues | **Lease** `fare-calendar/<origin>/lock.json` (conditional write; remaining time + 10 s). A second run is refused before any send | concurrent, killed run |
| Buying a finished pair-month again | **Run record** `runs/<runId>.json`. Jobs that finished (cells, empty, or refused for good) are skipped on resume. `runId` comes from the event or a hash of its jobs list | CLI retry, empty months |
| Storage failing | Two consecutive failed saves stop the run (`calendar-store-failing`). A job is recorded only after its cells are stored | storage failure, single failure |
| Quota across retries | Each request is still reserved in the Ignav ledger before sending. A killed run's reservations stay counted | quota across killed run |
| Resume | `deferredJobs` form a valid event with the same `runId` | partial completion |

**Reserve check against the real deadlines**
- Function timeout: 90 s.
- Ignav client timeout: `IGNAV_TIMEOUT_MS`, default 15 s, capped at 30 s by `ignav.js`; unset in production.
- Matrix save: about 0.1–0.4 MB to S3, under 1 s in the V51 runs.
- One round is 4 requests in parallel, so the worst case is 15 s plus the saves, inside the 20 s reserve. With the timeout at its 30 s maximum, the reserve rises to 35 s.

**Operator runner** `ops/ignav/run-calendar-events.cjs`
- Plans by default.
- `--run` invokes with **AWS CLI retries off** (`AWS_MAX_ATTEMPTS=1`, 120 s read timeout).
- At most 14 jobs an event.
- Stops on any refusal, error, stopped run, under 80% success or 0 cells.
- Writes `<event>.resume.json`.

**Deferred jobs, prepared and not run**
- 8 events of 14, `v52-deferred-001` to `-008`; 112 requests at most, US$0.224.
- Contents:
  - 56 January returns and 44 January outbounds (pilot events 005–006, including the HBE and XIY metro markets);
  - LIS→OPO for December–March;
  - March for the 8 other targeted routes.
- Run after #288 is deployed, on a day with 400 collection requests free and 270 reserved, after a 1-request health check.

## 4. Nuitée hotel verification: root cause

**Data:** 126 saved `gv-verification-invocation` records (V43–V51 searches, all audiences), 401 Nuitée sends and 394 candidate attempts. CloudWatch could not be re-queried because the AWS session had expired. `ops/nuitee/verification-timing.cjs` reproduces this from any new export.

| Finding | Evidence |
|---|---|
| Provider response time | answered sends: p50 **6.0 s**, p75 8.3 s, p90 **10.0 s**, p95 10.4 s, max **11.8 s** (354 of 401) |
| Where the timeout happens | **Search deadline, not the provider.** 39 sends (9.7%) were cancelled by the shared verification deadline. They had a median of 7.9 s left when they started. Only 8 (2%) hit the 12 s HTTP client timeout. No provider error statuses |
| Why so little time | Hotel quotes start **after the candidate's flights**: stays start p50 3.4 s, p90 **7.9 s**, p95 12.3 s into a 15 s (guest) session. Only V2 team searches prefetch hotels today |
| Sequential? | Within a candidate, yes (flights, then hotels). Across candidates, no: up to 8 Nuitée sends in flight (p50 2) |
| Repeated requests | 1 repeat in 271 stay checks in one search. Not a cost driver |
| One slow hotel blocks others? | No. Candidates verify independently, and a verified one is kept. A slow quote only blocks its own candidate (tested) |
| Eliminated candidates | 41 stopped by the time limit (29 with flights already confirmed). 13 "hotels not all live". **42 had live hotels above the protected budget** and 17 had a live total above budget: planning under-estimated hotels |
| Search outcome | 34 of 126 searches ended at the verification deadline; 27 showed no verified trip |
| Price Index in planning | **Yes:** `PRICE_INDEX_PLANNING=on` and `PRICE_INDEX_STORAGE=on`. The stay's date shape is used (clamped 0.7–1.8). Its level comes from hotel price memory (`FARE_MAP_HOTEL_PLAN=adaptive`). Nothing new is proposed beyond the permitted use |

**Strategies compared offline**
- Modelled from the observed latencies; cancelled sends are treated as censored observations.
- Mocked in `tests/backend/nuitee-stay-grace.test.cjs` on a 1:100 clock.

| Session deadline | Hotels after flights (today) | Hotels started with flights |
|---|---|---|
| 8 s | 32.2% | 60.2% |
| **15 s (guest today)** | **84.5%** | **98.0%** |
| 20 s | 92.5% | 98.0% |
| 25 s | 95.4% | 98.0% |
| 30 s | 97.9% | 98.0% |

All rows use a 12 s client limit; an 8 s client limit at 15 s gives 62.8%. **Conclusion:** keep the 12 s client timeout and the 15 s deadline, and start hotel quotes with the flights. A longer deadline buys the same result at the cost of a slower search.

### Implementation (branch `fix/v52-nuitee-early-stays`, default off, team-only)

**Controls**
- `NUITEE_EARLY_STAYS=on`, with `NUITEE_EARLY_STAYS_MAX` (default 2, range 1–4):
  - the first candidates' hotel quotes run with their flights, using the existing prefetch;
  - same send cap, deadline, request bodies and budget checks;
  - a moved check-in is quoted again, as before (bounded by the max).
- `NUITEE_STAY_GRACE_MS` (0–6000, default 0):
  - a candidate whose flights passed and which is waiting only for hotel quotes may finish after the deadline;
  - it stays within the search's remaining time, and **no new send starts**.
- `NUITEE_RELIABILITY_SCOPE=all` extends both controls beyond verified team searches. Without it, guests and members are unchanged.

**Analytics**
- `hotelOutcome` per attempt (`ok`, `timeout`, `unavailable` or `not-reached`), so a timeout is never read as "no availability".
- `staysGraceMs` and `graceUsedMs`.

**Not changed**
- Estimated accommodation is never shown as confirmed.
- Budget protection and the send cap.

**Progressive delivery** is technically possible: the function URL supports response streaming, and the page would poll or stream. It needs a frontend change and a response contract, so it is proposed as a separate task, not done here.

### Bounded live experiment (needs owner approval; team only)
- **Arms, interleaved A B C C B A:**
  - A: control;
  - B: `NUITEE_EARLY_STAYS=on`;
  - C: B plus `NUITEE_STAY_GRACE_MS=3000`.
- **Size:** 8 team searches an arm (24 in total), Toronto, C$2,500 and C$3,000.
- **Budget:** at most 240 Ignav requests (US$0.48) and 96 Nuitée rate sends (listed as free).
- **Stop at once if:** Nuitée sends exceed 4 a search, Ignav exceeds 10 a search, there is any 5xx, or p90 latency exceeds 25 s.
- **Success:** fewer `timeout` hotel outcomes and more verified trips a search, with no increase in Nuitée sends a search.
- **Rollback:** unset the variable.

## 5. Balanced archive (Codex #285): activation procedure

The local gates passed: shadow p95 +78.4 ms, team p95 +72.2 ms, peak memory up to +1.03%, 93 two-city routes against 42, and planned sends down from 20 to 18. The procedure:

1. **Production-equivalent validation (offline):**
   - run `ops/planner-v2/archive-load-replay.cjs` on the deployed package and the latest authorised snapshot;
   - use 2 workers and 8 replicates;
   - gates: p95 ≤ +100 ms, RSS ≤ +2%, sends never above incumbent, all trials pass.
2. **Shadow** (after #285 is deployed and with owner approval): `PLANNER_V2_BALANCED_ARCHIVE_SHADOW=on`, verified team only.
   - 24 team searches over 2 days, compared with paired control searches.
   - Watch planner latency, `archive` diagnostics, sends, and shown trips (unchanged in shadow).
3. **Team:** `PLANNER_V2_BALANCED_ARCHIVE_TEAM=on`.
   - 24 team searches.
   - Gates: verified-trip count not lower, distinct routes higher, sends a search not higher, p90 search ≤ +300 ms.
4. **Rollback:** set both to `off` (immediate incumbent behaviour).
   - Guests are unaffected at every step: `archiveMode` requires a verified team V2 search.
   - Keep admission, scoring and selector experiments separate.

## 6. Provider experiments (each separate, each needs approval)

| Experiment | Permissions and pricing (checked) | Requests | Cost ceiling | Prerequisite |
|---|---|---|---|---|
| **Ignav deferred calendar** | US$0.002 a successful request; errors not billed; Ignav Terms allow retention and reuse. Our cap is billing 4,750 a month (US$10 budget; US$20 unconfirmed) | 112 | US$0.224 | #288 deployed; ≤400 a day, 270 reserved |
| **AeroDataBox schedules** | Free plan excludes commercial use. RapidAPI Pro US$8 a month for 5,000 units; Direct Starter US$19 for 40,000. FIDS is 2 units a call. Terms (11 October 2026): no permanent copies, 7-day caching | 14 calls | 28 units | Owner buys a plan and sets `ADB_API_KEY`; use `--retain-days 7`; purge the 4 December sample |
| **SerpApi 9-request pilot** | Pricing page (7 December): Free 250 a month, Starter US$25 for 1,000. Only successful searches count. SerpApi retains search data 31 days. Terms restrict reproducing or exploiting the service without written permission; Free-plan commercial use is not stated | 9 | US$0 on Free, else within plan | Owner confirms commercial use and that results may be kept for comparison; operator tool only, results not stored as prices |
| **Nuitée timeout comparison** | Rate search listed as free in our integration; contractual terms are the owner's to confirm | 24 searches | Ignav ≤240 (US$0.48); Nuitée ≤96 | Nuitée branch deployed, team only (section 4) |
| **Missing Agoda mappings** | Content-feed export under the owner's Agoda partner account | 0 | 0 | Owner supplies export E342B777 (EN, built 27 November) for DAR, DJE, HGH, RMF, SCO, VTE and CAN; Xi'an stays unresolved |
| **Date pass validation** | Reads collected Travelpayouts `D#` partitions (DynamoDB, not provider calls), **but every test search is a full live search** | 16 team searches | Ignav ≤160 (US$0.32); Nuitée ≤64 | Refresh `D#` (last written 27 November; 7-day TTL) |

## 7. Gemini dataset integration

**Inventory** (read-only; in the shared notes as `gv-v52-dataset-inventory.json`, with file hashes at `9bfbec8`)
- 1,000 registry cities with stable `cityId`; 439 live-eligible; 412 Toronto markets.
- Group 1: 114, Group 2: 881, review required: 5. No conflicts between the registry and `grouped-city-foundation.json`.
- 12 airport corrections, 11 fare city codes, 8 Agoda summary keys.
- 24 cities with no time zone, 130 with no Agoda city ID.

**Authoritative runtime files**
- `unified-city-registry-1000.json`: identity, group, providers, origin and destination rules.
- `verified-city-activation-1000-668t.json`: eligibility.
- `global-destination-catalogue.json`: 9,665 catalogue destinations, airports and city codes.
- `grouped-city-foundation.json`: the Group 1 and Group 2 taxonomy.
- `provider-mappings-1000-668b.json`.
- Code tables `airport-corrections.js`, `fare-city-codes.js` and `agoda-summary-keys.js`.
- Several audits still `require` older snapshots; do not delete them.

**Working agreement**
- Nobody edits these files while Gemini works.
- Gemini submits a corrections file.
- `ops/datasets/validate-corrections.cjs` checks it read-only:
  - the city ID must exist;
  - `from` must equal the current value (stale corrections are rejected);
  - valid IANA zone and IATA code, the airport in the same country, and coordinates moved no more than 50 km;
  - known group, positive Agoda ID, and evidence and confidence present.
- Eligibility, group and low-confidence changes are routed to the owner.
- New destinations are listed as admission candidates and never applied.

**Import**
- Validate, then the owner reviews.
- One branch applies the accepted rows together with a regenerated inventory.
- `npm test`, then a replay comparison.

## 8. Codex handoff
`gv-v52-codex-handoff.json` (shared notes; no prices):
- 412 eligible markets: 293 two-way, 21 outbound-only, 97 none and 1 return-only.
- 93 markets newly covered by V51, with their status change.
- Per-month directional date counts with `validUntil`; V51 cells expire 12 December.
- **Exact gaps** per market and month:
  - 2,941 not collected;
  - 107 approved and deferred;
  - 43 collected and empty, never to be re-bought.
- The 98 dynamic destinations are **separate, under `awaitingAdmission`**. They are not eligible and must not be recommended.
- Dated Ignav cells for the targeted routes stay in `gv-v51-targeted-routes.json`, outside Git.

## 9. Blockers and owner decisions
1. **AWS session expired.** Run `aws login` before any deployment or log export.
2. **GitHub sign-in in the browser pane** (it was signed out): needed to open the V52 PRs.
3. Approve merging #284, #285 and #288, then deploying with the plan in section 2.
4. Approve the Nuitée team experiment (section 4) after its PR is reviewed.
5. Approve the archive shadow, then the team steps (section 5).
6. Confirm the Ignav dashboard budget (US$10 or US$20).
7. AeroDataBox plan and key.
8. SerpApi use rights.
9. Agoda export.
10. Price Index retention (TTL is 35 days now).
11. Codex: close #278 and #279 as superseded. Rebase only if needed: the trial merges #285 cleanly.
