# Type Safety

> Type patterns and schema validation across IPC and cloud boundaries.

## Rules

1. **Zod Schema Validation at Every Boundary**:
   - Validate IPC payloads, imported rule packs, Fact IR snapshots, QA review exports, and cloud control-plane telemetry against `src/shared/clinarc/contracts.ts` (`z.object({...}).strict()`).
2. **Strict Cloud Metadata Whitelist**:
   - `MinimalCloudEventPayloadSchema` uses `.strict()` and bounded token patterns (`^[A-Z0-9_.-]{1,64}$`). Free-text fields, document quotes, file paths, and clinical content MUST NEVER cross the cloud boundary.
3. **Explicit Parse & Finding Unions**:
   - Never collapse `ParseStatus` (`PARSED_CLEAN | PARSE_DEGRADED | PARSE_FAILED`) into a boolean `ok`.
   - Never collapse `FindingState` (`CONFLICT | NEEDS_HUMAN_VERIFICATION | INSUFFICIENT_EVIDENCE`) into binary pass/fail.
