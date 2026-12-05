# GV-REC-V2-V48 phase E: production destination coverage audit (Toronto)

**Status:** read-only audit, 4 December 2026. No eligibility flag, registry row or setting was changed.

**Scope:** this audit uses production's configuration: the packaged settings plus the Lambda's non-secret flags, and the deployed Lambda version 48. Codex's source review (`GV-REC-DESTINATION-COVERAGE-001-AUDIT.md`, branch `codex/gv-rec-destination-coverage-audit`) counts the same predicates under the checked-in local defaults. The two sets of counts differ for that reason; see section 1.

**Inputs (all read-only):**
- the unified 1,000-city registry (668B, active);
- the 500-city intelligence catalogue (`city-intelligence-510c.json`);
- the production eligibility predicate;
- the fare-map partitions for Toronto;
- the Agoda city summary;
- the analytics Searches table: 271 searches with `originCode` YYZ, created 28 November 2026 00:07 UTC to 4 December 2026 09:12 UTC, aggregated per city with no identifiers.

**Counting unit:** a destination is counted once per fare-market code, the code V1 and V2 price with (for example LON or PAR). There are 413 eligible markets including Toronto (YTO), so **412 destination markets**. Section 7 reconciles these counts with earlier figures.

**Dataset for Codex:** `gv-v48-destination-coverage.json`, 1,174 rows, kept in the shared notes folder outside Git. It contains:
- one row per registry city and per Toronto destination outside the registry;
- each row's exclusion reason, mapping status and Toronto outbound and return months;
- the outbound fare as a coarse band only;
- an aggregated history: candidate, checked, passed, displayed and failure reasons.

It contains no customer, user, search or session identifiers, no Nuitée data, no Price Index and no raw supplier rows.

## 1. Registry and eligibility (static)
| Step | In | Out | Excluded | Reason |
|---|---:|---:|---:|---|
| Registry `destination.eligible` | 1,000 | 1,000 | 0 | — |
| No gateway transfer | 1,000 | 947 | **53** | `requiresGatewayTransfer` (no direct airport) |
| Production-audited (`productionDestinationEligible`) | 947 | 413 | **534** | `estimate-only`: not production audited |
| Verified activation (`liveRecommendationEligible`) | 413 | 413 | 0 | on in production |
| Both providers mapped | 413 | 413 | 0 | — |
| **Eligible (V1 and V2)** | | **413** | | 412 destinations once Toronto (YTO) is removed; no duplicate market codes |

- **Local defaults (Codex):** 444 pass with verified activation off. Production applies verified activation, and its estimate-only exclusion is what removes 534 rows here.
- **500-city intelligence catalogue:** it adds city intelligence to registry rows. It does not admit cities.
- **Provider mappings for the 413 eligible cities:**
  - Travelpayouts: all mapped-static.
  - Agoda: all resolved or reconfirmed.
  - Agoda supply summary: 396 cities; 339 have at least 5 good 3–4-star hotels.
  - Nuitée has no static mapping. Its live market match (name, country, 25 km) runs at verification.
- **Across all 1,000 rows:** 130 cities lack both mappings. Their Agoda statuses are 81 with no safe market, 43 whose country is absent from the feed, and 6 unresolved or ambiguous. All of these 130 are already outside the eligible set.

## 2. Toronto identity: YYZ, YTO and YTZ
- **Partitions:** the collector writes three origin partitions: F#YTO (metro), F#YYZ and F#YTZ.
  - YTO and YYZ are near-duplicates. December 2026: 441 against 440 rows; July 2027: 21 against 21.
  - YTZ (Billy Bishop) is a smaller subset, with nothing after June 2027.
  - V2 reads YTO since the V46 origin-key fix. Reading YYZ in addition would double-count; reading YTZ adds island-airport fares only.
- **Returns:** all 331 cached returns to Toronto are keyed to YTO.
- **Registry identity:** Toronto is `toronto-ca`, code YTO, airports YHM, YTZ and YYZ. A second, ineligible registry row, `niagara-falls-ca`, carries code YYZ. Any lookup that resolves a city by the code YYZ, rather than by the airport alias, would therefore find Niagara Falls. The V2 origin resolver aliases home airports to YTO, so production searches are not affected. Any new code-based join should use the stable city ID.

## 3. Toronto fare coverage (cached fares, horizon December 2026 to November 2027)
- **Data present:** fares exist through July 2027 only. YTO months: 441, 197, 120, 102, 91, 66, 64 and 21 rows. August to November 2027 is empty.
- **Destinations:** 506 destination codes are reached from Toronto in the cache.

**Eligible markets (412), by market code:**

| Toronto fare evidence | Markets |
|---|---:|
| Outbound fare, and a return fare in at least one month | **205** |
| Outbound fare, no return fare | **44** |
| No outbound fare under the market code | **163** |
| **Total** | **412** |

Three of the 163 have outbound fares filed under an airport alias instead of the market code: Chengdu (CTU, market TFU), Göreme (ASR, market NAV) and Shanghai (SHA, market PVG). Munich also has rows under AGB. Planner V2 reads by market code, so these fares are not used for those cities. Six more have outbound fares filed under a city or metropolitan code: Montreal (YMQ, market YUL), Washington (WAS, DCA), Beijing (BJS, PEK), Reykjavik (REK, KEF), Alexandria (ALY, HBE) and Xi'an (SIA, XIY). None has a return fare. These are the seven "catalogue-trusted" codes below, apart from Belo Horizonte (BHZ), whose city is estimate-only. Planner V2 and the fare-map optimizer both read by market code, so these fares are not used either (section 8). **154 markets have no Toronto outbound evidence under any code.** They include ATL, PDX, NAP, IBZ, AGP, FAO and SVQ. These are gaps in the collector's coverage at that moment, not unreachable cities.

**All 506 fare codes reached from Toronto, by class** (fare codes, not markets):

| Class of fare code | Codes | With a return fare | No return fare |
|---|---:|---:|---:|
| Eligible market code | 249 | 205 | 44 |
| Airport alias of an eligible market (AGB, ASR, CTU, SHA) | 4 | 2 | 2 |
| Registry, estimate-only (not production audited) | 77 | 40 | 37 |
| Registry, gateway transfer (own code: BJX, CMF) | 2 | 1 | 1 |
| Outside the registry: dynamic candidate (V1 only) | 167 | 83 | 84 |
| Outside the registry: catalogue-trusted | 7 | 0 | 7 |
| **Total** | **506** | **331** | **175** |

**Six codes are shared** between an eligible market and a gateway-transfer satellite: BKK (Bangkok and Ayutthaya), YYC (Calgary and Banff), DOH (Doha and Al Wakrah), GUA (Guatemala City and Antigua), OPO (Porto and Braga) and PRG (Prague and Český Krumlov). Their fares belong to the eligible market and are counted only there.

**Point in time:** the fare snapshot was read on 4 December 2026, and expired rows were excluded. Analytics covers 28 November to 4 December. Twenty-five markets with no fare in the snapshot were candidates earlier in that week, for example Atlanta, Bologna and Cologne. Coverage moves with every collector run.

## 4. Dynamic destinations
- **Status:** `FARE_MAP_DYNAMIC_DESTINATIONS=on` in production, and the code path works. It is V1 only: V2's catalogue uses the reviewed predicate, so dynamic rows never reach V2.
- **Toronto:** 167 dynamic destinations are reached. 83 have a return fare, 59 have at least 5 good hotels, and **29 have both**. These 29 are the immediate candidates for review.

## 5. Where useful destinations are lost (Toronto search funnel)
The figures below combine the static audit with the 271 Toronto searches in analytics. Analytics stores each search's top 20 candidates only, so stages before that point are bounded rather than counted.

| Stage | Loss | Evidence |
|---|---|---|
| Registry eligibility | 534 estimate-only + 53 gateway cities | Section 1 |
| Missing Toronto fare | 163 eligible markets with no fare under the market code (154 with no evidence under any code; section 8) | Section 3 |
| Missing return | 44 eligible markets with an outbound fare and no return fare | Section 3; returns are never mirrored |
| Affordability, search truncation, itinerary feasibility and ranking (before the stored pool) | **72** of the 205 markets with both directions were never among a search's stored top 20; 133 were | V2 loads onward and return partitions for the 24 cheapest reached markets only; the stored pool is capped at 20 |
| Verification selection | 84 cities were candidates but never checked; **2,519 of 3,295** stored candidate slots were not checked | Analytics |
| Live verification failure | **27 cities** were checked but never passed. Reasons across those cities: final business-or-date guard 46, live total over the protected budget 19, live hotels over budget 12, flights not all live 9, confirmed flights over budget 5, time limit 4, hotels not all live 2, arrival or stay conflict 1 | Analytics |
| Final ranking | No city passed and was then never displayed | Analytics |

**Concentration and quality of what is displayed:**
- **Cities:** 75 distinct cities and 82 ordered routes were shown (77 and 86 including recommendations with `shown=false`; see section 7). Mexico City appears 90 times; then Halifax 39, Lisbon 28, San José 25 and Guatemala City 24.
- **Flight legs:** of 865 displayed legs, 275 (32%) were over 12 h, 110 over 20 h, and 58 had two or more stops. These are before V48, whose flight-quality rule applies to V2 live checks only.
- **Frequent candidates never displayed:**
  - Chisinau: 179 candidate slots and 27 checks, failing on budget and the guard.
  - Vienna: 12 checks, 11 failing on the guard.
  - Vilnius, Lima and Munich: never checked.

## 6. Conclusions (no change made)
1. **The largest static loss is the estimate-only class.** 534 registry cities are excluded; 77 of them are reached from Toronto, and 40 of those have a return fare. Promoting cities requires the production audit, an owner decision.
2. **The largest data loss is the collector's destination list.** 163 eligible markets have no usable Toronto fare (154 have no evidence under any code), and nothing after July 2027 is cached. The date pass does not fix this: it adds dates for destinations that are already collected.
3. **Returns:** 44 eligible markets lack a return fare. They stay excluded, because returns are not mirrored.
4. **Dynamic destinations:** 29 have both a return fare and hotel supply, and could be reviewed for the registry. They stay V1 only until then.
5. **Verification:** selection and the final guard, not ranking, remove most of the remaining cities. This matches the V46 guard finding.
6. **Diversity:** there is a measurable concentration problem (Mexico City). This is now a Stage 1 milestone in `docs/ROADMAP.md`.

## 7. Reconciliation with earlier figures (V49 review)
| Earlier figure | Corrected | Cause |
|---|---|---|
| 247 eligible destinations reached, 201 with a return, 46 without | **249** markets reached, **205** with a return, **44** without | The first classification looked up each fare code with a first-match map. Six shared codes (BKK, YYC, DOH, GUA, OPO, PRG) were attributed to their gateway-transfer satellites, and four airport aliases (AGB, ASR, CTU, SHA) were counted as eligible: 249 − 6 + 4 = 247. Counting by market code removes both errors. |
| 8 gateway-transfer fare codes | 2 | The same six shared codes |
| 247 + 163 ≠ 412 | 249 + 163 = 412 | As above |
| 77 displayed cities and 86 routes, against 75 and 82 elsewhere | **77 / 86**: every stored recommendation (342 in 219 searches). **75 / 82**: only `shown=true` (330). Excluding shuffle searches gives 76 / 82. | Twelve recommendations were stored with `shown=false`: recommended, but not shown on the page, for example member-only cards on guest pages. Use 75 / 82 for "displayed". |
| "Analytics, November and December 2026" | 28 November 00:07 UTC to 4 December 09:12 UTC; 271 searches with `originCode` YYZ (no `originCity` is stored as Toronto) | The months were bucketed from `createdAt` |

The offline dataset for Codex is regenerated with market-code fields and shared-code flags (V49 handoff).

## 8. Final review (V49): fares filed under city codes
The 163 markets with no fare under the market code break down as follows. All counts come from the same 4 December snapshot.

| Toronto evidence | Markets | Examples |
|---|---:|---|
| Outbound under an airport alias | 3 | CTU (TFU), ASR (NAV), SHA (PVG) |
| Outbound under a city or metropolitan code, no return | 6 | YMQ (YUL), WAS (DCA), BJS (PEK), REK (KEF), ALY (HBE), SIA (XIY) |
| None under any code | 154 | ATL, PDX, NAP |
| **Total** | **163** | |

- **For production usability, 163 stands.** The fare-map optimizer keys candidates by market code (`fare-map-optimizer.js:888`, filter at `:1027`), and Planner V2 reads `F#YTO` rows by market code. Neither uses these nine markets' fares today.
- **Correction:** the earlier "160 with no evidence" and the examples DCA, YUL and KEF were wrong. The six city-code markets were classed by their fare code, as outside-registry "catalogue-trusted", rather than as eligible markets.
- **Schedule evidence agrees.** The owner's AeroDataBox sample (YYZ, 12 January 2027) shows YYZ departures to YUL (21), DCA (10, via IAD), PEK, PVG and KEF.
- **Follow-up, not in this audit:** resolve fare rows by stable city identity, off by default, with an offline replay before and after. The Agoda hotel lookup had the same identity gap; its fix is separate (V49).
