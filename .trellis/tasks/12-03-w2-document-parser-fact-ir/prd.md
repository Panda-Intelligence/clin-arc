# PRD: W2 — Deterministic Protocol, SoA, and ICF Parser with Anchored Fact IR

## Goal & User Value

Extract structured, source-anchored clinical facts (document versions, chapters, visit schedules, footnotes, units, operators, and conditional procedures) from read-only local `Protocol`, `SoA`, and `ICF` files (`.pdf`, `.docx`, `.xlsx`) into an encrypted local SQLite store — guaranteeing that every downstream check links back to an exact page/paragraph/cell quote and that **any parse failure or ambiguity is surfaced explicitly rather than faked as a clean pass** (Master Plan v004 §3, §4.1③, §7 W2, §9.2–§9.4).

## Confirmed Facts

- `clin-arc` provides `ImmutableInputAuthority` (`src/main/immutable-input-authority.ts`) for verified read-only input snapshots and `@aipoch/pdf-structure` (`packages/pdf-structure/`, Apache-2.0) + `@embedpdf/pdfium` + `pdfjs-dist` + `tesseract.js` + `jszip`/`saxes`/`styled-exceljs` — avoiding `PyMuPDF` AGPL licensing conflicts (§5.1, §9.4).
- Master Plan §4.1③ identifies three high-risk parser failure modes in clinical protocols: (a) OCR misreading comparison symbols (`≥`, `≤`, `±`), (b) mis-extracting visit timepoint anchors and directions (`Day 1 ± 2 days` vs. `within 48 hours before dosing`), and (c) treating footnote-qualified conditional procedures ("if clinically indicated" / "females of childbearing potential only") as unconditional mandatory checks.
- Master Plan §9.2 requires encrypted local storage where encryption keys never transit the cloud, storing structured anchored records rather than free-form natural-language "fact summaries".

## Requirements

- **REQ-W2A-1 (Permissive-License Read-Only Parsing)**: Ingest `.pdf` (digital and scanned), `.docx`, and `.xlsx` files exclusively via `ImmutableInputAuthority` read-only staging using Apache-2.0/MIT/ISC libraries only. Reject unsupported/corrupted formats explicitly without executing embedded macros or external links (§9.2).
- **REQ-W2A-2 (Clinical Structure & Footnote Binding)**: Extract and link:
  1. Document header/cover metadata (protocol ID, version identifier, effective date);
  2. Section tree + verbatim text spans with page number, paragraph index, and bounding-box/offset coordinates;
  3. Cross-page & merged-cell SoA tables normalized into `[Visit Column × Procedure Row]` cells while **preserving attached superscript/symbol footnote markers and conditional qualifier flags**;
  4. Structured timepoint expressions (`anchorEvent`, `direction`, `offset`, `windowLower`, `windowUpper`, `unit`), numeric/unit pairs, and inequality operators.
- **REQ-W2A-3 (Fail-Loudly Parse Diagnostics)**: Whenever OCR confidence drops on symbols/digits, cross-page table column headers fail to align, or footnote markers cannot be resolved to footnote definitions, attach explicit `PARSE_DEGRADED` or `PARSE_FAILED` diagnostics so downstream rules classify affected items as `NEEDS_HUMAN_VERIFICATION` or `INSUFFICIENT_EVIDENCE` — never silent pass.
- **REQ-W2A-4 (Encrypted Local Persistence)**: Persist source descriptors, anchored facts, and parse diagnostics in local SQLite (`prisma/schema.prisma` + checked-in migration under `src/main/database/migrations/`) with local OS-keychain-backed field encryption (`src/main/secure-storage.ts`) for sensitive excerpt payloads.

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-contracts-license-compliance` (`AnchoredClinicalFact` & `ParseDiagnostic` contracts + cleared `dev` fixtures).
- **Downstream Consumers**: Feeds `12-03-w2-rule-dsl-tristate-engine`, `12-03-w3-human-review-qa-report-export`, and `12-03-w3-edc-adapter-plugin-slot`.

## Acceptance Criteria

- **AC-W2A-1**: Parser suite processes `dev` Protocol/SoA/ICF `.pdf`, `.docx`, and `.xlsx` fixtures offline without mutating source files (verified by `ImmutableInputAuthority` checksum assertions) and introduces zero AGPL packages.
- **AC-W2A-2**: Cross-page SoA tables, footnote-linked conditional cells, and directional timepoints (`before dosing` vs. `post-dose`) round-trip into `AnchoredClinicalFact` records with exact page/cell coordinates and UTF-16/paragraph quotes.
- **AC-W2A-3**: Synthetic corrupted/low-DPI/broken-footnote fixtures deterministically emit `PARSE_DEGRADED` / `PARSE_FAILED` records rather than empty clean fact lists.
- **AC-W2A-4**: `npm run db:schema:check`, database migration tests, `npm run typecheck`, and `npm run lint` all pass.

## Out of Scope

- Cross-document consistency comparison logic (owned by `12-03-w2-rule-dsl-tristate-engine`).
- Generative LLM summarization of protocol chapters (§9.2 forbids natural-language summary storage in the local data layer).
