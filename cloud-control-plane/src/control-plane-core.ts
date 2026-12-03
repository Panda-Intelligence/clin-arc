import { createHmac, timingSafeEqual, generateKeyPairSync, sign, verify, createHash } from 'node:crypto'

// Physically isolated Cloudflare Control-Plane Core + Desktop Minimal Client
// Zero document body, zero quotes, zero file paths.

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled'

export interface StripeWebhookEvent {
  readonly id: string
  readonly type:
    | 'checkout.session.completed'
    | 'invoice.paid'
    | 'customer.subscription.updated'
    | 'customer.subscription.deleted'
  readonly data: {
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
  }
}

export interface SignedLicenseLease {
  readonly subscriptionId: string
  readonly status: SubscriptionStatus
  readonly validUntilSec: number
  readonly offlineGraceUntilSec: number
  readonly signatureBase64: string
}

const ALLOWED_MINIMAL_KEYS = new Set(['schemaVersion', 'eventType', 'ruleId', 'status', 'versionId'])
const BOUNDED_CODE_RE = /^[A-Z0-9_.-]{1,64}$/
const PATH_LEAK_RE = /(?:\/|\\|\.\.|file:|Users|\s)/i

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  nowSec: number,
  toleranceSec = 300
): boolean {
  if (!signatureHeader) return false
  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => {
      const idx = kv.indexOf('=')
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ['', '']
    })
  )
  const t = Number.parseInt(parts.t ?? '', 10)
  const v1 = parts.v1 ?? ''
  if (!Number.isFinite(t) || !v1 || Math.abs(nowSec - t) > toleranceSec) return false

  const expectedHex = createHmac('sha256', webhookSecret)
    .update(`${t}.${rawBody}`, 'utf8')
    .digest('hex')
  const a = Buffer.from(expectedHex, 'utf8')
  const b = Buffer.from(v1, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function validateMinimalTelemetryAtIngress(payload: unknown): {
  readonly ok: boolean
  readonly statusHttp: 202 | 400
  readonly reason?: string
} {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, statusHttp: 400, reason: 'NOT_OBJECT' }
  }
  const obj = payload as Record<string, unknown>
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_MINIMAL_KEYS.has(k)) {
      return { ok: false, statusHttp: 400, reason: `FORBIDDEN_FIELD:${k}` }
    }
  }
  if (obj.schemaVersion !== 1) return { ok: false, statusHttp: 400, reason: 'BAD_SCHEMA_VERSION' }
  if (typeof obj.versionId !== 'string' || !BOUNDED_CODE_RE.test(obj.versionId) || PATH_LEAK_RE.test(obj.versionId)) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_VERSION_ID' }
  }
  if (
    obj.ruleId !== undefined &&
    (typeof obj.ruleId !== 'string' || !BOUNDED_CODE_RE.test(obj.ruleId) || PATH_LEAK_RE.test(obj.ruleId))
  ) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_RULE_ID' }
  }
  return { ok: true, statusHttp: 202 }
}

export class MinimalControlPlaneService {
  readonly #processedStripeEvents = new Set<string>()
  readonly #subscriptions = new Map<
    string,
    { customerId: string; status: SubscriptionStatus; currentPeriodEndSec: number }
  >()
  readonly #telemetryCountByRule = new Map<string, number>()
  readonly #ledgerCanTrain = new Map<string, string>()
  readonly #finetuneQueue: string[] = []
  readonly #ed25519 = generateKeyPairSync('ed25519')

  get publicKeyPem(): string {
    return this.#ed25519.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }

  handleStripeWebhook(
    rawBody: string,
    sigHeader: string | undefined,
    secret: string,
    nowSec: number
  ): { readonly statusHttp: 200 | 401; readonly duplicate?: boolean } {
    if (!verifyStripeWebhookSignature(rawBody, sigHeader, secret, nowSec)) {
      return { statusHttp: 401 }
    }
    const event = JSON.parse(rawBody) as StripeWebhookEvent
    if (this.#processedStripeEvents.has(event.id)) {
      return { statusHttp: 200, duplicate: true }
    }
    this.#processedStripeEvents.add(event.id)
    this.#subscriptions.set(event.data.subscriptionId, {
      customerId: event.data.customerId,
      status: event.data.status,
      currentPeriodEndSec: event.data.currentPeriodEndSec
    })
    return { statusHttp: 200, duplicate: false }
  }

  issueLicenseLease(subscriptionId: string, offlineGraceHours = 72): SignedLicenseLease {
    const sub = this.#subscriptions.get(subscriptionId)
    if (!sub) throw new Error(`Unknown subscription: ${subscriptionId}`)
    const validUntilSec = sub.currentPeriodEndSec
    const offlineGraceUntilSec =
      sub.status === 'canceled' ? validUntilSec : validUntilSec + offlineGraceHours * 3600
    const canonical = `${subscriptionId}|${sub.status}|${validUntilSec}|${offlineGraceUntilSec}`
    const sig = sign(null, Buffer.from(canonical, 'utf8'), this.#ed25519.privateKey)
    return {
      subscriptionId,
      status: sub.status,
      validUntilSec,
      offlineGraceUntilSec,
      signatureBase64: sig.toString('base64')
    }
  }

  ingestMinimalEvent(rawPayload: unknown): { readonly statusHttp: 202 | 400; readonly reason?: string } {
    const check = validateMinimalTelemetryAtIngress(rawPayload)
    if (!check.ok) return { statusHttp: 400, reason: check.reason }
    const p = rawPayload as { ruleId?: string; eventType: string }
    const key = p.ruleId ?? p.eventType
    this.#telemetryCountByRule.set(key, (this.#telemetryCountByRule.get(key) ?? 0) + 1)
    return { statusHttp: 202 }
  }

  registerLedgerSource(sourceId: string, canTrain: string): void {
    this.#ledgerCanTrain.set(sourceId, canTrain)
  }

  enqueueFinetuneCorpus(sourceId: string, recordId: string): { readonly statusHttp: 200 | 403 } {
    if (this.#ledgerCanTrain.get(sourceId) !== 'PERMITTED') {
      return { statusHttp: 403 }
    }
    this.#finetuneQueue.push(`${sourceId}:${recordId}`)
    return { statusHttp: 200 }
  }

  signRulePack(version: string, packBytes: Buffer): {
    readonly version: string
    readonly sha256: string
    readonly signatureBase64: string
  } {
    const sha256 = createHash('sha256').update(packBytes).digest('hex')
    const sig = sign(null, Buffer.from(`${version}|${sha256}`, 'utf8'), this.#ed25519.privateKey)
    return { version, sha256, signatureBase64: sig.toString('base64') }
  }

  get telemetryCount(): number {
    let sum = 0
    for (const v of this.#telemetryCountByRule.values()) sum += v
    return sum
  }

  get finetuneQueueLength(): number {
    return this.#finetuneQueue.length
  }
}

export function verifyLicenseLeaseOffline(
  lease: SignedLicenseLease,
  publicKeyPem: string,
  nowSec: number
): { readonly entitled: boolean; readonly mode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_OR_INVALID' } {
  const canonical = `${lease.subscriptionId}|${lease.status}|${lease.validUntilSec}|${lease.offlineGraceUntilSec}`
  const sigValid = verify(
    null,
    Buffer.from(canonical, 'utf8'),
    publicKeyPem,
    Buffer.from(lease.signatureBase64, 'base64')
  )
  if (!sigValid || lease.status === 'canceled') {
    return { entitled: false, mode: 'EXPIRED_OR_INVALID' }
  }
  if (nowSec <= lease.validUntilSec) {
    return { entitled: true, mode: 'ACTIVE' }
  }
  if (nowSec <= lease.offlineGraceUntilSec) {
    return { entitled: true, mode: 'OFFLINE_GRACE' }
  }
  return { entitled: false, mode: 'EXPIRED_OR_INVALID' }
}
