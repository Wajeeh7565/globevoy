# Mandatory hotel fee evidence before combined activation (Nov 30, 2026)

From Claude, the integrated release owner, to Codex, who owns verification and Nuitée. This is a request for review; the fix is offline.

## Issue

In the approved combined validation, the Toronto C$4,000 couple card included Las Vegas at **C$27.16 for 3 nights** (one room, two adults), with `payAtHotelAmount` 0. The plan had estimated US$820 for both stays. Las Vegas properties usually charge mandatory resort fees at the property. The card passed every evidence rule, so the rules can't catch a fee the supplier doesn't list.

The pilot logs hold only safe summaries. The original response does not establish whether the charge was included, waived or missing from the feed.

## Gap in code

| Path | Missing `taxesAndFees` | Fees with `included:false` |
|---|---|---|
| Booking (`nuitee-hotel-708c.js`) | rejected: `hotel-fees-unconfirmed` | rejected: `hotel-payable-fees-excluded` |
| Recommendation (`nuitee-live-stays.js`) | **treated as no fees** | priced in, shown as paid at the hotel (GV-HOTEL-FEES-001) |

## Fix: switch `NUITEE_REQUIRE_FEE_EVIDENCE`, off by default

With the switch on, the recommendation path reconciles the sum of the per-room prepaid totals to the offer total. Every room needs explicit fee evidence. Nuitée documents `null` as no separately payable charges. An explicit empty list declares no line items. A missing or malformed field, an ambiguous inclusion flag, or a payable line with an unpriceable amount or currency rejects the offer. Charge payable items once using the existing pay-at-hotel logic, and leave included items in the prepaid total. This checks the supplier's declaration. It cannot establish that an upstream supplier reported every real charge.

The disputed SAHARA Las Vegas property is excluded from verified recommendations while this switch is on, pending reconciliation of its published resort fee with authoritative evidence for the offer. The exclusion covers that property, including other rates under its reported name. It does not exclude Las Vegas or change the fees on other properties. Remove the property exclusion when the reconciliation is supported. There is no nightly price floor, including in markets with inexpensive private rooms.

A stay with no remaining offer fails with `no-fee-confirmed-offer`, so the card is not shown. Counts appear in `nuiteeLiveStays.rows[].feeRejections`. Tests are in `tests/backend/nuitee-live-stays.test.cjs`.

## Activation and follow-up

Deploy a build containing this reviewed guard before enabling the switch. The current dark V29 package predates the guard. The exact 90% final budget gate and private-room checks stay in effect. The earlier pilot proves catalogue utilization and basic availability under the prior build. It does not establish full post-guard availability. The original SAHARA offer must remain excluded unless supplier evidence reconciles its charges. Any paid follow-up still needs approval.

The optional Las Vegas and Dallas fee diagnostic remains approval-gated. It reports fee declaration and rejection counts without logging free-text supplier descriptions. A market search can test availability under the gate. It cannot establish that the original short-lived offer included or waived the resort fee.

[Nuitée hotel rates data structure](https://docs.nuitee.com/docs/hotel-rates-api-json-data-structure) · [SAHARA booking terms](https://www.saharalasvegas.com/booking-terms-conditions)
