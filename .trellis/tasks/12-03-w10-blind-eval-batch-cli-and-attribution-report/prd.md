# W10: Offline Blind-Eval Batch Runner CLI, Partition-Leak Guard & Attribution Report Exporter

## Scope (`mvp-11` Engineering Tooling)
1. **Batch Blind-Evaluation Runner (`src/main/clinarc/eval/blind-eval-batch-runner.ts`)**:
   - Scans `<corpus-dir>/<caseId>/` study bundles (`protocol.*`, `soa.*`, `icf.*`, `ground-truth.json`) across `.pdf`, `.docx`, `.xlsx`, `.csv`, `.tsv`, `.md`, and `.txt`.
   - Enforces strict `dev` vs `blindEval` partition disjointness (`PARTITION_LEAK_DETECTED`) against `docs/clinarc/license-ledger.json` (`fixturePartitions.dev`).
   - Executes `ClinArcMainCoordinator.runPreCheck` offline, evaluates recall, precision, parse blind-spot surfacing coverage, 3-bucket root-cause attribution (`PARSER_LAYOUT_ERROR`, `RULE_COVERAGE_GAP`, `GENUINE_SEMANTIC_AMBIGUITY`), and the conditional `Qwen3-8B` SLM trigger gate (`STAY_DETERMINISTIC_RULE_ONLY` unless `totalCases >= 30`, `genuineSemanticAmbiguityRatio >= 0.4`, and `canTrain === 'PERMITTED'`).
   - Exports `BlindEval_Attribution_Report.md` and `BlindEval_Attribution_Report.json`.
2. **Executable CLI & CI Smoke Gate (`scripts/clinarc-run-blind-eval.mjs` + `blind-eval-batch-runner.node.test.ts`)**:
   - Supports `--corpus-dir <dir> --out-dir <dir> [--min-cases 30]` and `--demo` 5-case multi-format smoke test.
   - Fails closed with exit code `2` if `parseDegradationCoverage < 1.0`.
