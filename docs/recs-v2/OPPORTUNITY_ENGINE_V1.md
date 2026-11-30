# Opportunity Engine V1: offline prototype and results (Nov 30, 2026)

Branch `opportunity-engine-v1` (from `main` at b5e8ca2). Offline only: nothing is deployed, no AWS resource was touched, no paid provider call was made, flight learning was not activated, and production V28 is unchanged. No Lambda imports the new modules.

## What was built

| File | Role |
|---|---|
| `backend/services/domain/opportunities/opportunity-engine.js` | Leg index, exhaustive 2- and 3-city enumeration with branch-and-bound, uncertainty model, scoring, diversified retrieval, Shuffle history |
| `backend/services/domain/opportunities/opportunity-world.js` | Adapter from the registry and collector data to engine inputs. It reuses the optimizer's own `rows`/`eligible`/`code`/`regionFamily`/`hotelQuality` and `nightlyUsd`, so the candidate set is exactly what production may recommend. |
| `backend/services/domain/opportunities/opportunity-catalogue-store.js` | Versioned catalogue format (manifest + gzip chunks), expiry and staleness, local file backend |
| `tests/opportunities/opportunity-engine.test.cjs` | 8 unit tests (registered in `scripts/run-tests.mjs`, backend group; `npm test` 79/79 pass) |
| `tests/performance/opportunity-engine-benchmark.cjs` | Engine vs optimizer on a recorded snapshot |

### Three tiers stay separate
1. **Theoretical combinations** are never materialised.
2. **Cached estimated opportunities** are the catalogue. Every leg is a real cached fare on a real date, and hotels are modelled. The manifest carries `tier: "cached-estimate-not-bookable"`.
3. **Live-verified trips** still go only through the existing Ignav and Nuitée verification (contracts untouched). The engine's output is a candidate list for that verification, never a displayed price.

### How it works
- **Leg index.** All fares from monthly partitions (`F#`, freshness 3 days, the optimizer's default) and daily rows (`D#`, 7 days), deduplicated to the cheapest per (from, to, date).
- **Enumeration** for one origin, any origin.
  - The route is origin → A → B [→ C] → origin. Each departure is a real cached date. Nights equal the gap between departures, within the city's registry stay limits and at most 10. The lead time is at least 10 days and the horizon is 6 months.
  - Destinations must be abroad (not in the origin's country) and distinct. The intercity hop must be ≤4,500 km, and the detour (path / 2 × farthest stop) ≤1.25.
  - Where the row reports flight quality: outer legs ≤2 stops and ≤30 h, intercity ≤1 stop and ≤12 h.
  - There are no mirrored or synthesized dates, and no hardcoded pairs, countries, routes or origins.
- **Branch-and-bound.** A partial trip is cut once its cost, plus the next city's minimum stay, plus the cheapest way onward or home, exceeds the catalogue cap.
- **Party.** One catalogue per origin serves every budget and party. Flights are stored per person and hotels per room. The catalogue cap is set in single-traveller terms, so it also covers any larger party at the same entered budget.
- **Hotels.**
  - Default: `nightlyUsd × Price Index levelRatio × 1.05`.
  - Without a Price Index entry: a regional estimate × 1.3 × 1.05 plus a 15% margin, and only if the city has ≥5 good hotels.
  - Otherwise the city is excluded (54 of 443 eligible cities).
- **Variants.** For each unordered destination group, the engine keeps the cheapest itinerary for each total trip length. That gives retrieval longer variants to use larger budgets well.
- **Reserve.** Spendable is 90% of the entered budget. A variant is eligible only if its cached cost for the party is ≤ spendable.
- **Uncertainty.** A `{ratios:{first,between,home}}` fixture (the flight-truth format) gives p50 and p75 multipliers per leg role. Without it, or with fewer than 5 observations per role, the catalogue is marked `cached-uncalibrated`. The engine never reads flight memory. Calibration in production stays off.
  - **robust:** p75 ≤ spendable.
  - **likely:** p50 ≤ spendable.
  - **cached-only:** only the cached price fits. These are kept, but hidden unless `includeCachedOnly`.
- **Ranking.** Fixed, documented V1 weights. They were not tuned on this data.

  | Component | Weight |
  |---|---|
  | Affordability tier | 0.25 |
  | Budget utilisation (expected price at 75-100% of spendable) | 0.20 |
  | Convenience (known stops and long durations) | 0.15 |
  | Hotel quality (`hotelQuality`) | 0.15 |
  | WOW (city-intelligence themes + registry selection score) | 0.15 |
  | Country variety | 0.10 |

  Each page is diversified by MMR (λ 0.7). The similarity measure is: same city 1, same country 0.6, same region 0.3.
- **Shuffle.** The client sends the ids of groups it has already shown (short FNV hashes of the unordered city set). They are skipped until fewer than one page of unseen groups remain. The cycle then restarts, and the response reports `cycleRestarted`.
- **Storage** (superseded by [OPPORTUNITY_ENGINE_V1_INTEGRATION.md](OPPORTUNITY_ENGINE_V1_INTEGRATION.md): S3, conditional publication, 3-day collector-aligned expiry). Original V1 design:
  - The manifest holds the version (`engine.format.builtAt.inputsHash`), `builtAt`, `expiresAt` (24 h TTL), the per-leg maximum age (7 d), counts, sizes and the calibration flag.
  - The body is gzip JSON split into ≤350 KB chunks.
  - On read, an expired manifest is rejected, and variants that have departed or have a stale leg are dropped.
  - The file backend writes the chunks first and switches `CURRENT` last, by atomic rename.
  - The proposed DynamoDB layout mirrors this: `OPP#<origin>` with sk `CURRENT` (manifest) and `V#<version>#<n>` (chunks), with TTL on old versions. A cost-based alternative is covered below.

## Validation (Nov 29 snapshot, 2,528 partitions, 249,316 fresh legs)

Settings:
- Origins: Toronto, London, New York, Paris, Dubai, Sydney.
- Budgets: C$2,000, 3,000, 4,000, 6,000 and 10,000.
- Party: solo and couple.
- Calibration fixture: Nov 28 (p50 first 1.49 / between 2.14 / home 2.06; p75 2.52 / 3.23 / 2.59).
- Optimizer comparison: production plus release settings on the same snapshot.

Reproduce:

```
node tests/performance/opportunity-engine-benchmark.cjs --fare-snapshot <snapshot.json.gz> --truth <flight-truth-calibration.json> --json out.json
```

### Unique opportunities: engine vs optimizer (solo)

| Origin | C$ | Cached groups (pairs / triples) | Plausible = robust + likely (pairs / triples) | Robust | Optimizer distinct multi-city groups built (of which synthesized dates) |
|---|---|---|---|---|---|
| Toronto | 2,000 | 3 (3/0) | 0 | 0 | 1 (1) |
| Toronto | 3,000 | 115 (78/37) | 10 (10/0) | 3 | 10 (10) |
| Toronto | 4,000 | 657 (186/471) | 109 (78/31) | 20 | 20 (15) |
| Toronto | 6,000 | 1,560 (204/1,356) | 1,238 (199/1,039) | 555 | 54 (39) |
| Toronto | 10,000 | 1,648 (205/1,443) | 1,647 | 1,611 | 55 (39) |
| London | 2,000 | 729 (424/305) | 337 (272/65) | 194 | 17 (8) |
| London | 4,000 | 4,690 (696/3,994) | 4,186 (666/3,520) | 3,444 | 48 (17) |
| New York | 4,000 | 1,111 (183/928) | 278 (121/157) | 46 | 32 (29) |
| Paris | 4,000 | 4,705 (752/3,953) | 4,008 (726/3,282) | 3,183 | 48 (12) |
| Dubai | 4,000 | 3,101 (435/2,666) | 1,940 (384/1,556) | 819 | 51 (30) |
| Sydney | 4,000 | 478 (104/374) | 289 (71/218) | 172 | 38 (22) |

Couples, at C$4,000 (plausible / robust):

| Origin | Plausible | Robust |
|---|---|---|
| Toronto | 6 | 1 |
| London | 2,641 | 1,507 |
| New York | 8 | 0 |
| Paris | 2,318 | 1,220 |
| Dubai | 235 | 32 |
| Sydney | 49 | 3 |

The full 60-row table is in the benchmark JSON.

### Findings
- **Realistic affordability is the binding limit for North America at C$2,000-4,000, not search breadth.**
  - Toronto solo C$3,000: 115 groups fit on cached prices, but only 10 survive the expected (p50) price and 3 survive p75. Couples at C$3,000-4,000 have 1-6.
  - European origins have thousands of robust opportunities even at C$3,000.
  - This matches the Toronto investigation (Codex: 278 median-scenario pairs at C$5,000; here 199 pairs plus 1,039 triples plausible at C$6,000).
- **Opportunities the optimizer misses.**
  - Recall of plausible groups is ≤15% everywhere, and usually below 2%.
  - For example, Toronto C$6,000 has 1,228 plausible groups missed, 548 of them robust. London C$4,000 has 4,174 missed, 3,432 robust.
  - The optimizer's pool is 20 by design. It explores about 10-110 distinct multi-city groups per search.
- **The two sets are largely disjoint, for a measurable reason.**
  - Of the groups the optimizer built that the engine lacks, 70-100% depend on mirrored or estimated return dates.
  - Example: Copenhagen + Krakow from Toronto has no real CPH→YTO fare 4-10 nights after the KRK→CPH flight.
  - The engine excludes synthesized dates by rule. Those optimizer trips are therefore less evidenced than they look, and are exactly the ones a live date check can reject.
- **Calibration sensitivity.** With the combined 64-observation truth set (p50 1.50 / 1.63 / 1.83) instead of the Nov 28 set:
  - Toronto C$4,000 goes from 109 to 164 plausible (robust 20 → 21).
  - London C$3,000 goes from 2,098 to 2,444.
  - The held-out Nov 29 set alone has only 4 home ratios, so the model refuses it as too small (minimum 5 per role) rather than inventing a multiplier.
  - The tiers are therefore sensitive to between-city calibration. That is why calibration stays an input and is not activated.
- **Evidence completeness** of plausible groups:
  - Dates are exact on every leg (100%).
  - Stops are known on 22-61% of legs and durations on 6-43%; only the daily `D#` rows carry them.
  - Hotels come from the Price Index for 95-100% of stops.
  - Almost no group (≤0.1%) has complete flight-quality evidence. So convenience scoring rests mostly on the 0.5 "unknown" value, and live checks must still apply the connection and duration guards.
- **Diversity and coverage.**
  - Plausible groups at C$4,000 solo span 41-154 cities, 13-54 countries and 2-11 region combinations.
  - At C$10,000 they span 166-233 cities and 57-68 countries, with up to 13 region combinations.
  - For comparison, the optimizer's pool shows at most 20 trips.
  - London C$4,000 by region: Europe 2,910, Africa+Europe 784, Asia+Europe 331, and 8 more combinations.
- **Repetition.**
  - Twenty Shuffle pages of 3 (60 cards) show 60 distinct groups whenever at least 60 plausible groups exist: 0% repetition, no cycle restart.
  - Where fewer exist (Toronto solo C$3,000: 10; couples C$3,000-4,000; Sydney solo C$2,000), the cycle restarts by design after every unseen group has been shown once.
  - The optimizer's pool of ≤20 caps distinct cards at 20.
- **Budget compliance.**
  - Every engine card fits the protected 90% on cached prices by construction.
  - After the tier fix, no shown card's expected (p50) price exceeds spendable (0 of all pages).
  - Before the fix, low-budget pages were filled with "cached-only" cards (for example 60/60 at Toronto C$2,000), and the fix exists because of that.
  - The optimizer pool never exceeds its usable budget on cached prices. Its trips use the same cached prices, so the same p50 gap applies to them, unmeasured by the optimizer.

### Runtime, memory, cost

| Origin | First legs | States visited | Groups | Enumeration time | Catalogue gzip size | Load + parse time |
|---|---|---|---|---|---|---|
| Toronto | 1,003 | 1.97 M | 1,648 | 149 ms | 174 KB | 18 ms |
| London | 2,499 | 6.70 M | 5,082 | 701 ms | 641 KB | 86 ms |
| New York | 1,939 | 2.52 M | 2,295 | 167 ms | 137 KB | 15 ms |
| Paris | 2,842 | 6.42 M | 5,233 | 756 ms | 689 KB | 75 ms |
| Dubai | 2,739 | 5.06 M | 4,623 | 344 ms | 420 KB | 51 ms |
| Sydney | 1,218 | 1.88 M | 1,081 | 146 ms | 113 KB | 11 ms |

The cap is C$10,000 solo, and no run hit the 50 M-state safety limit. Building the leg index (249 k legs, one time per build) takes about 1 s. Heap growth per catalogue is about 30-60 MB. Retrieval for one request takes 1-90 ms over the whole catalogue, because it scores every group and runs MMR on the page only.

Rough cost estimates (us-east-2 list prices, not measured on AWS):
- **Compute.** Six origins take 1.9 s single-threaded. Extrapolated to about 2,700 origins at about 0.4 s each, a full nightly build is about 18 CPU-minutes, roughly US$0.03 per run on 1.8 GB Lambda, or about US$1 per month daily.
- **Inputs.** The full read-only snapshot of every reachable origin's partitions is a few US cents of DynamoDB reads per build (see the RC review).
- **Storage.** About 0.1-0.7 MB per origin. All origins would be about 1 GB, about US$0.25 per month of DynamoDB storage. Writes are the expensive part: about 1 WCU per KB means roughly 1.1 M write units, about US$0.70 per full rebuild, or about US$21 per month daily for every origin. Recommendation: keep only the manifest in DynamoDB and put the chunks in S3 (fractions of a cent per rebuild), or rebuild daily only the origins searched in the last 30 days.
- **Reads per search.** Reads are about 45-90 read units per 350 KB chunk (eventually consistent), which is negligible. A warm Lambda should cache the parsed catalogue for its TTL.
- **Providers.** The build itself costs nothing. Live verification stays inside the existing 20-send meter. The engine only changes which candidates are sent, and it can reduce waste by sending robust candidates first.

## Limitations
- **Snapshot coverage.** The snapshot holds only the 738 origins whose partitions the optimizer read, so second and third legs from cities it never read are missing. Every count above is a lower bound. A complete read-only snapshot of every reachable city is the next measurement step.
- **Monthly partitions.** These hold one cheapest fare per destination per month, so date flexibility depends on daily `D#` rows. Those rows cover only the 30 cheapest routes per origin and expire after 7 days.
- **Calibration data.** Tiers rest on 48-64 live/cached ratio observations, mostly from Toronto, applied to every origin. They are uncertain and not validated per region or per route. The engine keeps calibration an explicit input, and production stays uncalibrated. Validating tiers against live verification outcomes (held-out analytics) is required before tiers drive anything user-visible.
- **Hotels.** These are modelled, not quoted. The Price Index level is per city, not per date, and seasonality is not applied.
- **Ranking weights.** These are V1 defaults, transparent and untuned. Their effect on conversion is unmeasured.
- **Not integrated.** There is no Lambda, API or frontend wiring and no DynamoDB writer, by instruction. Integration would make the engine a candidate source for the existing verification step, behind one default-off setting with a byte-identical replay when off.
- **Wall-clock dependence.** Runtime numbers come from one Windows laptop.
- **Optimizer mapping.** The optimizer comparison maps trace stops by city name and country. Groups with names the registry cannot match are not counted.

## Next steps (proposed, not started)
1. Record a complete read-only snapshot (every reachable origin) and rerun the benchmark for real recall numbers.
2. Measure tier accuracy offline: replay live verification outcomes from analytics against the tiers.
3. Decide on storage (DynamoDB manifest + S3 chunks) and build scope (popular origins first), then integrate behind one off-by-default setting for review.
