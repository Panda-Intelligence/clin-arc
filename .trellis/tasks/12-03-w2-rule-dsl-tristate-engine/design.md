# Technical Design: W2 — Versioned Rule DSL and Tri-State Consistency Check Engine

## 1. Architecture & DSL Design

- **Module Placement**: `src/main/clinarc/rules/` (pure TypeScript deterministic evaluator + signed/checksummed JSON rule-pack loader reusing `src/main/org-skills/` manifest digest patterns).
- **Rule DSL Operators**:
  - `matchScope`: pairs facts across `PROTOCOL`, `SOA`, and `ICF` by canonical concept key / visit OID / section role.
  - `compareTimepointWindow`: compares `{ anchorEvent, direction, offset, windowLower, windowUpper, unit }`; converts compatible units (`48 HOURS` ↔ `2 DAYS`) when `anchorEvent` and `direction` match, and downgrades to `NEEDS_HUMAN_VERIFICATION` when `anchorEvent` differs (e.g. `RANDOMIZATION` vs `FIRST_DOSE`).
  - `compareConditionality`: checks mandatory vs. footnote-conditional markers.
  - `compareThresholdOperator`: checks `{ operator, value, unit }` parity across Synopsis and Eligibility/Endpoint sections.
- **Immutable History Guarantee (§9.2)**:
  - Persist each run's `rulePackId`, `rulePackVersion`, and `rulePackSha256` alongside generated `ConsistencyFinding` rows in SQLite (`ConsistencyCheckRun` table). Updating rule packs creates a new run rather than overwriting prior findings; reuse `src/main/reviewer/stale-reviews.ts` semantics when source document versions advance.

## 2. Trade-Offs & Rollback

- **Declarative JSON/AST DSL vs. Arbitrary Eval Scripts**: A typed AST evaluator (no `eval` / `Function` / arbitrary Python code execution inside rule packs) guarantees security when distributing updated rule packs from Cloudflare R2 and ensures 100% deterministic auditability.
