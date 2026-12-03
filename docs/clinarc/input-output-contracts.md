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
