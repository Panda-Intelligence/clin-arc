# ClinArc update configuration continuation

Date: 2026-12-04 (Asia/Shanghai)

## Scope and ownership

Root owns app-config URL configuration, the additive shared UpdateStatus field and renderer coordination. This work owns existing services under src/main/update and their focused tests. No new strategy replaces local installer inspection, installation recovery or the protected install gates. This is an internal configuration correction to existing update APIs; no new CLI/MCP capability is introduced.

## Read-only findings

- UpdateService.check previously fetched APP.update.manifestUrl unconditionally. Its fallback apply opened APP.update.downloadPage even when the configured value was only a .local placeholder.
- ElectronUpdaterStrategy queried the provider and fetched release-note manifests without an explicit source-configuration gate.
- The scheduler checked at startup and every six hours; background offers were checked every minute.
- The current source configuration has no published ClinArc update endpoint. Root is making those absent URLs explicit instead of exposing placeholder links.
- Existing downloaded installers, local inspection, recovery and installation safety gates remain owned by the current strategies.

## Intended behavior

- Every initial, restored and broadcast strategy status carries updatesConfigured from its immutable source configuration.
- An absent manifest makes remote discovery/download a no-op. It must not become a network error or claim that the current version is the latest.
- The scheduler does not create remote-check/background-download timers for explicit updatesConfigured=false.
- Manual fallback opens a download website only when one exists.
- Cached/ready local artifacts and recovery actions remain available; no signature, source, checksum, occupancy or runtime-stop checks are relaxed.
- The Mac Sparkle helper may reuse verified local artifacts; it must not fetch a new patch without a configured source.

## Validation plan

Focused behavior tests cover absence of network/browser/download effects; configured discovery; metadata propagation; absence of timers; and recovered installer apply/recheck behavior while remote updates are unconfigured. Existing download-integrity and installer-inspection tests remain selected consumers.

No tests, pretest, package builds or dependency installs have been run in this continuation. Root coordinates executable validation to avoid the parallel W12A toolchain work.

## Implemented in the root worktree

- service.ts: optional manifest/download-page configuration, initial and broadcast capability metadata, no remote check/download without a source, and guarded manual website fallback.
- electron-updater-strategy.ts: metadata on initial/restored/lifecycle status; no provider check, notes fetch or manual/background transfer without a source. Existing ready/recheck/recover/apply machinery remains intact.
- scheduler.ts: no startup/periodic/background scheduling for explicit updatesConfigured=false. Legacy snapshots without the optional flag retain scheduling behavior.
- mac-sparkle.ts: an immutable injectable manifest source for the existing helper. Verified prepared applications and signed cached patch bytes may still be reused; only a new network fetch requires a source.
- Existing configured-path tests now explicitly provide fixture manifest URLs instead of depending on the product's former placeholder configuration. Existing assertions remain intact.
- Added absent-source, late-provider-event, metadata-restamping, no-timer, configured-manual-website, no-source recovered-installer and no-source local-Sparkle-bundle scenarios.

## Static review

The TypeScript parser reported no syntax diagnostics for all 11 touched TypeScript files. Prettier matched 10 files initially; the remaining service.test.ts change was a single wrapped assertion and was formatted. git diff --check passed. No behavioral test, typecheck, pretest, build, package installation or real network request was run by this continuation.

## Root-coordinated checks to run

Run through the project npm test entrypoint after the root coordinates the shared source and renderer changes:

```sh
npm test -- src/main/update/service.test.ts src/main/update/electron-updater-strategy.test.ts src/main/update/scheduler.test.ts src/main/update/installer-reveal.test.ts src/main/update/update-integrity-regressions.test.ts src/main/update/electron-updater-provider-regressions.test.ts src/main/update/legacy-shell-recovery.integration.test.ts src/main/update/create-strategy.test.ts src/main/update/service.save-dialog.test.ts src/main/update/ipc.test.ts
```

The Mac Sparkle scenarios live in electron-updater-strategy.test.ts. These checks depend on the root's additive shared UpdateStatus field and nullable product URL configuration. They do not require adopting the W12A build/runtime fixes; the standard project pretest still depends on the local installed toolchain. Linux-specific provider cases retain their existing platform gates.

The root should also run node typechecking, the affected renderer checks, and regenerate/check module consumers after the complete shared/UI change. This continuation added no new src file, test file, module, runtime import or CLI/MCP capability.

## Consumer fixture follow-up

The root's first combined update-directory run reported 40 files, 620 passed, 6 failed and 25 skipped, with stable source hashes. All seven test files changed by the initial continuation passed. Four remaining failures were composition cases in create-strategy.test.ts that relied on the old implicit product manifest/download website; two were the previously recorded Linux background-feed fixtures still naming the upstream CDN.

Root authorized a further two test-only changes. create-strategy.test.ts now explicitly configures the fixture manifest and download website while preserving the logger/install-gate/handoff assertions. linux-background-download.test.ts uses the current APP.cdnBaseUrl for its allowed feed and retains nightly rejection, with additional foreign-origin and query-tail rejection checks. No production source changed during this follow-up.

Both follow-up files passed TypeScript syntax parsing, Prettier checking and git diff --check. Root owns the repeated 40-file behavior run; this agent has not executed it. The frozen scope is now 4 production files and 9 test files.
