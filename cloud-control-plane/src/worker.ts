import { randomBytes } from 'node:crypto'
import {
  adminLeadInbox,
  publicLeadIntake,
  purgeExpiredLeads,
  type LeadIntakeEnv
} from './lead-intake.ts'
import { sponsorWorkspace } from './sponsor-workspace.ts'
import { isPilotSubscription, pilotReleaseManifest } from './pilot-accounts.ts'
import {
  checkoutConfigured,
  createBillingPortalSession,
  createCheckoutSession,
  fulfilCheckoutSession,
  parseCheckoutRequest,
  syncSeatQuantity,
  type CommerceEnv
} from './commerce.ts'
import { PAGE_HEADERS, renderCheckoutReturnPage, renderPricingPage } from './commerce-pages.ts'
import { stripeSubscriptionQuantity } from './stripe-events.ts'
import {
  AdminOidcService,
  adminIdentityAuditLabel,
  type AdminOidcEnv,
  type AdminSession
} from './admin-oidc.ts'
import { parseStripeSubscriptionEvent } from './stripe-events.ts'
import {
  MinimalControlPlaneService,
  generateSeatActivationCodeToken,
  hashActivationCode,
  isValidActivationCodePrefix,
  normalizeRejectionReasonCode,
  validateControlPlaneLedgerEntry,
  validateMinimalTelemetryAtIngress,
  validateSeatActivationRequest,
  verifyAdminBearerToken,
  verifyLicenseLeaseOffline,
  verifySignedRulePackBytes,
  verifyStripeWebhookSignature,
  type MinimalEventStatus,
  type MinimalEventType,
  type SignedLicenseLease
} from './control-plane-core.ts'
import {
  CloudflareD1AndR2Store,
  RulePackVersionExistsError,
  type AdminAuditInput,
  type D1DatabaseLike,
  type R2BucketLike
} from './d1-r2-storage.ts'

import {
  DEFAULT_RULE_PACK_VERSION,
  buildCanonicalRulePackBytes,
  buildCanonicalRulePackJsonString,
  validateAndNormalizeRulePackJson
} from './rule-pack-validator.ts'

// Stateless Cloudflare Worker HTTP Router backed by D1 + R2 (with in-memory fallback for unit tests)
// + Desktop Control-Plane Client with Seat Activation & Signed Rule Pack Verification

export interface StaticAssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface ControlPlaneEnv extends AdminOidcEnv, LeadIntakeEnv, CommerceEnv {
  readonly PILOT_RELEASE_MANIFEST_JSON?: string
  readonly STRIPE_WEBHOOK_SECRET?: string
  readonly CONTROL_PLANE_ADMIN_TOKEN?: string
  readonly ED25519_PRIVATE_KEY_PEM?: string
  readonly REQUIRE_PINNED_ED25519?: '0' | '1'
  readonly ALLOW_LOCAL_PREVIEW_NO_AUTH?: '0' | '1'
  readonly CONTROL_PLANE_DB?: D1DatabaseLike
  readonly RULE_PACK_BUCKET?: R2BucketLike
  readonly ASSETS?: StaticAssetFetcher
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
const SUBSCRIPTION_ID_RE = /^[a-zA-Z0-9_.-]{3,96}$/
const CHECKOUT_SESSION_RE = /^cs_[a-zA-Z0-9_]{4,128}$/

function isAuthorizedAdminRequest(request: Request, url: URL, env: ControlPlaneEnv): boolean {
  const authHeader = request.headers.get('authorization') ?? undefined
  if (verifyAdminBearerToken(authHeader, env.CONTROL_PLANE_ADMIN_TOKEN)) {
    return true
  }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  return env.ALLOW_LOCAL_PREVIEW_NO_AUTH === '1' && isLoopback && !env.CONTROL_PLANE_ADMIN_TOKEN
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(body).every((key) => allowed.includes(key))
}

function integerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

async function readBoundedJson(
  request: Request,
  limit = 32768
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body?.getReader()
  if (!reader)
    return { ok: false, response: Response.json({ error: 'INVALID_JSON' }, { status: 400 }) }
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > limit) {
        await reader.cancel()
        return {
          ok: false,
          response: Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 413 })
        }
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!isRecord(body)) {
      return { ok: false, response: Response.json({ error: 'INVALID_PAYLOAD' }, { status: 400 }) }
    }
    return { ok: true, body }
  } catch {
    return { ok: false, response: Response.json({ error: 'INVALID_JSON' }, { status: 400 }) }
  }
}

export function createControlPlaneWorker(
  fallbackService = new MinimalControlPlaneService(),
  options: { readonly oidcFetch?: typeof fetch; readonly leadVerifyFetch?: typeof fetch } = {}
): {
  service: MinimalControlPlaneService
  fetch(request: Request, env?: ControlPlaneEnv): Promise<Response>
} {
  const oidc = new AdminOidcService(options.oidcFetch)
  let cachedPinnedPem: string | undefined
  let cachedPinnedSigner: MinimalControlPlaneService | undefined

  const resolveSigner = (
    env: ControlPlaneEnv
  ):
    | { readonly ok: true; readonly signer: MinimalControlPlaneService }
    | { readonly ok: false; readonly response: Response } => {
    const pem = env.ED25519_PRIVATE_KEY_PEM?.trim()
    if (pem) {
      if (cachedPinnedPem !== pem || !cachedPinnedSigner) {
        cachedPinnedSigner = new MinimalControlPlaneService({ ed25519PrivateKeyPem: pem })
        cachedPinnedPem = pem
      }
      return { ok: true, signer: cachedPinnedSigner }
    }
    if (env.REQUIRE_PINNED_ED25519 === '1') {
      return {
        ok: false,
        response: Response.json({ error: 'SIGNING_KEY_NOT_CONFIGURED' }, { status: 503 })
      }
    }
    return { ok: true, signer: fallbackService }
  }

  const resolveStore = (env: ControlPlaneEnv): CloudflareD1AndR2Store | null => {
    if (!env.CONTROL_PLANE_DB) return null
    return new CloudflareD1AndR2Store(env.CONTROL_PLANE_DB, env.RULE_PACK_BUCKET)
  }

  return {
    service: fallbackService,
    async fetch(request: Request, env: ControlPlaneEnv = {}): Promise<Response> {
      try {
        const url = new URL(request.url)
        const nowSec = Math.floor(Date.now() / 1000)
        const localPreview =
          env.ALLOW_LOCAL_PREVIEW_NO_AUTH === '1' &&
          !env.CONTROL_PLANE_ADMIN_TOKEN &&
          (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
        const authResponse = await oidc.handle(request, env, nowSec, localPreview)
        if (authResponse) return authResponse
        let adminSession: AdminSession | null = null
        const isFinetuneExport =
          url.pathname === '/v1/admin/public-trials/finetune-export' ||
          url.pathname === '/v1/public-trials/finetune-export'
        if (
          (url.pathname.startsWith('/v1/admin/') || isFinetuneExport) &&
          !isAuthorizedAdminRequest(request, url, env)
        ) {
          adminSession = await oidc.readSession(request, env, nowSec)
          if (!adminSession)
            return Response.json(
              { error: 'UNAUTHORIZED_ADMIN' },
              { status: 401, headers: { 'cache-control': 'no-store' } }
            )
          if (
            request.method !== 'GET' &&
            request.method !== 'HEAD' &&
            !oidc.validCsrf(request, env, adminSession)
          ) {
            return Response.json(
              { error: 'INVALID_CSRF' },
              { status: 403, headers: { 'cache-control': 'no-store' } }
            )
          }
        }

        if (url.pathname === '/v1/leads') {
          return await publicLeadIntake(
            request,
            env,
            nowSec,
            readBoundedJson,
            options.leadVerifyFetch
          )
        }
        if (url.pathname === '/v1/admin/leads' || url.pathname === '/v1/admin/leads/status') {
          return await adminLeadInbox(
            request,
            env.CONTROL_PLANE_DB,
            nowSec,
            readBoundedJson,
            adminSession
              ? adminIdentityAuditLabel(adminSession.identity)
              : env.CONTROL_PLANE_ADMIN_TOKEN
                ? 'service:control-plane-admin'
                : 'service:local-preview'
          )
        }

        if (
          url.pathname.startsWith('/v1/sponsor/') ||
          url.pathname.startsWith('/v1/admin/sponsor/')
        ) {
          const origin = env.ADMIN_PUBLIC_ORIGIN || (localPreview ? url.origin : undefined)
          if (!origin || !env.CONTROL_PLANE_DB) {
            return Response.json(
              { error: 'SPONSOR_WORKSPACE_UNCONFIGURED' },
              { status: 503, headers: { 'cache-control': 'no-store' } }
            )
          }
          return await sponsorWorkspace(request, {
            db: env.CONTROL_PLANE_DB,
            now: nowSec,
            origin,
            auditActor: adminSession
              ? adminIdentityAuditLabel(adminSession.identity)
              : env.CONTROL_PLANE_ADMIN_TOKEN
                ? 'service:control-plane-admin'
                : 'service:local-preview',
            readBody: readBoundedJson,
            release: pilotReleaseManifest(env.PILOT_RELEASE_MANIFEST_JSON)
          })
        }

        if (request.method === 'GET' && url.pathname === '/healthz') {
          return Response.json({
            ok: true,
            service: 'clinarc-control-plane',
            jurisdiction: 'eu-uk',
            d1Bound: Boolean(env.CONTROL_PLANE_DB),
            r2Bound: Boolean(env.RULE_PACK_BUCKET),
            pinnedSigningKey: Boolean(env.ED25519_PRIVATE_KEY_PEM?.trim())
          })
        }

        // Public pricing page with self-serve Stripe Checkout forms.
        if (request.method === 'GET' && url.pathname === '/pricing') {
          const notice =
            url.searchParams.get('checkout') === 'cancelled'
              ? 'Checkout was cancelled. No charge was made.'
              : url.searchParams.get('portal') === 'returned'
                ? 'Your billing changes are saved with Stripe.'
                : undefined
          return new Response(renderPricingPage(env, notice), { headers: PAGE_HEADERS })
        }

        // Creates a Stripe Checkout Session. HTML forms get a 303 redirect; JSON callers get the URL.
        if (request.method === 'POST' && url.pathname === '/v1/checkout/session') {
          const isForm = (request.headers.get('content-type') ?? '').includes(
            'application/x-www-form-urlencoded'
          )
          let input: Record<string, unknown>
          if (isForm) {
            const text = await request.text()
            if (text.length > 4096)
              return Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 413 })
            input = Object.fromEntries(new URLSearchParams(text))
          } else {
            const parsedBody = await readBoundedJson(request, 4096)
            if (!parsedBody.ok) return parsedBody.response
            input = parsedBody.body
          }
          const checkout = parseCheckoutRequest(input)
          if (typeof checkout === 'string')
            return Response.json({ error: checkout }, { status: 400 })
          try {
            const checkoutUrl = await createCheckoutSession(env, url.origin, checkout)
            return isForm
              ? Response.redirect(checkoutUrl, 303)
              : Response.json({ url: checkoutUrl }, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            const message = error instanceof Error ? error.message : 'CHECKOUT_FAILED'
            const code = message.split(':')[0]
            const status =
              code === 'CHECKOUT_NOT_CONFIGURED' || code === 'PLAN_NOT_AVAILABLE' ? 503 : 502
            return Response.json({ error: code }, { status })
          }
        }

        // Customer portal for a desktop that proves an activated seat (same proof as lease refresh).
        if (request.method === 'POST' && url.pathname === '/v1/billing/portal') {
          const parsedBody = await readBoundedJson(request, 2048)
          if (!parsedBody.ok) return parsedBody.response
          const proof = parsedBody.body
          if (
            !hasOnlyKeys(proof, ['subscriptionId', 'seatId', 'deviceFingerprintSha256']) ||
            typeof proof.subscriptionId !== 'string' ||
            !SUBSCRIPTION_ID_RE.test(proof.subscriptionId) ||
            typeof proof.seatId !== 'string' ||
            proof.seatId.length < 8 ||
            proof.seatId.length > 128 ||
            typeof proof.deviceFingerprintSha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(proof.deviceFingerprintSha256)
          ) {
            return Response.json({ error: 'INVALID_PORTAL_REQUEST' }, { status: 400 })
          }
          if (!env.CONTROL_PLANE_DB)
            return Response.json({ error: 'CHECKOUT_NOT_CONFIGURED' }, { status: 503 })
          try {
            const portalUrl = await createBillingPortalSession(
              env,
              env.CONTROL_PLANE_DB,
              url.origin,
              {
                subscriptionId: proof.subscriptionId,
                seatId: proof.seatId,
                deviceFingerprintSha256: proof.deviceFingerprintSha256
              }
            )
            return Response.json({ url: portalUrl }, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            const code = (error instanceof Error ? error.message : 'PORTAL_FAILED').split(':')[0]
            const status =
              code === 'SEAT_NOT_FOUND'
                ? 403
                : code === 'BILLING_NOT_SELF_SERVE'
                  ? 409
                  : code === 'CHECKOUT_NOT_CONFIGURED'
                    ? 503
                    : 502
            return Response.json({ error: code }, { status })
          }
        }

        // Stripe Checkout completion return page (no payment-card data is persisted)
        if (request.method === 'GET' && url.pathname === '/v1/checkout/return') {
          const sessionId = url.searchParams.get('session_id') ?? ''
          if (!CHECKOUT_SESSION_RE.test(sessionId)) {
            return Response.json({ error: 'INVALID_CHECKOUT_SESSION_ID' }, { status: 400 })
          }
          if (checkoutConfigured(env) && env.CONTROL_PLANE_DB) {
            try {
              const fulfilment = await fulfilCheckoutSession(
                env,
                env.CONTROL_PLANE_DB,
                sessionId,
                nowSec
              )
              return new Response(renderCheckoutReturnPage(fulfilment), { headers: PAGE_HEADERS })
            } catch {
              return new Response(renderCheckoutReturnPage({ status: 'pending' }), {
                status: 502,
                headers: PAGE_HEADERS
              })
            }
          }
          return Response.json({
            ok: true,
            checkoutSessionId: sessionId,
            nextStep: 'REDEEM_SEAT_ACTIVATION_CODE_IN_CLINARC_DESKTOP',
            endpoint: '/v1/licenses/activate'
          })
        }

        const signerResolved = resolveSigner(env)
        if (!signerResolved.ok) {
          return signerResolved.response
        }
        const signer = signerResolved.signer
        const store = resolveStore(env)

        // 1. Stripe Webhook Intake (D1 idempotent when bound)
        if (request.method === 'POST' && url.pathname === '/v1/webhooks/stripe') {
          const secret = env.STRIPE_WEBHOOK_SECRET
          if (!secret?.trim())
            return Response.json({ error: 'STRIPE_SECRET_NOT_CONFIGURED' }, { status: 503 })
          const reader = request.body?.getReader()
          if (!reader) return Response.json({ error: 'INVALID_STRIPE_EVENT' }, { status: 400 })
          const chunks: Uint8Array[] = []
          let length = 0
          try {
            while (true) {
              const next = await reader.read()
              if (next.done) break
              length += next.value.byteLength
              if (length > 262144) {
                await reader.cancel()
                return Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 413 })
              }
              chunks.push(next.value)
            }
          } finally {
            reader.releaseLock()
          }
          const bytes = new Uint8Array(length)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          const rawBody = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          const sig = request.headers.get('stripe-signature') ?? undefined
          if (!store) {
            const res = signer.handleStripeWebhook(rawBody, sig, secret, nowSec)
            return Response.json(res, { status: res.statusHttp })
          }
          if (!verifyStripeWebhookSignature(rawBody, sig, secret, nowSec)) {
            return Response.json({ statusHttp: 401 }, { status: 401 })
          }
          // A completed Checkout Session is fulfilled (subscription + activation code + email).
          // The event only names the session; its state is re-read from the Stripe API.
          let envelope: { type?: unknown; data?: { object?: { id?: unknown } } } = {}
          try {
            envelope = JSON.parse(rawBody)
          } catch {
            return Response.json({ error: 'INVALID_STRIPE_EVENT' }, { status: 400 })
          }
          if (
            (envelope.type === 'checkout.session.completed' ||
              envelope.type === 'checkout.session.async_payment_succeeded') &&
            typeof envelope.data?.object?.id === 'string'
          ) {
            if (!checkoutConfigured(env) || !env.CONTROL_PLANE_DB) {
              return Response.json({ statusHttp: 200, ignored: true })
            }
            try {
              const result = await fulfilCheckoutSession(
                env,
                env.CONTROL_PLANE_DB,
                envelope.data.object.id,
                nowSec
              )
              return Response.json({ statusHttp: 200, fulfilment: result.status })
            } catch {
              // Non-2xx makes Stripe retry; the return page also fulfils independently.
              return Response.json({ error: 'FULFILMENT_FAILED' }, { status: 500 })
            }
          }
          const parsed = parseStripeSubscriptionEvent(rawBody)
          if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })
          if ('ignored' in parsed) return Response.json({ statusHttp: 200, ignored: true })

          const event = parsed.event
          const recorded = await store.recordStripeWebhookIdempotent({
            stripeEventId: event.id,
            eventType: event.type,
            eventCreatedSec: event.createdSec,
            subscriptionId: event.data.subscriptionId,
            customerId: event.data.customerId,
            status: event.data.status,
            currentPeriodEndSec: event.data.currentPeriodEndSec,
            nowSec
          })
          if (!recorded.duplicate && env.CONTROL_PLANE_DB) {
            // Seats bought or removed in the customer portal follow the subscription quantity.
            const subscriptionObject = (envelope.data as { object?: unknown } | undefined)?.object
            await syncSeatQuantity(
              env.CONTROL_PLANE_DB,
              event.data.subscriptionId,
              stripeSubscriptionQuantity(subscriptionObject)
            )
          }
          return Response.json({ statusHttp: 200, duplicate: recorded.duplicate }, { status: 200 })
        }

        // 2. Desktop Workstation First-Time Seat Activation (/v1/licenses/activate)
        if (request.method === 'POST' && url.pathname === '/v1/licenses/activate') {
          let body: unknown
          try {
            body = await request.json()
          } catch {
            return Response.json({ error: 'INVALID_JSON' }, { status: 400 })
          }
          if (!validateSeatActivationRequest(body)) {
            return Response.json({ error: 'INVALID_ACTIVATION_PAYLOAD' }, { status: 400 })
          }
          if (!store) {
            const out = signer.redeemSeatActivation(body, nowSec)
            return Response.json(out, { status: out.statusHttp })
          }
          const redeemed = await store.redeemSeatActivationCode({
            codeHashSha256: hashActivationCode(body.activationCode),
            seatIdCandidate: `seat_${randomBytes(8).toString('hex')}`,
            deviceFingerprintSha256: body.deviceFingerprintSha256,
            appVersion: body.appVersion,
            nowSec
          })
          if (!redeemed.ok) {
            return Response.json(
              { ok: false, error: redeemed.error },
              { status: redeemed.statusHttp }
            )
          }
          const lease = signer.signLeasePayload(
            redeemed.subscriptionId,
            redeemed.subscriptionStatus,
            redeemed.currentPeriodEndSec,
            (await isPilotSubscription(env.CONTROL_PLANE_DB, redeemed.subscriptionId)) ? 0 : 72
          )
          await store.saveIssuedLease(lease, nowSec)
          return Response.json({
            ok: true,
            statusHttp: 200,
            seatId: redeemed.seatId,
            subscriptionId: redeemed.subscriptionId,
            lease,
            publicKeyPem: signer.publicKeyPem,
            seatsUsed: redeemed.seatsUsed,
            maxSeats: redeemed.maxSeats
          })
        }

        // Refresh is bound to the existing activated device, never just a subscription identifier.
        if (request.method === 'POST' && url.pathname === '/v1/licenses/refresh') {
          const parsed = await readBoundedJson(request)
          if (!parsed.ok) return parsed.response
          const body = parsed.body
          if (body.seatId === undefined || body.deviceFingerprintSha256 === undefined) {
            return Response.json({ error: 'SEAT_BINDING_REQUIRED' }, { status: 400 })
          }
          if (
            !hasOnlyKeys(body, ['subscriptionId', 'seatId', 'deviceFingerprintSha256']) ||
            typeof body.subscriptionId !== 'string' ||
            !SUBSCRIPTION_ID_RE.test(body.subscriptionId) ||
            typeof body.seatId !== 'string' ||
            !/^seat_[a-zA-Z0-9_-]{1,96}$/.test(body.seatId) ||
            typeof body.deviceFingerprintSha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(body.deviceFingerprintSha256)
          ) {
            return Response.json({ error: 'INVALID_REFRESH_PAYLOAD' }, { status: 400 })
          }
          const binding = {
            subscriptionId: body.subscriptionId,
            seatId: body.seatId,
            deviceFingerprintSha256: body.deviceFingerprintSha256,
            nowSec
          }
          const sub = store
            ? await store.refreshActivatedDeviceSeat(binding)
            : signer.refreshActivatedDeviceSeat(binding)
          if (!sub) return Response.json({ error: 'SEAT_NOT_ACTIVE' }, { status: 403 })
          const lease = signer.signLeasePayload(
            sub.subscriptionId,
            sub.status,
            sub.currentPeriodEndSec,
            (await isPilotSubscription(env.CONTROL_PLANE_DB, sub.subscriptionId)) ? 0 : 72
          )
          if (store) await store.saveIssuedLease(lease, nowSec)
          return Response.json(
            { lease, publicKeyPem: signer.publicKeyPem },
            {
              headers: { 'cache-control': 'no-store' }
            }
          )
        }

        // 4. Strict 5-Key Minimal Telemetry Ingress (/v1/events/minimal)
        if (request.method === 'POST' && url.pathname === '/v1/events/minimal') {
          const rawText = await request.text()
          if (rawText.length > 2048) {
            if (store) await store.recordRejectedIngress('PAYLOAD_TOO_LARGE')
            else signer.recordRejectedIngress('PAYLOAD_TOO_LARGE')
            return Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 400 })
          }
          let parsed: unknown
          try {
            parsed = JSON.parse(rawText)
          } catch {
            if (store) await store.recordRejectedIngress('INVALID_JSON')
            else signer.recordRejectedIngress('INVALID_JSON')
            return Response.json({ error: 'INVALID_JSON' }, { status: 400 })
          }
          if (!store) {
            const out = signer.ingestMinimalEvent(parsed)
            return Response.json(out, { status: out.statusHttp })
          }
          const check = validateMinimalTelemetryAtIngress(parsed)
          if (!check.ok) {
            await store.recordRejectedIngress(
              normalizeRejectionReasonCode(check.reason ?? 'UNKNOWN_INVALID')
            )
            return Response.json({ statusHttp: 400, reason: check.reason }, { status: 400 })
          }
          const p = parsed as {
            eventType: MinimalEventType
            ruleId?: string
            status: MinimalEventStatus
            versionId: string
          }
          await store.recordMinimalEvent({
            eventType: p.eventType,
            ruleId: p.ruleId,
            status: p.status,
            versionId: p.versionId,
            nowSec
          })
          return Response.json({ statusHttp: 202 }, { status: 202 })
        }

        // 5. Update Manifest & R2 Signed Rule Pack Download
        if (request.method === 'GET' && url.pathname === '/v1/updates/manifest') {
          if (!store) {
            let signed = signer.latestStableRulePack
            if (!signed) {
              if (signer.getRulePackBlob(DEFAULT_RULE_PACK_VERSION)) {
                return Response.json({ error: 'STABLE_RULE_PACK_NOT_AVAILABLE' }, { status: 503 })
              }
              signed = signer.signRulePack(
                DEFAULT_RULE_PACK_VERSION,
                buildCanonicalRulePackBytes(DEFAULT_RULE_PACK_VERSION)
              )
            }
            return Response.json({
              minCompatibleAppVersion: '1.0.0',
              latestAppVersion: '1.4.1',
              rulePack: signed,
              publicKeyPem: signer.publicKeyPem
            })
          }
          let latest = await store.getLatestStableRulePack()
          if (!latest) {
            if (!store.hasR2Bucket) {
              return Response.json({ error: 'RULE_PACK_STORAGE_NOT_CONFIGURED' }, { status: 503 })
            }
            const defaultBytes = buildCanonicalRulePackBytes(DEFAULT_RULE_PACK_VERSION)
            latest = signer.signRulePack(DEFAULT_RULE_PACK_VERSION, defaultBytes, {
              channel: 'stable',
              signedAtSec: nowSec
            })
            try {
              await store.saveSignedRulePack(latest, defaultBytes)
            } catch (error) {
              if (!(error instanceof RulePackVersionExistsError)) throw error
              latest = await store.getLatestStableRulePack()
              if (!latest)
                return Response.json({ error: 'STABLE_RULE_PACK_NOT_AVAILABLE' }, { status: 503 })
            }
          }
          return Response.json({
            minCompatibleAppVersion: '1.0.0',
            latestAppVersion: '1.4.1',
            rulePack: latest,
            publicKeyPem: signer.publicKeyPem
          })
        }

        if (request.method === 'GET' && url.pathname.startsWith('/v1/updates/rule-pack/')) {
          const version = decodeURIComponent(url.pathname.slice('/v1/updates/rule-pack/'.length))
          if (!SEMVER_RE.test(version)) {
            return Response.json({ error: 'INVALID_SEMVER' }, { status: 400 })
          }
          if (!store) {
            const memPack = signer.getRulePackBlob(version)
            if (!memPack) return Response.json({ error: 'RULE_PACK_NOT_FOUND' }, { status: 404 })
            return new Response(new TextDecoder().decode(memPack.bytes), {
              status: 200,
              headers: {
                'content-type': 'application/json; charset=utf-8',
                'x-clinarc-sha256': memPack.manifest.sha256,
                'x-clinarc-ed25519-signature': memPack.manifest.signatureBase64
              }
            })
          }
          const stored = await store.getSignedRulePackWithObject(version)
          if (!stored || !stored.bytes) {
            return Response.json({ error: 'RULE_PACK_NOT_FOUND_IN_R2' }, { status: 404 })
          }
          return new Response(new TextDecoder().decode(stored.bytes), {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'x-clinarc-sha256': stored.manifest.sha256,
              'x-clinarc-ed25519-signature': stored.manifest.signatureBase64
            }
          })
        }

        // Operator-only public-corpus queue. The old URL retains the same admin/CSRF boundary.
        if (isFinetuneExport) {
          const headers = { 'cache-control': 'no-store' }
          if (request.method !== 'POST') {
            return Response.json({ error: 'METHOD_NOT_ALLOWED' }, { status: 405, headers })
          }
          const parsed = await readBoundedJson(request)
          if (!parsed.ok) return parsed.response
          const { body } = parsed
          if (
            !hasOnlyKeys(body, ['sourceId', 'recordId']) ||
            typeof body.sourceId !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(body.sourceId) ||
            typeof body.recordId !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(body.recordId)
          ) {
            return Response.json(
              { error: 'INVALID_PUBLIC_CORPUS_RECORD' },
              { status: 400, headers }
            )
          }
          const actor = adminSession
            ? adminIdentityAuditLabel(adminSession.identity)
            : env.CONTROL_PLANE_ADMIN_TOKEN
              ? 'service:control-plane-admin'
              : 'service:local-preview'
          const audit: AdminAuditInput = {
            actionType: 'ENQUEUE_PUBLIC_CORPUS',
            targetId: body.sourceId,
            summary: `[${actor}] Queued public record ${body.recordId}`,
            nowSec
          }
          const res = store
            ? await store.enqueueFinetuneCorpus(body.sourceId, body.recordId, nowSec, audit)
            : signer.enqueueFinetuneCorpus(body.sourceId, body.recordId, audit)
          return Response.json(
            res.statusHttp === 429 ? { error: 'PUBLIC_CORPUS_QUEUE_FULL' } : res,
            { status: res.statusHttp, headers }
          )
        }

        // Internal operator API; authentication runs before parsing bodies or resolving secrets.
        if (url.pathname.startsWith('/v1/admin/')) {
          const adminJson = (body: unknown, status = 200): Response =>
            Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
          const audit = async (
            actionType: string,
            targetId: string,
            summary: string
          ): Promise<void> => {
            const event = {
              actionType,
              targetId,
              summary: adminSession
                ? `[${adminIdentityAuditLabel(adminSession.identity)}] ${summary}`
                : summary,
              nowSec
            }
            if (!store) signer.recordAdminAuditEvent(event)
          }
          const auditRecord = (
            actionType: string,
            targetId: string,
            summary: string
          ): AdminAuditInput => ({
            actionType,
            targetId,
            summary: adminSession
              ? `[${adminIdentityAuditLabel(adminSession.identity)}] ${summary}`
              : summary,
            nowSec
          })
          if (request.method === 'GET' && url.pathname === '/v1/admin/overview') {
            if (!store) return adminJson(signer.getAdminOverview(nowSec))
            return adminJson(
              await store.buildAdminOverview({
                nowSec,
                publicKeyPem: signer.publicKeyPem,
                signingKeyMode: signer.signingKeyMode,
                issueLeaseForMissing: (subId, status, periodEnd) =>
                  signer.signLeasePayload(subId, status, periodEnd, 72)
              })
            )
          }
          const routes = new Set([
            '/v1/admin/leases/issue',
            '/v1/admin/activations/create',
            '/v1/admin/activations/revoke',
            '/v1/admin/seats/release',
            '/v1/admin/rules/sign',
            '/v1/admin/ledger/upsert'
          ])
          if (request.method !== 'POST' || !routes.has(url.pathname)) {
            return adminJson({ error: 'ADMIN_ROUTE_NOT_FOUND' }, 404)
          }
          const parsed = await readBoundedJson(
            request,
            url.pathname.endsWith('/rules/sign') ? 524288 : 32768
          )
          if (!parsed.ok) return parsed.response
          const body = parsed.body

          if (url.pathname === '/v1/admin/leases/issue') {
            if (
              !hasOnlyKeys(body, ['subscriptionId', 'offlineGraceHours']) ||
              typeof body.subscriptionId !== 'string' ||
              !SUBSCRIPTION_ID_RE.test(body.subscriptionId)
            ) {
              return adminJson({ error: 'INVALID_SUBSCRIPTION_ID' }, 400)
            }
            const graceHours = body.offlineGraceHours === undefined ? 72 : body.offlineGraceHours
            if (!integerInRange(graceHours, 1, 168)) {
              return adminJson({ error: 'INVALID_OFFLINE_GRACE_HOURS' }, 400)
            }
            const sub = store
              ? await store.getSubscription(body.subscriptionId)
              : signer.getSubscription(body.subscriptionId)
            if (!sub) return adminJson({ error: 'SUBSCRIPTION_NOT_FOUND' }, 404)
            const effectiveGraceHours = (await isPilotSubscription(
              env.CONTROL_PLANE_DB,
              sub.subscriptionId
            ))
              ? 0
              : graceHours
            const lease = store
              ? signer.signLeasePayload(
                  sub.subscriptionId,
                  sub.status,
                  sub.currentPeriodEndSec,
                  effectiveGraceHours
                )
              : signer.issueLicenseLease(sub.subscriptionId, graceHours)
            if (store)
              await store.saveIssuedLease(
                lease,
                nowSec,
                auditRecord(
                  'ISSUE_LEASE',
                  sub.subscriptionId,
                  `Issued license lease with ${effectiveGraceHours}h offline grace`
                )
              )
            await audit(
              'ISSUE_LEASE',
              sub.subscriptionId,
              `Issued license lease with ${effectiveGraceHours}h offline grace`
            )
            return adminJson({ lease, publicKeyPem: signer.publicKeyPem })
          }

          if (url.pathname === '/v1/admin/activations/create') {
            if (
              !hasOnlyKeys(body, ['subscriptionId', 'maxSeats', 'ttlDays']) ||
              typeof body.subscriptionId !== 'string' ||
              !SUBSCRIPTION_ID_RE.test(body.subscriptionId)
            ) {
              return adminJson({ error: 'INVALID_SUBSCRIPTION_ID' }, 400)
            }
            const maxSeats = body.maxSeats === undefined ? 5 : body.maxSeats
            const ttlDays = body.ttlDays === undefined ? 30 : body.ttlDays
            if (!integerInRange(maxSeats, 1, 500) || !integerInRange(ttlDays, 1, 365)) {
              return adminJson({ error: 'INVALID_ACTIVATION_LIMITS' }, 400)
            }
            const sub = store
              ? await store.getSubscription(body.subscriptionId)
              : signer.getSubscription(body.subscriptionId)
            if (!sub) return adminJson({ error: 'SUBSCRIPTION_NOT_FOUND' }, 404)
            if (sub.status !== 'active' && sub.status !== 'trialing') {
              return adminJson({ error: 'SUBSCRIPTION_NOT_ENTITLED' }, 403)
            }
            if (!store) {
              const created = signer.issueSeatActivationCode({
                subscriptionId: sub.subscriptionId,
                maxSeats,
                ttlDays,
                nowSec
              })
              await audit(
                'MINT_SEAT_CODE',
                created.codePrefix,
                `Issued ${maxSeats}-seat activation code`
              )
              return adminJson(created, 201)
            }
            const token = generateSeatActivationCodeToken()
            const expiresAtSec = nowSec + ttlDays * 86400
            await store.createSeatActivationCode(
              {
                codeHashSha256: token.codeHashSha256,
                codePrefix: token.codePrefix,
                subscriptionId: sub.subscriptionId,
                maxSeats,
                expiresAtSec,
                createdAtSec: nowSec
              },
              auditRecord(
                'MINT_SEAT_CODE',
                token.codePrefix,
                `Issued ${maxSeats}-seat activation code`
              )
            )
            await audit(
              'MINT_SEAT_CODE',
              token.codePrefix,
              `Issued ${maxSeats}-seat activation code`
            )
            return adminJson(
              {
                activationCode: token.activationCode,
                codePrefix: token.codePrefix,
                subscriptionId: sub.subscriptionId,
                maxSeats,
                expiresAtSec
              },
              201
            )
          }

          if (url.pathname === '/v1/admin/activations/revoke') {
            if (
              !hasOnlyKeys(body, ['codePrefix']) ||
              typeof body.codePrefix !== 'string' ||
              !isValidActivationCodePrefix(body.codePrefix)
            ) {
              return adminJson({ error: 'INVALID_ACTIVATION_CODE_PREFIX' }, 400)
            }
            const codePrefix = body.codePrefix.trim().toUpperCase()
            const result = store
              ? await store.revokeSeatActivationCode(
                  codePrefix,
                  auditRecord(
                    'REVOKE_SEAT_CODE',
                    codePrefix,
                    'Revoked activation code for future redemptions'
                  )
                )
              : signer.revokeSeatActivationCode(codePrefix)
            if (result === 'NOT_FOUND')
              return adminJson({ error: 'ACTIVATION_CODE_NOT_FOUND' }, 404)
            if (result === 'AMBIGUOUS')
              return adminJson({ error: 'AMBIGUOUS_ACTIVATION_CODE_PREFIX' }, 409)
            await audit(
              'REVOKE_SEAT_CODE',
              codePrefix,
              'Revoked activation code for future redemptions'
            )
            return adminJson({ ok: true, codePrefix })
          }

          if (url.pathname === '/v1/admin/seats/release') {
            if (
              !hasOnlyKeys(body, ['seatId']) ||
              typeof body.seatId !== 'string' ||
              !/^seat_[a-zA-Z0-9_-]{1,96}$/.test(body.seatId)
            ) {
              return adminJson({ error: 'INVALID_SEAT_ID' }, 400)
            }
            const result = store
              ? await store.releaseActivatedDeviceSeat(
                  body.seatId,
                  auditRecord(
                    'RELEASE_DEVICE_SEAT',
                    body.seatId,
                    'Released device seat; existing offline lease retains its signed expiry'
                  )
                )
              : signer.releaseActivatedDeviceSeat(body.seatId)
            if (!result.released) return adminJson({ error: 'SEAT_NOT_FOUND' }, 404)
            await audit(
              'RELEASE_DEVICE_SEAT',
              body.seatId,
              'Released device seat; existing offline lease retains its signed expiry'
            )
            return adminJson({
              ok: true,
              seatId: body.seatId,
              subscriptionId: result.subscriptionId,
              capacityRestored: result.capacityRestored === true
            })
          }

          if (url.pathname === '/v1/admin/rules/sign') {
            if (
              !hasOnlyKeys(body, ['version', 'channel', 'rulePackJson']) ||
              typeof body.version !== 'string' ||
              body.version.length > 96 ||
              !SEMVER_RE.test(body.version)
            ) {
              return adminJson({ error: 'INVALID_SEMVER' }, 400)
            }
            const channel = body.channel === undefined ? 'stable' : body.channel
            if (channel !== 'stable' && channel !== 'canary') {
              return adminJson({ error: 'INVALID_RELEASE_CHANNEL' }, 400)
            }
            if (body.rulePackJson !== undefined && typeof body.rulePackJson !== 'string') {
              return adminJson({ error: 'INVALID_RULE_PACK_JSON' }, 400)
            }
            const checked = validateAndNormalizeRulePackJson(
              (body.rulePackJson as string | undefined) ??
                buildCanonicalRulePackJsonString(body.version),
              body.version
            )
            if (!checked.ok) return adminJson({ error: checked.error }, 400)
            if (store && !store.hasR2Bucket) {
              return adminJson({ error: 'RULE_PACK_STORAGE_NOT_CONFIGURED' }, 503)
            }
            const existing = store
              ? await store.getSignedRulePackWithObject(body.version)
              : signer.getRulePackBlob(body.version)
            if (existing) return adminJson({ error: 'RULE_PACK_VERSION_EXISTS' }, 409)
            const manifest = signer.signRulePack(body.version, checked.bytes, {
              channel,
              signedAtSec: nowSec
            })
            if (store)
              await store.saveSignedRulePack(
                manifest,
                checked.bytes,
                auditRecord(
                  'SIGN_RULE_PACK',
                  body.version,
                  `Signed ${checked.ruleCount}-rule pack (${channel})`
                )
              )
            await audit(
              'SIGN_RULE_PACK',
              body.version,
              `Signed ${checked.ruleCount}-rule pack (${channel})`
            )
            return adminJson({ manifest, ruleCount: checked.ruleCount }, 201)
          }

          if (
            !hasOnlyKeys(body, [
              'sourceId',
              'source',
              'rightsHolder',
              'version',
              'canDownload',
              'canProcess',
              'canUploadThirdParty',
              'canTrain',
              'canRedistribute',
              'signingRequirementsAndEvidence'
            ]) ||
            !validateControlPlaneLedgerEntry(body)
          ) {
            return adminJson({ error: 'INVALID_LEDGER_ENTRY' }, 400)
          }
          if (store)
            await store.upsertLedgerEntry(
              body,
              nowSec,
              auditRecord(
                'UPSERT_LICENSE_LEDGER',
                body.sourceId,
                'Updated license ledger permissions'
              )
            )
          else signer.upsertLedgerEntry(body)
          await audit('UPSERT_LICENSE_LEDGER', body.sourceId, 'Updated license ledger permissions')
          return adminJson({ ok: true, sourceId: body.sourceId })
        }

        if (request.method === 'GET' && env.ASSETS) {
          return env.ASSETS.fetch(request)
        }

        return Response.json({ error: 'NOT_FOUND' }, { status: 404 })
      } catch (error) {
        if (error instanceof RulePackVersionExistsError) {
          return Response.json({ error: 'RULE_PACK_VERSION_EXISTS' }, { status: 409 })
        }
        return Response.json({ error: 'CONTROL_PLANE_UNAVAILABLE' }, { status: 503 })
      }
    }
  }
}

const workerRuntime = createControlPlaneWorker()
export default {
  fetch(request: Request, env: ControlPlaneEnv): Promise<Response> {
    return workerRuntime.fetch(request, env)
  },
  async scheduled(_event: unknown, env: ControlPlaneEnv): Promise<void> {
    if (env.CONTROL_PLANE_DB)
      await purgeExpiredLeads(env.CONTROL_PLANE_DB, Math.floor(Date.now() / 1000))
  }
}

// Desktop-side minimal client with pre-send schema guard, seat activation, Ed25519 verification & offline grace fallback
export class ClinArcControlPlaneClient {
  readonly #baseOrigin: string
  readonly #fetchFn: typeof fetch
  readonly #pinnedPublicKeyPem?: string
  #cachedLease?: SignedLicenseLease
  #cachedPublicKeyPem?: string

  constructor(options: {
    baseOrigin: string
    fetchFn?: typeof fetch
    pinnedPublicKeyPem?: string
  }) {
    const parsed = new URL(options.baseOrigin)
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== '127.0.0.1' &&
      parsed.hostname !== 'localhost'
    ) {
      throw new Error('Control-plane origin must use HTTPS.')
    }
    this.#baseOrigin = parsed.origin
    this.#fetchFn = options.fetchFn ?? fetch
    this.#pinnedPublicKeyPem = options.pinnedPublicKeyPem
  }

  cacheOfflineLease(lease: SignedLicenseLease, publicKeyPem: string): void {
    this.#cachedLease = lease
    this.#cachedPublicKeyPem = this.#pinnedPublicKeyPem ?? publicKeyPem
  }

  async activateDeviceSeat(input: {
    readonly activationCode: string
    readonly deviceFingerprintSha256: string
    readonly appVersion: string
    readonly nowSec?: number
  }): Promise<
    | {
        readonly ok: true
        readonly seatId: string
        readonly subscriptionId: string
        readonly lease: SignedLicenseLease
        readonly seatsUsed: number
        readonly maxSeats: number
      }
    | {
        readonly ok: false
        readonly error: string
      }
  > {
    const resp = await this.#fetchFn(`${this.#baseOrigin}/v1/licenses/activate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        activationCode: input.activationCode.trim().toUpperCase(),
        deviceFingerprintSha256: input.deviceFingerprintSha256,
        appVersion: input.appVersion
      })
    })
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: string }
      return { ok: false, error: errBody.error ?? `HTTP_${resp.status}` }
    }
    const data = (await resp.json()) as {
      seatId: string
      subscriptionId: string
      lease: SignedLicenseLease
      publicKeyPem: string
      seatsUsed: number
      maxSeats: number
    }
    const verifyKey = this.#pinnedPublicKeyPem ?? data.publicKeyPem
    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000)
    const verified = verifyLicenseLeaseOffline(data.lease, verifyKey, nowSec)
    if (!verified.entitled) {
      return { ok: false, error: 'INVALID_ED25519_LEASE_SIGNATURE' }
    }
    this.cacheOfflineLease(data.lease, verifyKey)
    return {
      ok: true,
      seatId: data.seatId,
      subscriptionId: data.subscriptionId,
      lease: data.lease,
      seatsUsed: data.seatsUsed,
      maxSeats: data.maxSeats
    }
  }

  async fetchVerifiedRulePack(version: string): Promise<{
    readonly ok: boolean
    readonly bytes?: Uint8Array
    readonly sha256?: string
    readonly error?: string
  }> {
    const verifyKey = this.#pinnedPublicKeyPem ?? this.#cachedPublicKeyPem
    if (!verifyKey) {
      return { ok: false, error: 'MISSING_PINNED_PUBLIC_KEY' }
    }
    const resp = await this.#fetchFn(
      `${this.#baseOrigin}/v1/updates/rule-pack/${encodeURIComponent(version)}`
    )
    if (!resp.ok) {
      return { ok: false, error: `HTTP_${resp.status}` }
    }
    const expectedSha256 = resp.headers.get('x-clinarc-sha256') ?? ''
    const signatureBase64 = resp.headers.get('x-clinarc-ed25519-signature') ?? ''
    const bytes = new Uint8Array(await resp.arrayBuffer())
    if (!verifySignedRulePackBytes(version, bytes, expectedSha256, signatureBase64, verifyKey)) {
      return { ok: false, error: 'RULE_PACK_SIGNATURE_VERIFICATION_FAILED' }
    }
    return { ok: true, bytes, sha256: expectedSha256 }
  }

  async sendMinimalEvent(candidate: unknown): Promise<{
    readonly sent: boolean
    readonly blockedLocally: boolean
    readonly offlineDeferred: boolean
  }> {
    const localGuard = validateMinimalTelemetryAtIngress(candidate)
    if (!localGuard.ok) {
      return { sent: false, blockedLocally: true, offlineDeferred: false }
    }
    try {
      const resp = await this.#fetchFn(`${this.#baseOrigin}/v1/events/minimal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(candidate)
      })
      return { sent: resp.ok, blockedLocally: false, offlineDeferred: false }
    } catch {
      return { sent: false, blockedLocally: false, offlineDeferred: true }
    }
  }

  checkEntitlementOfflineSafe(nowSec: number): {
    readonly entitled: boolean
    readonly mode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_OR_INVALID'
  } {
    if (!this.#cachedLease || !this.#cachedPublicKeyPem) {
      return { entitled: false, mode: 'EXPIRED_OR_INVALID' }
    }
    return verifyLicenseLeaseOffline(this.#cachedLease, this.#cachedPublicKeyPem, nowSec)
  }
}
