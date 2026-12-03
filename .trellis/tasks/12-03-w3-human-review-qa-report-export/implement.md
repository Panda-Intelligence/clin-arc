# Implementation Plan: W3 — Human Review Workbench, QA Review Report, and Encrypted Evidence Bundle

## Ordered Checklist

1. [ ] Add `HumanReviewDecision` and `LocalReviewEvent` models to `prisma/schema.prisma`, run `npm run db:schema:generate`, and add an immutable migration in `src/main/database/migrations/`.
2. [ ] Implement `src/main/clinarc/review-session-owner.ts` and IPC handlers for listing tri-state findings, recording human Accept/Reject/Defer + reason + timing, and verifying source/output directory disjointness.
3. [ ] Implement `src/main/clinarc/export/qa-report-exporter.ts` (`.xlsx` + `.docx` "QA 审阅报告") and `evidence-bundle-exporter.ts` (AES-256-GCM encrypted local bundle + verifiable event manifest).
4. [ ] Build the dual-pane Review Workbench UI in `src/renderer/` integrating left-pane PDF/Office anchor jump, right-pane tri-state filter & disposition controls, `SplitButton`, and `ErrorNotice`, plus 8-locale catalog entries.
5. [ ] Add unit, render, and E2E workflow tests verifying anchor navigation, disposition persistence, source-folder write rejection, and report/bundle round-trip verification.

## Validation Commands

```bash
npm run db:schema:check
npx vitest run src/renderer/src/i18n/resources.test.ts src/main/clinarc/
npm run typecheck
npm run lint
```
