# ClinArc Admin

ClinArc Admin manages subscriptions, workstation seats, signed rule packs and operational audit records. Browser administrators sign in with Google or Microsoft. The existing bearer-token API remains available for internal automation; browser sign-in does not require pasting that token.

## Authentication and authorization

The Worker implements OpenID Connect authorization code flow with PKCE. It verifies the provider's RS256 signature and expected issuer, audience, expiry and nonce on the server. A valid provider account receives administrator access only when its stable identity matches `ADMIN_OIDC_ALLOWLIST`.

- Google authorization uses the immutable `sub` claim.
- Microsoft authorization uses the immutable tenant ID and object ID (`tid` and `oid`). Email, display name and `preferred_username` never grant access.
- Microsoft is pinned to one configured Entra tenant. Setting `MICROSOFT_OAUTH_TENANT_ID=consumers` explicitly enables personal Microsoft accounts instead; their tenant ID is `9188040d-6c67-4c5b-b112-36a304b66dad`. `common` and `organizations` are rejected. A deployment supports its configured account class, not arbitrary tenants.
- One-time login transactions expire after ten minutes and are consumed atomically in D1. Replayed or mismatched callbacks cannot create a session.
- Starting a login sets a host-only transaction cookie for ten minutes. A new login replaces it. D1 consumes the matching state once. A callback can finish while another tab starts signing in, so callbacks leave the transaction cookie alone. A successful callback sets the shared administrator session cookie.
- The browser receives an opaque `Secure`, `HttpOnly`, `SameSite=Lax`, host-only session cookie. D1 stores its SHA-256 hash, bounded administrator identity, CSRF token and expiry. Provider access, ID and refresh tokens are not persisted.
- Sessions expire after at most one hour, bounded by the ID token expiry. The allowlist and provider configuration are checked on every request. Logout revokes the server session; the dashboard clears on logout, expiry or a 401 response.
- Cookie-authenticated mutations require both the exact configured Origin and `X-ClinArc-CSRF`. Service-token requests retain their existing authentication contract.
- If another tab replaces the browser session, a specific `403 INVALID_CSRF` clears the old private view and reloads the current session. The dashboard shows the confirmed current account with fresh state; the administrator must retry the intended action explicitly. Logout uses the same recovery, and neither path automatically replays a mutation. Other 403 responses keep their original authorization or operation error. Requests and success notifications belong to the session that started them. Replies from a replaced or expired dashboard cannot alter current authentication, show private toasts or trigger follow-up refreshes; existing private toasts are removed at the session boundary.

The administrator identity records are additional operational personal data. They are distinct from clinical documents; the Worker still does not accept clinical document bodies, verbatim quotes or workstation paths. Expired transaction/session rows are removed when another login starts. An operator can also schedule retention cleanup using the indexed expiry columns.

## Sponsor workspace

The separate `/sponsor/` entry point shares only structured public registry references (NCT ID and study phase). Apply migrations through `0009_sponsor_access_audit.sql` before enabling it. In ClinArc Admin, open **Sponsor workspaces**, create an organization, and deliver the owner invitation privately. The owner adds studies and issues study-specific editor or viewer invitations. The owner can change study access, revoke a member, or issue a replacement link; an operator can reset owner access, ending active sessions and replacing the owner invitation. Organization and member IDs are opaque. Keep a private mapping to your team's identities; the pilot does not store an email address or confirm an IdP identity on redemption.

An invitation is a bearer credential valid for 30 minutes and consumed once. Replacement cancels an outstanding link to the same member. Redemption sets a separate eight-hour sponsor cookie. Returning after expiry or sign-out requires a new link. Keep invitation fragments out of support messages and logs. Member removal ends that member's sessions and invitations. Read and write authorization are enforced per organization and study. Editors submit the last read revision; a collision requires reloading and reviewing the current phase. The study history retains each revision, phase, registry ID, timestamp and editor ID.

The organization owner can review and page through membership and access history. Each event records the time, acting principal, target member and applicable study and role change. Member access can be recovered after logout through **Issue replacement sign-in link**. The new link keeps that member's existing study assignments and replaces any unredeemed link. Revocation removes all active sessions and grants. The history preserves member identifiers after revocation. Event recording begins when migration 0009 is applied. Service credentials are attributed to the service principal. OIDC operators use the existing provider-scoped identity fingerprint.

Run `npm run test:sponsor-browser` in `cloud-control-plane` after installing the cloud package dependencies and the Playwright Chromium browser. Set `CLINARC_TEST_BROWSER_CHANNEL=chrome` to use installed Google Chrome. The check starts its own loopback preview using synthetic public references.

## Configuration

Choose the HTTPS origin that will serve both the dashboard and API. This origin determines redirect URIs and CSRF checks; forwarded host/protocol headers cannot select it.

| Setting                         | Purpose                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| `ADMIN_PUBLIC_ORIGIN`           | Exact HTTPS origin, for example `https://admin.example.com`; no path, query or fragment |
| `ADMIN_OIDC_ALLOWLIST`          | JSON array of explicitly authorized immutable identities                                |
| `GOOGLE_OAUTH_CLIENT_ID`        | Google Web application OAuth client ID                                                  |
| `GOOGLE_OAUTH_CLIENT_SECRET`    | Google client secret; store as a Worker secret                                          |
| `MICROSOFT_OAUTH_CLIENT_ID`     | Microsoft application/client ID                                                         |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | Microsoft client secret; store as a Worker secret                                       |
| `MICROSOFT_OAUTH_TENANT_ID`     | One Entra tenant UUID, or explicit `consumers`                                          |
| `CONTROL_PLANE_DB`              | D1 binding with migrations through `0008` applied                                       |
| `CONTROL_PLANE_ADMIN_TOKEN`     | Existing automation bearer token, optional for browser OAuth                            |
| `ED25519_PRIVATE_KEY_PEM`       | Existing pinned license/rule signing secret                                             |
| `REQUIRE_PINNED_ED25519`        | Set to `1` in a deployed environment                                                    |
| `STRIPE_WEBHOOK_SECRET`         | Required for Stripe intake; missing/blank configuration is rejected                     |

Example allowlist, with placeholder identities that must be replaced:

```json
[
  { "provider": "google", "subject": "verified-google-subject" },
  {
    "provider": "microsoft",
    "tenantId": "11111111-2222-3333-4444-555555555555",
    "objectId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  }
]
```

Obtain the Google subject through a trusted, verified OIDC sign-in for that account; do not derive it from an email address. Obtain Microsoft tenant/object IDs from the administrator's Entra account record or verified ID token. An empty or malformed allowlist grants nobody access. The allowlist is configuration, never accepted from the browser.

### Google

Create a Google OAuth **Web application** client and configure the appropriate consent audience/test users. Register this exact authorized redirect URI:

```text
https://app.clinarc.io/v1/auth/callback/google
```

Set the Google client ID and secret in the Worker environment. ClinArc requests `openid profile` for authentication and the display name; it requests no clinical-data, Drive, Gmail or offline access scopes.

### Microsoft

Register a Microsoft application with a **Web** redirect URI:

```text
https://app.clinarc.io/v1/auth/callback/microsoft
```

Choose the supported account type consistent with the pinned tenant or `consumers` setting. Configure the client secret and approved tenant/object-ID pairs. The redirect URI is a server-side Web callback, not an SPA callback. No Graph access or refresh-token persistence is needed.

### Cloudflare

Apply the additive D1 migrations in order before enabling OAuth. Configure real D1/R2 resources and secrets through the existing deployment flow; the checked-in placeholder database ID is not a staging deployment.

`wrangler.toml` routes `/v1/*` and `/healthz` through the Worker before asset handling, so OAuth redirects and API failures cannot become a successful SPA response. The compatibility date is `2026-12-01`; current Cloudflare documentation enables Node.js compatibility by default for dates from `2026-08-04` onward. `node:crypto` and `Headers.getSetCookie()` are supported at this date.

## Local preview

From `cloud-control-plane`, run the existing build and preview commands. Plain loopback preview defaults to the existing synthetic, unauthenticated local mode. It is not evidence of Google/Microsoft provider sign-in.

Set `ALLOW_LOCAL_PREVIEW_NO_AUTH=0` to view the login/configuration screen without bypass. For a real provider callback, use a configured HTTPS development origin/reverse proxy, set `ADMIN_PUBLIC_ORIGIN` to that exact origin, register its redirect URIs, and supply the OAuth variables. Setting `ADMIN_PUBLIC_ORIGIN` disables the default preview bypass. The preview forwards the configured values. A successful callback sets the administrator session cookie, and replaying the consumed transaction returns `invalid_state`.

The preview accepts the same HTTPS origin with or without its root trailing slash. Only the internal request URL uses the canonical origin; the original setting still reaches the OIDC validator, so a path, query, fragment, credentials or non-HTTPS scheme cannot enable sign-in. `PORT=0` binds an available local port and the startup message reports the assigned port.

## Stripe behavior

Subscribe the webhook endpoint to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused` and `customer.subscription.resumed`. The adapter consumes Stripe's standard `data.object` envelope, validates its subscription/customer IDs and periods, and uses the event's `created` timestamp to reject older entitlement updates. Newer API versions with item-level periods use the earliest complete item period. The list must explicitly have `has_more=false`; a truncated or unproven complete list is rejected. Seat-quantity changes in non-duplicate subscription events update the seat limit of the code issued at checkout.

A checkout event only names the session. Fulfilment re-reads the session (with its subscription) from the Stripe API and issues an entitlement only for a `complete` session whose `payment_status` is `paid` or `no_payment_required`. No license is invented from the return URL alone.

The current signed-lease contract has four entitlement states. Stripe `incomplete`, `incomplete_expired`, `unpaid` and `paused` map to its non-entitled `canceled` state; this is a license-state normalization, not a claim that the Stripe subscription itself was deleted. Unknown or incomplete subscription payloads fail closed. Equal-second events conservatively prefer `canceled` over `past_due`, and `past_due` over active/trialing; an equal-rank collision uses the shorter period. A later lifecycle event can restore access.

Event deduplication and subscription mutation commit in one D1 `batch()` transaction. If the subscription write fails, the event marker rolls back, allowing a retry to complete. Duplicate deliveries cannot repeat the update. Webhook body size is bounded to 256 KiB; signature verification accepts any valid `v1` signature during secret rotation and requires a nonempty configured secret.

## Self-serve purchase

`GET /pricing` lists the plans from `src/commerce.ts`, which mirror [the pricing research](../docs/clinarc/pricing-research.md). Plain HTML forms post to `POST /v1/checkout/session`, which redirects to Stripe Checkout. After payment, Stripe returns the customer to `GET /v1/checkout/return?session_id=…`.

Fulfilment is idempotent per Checkout Session and runs from both the webhook and the return page, so a delayed webhook never leaves a customer without a code. It:

1. Creates or keeps the subscription (one-time study passes use a 365-day `pass_…` entitlement).
2. Issues one seat activation code with the purchased seat count, valid for 90 days.
3. Emails the code from `support@clinarc.io` through Cloudflare Email Service (the `EMAIL` `send_email` binding). Only the request that records the fulfilment sends it, so webhook retries and the return page do not send it twice.
4. Shows the code and a `clinarc://activate?code=…` link on the return page for 24 hours.

The Worker stores no customer email, name or address. The code is kept only AES-GCM sealed for the return page.

`POST /v1/billing/portal` opens the Stripe customer portal for a desktop that proves an activated seat (subscription ID, seat ID and device fingerprint, the same proof as lease refresh). Licences billed by invoice are refused with `BILLING_NOT_SELF_SERVE`.

### Setup

1. **Stripe products and prices.** Create recurring GBP prices for Individual (monthly £69, annual £690) and Team (monthly £149, annual £1,490 per seat), and a one-time £1,950 price for the per-study pass. Founding-customer discounts are Stripe promotion codes.
2. **Customer portal.** Enable it in the Stripe dashboard with cancellation, invoice history and quantity updates for the Team price.
3. **Worker secrets:**
   - `STRIPE_SECRET_KEY`
   - `STRIPE_WEBHOOK_SECRET`
   - `CHECKOUT_CODE_SEAL_KEY` (generate with `openssl rand -base64 32`)
4. **Worker variables:**
   - `STRIPE_PRICE_INDIVIDUAL_MONTH`, `STRIPE_PRICE_INDIVIDUAL_YEAR`
   - `STRIPE_PRICE_TEAM_MONTH`, `STRIPE_PRICE_TEAM_YEAR`
   - `STRIPE_PRICE_STUDY`
   - `DOWNLOAD_URL` (optional; included in the email)
   - `EMAIL_FROM` (optional; default `ClinArc <support@clinarc.io>`)
   - `STRIPE_AUTOMATIC_TAX=1` (only once Stripe Tax is configured)
5. **Email domain.** Onboard `clinarc.io` for Email Sending in the Cloudflare dashboard (Email Service; Workers Paid plan). Cloudflare adds the `cf-bounce` MX, SPF and DKIM records and a DMARC record. The `EMAIL` binding in `wrangler.toml` may only send from `support@clinarc.io`. Without the binding, codes are shown on the return page only.
6. **Migration.** Apply `migrations/0012_checkout_fulfilments.sql` with `wrangler d1 migrations apply`.

Until `STRIPE_SECRET_KEY` and `CHECKOUT_CODE_SEAL_KEY` are set, the pricing page shows plans with "write to support@clinarc.io" instead of purchase buttons.

## Validation

From the repository root:

```bash
node --test cloud-control-plane/test/*.node.test.ts src/main/clinarc/__tests__/batch-b-worker-client-registry-slm.node.test.ts
node cloud-control-plane/node_modules/typescript/bin/tsc --noEmit -p cloud-control-plane/tsconfig.json
node node_modules/vitest/vitest.mjs run cloud-control-plane/dashboard/AdminApp.test.tsx cloud-control-plane/dashboard/ControlPlaneDashboard.test.tsx
```

The OIDC tests exercise complete code-exchange and callback paths with real RSA-signed synthetic provider responses and real SQLite-backed D1 migrations. They cover Google/Microsoft authorization, signature/claim failures, state replay, tenant/allowlist changes, CSRF, session expiry and logout. Stripe tests inject a real SQLite write failure and verify rollback and retry. DOM tests exercise sign-in choices, cookie/CSRF mutations, expiry, authorization loss and logout state.

`test/dev-preview.node.test.ts` additionally starts the actual preview entrypoint on temporary loopback ports with isolated fixture assets and migrations. It verifies both origin forms, rejected origin configurations, Google/Microsoft redirects, the one-use transaction, callback session cookie, authenticated operations and logout through the Node HTTP adapter. Provider responses are RSA-signed local fixtures; all unexpected provider-network calls are rejected.

These checks do not claim live provider consent, real Cloudflare deployment or real payment processing. Those require configured provider applications and a deployed HTTPS environment.

### Local workerd binding check

Run `npm exec --yes --package=wrangler@4.171.0 -- npm run test:workerd` from this directory, or set `CLINARC_WRANGLER` to an installed Wrangler executable before invoking `npm run test:workerd`. The test uses the staging compatibility date and asset routing. It applies every migration to temporary local D1, serves the sponsor portal over loopback HTTPS, verifies tenant access and revocation, and compares a signed R2 package with its D1 manifest before and after restarting workerd. It generates its own credentials and clears the temporary bindings on exit.

## Primary references

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Microsoft authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [Microsoft ID token claims](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference)
- [Cloudflare D1 transactions](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
- [Cloudflare Worker asset routing](https://developers.cloudflare.com/workers/static-assets/binding/)
- [Cloudflare Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
- [Stripe Event object](https://docs.stripe.com/api/events/object)

The designated staging host is `https://app.clinarc.io`. See the [staging deployment and recovery procedure](docs/staging.md).
