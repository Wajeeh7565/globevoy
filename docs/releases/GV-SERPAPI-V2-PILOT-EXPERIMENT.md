# GV-SERPAPI-V2: the nine-request activation pilot as its own experiment (proposal; nothing done)

**Status:** proposal for separate owner approval, 4 December 2026.
- No SerpApi key, secret, setting or request exists.
- The integration (PR #248) is disabled, so nothing reaches SerpApi.
- **Steps:** `GV-SERPAPI-V2-ACTIVATION-CHECKLIST.md`, sections 1–7. This document only fixes how the pilot is isolated and measured.

## 1. Why separate
Three changes can each alter Planner V2's trips:
- the flight-quality rule;
- the date pass;
- SerpApi Explore rows.

If SerpApi were switched on in the same validation as the others, its contribution could not be told apart. The pilot therefore runs alone, against a baseline taken from the same code.

## 2. Order
1. **V48 validation** (flight quality, deployed as Lambda version 48 on 4 December 2026) and, if accepted, the **date pass** (`GV-REC-V2-DATEPASS-ACTIVATION.md`). SerpApi stays off throughout.
2. **Matched baseline:** the pilot's own three searches, run with SerpApi off immediately before the pilot (the same day, ideally within the hour).
   - **Budgets:** C$1,500, C$2,500 and C$3,000, the same three as the pilot.
   - **Same search:** Toronto, 1 adult, flexible dates, balanced pace, team V2.
   - **Same code and settings:** the same Lambda version and settings as the pilot, except SerpApi. The date pass and flight quality are exactly as accepted.
   - **Reuse:** an earlier validation's searches are not a baseline unless all of these match. The V48 phases ran only C$2,500 and C$3,000, so the C$1,500 baseline must be run in any case.
   - **Spend:** Ignav and Nuitée only, approved with the pilot (at most 30 Ignav and 15 Nuitée requests for the three baseline searches).
3. **Pilot:** checklist sections 1–5, which set up the quota, secret, guard and Explore setting. Then section 6.
   - **Searches:** 3 team searches at C$1,500, C$2,500 and C$3,000, at most 3 SerpApi requests each.
   - **SerpApi spend:** at most **9 requests (about US$0.15)**.
   - **Settings:** the date pass and flight quality stay exactly as in the baseline.
4. **Rollback** (checklist section 7) right after the third search, unless the owner approves keeping Explore on.

## 3. What is measured, and against what
| Measure | Baseline | Pilot | SerpApi's contribution |
|---|---|---|---|
| Fare-book rows by source | `fareBook` | `fareBook.serpapi` | rows added; overlap with calendar or date-pass legs |
| Legs of ranked and checked trips by source | `legSources` | `legSources` | legs planned from SerpApi rows |
| Trips found / guard-feasible per shape | `shapes` | `shapes` | difference at the same budget |
| Verification order | `order` | `order` | trips that SerpApi rows moved into the first round |
| Live / planned on SerpApi-planned legs | n/a | Ignav live on the same legs | the measured ratio against the provisional 1.3 (sd 0.4) |
| Latency | total, `loadMs` | `serpapiWaitedMs`, total | added wait; pass ≤ 3 s median |
| SerpApi spend | 0 | guard counters = requests sent | ≤ 9 |

### Provider spending, accounted separately
Each provider is counted on its own, per search and in total, for the baseline and the pilot. They are never added into one figure.

| Provider | Source of the count | Cross-check | Limit |
|---|---|---|---|
| SerpApi | the SerpApi spending guard's counters | `verification.usage` and usage events; the SerpApi dashboard | ≤ 9 (pilot only; 0 in the baseline) |
| Ignav | `verification.usage.ignav.sends` per search | the Ignav quota ledger (billing and daily records), read before and after each set | approved separately (baseline and pilot) |
| Nuitée | `verification.usage.nuitee.sends` per search | — | approved separately (baseline and pilot) |

- **Reported:** SerpApi requests and their estimated cost; Ignav requests and their estimated cost; Nuitée requests (count only).
- **Additional Ignav cost:** if SerpApi rows change which trips are checked, the pilot's Ignav sends can differ from the baseline's. That difference is reported as SerpApi's indirect Ignav cost, not as SerpApi spend.
- **Nuitée figures:** only counts and our own planned and live totals. Nuitée-relative percentages are not published.

**Caveat:** the baseline and pilot searches run minutes to hours apart, so calendar, date-pass and live prices can move between them. Differences in shapes and order are reported as observed, not as causal estimates. Only the SerpApi-planned legs' live/planned ratio is a direct measurement.

## 4. Pass and stop
- **Pass:** checklist section 6 (rows reach the fare book in at least 2 of 3 searches; wait and latency limits; no budget violation; guard counters equal requests sent).
- **Stop at once if:**
  - any request is refused for a reason other than the per-search cap;
  - the guard and the usage events disagree;
  - a shown trip exceeds its budget.

  Then apply rollback 1 (`SERPAPI_KILL=on`).
- **The provisional 1.3 ratio** changes only after more SerpApi-planned legs have been measured. Nine requests are a check, not a calibration.
