# Discovery 004 — Real-data validation and integration readiness

**Decision.** Shelve the date guard from [#247](https://github.com/Wajeeh7565/globevoy/pull/247) and keep `PLANNER_V2_DATE_EVIDENCE_GUARD` unset. Keep all 24 affordability slots and the four-date cap. Do not allocate experience partition slots in serving. [City intelligence #249](https://github.com/Wajeeh7565/globevoy/pull/249) is the separately reviewable candidate on main. It improves input correctness and evidence provenance. The current Toronto replay shows no customer-ranking lift for the small pilot.

## Combined Toronto evidence

The replay input was Claude’s local `gv-replay-yto-20261204.json`. SHA-256 matched the handoff README (`f10d6d964135a53afec9b9085d3b7d02c1ce2b15210bcd5e114f2a557298fed8`). At **2026-12-04 12:00Z** it contained 819 home fare rows, 7,084 fare rows from 22 other partition origins, and 2,262 Ignav rows across 27 routes. The calendar records dated observed prices and a requested maximum of one stop. It does not supply measured stops or duration. The cached rows also have neither field. The additional partition origins cannot support independent departure-origin comparisons. No data from the separate November snapshot was joined to this later cohort.

The [isolated replay source at `c3556e8`](https://github.com/Wajeeh7565/globevoy/blob/c3556e83ae880dff370fdc4827e723f02b0543ec/ops/planner-v2/discovery-004-replay.cjs) runs six matched profiles: the supplied solo C$1,500, C$2,500 and C$3,000 flexible searches, plus one flexible pair and two fixed-date searches (solo and pair). The predeclared target cohort consists of the two higher-priced supplied flexible searches and the flexible pair. Cases use identical flight data, source-aware pricing, a modeled US$72 base lodging prior, read limits and planner settings. There are no hotel or customer records. The benchmark preserves the 24 onward-origin cap, four dates per city/month where applicable, eight verification checks and 20 logical sends per search. Candidate counts sum distinct visited city sets within each query. Exact observations are fresh, directional and date-specific with no mirroring or inferred dates. They establish neither an operating schedule nor a purchasable itinerary. This is a controlled candidate and verification-planning replay, without checkout or live Lambda latency.

| Policy | Distinct candidate sets | Distinct exact two-city sets | Target cohort exact two-city sets | Exact-date two-city completions | Swaps | Requested / populated reads |
|---|---:|---:|---:|---:|---:|---:|
| Incumbent 24/0 | 129 | 10 | 6 | 69 | 0 | 400 / 323 |
| Draft date guard | 129 | 10 | 6 | 69 | 0 | 400 / 323 |
| Bounded offline regional proxy | 129 | 10 | 6 | 69 | 1 | 400 / 323 |
| 22/2 | 121 | 10 | 6 | 69 | 0 | 400 / 299 |
| 20/4 diagnostic | 118 | 10 | 6 | 69 | 0 | 400 / 288 |
| 18/6 diagnostic | 123 | 10 | 6 | 69 | 0 | 400 / 282 |
| Adaptive 0–2 | 121 | 10 | 6 | 69 | 0 | 400 / 307 |

The draft guard correctly declines the unmeasured intercity duration. The bounded refinement accepts a documented Ignav intercity observation bounded by its one-stop request filter and a maximum 1,500 km great-circle distance, strictly as an **offline screening proxy**. It retains the original fresh outbound/return, minimum stays, affordability and cheapest-single protections. It made one lower-priority alternate-date substitution in the C$3,000 search, without changing retained exact-date completions or city sets. The C$1,500 control retained 12 distinct sets and a US$542.74 cheapest modeled trip in all date arms. Both fixed-date controls held. The target cohort needed at least **7** distinct exact sets and stayed at **6**. The result supports shelving the mechanism for this supplier panel. Revisit when richer directional timings or broader route evidence are available.

### Warm and fresh-process timing

Three rotated fresh processes and three rotated repeats in the warmed process each covered all six profiles. That provides 18 measurements per arm per regime, with modes interleaved to reduce order bias. A fresh process warms during its batch. The figures measure local planner work, excluding process start, provider I/O and production cold-start effects. This is a small sample.

| Policy | Fresh-process p50 / p95, ms | Warm p50 / p95, ms | p95 overhead over incumbent, fresh / warm |
|---|---:|---:|---:|
| Incumbent | 153 / 315 | 178 / 344 | — |
| Draft date guard | 148 / 380 | 203 / 366 | +64 / +22 ms |
| Offline regional proxy | 175 / 463 | 184 / 351 | +148 / +7 ms |

The draft is within the 100 ms increment in this sample and has no breadth gain. The refinement exceeds the fresh-process p95 allowance. All date policies had identical aggregate logical sends, **109** with the old verifier and **111** with the exact FIX-3 module and prefetch model. Multi-city appearances among the first two planned slots increased **5 → 7** with FIX-3 for all three policies. That is queue ordering, with no claim about live completion or conversion.

### Gateway decision

Adaptive intake had 16 fewer populated read keys and eight fewer total city sets than 24/0, with the same exact itineraries. All **69** exact two-city completions in this replay touched the same already-loaded Ignav overlay. Allocating scarce new partitions moved budget away from populated origins; it could not extend that overlay or add enough independent onward/return evidence. No branch here lost a retained baseline exact itinerary, but none met the protected allocation gate of preserving those itineraries **and** adding exact sets. This differs from Discovery 002’s synthetic evidence losses when a displaced partition was the only source for some exact legs. The useful next alternative is to measure source gaps and coverage on already-loaded calendar edges while retaining affordability reads. Use source-attributed, date-compatible evidence before treating an origin as a gateway priority. No runtime gateway change is proposed.

## City and integration

[Draft #249](https://github.com/Wajeeh7565/globevoy/pull/249) supersedes [#246](https://github.com/Wajeeh7565/globevoy/pull/246) for integration. It targets main at `edd9378` and contains no unrelated research history. It repairs PDX without colliding with Portland, Maine, preserves known zeros and neutral missing themes, keeps the current stay limits, and adds 25 directly sourced facts for 24 existing cities. In 12 paired replays (each of history, adventure, family and shopping across three budget/party profiles), the top three trips and their modeled prices, cheapest modeled offer and planned check counts were unchanged. Observed top-three tagging coverage was unchanged as well. A controlled equal-cost near-tie fixture demonstrates that each of the four evidence signals can break a tie. Sparse reachable evidence and other ranking factors dominate this cohort. Keep the conservative weight and review this chiefly as an identity/provenance improvement.

Main already includes FIX-3 through #243. The V45 release record specifies two V2 slots, 22-second verification deadline and team hotel prefetch. This comparison executes the exact FIX-3 ordering model offline and does not independently inspect production Lambda settings. In [#248](https://github.com/Wajeeh7565/globevoy/pull/248) at `bc5e70d`, Explore’s split-round-trip estimate ranks below exact directional cached and calendar observations and above moved month estimates. It has separate source/estimate metadata and a separate bounded wait and quota. Treat it as candidate planning evidence only. It cannot certify a directional observation. The city changes do not touch this precedence or the provider flags. A detached #248 tree with just the city patch passed 34 targeted city, SerpApi and FIX-3 tests. Storage/ML or display rights must come from the account-specific grant; this experiment does not add persistence, requests or permissions.

## Regression checks

The stock `npm test` run on #249 passed all 109 commands across five groups. Two earlier Windows runs stopped in different test workers. Both affected files passed independently on main and on the city branch, and both passed in the completed full run. The direct city and FIX-3 run passed 20 tests. The date guard passed five direct tests in the replay branch, including fixed-date parity and the fare evidence states. The detached #248 compatibility run passed 34 targeted tests with provider fixtures.

## Release recommendation and reproduction

- Keep the two discovery experiments disabled. No current-main runtime PR for the shelved guard or gateway allocation. The date PR can serve as historical review evidence.
- Review #249 separately against unchanged strict-budget and location identity controls. Maintain the deployed V45 settings through the owner’s existing release process.
- Keep SerpApi inactive and maintain its separate evidence class. Require explicit written use scope and the separate release checks before activation.

Check out `c3556e83` in a separate replay worktree. Run these commands there with the authorized local handoff path.

```sh
node ops/planner-v2/discovery-004-replay.cjs "<local-handoff.json>" repeat
node ops/planner-v2/discovery-004-replay.cjs "<local-handoff.json>" city "<city-PR-worktree>"
```

No raw supplier data, query payloads, hotel records or customer state were committed. No deployment, activation, merge or paid requests were made.
