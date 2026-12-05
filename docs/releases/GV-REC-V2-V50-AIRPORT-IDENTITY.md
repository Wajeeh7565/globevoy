# GV-REC-V2-V50: primary airports and calendar collection identities (Task C)

**Status:** code and tests. Nothing deployed. The correction is on by default once deployed; `ROUTE_AIRPORT_CORRECTIONS=off` restores the previous behaviour.

## 1. Problem
A trip stop carries one physical airport. The route graph takes it from the catalogue's `primaryAirportCode` (`preferredAirport(row)` in `global-route-graph.js`), and that airport is what live flight checks, booking links and display use. For twelve registry cities that airport is:
- closed;
- without scheduled airline service; or
- a secondary airport without the international service a trip from Toronto needs.

The V49 calendar plan already overrode ten of these, but only in the operator tool and keyed by market code. Live checks still asked for the catalogue airport.

## 2. Registry-wide audit
Every row that is eligible under local defaults was checked: its stop airport against its market code, its registry airports and the provider mapping.
- **28 eligible rows** have a stop airport different from the market code. Most are correct (for example LON → LHR, NYC → JFK, CHI → ORD).
- **No metro code** is used as a stop airport.
- **26 airport codes** are shared between an eligible city and another registry city. Almost all are satellites already excluded as gateway transfers.
- **Shared market code (owner decision):** Durham and Raleigh both use RDU and are both eligible under local defaults. Both engines pick Durham. Under the production flags only one of them is eligible (413 eligible cities, 413 distinct codes, none shared), so production is unaffected. The eligibility rule was not changed here.
- **Ineligible rows carrying a gateway code:** Saint-Louis (SN) carries DKR and Niagara Falls carries YYZ. Neither is eligible, so no action is needed.

## 3. Corrections
The new `backend/services/domain/routing/airport-corrections.js` is keyed by stable `cityId`:

| City | Catalogue airport | Corrected | Reason |
|---|---|---|---|
| Beijing | NAY | PEK | Nanyuan closed in 2019 |
| Dakar | DKR | DSS | Senghor closed to airline service in 2017 |
| Detroit | DET | DTW | DET has no scheduled airline service |
| Orlando | ORL | MCO | Orlando Executive has no airline service |
| Bucharest | BBU | OTP | Baneasa has no scheduled airline service |
| Shanghai | SHA | PVG | Hongqiao is mainly domestic |
| Rome | CIA | FCO | Ciampino is low-cost short-haul only |
| Milan | BGY | MXP | Bergamo is a separate city (and its own destination) |
| Buenos Aires | AEP | EZE | Aeroparque is domestic and regional |
| Tenerife | TFN | TFS | Tenerife North is mainly domestic and inter-island |
| Flagstaff | GCN | FLG | Grand Canyon airport is about 120 km away |
| Chengdu | CTU | TFU | International long-haul moved to Tianfu in 2021 |

**Rules:**
- A correction applies only if the corrected airport is one of the city's own flightable airports.
- The market code (the fare key) never changes.
- Every physical airport stays listed.
- No city is merged into another.

**Route graph:** `preferredAirport(row)` returns the corrected airport. Both the fare map and Planner V2's tour mapper use it.

**Calendar plan (`ops/planner-v2/calendar-plan/calendar-gap-plan.cjs`):**
- The market-keyed override table is replaced by the shared corrections, so live checks and collection ask for the same airport.
- Airports without airline service (NAY, DKR, DET, ORL, BBU and YIP) are never requested.
- The plan asks once per market code and once per request airport. Skipped markets are listed with a reason in `markets.skipped`.
- Intercity pairs that would resolve to the same airport, or to an airport without service, are skipped.

## 4. Manifest impact (offline)
The manifest was rebuilt from the same 4 December inputs as the V49 manifest: the replay fixture, the Toronto fare snapshot, store return months, the schedule coverage aggregate, and a ledger of 1,211.

| | V49 manifest | Rebuilt |
|---|---:|---:|
| Destination markets | 412 | 412 |
| Gap requests (set A) | 1,590 | 1,590 |
| Store checks | 371 | 371 |
| Travelpayouts upgrades | 479 | 479 |
| Intercity | 240 | 240 |
| January core option | 1,106 (US$2.21) | 1,106 (US$2.21) |
| Requests to CTU instead of TFU | 6 | 0 |
| Requests to closed or no-service airports | 0 | 0 |

- The V49 tool already avoided the closed airports.
- The change brings that protection into live verification and makes Chengdu ask for TFU.
- The 6 remaining BGY requests belong to Bergamo, which is a separate destination.
- No request count or cost changes. A fresh manifest still needs the read-only refresh (Task D).

## 5. Tests
`tests/backend/airport-corrections.test.cjs` has 6 tests and is registered in `scripts/run-tests.mjs`. They check:
- **Validity:** every correction is one of the city's own airports, and the replaced airport stays listed.
- **Effect:** stops use the corrected airport, and market codes are unchanged.
- **Rollback and isolation:** `ROUTE_AIRPORT_CORRECTIONS=off` restores the catalogue airport, and every other city is unchanged.
- **Service:** no eligible city stops at an airport without airline service.
- **Calendar plan:** the shared corrections apply, markets are de-duplicated, closed airports are never requested, and DTW and RDU are requested.
- **Shared code:** Durham and Raleigh on RDU resolve to the same city in both engines.

`calendar-gap-plan.test.cjs` still passes (10 tests).

## 6. Owner decisions
1. **Durham and Raleigh on RDU:** keep both under local defaults, or make Raleigh the RDU city. Production is unaffected today.
2. **Deployment:** this correction is on by default. Deploying it changes the airport shown and checked for these twelve cities. That is the intended fix, but it is a production change, so it needs separate approval.
