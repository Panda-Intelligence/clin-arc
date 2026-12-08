# P0 freeze SLM training and GPU spend

## Goal

Stop all SLM training and GPU provisioning until the real blind evaluation shows that model disambiguation is the bottleneck. Keep what has already been produced so the work can resume without redoing it.

## Requirements

- R1: Stop the Hostinger RTX PRO 6000 pool sniper/provisioner (`training/clinarc-slm/orchestration/`, PR #27) and any running training, auto-chainer or vLLM job. Release idle GPU instances.
- R2: Inventory the produced artifacts: GGUF/checkpoints, HF dataset `PandacatAI/clinarc-training-full`, R2 snapshots. For each, record its location, SHA-256 where available, and whether it contains Track A data.
- R3: Confirm every HF dataset and model repo is **private**. Do not delete anything; deletion depends on the outcome of `12-08-p0-data-rights-reconcile`.
- R4: Record total GPU/cloud spend to date and recurring costs (storage, reserved instances). Cancel the recurring costs that are not needed.
- R5: Mark the training README and plan as frozen (done in `12-08-p0-doc-claims-alignment`).

## Acceptance Criteria

- [ ] No GPU instance or scheduled job is running; the provider console or a CLI listing is attached as evidence.
- [ ] Artifact inventory table exists in this task directory (`inventory.md`).
- [ ] HF repo visibility has been checked and recorded.
- [ ] Spend to date and remaining monthly run-rate are recorded.

## Notes

- R1, R3 and R4 act on external accounts and need the owner's confirmation before anything is stopped or changed.
