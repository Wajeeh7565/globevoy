# GV-AVAILABILITY-001: intelligent fallback and empty-search recovery (Nov 30, 2026)

Branch `gv-availability-001` (with Codex PR #220 merged), built on production V30 (`main` at `6b8279c`) plus the integration-branch operator tools. This is one focused change.
- **Backend:** behind the new switch `FARE_MAP_FALLBACK_TIERS`, **off by default**. Off, it behaves exactly as V30; the full test suite runs with it off.
- **Frontend:** the Shuffle fix needs an Amplify upload to the existing app.
- **Analytics:** the outcome tracing is always on when analytics is on. It records codes and counts only.

Nothing in this document has been deployed. No paid provider calls were made and staging was not used.

## What production showed (Codex's read-only investigation, 12:18 Toronto time)

| Case | Cause |
|---|---|
| C$1,600 solo, empty | Single-city fallback: Warsaw's live flights cost C$1,449, over the C$1,440 protected budget. Nashville's hotel request was cancelled at the 15 s deadline. Only 2 of 10 candidates were checked. |
| C$2,000 Mexico City + Guatemala City, then Shuffle empty | The pool had **one** complete multi-city trip and 19 singles. On Shuffle, Phuket's flights alone were over budget, Frankfurt failed on total, and Yerevan was cut off by the deadline. The rigid rules left nothing else to try: C$2,000+ was multi-only, domestic singles were excluded, and the guest page never fell back to another tier. |
| Missing from the analytics export | **Not lost.** Both rows exist (`s_8afff61a…`, `s_605e0ace…`, `main-6b8279c`). The console's CSV is one unsorted 50-row scan page of a 165-row table. |
| Shuffle traceability | Shuffle reloaded the page with a new search ID and no parent link. Non-200 responses, browser cache hits and transport failures had no record. An empty Shuffle answer was cached over the last good result. |
| Failed-route history | The deployed browser script sends `seenRoutes` but not `failedRoutes`, and the backend only returned failed routes when the catalogue was used. |

## Changes

### 1. Fallback hierarchy (`FARE_MAP_FALLBACK_TIERS=on`)
- **Order:** tier 1 international multi-city, tier 2 international single, tier 3 domestic multi-city, tier 4 domestic single, then a graceful empty result. It applies at every budget.
- **Home country:** "domestic" means a trip touching the **departure country**, taken from the registry for any origin. Nothing is hardcoded per country.
- **Toronto rule removed:** `torontoPolicy` no longer requires multi-city above C$2,000 when the switch is on. Off, the old rule stands.
- **Backups:** the optimizer adds up to 3 international singles, 2 domestic multi-city trips and 2 domestic singles, all from trips the same search already found (`fallbackBackups`).

### 2. Verification scheduling (same 20-request cap and 15 s deadline)
- **Order:** checks run in tier order. A realistic-fit ordering within a tier is available (`FARE_MAP_FIT_FLIGHT_MARGIN`, default 1, which keeps pool order). Offline, a margin of 1.25 traded a solo multi-city card for a couple card, so it stays off until live data settles it.
- **Guest pages, bounded parallel:** the first round checks the best international multi-city trip together with the best lower-tier backup.
- **Provisional hold:** a lower-tier trip that passes while higher-tier trips remain unchecked is held. Higher tiers are still tried; the held trip is shown only if none of them passes. International multi-city stays preferred.
- **Reserve rule (guest and Toronto pages):** before the first card, the scheduler checks a lower-tier trip now if the requests left after the head would not cover it, or if half the deadline is gone after a failed round.
- **Admission:** spare slots take the best remaining tier first, so a cheaper single never uses the requests a multi-city check needs. A lower tier is admitted only when nothing better fits.
- **No late starts:** no new check starts with less than 6 s of the deadline left (`FARE_MAP_MIN_CHECK_MS`).
- **Caching:** the existing Ignav shared and memory caches and the Nuitée request cache still apply. No new cache was added.

### 3. Search Again, Shuffle and analytics: Codex PR #220 (`eb15f2e`), integrated

One implementation of each part, Codex's. My earlier duplicates were removed: the frontend Shuffle cache, the Node exporter, and the analytics outcome fields.
- **Failed-route history** (shared backend handoff `a31396c`): applied at queue construction for both candidate sources, by unordered destination group. `poolFailedRoutes` is always in the pool envelope. Supplier errors and our own limits are never listed.
- **Frontend:**
  - The last successful card is kept for the same search and party; empty or failed Shuffle shows "No new verified alternative found…".
  - Live labels appear only with valid, unexpired signed evidence.
  - Only successful results are cached; `retry=1` (Search again) bypasses the cache.
  - Shuffle sends `shuffle=1` and `parentSid`.
  - "Show other trips" appears only while trips remain.
  - Versioned assets: `?v=gv-shuffle-1` on `api-client.js`, `trip-search.js` and `results.js`, released with `results.html`.
- **Analytics:** server outcomes for every response, browser outcomes through a bounded outbox, and parent links.
- **Exporter:** `python -B ops/analytics/export-searches.py`, which reads every page, newest first, with a stable cursor.
- **Tracing check:** a read-only full scan earlier found both "missing" searches (`s_8afff61a…`, `s_605e0ace…`). The console CSV had shown 50 of 165 rows.

### 4. Tests added for V31
- **Deterministic domestic fallback:** `tests/backend/verification-stage1.test.cjs` adds real Canadian registry destinations to the Toronto fixture.
  - Every international check fails: a Canadian trip is verified (tier 3 or 4) within 20 requests.
  - International passes: no domestic trip is preferred.
  - Switch off: nothing above C$2,000, as in V30.

  Writing this test exposed a gap: the 8-check limit could be used up by tier 1 and 2 failures. The fix: the last two check slots, before any card, go to tiers not yet tried.
- **Browser:** `tests/frontend/shuffle-recovery-browser.test.cjs`, in the real results page in Chromium:
  - an empty Shuffle keeps the previous trip and sends `failedRoutes`, `seenRoutes` and `parentSid`;
  - an empty answer isn't cached, Search again asks again, and a verified answer is reused;
  - a member sees 3 recommendations from one request.

  The whole browser group passes: 5 commands.
- **V30 parity (switch off):** the integrated tree with the switch off against the pinned V30 tree. **87 of 88 cases are identical** in every card, total, check outcome and Shuffle page. The exception, Toronto C$2,000 solo, shows the same Shuffle trips split differently across pages. That comes from Codex's approved change: catalogue Shuffle separates failed from seen routes.

## Offline comparison: production V30 vs this branch

**Method:**
- **Same fixtures:** fare snapshot v4, the Nov 29 Toronto catalogue (production scope), and measured live-to-cached flight ratios (`globevoy-flight-truth.json`).
- **Mocked hotels and flights:** booked hotel truth and the harness's mocked Ignav and Nuitée. **This is mocked verification, not live verification, and latency is mocked.**
- **V30 baseline:** the pinned `6b8279c` tree with Stage 1, the 20-request budget, the catalogue and the fee guard.
- **New branch:** the same settings plus `FARE_MAP_FALLBACK_TIERS=on`.
- **Cases:** Toronto at the 12 budgets; worldwide at C$1,500, 2,000, 3,000 and 4,000 for London, Paris, Dubai, New York, Mexico City, Sydney, Singapore and Vancouver. Each case is a guest page, a member page and 3 Shuffle pages.

| Scope | Party | Variant | Guest success | Empty | Member success | Member cards / search | Unique combinations | Mean budget use | In 85–90% band | Guest requests mean / max | Member requests mean / max | Shuffle: new cards / repeats / empty pages (of pages) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Toronto | Solo | V30 | 100% | 0% | 100% | 2.17 | 20 | 80.7% | 42% | 8.7 / 18 | 16.5 / 20 | 49 / 0 / 11 (36) |
| Toronto | Solo | **Tiers** | 100% | 0% | 100% | **2.33** | **22** | 80.9% | 40% | 10.7 / 17 | 17.1 / 20 | **70 / 0 / 7** (36) |
| Toronto | Couple | V30 | 58.3% | **41.7%** | 66.7% | 1.08 | 10 | 83.7% | 60% | 7.8 / 18 | 12.1 / 20 | 15 / 0 / 25 (36) |
| Toronto | Couple | **Tiers** | **91.7%** | **8.3%** | **83.3%** | **1.92** | **14** | 79.9% | 41% | 9.5 / 18 | 15.8 / 20 | **47 / 1 / 14** (36) |
| Worldwide | Solo | V30 | 96.9% | 3.1% | 96.9% | 2.34 | 64 | 74.7% | 23% | 7.4 / 18 | 17.6 / 20 | 154 / 1 / 31 (96) |
| Worldwide | Solo | **Tiers** | **100%** | **0%** | 96.9% | **2.47** | **69** | 74.5% | 24% | 9.9 / 18 | 18.2 / 20 | **205 / 2 / 18** (96) |
| Worldwide | Couple | V30 | 65.6% | **34.4%** | 71.9% | 1.38 | 44 | 75.7% | 26% | 9.4 / 17 | 14.9 / 20 | 83 / 1 / 53 (96) |
| Worldwide | Couple | **Tiers** | **90.6%** | **9.4%** | **90.6%** | **1.72** | **54** | 76.4% | 30% | 11.4 / 19 | 16.9 / 20 | **132 / 3 / 39** (96) |

Cards shown (guest and member) by tier:

| Scope | Party | Variant | International multi | International single | Domestic multi | Domestic single |
|---|---|---|---|---|---|---|
| Toronto | Solo | V30 | 28 | 10 | 0 | 0 |
| Toronto | Solo | Tiers | 28 | 9 | 0 | 3 |
| Toronto | Couple | V30 | 11 | 9 | 0 | 0 |
| Toronto | Couple | Tiers | 12 | 20 | 0 | 2 |
| Worldwide | Solo | V30 | 85 | 21 | 0 | 0 |
| Worldwide | Solo | Tiers | 87 | 24 | 0 | 0 |
| Worldwide | Couple | V30 | 45 | 15 | 2 | 3 |
| Worldwide | Couple | Tiers | 47 | 30 | 0 | 7 |

Toronto guest card by budget (M = multi-city, S = single, i = international, d = domestic, – = empty):

| C$ | 1,000 | 1,500 | 1,600 | 2,000 | 2,250 | 2,500 | 2,800 | 3,000 | 3,500 | 4,000 | 5,000 | 6,000 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Solo V30 | Si | Si | Si | Mi | Mi | Mi | Mi | Mi | Mi | Mi | Mi | Mi |
| Solo tiers | Si | Si | Si | Mi | Mi | Mi | Mi | Mi | Mi | Mi | Mi | Mi |
| Couple V30 | – | Si | Si | Si | **–** | **–** | Mi | Mi | Mi | Mi | **–** | **–** |
| Couple tiers | – | Si | Si | Si | Si | Si | Mi | Mi | Mi | Mi | Si | Mi |

**Regressions checked case by case:**
- **Guest pages:** 0 guest pages lost a card or an international multi-city trip; 13 guest searches V30 left empty now verify a card.
- **Member pages:** 2 member pages show one fewer international multi-city card (Vancouver C$4,000 solo, Sydney C$3,000 couple), and 4 show one more.
- **Budget rules:** 0 cards broke the 90% gate or the private-room rule, in both variants.
- **Request cap:** the cap held in every case (maximum 20).
- **Duplicates:** V30 showed one duplicate member card (Singapore C$4,000); the new branch didn't.
- **Domestic fallback:** it works dynamically, for example Mexico City C$1,500 → Monterrey (MX) and Vancouver C$2,000 couple → Toronto (CA).
- **Still empty:** Toronto C$1,000 couple is empty in both variants, because real prices are the limit.

**Trade-offs:**
- **Requests:** guest pages use about 2 more requests on average (8.7 → 10.7 Toronto solo) because the first round checks a fallback in parallel. Still at most 20.
- **Budget use:** mean budget use is unchanged for solo and about 4 points lower for couple, where the rescued cards are singles.

## Release (each step needs approval)
1. **Merge:** `gv-availability-001` → `main`, then package from `main` with `ops/release/package-backend.cjs`. It ships with the switch **off**: production behaviour stays V30 apart from always-on analytics tracing.
2. **Deploy backend V31:** code only, then free smoke tests, then publish version 31.
3. **Paid live validation:** a small set on the private candidate pilot, with the switch on and the 20-request / 15 s limits. Suggested cases:
   - Toronto C$1,600 solo;
   - Toronto C$2,500 couple;
   - a Toronto C$2,000 solo Shuffle after a successful first page.
4. **Activate:** `FARE_MAP_FALLBACK_TIERS=on`, one setting. Turning it off restores V30 scheduling.
5. **Frontend:** build the production package from `main` (`package-production.mjs`), run the ancestry check against the live manifest, then upload to the existing Amplify app. Roll back by re-uploading the previous zip.
6. **Rollback stays in place:** V30 (version 30) and V28 code and configuration snapshots under `.cache/prod-rollback/`. Flight learning stays off.

**Codex overlap:** Codex's investigation (read-only, no code) is folded in above. This branch doesn't touch Codex's pilot wrapper or fee guard.

## V31 release record (Nov 30, 2026)

| Step | Result |
|---|---|
| Codex PR #220 | Merged (`2c563c4`). One implementation each, as described in section 3. Integrated suite: 86 commands. Browser group: 5 commands, including `shuffle-recovery-browser`. |
| `main` | Fast-forwarded to `2c563c4`. |
| Backend V31 (dark) | Code `EUPfg/XyRRxmQndo3IMXVdvLvkPGMxYNleksy1ohl4Q=`, **version 31** published. Configuration unchanged: `FARE_MAP_FALLBACK_TIERS` unset (off); Stage 1, catalogue and fee guard on as in V30; flight learning unset. Smoke: registry 200, CORS 204 (`generated-tour`, analytics), website 200, 0 log errors. |
| Private live validation | Reused candidate pilot, V31 code with `FARE_MAP_FALLBACK_TIERS=on`, 20 requests / 15 s per call. Ledger `.cache/live-validation-v31-*`. 3 invocations, **15 of 60 approved requests**, 0 evidence violations. |
| Frontend | Built from clean `main` (`d4da61c9…86dd`). Ancestry PASS (contains live `0e42a9a`). Amplify app `dttux5e6ddtzb` / `main`, **job 275 SUCCEED**. Live manifest commit `2c563c4`; 70 served files hash-verified; `?v=gv-shuffle-1` assets live. |
| Rollback | Backend: versions 30 and 28, plus configuration snapshots in `.cache/prod-rollback/`. Frontend: `.cache/prod-rollback/frontend-live-0e42a9a.zip`, identical to the previous live manifest; re-upload it to the same branch. |

Live validation (the switch on only inside the private pilot):

| Case | Card | Total vs protected | Requests | Verification time | Notes |
|---|---|---|---|---|---|
| Toronto C$1,600 solo | **Halifax** (domestic single): The Sutton Place, rating 9.2, private room, fees C$11.40 stated | **C$1,080.60** / C$1,440 (75% of entered) | 5 (Ignav 4, Nuitée 1) | 9.8 s | Warsaw failed on live price and was returned as a failed route. Production had returned nothing for this search. |
| Toronto C$2,500 couple | **None** | – | 7 (Ignav 5, Nuitée 2) | 10.3 s | No international multi-city trip in the pool. The parallel first round (Warsaw; Ottawa + Halifax) failed. Not enough time was left for a second round (late-start guard), with 13 requests unused. |
| C$2,000 solo Shuffle of the existing production search (Mexico City + Guatemala City as seen) | **Moncton** (domestic single): Crowne Plaza, rating 8.5, private room | **C$1,440.97** / C$1,800 (72%) | 3 (Ignav 2, Nuitée 1) | 9.7 s | The same Shuffle in production returned no alternative. |

**Readiness:** 2 of 3 cases produced a qualifying card where production returned none; no safety or evidence failure. Open points:
- **Couple case:** C$2,500 couple stayed empty. Live checks take about 10 s each, so only the first parallel round fits in 15 s. A wider first round for guest pages (three candidates within the 20 requests) is the evident next step. That is a scheduling change and would need one more approved live call.
- **Budget use:** both cards are at 72–75%, below the 85–90% Best Use band. The hotel upgrade step had little time left.
- **Activation:** `FARE_MAP_FALLBACK_TIERS=on` is one setting; removing it restores V30 scheduling. It awaits owner approval.

## V32 release and fallback-tier activation (Nov 30, 2026, ~20:15 UTC): ACTIVE

**Change (`85b4d3e`):**
- With `FARE_MAP_FALLBACK_TIERS=on`, the guest first round checks up to three trips together (`FARE_MAP_GUEST_FIRST_ROUND`, default 3, range 2–3): the head, the best realistic lower-tier fallback, and a third trip.
- When international multi-city looks weak, the third trip is a second realistic fallback from another tier. "Weak" means the head is not a realistic fit, or it is the only realistic trip in its tier.
- Otherwise the third trip is the same-tier realistic trip planned to use the most budget, chosen from the next three. This is the same rule as the guest order.
- Unchanged: the 20-request cap, the admission check that sends cover a whole trip, the 15 s deadline, the late-start guard, the 90% gate, the private-room and fee guards, and member pages. Member pages already ran up to 5 checks in one batch, so supplier concurrency stays within existing behaviour.

**Offline comparison** (mocked providers, identical fixtures; V31 tiers re-run first and reproduced exactly):

| Scope | Guest success V30 → V31 tiers → V32 | Guest sends mean (max) V31 → V32 | Multi-city cards V31 → V32 | Non-compliant |
|---|---|---|---|---|
| Toronto solo | 100 → 100 → 100% | 10.7 (17) → 12.5 (17) | 28 → 26 | 0 |
| Toronto couple | 58.3 → 91.7 → 91.7% | 9.5 (18) → 12.0 (18) | 12 → 12 | 0 |
| Worldwide solo | 96.9 → 100 → 100% | 9.9 (18) → 12.2 (18) | 87 → 87 | 0 |
| Worldwide couple | 65.6 → 90.6 → 90.6% | 11.4 (19) → 12.4 (19) | 47 → 47 | 0 |

- Six of 88 guest pages changed, usually to a similar trip at a similar budget use.
  - New York C$4,000 couple went from multi-city to single-city: a 3-city third check used the requests a later multi-city check needed.
  - Sydney C$4,000 couple went from single-city to multi-city.
- The two member pages with one fewer card at C$4,000 moved that trip onto the same visitor's Shuffle page; nothing was lost.
- Mocked page latency median fell by about 25–40%. Live, checking three trips together replaces a second ~10 s round.
- An earlier variant took the next realistic trip in pool order and lowered Toronto C$5,000 solo from 86% to 78% budget use. It was fixed before release.

**Live validation:**
- One approved call, Toronto C$2,500 couple, on the reused pilot (code `9a07mXL6…`).
- Catalogue: `no-catalogue-opportunity-fits`, meaning no international multi-city trip fits a C$2,500 couple.
- The first round checked 3 trips together: Warsaw, Lisbon (international single-city) and Ottawa + Halifax (domestic multi-city). All three failed.
- Then the late-start guard stopped at 13.5 s.
- **No card, 10 of 20 requests (Ignav 7, Nuitée 3, all HTTP 200), 0 evidence violations.**
- As instructed, there were no repeat calls. The pilot was restored to Codex's original (`6KssWzzI…`), disarmed, with tiers removed.

**Production:**

| Step | Result |
|---|---|
| `main` | Fast-forwarded to `3bd979f`. Workflows only package; none deploys. |
| V32 dark | Code `59c4djbwwXeeUP4u0gHlLXcJXgZHvjBEvbEYd3BMPCk=` (identical to the pilot-tested package apart from `launch-manifest.json`), **version 32** (tiers off). Smoke: registry 200, CORS 204 ×2, `/` and `/results.html` 200, 0 log errors. |
| Activation | `ops/opportunities/activate-fallback-tiers.cjs --activate` (code-hash and revision guarded). Changed keys: `FARE_MAP_FALLBACK_TIERS=on` only. Stage 1, 20-request budget, catalogue and fee guard still on. Flight learning and automatic builds unset. |
| After activation | Registry 200, CORS 204 ×2, `/`, `/results.html`, `/index.html`, `/release-manifest.json`, `/scripts/trip-search.js` all 200, 0 log errors. Published as **version 33**. Frontend unchanged (live manifest `2c563c4`). |

**Rollback:**
- Tiers off, immediate: `node ops/opportunities/activate-fallback-tiers.cjs --deactivate --expected-code 59c4djbw… --approved`.
- Code: version 31 (`EUPfg/Xy…`) with `.cache/prod-rollback/latest-config-before-v32.json`, or versions 30 and 28.
