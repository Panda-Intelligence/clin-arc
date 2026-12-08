# ClinArc — Agent Notes

ClinArc is a standalone Electron app: a local consistency pre-check for clinical Protocol, Schedule
of Activities and ICF documents. It no longer contains the Open-Science research workbench it was
forked from; do not reintroduce upstream modules.

## Layout

| Path                              | Contents                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `src/main/index.ts`               | App entry: window, renderer network lockdown, IPC wiring, license maintenance      |
| `src/main/clinarc/`               | Parser, rule engine, review session and event chain, exports, licensing, EDC draft |
| `src/main/*.ts`                   | Host modules: build config, settings store, device state key, usage counters       |
| `src/preload/index.ts`            | The only bridge to the renderer (`window.clinarc`)                                 |
| `src/shared/clinarc/`             | IPC contract, Fact IR, rule DSL, zod contracts                                     |
| `src/renderer/src/pages/clinarc/` | Workbench UI                                                                       |
| `resources/clinarc-rules/`        | Bundled rule pack                                                                  |
| `cloud-control-plane/`            | Licensing / rule-pack Worker and admin dashboard (separate package)                |
| `training/clinarc-slm/`           | Frozen SLM research pipeline; see its `FROZEN` marker                              |

## Rules

- **Checks:** run `npm run check` (typecheck, lint, node and Vitest suites) after any change.
  Packaging changes also need `npm run pack:dir`.
- **IPC:** every channel is declared in `src/shared/clinarc/ipc-contract.ts`
  (`CLINARC_IPC_CHANNELS` and `ClinArcBridgeApi`), exposed in `src/preload/index.ts`, and
  registered in `registerClinArcIpcHandlers`. Main-process errors that the user can act on start
  with an upper-case code (`OUTPUT_DIR_REQUIRED: ...`); map new codes in
  `src/renderer/src/lib/errors.ts`.
- **Strings:** every user-visible renderer string goes through `t()`. The key is the English text.
  Add translations to all eight catalogs in `src/shared/i18n/locales/` (de, es, fr, ja, ko, ru,
  zh-Hans, zh-Hant), with every plural category the locale needs for `{{count}}` keys.
  zh-Hant is translated independently, not converted from zh-Hans. The guard in
  `src/renderer/src/i18n/catalogs.test.ts` fails on missing, orphan or placeholder-mismatched
  entries.
- **Errors in the UI:** use `src/renderer/src/components/error-notice.tsx`; callers pass
  translated copy.
- **Network:** the renderer may load only bundled files. The main process may contact only the
  licensing control plane, through `ClinArcNetworkEgressGuard`. Never send document text, quotes,
  file names or paths off the device.
- **Review record integrity:** decision fields that matter for audit (action, reason code,
  rationale, review time) must stay covered by the event hash chain
  (`review-session-and-export.ts`). Keep old (v1) events verifiable.
- **Claims:** do not describe ClinArc as Part 11 certified, a medical device, or as generating
  CSRs. `validateClinArcCopyCompliance` and the offline audit check this.
- **SLM:** training and GPU provisioning are frozen (`training/clinarc-slm/FROZEN`). The product
  keeps the model disabled until the real blind evaluation meets the trigger in
  `docs/clinarc/eval-protocol.md` §3.

## Commits

Conventional Commits with a scope; see [CONTRIBUTING.md](CONTRIBUTING.md#commit-messages).

<!-- TRELLIS:START -->

# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:

- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->
