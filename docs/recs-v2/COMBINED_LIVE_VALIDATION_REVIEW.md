# Combined live validation review

Claude's two approved private calls ran the combined candidate at `939b9e6`, incorporating `c3989d0` as the identical patch `b405481`. The provider-free preflight confirmed the temporary `opportunities-firstrun` prefix and the intended mode. Both calls reported the same Toronto catalogue version, `opportunity-engine-v1.f2.20261130143059.lvrq53`, and returned one card. The runner recorded no mechanical violations.

| Toronto member search | Itinerary | Flights | Stays as reported | Trip total as reported | Entered budget used | Page time | Sends |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| C$3,500 solo | Madrid–Tbilisi | C$1,228.00 | C$933.90 | C$2,161.90 of C$3,150 protected | 61.8% | 18.575 s | 9 Ignav + 2 Nuitée |
| C$4,000 couple | Las Vegas–Dallas | C$1,445.00 | C$747.31 | C$2,192.31 of C$3,600 protected | 54.8% | 16.622 s | 10 Ignav + 2 Nuitée |

The 59 and 14 catalogue opportunity counts describe estimated availability. The live call's eligible verification pools contained 14 and 8 candidates. The returned flights matched their quoted dates, all four hotels were private with reported ratings from 8.3 to 9.6, and flight learning recorded zero observations. Both ledgers stayed inside 20 sends. Both verification sessions ended at approximately 15 seconds. The parallel lead hotel reads took 8.24–10.63 seconds each. The six solo and seven couple backup flight sends started with less than two seconds left and were cancelled at the session deadline. These 13 dispatches count toward the cap even though no supplier HTTP status was received.

## Pricing gate outstanding

The couple's three-night SAHARA Las Vegas stay is reported at C$27.16 with C$0 payable mandatory fees. The hotel's standard policy lists a US$54.95 daily resort fee plus 13.38% tax on all rooms, with defined promotional exceptions. The standard published fee totals US$186.91 over three nights. At the pilot conversion it would add about C$254.30 if excluded and payable, bringing the illustrative trip total to about C$2,446.61. That still fits C$3,600, but it does not validate the displayed total. Only supplier evidence tied to this exact offer can establish inclusion or a waiver. The saved result lacks that evidence. [SAHARA booking terms](https://www.saharalasvegas.com/booking-terms-conditions)

The live-stay adapter adds readable, explicitly excluded fees, but an offer with no excluded-fee indicator can reach selection without confirming that the fee breakdown is present and complete. Review any existing permissible supplier trace first. If evidence is unavailable, fail closed for offers whose compulsory charges cannot be established, with an offline regression for missing, ambiguous, included and excluded fee line items. Do not infer a universal fee from the public hotel policy or add it twice. Any follow-up paid check uses separate approval.

## Release disposition

The catalogue path, mechanical budget arithmetic, private-room checks and V28 rollback passed review. Hold combined production activation pending resolution of the hotel fee evidence and approved production read access scoped to the intended catalogue. The private candidate was disarmed and restored to its original guarded package, hash `6KssWzzIpxc/mEdiOAkPsjtgX/LR0FMVwant1eSEz2Q=`. Production still matches V28 at `5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=`; immutable V28 is the configuration restore reference. Do not repeat either pilot case to resolve the fee discrepancy without separate approval.
