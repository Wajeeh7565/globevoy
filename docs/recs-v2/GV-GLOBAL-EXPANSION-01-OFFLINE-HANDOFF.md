# GV-GLOBAL-EXPANSION-01 offline handoff

This branch is based on GV-DI-500-I1 revision 708fec5, which includes V56.1-R3 revision 0fc5b0c. The original registry and I1 overlay remain authoritative. The artifact bundle contains the two independently versioned review proposals, the destination and quarantine matrices, the airport and destination crosswalks, and the budget.

## Validate the proposals locally

Run from the repository root with Node 22 or later. The tools read local inputs and write JSON to standard output. Use paths to the corresponding files from the review bundle and frozen C2 package.

    node ops/global-expansion/review.cjs registry --registry backend/data/unified-city-registry-1000-668b.json --master <C2-master.json> --release <registry-expansion-1.0.0-review.json>
    node ops/global-expansion/review.cjs budget --release <schedule-intelligence-1.0.0-review.json> --manifest <airport-collection-manifest.csv> --from 2027-01 --months 6 --as-of 2026-12-09
    node ops/global-expansion/review.cjs stage1 --stage1 <local-stage1-route-stats.json>
    node --test tests/backend/global-expansion-offline.test.cjs

Pass the full-month option to compare complete calendar windows. Budget calculations use the manifest's IANA time zones. The dynamic gateway adapter continues using the existing schema-version-2 advisory aggregate interface, subject to gate and TTL. An approved future registry loader must keep exact city ID and country joins and resolve one direct physical owner before accepting rows from a shared airport. A gateway link is a separate role. The rollout must keep the legacy 1,000-record input and frozen C2 proof available by hash.

## Reproduce the matrices locally

Python 3.11 or later is required. The scripts have no network dependencies. Use the frozen verified C2 directory, the same public Travelpayouts reference file bytes, and a permitted local Agoda archive. The produced hashes identify the reviewed input copies. Agoda processing streams the archive locally and exports only aggregated evidence.

    python ops/global-expansion/agoda-evidence.py --archive <Agoda.zip> --master <C2-master.json> --output <agoda-evidence.json>
    python ops/global-expansion/agoda-nearby.py --archive <Agoda.zip> --master <C2-master.json> --exact-evidence <agoda-evidence.json> --output <agoda-nearby.json>
    python ops/global-expansion/build-review.py --repo . --c2 <frozen-C2-directory> --tp-cities <cities.json> --tp-airports <airports.json> --agoda-evidence <agoda-evidence.json> --agoda-nearby <agoda-nearby.json> --output <review-output-directory>

The SerpApi admission implementation is an offline contract reference. On the accepted I1/R3 runtime, port the existing gated SerpApi secret and persistent guard, connect the actual per-search send meter, and supply the incumbent coverage and canonical eligibility inputs. Consume the SerpApi result at an incumbent read boundary without awaiting it. Retain the current adapters and the 20-send combined Ignav/Nuitée meter. The existing R3 verifier alone determines whether a matched offer has positive paid-price evidence. Keep the runtime flags at their existing defaults pending approval.
