# Independent review: release candidate `codex/recs-integrated` @ 78697ba (Nov 30, 2026)

Reviewer: Claude (owner of flight price memory). Read-only review in a separate worktree; no merge, deployment, AWS change or paid request. Inputs: the branch, `docs/recs-v2/RECS_INTEGRATED_RELEASE_CANDIDATE.md`, a rerun of its base replay, and an exhaustive enumeration on the Nov 29 snapshot.

## Verdict
**Not ready for the public target. Ready for the proposed isolated candidate test once four prerequisites are met** (IAM, TTL, provider retention, a spend allowance). The code itself shows no critical defect: the full suite passes here (80 commands), the base replay reproduces (member pages with a card 25/26, three-card 14/26 vs the document's 13/26, within the real-time deadline's variance), and learn mode stays inert for recommendations. Two pre-release fixes are worth making first; everything else is a measurement item for the live test.

## 1. Integration, verification limits, budget protection, flight learning
- **Flight learning is integrated as specified.** One recorder per search in the wrapper; `observe(candidateTour, checkedTour, party)` right after the Ignav check and before the confirmed-flight budget gate and hotel pricing, so rejected trips are learned; skipped when the verification signal is aborted (no learning from cancelled quotes); `flush` (300 ms cap) and `diagnostics.flightMemory` as designed; zero flight-memory queries in learn mode. The core has one caller (the wrapper), so the recorder is always present.
- **Verification limits** (Toronto, CAD, C$1,000-4,000 only): 15 s deadline starting after planning, capped by the Lambda's remaining time minus 700 ms; one shared 20-send meter for Ignav and Nuitee with per-send blocking and abort signals passed into both adapters; cache events recorded. Sound.
- **Budget protection** is stricter than v28: the card must fit `floor(entered x 0.9)` in CAD minor units on the exact quoted lines, and the display-budget check still applies; flights alone above the protected amount are rejected before any hotel request (saves Nuitee sends).
- **Private rooms**: `requirePrivateRoom` accepts an offer only if its room name contains an English keyword (room, suite, studio, king, double...). Legitimate private offers named "Standard", "Deluxe" or in other languages are rejected as hotels-not-all-live. The replay cannot show this (synthetic room names). **Risk to availability; measure in the live test** (see fixes).
- **Minor**: if the core throws, the wrapper skips the flush (writes already started usually still complete). Use try/finally.

## 2. Fewer three-card member pages and less diversity
Confirmed mechanism, not a defect: the shared 20-send budget is spent on the lead and on checks that end in arrival/business guards or partial stays, so extras run out (C$2,750 and C$4,000 solo), and singleton-fallback inputs have fewer than three eligible routes (C$1,250-1,500). Disabling spares did not recover three-card pages, so the limit is real, not speculative spend. Diversity fell because the comparison ran with variety off and the verified pool is small and stably ranked. With variety on, `stableVisitorSeed` uses the guest ID the frontend sends (`gid`), so each visitor gets a stable pool of their own instead of one random per request (the old behaviour). Measure repeat and Shuffle diversity with variety on in the live test.

## 3. Pre-release fixes (only the necessary ones)
1. **Stage 1 has no runtime off switch.** `verificationPool: true` is always passed and `torontoPolicy` overrides `FARE_MAP_STRICT_MULTI_CITY` and the fallback setting for Toronto; deploying the code activates it, and only a code rollback undoes it. The rollback plan's "verification-only isolation" only disables learning. Either add one off setting for Stage 1 or document that rollback is version-level only (acceptable if the immutable v28 version is preserved and the route is version-pinned).
2. **Private-room rule**: add a safer basis than English room-name keywords (Nuitee room/occupancy metadata where present, or accept offers that are not flagged shared), or at minimum count rejections by reason in the live test with a stop rule.

Not blocking: flush in try/finally; per-extra send admission after the lead (the document's own suggestion).

## 4. AWS IAM, TTL, storage cost, retention
- **IAM**: the learn path needs `dynamodb:BatchWriteItem` on `globevoy-fare-map` for the function's actual role (documented in docs/GV-FAREMAP.md, unverified: the AWS session was expired during both reviews). If a leading-key condition exists, it must allow `FLOBS#*`. Blocking prerequisite; read-only check.
- **TTL**: items carry epoch seconds in `ttl` (+45 days); the table's TTL must be enabled on `ttl` (the D# rows rely on it already). Verify with `DescribeTimeToLive`. Deletion is asynchronous (typically within days), so retention commitments should be stated as "about 45 days plus TTL lag", and backups/exports considered.
- **Cost**: the document's estimate (~5-6 writes per search, ~265 bytes per item, about US$0.10-0.12/month in writes at 1,000 searches/day plus negligible storage) is consistent with mine. Note that repeated identical puts still cost a write unit even when deduplicated.
- **Retention**: each observation stores the Travelpayouts cached fare (denominator) and the Ignav live price, with route/date and no booking tokens or personal data. Confirm affiliate terms for keeping both for 45 days. Nuitee stay prices are not stored by flight memory. Blocking prerequisite (contractual, not technical).

## 5. Controlled live test and rollback
Sufficient as a safety smoke test, with two additions: (a) record hotel rejections by reason (private-room rule) and stop if private offers are rejected; (b) state explicitly that full rollback is version-level (repoint to the preserved v28 version) because Stage 1 has no setting. Four matched pairs (8 page calls, candidate capped at 80 dispatches) are enough to check safety and observability, not availability or utilization, as the document says.

## Opportunity discovery beyond the bounded optimizer (feasibility, nothing built)
Three tiers must be kept apart:
- **Theoretical combinations**: any origin -> A -> B -> origin from the registry; enormous and meaningless without fares.
- **Cached estimated opportunities**: combinations whose every leg has a cached fare on compatible dates and whose estimated total (cached flights + modelled hotels) fits the budget.
- **Live-verified bookable trips**: those that pass the live flight and hotel checks; costs paid requests per trip.

Measured on the Nov 29 snapshot for Toronto, 1 traveller, 2-city trips abroad, real cached dates only, stays 2-10 nights (a lower bound: the snapshot holds only the 738 cities the optimizer itself read):

| C$ | affordable on cached prices: city pairs (cities, country pairs) | plausible with calibrated flights (x1.50 first / x2.17 between / x2.10 home, Nov 28 ratios) | distinct 2-city routes the optimizer built |
|---|---|---|---|
| 2,000 | 15 (20, 15) | 1 | 1 |
| 3,000 | 175 (90, 136) | 17 | 23 |
| 4,000 | 458 (122, 288) | 119 | 23 |

So at C$2,000-3,000 the limit is real prices, not the search; at C$4,000 the bounded beam (about 23 routes, pool 20) leaves roughly 100 plausible pairs unexplored, and the gap grows with budget. "Hundreds of distinct combinations per origin and budget" exist on cached estimates from C$3,000-4,000, but only a fraction survive realistic pricing.

How to measure missed routes properly:
1. Record complete fare partitions for every city reachable from the origin (not only those the optimizer read): read-only, about 2,700 origins x 6 months, a few US cents of DynamoDB reads per full snapshot.
2. Enumerate offline per origin x budget (2- and 3-city, date-compatible, stay rules, strict multi-city and abroad rules) on cached prices and on calibrated prices (flight memory, once learned).
3. Report recall: the share of enumerated plausible trips the optimizer builds, plus coverage by country pair and region, over budgets and party sizes.
4. Validate the calibrated tier against live outcomes from analytics (a held-out period), so "plausible" is measured, not assumed.

Architecturally this points to a precomputed candidate catalogue per popular origin x budget band, built offline from collector data at no provider cost, ranked with calibrated prices and verified on demand within the existing send limits. That is consistent with the earlier recommendation, and it should follow learn-mode evidence rather than precede it.
