# Production baseline · GV-PROD-021

Canonical branch: `main`

| Artifact | Reference | ZIP SHA-256 |
| --- | --- | --- |
| Amplify Job 291 | `prod/job-291` · d081dae377bc18e2e8111004e26d51571c33f621 | `37cad59a3f4af1d2dc22d441ddb62dadb43f821cca3634780f95fb4f6997aa15` |
| Ohio Lambda, since 25 December 2026 | 506fbac69e7923fbf38aea42258b46ec0833cecd ([GV-TRIP-BANK-PROD-002](docs/releases/GV-TRIP-BANK-PROD-002.md)) | `ca563e2950f4b2c40558672b3a803e2ddb5ed4098965d05c7769142ffacbe020` |
| Ohio Lambda before it, kept for a rollback | d5e2355891870af3abe1aa6e6911fd86c5af63fc | `525587420b8cb7b6a5329f66a78836ba8bf5de8f8f2630aa4cfc1ac1c19024f4` |

Public release-manifest.json SHA-256 is `5e2328c00c1994f0cab5bc502f45cf2739809eaec092662828d839df08fcd6b4`.

The synchronization preserves the deployed versions of the runtime trees. The former GitHub head 40db0d7 is retained as an ancestor. Its separate booking handoff is outside the deployed baseline. Review that change separately before adopting it.

See [release verification](docs/releases/PRODUCTION.md). GV-WEB-2 and GV-REC-687B-P3 are [historical references](archive/gv-git-022/previous-baseline.md).
