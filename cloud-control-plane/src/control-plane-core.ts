import {
  createHmac,
  timingSafeEqual,
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  createHash,
  randomBytes,
  type KeyObject
} from 'node:crypto'
import type { CloudflareD1AndR2Store } from './d1-r2-storage.ts'
import { buildCanonicalRulePackBytes } from './rule-pack-validator.ts'
import { parseStripeSubscriptionEvent, shouldApplyStripeUpdate } from './stripe-events.ts'

// Physically isolated Cloudflare Control-Plane Core + Pinned Ed25519 + Seat Activation + Admin Audit
// Zero document body, zero quotes, zero file paths, zero workstation hostnames.

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled'

export const MAX_FINETUNE_CORPUS_QUEUE_RECORDS = 10_000

export type LicenseRightStatus =
  'PERMITTED' | 'PROHIBITED' | 'REQUIRES_WRITTEN_LICENSE' | 'PENDING_COUNSEL_REVIEW'

export type MinimalEventType =
  | 'LICENSE_CHECK'
  | 'RULE_PACK_SYNC'
  | 'APP_UPDATE_CHECK'
  | 'RULE_STATUS_COUNTER'
  | 'DECISION_COUNTER'

export type MinimalEventStatus =
  | 'OK'
  | 'CONFLICT'
  | 'NEEDS_HUMAN_VERIFICATION'
  | 'INSUFFICIENT_EVIDENCE'
  | 'PARSE_DEGRADED'
  | 'PARSE_FAILED'
  | DecisionOutcomeCode

/**
 * Reviewer decision outcomes counted by DECISION_COUNTER: the action alone or `ACTION.REASON`.
 * Mirrors CLINARC_DECISION_OUTCOME_CODES in the desktop's shared IPC contract; a desktop test keeps
 * the two lists equal.
 */
export const DECISION_OUTCOME_CODES = [
  'ACCEPT_CONFLICT',
  'ACCEPT_CONFLICT.CORRECTION_REQUIRED',
  'ACCEPT_CONFLICT.CLARIFICATION_REQUIRED',
  'RESOLVE_VERIFICATION',
  'RESOLVE_VERIFICATION.VERIFIED_CONSISTENT',
  'RESOLVE_VERIFICATION.VERIFIED_INCONSISTENT',
  'DISMISS_FALSE_POSITIVE',
  'DISMISS_FALSE_POSITIVE.EQUIVALENT_WORDING',
  'DISMISS_FALSE_POSITIVE.UNIT_OR_FORMAT_EQUIVALENT',
  'DISMISS_FALSE_POSITIVE.NOT_APPLICABLE_TO_DOCUMENT',
  'DISMISS_FALSE_POSITIVE.EXTRACTION_ERROR',
  'DISMISS_FALSE_POSITIVE.OTHER',
  'DEFER_WITH_NOTE',
  'DEFER_WITH_NOTE.NEEDS_SPONSOR_INPUT',
  'DEFER_WITH_NOTE.NEEDS_MEDICAL_REVIEW',
  'DEFER_WITH_NOTE.PENDING_AMENDMENT',
  'DEFER_WITH_NOTE.OTHER'
] as const
export type DecisionOutcomeCode = (typeof DECISION_OUTCOME_CODES)[number]

export type { NormalizedStripeSubscriptionEvent as StripeWebhookEvent } from './stripe-events.ts'

export interface SignedLicenseLease {
  readonly subscriptionId: string
  readonly status: SubscriptionStatus
  readonly validUntilSec: number
  readonly offlineGraceUntilSec: number
  readonly signatureBase64: string
}

export interface SignedRulePackManifest {
  readonly version: string
  readonly channel: 'stable' | 'canary'
  readonly sha256: string
  readonly signatureBase64: string
  readonly signedAtSec: number
}

export interface ControlPlaneLedgerEntry {
  readonly sourceId: string
  readonly source: string
  readonly rightsHolder: string
  readonly version: string
  readonly canDownload: LicenseRightStatus
  readonly canProcess: LicenseRightStatus
  readonly canUploadThirdParty: LicenseRightStatus
  readonly canTrain: LicenseRightStatus
  readonly canRedistribute: LicenseRightStatus
  readonly signingRequirementsAndEvidence: string
}

export interface TelemetryAggregateBucket {
  readonly eventType: MinimalEventType
  readonly ruleId: string | null
  readonly status: MinimalEventStatus
  readonly versionId: string
  readonly count: number
}

export interface SubscriptionOverviewRow {
  readonly subscriptionId: string
  readonly customerId: string
  readonly status: SubscriptionStatus
  readonly currentPeriodEndSec: number
  readonly offlineGraceUntilSec: number
  readonly entitlementMode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_OR_INVALID'
  readonly lastLeaseSignaturePrefix: string | null
}

export interface SeatActivationSummaryRow {
  readonly codePrefix: string
  readonly subscriptionId: string
  readonly maxSeats: number
  readonly redeemedSeats: number
  readonly expiresAtSec: number
  readonly revoked: boolean
  readonly createdAtSec: number
}

export interface ActivatedDeviceSeatRow {
  readonly seatId: string
  readonly subscriptionId: string
  readonly deviceFingerprintPrefix: string
  readonly appVersion: string
  readonly activatedAtSec: number
  readonly lastLeaseRefreshSec: number
}

export interface AdminAuditEventRow {
  readonly auditId: number
  readonly actionType: string
  readonly targetId: string
  readonly summary: string
  readonly recordedAtSec: number
}

export interface SeatActivationRequest {
  readonly activationCode: string
  readonly deviceFingerprintSha256: string
  readonly appVersion: string
}

export interface ControlPlaneAdminOverview {
  readonly generatedAtSec: number
  readonly isolationBoundary: {
    readonly productName: 'ClinArc'
    readonly jurisdiction: 'eu'
    readonly storageMode: 'cloudflare-d1-r2' | 'cloudflare-d1' | 'in-memory'
    readonly signingKeyMode: 'pinned-secret' | 'ephemeral-dev'
    readonly d1Database: string
    readonly r2Bucket: string
    readonly documentBodyIngressAllowed: false
    readonly slmCloudInferenceAllowed: false
    readonly slmDefaultEnabled: false
    readonly allowedTelemetryFields: readonly [
      'schemaVersion',
      'eventType',
      'ruleId',
      'status',
      'versionId'
    ]
  }
  readonly releasePolicy: {
    readonly minCompatibleAppVersion: string
    readonly latestAppVersion: string
    readonly offlineGraceHours: number
    readonly publicKeyPem: string
  }
  readonly billingSummary: {
    readonly totalSubscriptions: number
    readonly activeOrTrialingCount: number
    readonly pastDueCount: number
    readonly canceledCount: number
    readonly processedStripeEventsCount: number
  }
  readonly subscriptions: readonly SubscriptionOverviewRow[]
  readonly seatActivations: readonly SeatActivationSummaryRow[]
  readonly activatedSeats: readonly ActivatedDeviceSeatRow[]
  readonly signedRulePacks: readonly SignedRulePackManifest[]
  readonly adminAuditEvents: readonly AdminAuditEventRow[]
  readonly telemetry: {
    readonly acceptedTotal: number
    readonly rejectedTotal: number
    readonly rejectedByReason: Readonly<Record<string, number>>
    readonly buckets: readonly TelemetryAggregateBucket[]
  }
  readonly ledger: {
    readonly entries: readonly ControlPlaneLedgerEntry[]
    readonly finetuneQueueLength: number
    readonly slmGateStatus: 'STAY_RULE_ONLY_DEFAULT'
  }
}

const ALLOWED_MINIMAL_KEYS = new Set([
  'schemaVersion',
  'eventType',
  'ruleId',
  'status',
  'versionId'
])
const ALLOWED_EVENT_TYPES = new Set<MinimalEventType>([
  'LICENSE_CHECK',
  'RULE_PACK_SYNC',
  'APP_UPDATE_CHECK',
  'RULE_STATUS_COUNTER',
  'DECISION_COUNTER'
])
const ALLOWED_DECISION_STATUSES = new Set<string>(DECISION_OUTCOME_CODES)
const ALLOWED_STATUSES = new Set<MinimalEventStatus>([
  'OK',
  'CONFLICT',
  'NEEDS_HUMAN_VERIFICATION',
  'INSUFFICIENT_EVIDENCE',
  'PARSE_DEGRADED',
  'PARSE_FAILED'
])
const ALLOWED_RIGHT_STATUSES = new Set<LicenseRightStatus>([
  'PERMITTED',
  'PROHIBITED',
  'REQUIRES_WRITTEN_LICENSE',
  'PENDING_COUNSEL_REVIEW'
])
const BOUNDED_CODE_RE = /^[A-Z0-9_.-]{1,64}$/
const PATH_LEAK_RE = /(?:\/|\\|\.\.|file:|Users|\s)/i
const ACTIVATION_CODE_RE = /^CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/
const CODE_PREFIX_RE = /^CLINARC-ACT-[A-Z2-9]{4}$/
const SHA256_HEX_RE = /^[a-f0-9]{64}$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
const ACTIVATION_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generatePinnedEd25519KeyPairPem(): {
  readonly privateKeyPem: string
  readonly publicKeyPem: string
} {
  const pair = generateKeyPairSync('ed25519')
  return {
    privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }
}

export function generateSeatActivationCodeToken(): {
  readonly activationCode: string
  readonly codePrefix: string
  readonly codeHashSha256: string
} {
  const bytes = randomBytes(12)
  const chars: string[] = []
  for (let i = 0; i < 12; i += 1) {
    chars.push(ACTIVATION_ALPHABET[bytes[i] % ACTIVATION_ALPHABET.length])
  }
  const g1 = chars.slice(0, 4).join('')
  const g2 = chars.slice(4, 8).join('')
  const g3 = chars.slice(8, 12).join('')
  const activationCode = `CLINARC-ACT-${g1}-${g2}-${g3}`
  return {
    activationCode,
    codePrefix: `CLINARC-ACT-${g1}`,
    codeHashSha256: hashActivationCode(activationCode)
  }
}

export function hashActivationCode(activationCode: string): string {
  return createHash('sha256').update(activationCode.trim().toUpperCase(), 'utf8').digest('hex')
}

export function isValidActivationCodePrefix(prefix: string): boolean {
  return CODE_PREFIX_RE.test(prefix.trim().toUpperCase())
}

export function validateSeatActivationRequest(
  candidate: unknown
): candidate is SeatActivationRequest {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
  const keys = Object.keys(candidate as Record<string, unknown>)
  if (
    keys.some(
      (k) => k !== 'activationCode' && k !== 'deviceFingerprintSha256' && k !== 'appVersion'
    )
  ) {
    return false
  }
  const obj = candidate as Record<string, unknown>
  return (
    typeof obj.activationCode === 'string' &&
    ACTIVATION_CODE_RE.test(obj.activationCode.trim().toUpperCase()) &&
    typeof obj.deviceFingerprintSha256 === 'string' &&
    SHA256_HEX_RE.test(obj.deviceFingerprintSha256) &&
    typeof obj.appVersion === 'string' &&
    SEMVER_RE.test(obj.appVersion)
  )
}

export function normalizeRejectionReasonCode(rawReason: string): string {
  return rawReason.startsWith('FORBIDDEN_FIELD:') ? 'FORBIDDEN_FIELD' : rawReason
}

export function verifyAdminBearerToken(
  authorizationHeader: string | undefined,
  expectedToken: string | undefined
): boolean {
  if (!expectedToken || expectedToken.trim().length < 12) return false
  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) return false
  const candidate = authorizationHeader.slice('Bearer '.length).trim()
  if (!candidate) return false
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest()
  const candidateDigest = createHash('sha256').update(candidate, 'utf8').digest()
  return timingSafeEqual(expectedDigest, candidateDigest)
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  nowSec: number,
  toleranceSec = 300
): boolean {
  if (!signatureHeader || !webhookSecret.trim()) return false
  const parts = signatureHeader.split(',').map((part) => part.trim().split('='))
  const timestamps = parts.filter(([key]) => key === 't').map(([, value]) => value)
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value)
  if (timestamps.length !== 1 || !/^\d+$/.test(timestamps[0] ?? '')) return false
  const t = Number(timestamps[0])
  if (!Number.isSafeInteger(t) || Math.abs(nowSec - t) > toleranceSec) return false
  const expected = createHmac('sha256', webhookSecret).update(`${t}.${rawBody}`, 'utf8').digest()
  return signatures.some((value) => {
    if (!/^[a-fA-F0-9]{64}$/.test(value ?? '')) return false
    return timingSafeEqual(expected, Buffer.from(value, 'hex'))
  })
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
  if (
    typeof obj.eventType !== 'string' ||
    !ALLOWED_EVENT_TYPES.has(obj.eventType as MinimalEventType)
  ) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_EVENT_TYPE' }
  }
  const allowedStatuses: ReadonlySet<string> =
    obj.eventType === 'DECISION_COUNTER' ? ALLOWED_DECISION_STATUSES : ALLOWED_STATUSES
  if (typeof obj.status !== 'string' || !allowedStatuses.has(obj.status)) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_STATUS' }
  }
  if (obj.eventType === 'DECISION_COUNTER' && obj.ruleId === undefined) {
    return { ok: false, statusHttp: 400, reason: 'MISSING_RULE_ID' }
  }
  if (
    typeof obj.versionId !== 'string' ||
    !BOUNDED_CODE_RE.test(obj.versionId) ||
    PATH_LEAK_RE.test(obj.versionId)
  ) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_VERSION_ID' }
  }
  if (
    obj.ruleId !== undefined &&
    (typeof obj.ruleId !== 'string' ||
      !BOUNDED_CODE_RE.test(obj.ruleId) ||
      PATH_LEAK_RE.test(obj.ruleId))
  ) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_RULE_ID' }
  }
  return { ok: true, statusHttp: 202 }
}

export function validateControlPlaneLedgerEntry(
  candidate: unknown
): candidate is ControlPlaneLedgerEntry {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
  const rec = candidate as Record<string, unknown>
  return (
    typeof rec.sourceId === 'string' &&
    BOUNDED_CODE_RE.test(rec.sourceId) &&
    typeof rec.source === 'string' &&
    rec.source.length >= 1 &&
    rec.source.length <= 256 &&
    typeof rec.rightsHolder === 'string' &&
    rec.rightsHolder.length >= 1 &&
    rec.rightsHolder.length <= 256 &&
    typeof rec.version === 'string' &&
    rec.version.length >= 1 &&
    rec.version.length <= 128 &&
    ALLOWED_RIGHT_STATUSES.has(rec.canDownload as LicenseRightStatus) &&
    ALLOWED_RIGHT_STATUSES.has(rec.canProcess as LicenseRightStatus) &&
    ALLOWED_RIGHT_STATUSES.has(rec.canUploadThirdParty as LicenseRightStatus) &&
    ALLOWED_RIGHT_STATUSES.has(rec.canTrain as LicenseRightStatus) &&
    ALLOWED_RIGHT_STATUSES.has(rec.canRedistribute as LicenseRightStatus) &&
    typeof rec.signingRequirementsAndEvidence === 'string' &&
    rec.signingRequirementsAndEvidence.length >= 1 &&
    rec.signingRequirementsAndEvidence.length <= 2000
  )
}

export class MinimalControlPlaneService {
  readonly #processedStripeEvents = new Set<string>()
  readonly #subscriptions = new Map<
    string,
    { customerId: string; status: SubscriptionStatus; currentPeriodEndSec: number }
  >()
  readonly #issuedLeases = new Map<string, SignedLicenseLease>()
  readonly #seatCodes = new Map<
    string,
    {
      codePrefix: string
      subscriptionId: string
      maxSeats: number
      redeemedSeats: number
      expiresAtSec: number
      revoked: boolean
      createdAtSec: number
    }
  >()
  readonly #activatedSeats = new Map<
    string,
    {
      seatId: string
      subscriptionId: string
      deviceFingerprintSha256: string
      appVersion: string
      activatedAtSec: number
      lastLeaseRefreshSec: number
      codeHashSha256: string
    }
  >()
  readonly #adminAuditEvents: AdminAuditEventRow[] = []
  #auditSeq = 0
  readonly #telemetryCountByRule = new Map<string, number>()
  readonly #telemetryBuckets = new Map<string, TelemetryAggregateBucket>()
  readonly #rejectedByReason = new Map<string, number>()
  readonly #ledgerCanTrain = new Map<string, string>()
  readonly #ledgerEntries = new Map<string, ControlPlaneLedgerEntry>()
  readonly #signedRulePacks = new Map<string, SignedRulePackManifest>()
  readonly #rulePackBlobs = new Map<string, Uint8Array>()
  readonly #finetuneQueue = new Set<string>()
  readonly #privateKey: KeyObject
  readonly #publicKey: KeyObject
  readonly #signingKeyMode: 'pinned-secret' | 'ephemeral-dev'
  #rejectedTotal = 0

  constructor(options?: { readonly ed25519PrivateKeyPem?: string }) {
    if (options?.ed25519PrivateKeyPem && options.ed25519PrivateKeyPem.trim().length > 0) {
      const priv = createPrivateKey({
        key: options.ed25519PrivateKeyPem.trim(),
        format: 'pem'
      })
      if (priv.asymmetricKeyType !== 'ed25519') {
        throw new Error('Configured ED25519_PRIVATE_KEY_PEM must be an Ed25519 private key.')
      }
      this.#privateKey = priv
      this.#publicKey = createPublicKey(priv)
      this.#signingKeyMode = 'pinned-secret'
    } else {
      const ephemeral = generateKeyPairSync('ed25519')
      this.#privateKey = ephemeral.privateKey
      this.#publicKey = ephemeral.publicKey
      this.#signingKeyMode = 'ephemeral-dev'
    }
  }

  get signingKeyMode(): 'pinned-secret' | 'ephemeral-dev' {
    return this.#signingKeyMode
  }

  get publicKeyPem(): string {
    return this.#publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }

  recordAdminAuditEvent(input: {
    readonly actionType: string
    readonly targetId: string
    readonly summary: string
    readonly nowSec?: number
  }): void {
    this.#auditSeq += 1
    this.#adminAuditEvents.unshift({
      auditId: this.#auditSeq,
      actionType: input.actionType,
      targetId: input.targetId,
      summary: input.summary,
      recordedAtSec: input.nowSec ?? Math.floor(Date.now() / 1000)
    })
    if (this.#adminAuditEvents.length > 50) {
      this.#adminAuditEvents.length = 50
    }
  }

  signLeasePayload(
    subscriptionId: string,
    status: SubscriptionStatus,
    currentPeriodEndSec: number,
    offlineGraceHours = 72
  ): SignedLicenseLease {
    const validUntilSec = currentPeriodEndSec
    const offlineGraceUntilSec =
      status === 'canceled' ? validUntilSec : validUntilSec + offlineGraceHours * 3600
    const canonical = `${subscriptionId}|${status}|${validUntilSec}|${offlineGraceUntilSec}`
    const sig = sign(null, Buffer.from(canonical, 'utf8'), this.#privateKey)
    return {
      subscriptionId,
      status,
      validUntilSec,
      offlineGraceUntilSec,
      signatureBase64: sig.toString('base64')
    }
  }

  readonly #stripeEventTimes = new Map<string, number>()

  handleStripeWebhook(
    rawBody: string,
    sigHeader: string | undefined,
    secret: string,
    nowSec: number
  ): {
    readonly statusHttp: 200 | 400 | 401
    readonly duplicate?: boolean
    readonly ignored?: boolean
    readonly error?: string
  } {
    if (!verifyStripeWebhookSignature(rawBody, sigHeader, secret, nowSec))
      return { statusHttp: 401 }
    const parsed = parseStripeSubscriptionEvent(rawBody)
    if (!parsed.ok) return { statusHttp: 400, error: parsed.error }
    if ('ignored' in parsed) return { statusHttp: 200, ignored: true }
    const event = parsed.event
    if (this.#processedStripeEvents.has(event.id)) return { statusHttp: 200, duplicate: true }
    const previous = this.#subscriptions.get(event.data.subscriptionId)
    const previousTime = this.#stripeEventTimes.get(event.data.subscriptionId) ?? 0
    if (
      !previous ||
      shouldApplyStripeUpdate(
        { createdSec: event.createdSec, ...event.data },
        { createdSec: previousTime, ...previous }
      )
    ) {
      this.#subscriptions.set(event.data.subscriptionId, {
        customerId: event.data.customerId,
        status: event.data.status,
        currentPeriodEndSec: event.data.currentPeriodEndSec
      })
      this.#stripeEventTimes.set(event.data.subscriptionId, event.createdSec)
    }
    this.#processedStripeEvents.add(event.id)
    return { statusHttp: 200, duplicate: false }
  }

  upsertSubscriptionDirect(input: {
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
  }): void {
    this.#subscriptions.set(input.subscriptionId, {
      customerId: input.customerId,
      status: input.status,
      currentPeriodEndSec: input.currentPeriodEndSec
    })
  }

  getSubscription(subscriptionId: string): {
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
  } | null {
    const subscription = this.#subscriptions.get(subscriptionId)
    return subscription ? { subscriptionId, ...subscription } : null
  }

  refreshActivatedDeviceSeat(input: {
    readonly subscriptionId: string
    readonly seatId: string
    readonly deviceFingerprintSha256: string
    readonly nowSec: number
  }): ReturnType<MinimalControlPlaneService['getSubscription']> {
    const seat = this.#activatedSeats.get(input.seatId)
    if (
      !seat ||
      seat.subscriptionId !== input.subscriptionId ||
      seat.deviceFingerprintSha256 !== input.deviceFingerprintSha256
    )
      return null
    const sub = this.getSubscription(input.subscriptionId)
    if (!sub) return null
    seat.lastLeaseRefreshSec = input.nowSec
    return sub
  }

  issueLicenseLease(subscriptionId: string, offlineGraceHours = 72): SignedLicenseLease {
    const sub = this.#subscriptions.get(subscriptionId)
    if (!sub) throw new Error(`Unknown subscription: ${subscriptionId}`)
    const lease = this.signLeasePayload(
      subscriptionId,
      sub.status,
      sub.currentPeriodEndSec,
      offlineGraceHours
    )
    this.#issuedLeases.set(subscriptionId, lease)
    return lease
  }

  issueSeatActivationCode(input: {
    readonly subscriptionId: string
    readonly maxSeats?: number
    readonly ttlDays?: number
    readonly nowSec?: number
  }): {
    readonly activationCode: string
    readonly codePrefix: string
    readonly subscriptionId: string
    readonly maxSeats: number
    readonly expiresAtSec: number
  } {
    const sub = this.#subscriptions.get(input.subscriptionId)
    if (!sub) throw new Error(`Unknown subscription: ${input.subscriptionId}`)
    const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000)
    const maxSeats = Math.min(500, Math.max(1, Math.trunc(input.maxSeats ?? 5)))
    const ttlDays = Math.min(365, Math.max(1, Math.trunc(input.ttlDays ?? 30)))
    const expiresAtSec = nowSec + ttlDays * 86400
    const token = generateSeatActivationCodeToken()
    this.#seatCodes.set(token.codeHashSha256, {
      codePrefix: token.codePrefix,
      subscriptionId: input.subscriptionId,
      maxSeats,
      redeemedSeats: 0,
      expiresAtSec,
      revoked: false,
      createdAtSec: nowSec
    })
    return {
      activationCode: token.activationCode,
      codePrefix: token.codePrefix,
      subscriptionId: input.subscriptionId,
      maxSeats,
      expiresAtSec
    }
  }

  revokeSeatActivationCode(codePrefix: string): 'REVOKED' | 'NOT_FOUND' | 'AMBIGUOUS' {
    const target = codePrefix.trim().toUpperCase()
    const matching = [...this.#seatCodes.values()].filter((rec) => rec.codePrefix === target)
    if (matching.length === 0) return 'NOT_FOUND'
    if (matching.length !== 1) return 'AMBIGUOUS'
    matching[0].revoked = true
    return 'REVOKED'
  }

  releaseActivatedDeviceSeat(seatId: string): {
    readonly released: boolean
    readonly subscriptionId?: string
    readonly capacityRestored?: boolean
  } {
    const rec = this.#activatedSeats.get(seatId)
    if (!rec) return { released: false }
    this.#activatedSeats.delete(seatId)
    const codeRec = this.#seatCodes.get(rec.codeHashSha256)
    if (codeRec && codeRec.redeemedSeats > 0) {
      codeRec.redeemedSeats -= 1
    }
    return {
      released: true,
      subscriptionId: rec.subscriptionId,
      capacityRestored: Boolean(codeRec)
    }
  }

  redeemSeatActivation(
    req: SeatActivationRequest,
    nowSec = Math.floor(Date.now() / 1000)
  ):
    | {
        readonly ok: true
        readonly statusHttp: 200
        readonly seatId: string
        readonly subscriptionId: string
        readonly lease: SignedLicenseLease
        readonly publicKeyPem: string
        readonly seatsUsed: number
        readonly maxSeats: number
      }
    | {
        readonly ok: false
        readonly statusHttp: 400 | 403 | 404 | 409 | 410
        readonly error: string
      } {
    if (!validateSeatActivationRequest(req)) {
      return { ok: false, statusHttp: 400, error: 'INVALID_ACTIVATION_PAYLOAD' }
    }
    const codeHash = hashActivationCode(req.activationCode)
    const codeRec = this.#seatCodes.get(codeHash)
    if (!codeRec) {
      return { ok: false, statusHttp: 404, error: 'INVALID_ACTIVATION_CODE' }
    }
    if (codeRec.revoked) {
      return { ok: false, statusHttp: 403, error: 'ACTIVATION_CODE_REVOKED' }
    }
    if (nowSec > codeRec.expiresAtSec) {
      return { ok: false, statusHttp: 410, error: 'ACTIVATION_CODE_EXPIRED' }
    }
    const sub = this.#subscriptions.get(codeRec.subscriptionId)
    if (!sub) {
      return { ok: false, statusHttp: 404, error: 'SUBSCRIPTION_NOT_FOUND' }
    }
    if (sub.status !== 'active' && sub.status !== 'trialing') {
      return { ok: false, statusHttp: 403, error: 'SUBSCRIPTION_NOT_ENTITLED' }
    }

    let existingSeatId: string | undefined
    for (const s of this.#activatedSeats.values()) {
      if (
        s.subscriptionId === codeRec.subscriptionId &&
        s.deviceFingerprintSha256 === req.deviceFingerprintSha256
      ) {
        s.appVersion = req.appVersion
        s.lastLeaseRefreshSec = nowSec
        existingSeatId = s.seatId
        break
      }
    }

    let seatId = existingSeatId
    if (!seatId) {
      if (codeRec.redeemedSeats >= codeRec.maxSeats) {
        return { ok: false, statusHttp: 409, error: 'SEAT_LIMIT_EXCEEDED' }
      }
      codeRec.redeemedSeats += 1
      seatId = `seat_${randomBytes(8).toString('hex')}`
      this.#activatedSeats.set(seatId, {
        seatId,
        subscriptionId: codeRec.subscriptionId,
        deviceFingerprintSha256: req.deviceFingerprintSha256,
        appVersion: req.appVersion,
        activatedAtSec: nowSec,
        lastLeaseRefreshSec: nowSec,
        codeHashSha256: codeHash
      })
    }

    const lease = this.issueLicenseLease(codeRec.subscriptionId, 72)
    return {
      ok: true,
      statusHttp: 200,
      seatId,
      subscriptionId: codeRec.subscriptionId,
      lease,
      publicKeyPem: this.publicKeyPem,
      seatsUsed: codeRec.redeemedSeats,
      maxSeats: codeRec.maxSeats
    }
  }

  recordRejectedIngress(rawReason: string): void {
    const safeReason = normalizeRejectionReasonCode(rawReason)
    this.#rejectedTotal += 1
    this.#rejectedByReason.set(safeReason, (this.#rejectedByReason.get(safeReason) ?? 0) + 1)
  }

  ingestMinimalEvent(rawPayload: unknown): {
    readonly statusHttp: 202 | 400
    readonly reason?: string
  } {
    const check = validateMinimalTelemetryAtIngress(rawPayload)
    if (!check.ok) {
      this.recordRejectedIngress(check.reason ?? 'UNKNOWN_INVALID')
      return { statusHttp: 400, reason: check.reason }
    }
    const p = rawPayload as {
      ruleId?: string
      eventType: MinimalEventType
      status: MinimalEventStatus
      versionId: string
    }
    const key = p.ruleId ?? p.eventType
    this.#telemetryCountByRule.set(key, (this.#telemetryCountByRule.get(key) ?? 0) + 1)

    const bucketKey = `${p.eventType}|${p.ruleId ?? '-'}|${p.status}|${p.versionId}`
    const prev = this.#telemetryBuckets.get(bucketKey)
    this.#telemetryBuckets.set(bucketKey, {
      eventType: p.eventType,
      ruleId: p.ruleId ?? null,
      status: p.status,
      versionId: p.versionId,
      count: (prev?.count ?? 0) + 1
    })
    return { statusHttp: 202 }
  }

  registerLedgerSource(sourceId: string, canTrain: string): void {
    this.#ledgerCanTrain.set(sourceId, canTrain)
  }

  upsertLedgerEntry(entry: ControlPlaneLedgerEntry): void {
    if (!validateControlPlaneLedgerEntry(entry)) {
      throw new Error('Invalid 9-field LicenseLedgerEntry')
    }
    this.#ledgerEntries.set(entry.sourceId, entry)
    this.#ledgerCanTrain.set(entry.sourceId, entry.canTrain)
  }

  enqueueFinetuneCorpus(
    sourceId: string,
    recordId: string,
    audit?: Parameters<MinimalControlPlaneService['recordAdminAuditEvent']>[0]
  ): { readonly statusHttp: 200 | 403 | 429 } {
    if (this.#ledgerCanTrain.get(sourceId) !== 'PERMITTED') {
      return { statusHttp: 403 }
    }
    const queueKey = `${sourceId}:${recordId}`
    if (this.#finetuneQueue.has(queueKey)) return { statusHttp: 200 }
    if (this.#finetuneQueue.size >= MAX_FINETUNE_CORPUS_QUEUE_RECORDS) {
      return { statusHttp: 429 }
    }
    this.#finetuneQueue.add(queueKey)
    if (audit) this.recordAdminAuditEvent(audit)
    return { statusHttp: 200 }
  }

  signRulePack(
    version: string,
    packBytes: Buffer | Uint8Array,
    options: { readonly channel?: 'stable' | 'canary'; readonly signedAtSec?: number } = {}
  ): SignedRulePackManifest {
    const buf = Buffer.isBuffer(packBytes) ? packBytes : Buffer.from(packBytes)
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const sig = sign(null, Buffer.from(`${version}|${sha256}`, 'utf8'), this.#privateKey)
    const manifest: SignedRulePackManifest = {
      version,
      channel: options.channel ?? 'stable',
      sha256,
      signatureBase64: sig.toString('base64'),
      signedAtSec: options.signedAtSec ?? Math.floor(Date.now() / 1000)
    }
    this.#signedRulePacks.set(version, manifest)
    this.#rulePackBlobs.set(version, new Uint8Array(buf))
    return manifest
  }

  getRulePackBlob(version: string): {
    readonly manifest: SignedRulePackManifest
    readonly bytes: Uint8Array
  } | null {
    const manifest = this.#signedRulePacks.get(version)
    const bytes = this.#rulePackBlobs.get(version)
    if (!manifest || !bytes) return null
    return { manifest, bytes }
  }

  getAdminOverview(nowSec = Math.floor(Date.now() / 1000)): ControlPlaneAdminOverview {
    if (this.#signedRulePacks.size === 0) {
      this.signRulePack('1.1.0', buildCanonicalRulePackBytes('1.1.0'), {
        channel: 'stable',
        signedAtSec: nowSec
      })
    }

    const subscriptions: SubscriptionOverviewRow[] = []
    let activeOrTrialingCount = 0
    let pastDueCount = 0
    let canceledCount = 0

    for (const [subscriptionId, sub] of this.#subscriptions.entries()) {
      if (sub.status === 'active' || sub.status === 'trialing') activeOrTrialingCount += 1
      else if (sub.status === 'past_due') pastDueCount += 1
      else if (sub.status === 'canceled') canceledCount += 1

      const lease =
        this.#issuedLeases.get(subscriptionId) ?? this.issueLicenseLease(subscriptionId, 72)
      const entitlement = verifyLicenseLeaseOffline(lease, this.publicKeyPem, nowSec)
      subscriptions.push({
        subscriptionId,
        customerId: sub.customerId,
        status: sub.status,
        currentPeriodEndSec: sub.currentPeriodEndSec,
        offlineGraceUntilSec: lease.offlineGraceUntilSec,
        entitlementMode: entitlement.mode,
        lastLeaseSignaturePrefix: lease.signatureBase64.slice(0, 20)
      })
    }

    const rejectedByReason: Record<string, number> = {}
    for (const [k, v] of this.#rejectedByReason.entries()) {
      rejectedByReason[k] = v
    }

    const sortedPacks = Array.from(this.#signedRulePacks.values())
      .reverse()
      .sort((a, b) => b.signedAtSec - a.signedAtSec)

    const seatActivations: SeatActivationSummaryRow[] = Array.from(this.#seatCodes.values()).sort(
      (a, b) => b.createdAtSec - a.createdAtSec
    )

    const activatedSeats: ActivatedDeviceSeatRow[] = Array.from(this.#activatedSeats.values())
      .map((s) => ({
        seatId: s.seatId,
        subscriptionId: s.subscriptionId,
        deviceFingerprintPrefix: s.deviceFingerprintSha256.slice(0, 12),
        appVersion: s.appVersion,
        activatedAtSec: s.activatedAtSec,
        lastLeaseRefreshSec: s.lastLeaseRefreshSec
      }))
      .sort((a, b) => b.lastLeaseRefreshSec - a.lastLeaseRefreshSec)

    return {
      generatedAtSec: nowSec,
      isolationBoundary: {
        productName: 'ClinArc',
        jurisdiction: 'eu',
        storageMode: 'in-memory',
        signingKeyMode: this.#signingKeyMode,
        d1Database: 'clinarc-control-eu',
        r2Bucket: 'clinarc-signed-rule-packs',
        documentBodyIngressAllowed: false,
        slmCloudInferenceAllowed: false,
        slmDefaultEnabled: false,
        allowedTelemetryFields: ['schemaVersion', 'eventType', 'ruleId', 'status', 'versionId']
      },
      releasePolicy: {
        minCompatibleAppVersion: '1.0.0',
        latestAppVersion: '1.4.1',
        offlineGraceHours: 72,
        publicKeyPem: this.publicKeyPem
      },
      billingSummary: {
        totalSubscriptions: subscriptions.length,
        activeOrTrialingCount,
        pastDueCount,
        canceledCount,
        processedStripeEventsCount: this.#processedStripeEvents.size
      },
      subscriptions,
      seatActivations,
      activatedSeats,
      signedRulePacks: sortedPacks,
      adminAuditEvents: [...this.#adminAuditEvents],
      telemetry: {
        acceptedTotal: this.telemetryCount,
        rejectedTotal: this.#rejectedTotal,
        rejectedByReason,
        buckets: Array.from(this.#telemetryBuckets.values()).sort((a, b) => b.count - a.count)
      },
      ledger: {
        entries: Array.from(this.#ledgerEntries.values()),
        finetuneQueueLength: this.#finetuneQueue.size,
        slmGateStatus: 'STAY_RULE_ONLY_DEFAULT'
      }
    }
  }

  get latestStableRulePack(): SignedRulePackManifest | undefined {
    const packs = Array.from(this.#signedRulePacks.values())
      .reverse()
      .sort((a, b) => b.signedAtSec - a.signedAtSec)
    return packs.find((p) => p.channel === 'stable')
  }

  get telemetryCount(): number {
    let sum = 0
    for (const v of this.#telemetryCountByRule.values()) sum += v
    return sum
  }

  get finetuneQueueLength(): number {
    return this.#finetuneQueue.size
  }
}

export function verifyLicenseLeaseOffline(
  lease: SignedLicenseLease,
  publicKeyPem: string,
  nowSec: number
): {
  readonly entitled: boolean
  readonly mode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_OR_INVALID'
} {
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

export function verifySignedRulePackBytes(
  version: string,
  bytes: Uint8Array,
  expectedSha256: string,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  const actualSha256 = createHash('sha256').update(Buffer.from(bytes)).digest('hex')
  if (actualSha256 !== expectedSha256) return false
  return verify(
    null,
    Buffer.from(`${version}|${actualSha256}`, 'utf8'),
    publicKeyPem,
    Buffer.from(signatureBase64, 'base64')
  )
}

export const DEFAULT_LEDGER_SEEDS: readonly ControlPlaneLedgerEntry[] = [
  {
    sourceId: 'CTGOV-V2',
    source: 'ClinicalTrials.gov API v2 Study Metadata & Public Protocol PDFs',
    rightsHolder: 'U.S. National Library of Medicine (NLM) / Study Sponsors',
    version: 'API-v2-2026',
    canDownload: 'PERMITTED',
    canProcess: 'PERMITTED',
    canUploadThirdParty: 'PROHIBITED',
    canTrain: 'PENDING_COUNSEL_REVIEW',
    canRedistribute: 'PROHIBITED',
    signingRequirementsAndEvidence:
      'NLM metadata is public domain; sponsor-uploaded Protocol/SAP PDFs retain sponsor copyright and stay restricted to internal evaluation.'
  },
  {
    sourceId: 'CTIS-EU',
    source: 'EU Clinical Trials Information System (CTIS) Public Portal',
    rightsHolder: 'European Medicines Agency (EMA) / Sponsors',
    version: 'CTIS-2026',
    canDownload: 'PERMITTED',
    canProcess: 'PERMITTED',
    canUploadThirdParty: 'PROHIBITED',
    canTrain: 'PROHIBITED',
    canRedistribute: 'PROHIBITED',
    signingRequirementsAndEvidence:
      'EMA legal notice prohibits commercial redistribution and model weight training on sponsor filings without written authorization.'
  },
  {
    sourceId: 'OPENFDA-SPL',
    source: 'OpenFDA & DailyMed Structured Product Labeling (SPL)',
    rightsHolder: 'U.S. FDA / NLM',
    version: '2026-Q4',
    canDownload: 'PERMITTED',
    canProcess: 'PERMITTED',
    canUploadThirdParty: 'PERMITTED',
    canTrain: 'PERMITTED',
    canRedistribute: 'PERMITTED',
    signingRequirementsAndEvidence: 'CC0 1.0 Universal / U.S. Federal public domain dataset.'
  },
  {
    sourceId: 'PMC-OA-CC0',
    source: 'PubMed Central Open Access Subset (CC0 / CC-BY Clinical Protocols)',
    rightsHolder: 'Individual Authors (CC0 / CC-BY 4.0)',
    version: 'PMC-OA-2026-12',
    canDownload: 'PERMITTED',
    canProcess: 'PERMITTED',
    canUploadThirdParty: 'PERMITTED',
    canTrain: 'PERMITTED',
    canRedistribute: 'PERMITTED',
    signingRequirementsAndEvidence:
      'Filtered strictly to machine-verified CC0 1.0 and CC-BY 4.0 XML/PDF packages with attribution ledger retained.'
  },
  {
    sourceId: 'CDISC-LIB',
    source: 'CDISC Library (ODM / SDTM / Controlled Terminology)',
    rightsHolder: 'Clinical Data Interchange Standards Consortium (CDISC)',
    version: '2026-Q3',
    canDownload: 'REQUIRES_WRITTEN_LICENSE',
    canProcess: 'REQUIRES_WRITTEN_LICENSE',
    canUploadThirdParty: 'PROHIBITED',
    canTrain: 'PROHIBITED',
    canRedistribute: 'REQUIRES_WRITTEN_LICENSE',
    signingRequirementsAndEvidence:
      'CDISC corporate membership required before bundling proprietary CDISC Controlled Terminology tables.'
  },
  {
    sourceId: 'EDC-PROPRIETARY',
    source: 'Medidata Rave ALS & Veeva Vault CDMS Proprietary Specs',
    rightsHolder: 'Dassault Systemes Medidata / Veeva Systems',
    version: 'Rave-ALS-Draft / Veeva-24R3',
    canDownload: 'REQUIRES_WRITTEN_LICENSE',
    canProcess: 'REQUIRES_WRITTEN_LICENSE',
    canUploadThirdParty: 'PROHIBITED',
    canTrain: 'PROHIBITED',
    canRedistribute: 'PROHIBITED',
    signingRequirementsAndEvidence:
      'Partner sandbox agreement required for Tier-3 round-trip verification; ClinArc exports generic CSV/Excel draft specs by default.'
  }
]

export function seedOperationalPreviewState(
  service: MinimalControlPlaneService,
  nowSec = Math.floor(Date.now() / 1000)
): void {
  service.upsertSubscriptionDirect({
    subscriptionId: 'sub_uk_royal_marsden_01',
    customerId: 'cus_uk_rmh_ctu',
    status: 'active',
    currentPeriodEndSec: nowSec + 24 * 86400
  })
  service.upsertSubscriptionDirect({
    subscriptionId: 'sub_uk_oxford_octo_02',
    customerId: 'cus_uk_octo_qa',
    status: 'trialing',
    currentPeriodEndSec: nowSec + 11 * 86400
  })
  service.upsertSubscriptionDirect({
    subscriptionId: 'sub_eu_charite_berlin_03',
    customerId: 'cus_de_charite_ops',
    status: 'past_due',
    currentPeriodEndSec: nowSec - 12 * 3600
  })
  service.upsertSubscriptionDirect({
    subscriptionId: 'sub_uk_legacy_pilot_04',
    customerId: 'cus_uk_legacy_04',
    status: 'canceled',
    currentPeriodEndSec: nowSec - 5 * 86400
  })

  service.issueLicenseLease('sub_uk_royal_marsden_01', 72)
  service.issueLicenseLease('sub_uk_oxford_octo_02', 72)
  service.issueLicenseLease('sub_eu_charite_berlin_03', 72)
  service.issueLicenseLease('sub_uk_legacy_pilot_04', 72)
  const seededCode = service.issueSeatActivationCode({
    subscriptionId: 'sub_uk_royal_marsden_01',
    maxSeats: 10,
    ttlDays: 30,
    nowSec
  })
  service.redeemSeatActivation(
    {
      activationCode: seededCode.activationCode,
      deviceFingerprintSha256: createHash('sha256').update('preview-workstation-01').digest('hex'),
      appVersion: '1.4.1'
    },
    nowSec
  )

  service.signRulePack('1.1.0', buildCanonicalRulePackBytes('1.1.0'), {
    channel: 'stable',
    signedAtSec: nowSec - 7200
  })
  service.signRulePack('1.2.0-rc.1', buildCanonicalRulePackBytes('1.2.0-rc.1'), {
    channel: 'canary',
    signedAtSec: nowSec - 900
  })

  service.recordAdminAuditEvent({
    actionType: 'SIGN_RULE_PACK',
    targetId: 'v1.1.0',
    summary: 'Signed 8-rule core consistency pack (stable)',
    nowSec: nowSec - 7200
  })
  service.recordAdminAuditEvent({
    actionType: 'MINT_SEAT_CODE',
    targetId: seededCode.codePrefix,
    summary: 'Issued 10-seat activation code for sub_uk_royal_marsden_01',
    nowSec
  })

  const sampleEvents: Array<{
    schemaVersion: 1
    eventType: MinimalEventType
    ruleId?: string
    status: MinimalEventStatus
    versionId: string
    repeat: number
  }> = [
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-VISIT-WINDOW-002',
      status: 'CONFLICT',
      versionId: '1.1.0',
      repeat: 19
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-SOA-BODY-FREQ-006',
      status: 'CONFLICT',
      versionId: '1.1.0',
      repeat: 14
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-ICF-INVASIVE-004',
      status: 'NEEDS_HUMAN_VERIFICATION',
      versionId: '1.1.0',
      repeat: 11
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-SOA-FOOTNOTE-003',
      status: 'INSUFFICIENT_EVIDENCE',
      versionId: '1.1.0',
      repeat: 6
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-PARSE-GATE-001',
      status: 'PARSE_DEGRADED',
      versionId: '1.1.0',
      repeat: 3
    },
    {
      schemaVersion: 1,
      eventType: 'LICENSE_CHECK',
      status: 'OK',
      versionId: '1.4.1',
      repeat: 42
    }
  ]

  for (const item of sampleEvents) {
    for (let i = 0; i < item.repeat; i += 1) {
      service.ingestMinimalEvent({
        schemaVersion: item.schemaVersion,
        eventType: item.eventType,
        ...(item.ruleId ? { ruleId: item.ruleId } : {}),
        status: item.status,
        versionId: item.versionId
      })
    }
  }

  service.ingestMinimalEvent({
    schemaVersion: 1,
    eventType: 'RULE_STATUS_COUNTER',
    status: 'CONFLICT',
    versionId: '1.1.0',
    verbatimQuote: 'REDACTED_SHOULD_BLOCK'
  })
  service.ingestMinimalEvent({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '/Users/investigator/Protocol.docx'
  })

  for (const entry of DEFAULT_LEDGER_SEEDS) {
    service.upsertLedgerEntry(entry)
  }

  service.enqueueFinetuneCorpus('PMC-OA-CC0', 'PMC1092841')
  service.enqueueFinetuneCorpus('OPENFDA-SPL', 'SPL-2026-0042')
}

export async function seedD1AndR2OperationalPreviewState(
  store: CloudflareD1AndR2Store,
  signer: MinimalControlPlaneService,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<void> {
  const subs: Array<{
    subscriptionId: string
    customerId: string
    status: SubscriptionStatus
    currentPeriodEndSec: number
  }> = [
    {
      subscriptionId: 'sub_uk_royal_marsden_01',
      customerId: 'cus_uk_rmh_ctu',
      status: 'active',
      currentPeriodEndSec: nowSec + 24 * 86400
    },
    {
      subscriptionId: 'sub_uk_oxford_octo_02',
      customerId: 'cus_uk_octo_qa',
      status: 'trialing',
      currentPeriodEndSec: nowSec + 11 * 86400
    },
    {
      subscriptionId: 'sub_eu_charite_berlin_03',
      customerId: 'cus_de_charite_ops',
      status: 'past_due',
      currentPeriodEndSec: nowSec - 12 * 3600
    },
    {
      subscriptionId: 'sub_uk_legacy_pilot_04',
      customerId: 'cus_uk_legacy_04',
      status: 'canceled',
      currentPeriodEndSec: nowSec - 5 * 86400
    }
  ]

  for (const s of subs) {
    await store.upsertSubscription({ ...s, nowSec })
    const lease = signer.signLeasePayload(s.subscriptionId, s.status, s.currentPeriodEndSec, 72)
    await store.saveIssuedLease(lease, nowSec)
  }

  const seedCode = generateSeatActivationCodeToken()
  await store.createSeatActivationCode({
    codeHashSha256: seedCode.codeHashSha256,
    codePrefix: seedCode.codePrefix,
    subscriptionId: 'sub_uk_royal_marsden_01',
    maxSeats: 10,
    expiresAtSec: nowSec + 30 * 86400,
    createdAtSec: nowSec
  })
  await store.redeemSeatActivationCode({
    codeHashSha256: seedCode.codeHashSha256,
    seatIdCandidate: 'seat_rmh_preview_01',
    deviceFingerprintSha256: createHash('sha256').update('preview-d1-workstation-01').digest('hex'),
    appVersion: '1.4.1',
    nowSec
  })

  const stableBytes = buildCanonicalRulePackBytes('1.1.0')
  const stableManifest = signer.signRulePack('1.1.0', stableBytes, {
    channel: 'stable',
    signedAtSec: nowSec - 7200
  })
  await store.saveSignedRulePack(stableManifest, stableBytes)

  const canaryBytes = buildCanonicalRulePackBytes('1.2.0-rc.1')
  const canaryManifest = signer.signRulePack('1.2.0-rc.1', canaryBytes, {
    channel: 'canary',
    signedAtSec: nowSec - 900
  })
  await store.saveSignedRulePack(canaryManifest, canaryBytes)

  await store.recordAdminAuditEvent({
    actionType: 'SIGN_RULE_PACK',
    targetId: 'v1.1.0',
    summary: 'Signed 8-rule core consistency pack to EU R2 (stable)',
    nowSec: nowSec - 7200
  })
  await store.recordAdminAuditEvent({
    actionType: 'MINT_SEAT_CODE',
    targetId: seedCode.codePrefix,
    summary: 'Issued 10-seat activation code for sub_uk_royal_marsden_01',
    nowSec
  })

  const telemetrySeed: Array<{
    eventType: MinimalEventType
    ruleId?: string
    status: MinimalEventStatus
    versionId: string
    repeat: number
  }> = [
    {
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-VISIT-WINDOW-002',
      status: 'CONFLICT',
      versionId: '1.1.0',
      repeat: 19
    },
    {
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-SOA-BODY-FREQ-006',
      status: 'CONFLICT',
      versionId: '1.1.0',
      repeat: 14
    },
    {
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-ICF-INVASIVE-004',
      status: 'NEEDS_HUMAN_VERIFICATION',
      versionId: '1.1.0',
      repeat: 11
    },
    { eventType: 'LICENSE_CHECK', status: 'OK', versionId: '1.4.1', repeat: 42 }
  ]
  for (const item of telemetrySeed) {
    for (let i = 0; i < item.repeat; i += 1) {
      await store.recordMinimalEvent({
        eventType: item.eventType,
        ruleId: item.ruleId,
        status: item.status,
        versionId: item.versionId,
        nowSec
      })
    }
  }
  await store.recordRejectedIngress('FORBIDDEN_FIELD')
  await store.recordRejectedIngress('INVALID_VERSION_ID')

  for (const entry of DEFAULT_LEDGER_SEEDS) {
    await store.upsertLedgerEntry(entry, nowSec)
  }
  await store.enqueueFinetuneCorpus('PMC-OA-CC0', 'PMC1092841', nowSec)
  await store.enqueueFinetuneCorpus('OPENFDA-SPL', 'SPL-2026-0042', nowSec)
}
