# P2 real SME blind evaluation on authorized corpus

## Goal

Produce the first real clinical-accuracy and time-saved evidence for ClinArc, following `docs/clinarc/eval-protocol.md` and the "evidence needed" list in `pilot-readiness-decision.md`.

## Prerequisites

- ≥ 2 design partners with a DPA and supplied documents (`12-08-p1-buyer-discovery`).
- An accepted installer (`12-08-p1-engineering-closeout`).

## Requirements

- R1: Collect 30–50 study bundles (Protocol + SoA + ICF) with a recorded license or authorization for each in the ledger. Partition them by independent study family; no family appears in both dev and blind.
- R2: SMEs annotate ground truth independently, without seeing ClinArc output. Freeze the inputs, annotations, parser and rule versions and record SHA-256 digests **before** the scored run.
- R3: Run `npm run clinarc:blind-eval -- --corpus-dir … --min-cases 30` once on the frozen set and report:
  - definite-conflict recall and precision;
  - human-verification requests;
  - false positives on clean or unit-equivalent documents;
  - missed findings;
  - parse failures and uncovered regions.
- R4: Run a timed reviewer study. The same reviewers check comparable studies with and without ClinArc. Record end-to-end time including report delivery, plus reviewer effort spent dismissing false positives.
- R5: Attribute every miss and false positive as `PARSER_LAYOUT_ERROR`, `RULE_COVERAGE_GAP` or `GENUINE_SEMANTIC_AMBIGUITY`. Apply the SLM trigger (≥ 40% semantic ambiguity, ≥ 30 cases, cleared training rights) and record the result.
- R6: Fixes made after the scored run go into a new version and need a new frozen holdout. The scored run is never re-run to improve its numbers.

## Pre-registered targets (from the SLM plan's G1–G4, reused for the product)

- Fatal-conflict recall ≥ 95%.
- False-positive rate on clean documents ≤ 5%.
- Zero degraded pages passed silently.
- Reviewer time reduced by ≥ 30%.

## Acceptance Criteria

- [ ] Frozen manifest with digests, committed before scoring.
- [ ] `BlindEval_Attribution_Report.{md,json}` from the real corpus.
- [ ] Reviewer-time study results.
- [ ] Written SLM gate outcome.
