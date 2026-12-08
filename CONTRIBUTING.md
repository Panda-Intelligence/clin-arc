# Contributing to ClinArc

## Setup

Use Node.js 24 (`.nvmrc`) and the locked dependencies:

```bash
npm ci
node node_modules/electron/install.js   # downloads the Electron binary if npm skipped it
npm run dev
```

## Checks

Run all checks before opening a pull request:

```bash
npm run check          # typecheck (main + renderer), lint, all tests
npm run clinarc:audit-offline
npm run clinarc:blind-eval -- --demo
```

- `npm run test:node` runs the `node:test` suites (`*.node.test.ts`) for the main process, shared
  code, scripts and the control plane.
- `npm run test:web` runs Vitest for the renderer, including the localization guard
  (`src/renderer/src/i18n/catalogs.test.ts`).
- The control plane in `cloud-control-plane/` has its own `npm ci`, `npm test` and `npm run build`.

## Packaging

```bash
npm run pack:dir     # unpacked app for the current platform, for local acceptance
npm run pack:mac     # also pack:win, pack:linux
```

Copy `.env.example` to `.env` and set both values to make a **licensed** build. Without them the
build is an **evaluation** build: no seat is required, and activation and signed rule updates are
off. Each package still needs acceptance on its target operating system.

## Commit messages

Every commit subject follows Conventional Commits with a scope:

```text
<type>(<scope>): <description>
```

For example `feat(review): record review time per finding` or `fix(parser): keep corrupt files
from aborting a run`. Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`,
`perf`.
