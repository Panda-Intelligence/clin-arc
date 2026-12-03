import type {
  ControlPlaneAdminOverview,
  ControlPlaneLedgerEntry,
  LicenseRightStatus,
  MinimalEventStatus,
  MinimalEventType,
  SeatActivationSummaryRow,
  SignedLicenseLease,
  SignedRulePackManifest,
  SubscriptionOverviewRow,
  SubscriptionStatus,
  TelemetryAggregateBucket
} from './control-plane-core.ts'
import { verifyLicenseLeaseOffline } from './control-plane-core.ts'

// Worker-standard Cloudflare D1 & R2 minimal binding interfaces (zero Node-only runtime APIs)

export interface D1RunResult {
  readonly success: boolean
  readonly meta?: { readonly changes?: number }
}

export interface D1AllResult<T> {
  readonly results: readonly T[]
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>
  run(): Promise<D1RunResult>
  all<T = Record<string, unknown>>(): Promise<D1AllResult<T>>
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike
}

export interface R2ObjectBodyLike {
  readonly key: string
  readonly size: number
  readonly customMetadata?: Readonly<Record<string, string>>
  arrayBuffer(): Promise<ArrayBuffer>
  text(): Promise<string>
}

export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: {
      readonly httpMetadata?: { readonly contentType?: string }
      readonly customMetadata?: Record<string, string>
    }
  ): Promise<unknown>
  get(key: string): Promise<R2ObjectBodyLike | null>
  head?(key: string): Promise<{ readonly key: string; readonly size: number } | null>
}

export function rulePackR2ObjectKey(version: string): string {
  return `rule-packs/clinarc-core-consistency-${version}.json`
}

export class CloudflareD1AndR2Store {
  readonly #db: D1DatabaseLike
  readonly #bucket?: R2BucketLike

  constructor(db: D1DatabaseLike, bucket?: R2BucketLike) {
    this.#db = db
    this.#bucket = bucket
  }

  get hasR2Bucket(): boolean {
    return Boolean(this.#bucket)
  }

  async recordStripeWebhookIdempotent(input: {
    readonly stripeEventId: string
    readonly eventType: string
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
    readonly nowSec: number
  }): Promise<{ readonly duplicate: boolean }> {
    const existing = await this.#db
      .prepare('SELECT stripe_event_id FROM billing_events WHERE stripe_event_id = ?1')
      .bind(input.stripeEventId)
      .first<{ stripe_event_id: string }>()
    if (existing) {
      return { duplicate: true }
    }

    const nowIso = new Date(input.nowSec * 1000).toISOString()
    await this.#db
      .prepare(
        'INSERT INTO billing_events (stripe_event_id, event_type, customer_id, processed_at_iso) VALUES (?1, ?2, ?3, ?4)'
      )
      .bind(input.stripeEventId, input.eventType, input.customerId, nowIso)
      .run()

    await this.upsertSubscription({
      subscriptionId: input.subscriptionId,
      customerId: input.customerId,
      status: input.status,
      currentPeriodEndSec: input.currentPeriodEndSec,
      nowSec: input.nowSec
    })
    return { duplicate: false }
  }

  async upsertSubscription(input: {
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
    readonly nowSec: number
  }): Promise<void> {
    const nowIso = new Date(input.nowSec * 1000).toISOString()
    await this.#db
      .prepare(
        `INSERT INTO subscriptions (subscription_id, customer_id, status, current_period_end_sec, updated_at_iso)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(subscription_id) DO UPDATE SET
           customer_id = excluded.customer_id,
           status = excluded.status,
           current_period_end_sec = excluded.current_period_end_sec,
           updated_at_iso = excluded.updated_at_iso`
      )
      .bind(
        input.subscriptionId,
        input.customerId,
        input.status,
        input.currentPeriodEndSec,
        nowIso
      )
      .run()
  }

  async getSubscription(subscriptionId: string): Promise<{
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
  } | null> {
    const row = await this.#db
      .prepare(
        'SELECT subscription_id, customer_id, status, current_period_end_sec FROM subscriptions WHERE subscription_id = ?1'
      )
      .bind(subscriptionId)
      .first<{
        subscription_id: string
        customer_id: string
        status: SubscriptionStatus
        current_period_end_sec: number
      }>()
    if (!row) return null
    return {
      subscriptionId: row.subscription_id,
      customerId: row.customer_id,
      status: row.status,
      currentPeriodEndSec: row.current_period_end_sec
    }
  }

  async saveIssuedLease(lease: SignedLicenseLease, nowSec: number): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO issued_license_leases (subscription_id, status, valid_until_sec, offline_grace_until_sec, signature_base64, issued_at_sec)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(subscription_id) DO UPDATE SET
           status = excluded.status,
           valid_until_sec = excluded.valid_until_sec,
           offline_grace_until_sec = excluded.offline_grace_until_sec,
           signature_base64 = excluded.signature_base64,
           issued_at_sec = excluded.issued_at_sec`
      )
      .bind(
        lease.subscriptionId,
        lease.status,
        lease.validUntilSec,
        lease.offlineGraceUntilSec,
        lease.signatureBase64,
        nowSec
      )
      .run()
  }

  async createSeatActivationCode(input: {
    readonly codeHashSha256: string
    readonly codePrefix: string
    readonly subscriptionId: string
    readonly maxSeats: number
    readonly expiresAtSec: number
    readonly createdAtSec: number
  }): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO seat_activation_codes
           (code_hash_sha256, code_prefix, subscription_id, max_seats, redeemed_seats, expires_at_sec, revoked, created_at_sec)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, 0, ?6)`
      )
      .bind(
        input.codeHashSha256,
        input.codePrefix,
        input.subscriptionId,
        input.maxSeats,
        input.expiresAtSec,
        input.createdAtSec
      )
      .run()
  }

  async redeemSeatActivationCode(input: {
    readonly codeHashSha256: string
    readonly seatIdCandidate: string
    readonly deviceFingerprintSha256: string
    readonly appVersion: string
    readonly nowSec: number
  }): Promise<
    | {
        readonly ok: true
        readonly seatId: string
        readonly subscriptionId: string
        readonly subscriptionStatus: SubscriptionStatus
        readonly currentPeriodEndSec: number
        readonly seatsUsed: number
        readonly maxSeats: number
      }
    | {
        readonly ok: false
        readonly statusHttp: 403 | 404 | 409 | 410
        readonly error: string
      }
  > {
    const codeRow = await this.#db
      .prepare(
        `SELECT code_hash_sha256, subscription_id, max_seats, redeemed_seats, expires_at_sec, revoked
         FROM seat_activation_codes WHERE code_hash_sha256 = ?1`
      )
      .bind(input.codeHashSha256)
      .first<{
        code_hash_sha256: string
        subscription_id: string
        max_seats: number
        redeemed_seats: number
        expires_at_sec: number
        revoked: number
      }>()

    if (!codeRow) {
      return { ok: false, statusHttp: 404, error: 'INVALID_ACTIVATION_CODE' }
    }
    if (codeRow.revoked !== 0) {
      return { ok: false, statusHttp: 403, error: 'ACTIVATION_CODE_REVOKED' }
    }
    if (input.nowSec > codeRow.expires_at_sec) {
      return { ok: false, statusHttp: 410, error: 'ACTIVATION_CODE_EXPIRED' }
    }

    const sub = await this.getSubscription(codeRow.subscription_id)
    if (!sub) {
      return { ok: false, statusHttp: 404, error: 'SUBSCRIPTION_NOT_FOUND' }
    }
    if (sub.status !== 'active' && sub.status !== 'trialing') {
      return { ok: false, statusHttp: 403, error: 'SUBSCRIPTION_NOT_ENTITLED' }
    }

    // Check idempotent re-activation for an already-bound workstation fingerprint
    const existingSeat = await this.#db
      .prepare(
        `SELECT seat_id FROM activated_device_seats
         WHERE subscription_id = ?1 AND device_fingerprint_sha256 = ?2`
      )
      .bind(sub.subscriptionId, input.deviceFingerprintSha256)
      .first<{ seat_id: string }>()

    if (existingSeat) {
      await this.#db
        .prepare(
          `UPDATE activated_device_seats
           SET app_version = ?1, last_lease_refresh_sec = ?2
           WHERE seat_id = ?3`
        )
        .bind(input.appVersion, input.nowSec, existingSeat.seat_id)
        .run()

      return {
        ok: true,
        seatId: existingSeat.seat_id,
        subscriptionId: sub.subscriptionId,
        subscriptionStatus: sub.status,
        currentPeriodEndSec: sub.currentPeriodEndSec,
        seatsUsed: codeRow.redeemed_seats,
        maxSeats: codeRow.max_seats
      }
    }

    if (codeRow.redeemed_seats >= codeRow.max_seats) {
      return { ok: false, statusHttp: 409, error: 'SEAT_LIMIT_EXCEEDED' }
    }

    const nextSeatsUsed = codeRow.redeemed_seats + 1
    await this.#db
      .prepare(
        'UPDATE seat_activation_codes SET redeemed_seats = ?1 WHERE code_hash_sha256 = ?2'
      )
      .bind(nextSeatsUsed, input.codeHashSha256)
      .run()

    await this.#db
      .prepare(
        `INSERT INTO activated_device_seats
           (seat_id, subscription_id, device_fingerprint_sha256, app_version, activated_at_sec, last_lease_refresh_sec)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)`
      )
      .bind(
        input.seatIdCandidate,
        sub.subscriptionId,
        input.deviceFingerprintSha256,
        input.appVersion,
        input.nowSec
      )
      .run()

    return {
      ok: true,
      seatId: input.seatIdCandidate,
      subscriptionId: sub.subscriptionId,
      subscriptionStatus: sub.status,
      currentPeriodEndSec: sub.currentPeriodEndSec,
      seatsUsed: nextSeatsUsed,
      maxSeats: codeRow.max_seats
    }
  }

  async saveSignedRulePack(manifest: SignedRulePackManifest, packBytes: Uint8Array): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO signed_rule_packs (version, channel, sha256, signature_base64, signed_at_sec)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(version) DO UPDATE SET
           channel = excluded.channel,
           sha256 = excluded.sha256,
           signature_base64 = excluded.signature_base64,
           signed_at_sec = excluded.signed_at_sec`
      )
      .bind(
        manifest.version,
        manifest.channel,
        manifest.sha256,
        manifest.signatureBase64,
        manifest.signedAtSec
      )
      .run()

    if (this.#bucket) {
      await this.#bucket.put(rulePackR2ObjectKey(manifest.version), packBytes, {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
        customMetadata: {
          version: manifest.version,
          channel: manifest.channel,
          sha256: manifest.sha256,
          signatureBase64: manifest.signatureBase64
        }
      })
    }
  }

  async getSignedRulePackWithObject(version: string): Promise<{
    readonly manifest: SignedRulePackManifest
    readonly bytes: Uint8Array | null
  } | null> {
    const row = await this.#db
      .prepare(
        'SELECT version, channel, sha256, signature_base64, signed_at_sec FROM signed_rule_packs WHERE version = ?1'
      )
      .bind(version)
      .first<{
        version: string
        channel: 'stable' | 'canary'
        sha256: string
        signature_base64: string
        signed_at_sec: number
      }>()
    if (!row) return null
    const manifest: SignedRulePackManifest = {
      version: row.version,
      channel: row.channel,
      sha256: row.sha256,
      signatureBase64: row.signature_base64,
      signedAtSec: row.signed_at_sec
    }
    if (!this.#bucket) {
      return { manifest, bytes: null }
    }
    const obj = await this.#bucket.get(rulePackR2ObjectKey(version))
    if (!obj) {
      return { manifest, bytes: null }
    }
    return { manifest, bytes: new Uint8Array(await obj.arrayBuffer()) }
  }

  async getLatestStableRulePack(): Promise<SignedRulePackManifest | null> {
    const row = await this.#db
      .prepare(
        `SELECT version, channel, sha256, signature_base64, signed_at_sec
         FROM signed_rule_packs
         ORDER BY CASE WHEN channel = 'stable' THEN 0 ELSE 1 END ASC, signed_at_sec DESC
         LIMIT 1`
      )
      .first<{
        version: string
        channel: 'stable' | 'canary'
        sha256: string
        signature_base64: string
        signed_at_sec: number
      }>()
    if (!row) return null
    return {
      version: row.version,
      channel: row.channel,
      sha256: row.sha256,
      signatureBase64: row.signature_base64,
      signedAtSec: row.signed_at_sec
    }
  }

  async recordMinimalEvent(input: {
    readonly eventType: MinimalEventType
    readonly ruleId?: string
    readonly status: MinimalEventStatus
    readonly versionId: string
    readonly nowSec: number
  }): Promise<void> {
    const iso = new Date(input.nowSec * 1000).toISOString()
    await this.#db
      .prepare(
        `INSERT INTO minimal_telemetry_events
           (schema_version, event_type, rule_id, status, version_id, received_at_iso)
         VALUES (1, ?1, ?2, ?3, ?4, ?5)`
      )
      .bind(input.eventType, input.ruleId ?? null, input.status, input.versionId, iso)
      .run()
  }

  async recordRejectedIngress(safeReasonCode: string): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO rejected_ingress_counters (reason_code, rejected_count)
         VALUES (?1, 1)
         ON CONFLICT(reason_code) DO UPDATE SET
           rejected_count = rejected_count + 1`
      )
      .bind(safeReasonCode)
      .run()
  }

  async upsertLedgerEntry(entry: ControlPlaneLedgerEntry, nowSec: number): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO license_ledger_entries_v2
           (source_id, source, rights_holder, version, can_download, can_process, can_upload_third_party, can_train, can_redistribute, signing_requirements_and_evidence, updated_at_sec)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(source_id) DO UPDATE SET
           source = excluded.source,
           rights_holder = excluded.rights_holder,
           version = excluded.version,
           can_download = excluded.can_download,
           can_process = excluded.can_process,
           can_upload_third_party = excluded.can_upload_third_party,
           can_train = excluded.can_train,
           can_redistribute = excluded.can_redistribute,
           signing_requirements_and_evidence = excluded.signing_requirements_and_evidence,
           updated_at_sec = excluded.updated_at_sec`
      )
      .bind(
        entry.sourceId,
        entry.source,
        entry.rightsHolder,
        entry.version,
        entry.canDownload,
        entry.canProcess,
        entry.canUploadThirdParty,
        entry.canTrain,
        entry.canRedistribute,
        entry.signingRequirementsAndEvidence,
        nowSec
      )
      .run()

    await this.#db
      .prepare(
        `INSERT INTO public_corpus_ledger (source_id, can_train, evidence_note)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(source_id) DO UPDATE SET
           can_train = excluded.can_train,
           evidence_note = excluded.evidence_note`
      )
      .bind(entry.sourceId, entry.canTrain, entry.signingRequirementsAndEvidence)
      .run()
  }

  async enqueueFinetuneCorpus(
    sourceId: string,
    recordId: string,
    nowSec: number
  ): Promise<{ readonly statusHttp: 200 | 403 }> {
    const ledgerRow = await this.#db
      .prepare('SELECT can_train FROM public_corpus_ledger WHERE source_id = ?1')
      .bind(sourceId)
      .first<{ can_train: string }>()
    if (!ledgerRow || ledgerRow.can_train !== 'PERMITTED') {
      return { statusHttp: 403 }
    }
    const queueKey = `${sourceId}:${recordId}`
    await this.#db
      .prepare(
        `INSERT INTO finetune_corpus_queue (queue_key, source_id, record_id, enqueued_at_sec)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(queue_key) DO NOTHING`
      )
      .bind(queueKey, sourceId, recordId, nowSec)
      .run()
    return { statusHttp: 200 }
  }

  async buildAdminOverview(options: {
    readonly nowSec: number
    readonly publicKeyPem: string
    readonly signingKeyMode: 'pinned-secret' | 'ephemeral-dev'
    readonly issueLeaseForMissing: (
      subscriptionId: string,
      status: SubscriptionStatus,
      currentPeriodEndSec: number
    ) => SignedLicenseLease
  }): Promise<ControlPlaneAdminOverview> {
    const subRows = await this.#db
      .prepare(
        'SELECT subscription_id, customer_id, status, current_period_end_sec FROM subscriptions ORDER BY subscription_id ASC'
      )
      .all<{
        subscription_id: string
        customer_id: string
        status: SubscriptionStatus
        current_period_end_sec: number
      }>()

    const leaseRows = await this.#db
      .prepare(
        'SELECT subscription_id, status, valid_until_sec, offline_grace_until_sec, signature_base64 FROM issued_license_leases'
      )
      .all<{
        subscription_id: string
        status: SubscriptionStatus
        valid_until_sec: number
        offline_grace_until_sec: number
        signature_base64: string
      }>()
    const leaseBySub = new Map<string, SignedLicenseLease>()
    for (const lr of leaseRows.results) {
      leaseBySub.set(lr.subscription_id, {
        subscriptionId: lr.subscription_id,
        status: lr.status,
        validUntilSec: lr.valid_until_sec,
        offlineGraceUntilSec: lr.offline_grace_until_sec,
        signatureBase64: lr.signature_base64
      })
    }

    const subscriptions: SubscriptionOverviewRow[] = []
    let activeOrTrialingCount = 0
    let pastDueCount = 0
    let canceledCount = 0

    for (const s of subRows.results) {
      if (s.status === 'active' || s.status === 'trialing') activeOrTrialingCount += 1
      else if (s.status === 'past_due') pastDueCount += 1
      else if (s.status === 'canceled') canceledCount += 1

      let lease = leaseBySub.get(s.subscription_id)
      if (!lease) {
        lease = options.issueLeaseForMissing(
          s.subscription_id,
          s.status,
          s.current_period_end_sec
        )
        await this.saveIssuedLease(lease, options.nowSec)
      }
      const entitlement = verifyLicenseLeaseOffline(lease, options.publicKeyPem, options.nowSec)
      subscriptions.push({
        subscriptionId: s.subscription_id,
        customerId: s.customer_id,
        status: s.status,
        currentPeriodEndSec: s.current_period_end_sec,
        offlineGraceUntilSec: lease.offlineGraceUntilSec,
        entitlementMode: entitlement.mode,
        lastLeaseSignaturePrefix: lease.signatureBase64.slice(0, 20)
      })
    }

    const webhookCountRow = await this.#db
      .prepare('SELECT COUNT(*) AS cnt FROM billing_events')
      .first<{ cnt: number }>()

    const packRows = await this.#db
      .prepare(
        'SELECT version, channel, sha256, signature_base64, signed_at_sec FROM signed_rule_packs ORDER BY signed_at_sec DESC'
      )
      .all<{
        version: string
        channel: 'stable' | 'canary'
        sha256: string
        signature_base64: string
        signed_at_sec: number
      }>()
    const signedRulePacks: SignedRulePackManifest[] = packRows.results.map((r) => ({
      version: r.version,
      channel: r.channel,
      sha256: r.sha256,
      signatureBase64: r.signature_base64,
      signedAtSec: r.signed_at_sec
    }))

    const bucketRows = await this.#db
      .prepare(
        `SELECT event_type, rule_id, status, version_id, COUNT(*) AS cnt
         FROM minimal_telemetry_events
         GROUP BY event_type, rule_id, status, version_id
         ORDER BY cnt DESC`
      )
      .all<{
        event_type: MinimalEventType
        rule_id: string | null
        status: MinimalEventStatus
        version_id: string
        cnt: number
      }>()

    let acceptedTotal = 0
    const buckets: TelemetryAggregateBucket[] = bucketRows.results.map((b) => {
      acceptedTotal += Number(b.cnt)
      return {
        eventType: b.event_type,
        ruleId: b.rule_id,
        status: b.status,
        versionId: b.version_id,
        count: Number(b.cnt)
      }
    })

    const rejRows = await this.#db
      .prepare('SELECT reason_code, rejected_count FROM rejected_ingress_counters')
      .all<{ reason_code: string; rejected_count: number }>()
    let rejectedTotal = 0
    const rejectedByReason: Record<string, number> = {}
    for (const r of rejRows.results) {
      const c = Number(r.rejected_count)
      rejectedTotal += c
      rejectedByReason[r.reason_code] = c
    }

    const ledgerRows = await this.#db
      .prepare(
        `SELECT source_id, source, rights_holder, version, can_download, can_process, can_upload_third_party, can_train, can_redistribute, signing_requirements_and_evidence
         FROM license_ledger_entries_v2
         ORDER BY source_id ASC`
      )
      .all<{
        source_id: string
        source: string
        rights_holder: string
        version: string
        can_download: LicenseRightStatus
        can_process: LicenseRightStatus
        can_upload_third_party: LicenseRightStatus
        can_train: LicenseRightStatus
        can_redistribute: LicenseRightStatus
        signing_requirements_and_evidence: string
      }>()

    const entries: ControlPlaneLedgerEntry[] = ledgerRows.results.map((l) => ({
      sourceId: l.source_id,
      source: l.source,
      rightsHolder: l.rights_holder,
      version: l.version,
      canDownload: l.can_download,
      canProcess: l.can_process,
      canUploadThirdParty: l.can_upload_third_party,
      canTrain: l.can_train,
      canRedistribute: l.can_redistribute,
      signingRequirementsAndEvidence: l.signing_requirements_and_evidence
    }))

    const queueRow = await this.#db
      .prepare('SELECT COUNT(*) AS cnt FROM finetune_corpus_queue')
      .first<{ cnt: number }>()

    const activationRows = await this.#db
      .prepare(
        `SELECT code_prefix, subscription_id, max_seats, redeemed_seats, expires_at_sec, revoked, created_at_sec
         FROM seat_activation_codes
         ORDER BY created_at_sec DESC`
      )
      .all<{
        code_prefix: string
        subscription_id: string
        max_seats: number
        redeemed_seats: number
        expires_at_sec: number
        revoked: number
        created_at_sec: number
      }>()

    const seatActivations: SeatActivationSummaryRow[] = activationRows.results.map((a) => ({
      codePrefix: a.code_prefix,
      subscriptionId: a.subscription_id,
      maxSeats: Number(a.max_seats),
      redeemedSeats: Number(a.redeemed_seats),
      expiresAtSec: Number(a.expires_at_sec),
      revoked: a.revoked !== 0,
      createdAtSec: Number(a.created_at_sec)
    }))

    return {
      generatedAtSec: options.nowSec,
      isolationBoundary: {
        productName: 'ClinArc',
        jurisdiction: 'eu-uk',
        storageMode: this.#bucket ? 'cloudflare-d1-r2' : 'cloudflare-d1',
        signingKeyMode: options.signingKeyMode,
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
        publicKeyPem: options.publicKeyPem
      },
      billingSummary: {
        totalSubscriptions: subscriptions.length,
        activeOrTrialingCount,
        pastDueCount,
        canceledCount,
        processedStripeEventsCount: Number(webhookCountRow?.cnt ?? 0)
      },
      subscriptions,
      seatActivations,
      signedRulePacks,
      telemetry: {
        acceptedTotal,
        rejectedTotal,
        rejectedByReason,
        buckets
      },
      ledger: {
        entries,
        finetuneQueueLength: Number(queueRow?.cnt ?? 0),
        slmGateStatus: 'STAY_RULE_ONLY_DEFAULT'
      }
    }
  }
}
