# P0 align SLM docs with pilot HOLD decision

## Goal

No repository document should present internal or synthetic metrics as clinical accuracy or production readiness while the paid pilot is on HOLD.

## Requirements

- R1 (done 2026-12-08): `docs/clinarc/slm-training-framework-and-plan.md` is marked frozen and carries an evidence-boundary and data-rights notice linked to `pilot-readiness-decision.md`.
- R2 (done 2026-12-08): `training/clinarc-slm/README.md` carries the freeze notice and documents the license gate.
- R3: Sweep PR descriptions, the training README tables and investor or sales material outside the repo for "100%", "production", "commercial launch" and similar wording. Correct or caveat each instance.
- R4: Check that `validateClinArcCopyCompliance` covers the wording found in R3 that matters in product copy.

## Acceptance Criteria

- [x] R1 and R2 merged.
- [ ] R3 sweep list with the disposition of each item.
