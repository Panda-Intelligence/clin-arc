# Technical Design: W4 — SME Blind Evaluation Harness and Conditional Qwen3-8B LoRA / Inference Spike

## 1. Blind Evaluation & Root-Cause Attribution Architecture

- **Harness (`scripts/clinarc-blind-eval.mjs` + `docs/clinarc/eval-protocol.md`)**:
  - Verifies `blind-eval` manifest SHA-256 hashes and asserts `studyFamilyId` disjointness against `dev` fixtures before running a single check.
  - Exports anonymized blind review sheets (randomizing order when comparing baseline vs. candidate or pre- vs. post-LoRA outputs) and ingests completed SME scoring sheets to compute Precision, Recall, review minutes per protocol, and error taxonomy (`PARSER_OCR` | `PARSER_TABLE_FOOTNOTE` | `RULE_LOGIC` | `SEMANTIC_DISAMBIGUATION`).
  - Mirrors `clin-arc`'s existing `scripts/reviewer-model-evaluation.mjs` (`npm run eval:reviewer`) structure so evaluation remains deterministic and reproducible.

## 2. Conditional SLM & Colab LoRA Design (§4.2 & §9.8)

- **Adapter Integration (`src/main/clinarc/slm/disambiguator-adapter.ts`)**:
  - Implements `SemanticDisambiguatorPort` strictly for `NEEDS_HUMAN_VERIFICATION` candidates (never overriding deterministic `CONFLICT` or `PARSE_FAILED` anchors without preserving raw evidence).
  - Connects via `@aipoch/providers` to `127.0.0.1` (`llama.cpp`) or an explicitly authorized private `vLLM` HTTPS endpoint, enforcing strict timeout, memory budget check (`src/main/resource-budget.ts`), and automatic fallback to `NoopDisambiguator` when offline/unavailable.
- **Colab Reproducible Notebook/Script (`scripts/colab/clinarc_lora_feasibility.py`)**:
  - Self-contained T4-safe PEFT/LoRA script (`rank=8/16`, 1–2 epochs, periodic checkpoint copy to mounted storage, deterministic seed, pre/post blind JSONL export) consuming only `canTrain: true` synthetic pairs.
