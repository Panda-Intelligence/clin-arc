# Directory Structure

> Module organization for ClinArc's Electron renderer and shared contracts.

## Layout

- `src/renderer/src/pages/clinarc/` — The workbench (`ClinArcReviewWorkbench.tsx`), its panes, dialogs and
  the study design workspace, with their `*.test.tsx` suites.
- `src/renderer/src/components/` — Shared primitives: `ui/` (`button`, `dialog`, `field`, `input`,
  `tab-style`) and `error-notice.tsx`.
- `src/renderer/src/lib/` — Renderer helpers and hooks: labels, error mapping, filters, preferences,
  the review timer (`useReviewTimer`) and keyboard shortcuts.
- `src/renderer/src/i18n/` — i18next setup and the catalog guard test.
- `src/renderer/src/assets/` — `main.css` (design tokens shared with the website) and the ClinArc mark.
- `src/shared/` — Pure TypeScript + Zod contracts (`src/shared/clinarc/contracts.ts`) and locale catalogs (`src/shared/i18n/locales/*.json`) shared between `main`, `preload`, and `renderer`.
- `src/preload/` — Narrow typed `contextBridge` surface (`window.clinarc`, typed by `ClinArcBridgeApi`).

## Boundary Rules

1. Renderer code MUST NEVER import Node built-ins (`node:fs`, `node:path`, `electron`) or `src/main/*`.
2. Shared contracts in `src/shared/` MUST remain UI-free (no JSX, no DOM globals, no Node native modules).
3. All file reads on source clinical documents MUST flow through `src/main/` read-only `ImmutableInputAuthority` handles; the renderer only receives structured IR, page bitmaps/PDF views, and immutable `AnchorQuoteEvidence` spans.
