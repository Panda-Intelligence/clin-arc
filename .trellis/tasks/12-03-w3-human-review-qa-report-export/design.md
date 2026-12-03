# Technical Design: W3 — Human Review Workbench, QA Review Report, and Encrypted Evidence Bundle

## 1. Renderer & IPC Architecture

- **UI Composition (`src/renderer/src/pages/` + `src/renderer/src/components/`)**:
  - Reuse `react-resizable-panels` (`^4.12.0` in `package.json`), `src/renderer/src/reviewer-paged-preview/` (for PDF page/region highlighting), and `src/renderer/src/office-preview/` (for `.docx`/`.xlsx` viewing).
  - Reuse `SplitButton` (`src/renderer/src/components/ui/split-button.tsx`) for primary export ("Export QA Review Report (.xlsx)" / dropdown `.docx` + Encrypted Evidence Bundle) and `ErrorNotice` (`src/renderer/src/components/error-notice.tsx`) for parse-degraded banners and output-directory collision errors.
- **IPC & Main Owner (`src/main/clinarc/review-session-owner.ts`)**:
  - Wire typed IPC commands through `src/preload/` and `src/main/ipc-handler-registry.ts`.
  - Record append-only `LocalReviewEvent` entries (`eventSeq`, `findingId`, `action`, `reasonCode`, `reviewerNoteEncrypted`, `elapsedMs`, `prevEventHash`, `eventHash`) in local SQLite to provide verifiable review event records without overclaiming external regulatory timestamps.
- **Report & Encrypted Bundle Generation (`src/main/clinarc/export/`)**:
  - Build `.xlsx` QA Review Report with `styled-exceljs` (`0.21.6` already installed) and `.docx` QA Review Report via OOXML builder (`jszip`), using `@aipoch/safe-file-publisher-native` and explicit realpath disjointness checks against all staged input roots.
  - Encrypt the Evidence Bundle archive (`AES-256-GCM` via Node `node:crypto`, key wrapped in local OS credential store or user-supplied export passphrase; zero cloud key escrow).

## 2. Localization & Accessibility

- Register verbatim English keys in all 8 catalogs (`de, es, fr, ja, ko, ru, zh-Hans, zh-Hant`), translating `zh-Hans` and `zh-Hant` independently per `AGENTS.md`. Guard `TooltipTrigger` `onFocus` with `:focus-visible` per `AGENTS.md`.
