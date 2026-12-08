# P0 reconcile training data rights with license ledger

## Goal

Make the training pipeline obey `docs/clinarc/license-ledger.json`, and produce written, auditable answers on the rights for every corpus that has been used.

## Findings

- `03_build_sft_fact_ir.py` gated Track C rows on `canTrain`, but read Track A (ClinicalTrials.gov, ledger `canTrain=PENDING_COUNSEL_REVIEW`) and Track D without any ledger check.
- `run_full_corpus_ingest.py` reports 604k CT.gov studies ingested into R2 and the HF dataset.
- The SLM plan (v7) refers to "500 real sponsor PDFs in an isolated R2 bucket" (Track B, eval-only). No record exists of their source, the authorization to hold them, or their retention terms.

## Requirements

- R1 (done 2026-12-08): `03_build_sft_fact_ir.py` resolves each track against the ledger. Any status other than `PERMITTED` skips the track, and so does a missing ledger or an ambiguous source. Covered by `data_pipeline/test_license_gate.py`.
- R2: Write `track-b-provenance.md` covering, for each Track B batch: origin, who supplied it, the legal basis or agreement, whether it contains personal data, storage location, retention and deletion date. Delete or quarantine any batch whose provenance cannot be established.
- R3: Send counsel these CT.gov questions and record the answers in the ledger entry:
  1. Can study-record text, which includes sponsor-authored descriptions, be used to train a commercial model?
  2. Can a model trained on it be distributed in a desktop product?
  3. Are attribution or notice duties required?
  4. Does the answer differ for attached protocol PDFs versus structured registry fields?
- R4: Based on R3, decide what happens to existing datasets and checkpoints that contain Track A: keep, retrain without Track A, or delete. Record the decision.
- R5: Confirm that the CC-BY attribution obligations for Track C and D are met in the dataset card and in any model distribution.

## Acceptance Criteria

- [x] Ledger-driven fail-closed gate with unit tests (`python3 -m unittest data_pipeline/test_license_gate.py`, 4/4).
- [ ] `track-b-provenance.md` is complete, or the unproven batches are deleted with a deletion record.
- [ ] Counsel answer recorded; ledger `canTrain` for CT.gov moved off `PENDING_COUNSEL_REVIEW`.
- [ ] A written decision on each existing Track A artifact.
