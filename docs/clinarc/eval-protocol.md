# ClinArc Stage-2 SME Blind Evaluation Protocol (Master Plan v004 §4.1②, §7 W4, §8)

## 1. Partition Integrity
- `dev` study families (`PMC-CCBY-ONC-2024-A`, `PMC-CCBY-IMM-2024-B`, `PMC-CC0-CAR-2025-C`) are used strictly for deterministic parser & Rule DSL authoring.
- `blindEval` study families (`BLIND-ONC-101`, `BLIND-NEU-102`, `BLIND-MET-103`) are locked against rule-tuning edits and verified automatically by `scripts/clinarc-blind-eval.mts`.

## 2. Evaluation Metrics & Error Attribution
- **Fatal/Actionable Conflict Recall & Precision**: Scored across 30–50 blinded findings reviewed by clinical SMEs.
- **Explicit Parse Blind-Spot Coverage**: 100% of `PARSE_DEGRADED` / `PARSE_FAILED` slices must surface as `INSUFFICIENT_EVIDENCE` rather than silent pass.
- **3-Bucket Error Attribution**: Every FP/FN is classified into `PARSER_LAYOUT_ERROR`, `RULE_COVERAGE_GAP`, or `GENUINE_SEMANTIC_AMBIGUITY`.

## 3. Conditional SLM Trigger Rule
- `Qwen3-8B` semantic disambiguation remains `slmEnabled = false` unless `GENUINE_SEMANTIC_AMBIGUITY >= 40%` of residual errors AND all fine-tuning corpora pass `LicenseLedgerEntry.canTrain === 'PERMITTED'`.
- When enabled, inference runs solely on local `llama.cpp` or self-hosted `vLLM` (never Cloudflare Workers AI BYO LoRA, which does not support Qwen).
