# GV-HYBRID-BENCHMARK: six engines, offline simulation (3 December 2026)

> **OFFLINE SIMULATION.** Every market price, provider response, live check and provider latency here is synthetic.
> - This is not recorded evidence and not a live measurement.
> - It supports no claim of production improvement.
> - The only evidence for Week 1 is the recorded worldwide Week 1 benchmark in `GV_REC_CHECKPOINT_1.md`.
> - No live supplier call was made.

## What was run
- **Script:** `node tests/performance/hybrid-benchmark.cjs --save hybrid-full`. The output is in `.cache/benchmark/hybrid-full.json` and is not committed.
- **Real code:** the optimizer, SerpApi client and adapters, `providerPlan`, the discovery source, the calendar matrix and `price-basis`.
- **Simulated:** the data and the live check.
- **Searches:** 64 per engine, about 3 minutes in total.
  - Origins: YYZ, YVR, JFK, LHR, LHE, DXB, ADD and BOS.
  - Budgets: C$800, 1,500, 2,500, 4,000 and 10,000, for one adult.
  - Couples and families (2 adults, 2 children) at C$2,500, 4,000 and 10,000 for the first four origins.
- **Engines:** each one is also run a second time on drifted provider data, to measure consistency.
- **Market model:** independent of every source (described in the script header).
  - **Live check:** prices every leg at the market price on its date × the party's fare units, plus the existing hotel truth model.
  - **Explore and Deals:** available for YYZ, YVR, JFK and LHR only, as a scenario.

| Metric | existing | week1 | +Explore | +Deals | +calendar | hybrid |
|---|---|---|---|---|---|---|
| Searches with a trip (availability) | 0.83 | 0.83 | 0.83 | 0.83 | **0.86** | **0.86** |
| Full page (3 trips) | 0.81 | 0.81 | 0.80 | 0.81 | 0.83 | 0.81 |
| Feasible trips per search | 2.47 | 2.47 | 2.45 | 2.47 | 2.53 | 2.52 |
| Multi-city share of shown | 0.63 | 0.63 | 0.65 | 0.63 | 0.62 | 0.63 |
| Distinct countries per search | 3.87 | 3.87 | 3.79 | 3.92 | 3.82 | 3.82 |
| Budget use, mean (live ÷ budget) | 0.63 | 0.63 | 0.63 | 0.63 | 0.62 | 0.63 |
| Budget use in 70–100% | 0.43 | 0.43 | 0.44 | 0.46 | 0.41 | 0.43 |
| Price error median, estimate vs live | 0.13 | 0.13 | 0.11 | 0.12 | 0.16 | 0.15 |
| Price error p90 | 0.27 | 0.27 | 0.28 | 0.25 | 0.25 | 0.25 |
| Stops per leg | 0.03 | 0.03 | 0.03 | 0.04 | 0.05 | 0.05 |
| Legs over 14 h | 0 | 0 | 0 | 0 | 0.01 | 0.01 |
| Legs from discovery sources | 0 | 0 | 0.08 | 0.05 | 0.29 | 0.34 |
| Live-check failure rate | 0.39 | 0.39 | 0.39 | 0.39 | 0.38 | 0.38 |
| Consistency (Jaccard, run vs drifted rerun) | 0.23 | 0.23 | 0.25 | 0.24 | 0.25 | 0.25 |
| Availability, family | 0.67 | 0.67 | 0.67 | 0.67 | 0.75 | 0.75 |
| Availability, C$800 | 0.13 | 0.13 | 0.13 | 0.13 | 0.25 | 0.25 |
| Ignav requests per search | 11.2 | 11.2 | 11.2 | 11.2 | 11.8 | 11.9 |
| Nuitée requests per search | 7.1 | 7.1 | 7.2 | 7.2 | 7.7 | 7.8 |
| SerpApi requests per search | 0 | 0 | 1.81 | 0.69 | 0 | 2.50 |
| Calendar requests per search (amortised over 1,000 searches) | 0 | 0 | 0 | 0 | 0.23 | 0.23 |
| Estimated API cost per search (USD) | 0.022 | 0.022 | 0.050 | 0.033 | 0.024 | 0.062 |
| Modelled latency p50 / p95 (s) | 12.2 / 12.3 | 12.1 / 12.2 | 16.8 / 17.4 | 13.1 / 13.3 | 12.2 / 12.4 | 16.7 / 17.2 |

## Reading it
- **Week 1 = existing here.**
  - The Week 1 flags act in the page and verification layer (`generated-tour.js`: dedupe, stable results, member fill, layover rule), which this optimizer-level harness does not run.
  - Week 1's evidence is the recorded worldwide benchmark and the layover-rule tests. It is not this table.
- **Calendar:** the largest simulated gain.
  - Availability rose from 0.83 to 0.86, at C$800 from 0.13 to 0.25, and for families from 0.67 to 0.75.
  - Per-date prices let the optimizer find cheaper dates within budget. The cost is small: about US$0.0016 per search, amortised.
  - The median price error is a little higher (0.16 against 0.13), because it plans closer to the cheapest days.
- **Explore and Deals:** add destinations and a slightly lower median error, but no availability gain in this model.
  - **Cost:** about +US$0.03 per search at the worst case of no SerpApi cache hits. Cache hits at volume reduce it (the hybrid design assumes 35% at 1,000 searches).
  - **Latency:** Explore adds about 4.5 s (see the first risk below).
- **Ranking:** budget use and live failures barely move. Discovery changes *which* candidates exist, not how trips are ranked or verified.

## Risks found
1. **Explore latency.**
   - Partition reads wait for the discovery promise, so the slowest Explore region (modelled 2.6–6.5 s, capped by the 5 s deadline) is added to the search.
   - **Fix before any shadow run:** do not wait for discovery on the first reads (merge late rows into the next depth), or lower `SERPAPI_DISCOVERY_DEADLINE_MS` to about 2,500.
2. **Model limits.**
   - Synthetic market and region coverage; Explore and Deals simulated at 4 origins; no SerpApi cache; no Ignav sold-out or availability effects.
   - Price error depends on the noise assumptions.
3. **Consistency (about 0.23–0.25)** reflects provider-data drift between runs at the optimizer level. Week 1's stable-results seed acts later in the pipeline.

## Recommendation (engineering, not a production claim)
- Prioritise the Ignav calendar: integrate the confirmed flexible-search fields, then shadow it.
- Then run Explore in shadow after fixing the latency risk.
- Keep Deals as supplementary and for Surprise Me.
- Validate each step with a live shadow measurement before any claim.
