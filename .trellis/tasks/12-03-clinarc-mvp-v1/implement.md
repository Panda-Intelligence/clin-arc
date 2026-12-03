# Implementation & Milestone Plan: ClinArc Check-Track MVP Roadmap

## Execution Protocol

This parent epic coordinates 8 independently verifiable child tasks across the 4-week Master Plan v004 schedule. **Do not run `task.py start` on this parent epic directly**; activate one child task at a time after reviewing that child's planning artifacts.

## Ordered Wave Schedule & Decision Gates

### Wave 1 (Week 1 — Foundation, Licenses, and Empirical Baselines)
- [x] Complete `12-03-w1-contracts-license-compliance`:
  - Freeze Canonical Fact IR, Tri-State Finding schema, and Cloud Minimal Metadata Whitelist schema.
  - Populate the 9-field License Ledger for all 6 candidate sources; acquire 3–5 license-cleared Protocol/SoA/ICF sample sets split strictly into `dev` vs. `blind-eval` study families.
  - Stand up the 5-track Compliance Board (§6.1–§6.5).
  - **Hard Gate W1-A**: If license clearance or sample acquisition slips > 3 days, re-baseline schedule immediately before entering Wave 2.
- [x] Complete `12-03-w1-clinarc-shell-network-baseline` (parallel with above):
  - Converge `ClinArc` desktop branding/navigation, disable OTLP content capture by default, enforce process-wide egress controls, and capture packet-level offline verification + target-device RAM/latency baselines.

### Wave 2 (Week 2 — Deterministic Parser & Tri-State Rule Engine)
- [x] Complete `12-03-w2-document-parser-fact-ir`:
  - Ship read-only PDF/DOCX/XLSX structured fact extraction with explicit `PARSE_DEGRADED` / `INSUFFICIENT_EVIDENCE` reporting and encrypted local SQLite storage.
- [x] Complete `12-03-w2-rule-dsl-tristate-engine`:
  - Ship versioned Rule DSL + initial Protocol/SoA/ICF consistency rule pack with verbatim page/cell/version quotes and dev-set FP/FN error ledger.
  - **Hard Gate W2**: Verify FP/FN rates on dev samples are within acceptable bounds to show SMEs.

### Wave 3 (Week 3 — Human Review Loop, Minimal Control Plane, and Conditional EDC Slot)
- [x] Complete `12-03-w3-human-review-qa-report-export`:
  - Ship dual-pane SME review UI, Word/Excel "QA 审阅报告" exporter, and encrypted Evidence Bundle generator.
- [x] Complete `12-03-w3-cloud-control-plane-minimal` (parallel):
  - Ship isolated Cloudflare Workers/D1/R2 license, Stripe webhook, rule-pack delivery, and whitelist-only event intake service.
- [x] Complete `12-03-w3-edc-adapter-plugin-slot`:
  - Ship Generic CSV/Excel Draft Spec exporter and EDC plugin interface.
  - **Hard Gate W3**: Execute Rave ALS or Veeva ODM Tier-3 verification **ONLY** if a legally authorized target sandbox is available; otherwise stop at labeled "规格草稿/候选配置".

### Wave 4 (Week 4 — SME Blind Eval & Conditional SLM Branch)
- [x] Complete `12-03-w4-blind-eval-and-conditional-slm`:
  - Run 30–50 finding blind SME precision/recall & review-time comparison, document known boundaries, and compute support unit economics.
  - **Conditional Branch**: Run Colab LoRA feasibility (`10–20` pairs) + `Qwen3-8B` self-hosted/local inference benchmark **ONLY** if error analysis proves model disambiguation is the bottleneck and training data rights are cleared.

## Cross-Cutting Validation Commands

```bash
npm run db:schema:check
npm run typecheck
npm run lint
npx vitest run src/renderer/src/i18n/resources.test.ts
npm test
```
