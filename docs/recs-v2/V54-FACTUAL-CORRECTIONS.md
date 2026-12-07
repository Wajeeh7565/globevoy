# V54 factual corrections to the 668B city registry

Manifest: `backend/data/factual-corrections-manifest-v54.json`. Registry: `backend/data/unified-city-registry-1000-668b.json`.
Test: `tests/backend/factual-corrections-v54.test.cjs` (registered in `scripts/run-tests.mjs`).

## What changed

- 101 primary corrections (`changes`): 69 coordinates, 25 time zones, 3 text-hygiene, 3 naming/alias, 1 gateway distance.
- 2 derived changes (`derivedChanges`): `normalizedSearchNames` gained `basel` for `basel-switzerland-mulhouse-ch`
  (from the corrected display name "Basel") and `eilat` for `elat-il` (from the added alias "Eilat"). Nothing was removed.
- Nothing else. The manifest records the pre-correction registry (`baseRegistry`: commit and canonical hash). The test
  reverts every primary and derived change and must reproduce that hash, so an undocumented change to any field fails.

## Search index

No generated search-index or alias file is derived from the 668B registry. `city-registry.js` builds the search index in
memory from `displayName`, `aliases` and `normalizedSearchNames` when `ENABLE_PROVIDER_MAPPING_COMPLETION_668B` is on.
`normalizedSearchNames` is the only stored derived field. The test checks it against the corrected registry: every
record's list holds the normalised display name and every normalised alias, using the runtime normaliser. It also checks
that the in-memory index resolves "Eilat", "Basel" and "Umueri".

## Coordinate semantics

A record's `latitude`/`longitude` is the **city centre**: the GeoNames populated-place point (feature class P) for the
city. It is not an airport, an airport perimeter or a metro-area centroid. Airports are described separately by
`origin.airportCodes` and `origin.gateway`.

- Datum: WGS 84, in decimal degrees, with at most 4 decimals (about 11 m).
- Source: a GeoNames populated-place record. `geonameId` and `recordUrl` are recorded for 26 of the 27 moves of 25 km or more.
  `recordDistanceKm` is the distance from the corrected point to that record, and the documented maximum is 6 km
  (Gwangju is 5.8 km). Umueri has no GeoNames record (`geonameId: null`, with a `provenanceNote`). The 42 smaller moves
  cite a GeoNames search and do not yet record a record id.
- Every coordinate correction carries `coordinateReference: "city-centre"`. The test checks the reference, the range and
  precision, the GeoNames record URL and distance, and that the stated destination of a move is never an airport.

## Known follow-ups (outside this PR)

These datasets still hold pre-correction values. They are recorded in the manifest's `knownFollowUps` and are not changed here:

- `backend/data/unified-city-registry-1000.json` (668A). It is read by city admission, the fare map and
  `ignav-live-fares.js` (line 34). It still holds the old values for all 69 corrected cities.
- `backend/data/global-destination-catalogue.json`. 52 of the 69 corrected cities still hold the old coordinates exactly.
  For example, `city:SFG` (Saint-Martin) is still at Johannesburg's coordinates.
- `backend/data/selectable-origins.json`. Rows at the old coordinates remain for 42 of the 69 cities.
- GeoNames record ids for the 42 coordinate corrections under 25 km.
