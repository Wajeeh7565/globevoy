# GV-REC-V2-V50: fares filed under provider city codes (Task B)

**Status:** code and tests, off by default. Nothing deployed. Activation is a separate owner decision (section 6).

## 1. Problem
Travelpayouts files cached fares by its own city code. For eleven eligible markets the registry's market code is a physical airport instead:

| City (`cityId`) | Market | Provider city code | Airports (registry and provider) |
|---|---|---|---|
| `montreal-ca` | YUL | YMQ | YUL, YHU, YMX |
| `washington-d-c-us` | DCA | WAS | DCA, IAD |
| `beijing-cn` | PEK | BJS | PEK, PKX, NAY |
| `reykjavik-is` | KEF | REK | KEF, RKV |
| `alexandria-eg` | HBE | ALY | HBE |
| `xi-an-cn` | XIY | SIA | XIY |
| `shanghai-cn` | PVG | SHA | PVG, SHA |
| `chengdu-cn` | TFU | CTU | CTU, TFU |
| `dakar-sn` | DSS | DKR | DSS, DKR |
| `belo-horizonte-br` | CNF | BHZ | CNF, PLU |
| `medan-id` | KNO | MES | KNO |

Both engines key fares by market code:
- the fare map at `fare-map-optimizer.js` (candidate map and fare filters);
- Planner V2 in its fare book.

Fares under the city code were therefore dropped, so these cities had no Toronto fare evidence even though the store held it.

## 2. Registry-wide audit
**Source:** the provider mapping, `provider-mappings-1000-668b.json`, field `travelpayouts.physicalAirports[].cityCode`, checked against every eligible registry city.
- It also agrees with the provider metro-group snapshot, `airport-metro-groups-683h.json`.
- 16 provider city codes differ from a market code. 11 are mapped (above) and 5 are rejected:

| City | Code | Decision |
|---|---|---|
| Bergamo (BGY) | MIL | Rejected: MIL is the Milan market. Bergamo stays a separate destination |
| Washington (DCA) | BWI | Rejected: BWI is the Baltimore market |
| Boracay (MPH) | KLO | Rejected: KLO is Kalibo, a separate registry city and gateway |
| Flagstaff (FLG) | GCN | Rejected: Grand Canyon, about 120 km away |
| Göreme (NAV) | ASR | Rejected: Kayseri, a separate city |

**Also reviewed and left separate:**
- Munich's registry airport AGB (Augsburg);
- satellite airports such as OAK, SJC, LGB and ONT, which belong to their own cities.

A test fails if a new provider city code appears without a decision.

## 3. Change
**New module `backend/services/domain/fare-map/fare-city-codes.js`:**
- an explicit mapping keyed by stable `cityId`, plus a rejected list with reasons;
- `resolver()` is built from the search's candidate cities. It never maps the origin's own codes or a code that is itself a candidate market. It is built before dynamic destinations, so an alias cannot become a second city.
- `normalizeRows()` rewrites only the endpoint code.
  - **Provenance:** `fareDestinationCode` or `fareOriginCode` keeps the provider's code, and `fareCodeKind: 'city-code'` marks the row.
  - **Unchanged:** direction, dates, `observedAt` and source.
  - **Duplicates:** an exact market-code row on the same route and date wins, and city-code duplicates collapse to the cheapest.

**Fare map (V1):**
- When it reads a mapped market's partition (`YUL#month`), it also reads the city-code partition (`YMQ#month`), counted against the same read ceiling.
- Tour legs carry `fareCodeKind`, `providerOrigin` and `providerDestination`, alongside the existing `exactAirportMatch: false`.
- A city-code fare never seeds a mirrored return.

**Planner V2:**
- The fare book maps city codes to the market and reads the city-code partitions with the market's.
- A city-code fare never displaces an exact market-code fare of the same rank.
- A city-code fare never seeds V2's mirrored-return estimate.

**Setting `FARE_MAP_METRO_FARE_IDENTITY`:**

| Value | Effect |
|---|---|
| unset (default) | Behaviour unchanged |
| `v2` | Planner V2 only (team) |
| `on` | Both engines |

**Not changed:** physical airports, the registry, the live verification airports and the return rules. Returns are never mirrored from a city-code fare.

## 4. Measured before and after (offline)
### Production-scope evidence
- **Data:** the V48 coverage dataset (4 December, production eligibility, 412 destination markets).
- **Markets gaining Toronto outbound evidence (8):**
  - YUL, DCA, PEK, KEF, HBE and XIY through city codes;
  - PVG and TFU through the airport aliases SHA and CTU.

| | 4 Dec before | 4 Dec after (`on`) | 5 Dec before | 5 Dec after (`on`) |
|---|---:|---:|---:|---:|
| Two-way | 205 | 206 | 202 | 203 |
| Outbound only | 44 | 51 | 45 | 52 |
| No usable outbound fare | 163 | 155 | 165 | 157 |

- The 5 December columns come from a fresh read-only read of the Toronto partitions (keys and counts only). Between the two days, expiry left three fewer two-way markets (net).
- **Shanghai becomes two-way:** the store holds a Toronto return filed under SHA, so PVG gains an observed return. No return is mirrored.
- **The other seven gain outbound evidence only:** none of the YMQ, WAS, BJS, REK, ALY, SIA or CTU rows has a Toronto return. These markets join the outbound-only markets whose returns the calendar plan collects.

### Replay
**Fixture:** `gv-replay-yto-20261204.json`, local, outside Git. Production flags, three Toronto queries, C$1,500, C$2,500 and C$3,000. Command:

`node ops/fare-map/fare-identity-replay.cjs <fixture> --env <flags.json>`

**Fixture coverage (443 eligible under local defaults):** outbound 209 → 217 markets, with the same eight cities.

**Planner V2 (`v2`):**
- The ranked trips are identical at all three budgets.
- Without the mirror guard, Montreal and Washington would have entered through V2's mirrored-return estimate. With the guard, they wait for an observed return.

**Fare map (`on`):**

| Budget | Off | On |
|---|---|---|
| C$1,500 | 3 tours (FLL, MEX, YWG), pool 13 | Same 3 tours, pool 11 |
| C$2,500 | 0 tours | 0 tours |
| C$3,000 | 3 tours: BNA+PHX, YYC+CDG, JFK+FRA | 2 tours: YYC+CDG, YYC+KRK |
| C$4,000–7,500 | — | Identical tours |

- With the fix on, fewer route edges are examined.
- **Cause:** the eight cities now have outbound fares but no return. Like the existing 44 outbound-only markets, they take places in the fixed-width search without completing a trip.
- **Fixture limitation:** the fixture was recorded by the old code, so it lacks partitions for these cities (`YUL#month`, `YMQ#month`), and their expansions read nothing. The V1 result is therefore a pessimistic bound. A fair V1 measurement needs a fresh read-only snapshot (`ops/fare-map/replay-snapshot.mjs`) once AWS access is restored.

## 5. Tests
`tests/backend/fare-map-metro-identity.test.cjs` has 7 tests, registered. They cover:
- **Validation:** every mapping against the registry and the provider mapping.
- **Registry-wide decisions:** every differing provider city code is mapped or rejected, and no satellite or other market is merged.
- **Defaults:** off by default, and the `v2` scope.
- **No remapping** of the origin's codes or existing markets.
- **Row normalisation:** provenance, direction, dates and source.
- **Precedence:** exact beats city-code, duplicates collapse, and the same precedence holds in V2's fare book. No mirrored return comes from a city-code fare, and other cities' mirroring is unchanged.
- **Fare-map search, end to end:** Montreal from YMQ rows forms a trip only when on, using the observed return date. An unaffected control city is priced identically.

`npm run test:repo` and the backend group pass.

## 6. Activation (needs owner approval)
1. Deploy this change. It is inert while the setting is unset.
2. Refresh the Toronto snapshot (read-only) and rerun the replay, `v2` and `on`.
3. Set `FARE_MAP_METRO_FARE_IDENTITY=v2` (team only) once the calendar returns for these markets exist. Before then it changes nothing visible.
4. Consider `on` for the guest engine only after the refreshed V1 replay shows no loss of tours.

**Rollback:** unset the setting.
