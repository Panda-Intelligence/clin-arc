# W8: Desktop Seat Activation, Persistent 72h Ed25519 Offline Lease Cache & Signed Rule-Pack Hot-Update UI

## Scope (`mvp-7`)
- **Desktop License & Rule Updater (`src/main/clinarc/license/desktop-license-and-rule-updater.ts`)**:
  - Anonymous zero-PII installation seed (`device-seed.bin`) hashed to `deviceFingerprintSha256`.
  - Default-offline `ClinArcNetworkEgressGuard` allowlisting only HTTPS control-plane origins (and loopback during local preview).
  - Durable `license-state.json` (`0o600`) storing Ed25519-signed 72h offline lease, re-verified on every cold start and runtime status check.
  - Automatic `OFFLINE_GRACE` fallback during network disconnection, and fail-closed `EXPIRED_READ_ONLY` degradation past 72h (preserving read-only session browsing & encrypted bundle verification while gating new pre-checks).
  - Ed25519 + SHA-256 verified rule-pack download and zero-restart hot-swap (`core-consistency-${version}.json`) with fail-safe fallback to bundled rules if tampered on disk.
- **IPC, Preload, Workbench UI & 8-Locale i18n**:
  - Added `getLicenseStatus`, `activateSeat`, `refreshLicenseLease`, and `syncRulePackUpdate` channels across `ipc-contract.ts`, `ipc-handlers.ts`, `preload/index.ts`, `ClinArcReviewWorkbench.tsx`, and all 8 locale JSON files.
