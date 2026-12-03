# PRD: ClinArc Check-Track MVP Roadmap (Master Plan v004)

## Goal & User Value

Deliver **ClinArc**'s 4-week bounded prototype: a local-first **Clinical Protocol Consistency Pre-Review ("本地方案一致性预审")** workbench built on `clin-arc` (`aipoch/open-science` fork) that helps clinical document reviewers (Medical Writers, Clinical Operations PMs, DM/CRA leads) detect cross-document inconsistencies across `Protocol`, `SoA` (Schedule of Activities), and `ICF` (Informed Consent Form) with verbatim page/cell/version anchors, reducing total manual review time and rework while keeping source documents strictly read-only on the user's device.

## Confirmed Facts

1. **Authoritative Plan (`Clinical_Companion_Master_Plan_Update_004.docx`)**:
   - Product name is **ClinArc** (no `AI / Assistant / Copilot / GPT` suffix).
   - Scope is split into tracks: **Check-Track MVP** ships first; **Generative-Track** (protocol/CRF/report authoring) and **Patient-Level Reconciliation** (EDC/Central Lab/PV) are deferred behind explicit plugin boundaries.
   - Four-week target is a **bounded prototype evaluable on target hardware and verifiable by clinical SMEs** — NOT a simultaneous promise of production launch, dual-EDC one-click import, regulated Part-11 certification, mandatory Week-4 model training, and 10 closed commercial deals.
2. **Repository Baseline (`/Users/isaac/workspace/AI/clin-arc`)**:
   - Apache-2.0 Electron + Node + React + Prisma/SQLite workbench (`v1.4.1`) with built-in `ImmutableInputAuthority`, `@aipoch/pdf-structure` (Apache-2.0 PDFium/PDF.js/ONNX table extraction, zero PyMuPDF AGPL dependency), `@aipoch/notebook-network-sandbox`, `@aipoch/reproducibility`, `src/main/reviewer/`, and `src/main/org-skills/`.
   - User-visible renderer strings must pass the 8-locale i18n guard (`src/renderer/src/i18n/resources.test.ts`) and reuse `ErrorNotice` (`src/renderer/src/components/error-notice.tsx`).

## Requirements

- **REQ-EPIC-1 (Six-Evidence Progression)**: Every child deliverable must advance one or more of the six Master Plan §8 evidences: ① Buyer Evidence, ② Permission/Sandbox Evidence, ③ Data & License Evidence, ④ Device Performance & Offline Evidence, ⑤ Delivery Acceptance Evidence, ⑥ Commercial Evidence.
- **REQ-EPIC-2 (Check-Track Tri-State Integrity)**: All consistency checks operate against source documents via `Parser -> Versioned Rule DSL -> [Optional Post-Baseline SLM] -> Tri-State Classification` (`CONFLICT`, `NEEDS_HUMAN_VERIFICATION`, `INSUFFICIENT_EVIDENCE`). Parse failures must surface explicitly and never masquerade as passing checks.
- **REQ-EPIC-3 (Strict Local/Cloud Isolation)**: Source files are opened read-only; QA Review Reports ("QA 审阅报告", non-CSR) and encrypted Evidence Bundles write to an isolated output directory. The minimal Cloudflare control plane (`Workers + D1 + R2`) receives only schema-whitelisted event metadata (`event_type / rule_id / status / version_id`) with zero document body, excerpts, free text, or file paths.
- **REQ-EPIC-4 (Hard Decision Gates for EDC & SLM)**:
  - Vendor EDC adapters (Medidata Rave ALS, Veeva Extended ODM) are independent plugins gated on 3-tier verification; without an authorized target sandbox in Week 3, ship only the generic CSV/Excel draft spec.
  - `Qwen3-8B` LoRA fine-tuning (Colab) and self-hosted/local inference (`llama.cpp` / `vLLM`, never Cloudflare Workers AI BYO LoRA) execute only if Week 2–4 error analysis proves model disambiguation is the bottleneck and training licenses are cleared.
- **REQ-EPIC-5 (License & Compliance Gate)**: All dev/eval/public datasets and third-party parsers must be cleared in the 9-field License Ledger before ingestion, and the 5-track Compliance Board (§6.1–§6.5) must reach written sign-off on National Security, SaMD copy redlines, and ICO personal-data boundaries prior to any paid pilot contract.

## Child Task Map & Execution Ordering

1. `12-03-w1-contracts-license-compliance` (**P0 · Week 1**): Contracts, 6-source License Ledger, separated dev/eval sample intake, and 5-track Compliance Board.
2. `12-03-w1-clinarc-shell-network-baseline` (**P0 · Week 1**, parallel with #1): `ClinArc` UI convergence, full-process packet-capture network audit (Chromium/Node/Python/OTLP + Windows mode boundaries), and target-device memory/latency baseline.
3. `12-03-w2-document-parser-fact-ir` (**P0 · Week 2**, requires #1 contracts): Read-only PDF/DOCX/XLSX parser producing anchored Fact IR with explicit parse-degraded markers and encrypted SQLite persistence.
4. `12-03-w2-rule-dsl-tristate-engine` (**P0 · Week 2**, requires #1 & #3): Deterministic Rule DSL + versioned rule pack producing tri-state findings with verbatim quotes and baseline FP/FN metrics.
5. `12-03-w3-human-review-qa-report-export` (**P0 · Week 3**, requires #2, #3, #4): Dual-pane SME review UI (accept/reject/reason/timing) + Word/Excel "QA 审阅报告" + encrypted Evidence Bundle export.
6. `12-03-w3-cloud-control-plane-minimal` (**P1 · Week 3**, requires #1 whitelist contract; parallel with #5): Isolated Cloudflare Workers/D1/R2 service for license verification, Stripe billing events, rule-pack delivery, and License-Ledger-cleared public data index.
7. `12-03-w3-edc-adapter-plugin-slot` (**P2 · Week 3 Conditional**, requires #3 Fact IR): Generic CSV/Excel draft spec exporter + isolated Rave ALS / Veeva ODM plugin slots (Tier-3 sandbox verification skipped if no authorized sandbox).
8. `12-03-w4-blind-eval-and-conditional-slm` (**P1 · Week 4 Gate & Conditional Branch**, requires #4 & #5): 30–50 finding SME blind precision/recall & time-saved evaluation + conditional Colab LoRA probe & self-hosted `Qwen3-8B` runtime benchmark.

## Acceptance Criteria

- **AC-EPIC-1**: All 8 child tasks have validated planning artifacts (`task.py validate` passes) and each child passes repo `npm run typecheck`, `npm run lint`, and targeted `vitest` / `playwright` checks upon implementation.
- **AC-EPIC-2**: End-to-end local flow (`Read-only Protocol/SoA/ICF -> Fact IR -> Rule DSL -> Tri-State Review UI -> QA Review Report + Encrypted Evidence Bundle`) completes on target hardware with packet-capture proof of zero document/path egress.
- **AC-EPIC-3**: Zero AGPL dependencies introduced; License Ledger covers 100% of test/eval/public samples with dev vs. blind-eval study families strictly separated.
- **AC-EPIC-4**: Week 4 review delivers quantitative SME precision/recall, review time delta, support cost estimate, and an evidence-backed go/no-go decision for paid pilot scope and SLM/EDC slot activation.

## Out of Scope

- Generative authoring commitments in MVP (CRF/scale generation, protocol drafting, CSR generation).
- Patient-level EDC, Central Lab, or Pharmacovigilance (PV) data reconciliation.
- Unverified "Part 11 compliant" / "immutable WORM" marketing claims or unverified simultaneous Rave + Veeva one-click import promises.
- Cloudflare Workers AI BYO LoRA hosting for `Qwen3-8B`.
