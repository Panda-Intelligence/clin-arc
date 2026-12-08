# P1 complete all ClinArc MVP features

## Goal

Every Check-Track MVP feature works end to end (UI → IPC → main → outputs) in the standalone app, with tests.

## Gap audit (2026-12-08) and resolution

| # | Gap | Resolution | Evidence |
| --- | --- | --- | --- |
| 1 | Reviewer time not recorded | Renderer measures active time per finding (pauses when hidden or unfocused, stops after 3 min idle). Stored per decision in the hash-chained event and summed per finding and session in all reports. | `lib/review-timer.ts`, `review-session-and-export.ts`, `mvp-completion.node.test.ts` |
| 2 | Unlicensed use not blocked; server-sent signing key trusted | Build-time licensing config. Licensed builds enforce seats, lock the origin and verify only against the pinned key. Evaluation builds say so in the UI and disable activation and updates. Decisions are blocked while read-only. | `build-config.ts`, `desktop-license-and-rule-updater.ts`, tests |
| 3 | Corrupt file aborted the whole run; unknown types parsed as text | Corrupt file → PARSE_FAILED bundle with diagnostic and real SHA-256. Unsupported types are rejected before running. | `ingestClinicalFileSafely`, tests |
| 4 | Rules skipped silently when a document was missing | Per-rule coverage (Checked / Partly / Not checked, missing documents, parse-limited) in the snapshot, UI tab and every report. | `rules/rule-coverage.ts` |
| 5 | Bundle without a passphrase was unopenable; verify limited to the current session | The bundle is written only with a passphrase. Reports carry a manifest (app version, rule pack). Verify works on any picked bundle file. | `ipc-handlers.ts`, `ExportDialog.tsx` |
| 6 | Session state held document text in plaintext | AES-256-GCM state file. The key is protected by the OS store via safeStorage; legacy plaintext state is removed on save. | `session-state-crypto.ts`, `state-key.ts` |
| 7 | No reviewer identity / defaults | Settings: reviewer name (required on first run), default output folder, language, usage-counter opt-out. | `settings-store.ts`, `SettingsDialog.tsx` |
| 8 | Free-text-only reasons; rationale outside the hash | Structured reason codes per action (required for dismiss and defer). v2 events hash the reason code, rationale digest and time. Edited rationale is detected on resume. v1 events still verify. | `CLINARC_REVIEW_REASON_CODES`, `verifyFindingsMatchEvents` |
| 9 | EDC study ID hard-coded | Study identifier input; written files are listed with "Show in folder". `fields: []` is deliberate (a SoA does not define CRF fields). | `ExportDialog.tsx` |
| 10 | Lease / rule pack only refreshed by hand | Background renewal and rule-pack check 15 s after start and every 6 h (licensed builds with a seat). | `src/main/index.ts` |
| 11 | Minimal cloud events never sent | Content-free rule counters validated against the strict schema, batched, sent only in licensed builds, opt-out in Settings. | `usage-counters.ts` |
| 12 | UI hygiene | ErrorNotice with translated error codes, filters (result, decision, rule, document), full session list with delete, blocked empty output folder, auto-advance to the next pending finding. | `pages/clinarc/*` |
| 13 | Source view shows extracted text, not page images | **Open.** The pane shows extracted text and tables with quote and cell highlighting, page numbers and SHA-256. Rendering real PDF pages with bbox overlays needs pdf.js and a worker under the CSP. Planned as a follow-up. | — |
| 14 | SLM panel exposed while frozen | Removed from the UI; the backend stays disabled by default. | — |
| 15 | No update feed | **Open.** Needs a hosting decision and signing (P3, with W12C). | — |
| 16 | Parse issues not shown | Diagnostics shown per document in the source pane and in all reports; the parse-gate anchor uses the real document hash. | `SourcePane.tsx` |

## Acceptance

- [x] `npm run check`: both typechecks, eslint clean, 167 node tests and 31 Vitest tests (including the 8-locale guard) pass.
- [x] `npm run clinarc:audit-offline` and `clinarc:blind-eval -- --demo` pass.
- [x] `electron-builder --dir --mac` produces `ClinArc.app`; the asar holds only `out/` and `package.json`.
- [ ] Manual check of the running app (`npm run dev`) on a real display. The agent environment cannot open GUI windows.
- [ ] Items 13 and 15.
