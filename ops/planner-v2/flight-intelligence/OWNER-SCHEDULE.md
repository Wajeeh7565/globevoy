# Owner-supplied schedule intake

This offline adapter consumes original AeroDataBox responses supplied under the owner's data rights. It sends no requests. See the [provider flight schema](https://doc.aerodatabox.com/docs/openapi-direct-v1.json) for the underlying movement, update-time and codeshare fields.

Use a local JSON packet with these fields.

| Field | Contract |
|---|---|
| `schema`, `authorizedOffline` | `gv-adb-offline-v1` and `true` |
| `asOf`, `from`, `to` | UTC capture cutoff and inclusive travel dates |
| `airports[]` | Physical IATA `code`, stable planner market `city`, IANA `timezone`, `identitySource`, and existing country/coordinates if known |
| `captures[]` | Original `response`, `fetchedAt` UTC, and, for airport wide captures, authorized `airport`, `windowStartUtc` and `windowEndUtc` |

The adapter computes airport wall times from scheduled UTC instants, flags inconsistent provider local times, and preserves `lastUpdatedUtc` separately from capture time. Duplicate rows retain the latest provider revision. Equally dated conflicting revisions are excluded. A codeshare-only listing cannot establish a separate operating frequency. An unknown operator can support a timed discovery lead. Only operator-confirmed flights enter the existing default journey path. YYZ has one primary Toronto market identity. Niagara Falls needs a separate directed gateway-transfer record.

```text
node ops/planner-v2/flight-intelligence/owner-schedule.cjs <local-packet.json>
node ops/planner-v2/flight-intelligence/experience-leads.cjs <local-packet.json>
```

The second command can also use the existing public schedule excerpts without a packet. It evaluates temporal leads independently of price, with FIX-4 usability and local convenience, interest evidence, and optional sourced ground excursion leads. The output uses the same destination and trip vocabulary as the shared pool. It cannot establish purchase availability, a same-ticket connection, through fare, or accommodation price. Without explicit route-day denominators, daily observations are documented counts, with weekly frequencies and seasonality unresolved. Keep raw owner data and emitted schedules outside Git.
