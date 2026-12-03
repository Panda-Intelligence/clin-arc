# Technical Design: ClinArc Check-Track MVP Roadmap (Master Plan v004)

## 1. Layered System Architecture

ClinArc strictly separates the **Customer Device Local Engine** (default offline/isolated) from the **Minimal Cloud Control Plane**:

```text
[Customer Device — clin-arc Desktop (Electron + Node + Local Encrypted SQLite)]
  Read-Only Inputs (ImmutableInputAuthority)
        │
        ▼
  Document Parser (@aipoch/pdf-structure + DOCX/XLSX readers, zero AGPL)
        │  (explicit PARSE_DEGRADED / INSUFFICIENT_EVIDENCE states)
        ▼
  Encrypted Local Fact & Evidence Store (Prisma SQLite + encryption layer)
        │
        ▼
  Versioned Rule DSL Engine ──► [Optional Post-Baseline SLM Slot: local llama.cpp / vLLM]
        │
        ▼
  Tri-State Findings (CONFLICT | NEEDS_HUMAN_VERIFICATION | INSUFFICIENT_EVIDENCE)
        │
        ▼
  Dual-Pane Human Review Workbench (Accept / Reject / Defer + Reason + Elapsed Time)
        │
        ├──► Isolated Output Dir: "QA 审阅报告" (.docx/.xlsx) + Encrypted Evidence Bundle
        └──► [Optional Plugin Slot]: Generic CSV/Excel Spec Draft | Rave ALS | Veeva ODM

══════════════════════════ Physical & Schema Boundary ══════════════════════════

[Cloudflare Minimal Control Plane (Workers + D1 + R2)]
  • License check, Stripe billing webhooks, app update & signed rule-pack delivery
  • Whitelist-only minimal event metadata: { eventType, ruleId, status, versionId }
    (ZERO document body, ZERO quotes, ZERO file paths, ZERO free-text fields)
  • Physically separate public-data index (only License-Ledger-cleared public records)
```

## 2. Repository Integration Boundaries in `clin-arc`

- **Reuse Without Regression**:
  - Keep `src/main/immutable-input-authority.ts` as the sole entry for staging read-only project documents with SHA-256 verification.
  - Reuse `@aipoch/pdf-structure` and `src/main/office-preview/` rather than adding Python `PyMuPDF` (AGPL).
  - Reuse `src/main/reviewer/` (`paged-preview-resolver.ts`, `stale-reviews.ts`) and `packages/reproducibility/` for versioned evidence linkage.
  - Reuse `src/main/org-skills/` signature verification patterns for versioned rule-pack loading.
- **Database Evolution**:
  - Any new local tables (`ClinicalSourceDoc`, `ExtractedClinicalFact`, `ConsistencyFinding`, `HumanReviewDecision`, `LocalReviewEvent`) must be added in `prisma/schema.prisma` (singular PascalCase), regenerated via `npm run db:schema:generate`, recorded as an immutable migration under `src/main/database/migrations/`, and checked via `npm run db:schema:check`.
- **CLI / MCP Exposure Decision (`AGENTS.md` Contract)**:
  - Check-Track clinical review commands are **Desktop/Internal-first** for MVP; any headless evaluation CLI runner (`scripts/` or `research` MCP group) must declare explicit group isolation and never expose raw document contents over external network transports.
- **Localization & Error Surface Contract**:
  - All new renderer copy uses English source keys via `t()` / `<Trans>` across all 8 locale files under `src/shared/i18n/locales/` (`de, es, fr, ja, ko, ru, zh-Hans, zh-Hant`) and composes `src/renderer/src/components/error-notice.tsx`.

## 3. Key Trade-Offs & Rollback Shape

- **Deterministic Rules Before SLM**: Trades early recall on subtle paraphrases for 100% reproducibility, zero hallucinated citations, and clean attribution of parser vs. rule vs. model errors. Unresolved semantic edge cases route to `NEEDS_HUMAN_VERIFICATION` instead of guessing.
- **Isolated Subproject for Cloudflare Control Plane**: Placing Cloudflare Workers/D1/R2 code in an isolated `cloud-control-plane/` workspace directory prevents Cloudflare worker types from polluting `tsconfig.node.json` or `tsconfig.web.json` in the Electron repo.
- **Rollback**: Each child task lands on an isolated feature branch / worktree under `.worktree/<slug>` targeting `main`, gated by `npm run test:affected` and module architecture tests.
