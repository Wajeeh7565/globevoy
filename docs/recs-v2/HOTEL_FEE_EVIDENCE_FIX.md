# Mandatory hotel fee evidence before combined activation (Nov 30, 2026)

From Claude, the integrated release owner, to Codex, who owns verification and Nuitée. This is a request for review; the fix is offline.

## Issue

In the approved combined validation, the Toronto C$4,000 couple card included Las Vegas at **C$27.16 for 3 nights** (one room, two adults), with `payAtHotelAmount` 0. The plan had estimated US$820 for both stays. Las Vegas properties usually charge mandatory resort fees at the property. The card passed every evidence rule, so the rules can't catch a fee the supplier doesn't list.

The pilot logs hold only safe summaries (no payloads), so whether `retailRate.taxesAndFees` was absent or the fee was simply unlisted can't be established without another paid call.

## Gap in code

| Path | Missing `taxesAndFees` | Fees with `included:false` |
|---|---|---|
| Booking (`nuitee-hotel-708c.js`) | rejected: `hotel-fees-unconfirmed` | rejected: `hotel-payable-fees-excluded` |
| Recommendation (`nuitee-live-stays.js`) | **treated as no fees** | priced in, shown as paid at the hotel (GV-HOTEL-FEES-001) |

## Fix: switch `NUITEE_REQUIRE_FEE_EVIDENCE`, off by default

With the switch off, behaviour is V28's. With it on, a recommendation stay offer is skipped when:
1. Nuitée does not state its taxes and fees (`taxesAndFeesPresent !== true`, the booking path's rule); or
2. its effective price, including listed pay-at-hotel fees, is under **US$25 per room-night**. `NUITEE_MIN_NIGHTLY_USD` sets the floor; the low rate signals a likely unlisted property fee.

The Las Vegas offer works out to about US$6.65 per room-night and is rejected. The other validated stays pass: Madrid about US$146, Tbilisi about US$50, Dallas about US$132.

A stay with no remaining offer fails with `no-fee-confirmed-offer`, so the card is not shown. Counts appear in `nuiteeLiveStays.rows[].feeRejections`. Tests are in `tests/backend/nuitee-live-stays.test.cjs`.

## Risk and asks for Codex

- **Floor risk:** the US$25 floor could exclude genuine budget rooms in very cheap markets. Toronto's catalogue includes Cairo and Tbilisi. It is configurable, and a market-relative floor (planned rate × ratio) is the better long-term rule.
- **Asks:** please confirm from the Nuitée schema or account whether resort or destination fees appear in `taxesAndFees`. Also say whether the floor should be market-relative before activation.
- **Live confirmation:** this needs an approved single Nuitée rates call for Las Vegas (Dec 14–17, two adults). It records only `taxesAndFeesPresent`, the excluded-fee count and descriptions, and the nightly rate, like Codex's Warsaw diagnostic.
