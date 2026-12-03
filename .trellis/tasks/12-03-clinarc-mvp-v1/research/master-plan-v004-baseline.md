# ClinArc Master Plan v004 Baseline & Repository Module Map

> Source: `Clinical_Companion_Master_Plan_Update_004.docx` (2026-12-03)
> Repository: `/Users/isaac/workspace/AI/clin-arc` (`aipoch/open-science` fork, Apache-2.0)

## 1. Core Product Positioning & Track Separation

- **Product Name**: **ClinArc** (avoids `AI / Assistant / Copilot / GPT` suffixes to prevent implying unverified general generative capabilities; formal USPTO/EUIPO trademark and domain checks tracked separately before commercial launch).
- **Check-Track First (Primary 4-Week Prototype Scope)**:
  - Focuses on **Local Protocol Consistency Pre-Review ("本地方案一致性预审")** across `Protocol`, `SoA` (Schedule of Activities), and `ICF` (Informed Consent Form).
  - Source documents provide an objective reference baseline; SME reviewers can verify or reject findings directly against quoted page/cell anchors.
- **Deferred Plugin Slots (Out of Initial 4-Week Commitment)**:
  - **Generative-Track** (CRF/scale suggestions, protocol drafting, report authoring): deferred until Check-Track value is proven; only a tiny 10–20 pair Colab LoRA feasibility check is permitted without consuming SME annotation bandwidth.
  - **EDC Build Adapters (Medidata Rave ALS / Veeva Extended ODM)**: ship a generic CSV/Excel draft specification first; each vendor adapter is an isolated plugin requiring 3-tier verification (`Structural` -> `SME Semantic` -> `Authorized Target Sandbox Round-Trip`), skipped in Week 3 if no authorized sandbox is available.
  - **Regulated Audit & Patient-Level Reconciliation (EDC / Lab / PV)**: deferred to a dedicated post-MVP phase; replace "Part 11 / immutable WORM" claims with **"可验证的审阅事件记录"** and name outputs **"QA 审阅报告"** (explicitly non-CSR).

## 2. Three Technical Bottlenecks to Measure Empirically

1. **Multi-Plane Network Isolation**: Chromium `webRequest` alone does not govern the Node HTTP stack, Python/Notebook workers, tracing hooks, or updaters, and Windows standard mode relies on proxy env settings rather than WFP AppContainer enforcement. Full-lifecycle packet capture is mandatory.
2. **Device + Task Resource Baseline**: Measure cold/warm start latency and peak whole-system RAM on target customer hardware across text PDFs, scanned OCR PDFs, and multi-page SoA tables before committing to local SLM deployment.
3. **Upstream Parse Uncertainty & Tri-State Classification**: Every check must emit `CONFLICT`, `NEEDS_HUMAN_VERIFICATION`, or `INSUFFICIENT_EVIDENCE`. Parse failures (OCR symbol errors, cross-page table breaks, ambiguous footnotes, or differing timepoint anchors like `Day 1 ± 2 days` vs `within 48 hours before dosing`) must surface explicitly and never pass silently.

## 3. Data License Ledger & Model Hosting Decisions

- **9-Field License Ledger**: Track `source`, `rightsHolder`, `version`, `canDownload`, `canProcess`, `canUploadThirdParty`, `canTrain`, `canRedistribute`, and `evidenceAndRestrictions` across all 6 candidate sources (`CDISC pilot`, `ClinicalTrials.gov`, `PMC`, `REDCap`, cloud teacher outputs, parser libraries). Evaluation rights and training rights are recorded separately.
- **Zero-AGPL Parser Stack Verified**: `clin-arc` natively includes `@aipoch/pdf-structure` (Apache-2.0), `@embedpdf/pdfium` (Apache-2.0), `pdfjs-dist` (Apache-2.0), `tesseract.js` (Apache-2.0), `jszip` (MIT), `saxes` (ISC), `styled-exceljs` (MIT), and `papaparse` (MIT). Do not introduce `PyMuPDF` (AGPL).
- **SLM Conditional Branch & Hosting**: Day-1 starts with zero model training; `Qwen3-8B` LoRA tuning is conditional on Week 4 error analysis. Cloudflare Workers AI BYO LoRA officially excludes `Qwen` models; retain `Qwen3-8B` via local `llama.cpp` or self-hosted `vLLM` (with Cloudflare Container GPU tracked as an unverified technical option).

## 4. `clin-arc` Reusable Architecture Map

- **Read-Only Input Staging**: `src/main/immutable-input-authority.ts`, `packages/durable-files/`
- **PDF Table/Section Extraction & OCR**: `packages/pdf-structure/`, `src/main/pdf-documents/`, `tesseract.js`
- **Office Preview & Spreadsheet Utilities**: `src/main/office-preview/`, `src/renderer/src/office-preview/`, `styled-exceljs`
- **Process & Network Sandbox**: `packages/notebook-network-sandbox/`, `src/main/runtime-network-node.ts`
- **Human Review & Paged Preview**: `src/main/reviewer/`, `src/renderer/src/reviewer-paged-preview/`
- **Evidence Packaging & Safe Isolated Export**: `packages/reproducibility/`, `packages/safe-file-publisher-native/`, `src/main/file-save.ts`
- **Signed Rule-Pack Delivery**: `src/main/org-skills/`, `packages/skills/`
- **SQLite Migrations & Renderer Guards**: `prisma/schema.prisma`, `src/main/database/migrations/`, `src/renderer/src/components/error-notice.tsx`, `src/shared/i18n/locales/*`
