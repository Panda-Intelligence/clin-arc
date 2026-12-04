# ClinArc backend contracts

These guidelines cover the bounded ClinArc control plane and its desktop license consumer. Read the repository owner documents before editing unrelated upstream runtime modules.

- [Control-plane administration, seat renewal and publication](./control-plane-contracts.md)
- [ClinArc 本地验证与 Node/Vitest 登记](./local-validation-contracts.md)
- [Clinical evidence, administrator identity and billing](./clinical-review-and-admin-identity.md)
- [运行时制品与应用更新来源](./runtime-artifact-sources.md)
- [ClinArc 启动准入与本地状态](./desktop-startup-admission.md)
- [构建路径的真实身份](./build-path-identity.md)
- [R帧捕获与取消归属](./r-frame-cancellation.md)

## Quality check
Run the control-plane Node tests, its strict TypeScript check and build, the desktop license/Worker consumer tests, and the ClinArc regression/offline audit for changes crossing these boundaries. Use actual SQLite migrations for persistence assertions. Record missing root toolchain or live-cloud/browser coverage explicitly; a local adapter is not evidence of deployed Cloudflare behavior.
