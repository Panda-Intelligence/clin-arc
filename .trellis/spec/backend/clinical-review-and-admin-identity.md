# ClinArc clinical evidence and administrator identity contracts

## Scope

ClinArc local review, draft export and report provenance; the control-plane administrator identity and billing boundary. The desktop review workflow remains local IPC, with no new research CLI/MCP capability. Authenticated administrator HTTP APIs are the operations automation interface.

## Shared development environment

The domain `clinarc.io` is hosted at Hostinger. The current staging deployment uses the existing DNS hosting, with `app.clinarc.io` as the assigned application origin.

Preserve the operator’s foreground application and keyboard focus throughout desktop verification on the shared Mac. Run installed-app acceptance on isolated CI runners. Local verification can use command-line builds, unit tests, static analysis and log inspection. A future local UI harness must establish background operation before window creation and retain it through shutdown. The current Playwright packaged-app launcher creates its window before returning control, so hiding a window after launch is insufficient for this constraint.

## Clinical review invariants

- A definite threshold conflict requires clean parsing, comparable units, and explicitly identical inclusion scope. Conjoin only standalone criteria in that scope. Different cohorts, versions, sections or unstructured population qualifiers require human verification.
- Normal lower/upper bounds form an interval. Empty intersections, strict endpoints and equivalent age month/year units have explicit regressions.
- SoA export uses recognized source-backed schedule cells. Negative marks such as No/N/A/Not scheduled are excluded, Optional stays optional, and unknown marks produce UNRECOGNIZED_SCHEDULE_CELL and degraded parsing.
- Missing, empty or degraded SoA blocks EDC export. Unknown timepoints, windows, repeating status and CRF fields remain unset; no fallback Screening visit, Day 1/-14, invented question, or false P1 quote is permitted.
- Preserve raw time expressions and anchors. Do not reinterpret a one-sided window as a symmetric tolerance by taking absolute values.
- Current vendor outputs remain experimental drafts. Caller-supplied receipts cannot grant Tier 3 or production readiness. Digests must match actual exported bytes.

## Provenance and reports

- Imported revision identity uses the original file SHA-256. For file ingestion, IR, preview, input manifest and every evidence anchor must use the same raw-byte digest, including binary and BOM-containing files.
- Direct structured parser fixtures may hash their own structured input; the file boundary owns actual file identity.
- DOCX/XLSX retain finding summary, remediation, rule version/hash, source quotes and locators, imported revision/hash, disposition and reviewer/time. Missing historical evidence is explicit, never invented.
- The review owner is authoritative for reviewer metadata when a historical workbench projection is incomplete.
- XLSX source text remains text, including formula-looking strings.
- Synthetic evaluator examples are not SME clinical validation. Generated demo metrics cannot authorize paid-pilot readiness.

## Administrator identity

- Google/Microsoft use server-side authorization code flow with PKCE, fixed provider endpoints, validated signature/issuer/audience/expiry/nonce, and an atomically consumed one-time D1 state.
- Stable Google sub or Microsoft tenant/object ID must match the configured allowlist. Display name and email do not grant authority.
- Microsoft issuer is pinned to a configured tenant, or explicit consumers. Common/organizations do not silently widen the boundary.
- Sessions use opaque Secure/HttpOnly/SameSite cookies, hashed storage, bounded expiry and server-side logout revocation. Recheck the current allowlist/provider configuration on requests.
- Cookie-authenticated mutations require Origin and CSRF validation. Service bearer authorization remains available for automation.
- Dashboard private state clears on expiry, authorization loss (including non-JSON 401), or confirmed logout. Do not let an unreadable response bypass the authorization-loss path.
- Provider tokens are not persisted. Administrator identity/session records are operational data and must be reflected in the configuration and privacy documentation.
- Real provider consent requires registered applications, configured secrets and a matching deployed HTTPS callback. Signed fixtures prove code behavior, not live deployment.

## Stripe and storage

- Missing/blank webhook secret fails closed. Verify the bounded raw body before parsing.
- Consume standard data.object subscription created/updated/deleted/paused/resumed events. Checkout/invoice events do not authorize entitlements by themselves.
- Only complete item-period lists can determine the earliest expiry. Truncated/unknown completeness is rejected.
- Deduplication and subscription mutation commit atomically. Injected subscription failures must roll back the event marker so retry can recover.
- Older events cannot overwrite newer state. Same-second collisions prefer canceled, then past_due, then active/trialing; equal-rank collisions use the shorter horizon.
- Additive migrations preserve deployed history. Auth state/session and billing ordering use migrations 0006 and 0007.

## Required evidence

- ClinArc Node suites through the existing real Node bridge; real file/parser/EDC/report regressions, including legacy restore.
- Cloud OIDC/Stripe tests with real signed provider fixtures and SQLite-backed D1 transactions; dashboard DOM tests; cloud strict typecheck/build.
- Installed rule resources resolve from app/resources paths, independent of process cwd.
- Existing full-validation policy stays in force. Do not replace full root checks with passing focused test counts.
- Full installed-desktop process/network verification and real Cloudflare/provider acceptance remain separately recorded environment gates.

## Owner references

- cloud-control-plane/README.md
- docs/testing.md
- .trellis/tasks/12-04-clinarc-functional-admin-oauth/


## Scenario: Admin preview HTTP origin normalization

### 1. Scope / Trigger

The Node HTTP preview adapter constructs Worker Request URLs for the existing Admin OIDC endpoints. A legal configured root trailing slash must not turn /v1/auth/session into //v1/auth/session and route it to SPA HTML.

### 2. Signatures

- Existing environment: ADMIN_PUBLIC_ORIGIN and ALLOW_LOCAL_PREVIEW_NO_AUTH.
- Existing routes: GET /v1/auth/session, GET /v1/auth/login/:provider, GET /v1/auth/callback/:provider, POST /v1/auth/logout.
- Preview invocation remains node scripts/dev-preview.mjs; PORT=0 logs the actual bound loopback port.

### 3. Contracts

Normalize only the transport Request origin with new URL(configuredOrigin).origin. Pass the original ADMIN_PUBLIC_ORIGIN unchanged to the Worker. The OIDC publicOrigin validator remains authoritative: normalization must not grant authority to a path-, query-, fragment-, credential-bearing or HTTP setting. Forwarded host/protocol headers do not choose the configured callback origin.

Login start sets the host-only state cookie with a 600-second lifetime. Another start replaces it. Callbacks leave the shared state cookie untouched, including when an older request was already exchanging its code as a new login began. D1 atomically consumes the transaction. A successful callback sets the administrator session cookie. Failed callbacks emit no Set-Cookie header.

### 4. Validation & Error Matrix

| Configuration / operation | Expected result |
| --- | --- |
| Valid HTTPS origin, with or without root trailing slash | Session endpoint returns JSON; configured providers can start login |
| Parseable invalid origin with non-root path/query/fragment/credentials/HTTP | Session JSON shows no enabled providers; login returns 503 OAUTH_NOT_CONFIGURED without Location or cookies; private overview remains 401 |
| Missing origin and explicit ALLOW_LOCAL_PREVIEW_NO_AUTH=0 | No authenticated preview bypass |
| Successful signed fixture callback | HTTP 303 to canonical origin with the administrator session cookie only |

### 5. Good / Base / Bad Cases

- Good: https://admin.preview.test/ constructs https://admin.preview.test/v1/auth/session while the original configuration still reaches the validator.
- Base: the bare HTTPS origin retains existing behavior.
- Bad: replacing the Worker environment value with its normalized origin would silently authorize an invalid /admin or credential-bearing configuration.

### 6. Required Tests

cloud-control-plane/test/dev-preview.node.test.ts starts the real preview entrypoint in an exact owned temporary directory with copied migrations, in-memory D1, PORT=0 and a separate child process. Tests exercise actual HTTP JSON, redirects, canonical callbacks, single-use transaction replay, the session cookie, overview and CSRF logout. The child fixture supplies real RSA-signed synthetic Google/Microsoft responses and refuses every unexpected external fetch. Register script-to-native-suite and native-suite-to-Vitest-bridge loading edges.

### 7. Wrong vs Correct

Wrong: concatenate the raw configured value with req.url, or replace the authoritative environment value with the canonical transport origin.

Correct: derive a separate requestOrigin for Request construction, pass the original environment value into the Worker, and retain its strict configuration checks. Signed fixture transport validation remains distinct from real provider consent and deployed Cloudflare evidence.
