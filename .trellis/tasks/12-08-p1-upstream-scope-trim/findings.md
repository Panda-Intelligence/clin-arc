# Initial findings (2026-12-08)

## Already trimmed by packaging

`electron-builder.clinarc.yml` ships only `out/{main,preload,renderer}`, `package.json`, `resources/clinarc-rules/core-consistency-v1.json` and `LICENSE`. The 30 bundled upstream skills (`resources/skills/`: alphafold2, esmfold2, evo2, scvi-tools and others), the notebook resources, the compute helpers and `claude-acp` are **not** packaged. The review comment that the 30 skills widen the shipped surface was therefore wrong for the installer; it applies only to the repo and maintenance load.

## What still ships

- The compiled main process includes all inherited `src/main` modules (54 MB of source): ACP / agent framework, compute, connectors, notebook runtime management, the backend startup and recovery stack, and the CLI installer.
- `CLINARC_PRODUCT_PROFILE` (`src/main/clinarc/product-profile.ts`) hides renderer surfaces: literature library, marketplace, remote mobile pairing, remote HPC compute, research film and lab panel. Hiding a surface does not prove that the backend modules never start or never open sockets. That is the W12B whole-runtime network evidence gap.
- Local SLM: `slmEnabled` defaults to `false` (`blind-eval-and-slm-gate.ts:135`), but users can flip it through the settings IPC (`ipc-handlers.ts:238`). The default model path is `clinarc-slm-4b-mvp-rc-q8_0.gguf`, a model trained on Track A data, which is pending counsel review. The GGUF is not bundled.

## Proposed work order (after W12A merges)

1. Trace `src/main/index.ts` startup under the ClinArc profile and list each backend service that starts (process, port, outbound host).
2. For each service: required for the ClinArc workflow, required by infrastructure, or not needed. Gate the ones that are not needed behind the product profile so they never start, with a test asserting they are not constructed.
3. Decide whether to hide the SLM toggle in ClinArc builds until the P2 gate passes. That is a product decision, recommended for the HOLD period.
4. Re-run the W12B network capture to show the delta.
