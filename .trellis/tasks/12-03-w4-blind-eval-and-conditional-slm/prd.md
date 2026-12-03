# PRD: W4 — SME Blind Evaluation Harness and Conditional Qwen3-8B LoRA / Inference Spike

## Goal & User Value

Produce the decisive Week 4 go/no-go evidence package — clinical SME blind precision/recall & review-time savings on held-out documents, support unit-economics accounting, and (if and only if gated in by error analysis and license clearance) a minimal-cost Colab LoRA + self-hosted/local `Qwen3-8B` feasibility verification (Master Plan v004 §2.3, §3, §4.1②, §4.2, §5.2, §7 W4, §8, §9.8).

## Confirmed Facts

- Master Plan §7.1 warns that **clinical SME annotation time is the most underestimated bottleneck** (30–60 min per document; 50 docs = 25–50 SME hours) and must be bounded to **30–50 system findings** on license-cleared, study-family-separated `blind-eval` samples (§2.3 Stage 2).
- Master Plan §3 & §4.1② make **Week 4 LoRA fine-tuning a conditional branch, NOT a mandatory task**: invest in SLM fine-tuning ONLY when (a) Week 2–4 error analysis proves model semantic disambiguation is the true bottleneck (rather than OCR/parser/rule bugs), (b) training data rights are 100% cleared in the License Ledger (§5.2: hand-authored synthetic pairs by clinical consultant first), and (c) held-out test metrics do not regress.
- Master Plan §9.8 confirms from official Cloudflare documentation that **`Qwen3-8B` is NOT supported by Cloudflare Workers AI BYO LoRA** (which restricts `model_type` to unquantized `mistral`, `gemma`, or `llama`). `Qwen3-8B` inference must use local `llama.cpp` or self-hosted `vLLM` (with Cloudflare Container Platform GPU noted only as an unverified optional spike).

## Requirements

- **REQ-W4-1 (SME Blind Evaluation & Time-Saved Protocol)**:
  - Build a reproducible blind-eval runner & scoring harness (`scripts/clinarc-blind-eval.mjs`) operating strictly on `blind-eval` manifests (zero overlap with `dev` study families).
  - Package 30–50 findings for clinical SME review, compute exact Precision, Recall (against SME-annotated reference conflicts), false-positive breakdown by root cause (`PARSER_ERROR` vs. `RULE_DEFINITION` vs. `SEMANTIC_AMBIGUITY`), manual vs. ClinArc-assisted review time delta, and per-pilot support cost estimate (§7 W4, §8①③④⑤⑥).
- **REQ-W4-2 (Conditional Colab LoRA Minimal Feasibility Experiment — §4.2)**:
  - **Entry Gate**: Execute ONLY if REQ-W4-1 attributes a material share of errors to `SEMANTIC_AMBIGUITY` (Check-Track) OR as a strictly bounded Stage-1 Generative-Track feasibility probe using **10–20 clean, rights-cleared hand-authored synthetic `"input -> ideal output"` pairs** (§4.2, §5.2).
  - **Execution Discipline**: Target free-tier Colab T4 (16 GB VRAM, falling back to 3B class if VRAM exceeded rather than assuming A100 availability), record pre-tuning zero-shot baseline on the identical held-out set, run 1–2 epochs PEFT/LoRA with community defaults, auto-sync checkpoints to cloud storage within the <90 min idle / <12h session window, and evaluate via **blind SME comparison of pre- vs. post-tuning outputs** (never judging success by training loss curve alone).
- **REQ-W4-3 (Conditional Self-Hosted / Local `Qwen3-8B` Inference Adapter — §9.8)**:
  - Wire the optional `SemanticDisambiguatorPort` (from `w2-rule-dsl-tristate-engine`) to an OpenAI-compatible local `llama.cpp` / self-hosted `vLLM` endpoint (reusing `clin-arc`'s `@aipoch/providers` local/custom HTTP gateway with explicit plaintext/destination guard).
  - Optionally document a time-boxed spike report verifying whether Cloudflare Container GPU supports `Qwen3-8B` `vLLM` within latency/cost bounds; if unverified or unfavorable, default cleanly to local `llama.cpp` / independent GPU VM.

## Ordering & Dependencies

- **Upstream**: Requires `12-03-w1-contracts-license-compliance`, `12-03-w2-rule-dsl-tristate-engine`, and `12-03-w3-human-review-qa-report-export`.
- **Final Output**: Produces the Week 4 Paid-Pilot Readiness & Scope Decision Memo (§7 W4).

## Acceptance Criteria

- **AC-W4-1**: Blind-eval script enforces zero `dev`/`blind-eval` study-family leakage and produces a complete quantitative report (Precision, Recall, tri-state calibration, SME time saved, root-cause error taxonomy, support cost model).
- **AC-W4-2**: Paid-Pilot Scope Decision Memo explicitly states whether to enter paid pilot, exact supported document formats/rules, and evidence-backed Go/No-Go decisions on SLM integration and EDC adapter scope — without relaxing acceptance gates to hit calendar dates (§7 W4).
- **AC-W4-3**: If the Conditional LoRA / `Qwen3-8B` branch executes, 100% of training pairs are registered with `canTrain = true` in `docs/clinarc/license-ledger.json`, pre- vs. post-LoRA blind SME scores are recorded, and zero Workers AI BYO LoRA dependencies exist.

## Out of Scope

- Multi-GPU hyperparameter sweeps, unquantized large-scale pretraining, or training on customer trial documents without a separate signed training-data agreement (§5.3).
