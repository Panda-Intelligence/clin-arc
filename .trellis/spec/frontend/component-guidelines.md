# Component Guidelines

> Component composition, shared primitives, and accessibility rules.

## Reuse Mandatory Shared Primitives

- **Errors & Degraded Parse States**: Always use `ErrorNotice` from `@/components/error-notice` (and `Notice` from `@/components/notice` for non-error informational banners). Never hand-roll ad-hoc red alert boxes.
- **Compound Action Buttons**: Always use `SplitButton` from `@/components/split-button` when pairing a primary action with a dropdown menu.
- **Base Controls**: Use `@/components/ui/*` (`Button`, `Dialog`, `DropdownMenu`, `Tooltip`, `Input`).

## ClinArc Regulatory & UX Rules

- **Product Naming**: Always render `ClinArc` without `AI`, `Assistant`, `Copilot`, or `GPT` suffixes.
- **Explicit Parse Failure Visibility**: Components rendering `Protocol / SoA / ICF` check results MUST display `PARSE_DEGRADED` and `PARSE_FAILED` states prominently via `ErrorNotice` / `Notice` and NEVER present unparsed sections as clean passes.
- **Tri-State Findings**: Render findings strictly in three states (`CONFLICT`, `NEEDS_HUMAN_VERIFICATION`, `INSUFFICIENT_EVIDENCE`) with clickable source document version, page number, and verbatim quote evidence.
- **Accessibility**: Every icon-only button requires an explicit `t('...')` `aria-label` and `Tooltip`.
