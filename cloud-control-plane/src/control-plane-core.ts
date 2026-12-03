import { createHmac, timingSafeEqual, generateKeyPairSync, sign, verify, createHash } from 'node:crypto'

// Physically isolated Cloudflare Control-Plane Core + Desktop Minimal Client
// Zero document body, zero quotes, zero file paths.

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled'

export type LicenseRightStatus =
  | 'PERMITTED'
  | 'PROHIBITED'
  | 'REQUIRES_WRITTEN_LICENSE'
  | 'PENDING_COUNSEL_REVIEW'

export type MinimalEventType =
  | 'LICENSE_CHECK'
  | 'RULE_PACK_SYNC'
  | 'APP_UPDATE_CHECK'
  | 'RULE_STATUS_COUNTER'

export type MinimalEventStatus =
  | 'OK'
  | 'CONFLICT'
  | 'NEEDS_HUMAN_VERIFICATION'
  | 'INSUFFICIENT_EVIDENCE'
  | 'PARSE_DEGRADED'
  | 'PARSE_FAILED'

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

export interface ControlPlaneAdminOverview {
  readonly generatedAtSec: number
  readonly isolationBoundary: {
    readonly productName: 'ClinArc'
    readonly jurisdiction: 'eu-uk'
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
  readonly signedRulePacks: readonly SignedRulePackManifest[]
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

const ALLOWED_MINIMAL_KEYS = new Set(['schemaVersion', 'eventType', 'ruleId', 'status', 'versionId'])
const ALLOWED_EVENT_TYPES = new Set<MinimalEventType>([
  'LICENSE_CHECK',
  'RULE_PACK_SYNC',
  'APP_UPDATE_CHECK',
  'RULE_STATUS_COUNTER'
])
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
  if (typeof obj.eventType !== 'string' || !ALLOWED_EVENT_TYPES.has(obj.eventType as MinimalEventType)) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_EVENT_TYPE' }
  }
  if (typeof obj.status !== 'string' || !ALLOWED_STATUSES.has(obj.status as MinimalEventStatus)) {
    return { ok: false, statusHttp: 400, reason: 'INVALID_STATUS' }
  }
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

export function validateControlPlaneLedgerEntry(candidate: unknown): candidate is ControlPlaneLedgerEntry {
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
  readonly #telemetryCountByRule = new Map<string, number>()
  readonly #telemetryBuckets = new Map<string, TelemetryAggregateBucket>()
  readonly #rejectedByReason = new Map<string, number>()
  readonly #ledgerCanTrain = new Map<string, string>()
  readonly #ledgerEntries = new Map<string, ControlPlaneLedgerEntry>()
  readonly #signedRulePacks = new Map<string, SignedRulePackManifest>()
  readonly #finetuneQueue: string[] = []
  readonly #ed25519 = generateKeyPairSync('ed25519')
  #rejectedTotal = 0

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

  issueLicenseLease(subscriptionId: string, offlineGraceHours = 72): SignedLicenseLease {
    const sub = this.#subscriptions.get(subscriptionId)
    if (!sub) throw new Error(`Unknown subscription: ${subscriptionId}`)
    const validUntilSec = sub.currentPeriodEndSec
    const offlineGraceUntilSec =
      sub.status === 'canceled' ? validUntilSec : validUntilSec + offlineGraceHours * 3600
    const canonical = `${subscriptionId}|${sub.status}|${validUntilSec}|${offlineGraceUntilSec}`
    const sig = sign(null, Buffer.from(canonical, 'utf8'), this.#ed25519.privateKey)
    const lease: SignedLicenseLease = {
      subscriptionId,
      status: sub.status,
      validUntilSec,
      offlineGraceUntilSec,
      signatureBase64: sig.toString('base64')
    }
    this.#issuedLeases.set(subscriptionId, lease)
    return lease
  }

  recordRejectedIngress(rawReason: string): void {
    // Normalize dynamic key names so arbitrary caller strings never enter admin metrics.
    const safeReason = rawReason.startsWith('FORBIDDEN_FIELD:') ? 'FORBIDDEN_FIELD' : rawReason
    this.#rejectedTotal += 1
    this.#rejectedByReason.set(safeReason, (this.#rejectedByReason.get(safeReason) ?? 0) + 1)
  }

  ingestMinimalEvent(rawPayload: unknown): { readonly statusHttp: 202 | 400; readonly reason?: string } {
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

  enqueueFinetuneCorpus(sourceId: string, recordId: string): { readonly statusHttp: 200 | 403 } {
    if (this.#ledgerCanTrain.get(sourceId) !== 'PERMITTED') {
      return { statusHttp: 403 }
    }
    this.#finetuneQueue.push(`${sourceId}:${recordId}`)
    return { statusHttp: 200 }
  }

  signRulePack(
    version: string,
    packBytes: Buffer,
    options: { readonly channel?: 'stable' | 'canary'; readonly signedAtSec?: number } = {}
  ): SignedRulePackManifest {
    const sha256 = createHash('sha256').update(packBytes).digest('hex')
    const sig = sign(null, Buffer.from(`${version}|${sha256}`, 'utf8'), this.#ed25519.privateKey)
    const manifest: SignedRulePackManifest = {
      version,
      channel: options.channel ?? 'stable',
      sha256,
      signatureBase64: sig.toString('base64'),
      signedAtSec: options.signedAtSec ?? Math.floor(Date.now() / 1000)
    }
    this.#signedRulePacks.set(version, manifest)
    return manifest
  }

  getAdminOverview(nowSec = Math.floor(Date.now() / 1000)): ControlPlaneAdminOverview {
    if (this.#signedRulePacks.size === 0) {
      this.signRulePack('1.0.0', Buffer.from('clinarc-core-consistency@1.0.0'), {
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

      const lease = this.#issuedLeases.get(subscriptionId) ?? this.issueLicenseLease(subscriptionId, 72)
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

    const sortedPacks = Array.from(this.#signedRulePacks.values()).sort(
      (a, b) => b.signedAtSec - a.signedAtSec
    )
    const latestStable = sortedPacks.find((p) => p.channel === 'stable') ?? sortedPacks[0]

    return {
      generatedAtSec: nowSec,
      isolationBoundary: {
        productName: 'ClinArc',
        jurisdiction: 'eu-uk',
        d1Database: 'clinarc-control-uk',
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
      signedRulePacks: sortedPacks,
      telemetry: {
        acceptedTotal: this.telemetryCount,
        rejectedTotal: this.#rejectedTotal,
        rejectedByReason,
        buckets: Array.from(this.#telemetryBuckets.values()).sort((a, b) => b.count - a.count)
      },
      ledger: {
        entries: Array.from(this.#ledgerEntries.values()),
        finetuneQueueLength: this.#finetuneQueue.length,
        slmGateStatus: 'STAY_RULE_ONLY_DEFAULT'
      }
    }
  }

  get latestStableRulePack(): SignedRulePackManifest | undefined {
    const packs = Array.from(this.#signedRulePacks.values()).sort((a, b) => b.signedAtSec - a.signedAtSec)
    return packs.find((p) => p.channel === 'stable') ?? packs[0]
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

  service.signRulePack('1.0.0', Buffer.from('clinarc-core-consistency@1.0.0'), {
    channel: 'stable',
    signedAtSec: nowSec - 7200
  })
  service.signRulePack('1.1.0-rc.1', Buffer.from('clinarc-core-consistency@1.1.0-rc.1'), {
    channel: 'canary',
    signedAtSec: nowSec - 900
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
      versionId: '1.0.0',
      repeat: 19
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-SOA-PROC-001',
      status: 'CONFLICT',
      versionId: '1.0.0',
      repeat: 14
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-ICF-INVASIVE-004',
      status: 'NEEDS_HUMAN_VERIFICATION',
      versionId: '1.0.0',
      repeat: 11
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-SOA-FOOTNOTE-003',
      status: 'INSUFFICIENT_EVIDENCE',
      versionId: '1.0.0',
      repeat: 6
    },
    {
      schemaVersion: 1,
      eventType: 'RULE_STATUS_COUNTER',
      ruleId: 'CA-PARSE-INTEGRITY-000',
      status: 'PARSE_DEGRADED',
      versionId: '1.0.0',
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

  // Record two blocked ingress attempts so schema-guard counters are visible in ops preview
  service.ingestMinimalEvent({
    schemaVersion: 1,
    eventType: 'RULE_STATUS_COUNTER',
    status: 'CONFLICT',
    versionId: '1.0.0',
    verbatimQuote: 'REDACTED_SHOULD_BLOCK'
  })
  service.ingestMinimalEvent({
    schemaVersion: 1,
    eventType: 'LICENSE_CHECK',
    status: 'OK',
    versionId: '/Users/investigator/Protocol.docx'
  })

  const ledgerSeeds: ControlPlaneLedgerEntry[] = [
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

  for (const entry of ledgerSeeds) {
    service.upsertLedgerEntry(entry)
  }

  service.enqueueFinetuneCorpus('PMC-OA-CC0', 'PMC1092841')
  service.enqueueFinetuneCorpus('OPENFDA-SPL', 'SPL-2026-0042')
}
