# Directory Structure

> Module organization for ClinArc's Electron renderer and shared contracts.

## Layout

- `src/renderer/src/pages/` — Top-level feature surfaces (`home/`, `workspace/`, `settings/`, `onboarding/`, and ClinArc pre-review surfaces).
- `src/renderer/src/components/` — Reusable UI primitives (`ui/`, `error-notice.tsx`, `notice.tsx`, `split-button.tsx`).
- `src/renderer/src/stores/` — Zustand stores owning cross-component state and IPC synchronization.
- `src/renderer/src/hooks/` — Reusable stateful hooks and lifecycle subscriptions.
- `src/shared/` — Pure TypeScript + Zod contracts (`src/shared/clinarc/contracts.ts`) and locale catalogs (`src/shared/i18n/locales/*.json`) shared between `main`, `preload`, and `renderer`.
- `src/preload/` — Narrow typed `contextBridge` surface (`window.api.*`).

## Boundary Rules

1. Renderer code MUST NEVER import Node built-ins (`node:fs`, `node:path`, `electron`) or `src/main/*`.
2. Shared contracts in `src/shared/` MUST remain UI-free (no JSX, no DOM globals, no Node native modules).
3. All file reads on source clinical documents MUST flow through `src/main/` read-only `ImmutableInputAuthority` handles; the renderer only receives structured IR, page bitmaps/PDF views, and immutable `AnchorQuoteEvidence` spans.
