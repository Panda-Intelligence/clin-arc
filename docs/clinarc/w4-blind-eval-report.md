# ClinArc Week 4 Evaluator Demonstration (Synthetic Fixtures)

> Demonstration only: expected and actual states are preconstructed in the script.
> This run does not ingest clinical documents, run an independent SME blind evaluation, or establish clinical accuracy.
> The figures below must not support a paid-pilot GO decision or a model-training decision.

- Evidence kind: `SYNTHETIC_EVALUATOR_DEMO`
- Clinical validation: **not performed**
- Study-family check: ledger labels only; not evidence of an independently collected corpus.
- Synthetic fixture cases: **36**
- Simulated actionable-finding recall: **80.6%** (CONFLICT and NEEDS_HUMAN_VERIFICATION combined)
- Simulated precision: **100.0%**
- Simulated parse-degradation surfacing: **100.0%**
- Fixture error buckets: `PARSER_LAYOUT_ERROR=3`, `RULE_COVERAGE_GAP=3`, `GENUINE_SEMANTIC_AMBIGUITY=1`
- Fixture semantic-ambiguity share: **14.3%**
- Demonstrated SLM gate result: `slmAllowed=false` (Semantic ambiguity (0.14) is below threshold (0.4); prioritize parser/rule fixes first.)

For document-pipeline evaluation, use scripts/clinarc-run-blind-eval.mjs with an authorized, independently annotated corpus.
Its built-in --demo dataset is also synthetic and does not establish clinical accuracy.
