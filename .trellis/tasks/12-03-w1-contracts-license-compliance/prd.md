# PRD: W1 — Contracts, License Ledger, and Compliance Readiness Board

## Goal & User Value

Establish the legal, data-licensing, and schema foundation required before any parser, rule engine, cloud control plane, or model experiment touches clinical trial documents — eliminating the existential risk of training/testing on unlicensed materials or making unsupported regulatory/Part-11/SaMD claims (Master Plan v004 §3, §5, §6, §7 Week 1).

## Confirmed Facts

- Master Plan §5.1 audited 6 data/tool sources (`CDISC sdtm-adam-pilot-project`, `ClinicalTrials.gov` attachments, `PMC` literature, `REDCap` community test sets, cloud teacher distillation, and `PyMuPDF`) and found critical gaps between "publicly downloadable" and "permitted for commercial redistribution, modification, or model training".
- Repository `package.json` in `clin-arc` already provides Apache-2.0 / MIT document libraries (`@aipoch/pdf-structure`, `@embedpdf/pdfium`, `pdfjs-dist`, `pdf-lib`, `tesseract.js`, `jszip`, `saxes`, `styled-exceljs`, `papaparse`) with zero `PyMuPDF` dependency.
- Master Plan §6 requires a 5-track compliance board with owner, status, and due date, and mandates written sign-off on National Security (§6.1), SaMD copy redlines (§6.3), and ICO personal-data classification (§6.4) prior to signing the first paid pilot.

## Requirements

- **REQ-W1A-1 (Canonical Contracts)**: Define shared TypeScript/Zod schemas and contract docs for:
  1. `SourceDocumentDescriptor` (file SHA-256, role `PROTOCOL | SOA | ICF`, version string, read-only staging ref);
  2. `AnchoredClinicalFact` & `ParseDiagnostic` (section/page/bbox/cell locator, timepoint anchor + direction, unit, conditional flag, explicit parse-failure codes);
  3. `ConsistencyFinding` with mandatory **tri-state status** (`CONFLICT | NEEDS_HUMAN_VERIFICATION | INSUFFICIENT_EVIDENCE`), dual-side verbatim quotes, and rule version ID;
  4. `MinimalCloudEventPayload` (strict field whitelist: `eventType`, `ruleId`, `status`, `versionId` — schema-level rejection of unknown keys, paths, or free-text strings).
- **REQ-W1A-2 (9-Field License Ledger & Fixture Separation)**: Create a structured, machine-validated License Ledger (`docs/clinarc-license-ledger.json` + human-readable doc) recording every dataset and parser library with all 9 required fields (§5.3: `source`, `rightsHolder`, `version`, `canDownload`, `canProcess`, `canUploadThirdParty`, `canTrain`, `canRedistribute`, `evidenceAndRestrictions`), keeping evaluation rights strictly separate from training rights. Curate **3–5 license-cleared Protocol/SoA/ICF sample sets** split by study family into disjoint `dev/` and `blind-eval/` manifests.
- **REQ-W1A-3 (5-Track Compliance Readiness Board)**: Document actionable compliance checklists, cloud-retained field inventory (§6.4 anonymization vs. pseudonymization under UK ICO guidance), SaMD prohibited/allowed terminology list (§6.3), UK UCTA liability cap review items (§6.5), and US 28 CFR Part 202 / BIOSECURE entity & contractor questionnaire (§6.1–§6.2).

## Ordering & Dependencies

- **Upstream**: None (Wave 1 root task; starts immediately).
- **Downstream Consumers**: Blocks `12-03-w2-document-parser-fact-ir`, `12-03-w2-rule-dsl-tristate-engine`, `12-03-w3-cloud-control-plane-minimal`, and `12-03-w4-blind-eval-and-conditional-slm`.

## Acceptance Criteria

- **AC-W1A-1**: Shared Zod contract schemas compile cleanly under `npm run typecheck` and unit tests verify that `MinimalCloudEventPayload` rejects any payload containing extra properties, file paths, or strings exceeding identifier length caps, and that `ConsistencyFinding` enforces tri-state + anchor completeness.
- **AC-W1A-2**: License validation test verifies 100% of registered fixtures have populated 9-field ledger entries, zero AGPL libraries exist in `package.json`, and `dev` vs. `blind-eval` manifests share zero study/protocol family IDs.
- **AC-W1A-3**: Compliance board document under `docs/` enumerates all 5 tracks (§6.1–§6.5) with explicit owner placeholders, gate statuses, and complete cloud-field PII/pseudonymization mapping.

## Out of Scope

- Writing parser extraction logic, Rule DSL evaluation, UI components, or Cloudflare Worker deployment code (owned by subsequent tasks).
- Issuing formal external legal counsel opinions (this task prepares the exact technical field inventory and structured counsel brief).
