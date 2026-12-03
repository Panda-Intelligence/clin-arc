# PRD: W3 — Human Review Workbench, QA Review Report, and Encrypted Evidence Bundle

## Goal & User Value

Provide clinical document specialists with a fast, evidence-anchored dual-pane **Human Review Workbench** inside `ClinArc` to inspect tri-state consistency findings against original `Protocol / SoA / ICF` pages, record human disposition (`Accept / Reject / Defer` + reason + elapsed time), and export a standalone Word/Excel **"QA 审阅报告"** (explicitly non-CSR) plus a locally encrypted, verifiable **Evidence Bundle** into an isolated output directory (Master Plan v004 §3, §7 W3, §9.1–§9.3).

## Confirmed Facts

- Master Plan §9.2 defines a strict human-in-the-loop boundary: **the system never judges final "right or wrong" — it presents source evidence only, and the human reviewer owns the disposition decision**.
- Master Plan §3 & §9.1 require naming exported reports **"QA 审阅报告"** (never Clinical Study Report / CSR) and replacing "immutable Part-11 ledger" claims with **"可验证的审阅事件记录" (verifiable review event records)**.
- `clin-arc` already ships PDF/Office preview infrastructure (`src/renderer/src/reviewer-paged-preview/`, `src/renderer/src/office-preview/`), safe isolated file export (`@aipoch/safe-file-publisher-native`, `src/main/file-save.ts`), reproducibility packaging (`@aipoch/reproducibility`), `ErrorNotice`, `SplitButton`, and the 8-locale i18n guard.

## Requirements

- **REQ-W3A-1 (Dual-Pane Evidence Review Workbench)**:
  - Left pane: synchronized read-only document viewer jumping directly to the exact page/paragraph/bbox or spreadsheet sheet/cell of either side of a `ConsistencyFinding` and displaying source document version badges.
  - Right pane: filterable tri-state finding cards (`CONFLICT`, `NEEDS_HUMAN_VERIFICATION`, `INSUFFICIENT_EVIDENCE`, plus explicit `PARSE_DEGRADED` warnings) showing verbatim quotes, rule ID/version, and deterministic rationale.
  - Human action controls: `Accept (采纳)` / `Reject (驳回)` / `Defer (待核实)` with structured reason code + optional reviewer note, automatically recording per-finding and total session review duration (supporting Week 4 time-saved evidence §8④).
- **REQ-W3A-2 ("QA 审阅报告" Word/Excel Exporter)**: Generate `.xlsx` and `.docx` **"QA 审阅报告"** containing study/document version table, summary counts by tri-state & disposition, itemized findings with page/cell quotes and reviewer decisions/reasons, and an explicit disclaimer header ("本报告为本地文档一致性 QA 审阅辅助记录，非临床研究报告 CSR，亦不构成医疗或监管合规结论").
- **REQ-W3A-3 (Isolated Output Enforcement & Encrypted Evidence Bundle)**:
  - Enforce writing all exports exclusively to a user-selected output directory **disjoint from the read-only source document directory** (§3, §9.1).
  - Package an encrypted local **Evidence Bundle** (manifest of source file SHA-256 digests, parser & rule-pack versions, verbatim finding snapshots, and hash-chained verifiable review event records) whose encryption key stays strictly local.

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-clinarc-shell-network-baseline`, `12-03-w2-document-parser-fact-ir`, and `12-03-w2-rule-dsl-tristate-engine`.
- **Downstream Consumers**: Enables `12-03-w4-blind-eval-and-conditional-slm` (Stage 2/3 SME blind evaluation & review-time benchmarking).

## Acceptance Criteria

- **AC-W3A-1**: Clicking any finding's source anchor scrolls/highlights the corresponding page or spreadsheet cell in the left preview pane; recording Accept/Reject/Defer persists reviewer ID, timestamp, reason, and elapsed review seconds in local SQLite.
- **AC-W3A-2**: Attempting to export into the read-only source input folder or any ancestor/descendant collision path is rejected cleanly via `ErrorNotice`; valid exports produce `.xlsx` and `.docx` "QA 审阅报告" + encrypted Evidence Bundle with verified SHA-256 manifest integrity.
- **AC-W3A-3**: All renderer strings pass `npx vitest run src/renderer/src/i18n/resources.test.ts` across all 8 locales, and component/Playwright workspace tests pass.

## Out of Scope

- Electronic signature certification claims under FDA 21 CFR Part 11 / EU Annex 11 (§9.5 deferred).
- Uploading any finding quote, reviewer note, or QA Review Report to the cloud control plane.
