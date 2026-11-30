# Integrated release: minimal live validation plan (Nov 30, 2026)

This plan covers one production upgrade that ships Verification Stage 1, Codex `ffc2697` and the Opportunity Engine, with independent switches and V28 rollback. Nothing in it has run yet. **Every step needs approval** (paid provider requests and a pilot AWS change).

## What we already know (no repeat spend)

| Evidence | Source | Result |
|---|---|---|
| V28 vs Stage 1, Toronto C$4,000 couple | Codex, 06:08 Toronto time | Both arms showed 0 verified cards. Stage 1 used 8 sends and V28 used 23. The cause was live flights at **1.70×** the planned price (C$1,890 planned vs C$3,207 live). |
| V28 vs Stage 1, Toronto C$2,250 couple | Codex renewed preflight | Covered by Codex's ledger; not repeated. |
| Nuitée rates, Warsaw control | Codex, 1 approved send | HTTP 200, 20 hotels, all with qualifying private rooms, 4.96 s. **Hotels are not the blocker.** |
| Supplier error classes, send reconciliation | Codex `ffc2697`, integrated | Offline tests pass. Supplier errors no longer exclude a route from Shuffle; only inventory outcomes do. |
| Opportunity catalogue, 24 h cap | Step B, built 14:31 UTC | 456 origins, 56,689 groups, 519 destinations, 0 expired, 0 errors, 13,723 reads (about US$0.002). |

Opportunity catalogue trips per party and budget:

| Origin | Party | C$3,000 | C$3,500 | C$4,000 |
|---|---|---|---|---|
| Toronto | Solo | 23 | 59 | 113 |
| Toronto | Couple | 2 | 4 | 14 |
| London | Solo | 499 | – | – |

The question still open is whether the Opportunity Engine arm turns catalogue opportunities into **live-verified** cards within 20 sends and 15 s, where V28 and Stage 1 showed none.

## Plan: 3 invocations, opportunity arm only, at most 60 sends

The V28 and Stage 1 arms are **not** re-run: Codex's ledger is the baseline. All three cases use the same wrapper inputs as Codex's.

| # | Case | Why | Cap |
|---|---|---|---|
| 1 | `4000-couple-member` | The same case Codex ran on V28 and Stage 1, so it is a direct comparison | 20 sends |
| 2 | `tor-3500-solo-member` | Toronto solo with 59 catalogue trips; three-city send budgeting | 20 sends |
| 3 | `lon-3000-solo-member` | Outside Toronto, with a deep catalogue (499 trips) | 20 sends |

**Cost ceiling:** 60 sends.
- Ignav is about US$0.002 per HTTP 200, so at most about US$0.12.
- Nuitée standard rates are listed as free within the account's usage terms; the marginal charge has not been reconciled.

**Stop rules:** the runner stops on the first failure.
- a card above the protected 90%;
- a shared or hostel room;
- a date or stay violation;
- a flight-memory write;
- a blocked endpoint;
- a function error or ambiguous invoke;
- a repeated group.

**Pass criteria for the integrated release:**
- no stop rule fires;
- each call uses no more than 20 sends and completes in no more than 20 s;
- the catalogue is reported as `used:true` (or falls back cleanly with a reason);
- **at least one live-verified card in the three cases.**

If there are 0 verified cards, the Opportunity Engine switch ships **off**, and Stage 1 ships alone with the same package.

**Optional fourth call (+20 sends):** `tor-3500-solo-member` on the Stage 1 arm. It is a matched control for case 2. Codex's ledger has no solo baseline.

## Sequence

All runs are from this workstation; all calls are direct invoke and there is no Function URL.

1. **Pilot AWS change (APPROVAL).** Renew the shared pilot role's time-boxed window (2 h). It adds one `ReadOpportunityCatalogues` statement (S3 Get and List on `opportunities-firstrun/*` and `opportunities/*`, same expiry). Then create `globevoy-verification-opportunity`, disarmed:
   ```powershell
   pwsh ops/opportunities/pilot/Set-OpportunityPilot.ps1 -Arm opportunity -Action Create -ExpiresAt <window end> -AwsChangeApproved
   ```
   The ZIP is `.cache/opportunity-pilot.zip`: the integration package plus `pilot.cjs`.
2. **Preflight (free, 0 provider sends).**
   ```powershell
   node ops/opportunities/live-comparison.mjs --preflight --arms s1oe --profile default
   ```
   It should report the fares and Price Index present, the catalogue `present`, and production keys present.
3. **Arm (APPROVAL: spend).**
   ```powershell
   Set-OpportunityPilot.ps1 -Action Arm -LiveSpendApproved
   ```
   Then run:
   ```powershell
   node ops/opportunities/live-comparison.mjs --execute --approved-by "<owner>" --arms s1oe --cases 4000-couple-member,tor-3500-solo-member,lon-3000-solo-member --max-invocations 3 --max-sends 60
   ```
4. **Disarm immediately.** Let the window expire. Report the cards, sends, timing and catalogue use.

**Time limit:** the earliest catalogue variant expires at 2026-12-01 09:55 UTC. After that, a rebuild is free (about 4 minutes of DynamoDB reads, no provider calls).
