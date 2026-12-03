import {
  MinimalControlPlaneService,
  validateControlPlaneLedgerEntry,
  validateMinimalTelemetryAtIngress,
  verifyAdminBearerToken,
  verifyLicenseLeaseOffline,
  type SignedLicenseLease
} from './control-plane-core.ts'

// Stateless Cloudflare Worker HTTP Router + Admin Ops API + Desktop Control-Plane Client Helpers

export interface StaticAssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface ControlPlaneEnv {
  readonly STRIPE_WEBHOOK_SECRET?: string
  readonly CONTROL_PLANE_ADMIN_TOKEN?: string
  readonly ALLOW_LOCAL_PREVIEW_NO_AUTH?: '0' | '1'
  readonly ASSETS?: StaticAssetFetcher
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
const SUBSCRIPTION_ID_RE = /^[a-zA-Z0-9_.-]{3,96}$/

function isAuthorizedAdminRequest(request: Request, url: URL, env: ControlPlaneEnv): boolean {
  const authHeader = request.headers.get('authorization') ?? undefined
  if (verifyAdminBearerToken(authHeader, env.CONTROL_PLANE_ADMIN_TOKEN)) {
    return true
  }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  return env.ALLOW_LOCAL_PREVIEW_NO_AUTH === '1' && isLoopback && !env.CONTROL_PLANE_ADMIN_TOKEN
}

export function createControlPlaneWorker(service = new MinimalControlPlaneService()) {
  return {
    service,
    async fetch(request: Request, env: ControlPlaneEnv = {}): Promise<Response> {
      const url = new URL(request.url)

      if (request.method === 'GET' && url.pathname === '/healthz') {
        return Response.json({ ok: true, service: 'clinarc-control-plane', jurisdiction: 'eu-uk' })
      }

      if (request.method === 'POST' && url.pathname === '/v1/webhooks/stripe') {
        const rawBody = await request.text()
        const sig = request.headers.get('stripe-signature') ?? undefined
        const secret = env.STRIPE_WEBHOOK_SECRET ?? ''
        const res = service.handleStripeWebhook(rawBody, sig, secret, Math.floor(Date.now() / 1000))
        return Response.json(res, { status: res.statusHttp })
      }

      if (request.method === 'POST' && url.pathname === '/v1/licenses/refresh') {
        const body = (await request.json()) as { subscriptionId?: string }
        if (!body.subscriptionId) {
          return Response.json({ error: 'MISSING_SUBSCRIPTION_ID' }, { status: 400 })
        }
        try {
          const lease = service.issueLicenseLease(body.subscriptionId, 72)
          return Response.json({ lease, publicKeyPem: service.publicKeyPem })
        } catch {
          return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
        }
      }

      if (request.method === 'POST' && url.pathname === '/v1/events/minimal') {
        const rawText = await request.text()
        if (rawText.length > 2048) {
          service.recordRejectedIngress('PAYLOAD_TOO_LARGE')
          return Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 400 })
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(rawText)
        } catch {
          service.recordRejectedIngress('INVALID_JSON')
          return Response.json({ error: 'INVALID_JSON' }, { status: 400 })
        }
        const out = service.ingestMinimalEvent(parsed)
        return Response.json(out, { status: out.statusHttp })
      }

      if (request.method === 'GET' && url.pathname === '/v1/updates/manifest') {
        const signed =
          service.latestStableRulePack ??
          service.signRulePack('1.0.0', Buffer.from('clinarc-core-consistency@1.0.0'))
        return Response.json({
          minCompatibleAppVersion: '1.0.0',
          latestAppVersion: '1.4.1',
          rulePack: signed
        })
      }

      if (request.method === 'POST' && url.pathname === '/v1/public-trials/finetune-export') {
        const body = (await request.json()) as { sourceId?: string; recordId?: string }
        const res = service.enqueueFinetuneCorpus(body.sourceId ?? '', body.recordId ?? '')
        return Response.json(res, { status: res.statusHttp })
      }

      // Admin Read/Ops Endpoints for the Kumo Control-Plane Dashboard
      if (url.pathname.startsWith('/v1/admin/')) {
        if (!isAuthorizedAdminRequest(request, url, env)) {
          return Response.json({ error: 'UNAUTHORIZED_ADMIN' }, { status: 401 })
        }

        if (request.method === 'GET' && url.pathname === '/v1/admin/overview') {
          return Response.json(service.getAdminOverview(Math.floor(Date.now() / 1000)))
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
          try {
            const lease = service.issueLicenseLease(body.subscriptionId, graceHours)
            return Response.json({ lease, publicKeyPem: service.publicKeyPem })
          } catch {
            return Response.json({ error: 'SUBSCRIPTION_NOT_FOUND' }, { status: 404 })
          }
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/rules/sign') {
          const body = (await request.json()) as {
            version?: string
            channel?: 'stable' | 'canary'
            bundleDigestSeed?: string
          }
          if (!body.version || !SEMVER_RE.test(body.version)) {
            return Response.json({ error: 'INVALID_SEMVER' }, { status: 400 })
          }
          const channel = body.channel === 'canary' ? 'canary' : 'stable'
          const seed =
            typeof body.bundleDigestSeed === 'string' && body.bundleDigestSeed.length <= 128
              ? body.bundleDigestSeed
              : `clinarc-core-consistency@${body.version}`
          const manifest = service.signRulePack(body.version, Buffer.from(seed, 'utf8'), {
            channel,
            signedAtSec: Math.floor(Date.now() / 1000)
          })
          return Response.json({ manifest }, { status: 201 })
        }

        if (request.method === 'POST' && url.pathname === '/v1/admin/ledger/upsert') {
          const body = await request.json()
          if (!validateControlPlaneLedgerEntry(body)) {
            return Response.json({ error: 'INVALID_LEDGER_ENTRY' }, { status: 400 })
          }
          service.upsertLedgerEntry(body)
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

// Desktop-side minimal client with pre-send schema guard & offline grace fallback
export class ClinArcControlPlaneClient {
  readonly #baseOrigin: string
  readonly #fetchFn: typeof fetch
  #cachedLease?: SignedLicenseLease
  #cachedPublicKeyPem?: string

  constructor(options: { baseOrigin: string; fetchFn?: typeof fetch }) {
    const parsed = new URL(options.baseOrigin)
    if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('Control-plane origin must use HTTPS.')
    }
    this.#baseOrigin = parsed.origin
    this.#fetchFn = options.fetchFn ?? fetch
  }

  cacheOfflineLease(lease: SignedLicenseLease, publicKeyPem: string): void {
    this.#cachedLease = lease
    this.#cachedPublicKeyPem = publicKeyPem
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
