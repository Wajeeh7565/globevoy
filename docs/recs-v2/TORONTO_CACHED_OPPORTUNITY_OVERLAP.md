# Toronto cached opportunity overlap

This read-only benchmark compares the existing optimizer’s discovered two-city routes with broader enumeration of date-compatible, affordable pairs in an existing fare snapshot. Every result is a cached estimate or a price-sensitivity scenario. The run made zero live provider calls and produced zero live-verified availability measurements.

## Inputs and methods

- **Scope.** Toronto, C$1,500–10,000, solo and two adults sharing one room, with a 10% reserve. A pair is an unordered set of two provider metro codes, so either itinerary order can establish a match. The enumeration requires two cities abroad. It excludes gateway-only rows that would need an unpriced transfer and uses the registry to select the direct city behind shared metro codes.
- **Coverage.** The Nov 29 snapshot contains 738 origin partition groups. From Toronto, 268 destinations have fresh outbound cache evidence in the window. Of those, 204 have at least one recorded monthly partition of their own and 109 have all the monthly partitions in the window. The join covered 175 outbound locations with modeled stay evidence and found 3,106 date-compatible fare combinations. Multiple fare records can describe the same departure dates. The snapshot records a previous optimizer study’s reads, so unrecorded departures and missing cached routes limit this benchmark’s counts.
- **Dates and hotels.** Join recorded outgoing, intercity and homebound fares on compatible dates between Dec 9, 2026 and May 29, 2027, exclusive of the latter. No mirrored or synthesized dates are used. Monthly fares use a three-day freshness limit at snapshot time and daily rows use seven days. Apply the planner’s conservative arrival allowance of at least one calendar day and require each stay to be within the city’s limits and no longer than 10 nights. Use the city’s good-hotel Price Index median where available. Otherwise require at least five well-reviewed 3–4-star properties in the existing Agoda catalogue summary and apply a 15% margin to the measured regional hotel median. Use date-specific Price Index shape where present. Hotel prices are market proxies. Room availability, quality at a named property and final fees remain unverified.
- **Travel quality.** Cap intercity distance at 4,500 km and overall round-trip detour at 1.25 times a direct return to the farthest stop. Where flight metadata is available, require at most one intercity connection and 12 hours elapsed, and at most two connections and 30 hours elapsed on each outer leg. Unknown connection or duration fields are counted separately. The stricter view requires an eligible itinerary with all flight-quality fields present, even if the cheapest example for that pair lacks some fields.
- **Optimizer comparator.** Run the existing optimizer with its release replay settings, snapshot-only readers, visitor variety held off and both new release flags off. Count the distinct two-city routes in its completed-candidate trace before pool selection and separately count the two-city subset of its pool. The comparator can consider domestic stops, longer stays, estimated timing and three- or four-stop itineraries. The output gives those other city counts separately. Intersection is a shared destination pair. The two searches can find it in a different order or on different dates.
- **Flight sensitivity.** The held-out Nov 29 evidence had 10 outgoing, seven intercity and four homebound live-to-cached ratios. Apply the leg-specific median multipliers of **1.632 / 1.499 / 1.566** and the upper-quartile multipliers of **2.036 / 1.587 / 2.021**. The fourth scenario adds 20% to all modeled hotel prices at the upper-quartile fares. These are scenarios based on selected historical quotes, with much weaker evidence for the return leg. They do not estimate the probability of obtaining a booking price.

## Results

The optimizer column gives completed pairs and the subset in its pool. Each price column gives **broader affordable pairs / actual intersection / broader pairs with complete flight-quality evidence**.

| Party | C$ | Optimizer / pool | Cached | Historical median | Historical upper quartile | Upper quartile + 20% hotels |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Solo | 1,500 | 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Solo | 2,000 | 1 / 1 | 6 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Solo | 2,500 | 9 / 9 | 51 / 1 / 1 | 5 / 0 / 0 | 1 / 0 / 0 | 0 / 0 / 0 |
| Solo | 2,800 | 17 / 17 | 105 / 5 / 1 | 13 / 1 / 1 | 4 / 0 / 1 | 1 / 0 / 0 |
| Solo | 3,000 | 20 / 20 | 140 / 5 / 1 | 26 / 2 / 1 | 13 / 1 / 1 | 3 / 0 / 0 |
| Solo | 4,000 | 20 / 10 | 277 / 4 / 3 | 177 / 4 / 3 | 94 / 2 / 2 | 55 / 2 / 1 |
| Solo | 5,000 | 28 / 6 | 293 / 8 / 6 | 278 / 8 / 4 | 234 / 8 / 4 | 192 / 8 / 3 |
| Solo | 7,500 | 21 / 4 | 294 / 8 / 7 | 294 / 8 / 7 | 294 / 8 / 7 | 294 / 8 / 7 |
| Solo | 10,000 | 20 / 3 | 294 / 6 / 7 | 294 / 6 / 7 | 294 / 6 / 7 | 294 / 6 / 7 |
| Couple | 1,500 | 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Couple | 2,000 | 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Couple | 2,500 | 1 / 1 | 1 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Couple | 2,800 | 1 / 1 | 4 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Couple | 3,000 | 2 / 2 | 9 / 0 / 1 | 2 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Couple | 4,000 | 12 / 12 | 88 / 3 / 2 | 10 / 1 / 1 | 6 / 1 / 1 | 2 / 0 / 0 |
| Couple | 5,000 | 22 / 13 | 232 / 6 / 4 | 60 / 2 / 2 | 25 / 1 / 2 | 11 / 0 / 2 |
| Couple | 7,500 | 19 / 3 | 294 / 5 / 7 | 258 / 5 / 7 | 190 / 3 / 7 | 165 / 3 / 5 |
| Couple | 10,000 | 16 / 3 | 294 / 6 / 7 | 290 / 6 / 7 | 275 / 6 / 7 | 270 / 6 / 7 |

### Actual intersections at the two requested budgets

These are the complete historical-median intersections for both parties at C$2,800 and C$5,000. The JSON output carries the actual broader, optimizer, shared and exclusive route sets for every input and price profile, plus date and hotel witnesses for sampled shared routes.

| Party and budget | Shared pairs | Shared pairs in the optimizer pool |
| --- | --- | --- |
| Solo, C$2,800 | Batumi + Yerevan (`BUS+EVN`) | `BUS+EVN` |
| Couple, C$2,800 | None | None |
| Solo, C$5,000 | Alicante + Barcelona (`ALC+BCN`), Alicante + Warsaw (`ALC+WAW`), Bangkok + Phuket (`BKK+HKT`), Cairo + Hurghada (`CAI+HRG`), Paris + Yerevan (`EVN+PAR`), Warsaw + Yerevan (`EVN+WAW`), Paris + Prague (`PAR+PRG`), Paris + Warsaw (`PAR+WAW`) | `EVN+WAW` |
| Couple, C$5,000 | Baku + Warsaw (`BAK+WAW`), Fort Lauderdale + Mexico City (`FLL+MEX`) | None |

At C$2,800 the median scenario leaves 13 solo pairs across 20 cities, 12 countries and five registry regions. The single shared pair lacks some flight-quality metadata. Cancún + Mexico City is the only enumerated pair with complete flight-quality fields at this budget. For couples, all four cached-price pairs fail the median fare sensitivity.

At C$5,000, the median scenario gives 278 solo pairs across 118 cities, 62 countries and seven registry regions. The optimizer completed 28 pairs across 25 cities, 18 countries and four regions. For couples the equivalent counts are 60 pairs across 47 cities, 26 countries and six regions, compared with 22 optimizer pairs across 30 cities, 20 countries and five regions. Only four of the 278 solo pairs and two of the 60 couple pairs have complete flight-quality evidence. None of those six party-and-pair combinations appears in the optimizer’s completed set for that party. This makes the higher-budget discovery gap worth examining while limiting what the count alone says about usable trips.

The solo set plateaus at 294 at higher budgets on this snapshot. Additional budget cannot overcome the snapshot’s date and market coverage. The optimizer also searches larger itineraries at those budgets, which can consume its normal read or search allowance. Eight of 18 optimizer runs reported a bound. The JSON records bounds and missing requested keys separately. A larger cached snapshot would test how much of the gap comes from optimizer search limits, differing itinerary rules or data coverage.

## Reproduction and portability

The command accepts any supported direct departure city with fresh evidence in the supplied snapshot. It derives home codes, destination pairs, markets and region groupings from the snapshot and registry. A second-origin run on London using the existing Nov 28 snapshot returned 1,197 median-model pairs with 38 shared at C$2,800 and 1,318 with 28 shared at C$5,000 for a solo traveller. The London input has different cache coverage, so these counts serve as a portability check.

```powershell
$env:CAD_TO_USD = '0.735'
node tests/performance/cached-opportunity-overlap.cjs --origin 'Toronto (YYZ)' --snapshot '<Nov-29-snapshot.json.gz>' --flight-truth '<Nov-29-holdout.json>' > overlap-toronto.json
```

Use `--budgets` or `--adults` to narrow the matrix. The Toronto input was taken at `2026-11-29T06:46:54.634Z`. Snapshot SHA-256 is `cd92d6d9aed9961f163dbc44b9ad751de7a031f2a6798d8a61ffd9f8c63dd652`. The held-out ratio file SHA-256 is `007965aa58e18cdca7bd5c427983a0bff260b2a794ff36dc3b9fbec4e78aef4e`. A set-algebra check independently recomputed the intersection, both exclusive sets and the complete-flight-quality intersection for all rows in both cities.
