# GV-REC-V2-V48 phase E: production destination coverage audit (Toronto)

**Status:** read-only audit, 4 December 2026. No eligibility flag, registry row or setting was changed.

**Scope:** this audit uses production's configuration: the packaged settings plus the Lambda's non-secret flags, and the deployed Lambda version 48. Codex's source review (`GV-REC-DESTINATION-COVERAGE-001-AUDIT.md`, branch `codex/gv-rec-destination-coverage-audit`) counts the same predicates under the checked-in local defaults. The two sets of counts differ for that reason; see section 1.

**Inputs (all read-only):**
- the unified 1,000-city registry (668B, active);
- the 500-city intelligence catalogue (`city-intelligence-510c.json`);
- the production eligibility predicate;
- the fare-map partitions for Toronto;
- the Agoda city summary;
- the analytics Searches table: 271 Toronto searches from November and December 2026 (165 and 106), aggregated per city with no identifiers.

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

| Class of Toronto destination | Destinations | With a return fare | No return fare |
|---|---:|---:|---:|
| Eligible registry city | 247 | 201 | **46** |
| Registry, estimate-only (not production audited) | 77 | 40 | 37 |
| Registry, gateway transfer | 8 | 7 | 1 |
| Outside the registry: dynamic candidate (V1 only) | 167 | 83 | 84 |
| Outside the registry: catalogue-trusted | 7 | 0 | 7 |

**163 eligible cities have no Toronto fare in the cache at all.** They include ATL, DCA, YUL, PDX, KEF, NAP, IBZ, AGP, FAO and SVQ. These are coverage gaps in the collector's destination list, not unreachable cities.

## 4. Dynamic destinations
- **Status:** `FARE_MAP_DYNAMIC_DESTINATIONS=on` in production, and the code path works. It is V1 only: V2's catalogue uses the reviewed predicate, so dynamic rows never reach V2.
- **Toronto:** 167 dynamic destinations are reached. 83 have a return fare, 59 have at least 5 good hotels, and **29 have both**. These 29 are the immediate candidates for review.

## 5. Where useful destinations are lost (Toronto search funnel)
The figures below combine the static audit with the 271 Toronto searches in analytics. Analytics stores each search's top 20 candidates only, so stages before that point are bounded rather than counted.

| Stage | Loss | Evidence |
|---|---|---|
| Registry eligibility | 534 estimate-only + 53 gateway cities | Section 1 |
| Missing Toronto fare | 163 eligible cities with no cached fare | Section 3 |
| Missing return | 46 eligible cities reached, with no return fare | Section 3; returns are never mirrored |
| Affordability, search truncation, itinerary feasibility and ranking (before the stored pool) | **72** eligible cities with outbound and return fares were never among a search's stored top 20 | V2 loads onward and return partitions for the 24 cheapest reached markets only; the stored pool is capped at 20 |
| Verification selection | 84 cities were candidates but never checked; **2,519 of 3,295** stored candidate slots were not checked | Analytics |
| Live verification failure | **27 cities** were checked but never passed. Reasons across those cities: final business-or-date guard 46, live total over the protected budget 19, live hotels over budget 12, flights not all live 9, confirmed flights over budget 5, time limit 4, hotels not all live 2, arrival or stay conflict 1 | Analytics |
| Final ranking | No city passed and was then never displayed | Analytics |

**Concentration and quality of what is displayed:**
- **Cities:** 77 distinct cities and 86 ordered routes were displayed. Mexico City appears 90 times; then Halifax 39, Lisbon 28, San José 25 and Guatemala City 24.
- **Flight legs:** of 865 displayed legs, 275 (32%) were over 12 h, 110 over 20 h, and 58 had two or more stops. These are before V48, whose flight-quality rule applies to V2 live checks only.
- **Frequent candidates never displayed:**
  - Chisinau: 179 candidate slots and 27 checks, failing on budget and the guard.
  - Vienna: 12 checks, 11 failing on the guard.
  - Vilnius, Lima and Munich: never checked.

## 6. Conclusions (no change made)
1. **The largest static loss is the estimate-only class.** 534 registry cities are excluded; 77 of them are reached from Toronto, and 40 of those have a return fare. Promoting cities requires the production audit, an owner decision.
2. **The largest data loss is the collector's destination list.** 163 eligible cities have no Toronto fare, and nothing after July 2027 is cached. The date pass does not fix this: it adds dates for destinations that are already collected.
3. **Returns:** 46 eligible cities lack a return fare. They stay excluded, because returns are not mirrored.
4. **Dynamic destinations:** 29 have both a return fare and hotel supply, and could be reviewed for the registry. They stay V1 only until then.
5. **Verification:** selection and the final guard, not ranking, remove most of the remaining cities. This matches the V46 guard finding.
6. **Diversity:** there is a measurable concentration problem (Mexico City). This is now a Stage 1 milestone in `docs/ROADMAP.md`.
