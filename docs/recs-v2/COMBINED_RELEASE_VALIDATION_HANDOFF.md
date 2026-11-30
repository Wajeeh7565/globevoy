# Combined Stage 1 and Opportunity Engine release validation

Claude owns the integrated deployment. Use the combined `integration/opportunity-engine-rc` revision, with this pilot-only validation patch. It contains the supplier diagnostics at `1ff22d1`, which has the same Git patch ID as `ffc2697`. Keep flight learning and the automatic catalogue builder off. This handoff supersedes the standalone Stage 1 production plan.

## Before authorizing live calls

- The catalogue bucket listed zero objects, including the production and pilot prefixes. A successful Stage 1 fallback does not validate the Opportunity Engine. Claude needs a fresh approved Toronto catalogue and provider-retention clearance or an approved retention-conforming publication plan before production activation. Validate the catalogue's freshness and eligible Toronto candidates before arming the pilot.
- Reuse `globevoy-verification-738a98d` as the private combined arm, with the integrated `pilot.cjs`, `GV_PILOT_ARM=opportunity`, and the existing expiry/arming controls. The pilot role needs time-boxed read permission for only the approved catalogue prefix. Keep the existing private V28 pilot idle and preserve the original guarded candidate ZIP for cleanup. AWS changes require approval.
- Put preflight and both potential live calls in one shared ledger owned by Claude. Use synchronous direct invocation with the scoped invoker. Record the intent before invoking, use one AWS CLI attempt, and never retry an ambiguous outcome. The runner rejects an absent, expired or failed combined preflight.

## Minimal validation

Use a single combined arm. Request approval for two Toronto member calls, solo first at C$3,500, then couple at C$4,000, with a 15-second verification session and at most 20 combined Ignav/Nuitée sends each. The two-call maximum is 40 sends, including at most 40 Ignav sends. Stay within the existing provider authorization boundary. Nuitée account-specific overage is unresolved. Reuse the previous private V28 comparison and successful Warsaw diagnostic as context. Their inputs and timings do not support a new matched-performance claim.

First run the following command with no execution flag to confirm the plan. Use one approved ledger for `--preflight` and, only after separate spend approval, `--execute` with `--max-invocations 2 --max-sends 40` and the approving owner. Keep the private arm disarmed during preflight. Stop on a safety failure, an ambiguous response or a catalogue fallback. Disarm and restore the original guarded artifact after the window.

```powershell
node ops/opportunities/live-comparison.mjs --arms s1oe --cases tor-3500-solo-member,4000-couple-member --function-s1oe globevoy-verification-738a98d
```

Pass requires the approved catalogue version to be used on both calls and at least one qualifying verified itinerary per party size. Keep strict multi-city eligibility at these budgets. Record exact flight dates/prices, matching live private-stay dates, fees, hotel quality, total and utilization against C$3,150 or C$3,600, stage-level latency and rejection reasons, and actual Ignav/Nuitée sends including cancellation. An empty compliant response leaves availability unvalidated. This two-case gate gives release safety evidence, not a statistically meaningful estimate of availability or savings.

## Combined production gate and rollback

The public function URL targets unqualified `$LATEST`. The preserved V28 rollback ZIP matches AWS CodeSha256 `5kNIhdHgZIWmkVMtQ/vrQuX5q8x69qiBPSNyeuGCWHk=`. The immutable V28 environment is the configuration restore reference. TTL remains disabled. Obtain separate approval for release and any production spend. After dark package checks, enable the approved combined settings together once both private cases pass. For the initial Toronto release, scope catalogue publication and consumption to the validated geography. Keep current verification limits and the exact 90% final gate. An Opportunity Engine incident can be contained by disabling its flag. Full rollback restores the original V28 code and configuration and verifies both before resuming.
