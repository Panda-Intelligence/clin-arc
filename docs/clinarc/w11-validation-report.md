# W11 control-plane completion and validation

Date: 2026-12-04 (Asia/Shanghai). Task identifier retains its original `12-03` creation date.

执行与续接复核：Codex。2026-12-04 的续接复核补齐了真实浏览器操作、主题及窄屏检查。

## Scope and disposition

This increment completes the local W11 admin/dashboard work on `clinarc/w11-kumo-admin-dashboard-complete`, based on `63dc0e4c4`, for integration into local `clinarc-main`. It includes the previously uncommitted audit/storage/validator work inspected at the start of the session.

The implementation and the bounded ClinArc regression suite pass the checks below. This report is evidence for local integration, not a claim that the inherited upstream repository's complete CI, packaged desktop application, or deployed Cloudflare service has passed release qualification. GitHub's remote `main` was inspected; no push, PR, or deployment was performed.

## Resulting behavior

### Administrator workflow

- The Kumo dashboard lists actual subscriptions, activated workstations with masked device fingerprints, and recent administrator audit events.
- Activation-code minting uses an eligible active/trialing subscription. Empty and ineligible states do not substitute a fabricated subscription or version. Integer limits are validated without silently truncating input.
- Revoke and seat-release operations have confirmation, pending-state locks, and recoverable failure handling. Successful mint results remain available if a subsequent overview refresh fails.
- The admin client handles HTTP, malformed JSON, network, and timeout failures. Editing connection credentials requires a new Connect action; stale responses cannot overwrite the newer connection state.
- Lease JSON can be copied as the actual signed envelope. Publication uses the complete canonical eight-rule bundle and verifies the server's reported rule count.
- English-only labels follow the existing isolated Kumo dashboard convention; desktop renderer localization catalogs were not changed.

### Seat accounting and renewal

New seats retain the exact activation-code association that issued them. SQLite/D1 triggers enforce capacity and adjust the original code's counter transactionally. Releasing an unassociated legacy seat removes the binding but reports `capacityRestored: false`; it does not guess which code to credit.

Regression cases cover same-device concurrency, different devices competing for the last seat, and a release interleaving with reactivation of a one-seat code. Reactivation rechecks the authoritative database result instead of issuing a lease for a deleted seat or rejecting against a stale full-capacity snapshot.

`POST /v1/licenses/refresh` now requires all three fields:

```json
{
  "subscriptionId": "subscription-id",
  "seatId": "seat-id",
  "deviceFingerprintSha256": "sha256-of-existing-installation-seed"
}
```

A missing binding returns `400 SEAT_BINDING_REQUIRED`; an inactive, released, or mismatched binding returns `403 SEAT_NOT_ACTIVE`. The desktop updater sends its stored seat identifier and existing per-installation fingerprint, checks the returned subscription, and surfaces explicit binding refusals instead of treating them as ordinary offline fallback.

Revoking an activation code prevents further activation with that code. Releasing a seat prevents its future renewal. Already issued signed offline leases retain their fixed expiry and grace period; these operations do not retroactively invalidate an offline signature.

### Persistence, publication, and audit

- Admin mutation and its audit event share one D1 batch transaction. The local SQLite adapter implements rollback and a migration ledger, including reopen coverage.
- Requests are authenticated before administrator payload processing. JSON size limits, strict field validation, bounded integers, and sanitized public errors are covered by regression tests.
- Canonical publication imports `resources/clinarc-rules/core-consistency-v1.json` rather than maintaining a second approximate bundle. Exact rule parity is tested.
- The validator checks full rule shape, duplicate IDs, version consistency, category/comparator compatibility, and unexpected fields.
- Published rule-pack versions are immutable. Each upload attempt owns a distinct R2 object key; D1 stores the exact committed key.
- A failed publish cleans up only its own provably unreferenced object. When commit ownership or deletion cannot be confirmed, the object is retained for reconciliation rather than risking deletion of a committed pack.
- Stable selection excludes canary releases. Bootstrap cannot overwrite a published canary, and concurrent bootstrap rereads the authoritative stable publication.
- Overview and audit data exclude full activation codes, bearer tokens, and full device fingerprints.

The platform assumptions behind the D1/R2 design are documented in the [control-plane contract spec](../../.trellis/spec/backend/control-plane-contracts.md), with links to official Cloudflare references.

## Verification evidence

Final regression and type checks were run after the final seat-capacity race fix. During the 2026-12-04 continuation, the merged code at `75e81e89d` was rechecked with `npm run clinarc:test`, control-plane TypeScript, and a fresh dashboard production build. All passed; this continuation changes validation records only.

| Check | Result | Scope / evidence |
| --- | --- | --- |
| `npm run clinarc:test` | PASS — 62/62, no failures or skips | ClinArc-specific Node regression suite, including changed Worker, D1/R2, dashboard/client, desktop consumer, and existing ClinArc flows |
| `npm --prefix cloud-control-plane run typecheck` | PASS | Control-plane and dashboard TypeScript |
| Isolated strict desktop updater typecheck | PASS | Command reproduced below |
| `npm --prefix cloud-control-plane run build` | PASS | Vite production dashboard assets |
| `npm run clinarc:audit-offline` | PASS | `zeroNetworkEgressVerified: true`, 10 exported artifacts, 8 verified rules |
| Real local HTTP smoke | PASS — 12 checks | Separate preview process, generated signing key, bearer auth, synthetic SQLite D1/R2 fixtures |
| Interactive Chromium smoke | PASS | Actual dashboard forms, successful mutations, duplicate-publication error, network recovery, audit, themes, keyboard focus and narrow viewport; details below |
| `git diff --check` | PASS | Whitespace validation |
| Independent final review | APPROVED for bounded W11 scope | Backend races, accounting, audit atomicity, rule-object ownership, bootstrap, and impact coverage reviewed; desktop changes separately reviewed by the parent agent |

Strict desktop command:

```sh
node cloud-control-plane/node_modules/typescript/bin/tsc --noEmit --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --strict --skipLibCheck --types node --typeRoots cloud-control-plane/node_modules/@types src/main/clinarc/license/desktop-license-and-rule-updater.ts
```

### Real HTTP smoke coverage

The smoke harness started a separate `node scripts/dev-preview.mjs` child on an ephemeral loopback port, called it with Python `http.client`, and stopped it afterward. It checked:

1. Boot with SQLite D1, R2 adapter, and a pinned generated Ed25519 key.
2. Dashboard HTML and built JavaScript/CSS assets served successfully.
3. Admin request without a bearer token rejected with 401.
4. Authenticated activation-code creation returned 201.
5. Device activation created a seat and returned 200.
6. Bound renewal returned 200; subscription-only renewal returned 400.
7. Seat release restored the original capacity; renewal of that seat then returned `403 SEAT_NOT_ACTIVE`.
8. Code revocation blocked further activation with 403.
9. Complete eight-rule canary publication and rule download with a matching content hash.
10. Duplicate version publication rejected with 409.
11. Malformed JSON rejected with 400.
12. Audit history contained the successful operations and omitted the full code, token, and fingerprint.

The initial combined verification process completed the five code/test gates successfully but its first HTTP harness failed during startup. The harness was then changed to direct loopback `http.client` and the HTTP smoke was rerun successfully in a fresh process. This was a harness correction; no product source was changed for the retry.

The offline audit exercises the Node coordinator flow with socket/HTTP/DNS/fetch interception. It is not an operating-system packet capture or proof of the entire Electron renderer's network behavior.

### Interactive browser continuation

日期：2026-12-04；执行者：Codex。The Chrome DevTools connector became available during continuation. Checks used the built dashboard at `http://127.0.0.1:8788` and its synthetic local D1/R2 preview state:

1. Selected an actual active subscription from the activation dialog; the selector offered only active/trialing subscriptions. Minted a code and observed the refreshed subscription row.
2. Confirmed revocation through the UI; the row became `revoked` and its revoke button was disabled.
3. Released the seeded workstation through its confirmation dialog. The seat list reached its explicit empty state and the original code's usage changed from `1 / 10` to `0 / 10`.
4. Selected the active subscription in the lease dialog and signed a 72-hour lease; the success notification and audit row identified that subscription.
5. Attempted to publish existing version `1.1.0`. HTTP 409 produced an actionable in-dialog message and retained the entered version. Corrected the version and published `1.3.0-rc.1` to canary; the UI reported eight rules. A browser fetch of the download returned HTTP 200, the matching version, eight rules and eight unique rule IDs.
6. Confirmed the audit table contained mint, revoke, release, lease and publication operations.
7. Emulated an offline network and clicked Refresh. The stale-snapshot warning appeared and mutation buttons were disabled. Restored networking and refreshed; the warning cleared and mutation buttons re-enabled.
8. Inspected light/dark screenshots and the 390 × 844 mobile viewport. Document and body width stayed at 390 pixels; wide navigation/tables used their own scroll containers. The telemetry table showed four rows and the corpus ledger six rows.
9. Closed the lease dialog with Escape, verified focus returned to its trigger, then pressed Tab and verified visible focus on Overview.

The connector's fill operation appended to existing input values, so the corrected rule-version input was set with the native input value setter and bubbling input/change events before clicking the real submit button. This was an automation workaround; no product source was patched. Expected HTTP 409 and offline-network console errors were observed during the negative cases; no unrelated runtime error was found. Screenshots were inspected inline because the connector did not permit writing to the host repository path.

After verification, the local preview was restarted to remove temporary browser-test mutations and restore the synthetic demonstration state. This was a local browser smoke check, not the packaged Electron or full browser E2E suite.

### Focused test impact

- `cloud-control-plane/test/admin-operations.node.test.ts`: strict admin inputs, authorization, exact-code seat accounting, concurrency/interleaving, rollback/audit coupling, immutable rule publication and R2 ownership, stable/canary bootstrap, refresh binding.
- `cloud-control-plane/test/d1-r2-and-activation.node.test.ts`: existing persistence/activation behavior with bound renewal.
- `cloud-control-plane/test/kumo-dashboard.node.test.ts`: dashboard rendering and admin API client/error contracts.
- `src/main/clinarc/license/__tests__/desktop-license-and-rule-updater.node.test.ts`: persisted binding, refresh refusal, legacy reactivation, cache deadlines, and consumer behavior.
- `src/main/clinarc/__tests__/batch-b-worker-client-registry-slm.node.test.ts`: updated Worker consumer contract.

## Environment-blocked or deferred checks

- Root `npm run lint` was attempted and exited 127 because `eslint` was not installed. Root `node_modules` is absent; control-plane dependencies are installed.
- The root Vitest runner was unavailable, so the inherited renderer i18n guard and full upstream Vitest suite were not run. The two scoped TypeScript checks above do not replace a complete upstream typecheck.
- Existing ClinArc paths are not registered in the inherited module-impact registry. The task did not modify protected CI policy; explicit scoped tests were selected and run. Registration and the full CI gates remain follow-up work before release.
- Cloudflare D1/R2/Workers deployment was not exercised against a live account. Production bindings, signing keys, migration application, runtime compatibility, and failure behavior still need deployment-environment verification.
- A complete packaged Electron build and clinical SME acceptance were not part of this increment.

## Upgrade and operational notes

1. Apply control-plane migrations `0004_admin_audit_events.sql` and `0005_seat_accounting_and_rule_objects.sql` in order before running the new Worker against an existing database.
2. Coordinate desktop and Worker rollout: the refresh payload change is intentionally incompatible with subscription-only callers. Existing client caches without the required seat binding or installation seed must reactivate before they can renew.
3. Existing signed leases retain their original validity and offline grace; do not present code revocation or seat release as immediate offline revocation.
4. Observe publication failures and reconcile retained, unreferenced R2 objects when ownership could not be proven during cleanup.
5. Complete the deferred CI, packaged-desktop/full browser E2E, and live Cloudflare gates before treating this local result as a release candidate.

## Local preview

The review preview is running on Isaac's Mac at [http://127.0.0.1:8788](http://127.0.0.1:8788). It uses synthetic local fixtures and a generated preview signing key, binds only to loopback, and intentionally runs the existing preview mode without an admin token. It is not a deployed admin service.

The root HTML and `/v1/admin/overview` were both checked over HTTP and returned 200 after the final source checks.
