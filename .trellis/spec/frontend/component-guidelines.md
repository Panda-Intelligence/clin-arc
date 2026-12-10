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

## Visual Language (shared with clinarc-website)

- **One palette for app and website**: `src/renderer/src/assets/main.css` mirrors the tokens in the
  website's `src/styles/Theme.css` (paper, ink, hairline, amber, and the conflict / verify /
  insufficient / beta tones, light and dark). Change a value in both places or in neither.
- **Use the tokens, not raw colours**: `bg-paper`, `bg-card`, `bg-paper-subtle`, `text-ink-muted`,
  `border-hairline`, `border-hairline-strong`; tone surfaces via `tone-conflict`, `tone-verify`,
  `tone-insufficient`, `tone-amber`, `tone-success`, `tone-neutral`; badges via `tag`.
- **Primary action is ink**, never a brand colour. One primary button per view.
- **Surfaces, not borders**: separate regions with surface tone (`bg-paper` / `bg-paper-subtle` /
  `bg-card`) and spacing. Keep borders for input fields and badges; do not draw frames, dividers or
  cards inside cards.
- **Show it when it is needed**: no standing explanatory copy. Details (rule ID, guidance, source
  links) appear on the selected item; filters sit behind a toggle; metadata such as file paths,
  hashes and dates goes in a `title` tooltip; hints appear only when the user can act on them.
- **Layout**: sidebar (new pre-check, saved sessions, workspace, license, settings) · document ·
  findings pane, after Claude Science's sidebar / work area / side tab arrangement.
- **Mono eyebrows** (`mono-label`) are for UI section labels only. Never apply uppercase or other
  text transforms to text that comes from a source document: it must appear exactly as written.
