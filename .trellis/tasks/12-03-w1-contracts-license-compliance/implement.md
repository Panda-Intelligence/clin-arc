# Implementation Plan: W1 — Contracts, License Ledger, and Compliance Readiness Board

## Ordered Checklist

1. [ ] Create `src/shared/clinarc/contracts.ts` defining Zod schemas and TypeScript types for `SourceDocumentDescriptor`, `DocumentAnchor`, `TimepointExpression`, `AnchoredClinicalFact`, `ParseDiagnostic`, `ConsistencyFinding` (tri-state), `HumanReviewRecord`, and `MinimalCloudEventPayload` (`z.strictObject`).
2. [ ] Add unit tests in `src/shared/clinarc/contracts.test.ts` verifying tri-state invariants, parse-failure non-pass rules, and strict rejection of free-text/path leaks in `MinimalCloudEventPayload`.
3. [ ] Create `docs/clinarc/input-output-contracts.md` documenting the Week 1 input/output contract and first-buyer target document scope (`Protocol + SoA + ICF`).
4. [ ] Create `docs/clinarc/license-ledger.json` covering all 6 Master Plan §5.1 sources + repository parser dependencies, plus `test/config/clinarc-license-ledger.test.ts` enforcing all 9 required fields, zero AGPL dependencies in `package.json`, and zero study-family overlap between `dev` and `blind-eval` fixture manifests.
5. [ ] Create `docs/clinarc/compliance-readiness-board.md` covering §6.1 (28 CFR Part 202 & BIOSECURE checklist), §6.2 (EEA→UK→3rd-country transfer & contractor vs. employee distinction), §6.3 (FDA/MHRA SaMD copy redlines), §6.4 (ICO field-by-field PII/anonymization matrix), and §6.5 (UK UCTA liability cap reasonableness & PI insurance checklist).

## Validation Commands

```bash
npx vitest run src/shared/clinarc/contracts.test.ts test/config/clinarc-license-ledger.test.ts
npm run typecheck
npm run lint
```

## Review Gate & Rollback

- **3-Day Schedule Gate (§7 W1)**: Confirm 3–5 license-cleared `dev` + `blind-eval` sample sets are registered in the ledger within 3 days; otherwise pause downstream parser tuning and re-evaluate sample sourcing.
