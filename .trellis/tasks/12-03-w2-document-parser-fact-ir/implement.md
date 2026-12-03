# Implementation Plan: W2 — Deterministic Protocol, SoA, and ICF Parser with Anchored Fact IR

## Ordered Checklist

1. [ ] Scaffold `packages/clinarc-parser/` (or `src/main/clinarc/parser/`) implementing `.docx` section/table/footnote extraction, `.xlsx` merged-cell & footnote SoA extraction, and `.pdf` adapter composing `@aipoch/pdf-structure` + `pdfjs-dist` + `tesseract.js` symbol confidence checks.
2. [ ] Implement directional timepoint, unit, inequality operator (`≥`, `≤`, `>`, `<`, `±`), and footnote conditionality extractors with explicit `PARSE_DEGRADED` / `PARSE_FAILED` diagnostic emission.
3. [ ] Extend `prisma/schema.prisma` and `prisma/sqlite-check-constraints.json` for `ClinicalDocumentSnapshot`, `ClinicalExtractedFact`, and `ClinicalParseDiagnostic`; run `npm run db:schema:generate` and add the immutable migration under `src/main/database/migrations/`.
4. [ ] Implement `src/main/clinarc/fact-repository.ts` integrating `ImmutableInputAuthority` read-only leases and `secure-storage.ts` local encryption key management.
5. [ ] Add unit & fixture regression suites covering clean multi-format protocols, cross-page SoA tables, footnote qualifiers, directional dosing windows, and intentionally degraded OCR/table-break failures.

## Validation Commands

```bash
npm run db:schema:check
npx vitest run src/main/database/ src/main/clinarc/
npm run typecheck
npm run lint
```

## Risky Files & Rollback Points

- Never modify existing released migrations in `src/main/database/migrations/`; add a new numbered migration entry only.
