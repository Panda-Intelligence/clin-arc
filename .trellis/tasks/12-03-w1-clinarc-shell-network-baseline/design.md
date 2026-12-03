# Technical Design: W1 — ClinArc Shell Convergence, Full-Stack Network Audit, and Device Baseline

## 1. Architecture & Touchpoints in `clin-arc`

- **Branding & Feature Gate (`src/shared/`, `src/main/app-startup.ts`, `src/renderer/`)**:
  - Introduce a centralized `CLINARC_PRODUCT_PROFILE` config flag so upstream `open-science` tests remain intact while ClinArc builds hide `research-film`, `literature-*` public search tabs, remote SSH compute, and public marketplace links without ripping out underlying shared infrastructure prematurely.
  - Hard-default `OPEN_SCIENCE_AGENT_OTLP_CAPTURE_CONTENT=0`, `CAPTURE_API_REQUEST=0`, `CAPTURE_TOOL_ARGUMENTS=0`, and `CAPTURE_TOOL_RESULTS=0` in `src/main/` startup environment normalization.
- **Four-Plane Network Control (`src/main/runtime-network-electron.ts`, `src/main/runtime-network-node.ts`, `packages/notebook-network-sandbox/`)**:
  - Plane 1 (Chromium): Restrict `webRequest` + `navigation-policy.ts` to `file:`, `devtools:`, loopback IPC, and explicitly configured license/update endpoints when online sync is invoked.
  - Plane 2 (Node backend): Route `runtime-network-node.ts` global `undici` dispatcher through a default-deny ClinArc allowlist guard when running in local-offline mode.
  - Plane 3 (Child processes): Reuse `NotebookProcessSandbox` (`Seatbelt` on macOS, `bubblewrap` on Linux, `AppContainer + WFP` on Windows) with zero public-HTTPS implicit pass-through in Clinical QA runs; query `isWindowsProtectionConfigured()` and render a clear `ErrorNotice` advisory banner when Windows runs in standard (non-WFP) mode.
  - Plane 4 (Auto-update & Crash logs): Keep `src/main/desktop-update-integration.ts` manual/opt-in during local sessions and verify `src/main/crash-diagnostics.ts` stays strictly local.
- **Device + Task Resource Probe (`scripts/performance/clinarc-device-baseline.mjs`)**:
  - Reuse `src/main/resource-budget.ts` and `scripts/performance/measure-headless-startup.mjs` patterns to record RSS, heap, child worker peak memory (`process-tree.ts`), and wall-clock latency across fixture tiers.

## 2. Trade-Offs & Rollback

- **Feature-Flagged Surface Convergence vs. Destructive Deletion**: Gating non-MVP surfaces via `CLINARC_PRODUCT_PROFILE` avoids breaking hundreds of existing `open-science` architecture/wiring tests (`application-command-wiring.test.ts`, `host-layer-dependencies.architecture.test.ts`) while keeping the user-facing ClinArc app lean and compliant.
