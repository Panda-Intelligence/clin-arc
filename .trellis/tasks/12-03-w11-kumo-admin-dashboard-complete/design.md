# W11 design

## Ownership and interfaces
- Worker routes authenticate admin requests before mutation payload handling.
- `MinimalControlPlaneService` owns in-memory state and signing. `CloudflareD1AndR2Store` owns persisted metadata/object access. Both expose equivalent admin behavior.
- Proposed POST routes: `/v1/admin/activations/revoke` with `codePrefix`; `/v1/admin/seats/release` with `seatId`. Reject ambiguous revocation rather than altering multiple unrelated records.
- Existing overview adds activated devices and recent admin audit rows. The UI refreshes authoritative state after successful mutation and preserves explicit errors on failure.
- Rule publishing uses a complete canonical eight-category rule pack when no custom JSON is provided. Custom JSON is bounded and validated against the desktop contract before signing/storage. Published versions are immutable; downloading a signed blob must yield those exact validated bytes.
- Input failures return bounded error codes; no exception details, admin tokens or full activation codes in audit logs.

## Persistence and compatibility
Use additive control-plane migrations, independently of the desktop Prisma schema. Seat accounting must retain the issuing-code association, including an explicit safe strategy for legacy rows that cannot be attributed. Delete/decrement is atomic or idempotently conditional. Audit rows reflect actual operations; R2/D1 publication must not report success after a partial storage failure.

## UI
Reuse Kumo controls and existing semantic tokens. Subscription defaults derive from fetched records, and empty or stale selections cannot submit. Numeric inputs use integer/range validation. The mutation boundary catches both HTTP and network/JSON errors. Revocation/seat release require an in-product confirmation dialog because they affect entitlements. Full activation codes appear only in their one-time success result.

## Agent boundary
Internal operations capability. No new research CLI command or MCP tool is registered; the existing bearer-authenticated HTTP API is the deliberate automation boundary.

## Rollback and limits
No cloud environment is changed in this task. Existing local preview data remains isolated; additive schema changes are retained rather than rewriting prior migrations. Work continues on the existing feature branch to preserve unfinished changes. Local integration into `clinarc-main` is allowed only after final validation; no public push or release is needed.

## Seat-bound renewal discovered during review
POST `/v1/licenses/refresh` requires exact `{subscriptionId, seatId, deviceFingerprintSha256}`. Missing binding returns 400 `SEAT_BINDING_REQUIRED`; a released or mismatched binding returns 403 `SEAT_NOT_ACTIVE`. The desktop sends its existing locally generated fingerprint and stored seat ID. Cached leases are not retroactively invalidated. Code revocation retains its existing new-activation-only semantics. This closes the W11 release path without changing subscription billing.
