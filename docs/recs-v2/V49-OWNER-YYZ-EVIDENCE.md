# Recovered Toronto departure evidence

Run `node ops/planner-v2/flight-intelligence/yyz-owner-audit.cjs <local authorized originals directory> <evaluation-as-of UTC> [fare snapshot]`. The tool checks the original response SHA-256 digests and counts before parsing. Raw provider responses stay local and outside Git. Do not substitute an acquisition time for the evaluation timestamp.

The three January 12, 2027 departure intervals form a single Toronto-local day. Timed records retain the UTC instants and derive local clocks from verified airport zones. Flight numbers with unknown operating status remain unconfirmed, even if a reporting airline is present. The adapter does not infer seats, weekly or seasonal service, reverse schedules or onward availability from these files.

Use a Node runtime with the updated IANA zone data, such as Node 24.22.3 with tzdb 2026e. Older bundles can apply obsolete winter offsets in Manitoba, Alberta and British Columbia. The audit verifies the relevant reference offsets before reading the capture and records the runtime versions. [IANA tzdb release notes](https://data.iana.org/time-zones/tzdb-2026e/NEWS)

The audit separates physical airport identity and market membership. A registry airport or reviewed metro group must corroborate the mapping and clock. Airport-only and ambiguous rows stay in the diagnostics. A matching provider identifier does not change city eligibility.

The price-independent report ranks observed outbound leads and uses already sourced destination facts for interest. Possible dates in the fare preflight are inventory only. Capture time and return evidence are required before the owner data can enter a comparable whole-trip benchmark. The matched benchmark bypasses owner-only schedule rows whose capture time is unrecorded.
