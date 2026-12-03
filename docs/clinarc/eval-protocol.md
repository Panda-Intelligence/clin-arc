# ClinArc Stage-2 SME Blind Evaluation Protocol & Batch CLI Guide (Master Plan v004 §4.1②, §7 W4, §8)

## 1. Partition Integrity
- `dev` study families (`PMC-CCBY-ONC-2024-A`, `PMC-CCBY-IMM-2024-B`, `PMC-CC0-CAR-2025-C`) in `docs/clinarc/license-ledger.json` are used strictly for deterministic parser & Rule DSL authoring.
- `blindEval` study families (`PMC-CCBY-ONC-2025-X`, `PMC-CC0-NEU-2025-Y`, `PMC-CCBY-MET-2025-Z`, plus external SME de-identified study bundles) are locked against rule-tuning edits and enforced automatically at runtime (`PARTITION_LEAK_DETECTED` fail-closed check).

## 2. Corpus Directory Layout & CLI Execution (`scripts/clinarc-run-blind-eval.mjs`)
Place each blinded clinical trial bundle in its own subdirectory inside `<corpus-dir>/`:

```text
<corpus-dir>/
  STUDY-001/
    protocol.pdf          # or .docx / .md / .txt
    soa.xlsx              # or .pdf / .docx / .csv / .tsv
    icf.pdf               # or .docx / .md / .txt
    ground-truth.json
```

Each `ground-truth.json` specifies the blinded SME annotation:

```json
{
  "caseId": "STUDY-001",
  "studyFamily": "SME-BLIND-ONC-2026-01",
  "expectedFindingState": "CONFLICT",
  "targetCategory": "SOA_BODY_PROCEDURE_CONSISTENCY",
  "smeNotes": "Protocol body schedules 4 ECGs; SoA table lists only 3."
}
```

Run the batch evaluator locally (100% offline):

```bash
npm run clinarc:blind-eval -- --corpus-dir /path/to/blind-corpus --out-dir /path/to/eval-report --min-cases 30
# Smoke-test built-in 5-case multi-format demo:
npm run clinarc:blind-eval -- --demo
```

Outputs generated in `<out-dir>`:
- `BlindEval_Attribution_Report.md` (human-readable recall, precision, parse blind-spot coverage, 3-bucket attribution & per-case table)
- `BlindEval_Attribution_Report.json` (machine-verifiable JSON summary + `SHA-256` source digests)

## 3. Evaluation Metrics & Conditional SLM Trigger Rule
- **Explicit Parse Blind-Spot Coverage**: 100% of `PARSE_DEGRADED` / `PARSE_FAILED` slices must surface as `INSUFFICIENT_EVIDENCE` rather than silent pass (CLI exits with code `2` if `< 100%`).
- **3-Bucket Error Attribution**: Every FP/FN is classified into `PARSER_LAYOUT_ERROR`, `RULE_COVERAGE_GAP`, or `GENUINE_SEMANTIC_AMBIGUITY`.
- **Conditional SLM Trigger Rule**: `Qwen3-8B` semantic disambiguation remains `slmEnabled = false` (`STAY_DETERMINISTIC_RULE_ONLY`) unless `totalCases >= 30`, `GENUINE_SEMANTIC_AMBIGUITY >= 40%` of residual errors, AND all fine-tuning corpora pass `LicenseLedgerEntry.canTrain === 'PERMITTED'`. When enabled, inference runs solely on local `llama.cpp` or self-hosted `vLLM` (never Cloudflare Workers AI BYO LoRA).
