# W5: Desktop Workbench Upgrade (Native Dialogs, Persistence, Passphrase Bundle & Anchor Preview)

- Native Electron `dialog.showOpenDialog` file/output-folder pickers + drag-and-drop path resolution (`webUtils.getPathForFile`).
- Durable `ClinArc_Session_State.json` + registry index with dual SHA-256 source-file & event-hash-chain verification on load.
- Passphrase-derived (`scrypt-n16384-r8-p1` + `AES-256-GCM`) evidence bundle encryption & standalone bundle chain verifier.
- Structured left-pane read-only document & SoA table preview with click-to-jump `cellRef` (`R1C2`) and paragraph highlighting.
