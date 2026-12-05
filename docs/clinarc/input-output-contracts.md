# ClinArc Week 1 Input / Output Contracts (Master Plan v004)

## 1. Product Positioning & Mandatory Terminology
- **Product Name**: `ClinArc` (strictly zero `AI`, `Assistant`, `Copilot`, or `GPT` suffixes).
- **Pre-Review Mode**: `本地方案一致性预审` (`Local Protocol Consistency Pre-Review`).
- **Primary Deliverable**: `QA 审阅报告` (`QA Review Report`, non-CSR).
- **Audit Record**: `可验证的审阅事件记录` (`Verifiable Review Event Log`, SHA-256 hash-chained local log; never claimed as 21 CFR Part 11 certified or hardware WORM).

## 2. Check-Track MVP Input Scope
- **Supported Roles**: `PROTOCOL`, `SOA` (Schedule of Activities), `ICF` (Informed Consent Form).
- **Read-Only Guarantee**: Source files are opened strictly read-only with SHA-256 integrity verification (`ImmutableInputAuthority`); all parsed IR, event logs, and exported reports are written to a disjoint output directory.

## 3. Tri-State Finding & Explicit Parse Status Contract
- **Parse Status**: `PARSED_CLEAN` | `PARSE_DEGRADED` | `PARSE_FAILED`. Degraded/failed pages or tables are surfaced at the top of every QA Review Report and can never resolve as a silent pass.
- **Finding States**: `CONFLICT` | `NEEDS_HUMAN_VERIFICATION` | `INSUFFICIENT_EVIDENCE` (each anchored with `AnchorQuoteEvidence`).

## 4. Cloud Minimal Control-Plane Boundary
- Only `MinimalCloudEventPayload` (`schemaVersion`, `eventType`, `ruleId`, `status`, `versionId`) may traverse the control-plane boundary; document text, quotes, and file paths are rejected locally and at Worker ingress (`HTTP 400`).

## Local review recovery and retention

Each new pre-check gets an isolated `ClinArc-Review-*` directory beneath the selected output root, including when an operator reuses a study label. The UI returns the actual export location and lists saved review rounds. The desktop keeps each round's recovery checkpoint in a dedicated SQLite file under the app profile's `clinarc-sessions/review-rounds/`. Commit transactions keep the last complete checkpoint after interruption. A concurrent edit from an older open copy requires reopening the current checkpoint.

On desktop the recovery data and index summary are AES-256-GCM encrypted. The per-profile key in `desktop.key` is wrapped by Electron's operating-system credential store. An unavailable store or Linux `basic_text` prevents saving a new clinical session. The Node-only synthetic evaluation harness uses its isolated profile and an owner-readable headless key. Word, Excel, CSV, JSON and Markdown reports are readable exports in the chosen output folder; users can separately export a passphrase-protected evidence bundle. The original inputs stay in their own directory.

To remove an obsolete recovery checkpoint, close ClinArc, use the selected saved session's `stateFilePath` in its local session summary, and remove the corresponding `.sqlite` from the profile. Treat readable reports, exported evidence bundles and workstation backups under the sponsor's retention policy separately. Retain `desktop.key` for every remaining checkpoint and verify recovery on the original operating-system account when backing up the profile. A legacy indexed JSON session is authenticated against its source hashes and review-event chain on open, then migrated to protected storage before its old file is replaced by a reference. Previously exported or backed-up copies remain subject to the same retention policy.
