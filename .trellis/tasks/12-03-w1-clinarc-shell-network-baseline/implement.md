# Implementation Plan: W1 — ClinArc Shell Convergence, Full-Stack Network Audit, and Device Baseline

## Ordered Checklist

1. [x] Inspect `src/main/app-branding.test.ts`, `src/main/runtime-network-electron.ts`, `src/main/runtime-network-node.ts`, `src/main/crash-diagnostics.ts`, and `src/main/desktop-update-integration.ts` to map exact existing hooks.
2. [x] Implement `CLINARC_PRODUCT_PROFILE` surface gating, OTLP content-capture zero-defaulting, and ClinArc UI copy updates across all 8 locale files under `src/shared/i18n/locales/`.
3. [x] Implement the unified local-offline egress policy across Chromium `webRequest` and Node `undici` dispatcher, plus Windows standard-mode vs. WFP protected-mode status indicator using `ErrorNotice`.
4. [x] Add integration test `src/main/clinarc-network-isolation.integration.test.ts` exercising startup, file staging, parse worker launch, export, and error logging while asserting zero unauthorized socket/HTTP attempts.
5. [x] Create `scripts/performance/clinarc-device-baseline.mjs` and record the Week 1 baseline report into `.trellis/tasks/12-03-w1-clinarc-shell-network-baseline/research/device-baseline-report.md`.

## Validation Commands

```bash
npx vitest run src/renderer/src/i18n/resources.test.ts
npx vitest run src/main/clinarc-network-isolation.integration.test.ts src/main/runtime-network-node.test.ts
npm run typecheck
npm run lint
```

## Risky Files & Rollback Points

- `src/main/index.ts` and `src/shared/i18n/locales/*.json`: keep English source keys exact and update all 8 locales in the same commit so `resources.test.ts` stays green.
