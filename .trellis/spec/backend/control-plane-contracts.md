# Control-plane administration, seat renewal and publication

## 1. Scope and trigger
Owner paths: `cloud-control-plane/src/`, `cloud-control-plane/migrations/`, `cloud-control-plane/dashboard/`, and the license consumer in `src/main/clinarc/license/`. This is an internal operations capability; the authenticated HTTP API is its automation boundary. Desktop license renewal stays behind its existing IPC handler. It is not exposed as a research CLI/MCP capability.

## 2. Signatures
| Route | Input | Success |
| --- | --- | --- |
| GET /v1/admin/overview | Bearer authentication | Current subscriptions, codes, masked seats, rule manifests, recent audit |
| POST /v1/admin/leases/issue | subscriptionId, optional offlineGraceHours | Signed lease and public key |
| POST /v1/admin/activations/create | subscriptionId, optional maxSeats/ttlDays | One-time full activation code |
| POST /v1/admin/activations/revoke | codePrefix | ok and normalized prefix |
| POST /v1/admin/seats/release | seatId | ok, subscriptionId, capacityRestored |
| POST /v1/admin/rules/sign | version, optional channel/rulePackJson | manifest and ruleCount |
| POST /v1/admin/ledger/upsert | Strict ledger fields | ok and sourceId |
| POST /v1/licenses/refresh | subscriptionId, seatId, deviceFingerprintSha256 | Signed current-subscription lease and public key |

Additive migrations `0004_admin_audit_events.sql` and `0005_seat_accounting_and_rule_objects.sql` add audit history, exact issuing-code ownership, guarded seat-counter triggers and stored R2 object keys. Do not rewrite released migrations.

## 3. Contracts
- Authenticate admin requests before parsing bodies or resolving private signing material. Local no-auth preview is restricted to loopback with explicit opt-in and no configured admin token.
- Use bounded JSON reads: 32 KiB for ordinary admin/refresh requests; 512 KiB for rule publication. Reject unknown input keys.
- Grace hours: integer 1–168; seats: integer 1–500; validity days: integer 1–365. Omitted values use documented defaults (72, 5, 30); invalid values are rejected rather than clamped.
- Full activation codes are returned once. Overview and audit contain only prefixes; fingerprints are masked. Do not persist admin bearer tokens in the dashboard.
- A newly redeemed seat records its exact issuing-code hash. Claims/releases adjust that code atomically. An old seat without a provable issuing-code link may be removed but returns `capacityRestored: false`; never decrement the newest or arbitrary code.
- Revoking a code blocks future redemption, not existing seats. Releasing a seat prevents bound renewal. Previously signed offline leases retain their original expiry/grace.
- Refresh requires the stored seat, subscription and per-install device fingerprint. Legacy caches without a seat ID or seed require reactivation to renew. Never generate a new seed merely to renew an old binding; never replace the cache with another subscription's signed lease.
- D1 mutations and their audit rows use one `batch()` transaction. A conditional no-op must not create a false audit success. Existing-device redemption must verify that its update actually retained the binding when release races it.
- Published versions are immutable. Validate complete default/custom rule definitions before signing; a metadata-only object is not a rule pack. Canary-only state must not silently become stable.
- Each publication attempt owns a unique R2 object key containing its version/hash and attempt identity. Publish the exact key only after object upload. On rejection, remove only that attempt's provably unreferenced object. If commit outcome/ownership cannot be established, preserve it for explicit reconciliation; never delete a possible winner.
- Worker secrets and bindings retain their existing names: `CONTROL_PLANE_ADMIN_TOKEN`, `ED25519_PRIVATE_KEY_PEM`, `REQUIRE_PINNED_ED25519`, `CONTROL_PLANE_DB`, `RULE_PACK_BUCKET`. No deployment is performed by the local tests.

## 4. Validation and error matrix
| Condition | Result |
| --- | --- |
| Missing/invalid admin bearer | 401 UNAUTHORIZED_ADMIN |
| Invalid JSON/non-object | 400 INVALID_JSON / INVALID_PAYLOAD |
| Oversize body | 413 PAYLOAD_TOO_LARGE |
| Invalid limits | 400 INVALID_OFFLINE_GRACE_HOURS / INVALID_ACTIVATION_LIMITS |
| Missing code/seat | 404 ACTIVATION_CODE_NOT_FOUND / SEAT_NOT_FOUND |
| Ambiguous code prefix | 409 AMBIGUOUS_ACTIVATION_CODE_PREFIX, no revocation |
| Duplicate rule version | 409 RULE_PACK_VERSION_EXISTS |
| Missing R2 for persisted publication | 503 RULE_PACK_STORAGE_NOT_CONFIGURED |
| Storage failure | 503 CONTROL_PLANE_UNAVAILABLE, no raw exception details |
| Missing legacy refresh binding | 400 SEAT_BINDING_REQUIRED |
| Released/mismatched refresh binding | 403 SEAT_NOT_ACTIVE |
| Desktop binding refusal | Reactivation error through existing IPC, original cached lease retained |

A network timeout is an unknown outcome, not proof that a write failed. The dashboard prevents duplicate in-flight submissions and asks for state refresh before retrying; it does not automatically replay mutations.

## 5. Good, base and bad cases
- Good: activate under code A, issue newer code B, release A's seat; A recovers capacity and B is unchanged.
- Base: redeem the same device twice; there is one binding and one claimed seat. Revoke the original code; the bound device can still renew until its seat is explicitly released.
- Bad: send only a subscription ID to refresh, or publish a rules-empty JSON object; both fail before issuing usable new state.
- Legacy: remove an unattributable seat without guessing its originating code; report unchanged capacity.
- Failure: reject an audit insert; the associated D1 mutation rolls back. Concurrent same-version publications retain exactly the winning manifest/object.

## 6. Required tests and assertions
- `cloud-control-plane/test/admin-operations.node.test.ts`: authorization, malformed/bounded payloads, original-code accounting, same-device and different-device concurrency, release interleaving, atomic audit rollback, legacy migrations/reopen, immutable publication and cleanup.
- `cloud-control-plane/test/d1-r2-and-activation.node.test.ts`: real SQLite-backed D1/R2 adapter and pinned signing across Worker recreation.
- `cloud-control-plane/test/kumo-dashboard.node.test.ts`: actual/eligible/empty subscriptions, numeric validation, safe network/JSON errors, masked seats/audit, Kumo SSR.
- `src/main/clinarc/license/__tests__/desktop-license-and-rule-updater.node.test.ts`: real desktop activation/bound refresh/release refusal, unchanged offline deadline, legacy seed/binding cases, wrong-subscription signature and real rule hot-update.
- `src/main/clinarc/__tests__/batch-b-worker-client-registry-slm.node.test.ts`: Worker/client consumer contract.

## 7. Wrong and correct
Wrong: delete a seat, then decrement the last activation code for that subscription.
Correct: keep the exact issuing-code link and adjust capacity with the same atomic database operation; preserve ambiguous historical counts.

Wrong: save a manifest before R2 upload, overwrite the same version, or remove a content-addressed key shared by another publisher.
Correct: upload a uniquely owned attempt object, commit immutable metadata plus audit, and clean only an object proven not to be referenced.

Wrong: catch explicit seat rejection as an ordinary successful offline refresh or extend the cached deadline on failure.
Correct: surface the reactivation requirement while retaining only the already signed offline validity.

## Platform references
- [D1 batch transaction semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
- [D1 retries, uncertain outcomes and trigger-backed idempotency](https://developers.cloudflare.com/d1/best-practices/retry-queries/)
- [R2 object methods](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
