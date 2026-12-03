import {
  MinimalControlPlaneService,
  validateMinimalTelemetryAtIngress,
  verifyLicenseLeaseOffline,
  type SignedLicenseLease
} from './control-plane-core.ts'

// Stateless Cloudflare Worker HTTP Router + Desktop Control-Plane Client Helpers

export interface ControlPlaneEnv {
  readonly STRIPE_WEBHOOK_SECRET?: string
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
          return Response.json({ error: 'PAYLOAD_TOO_LARGE' }, { status: 400 })
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(rawText)
        } catch {
          return Response.json({ error: 'INVALID_JSON' }, { status: 400 })
        }
        const out = service.ingestMinimalEvent(parsed)
        return Response.json(out, { status: out.statusHttp })
      }

      if (request.method === 'GET' && url.pathname === '/v1/updates/manifest') {
        const signed = service.signRulePack('1.0.0', Buffer.from('clinarc-core-consistency@1.0.0'))
        return Response.json({
          minCompatibleAppVersion: '1.0.0',
          latestAppVersion: '1.0.0',
          rulePack: signed
        })
      }

      if (request.method === 'POST' && url.pathname === '/v1/public-trials/finetune-export') {
        const body = (await request.json()) as { sourceId?: string; recordId?: string }
        const res = service.enqueueFinetuneCorpus(body.sourceId ?? '', body.recordId ?? '')
        return Response.json(res, { status: res.statusHttp })
      }

      return Response.json({ error: 'NOT_FOUND' }, { status: 404 })
    }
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
