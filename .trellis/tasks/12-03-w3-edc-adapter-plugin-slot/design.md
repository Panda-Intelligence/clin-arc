# Technical Design: W3 — Pluggable EDC Draft Spec Exporter and Sandbox-Gated Adapter Slot

## 1. Plugin Slot & Verification State Machine

- **Module Layout**:
  - `src/shared/clinarc/edc-adapter-contract.ts`: defines `EdcVerificationTier` (`DRAFT_UNVERIFIED | TIER_1_STRUCTURAL | TIER_2_SME_SEMANTIC | TIER_3_SANDBOX_VERIFIED`), `SandboxVerificationReceipt` (`vendor`, `targetSystemVersion`, `customerLibraryId`, `licenseLedgerRef`, `roundTripDiffHash`), and `EdcAdapterPlugin`.
  - `src/main/clinarc/edc-adapters/generic-draft-spec.ts`: default enabled exporter generating multi-sheet Excel (`Visits_Schedule`, `Procedures_Forms`, `Variables_Units_Draft`, `Footnotes_Conditions`, `Source_Traceability`) via `styled-exceljs` and CSV via `papaparse`.
  - `src/main/clinarc/edc-adapters/rave-als/` and `src/main/clinarc/edc-adapters/veeva-odm/`: isolated optional plugins registered via explicit plugin registry; neither imports from the other.
- **Hard Labeling Guard**:
  - Export filenames and cover sheets automatically prepend `DRAFT_CANDIDATE_` unless a matching `SandboxVerificationReceipt` (`TIER_3_SANDBOX_VERIFIED`) is verified at export time.
