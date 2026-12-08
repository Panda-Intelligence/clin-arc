# P1 merge W12A and run W12B macOS acceptance

## Goal

Get a packaged ClinArc build that a design partner can install and use for P2, with evidence that the full local workflow works. This uses the existing tasks rather than inventing new scope.

## Requirements

- R1: Finish `12-04-w12a-root-toolchain-validation`: get a natural successful full run, final review, then commit, PR and merge into `clinarc/main`.
- R2: Execute `12-04-w12b-packaged-macos-acceptance` on Apple Silicon: import, deterministic pre-check, human review, QA report export, session recovery, offline license and rule update.
- R3: As part of W12B, capture process-level network behavior of the installed app to provide the whole-runtime zero-egress evidence that the HOLD decision lists as missing.
- R4: Decide whether partners need Windows. If any P1 design partner is Windows-only, add a Windows acceptance task; otherwise defer.
- R5: W12C (Cloudflare staging) waits until P3 unless a partner needs licensing or rule updates during P2.

## Acceptance Criteria

- [ ] W12A merged.
- [ ] W12B acceptance report with artifact identity (version and hash), results and untested boundaries.
- [ ] Network capture evidence attached.
