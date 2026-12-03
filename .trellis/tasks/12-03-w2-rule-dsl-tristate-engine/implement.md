# Implementation Plan: W2 — Versioned Rule DSL and Tri-State Consistency Check Engine

## Ordered Checklist

1. [x] Define Rule DSL AST schema, checksum verifier, and `SemanticDisambiguatorPort` (`NoopDisambiguator` default) under `src/shared/clinarc/rule-dsl.ts` and `src/main/clinarc/rules/`.
2. [x] Implement core comparators (`compareVersionMetadata`, `compareTimepointWindow`, `compareProcedureMatrixAndConditionality`, `compareIcfDisclosures`, `compareThresholdOperator`) enforcing tri-state propagation rules.
3. [x] Author initial versioned rule pack `resources/clinarc-rules/core-consistency-v1.json` with pinned checksums.
4. [x] Persist `ConsistencyCheckRun` and `ConsistencyFinding` records in SQLite (`prisma/schema.prisma` + new migration in `src/main/database/migrations/`).
5. [x] Build `scripts/clinarc-eval-dev-baseline.mjs` to run the parser + Rule Pack v1 against `dev` fixtures and emit the Week 2 FP/FN & tri-state diagnostic report.

## Validation Commands

```bash
npm run db:schema:check
npx vitest run src/main/clinarc/rules/
npm run typecheck
npm run lint
```

## Review Gate

- **Week 2 Decision Gate (§7 W2)**: Inspect FP/FN report on `dev` fixtures before exposing findings in the Week 3 SME UI; tune overly noisy rules to `NEEDS_HUMAN_VERIFICATION` or refine anchor matching if precision falls below SME review usability.
