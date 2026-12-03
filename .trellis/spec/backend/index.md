# ClinArc backend contracts

These guidelines cover the bounded ClinArc control plane and its desktop license consumer. Read the repository owner documents before editing unrelated upstream runtime modules.

- [Control-plane administration, seat renewal and publication](./control-plane-contracts.md)

## Quality check
Run the control-plane Node tests, its strict TypeScript check and build, the desktop license/Worker consumer tests, and the ClinArc regression/offline audit for changes crossing these boundaries. Use actual SQLite migrations for persistence assertions. Record missing root toolchain or live-cloud/browser coverage explicitly; a local adapter is not evidence of deployed Cloudflare behavior.
