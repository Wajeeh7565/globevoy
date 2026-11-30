# Opportunity catalogues: provider-free dry run on live collector data (Nov 30, 2026)

**Approved scope:** Step B preparation, Session Manager access, and up to 25,000 DynamoDB reads at 200 RCU/s.

**Nothing persisted:**
- no S3 object;
- no DynamoDB write;
- no provider request;
- no production Lambda change;
- no staging;
- automatic builds off.

Only aggregate counts appear below; no fare values. Every count is a **cached estimate, not a bookable trip**: each card is still verified live before it is shown, and price-sensitivity tiers stay unvalidated.

## Execution
| Item | Value |
|---|---|
| Where | This workstation (`run-after-collector.cjs --dry-run`), with temporary credentials from the operator's AWS CLI session. Not on the collector (see "Collector machine" below). |
| When | 2026-11-30 ~11:45 UTC, during the worldwide collector pass (2,709 / 27,053 tasks); the pass was not interrupted. |
| Inputs | All 1,143 reachable origin and destination codes × 6 months, read-only (`F#` and `D#` partitions, `PI#city`); coverage complete, 0 failed reads. |
| Read cost | **13,723 calls, 14,311 RCU, about US$0.0018, 77 s** (cap 25,000 calls; 200 RCU/s pacing respected) |
| Fare rows | 1,315,467. Observed age: p10 31 h, p50 64.5 h, p90 72 h. Only 122,724 (9%) are under 24 h old. |
| Generation | Freshness rules: 267 s CPU, 59 MB gzip if stored, slowest origin 2.0 s. 24 h cap: 19 s, 2 MB. |
| Peak memory | About 3.0 GB process RSS (both variants in one process) |

## Worldwide coverage (965 eligible registry origins)
| Variant | Origins built | Skipped: no trip fits | Skipped: too few fresh fares | Destination groups (pairs / triples) | Unique destination combinations | Destinations | Countries | Region combinations |
|---|---|---|---|---|---|---|---|---|
| Freshness rules (monthly fares 3 d, daily 7 d) | **598** | 113 | 254 | 448,469 (24,453 / 424,016) | **62,694** | 355 | 73 | 13 |
| 24 h fare retention cap | 412 | 144 | 409 | 18,569 (4,476 / 14,093) | 11,747 | 306 | 69 | 13 |

The replay snapshot built 404 origins; complete live inputs build 598.

Groups by region, under the freshness rules:

| Region mix | Groups |
|---|---|
| Europe | 325k |
| Africa + Europe | 52k |
| Asia | 37k |
| Asia + Europe | 13k |
| North America | 6.1k |
| Africa + Asia | 3.2k |
| Africa + Asia + Europe | 3.1k |
| Latin America | 3.0k |
| Latin America + North America | 2.4k |
| Asia + Oceania | 1.3k |
| Africa | 1.1k |
| Oceania | 0.9k |
| Europe + North America | 23 |

## Toronto: opportunities that fit the protected 90% (cached estimates)

**Freshness rules.** Columns: groups (pairs / triples), cities, countries, groups entirely in the Americas abroad, and groups whose cached cost is at 85-90% of the entered budget.

| C$ | Solo | Solo cities / countries | Solo Americas | Solo in Best Use band | Couple | Couple cities / countries | Couple Americas | Couple in Best Use band |
|---|---|---|---|---|---|---|---|---|
| 1,000 | 0 | 0 / 0 | 0 | 0 | 0 | 0 / 0 | 0 | 0 |
| 1,500 | 0 | 0 / 0 | 0 | 0 | 0 | 0 / 0 | 0 | 0 |
| 2,000 | 1 (1/0) | 2 / 1 | 1 | 1 | 0 | 0 / 0 | 0 | 0 |
| 2,500 | 21 (21/0) | 22 / 10 | 14 | 12 | 0 | 0 / 0 | 0 | 0 |
| 3,000 | 87 (63/24) | 58 / 27 | 36 | 61 | 10 (10/0) | 12 / 3 | 10 | 8 |
| 3,500 | 329 (108/221) | 116 / 43 | 74 | 225 | 30 (30/0) | 21 / 7 | 25 | 20 |
| 4,000 | 905 (132/773) | 164 / 53 | 148 | 545 | 61 (53/8) | 36 / 15 | 45 | 48 |
| 5,000 | 1,975 (144/1,831) | 192 / 56 | 289 | 649 | 499 (116/383) | 126 / 39 | 163 | 357 |
| 6,000 | 2,180 (144/2,036) | 195 / 56 | 349 | 311 | 1,650 (137/1,513) | 175 / 50 | 302 | 839 |

**24 h cap:**

| Party | C$2,500 | C$3,000 | C$3,500 | C$4,000 | C$5,000 | C$6,000 |
|---|---|---|---|---|---|---|
| Solo | 1 | 2 | 6 | 23 | 60 | 62 |
| Couple | 0 | 1 | 1 | 3 | 11 | 52 |

There are at most 2 Americas groups at any budget. Below C$2,500, both variants have nothing for Toronto: there real prices are the limit, not the search, as the earlier work found.

Other target origins at C$4,000 solo / couple (freshness rules; 24 h cap in brackets):

| Origin | Solo | Couple |
|---|---|---|
| London | 3,634 [266] | 3,364 [209] |
| Paris | 1,664 [120] | 1,421 [98] |
| Dubai | 746 [201] | 353 [82] |
| New York | 246 [53] | 18 [7] |
| Singapore | 1,278 [48] | 970 [10] |
| Sydney | 39 [9] | 9 [1] |

## Findings that change Step B
1. **A 24-hour fare retention would make catalogues mostly empty with this collector.**
   - A worldwide pass takes about 20 h and runs every 2 days, so most fares are 24-72 h old when read.
   - Under a 24 h cap, Toronto solo at C$4,000 drops from 905 to 23 opportunities, Americas variety disappears, and a catalogue would expire within hours of a pass.
   - If the agreement sets 24 h, the catalogue design still works (the cap is one setting, and per-fare expiry is enforced at build and on read). But it then needs a faster refresh (more frequent collection or the rolling job) to be useful. **The permitted retention period is the deciding input.**
2. **Public Travelpayouts terms do not establish a period.**
   - The support pages, including the Terms of Service, refused automated access (HTTP 403).
   - The public API reference says data comes from a cache, recommends static-page use, and advises against using prices past their `expires_at`. It states no storage or retention period. Its 48-hour figure is a lookback window, not a retention limit.
   - The fare table itself already keeps these rows for 7-14 days.
   - **Needed from you:** the signed Travelpayouts affiliate agreement or a written answer from Travelpayouts on (a) the permitted retention of Data API prices and derived planning data, and (b) whether a second private store is allowed. Until then, nothing fare-derived is persisted in S3.
3. **Collector machine.** It has only about 913 MB RAM, about 530 MB free during the pass. The builder needs about 1.5-3 GB in memory, so it **cannot run on the collector** without risking the collector process, which we must not interrupt.
   - Supervised builds: run from the operator workstation, as this dry run did, with S3 writes under the builder's permissions. This needs a credential that can write the bucket: the operator's role, or an approved assume-role to the collector role.
   - Automatic builds later: a separate small job (container or Lambda with about 3-4 GB), or a larger collector instance. Both are AWS changes for later approval.
   - The prepared isolated clone on the collector (`/opt/globevoy-opportunities` at `ecd11ca`; collector checkout untouched; deploy key verified as `globevoy`) is kept for code distribution only.
4. **Per-fare expiry** is enforced at build (expired fares are never indexed) and on read (variants are dropped). The catalogue expiry is capped by its last valid itinerary, so a rebuild from the same rows cannot revive an expired fare. Tests cover this.
