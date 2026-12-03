# PRD: W1 — ClinArc Shell Convergence, Full-Stack Network Audit, and Device Baseline

## Goal & User Value

Converge the `clin-arc` desktop application onto the **ClinArc** clinical document QA scope and empirically verify two of the three Master Plan §4.1 technical bottlenecks — **full-process network isolation** and **target-device memory/latency baselines** — turning "offline local processing" from an unverified slogan into measured engineering evidence.

## Confirmed Facts

- `clin-arc` currently carries upstream `Open-Science` branding (`package.json`, `electron-builder.yml`) and exposes broad academic surfaces (`research-film`, public literature discovery, public skill/specialist marketplaces, remote SSH/HPC compute, and OTLP agent trace capture flags `OPEN_SCIENCE_AGENT_OTLP_CAPTURE_*` defaulting to `1` when an endpoint is configured).
- Master Plan §4.1① highlights that Chromium `webRequest` does NOT cover Node's network stack (`src/main/runtime-network-node.ts`), Python/Notebook child processes (`@aipoch/notebook-network-sandbox`), or background updater/telemetry hooks, and that Windows standard mode only injects proxy env vars rather than OS-level WFP packet blocking.
- Master Plan §4.1② requires measuring cold/warm startup, PDF/OCR parsing latency, and peak system RAM on realistic customer hardware configurations before committing to any local SLM sizing.
- Master Plan §10 adopts the name **ClinArc** without `AI / Assistant / Copilot / GPT` suffixes.

## Requirements

- **REQ-W1B-1 (ClinArc Surface & Naming Convergence)**: Update user-facing product branding and Clinical QA workspace mode to **ClinArc** (using neutral regulatory-safe terminology: "本地方案一致性预审", avoiding SaMD-triggering or "AI/Copilot/Part 11" claims), gate off non-MVP academic surfaces (`research-film`, public literature search, public marketplaces, remote HPC) in Clinical QA mode, and force `OPEN_SCIENCE_AGENT_OTLP_CAPTURE_*` content switches to `0` by default.
- **REQ-W1B-2 (Multi-Layer Network Isolation & Empirical Egress Audit)**: Audit and unify egress controls across all 4 runtime planes — (a) Electron Chromium `session.webRequest`, (b) Node backend HTTP/HTTPS/undici (`src/main/runtime-network-node.ts`), (c) child Python/Notebook sandbox (`@aipoch/notebook-network-sandbox`), and (d) `electron-updater` — under an explicit Clinical Local-Only policy. Produce an automated egress probe harness verifying zero unexpected outbound packets across startup, document import, parsing, export, error logging, and update checks, and surface an explicit UI banner on Windows when OS-level protected mode (AppContainer + WFP) is not active.
- **REQ-W1B-3 (Device + Task Performance Baseline Harness)**: Create a repeatable benchmark script (`scripts/performance/` extending existing `perf:startup` / `perf:runtime`) recording cold/warm startup time, peak RSS/system memory, and page-processing throughput across digital PDFs, scanned OCR PDFs, and multi-page SoA spreadsheets, outputting structured JSON evidence.

## Ordering & Dependencies

- **Upstream**: Can run in parallel with `12-03-w1-contracts-license-compliance` in Week 1 (aligning terminology with §6.3 SaMD copy rules).
- **Downstream Consumers**: Provides the hardened desktop shell and performance budget for `12-03-w2-document-parser-fact-ir`, `12-03-w3-human-review-qa-report-export`, and `12-03-w4-blind-eval-and-conditional-slm`.

## Acceptance Criteria

- **AC-W1B-1**: All modified/added UI strings exist in all 8 locale files (`de, es, fr, ja, ko, ru, zh-Hans, zh-Hant`) and `npx vitest run src/renderer/src/i18n/resources.test.ts` passes with zero violations; no user-facing label uses `Copilot`, `GPT`, `Part 11 Certified`, or `CSR`.
- **AC-W1B-2**: Automated integration test attaches a local loopback/proxy observer and proves zero non-allowlisted outbound connections occur across Chromium, Node runtime, OTLP logger, and child worker lifecycle; Windows standard-mode vs. protected-mode boundary is explicitly surfaced in Diagnostics/Settings and documented.
- **AC-W1B-3**: Baseline benchmark script produces a reproducible JSON/Markdown report capturing cold start, warm start, peak memory, and per-page parse timing on representative text PDF, scanned PDF, and Excel SoA fixtures.

## Out of Scope

- Building custom OS kernel drivers on Windows beyond `clin-arc`'s existing `notebook-appcontainer-host.exe` + WFP architecture.
- Formal USPTO / EUIPO legal trademark registration filings (tracked externally per Master Plan §10).
