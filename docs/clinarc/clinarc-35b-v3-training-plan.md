# ClinArc 35B Next-Gen v3 Training & Split-GGUF Plan (Pharma · Clinical Trials · Supply Chain)

> **Scope & Compliance Notice:** ClinArc is a local consistency pre-check workbench and is not FDA 21 CFR Part 11 certified, not a medical device, and does not generate Clinical Study Reports (CSRs). All training sources below are strictly restricted to `PERMITTED` commercial-cleared tracks recorded in [`docs/clinarc/license-ledger.json`](./license-ledger.json).

## 1. Domain Expansion (Three Commercial-Cleared Pillars)

| Domain | Cleared Public Sources | License / Track | Verifiable Pre-Check Tasks (`clinarc_v3_pharma_supply_data.py`) |
| --- | --- | --- | --- |
| **Clinical Trials** | PubMed Central OA (CC0/CC-BY), UK ISRCTN OA, FDA DailyMed SPL, CTCAE v6.0, CDISC USDM v4.0, OMOP CDM v5.4, Phase 2–3 CT.gov→Drugs@FDA linkage (CC BY 4.0) | Track C / D / F / S (`PERMITTED`) | Protocol/SoA/ICF Tri-State consistency, verbatim span pointers, UCUM unit harmonization, biomedical commonsense invariance |
| **Pharma & GMP Compliance** | U.S. FDA Form 483 Inspection Observations, FDA Warning Letters, FDA-adopted ICH Guidances (E6(R3), Q7–Q12), DailyMed SPL | U.S. Gov Public Domain (`PERMITTED`) | `GMP_BATCH_AUDIT` (potency assay OOS, endotoxin LAL limits, ALCOA+ audit-trail integrity), `PHARMA_REGULATORY_CHECK` (SPL washout/contraception/storage vs protocol) |
| **Clinical & Pharma Supply Chain** | openFDA Drug Shortages API & Enforcement/Recall Reports (RES), FDA SPL storage/TOR rules | CC0 / U.S. Gov Public Domain (`PERMITTED`) | `CLINICAL_SUPPLY_RTSM` (cold-chain cumulative TOR budgets, freeze excursions, RTSM/IRT kit resupply & expiry coverage), `PHARMA_SUPPLY_TRIAGE` (Class I/II/III recall triage, shortage continuity, safe `INSUFFICIENT_EVIDENCE` refusal) |

**Explicitly Excluded (`PROHIBITED` for commercial weights):** `TrialBench` packaged datasets, `EMA Policy 0070` published CSRs, `EU CTIS` sponsor PDFs, `BioASQ`, and unreviewed Track A CT.gov rows under `--strict-license-ledger`.

---

## 2. Anti-Overfitting MoE Post-Training Recipe (`--nextgen-v3`)

Designed for `Qwen/Qwen4-35B-A3B-FP8` (35B total / 3B active MoE + 20.5B PLE N-gram table) based on 2025–2026 MoE post-training literature:

1. **GSPO + DAPO Sequence-Level RL (`arXiv:2507.18071`, `arXiv:2503.14476`):**
   - Replaces token-level GRPO importance ratios (which suffer variance spikes under MoE expert routing shifts) with sequence-level importance sampling (`importance_sampling_level="sequence"`), asymmetric clipping (`epsilon=0.2`, `epsilon_high=0.28`), and stronger KL anchor (`beta=0.03`).
2. **SFT Overfitting Cap & Held-Out Early Stopping (`arXiv:2609.01244`, `arXiv:2509.04259`):**
   - Caps Stage 1A SFT at `<= 1.35` epochs with `EvalLossEarlyStoppingCallback(patience=2)` on held-out `eval_loss` and shifts compute budget toward verifiable GSPO.
3. **Shared-Expert MoE LoRA + MaLoRA Regularization (`DES-MoE EMNLP 2025`, `MaLoRA 2026`):**
   - Attaches LoRA (`r=32`, `alpha=64`, `lora_dropout=0.05`, `weight_decay=0.05`, `neftune_noise_alpha=5.0`) to Attention projections (`q/k/v/o_proj`, `in_proj_qkvz`, `in_proj_ba`, `out_proj`) **plus** native-BF16 `shared_expert.{gate_proj,up_proj,down_proj}` (`modules_to_not_convert` in `Qwen4-35B-A3B-FP8`).
   - Strictly freezes MoE routers (`mlp.gate`), FP8 routed experts (`mlp.experts.*`), vision tower (`model.visual`), and CPU-offloaded PLE N-gram tables.
4. **0% SFT–GSPO Family Overlap + 15% Anchor Replay (`arXiv:2604.13515`, `arXiv:2611.35529`):**
   - `partition_sft_grpo_zero_overlap()` enforces zero scenario-family overlap between Stage 1B SFT (70%) and Stage 2 GSPO (30%), preventing the ~97% trivial zero-advantage collapse seen when RL reuses SFT templates.
   - `build_replay_augmented_grpo_pool()` mixes 85% disjoint unseen RLVR prompts with 15% verified v2 retention anchors to prevent endogenous forgetting.
5. **Rubric Dropout & Anti-Reward-Hacking Verifier (`arXiv:2608.11669`, `arXiv:2609.36900`, `arXiv:2509.15557`):**
   - Deterministic core invariants (JSON schema, disposition exactness, verbatim grounding, numeric calculation tolerance, `<think>` leak guard, verbosity cap) are always enforced; soft rubric bonuses are randomly dropped (`p=0.35`).
6. **Three-Domain Red-Team Holdout & Base A/B Gate:**
   - Promotion requires passing both the v2 clinical holdout gate (`run_independent_redteam_eval`) and the unseen 8-case three-domain holdout (`run_v3_three_domain_redteam_eval`: zero overclaim errors, schema/grounding thresholds, and `ft_exact >= base_exact`).

---

## 3. Running Directly on G4 (RTX PRO 6000 Blackwell 96GB)

```bash
python3 training/clinarc-slm/orchestration/orchestrator_35b_ha.py \
  --session clinarc-35b \
  --gpu-only G4 \
  --mode nextgen-v3 \
  --retain-on-done
```

---

## 4. Split Backbone + PLE N-gram GGUF Export (`llama.cpp >= b12969`)

`Qwen4-35B-A3B` stores a 20.5B Per-Layer Embedding (PLE) N-gram table alongside the ~15B MoE backbone. Mainline `llama.cpp` (`PR #33626`, `qwen4exp`) supports split export so the backbone runs quantized on GPU while the PLE table is memory-mapped in Host RAM with zero VRAM overhead:

```bash
python3 training/clinarc-slm/data_pipeline/10_export_qwen4_35b_gguf.py \
  --base-model Qwen/Qwen4-35B-A3B-FP8 \
  --adapter-dir /content/clinarc-35b/run_v2/final_adapter \
  --work-dir /content/clinarc-35b/gguf_export_v2 \
  --quants Q4_K_M,Q8_0 \
  --upload-repo PandacatAI/clinarc-slm-35b-a3b-v2-GGUF
```

Local inference example with split PLE offload:

```bash
llama-server \
  -m clinarc-35b-backbone-Q4_K_M.gguf \
  --ple clinarc-35b-ple-Q8_0.gguf \
  --load-mode mmap \
  --lazy-mode on \
  -ot per_layer_token_embd=CPU \
  -ngl 99 -c 8192
```
