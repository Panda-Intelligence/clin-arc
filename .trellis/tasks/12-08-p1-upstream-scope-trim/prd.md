# P1 remove non-ClinArc upstream capabilities

## Goal (revised 2026-12-08 at the owner's request)

Remove all inherited Open-Science functionality, not just exclude it from the package. Ship ClinArc as a standalone app.

## Done

- ClinArc now has its own minimal entry points: main (`src/main/index.ts`), preload (the `window.clinarc` bridge only) and renderer (the workbench only).
- Deleted: every Open-Science main-process module (ACP/agents, notebook, compute, literature, connectors, skills, marketplace, remote access, research video, the database/Prisma layer, update, and others); all `packages/`; `cli/`; `e2e/`; `prisma/`; `patches/`; upstream `resources/`, `scripts/`, `test/`, `docs/` (except `docs/clinarc`) and `release-notes/`; 53 upstream GitHub workflows and CODEOWNERS.
- Tracked files went from 13,013 to 566 (about 4.45 million lines removed). There are 36 dev dependencies, all bundled at build time; no `node_modules` ships in the app.
- New toolchain: `electron.vite.config.ts`, two tsconfig projects, `vitest.config.ts`, `eslint.config.mjs`, `scripts/run-node-tests.mjs`, and one CI workflow (`clinarc-ci.yml`).
- Renderer network lockdown: only bundled files load (`renderer-network-policy.ts`), the CSP has `connect-src 'self'`, and permission requests are denied.

## CLI/MCP boundary

ClinArc exposes no CLI or MCP capabilities. The upstream `packages/open-science` agent capability registry was removed with the rest of the workbench. The blind-eval CLI (`scripts/clinarc-run-blind-eval.mjs`) is an internal evaluation tool, not an external-agent surface.

## Remaining

- Whole-runtime network capture of the installed app (W12B): the code surface is now small enough to audit directly.
- `training/clinarc-slm/` stays in the repo, frozen, as research history.
