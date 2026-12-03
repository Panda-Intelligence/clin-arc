# Implementation Plan: W3 — Pluggable EDC Draft Spec Exporter and Sandbox-Gated Adapter Slot

## Ordered Checklist

1. [x] Define `EdcAdapterPlugin` and `SandboxVerificationReceipt` schemas in `src/shared/clinarc/edc-adapter-contract.ts`.
2. [x] Implement `generic-draft-spec.ts` producing traceable CSV/Excel candidate specifications from reviewed `AnchoredClinicalFact` & `HumanReviewDecision` records.
3. [x] Implement the isolated plugin registry in `src/main/clinarc/edc-adapters/registry.ts` enforcing independent per-vendor tier badges and mandatory draft labeling when Tier-3 receipt is absent.
4. [x] **Conditional Gate Check (§7 W3)**: Check `docs/clinarc/license-ledger.json` for an authorized Rave or Veeva sandbox entry; if absent, stop here and do NOT fabricate vendor import validation; if present, implement and run the 3-tier round-trip check for that single authorized target.
5. [x] Add unit & architecture isolation tests verifying zero state sharing across EDC adapter plugins.

## Validation Commands

```bash
npx vitest run src/main/clinarc/edc-adapters/
npm run typecheck
npm run lint
```
