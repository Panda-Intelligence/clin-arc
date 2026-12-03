# W11: Complete Kumo admin dashboard, validation, merge and preview

## Goal
Continue the existing ClinArc W11 implementation in the user's Mac repository, making the isolated operations dashboard usable end to end and validating it before local integration.

## Confirmed scope
The current branch is `clinarc/w11-kumo-admin-dashboard-complete`, based on the completed local W1–W10 commits. Existing unfinished changes add admin audit events, activation revocation, seat release and a canonical rule-pack validator. The user's instruction on 2026-12-03 is to continue development in this repository. This task completes that bounded work using the existing Kumo design, local preview, and synthetic fixtures.

## Requirements
- R1: Authenticated administrators can issue leases and activation codes, revoke a code, release an activated device seat, and see the resulting state and audit events.
- R2: Seat release restores capacity to the correct issuing activation code. Repeated or concurrent operations must not corrupt counts or delete unrelated seats. Revocation must not affect an ambiguous code prefix silently.
- R3: Default and custom signed rule packs contain valid desktop-compatible versioned rules. Invalid JSON/schema/version/channel, duplicate publication, and missing required storage fail explicitly before success is reported.
- R4: The dashboard selects real subscriptions from fetched data, supports empty state, displays mutation/network failures, and retains useful form input after failure. Pending actions prevent duplicate submissions.
- R5: D1/R2 and in-memory modes follow the same API behavior. Administrative changes are observable in a bounded audit list; credentials, full activation codes and clinical document content do not enter audit/overview.
- R6: Changes preserve the isolated control-plane boundary, local-first document processing and existing Kumo components. CLI/MCP boundary: this is internal operator administration, exposed only through the authenticated control-plane HTTP API and dashboard, not the research Agent CLI/MCP registry.
- R7: Desktop lease renewal is bound to the activated seat, subscription and per-install device fingerprint; released or mismatched seats cannot mint a new lease. Legacy cached records without a seat binding require reactivation for renewal. Existing signed leases keep their original expiry/grace; activation-code revocation blocks new activation without canceling existing seats.

## Acceptance criteria
- AC1: Positive and negative API tests cover each changed operation, strict input rejection, authorization, idempotency, and no secret leakage.
- AC2: The real SQLite D1 adapter runs the additive migrations and proves state survives Worker recreation; original-code seat accounting remains correct.
- AC3: Sign -> download -> signature/schema verification accepts a complete pack and rejects invalid or duplicate publication.
- AC4: Dashboard build/typecheck/SSR checks pass, and real browser interactions exercise selection, mutation state refresh and error feedback where the installed browser runtime is available.
- AC5: ClinArc regression and offline audit are run after the final material edit. Evidence records exact commands, results and uncovered deployment/SME limits.
- AC6: Final diff receives an independent review; work is recorded in the existing Trellis task and integrated locally only after checks.

## Out of scope
Cloud deployment, paid billing operations, real clinical document uploads, public releases, new generative/SLM features, and claims of production certification. Existing downstream security or deployment gaps discovered outside W11 are recorded rather than hidden.

## Blocking questions
None for this bounded continuation.
