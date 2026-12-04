# GV-REC-V2-V48: date-pass activation and the next controlled validation (proposal; nothing done)

**Status:** proposal for owner approval, 4 December 2026.
- Nothing here has been deployed, switched on or paid for.
- **Depends on:**
  - PR #257, the date pass, off by default;
  - `fix/flight-quality-selection`, the flight-quality rule for V2 live checks.

## 1. Release under test (V48)
- **Code:** `main` with the flight-quality correction and the date pass merged, packaged like V47 (`ops/release/package-backend.cjs`).
- **SerpApi:** PR #248 may be in the same code, disabled. Its pilot is a separate experiment (`GV-SERPAPI-V2-PILOT-EXPERIMENT.md`).
- **Deployment:** `update-function-code` with the revision guard, then `publish-version`.
- **Rollback:** version 47 stays published as the rollback baseline. Versions 46 and 45 are also kept.

**Settings at deployment:** unchanged from V47.
- The flight-quality rule is on for V2 live checks through the code default. `PLANNER_V2_FLIGHT_QUALITY=off` rolls it back.
- `PLANNER_V2_DATE_PASS` stays unset.

## 2. Phase A: V48 with the date pass off (flight quality only)
**Searches:** two team searches, identical to V47.
- Toronto, one adult, flexible dates, `?gvteam=v2`.
- C$2,500 then C$3,000, at least 2 minutes apart.

**Allowance:**
- Ignav at most 30 requests (V47 used 15);
- Nuitée at most 20;
- SerpApi none.

**Read with:** `ops/planner-v2/validation-report.cjs`, plus the new `verified[].flightQuality` per leg (choice, cheapest, premium, rejections).

**Pass:**
1. No shown V2 leg has a connection of 4 hours or more, or more than one stop.
2. Every V2 leg whose cheapest itinerary failed the rule is logged with its premium.
3. No shown trip is over budget. A trip that fails because the acceptable flight is dearer is a correct rejection, not a regression.
4. Median total latency at most 26.1 s, the V46/V47 limit.
5. The flight live/planned median is reported with and without the legs where the rule changed the choice. The V47 median was 1.07.

## 3. Phase B: date pass on (one setting)
**Apply** after phase A passes, with owner approval:
```
node ops/release/activate-week1.cjs --step v2-date-pass --activate --expected-code <V48 sha256> --dry-run
node ops/release/activate-week1.cjs --step v2-date-pass --activate --expected-code <V48 sha256> --approved
```
- This changes only `PLANNER_V2_DATE_PASS`. Values are never printed.
- `--deactivate` is the exact rollback.

**Searches and allowance:** the same two searches and the same allowance as phase A.

**Additional reads:** 24 DynamoDB Queries per search, about 120 read units (measured). No provider requests.

**Pass:**
1. `reads.datePass.partitions` ≤ 24 per search, and the truncated count is reported. On 4 December only Paris for December was cut.
2. **Multi-city:** at least one multi-city V2 trip passes the flight, hotel, guard and budget checks and is shown at C$3,000. At C$2,500, at least one multi-city trip is checked.
3. **Intercity legs:** those planned from the date pass are checked by the flight-quality rule. Report live/planned for them separately. The offline estimate is live ÷ date pass of about 1.3, against a planned ratio of 1.89.
4. **Affordable slots:** the most confident affordable single-city trip (Mexico City in V47) is still checked in the first round.
5. Latency and budget criteria as in phase A.

## 4. What the two phases measure
- **A against V47:** the effect of the flight-quality rule alone.
- **B against A:** the effect of the date pass alone, with the same rule.
- **SerpApi:** measured in its own experiment after B, or after A if B is not approved. Each contribution is measured separately.

## 5. Data still required
- **Intercity calibration:** a separate `travelpayouts-date-pass` ratio needs more matched observations. There are 30 pairs so far, from the 4 December live cache; phases A and B add more.
- **Calendar flight quality:** calendar cells store the cheapest itinerary with at most one stop, with no duration or connection length. Planned prices can therefore be below the price of an acceptable itinerary. A collector change to store duration and the longest connection per cell is a separate item.
- **Codex winter benchmark (GV-003):**
  - YYZ↔YWG schedule instances;
  - a benchmark-fresh Lisbon→Porto fare;
  - a protected Barcelona→Toronto itinerary.

  None can be obtained without new provider requests. Calendar requests return prices only. The 10 remaining December calendar requests stay unspent.
