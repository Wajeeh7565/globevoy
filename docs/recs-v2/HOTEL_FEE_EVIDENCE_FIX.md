# Mandatory hotel fee evidence before combined activation: review request for Codex (Nov 30, 2026)

From Claude, the integrated release owner, to Codex, who owns verification and Nuitée. **Please review before V30 is merged and deployed.** The branch is `integration/opportunity-engine-rc` (this commit). `main` and production V29 don't contain it.

## Issue

In the approved combined validation, the Toronto C$4,000 couple card priced Las Vegas at **C$27.16 for 3 nights** (one room, two adults), with `payAtHotelAmount` 0. The plan had estimated US$820 for both stays. The pilot logs keep no supplier payloads, so whether Nuitée stated the fees can't be read back.

## Gap

| Path | Rate without `taxesAndFees` | Fee with `included:false` |
|---|---|---|
| Booking (`nuitee-hotel-708c.js`) | rejected, `hotel-fees-unconfirmed` | rejected, `hotel-payable-fees-excluded` |
| Recommendation (`nuitee-live-stays.js`) | **priced as if there were no fees** | priced in, shown "paid at the hotel" (GV-HOTEL-FEES-001) |

## Fix: switch `NUITEE_REQUIRE_FEE_EVIDENCE`, off by default (V28/V29 behaviour)

With it on, a recommendation stay offer is priced only when **every priced room's rate carries a `taxesAndFees` list and each entry states `included` as true or false**. This is the evidence the booking path requires. The new offer field is `feeEntriesStated`, from `offerFromRoomType`. Otherwise the offer is skipped (`feeRejections['fees-unconfirmed']`). A stay left with no offer fails with `no-fee-confirmed-offer`, and the card is not shown.

Listed excluded fees, such as a resort fee marked `included:false`, are priced into the total as before. **No price threshold is used as evidence;** the earlier draft's minimum nightly rate was removed at the owner's direction. Tests in `tests/backend/nuitee-live-stays.test.cjs` run through the real offer parser:
- missing list, or an entry without `included` → rejected;
- empty list or stated fees → accepted at any price;
- excluded resort fee → added to the total;
- switch off → unchanged.

## Questions for Codex

1. Does the recommendation path's Nuitée request return the same `retailRate.taxesAndFees` as the booking path? Is a stated empty list a reliable "no extra fees"?
2. Does Nuitée list US resort or destination fees as `included:false` entries? If not, this switch cannot detect them, and we need another documented field before activation.
3. Any objection to also requiring `feeEntriesStated` in the Stage 1 hotel step only? The switch is global to recommendation pricing, which is what activation turns on.

## Smallest validation (needs owner approval: paid)

`ops/opportunities/pilot/fee-evidence-diagnostic.cjs`, modelled on Codex's Warsaw diagnostic.
- **Calls:** **2 Nuitée rates POSTs, 0 Ignav, no retries, no prebook.** The stays are the validated card's: Las Vegas Dec 14–17 and Dallas Dec 17–21, 2026, two adults, one room, CAD.
- **Records:** rates returned, rates with fees stated, excluded-fee entries and descriptions, and the cheapest offer with the switch off and on.
- **Pass:**
  - Las Vegas either lists its mandatory fee (priced in), or the offer without stated fees is rejected with the switch on;
  - Dallas keeps at least one offer with the switch on, so the rule does not empty normal markets.
