# Technical Design: W2 — Deterministic Protocol, SoA, and ICF Parser with Anchored Fact IR

## 1. Architecture & Module Boundaries

- **Package / Module Layout**:
  - `packages/clinarc-parser/` (pure Node domain package following `docs/package-workflows.md`, added to `tsconfig.packages.json`, zero Prisma/Electron imports) owning `.docx` XML (`jszip` + `saxes`), `.xlsx` (`styled-exceljs`), and orchestration over `@aipoch/pdf-structure` + `pdfjs-dist` text/OCR layers.
  - `src/main/clinarc/fact-repository.ts` + `prisma/schema.prisma` owning encrypted SQLite persistence and OS keychain key wrapping via `src/main/secure-storage.ts`.
- **SoA Cross-Page & Footnote Resolver**:
  - Detect multi-page SoA continuations by matching normalized visit header signatures across consecutive pages; if column counts diverge across a page break, emit `PARSE_DEGRADED` (`CROSS_PAGE_HEADER_MISMATCH`) on the continuation slice rather than guessing column alignment.
  - Parse cell markers (`a`, `b`, `*`, `†`, `[1]`) against table-footer blocks and set `conditionality: 'CONDITIONAL' | 'MANDATORY' | 'UNRESOLVED_FOOTNOTE'`.
- **Database Schema (`prisma/schema.prisma`)**:
  - Add singular PascalCase models `ClinicalDocumentSnapshot`, `ClinicalExtractedFact`, and `ClinicalParseDiagnostic` with SQLite CHECK constraints in `prisma/sqlite-check-constraints.json` enforcing valid enum states, followed by `npm run db:schema:generate` and a new immutable migration in `src/main/database/migrations/`.

## 2. Trade-Offs & Rollback

- **AST/XML Parsing for `.docx`/`.xlsx` vs. Headless LibreOffice**: Direct OOXML (`jszip` + `saxes` / `styled-exceljs`) has zero external binary install burden, runs fast in bounded memory, and preserves exact paragraph/table/cell indices and footnote XML relationships (`word/footnotes.xml`).
