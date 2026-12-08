# ClinArc-SLM Dual-Tier Training Framework (`Qwen4-35B-A3B` + `Qwen3.5-4B`)

Runnable scaffold for training **ClinArc-SLM** under strict copyright isolation (`docs/clinarc/license-ledger.json`) and first-principles direct SFT + verifiable GRPO (skipping full-registry CPT).

> **Frozen since 2026-12-08.** No new training or GPU provisioning until the real SME blind evaluation meets the SLM trigger in [`docs/clinarc/eval-protocol.md`](../../docs/clinarc/eval-protocol.md) §3. Metrics produced by this pipeline are internal engineering measurements, not clinical accuracy evidence (see [pilot evidence status](../../docs/clinarc/pilot-readiness-decision.md)).
>
> `03_build_sft_fact_ir.py` reads the license ledger and skips any track whose `canTrain` is not `PERMITTED`. ClinicalTrials.gov (Track A) is currently `PENDING_COUNSEL_REVIEW`, so it is excluded. Existing datasets and checkpoints that already contain Track A must not be redistributed or used for release until counsel clears it. Run `python3 -m unittest data_pipeline/test_license_gate.py` after editing the gate.

## Dual-Tier Configs (`configs/`)

| Tier | Deployment Mode | Base Model | SFT Config | GRPO Config | 8×H100 Total Time |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Enterprise Flagship** | Unified On-Prem / Customer VPC / Audited Private Cloud (`vLLM` / `SGLang`, mTLS + OIDC audit proxy) | `Qwen/Qwen4-35B-A3B` (Apache 2.0, 1M ctx, multimodal; dense fallback `Qwen3.8-27B`) | `sft_enterprise_qwen4_35b_a3b.yaml` | `grpo_enterprise_qwen4_35b_a3b.yaml` | **~3 – 6 hours** |
| **Desktop Offline** | Individual 16 GB corporate laptop (`llama.cpp` GGUF Q4 ~2.5 GB / MLX 4-bit) | `Qwen/Qwen3.5-4B` (4k local window, distilled from Qwen4-35B-A3B) | `sft_desktop_qwen35_4b.yaml` | `grpo_desktop_qwen35_4b.yaml` | **~1.5 – 2.5 hours** |

## End-to-End Commands

1. **Fetch compliance-partitioned public clinical corpora** (Track A CT.gov JSON + Track C PMC CC0/CC-BY + Track D UK ISRCTN CC BY/CC0):
   ```bash
   node scripts/clinarc-fetch-training-corpus.mjs \
     --out ./data/clinarc-corpus \
     --track all --max-studies 5000 --max-pmc 1000 --max-isrctn 5000
   ```
2. **Build Fact IR & Tri-State Calibration SFT datasets** (strict `train` / `val` / `blind-test` anti-leakage split):
   ```bash
   python3 training/clinarc-slm/data_pipeline/03_build_sft_fact_ir.py \
     --corpus ./data/clinarc-corpus \
     --out ./data/clinarc-sft
   ```
3. **Run deterministic GRPO reward oracle self-tests**:
   ```bash
   python3 training/clinarc-slm/verifiers/clinarc_reward_oracle.py
   ```
4. **Train Enterprise (`Qwen4-35B-A3B`) + Desktop (`Qwen3.5-4B`)** on 8×H100, then verify against Track B eval-only sponsor PDFs and `scripts/clinarc-run-blind-eval.mjs` before rollout.

## Production Ingestion, 4B v8 & 35B HA Orchestration (`data_pipeline/` & `orchestration/`)

- `data_pipeline/run_full_corpus_ingest.py` — Full-scale clinical registry ingestion (604k ClinicalTrials.gov JSON + batched PMC Open Access CC0/CC-BY XML + 30k UK ISRCTN) into Cloudflare R2 snapshot and `PandacatAI/clinarc-training-full` (210,759 stratified rows).
- `data_pipeline/autochain_v7_v8_rc.py` — Deterministic PDF whitespace/dehyphenation quote verifier, TOC-skipping 50-PDF gate evaluator, and non-zero-gradient noisy-PDF GRPO promoter (`clinarc-slm-4b-mvp-rc`).
- `data_pipeline/08_train_4b_v8_full600k.py` — ClinArc-SLM 4B v8 production trainer on `PandacatAI/clinarc-training-full` + 360 clinical synonym-verbatim grounding pairs (`1,500` SFT steps + `140` GRPO rows -> `q8_0` GGUF), with dynamic TRL signature adaptation and automatic FP16 casting on non-BF16 GPUs (e.g. T4).
- `orchestration/orchestrator_35b_ha.py`, `keepalive_35b.py`, `boot_35b.sh`, `keepalive_4b_v8.py`, `boot_4b_v8.sh` — Colab High-Availability provisioning & persistent WebSocket keepalive suite (`--max-sft-steps 2000 --sft-budget-hours 6.5 --total-budget-hours 8.0`, `sessions.json` prune recovery, Linux zombie child detection, and in-place error recovery without releasing active GPU sessions).

## v9 Five-Pillar Public-Domain & Open-Standards Suite (`grammars/` & `v9_enhancements/`)

- **Pillar 1 (`grammars/*.gbnf`, `v9_enhancements/gbnf_span_unit_engine.py`)**: `llama.cpp` GBNF finite-state constrained decoding + `SpanPointerDocument` line-indexed verbatim resolver (eliminates clinical synonym rewrites) + `ClinicalUnitHarmonizer` UCUM/Cockcroft-Gault converter (`mg/dL <-> umol/L`, `g/dL <-> g/L <-> mmol/L`).
- **Pillar 2 (`v9_enhancements/public_safety_kb.py`, `public_safety_seed_v9.json`)**: Official 850-term NCI CTCAE v6.0 (MedDRA 28.0) + NIH NLM DailyMed SPL (`FDASPL` RxClass) local safety KB implementing `CA-SAFETY-009` (DLT vs CTCAE v6.0 Grade alignment) and `CA-CONMED-010` (CYP3A4/P-gp/QTc/live-vaccine concomitant medication audit).
- **Pillar 3 (`v9_enhancements/usdm_v4_ich_m11_compiler.py`)**: CDISC USDM v4.0 + ICH M11 CeSHarP compiler with automated derivation of all 5 foundational SDTM Trial Design domains (`TA`, `TE`, `TV`, `TI`, `TS`) and referential conformance validation.
- **Pillar 4 (`v9_enhancements/multimodal_longctx_engine.py`)**: Native `Qwen3.5-4B` 24-layer vision (`llama-mtmd-cli` + `mmproj-F16.gguf`) scanned-PDF & Schedule of Activities (SoA) superscript-footnote extractor + 32K–64K Gated-DeltaNet whole-protocol cross-section invariant auditor.
- **Pillar 5 (`v9_enhancements/e6r3_lay_omop_speculative.py`, `data_pipeline/09_train_4b_v9_all5_suite.py`)**: `CA-ICF-LAY-011` ICH E6(R3) & EU CTIS layperson summary readability/non-promotional auditor, OMOP CDM v5.4 SQL/JSON cohort compiler, 4B-as-Draft speculative decoding configurator, and unified v9 multi-task trainer.

## Enterprise 35B (`Qwen/Qwen4-35B-A3B`) Five-Pillar Curriculum & Serving (`data_pipeline/07_*` & `deploy_enterprise_35b_vllm.sh`)

- **Zero-Disruption 2,000-Step Curriculum (`07_train_enterprise_qwen4_35b_a3b.py`)**: Preserves `checkpoint-300` dataloader/RNG resume state for Phase 1A (`Steps 300 -> 1,550` canonical 8-rule foundation), seamlessly transitions in-VRAM to Phase 1B (`450` steps = `Steps 1,551 -> 2,000` across all 5 v9 capabilities + 30% anti-forgetting replay), runs unified 8-rule + 5-pillar verifiable GRPO (`USDM_V4`, `OMOP_CDM`, `CA-SAFETY-009`, `CA-CONMED-010`, `CA-ICF-LAY-011`, and synonym-verbatim quote scoring), and outputs dual blind + 5-pillar gate metrics.
- **Enterprise Serving Gateway (`v9_enhancements/enterprise_35b_gateway.py`, `deploy_enterprise_35b_vllm.sh`)**: Configures `vllm serve Qwen/Qwen4-35B-A3B-FP8` with `--guided-decoding-backend xgrammar`, `128K` context + prefix caching, native frozen `model.visual` multimodal SoA/scanned-PDF ingestion (`--limit-mm-per-prompt image=8`), CTCAE v6.0 / DailyMed SPL grounded RAG injection, and optional `clinarc-slm-4b-v9` speculative draft acceleration.
