import { randomBytes } from 'node:crypto'
import {
  MinimalControlPlaneService,
  generateSeatActivationCodeToken,
  hashActivationCode,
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
  type SignedLicenseLease,
  type StripeWebhookEvent
} from './control-plane-core.ts'
import {
  CloudflareD1AndR2Store,
  type D1DatabaseLike,
  type R2BucketLike
} from './d1-r2-storage.ts'

// Stateless Cloudflare Worker HTTP Router backed by D1 + R2 (with in-memory fallback for unit tests)
// + Desktop Control-Plane Client with Seat Activation & Signed Rule Pack Verification

export interface StaticAssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface ControlPlaneEnv {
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

export function createControlPlaneWorker(fallbackService = new MinimalControlPlaneService()) {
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
      const url = new URL(request.url)
      const nowSec = Math.floor(Date.now() / 1000)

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

      // Stripe Checkout completion return page (zero card/PII persistence)
      if (request.method === 'GET' && url.pathname === '/v1/checkout/return') {
        const sessionId = url.searchParams.get('session_id') ?? ''
        if (!CHECKOUT_SESSION_RE.test(sessionId)) {
          return Response.json({ error: 'INVALID_CHECKOUT_SESSION_ID' }, { status: 400 })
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
        const rawBody = await request.text()
        const sig = request.headers.get('stripe-signature') ?? undefined
        const secret = env.STRIPE_WEBHOOK_SECRET ?? ''
        if (!store) {
          const res = signer.handleStripeWebhook(rawBody, sig, secret, nowSec)
          return Response.json(res, { status: res.statusHttp })
        }
        if (!verifyStripeWebhookSignature(rawBody, sig, secret, nowSec)) {
          return Response.json({ statusHttp: 401 }, { status: 401 })
        }
        const event = JSON.parse(rawBody) as StripeWebhookEvent
        const recorded = await store.recordStripeWebhookIdempotent({
          stripeEventId: event.id,
          eventType: event.type,
          subscriptionId: event.data.subscriptionId,
          customerId: event.data.customerId,
          status: event.data.status,
          currentPeriodEndSec: event.data.currentPeriodEndSec,
          nowSec
        })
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
          return Response.json({ ok: false, error: redeemed.error }, { status: redeemed.statusHttp })
        }
        const lease = signer.signLeasePayload(
          redeemed.subscriptionId,
          redeemed.subscriptionStatus,
          redeemed.currentPeriodEndSec,
          72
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

      // 3. License Lease Refresh (/v1/licenses/refresh)
      if (request.method === 'POST' && url.pathname === '/v1/licenses/refresh') {
        const body = (await request.json()) as { subscriptionId?: string }
        if (!body.subscriptionId || !SUBSCRIPTION_ID_RE.test(body.subscriptionId)) {
          return Response.json({ error: 'MISSING_SUBSCRIPTION_ID' }, { status: 400 })
        }
        if (!store) {
          try {
            const lease = signer.issueLicenseLease(body.subscriptionId, 72)
            return Response.json({ lease, publicKeyPem: signer.publicKeyPem })
          } catch {
            return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
          }
        }
        const sub = await store.getSubscription(body.subscriptionId)
        if (!sub) {
          return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
        }
        const lease = signer.signLeasePayload(
          sub.subscriptionId,
          sub.status,
          sub.currentPeriodEndSec,
          72
        )
        await store.saveIssuedLease(lease, nowSec)
        return Response.json({ lease, publicKeyPem: signer.publicKeyPem })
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
          const signed =
            signer.latestStableRulePack ??
            signer.signRulePack(
              '1.0.0',
              Buffer.from(JSON.stringify({ packId: 'clinarc-core-consistency', rulePackVersion: '1.0.0' }))
            )
          return Response.json({
            minCompatibleAppVersion: '1.0.0',
            latestAppVersion: '1.4.1',
            rulePack: signed,
            publicKeyPem: signer.publicKeyPem
          })
        }
        let latest = await store.getLatestStableRulePack()
        if (!latest) {
          const defaultBytes = Buffer.from(
            JSON.stringify({ packId: 'clinarc-core-consistency', rulePackVersion: '1.0.0' }),
            'utf8'
          )
          latest = signer.signRulePack('1.0.0', defaultBytes, { channel: 'stable', signedAtSec: nowSec })
          await store.saveSignedRulePack(latest, defaultBytes)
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

      // 6. Public Corpus Fine-Tune Gate (/v1/public-trials/finetune-export)
      if (request.method === 'POST' && url.pathname === '/v1/public-trials/finetune-export') {
        const body = (await request.json()) as { sourceId?: string; recordId?: string }
        if (!store) {
          const res = signer.enqueueFinetuneCorpus(body.sourceId ?? '', body.recordId ?? '')
          return Response.json(res, { status: res.statusHttp })
        }
        const res = await store.enqueueFinetuneCorpus(
          body.sourceId ?? '',
          body.recordId ?? '',
          nowSec
        )
        return Response.json(res, { status: res.statusHttp })
      }

      // 7. Admin Read/Ops Endpoints for Kumo Control-Plane Dashboard
      if (url.pathname.startsWith('/v1/admin/')) {
        if (!isAuthorizedAdminRequest(request, url, env)) {
          return Response.json({ error: 'UNAUTHORIZED_ADMIN' }, { status: 401 })
        }

        if (request.method === 'GET' && url.pathname === '/v1/admin/overview') {
          if (!store) {
            return Response.json(signer.getAdminOverview(nowSec))
          }
          const overview = await store.buildAdminOverview({
            nowSec,
            publicKeyPem: signer.publicKeyPem,
            signingKeyMode: signer.signingKeyMode,
            issueLeaseForMissing: (subId, status, periodEnd) =>
              signer.signLeasePayload(subId, status, periodEnd, 72)
          })
          return Response.json(overview)
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/leases/issue') {
          const body = (await request.json()) as {
            subscriptionId?: string
            offlineGraceHours?: number
          }
          if (!body.subscriptionId || !SUBSCRIPTION_ID_RE.test(body.subscriptionId)) {
            return Response.json({ error: 'INVALID_SUBSCRIPTION_ID' }, { status: 400 })
          }
          const graceHours =
            typeof body.offlineGraceHours === 'number' &&
            Number.isInteger(body.offlineGraceHours) &&
            body.offlineGraceHours >= 1 &&
            body.offlineGraceHours <= 168
              ? body.offlineGraceHours
              : 72
          if (!store) {
            try {
              const lease = signer.issueLicenseLease(body.subscriptionId, graceHours)
              return Response.json({ lease, publicKeyPem: signer.publicKeyPem })
            } catch {
              return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
            }
          }
          const sub = await store.getSubscription(body.subscriptionId)
          if (!sub) {
            return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
          }
          const lease = signer.signLeasePayload(
            sub.subscriptionId,
            sub.status,
            sub.currentPeriodEndSec,
            graceHours
          )
          await store.saveIssuedLease(lease, nowSec)
          return Response.json({ lease, publicKeyPem: signer.publicKeyPem })
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/activations/create') {
          const body = (await request.json()) as {
            subscriptionId?: string
            maxSeats?: number
            ttlDays?: number
          }
          if (!body.subscriptionId || !SUBSCRIPTION_ID_RE.test(body.subscriptionId)) {
            return Response.json({ error: 'INVALID_SUBSCRIPTION_ID' }, { status: 400 })
          }
          const maxSeats = Math.min(500, Math.max(1, Math.trunc(body.maxSeats ?? 5)))
          const ttlDays = Math.min(365, Math.max(1, Math.trunc(body.ttlDays ?? 30)))
          if (!store) {
            try {
              const created = signer.issueSeatActivationCode({
                subscriptionId: body.subscriptionId,
                maxSeats,
                ttlDays,
                nowSec
              })
              return Response.json(created, { status: 201 })
            } catch {
              return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
            }
          }
          const sub = await store.getSubscription(body.subscriptionId)
          if (!sub) {
            return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
          }
          const token = generateSeatActivationCodeToken()
          const expiresAtSec = nowSec + ttlDays * 86400
          await store.createSeatActivationCode({
            codeHashSha256: token.codeHashSha256,
            codePrefix: token.codePrefix,
            subscriptionId: sub.subscriptionId,
            maxSeats,
            expiresAtSec,
            createdAtSec: nowSec
          })
          return Response.json(
            {
              activationCode: token.activationCode,
              codePrefix: token.codePrefix,
              subscriptionId: sub.subscriptionId,
              maxSeats,
              expiresAtSec
            },
            { status: 201 }
          )
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/rules/sign') {
          const body = (await request.json()) as {
            version?: string
            channel?: 'stable' | 'canary'
            rulePackJson?: string
          }
          if (!body.version || !SEMVER_RE.test(body.version)) {
            return Response.json({ error: 'INVALID_SEMVER' }, { status: 400 })
          }
          const channel = body.channel === 'canary' ? 'canary' : 'stable'
          const rawJson =
            typeof body.rulePackJson === 'string' && body.rulePackJson.trim().length > 0
              ? body.rulePackJson
              : JSON.stringify({
                  packId: 'clinarc-core-consistency',
                  rulePackVersion: body.version,
                  channel
                })
          const bytes = Buffer.from(rawJson, 'utf8')
          const manifest = signer.signRulePack(body.version, bytes, {
            channel,
            signedAtSec: nowSec
          })
          if (store) {
            await store.saveSignedRulePack(manifest, bytes)
          }
          return Response.json({ manifest }, { status: 201 })
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/ledger/upsert') {
          const body = await request.json()
          if (!validateControlPlaneLedgerEntry(body)) {
            return Response.json({ error: 'INVALID_LEDGER_ENTRY' }, { status: 400 })
          }
          if (!store) {
            signer.upsertLedgerEntry(body)
          } else {
            await store.upsertLedgerEntry(body, nowSec)
          }
          return Response.json({ ok: true, sourceId: body.sourceId })
        }

        return Response.json({ error: 'ADMIN_ROUTE_NOT_FOUND' }, { status: 404 })
      }

      if (request.method === 'GET' && env.ASSETS) {
        return env.ASSETS.fetch(request)
      }

      return Response.json({ error: 'NOT_FOUND' }, { status: 404 })
    }
  }
}

const workerRuntime = createControlPlaneWorker()
export default {
  fetch(request: Request, env: ControlPlaneEnv): Promise<Response> {
    return workerRuntime.fetch(request, env)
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
