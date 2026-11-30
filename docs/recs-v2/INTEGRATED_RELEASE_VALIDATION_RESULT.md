# Integrated release: live validation result (Nov 30, 2026, 14:5x UTC)

Owner-approved:
- 2-hour pilot permissions (window end 16:52:46Z);
- catalogue read on `opportunities-firstrun/*` only;
- two live calls, at most 20 provider requests each and 40 in total, with the existing 15 s verification deadline.

Everything ran on the reused private candidate function `globevoy-verification-738a98d`, armed `opportunity`. That is Codex's guarded wrapper with combined-evidence checks (`c3989d0`), on commit `939b9e6`. The integration package is pilot ZIP `jabL+pga…`. Calls were direct invoke through the scoped invoker, with one attempt each and one shared ledger (`.cache/live-validation-20261130T1453`). Flight learning stayed off.

## Before spending

- **Provider-free local run** of the packaged code, with every provider fetch blocked before the network. Both cases used the real catalogue, version `opportunity-engine-v1.f2.20261130143059.lvrq53`:
  - solo: 59 eligible groups, 14 planned after the arrival-night guard;
  - couple: 14 eligible groups, 8 planned.
- **Disarmed preflight** (0 sends): fares, Price Index, hotel memory, catalogue `present`, Ignav and Nuitée production keys all OK. The runner refuses to execute without it.

## Results: both pass

| | Toronto C$3,500 solo member | Toronto C$4,000 couple member |
|---|---|---|
| Catalogue | `used:true`, version `…143059` | `used:true`, version `…143059` |
| Evidence violations (Codex's checks) | none | none |
| Verified card | Toronto → Madrid → Tbilisi → Toronto, Jan 23 – Feb 2, 2027 | Toronto → Las Vegas → Dallas → Toronto, Dec 14–21, 2026 |
| Exact live flights (CAD, all exact-date, quoted at check time) | 400.00 + 144.00 + 684.00 = 1,228.00 | 479.00 + 277.00 + 689.00 = 1,445.00 (2 adults) |
| Live private stays (CAD, dates = arrival/departure) | Madrid 3 nights, 595.52 (rating 9.6); Tbilisi 5 nights, 338.38 (8.6); fees 0 | Las Vegas 3 nights, 27.16 (8.3) ⚠; Dallas 4 nights, 720.15 (9.0); fees 0 |
| Verified total | **C$2,161.90**: 61.8% of entered, within the C$3,150 protected limit | **C$2,192.31**: 54.8% of entered, within the C$3,600 protected limit |
| Provider requests | 11: Ignav 9 (3 HTTP 200, 6 cancelled at the deadline), Nuitée 2 (2 HTTP 200) | 12: Ignav 10 (3 HTTP 200, 7 cancelled), Nuitée 2 (2 HTTP 200) |
| Time | 18.6 s page, 15.0 s verification (deadline stop) | 16.6 s page, 15.0 s verification (deadline stop) |
| Checks | 3 | 3 |

**Totals:** 2 invocations, **23 of 40** approved requests, 0 blocked, no stop rule fired.
- Ignav: 6 HTTP 200 (about US$0.012). The 13 deadline-cancelled sends have unconfirmed billing (at most about US$0.026 more).
- Nuitée: 4 rate requests; billing uncertainty accepted by the owner.

The baseline is Codex's earlier run of the **same couple case**: both V28 and Stage 1 showed **0** verified cards (flights came in 1.7× over plan). The combined arm verified a qualifying card with 12 requests.

## Findings to act on

1. **⚠ Las Vegas stay at C$27.16 for 3 nights (couple), with fees recorded as 0.** Las Vegas hotels usually charge mandatory resort fees at the property. The card met every evidence rule, but the fee field may be incomplete for this supplier or market. Check before relying on Las Vegas cards (no provider spend: inspect the stored rate in the logs). This is not fixed in this release.
2. **One card per page, not three.** Both pages hit the 15 s deadline after 3 checks, with Ignav sends cancelled. The first verified card arrives, but the deadline (not the 20-request budget) limits extra cards. This matches Codex's latency finding.
3. **Budget use is 55–62%,** below the 85–90% Best Use target. Safe, but the upgrade step didn't reach the band within the deadline.

## Cleanup (done)

- The candidate function is restored to Codex's original guarded ZIP (`6KssWzzI…`), arm `candidate`, disarmed, with the opportunity settings removed.
- The pilot permissions expire at 16:52:46Z (invoke is limited to the candidate function until then).
- Production `$LATEST` is unchanged (`5kNIhdHg…`, V28).
