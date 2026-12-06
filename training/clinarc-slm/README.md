# ClinArc-SLM Dual-Tier Training Framework (`Qwen4-35B-A3B` + `Qwen3.5-4B`)

Runnable scaffold for training **ClinArc-SLM** under strict copyright isolation (`docs/clinarc/license-ledger.json`) and first-principles direct SFT + verifiable GRPO (skipping full-registry CPT).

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
