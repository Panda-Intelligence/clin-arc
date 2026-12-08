import type {
  ActivatedDeviceSeatRow,
  AdminAuditEventRow,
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
import { MAX_FINETUNE_CORPUS_QUEUE_RECORDS, verifyLicenseLeaseOffline } from './control-plane-core.ts'

// Worker-standard Cloudflare D1 & R2 minimal binding interfaces (zero Node-only runtime APIs)

export interface D1RunResult {
  readonly success: boolean
  readonly meta?: { readonly changes?: number }
}

export interface D1BatchResult<T = Record<string, unknown>> extends D1RunResult {
  readonly results: readonly T[]
}

export interface AdminAuditInput {
  readonly actionType: string
  readonly targetId: string
  readonly summary: string
  readonly nowSec: number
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
  batch(statements: D1PreparedStatementLike[]): Promise<D1BatchResult[]>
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
  delete(key: string): Promise<void>
  head?(key: string): Promise<{ readonly key: string; readonly size: number } | null>
}

export function rulePackR2ObjectKey(
  version: string,
  sha256?: string,
  publicationId?: string
): string {
  return sha256
    ? `rule-packs/${version}/${sha256}${publicationId ? '/' + publicationId : ''}.json`
    : `rule-packs/clinarc-core-consistency-${version}.json`
}

export class RulePackVersionExistsError extends Error {
  constructor() {
    super('RULE_PACK_VERSION_EXISTS')
  }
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

  #auditStatement(input: AdminAuditInput, onlyAfterChange = false): D1PreparedStatementLike {
    return this.#db
      .prepare(
        `INSERT INTO admin_audit_events (action_type, target_id, summary, recorded_at_sec)
       SELECT ?1, ?2, ?3, ?4${onlyAfterChange ? ' WHERE changes() > 0' : ''}`
      )
      .bind(input.actionType, input.targetId, input.summary, input.nowSec)
  }

  async #runMutation(
    statement: D1PreparedStatementLike,
    audit?: AdminAuditInput
  ): Promise<D1RunResult> {
    if (!audit) return statement.run()
    const [result] = await this.#db.batch([statement, this.#auditStatement(audit, true)])
    return result
  }

  async recordAdminAuditEvent(input: AdminAuditInput): Promise<void> {
    await this.#db
      .prepare(
        `INSERT INTO admin_audit_events (action_type, target_id, summary, recorded_at_sec)
         VALUES (?1, ?2, ?3, ?4)`
      )
      .bind(input.actionType, input.targetId, input.summary, input.nowSec)
      .run()
  }

  async recordStripeWebhookIdempotent(input: {
    readonly stripeEventId: string
    readonly eventType: string
    readonly eventCreatedSec: number
    readonly subscriptionId: string
    readonly customerId: string
    readonly status: SubscriptionStatus
    readonly currentPeriodEndSec: number
    readonly nowSec: number
  }): Promise<{ readonly duplicate: boolean }> {
    const nowIso = new Date(input.nowSec * 1000).toISOString()
    const [recorded] = await this.#db.batch([
      this.#db
        .prepare(
          `INSERT INTO billing_events (stripe_event_id, event_type, customer_id, processed_at_iso)
         VALUES (?1, ?2, ?3, ?4) ON CONFLICT(stripe_event_id) DO NOTHING`
        )
        .bind(input.stripeEventId, input.eventType, input.customerId, nowIso),
      this.#db
        .prepare(
          `INSERT INTO subscriptions (subscription_id, customer_id, status, current_period_end_sec,
          updated_at_iso, stripe_event_created_sec, stripe_event_id)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE changes() > 0
         ON CONFLICT(subscription_id) DO UPDATE SET
           customer_id = excluded.customer_id, status = excluded.status,
           current_period_end_sec = excluded.current_period_end_sec,
           updated_at_iso = excluded.updated_at_iso,
           stripe_event_created_sec = excluded.stripe_event_created_sec,
           stripe_event_id = excluded.stripe_event_id
         WHERE excluded.stripe_event_created_sec > subscriptions.stripe_event_created_sec
           OR (excluded.stripe_event_created_sec = subscriptions.stripe_event_created_sec AND (
             (excluded.status = 'canceled' AND subscriptions.status != 'canceled')
             OR (excluded.status = 'past_due' AND subscriptions.status IN ('active', 'trialing'))
             OR ((CASE excluded.status WHEN 'canceled' THEN 3 WHEN 'past_due' THEN 2 ELSE 1 END)
                 = (CASE subscriptions.status WHEN 'canceled' THEN 3 WHEN 'past_due' THEN 2 ELSE 1 END)
               AND excluded.current_period_end_sec < subscriptions.current_period_end_sec)))`
        )
        .bind(
          input.subscriptionId,
          input.customerId,
          input.status,
          input.currentPeriodEndSec,
          nowIso,
          input.eventCreatedSec,
          input.stripeEventId
        )
    ])
    return { duplicate: recorded.meta?.changes === 0 }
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
      .bind(input.subscriptionId, input.customerId, input.status, input.currentPeriodEndSec, nowIso)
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

  async refreshActivatedDeviceSeat(input: {
    readonly subscriptionId: string
    readonly seatId: string
    readonly deviceFingerprintSha256: string
    readonly nowSec: number
  }): ReturnType<CloudflareD1AndR2Store['getSubscription']> {
    const matched = await this.#db
      .prepare(
        `UPDATE activated_device_seats SET last_lease_refresh_sec = ?1
       WHERE seat_id = ?2 AND subscription_id = ?3 AND device_fingerprint_sha256 = ?4
       RETURNING subscription_id`
      )
      .bind(input.nowSec, input.seatId, input.subscriptionId, input.deviceFingerprintSha256)
      .first<{ subscription_id: string }>()
    return matched ? this.getSubscription(matched.subscription_id) : null
  }

  async saveIssuedLease(
    lease: SignedLicenseLease,
    nowSec: number,
    audit?: AdminAuditInput
  ): Promise<void> {
    const statement = this.#db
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

    await this.#runMutation(statement, audit)
  }

  async createSeatActivationCode(
    input: {
      readonly codeHashSha256: string
      readonly codePrefix: string
      readonly subscriptionId: string
      readonly maxSeats: number
      readonly expiresAtSec: number
      readonly createdAtSec: number
    },
    audit?: AdminAuditInput
  ): Promise<void> {
    const statement = this.#db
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

    await this.#runMutation(statement, audit)
  }

  async revokeSeatActivationCode(
    codePrefix: string,
    audit?: AdminAuditInput
  ): Promise<'REVOKED' | 'NOT_FOUND' | 'AMBIGUOUS'> {
    const normalized = codePrefix.trim().toUpperCase()
    const matches = await this.#db
      .prepare('SELECT code_hash_sha256 FROM seat_activation_codes WHERE code_prefix = ?1')
      .bind(normalized)
      .all<{ code_hash_sha256: string }>()
    if (matches.results.length === 0) return 'NOT_FOUND'
    if (matches.results.length !== 1) return 'AMBIGUOUS'
    // Recheck cardinality in the write; a concurrent matching code must not expand revocation.
    const statement = this.#db
      .prepare(
        `UPDATE seat_activation_codes SET revoked = 1
       WHERE code_hash_sha256 = ?1 AND
         (SELECT COUNT(*) FROM seat_activation_codes WHERE code_prefix = ?2) = 1`
      )
      .bind(matches.results[0].code_hash_sha256, normalized)
    const result = await this.#runMutation(statement, audit)
    return (result.meta?.changes ?? 0) === 1 ? 'REVOKED' : 'AMBIGUOUS'
  }

  async releaseActivatedDeviceSeat(
    seatId: string,
    audit?: AdminAuditInput
  ): Promise<{
    readonly released: boolean
    readonly subscriptionId?: string
    readonly capacityRestored?: boolean
  }> {
    // Deletion, exact-code capacity trigger and optional admin audit share one transaction.
    const statement = this.#db
      .prepare(
        'DELETE FROM activated_device_seats WHERE seat_id = ?1 RETURNING subscription_id, code_hash_sha256'
      )
      .bind(seatId)
    let deleted: { subscription_id: string; code_hash_sha256: string | null } | null
    if (audit) {
      const [result] = await this.#db.batch([statement, this.#auditStatement(audit, true)])
      deleted = (result.results[0] as typeof deleted) ?? null
    } else {
      deleted = await statement.first<{
        subscription_id: string
        code_hash_sha256: string | null
      }>()
    }
    if (!deleted) return { released: false }
    return {
      released: true,
      subscriptionId: deleted.subscription_id,
      capacityRestored: deleted.code_hash_sha256 !== null
    }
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

    const existingSeat = await this.#db
      .prepare(
        `SELECT seat_id FROM activated_device_seats
         WHERE subscription_id = ?1 AND device_fingerprint_sha256 = ?2`
      )
      .bind(sub.subscriptionId, input.deviceFingerprintSha256)
      .first<{ seat_id: string }>()

    if (existingSeat) {
      const retainedSeat = await this.#db
        .prepare(
          `UPDATE activated_device_seats
           SET app_version = ?1, last_lease_refresh_sec = ?2
           WHERE seat_id = ?3 RETURNING seat_id`
        )
        .bind(input.appVersion, input.nowSec, existingSeat.seat_id)
        .first<{ seat_id: string }>()

      if (retainedSeat)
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

    // The insertion trigger checks current capacity atomically; the earlier code row may be stale.

    try {
      await this.#db
        .prepare(
          `INSERT INTO activated_device_seats
             (seat_id, subscription_id, device_fingerprint_sha256, app_version,
              activated_at_sec, last_lease_refresh_sec, code_hash_sha256)
           VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)
           ON CONFLICT(subscription_id, device_fingerprint_sha256) DO NOTHING`
        )
        .bind(
          input.seatIdCandidate,
          sub.subscriptionId,
          input.deviceFingerprintSha256,
          input.appVersion,
          input.nowSec,
          input.codeHashSha256
        )
        .run()
    } catch (error) {
      // A same-device concurrent retry may have lost the capacity race after another request
      // created its seat. Re-read authoritative state before interpreting a trigger failure.
      const winningSeat = await this.#db
        .prepare(
          'SELECT seat_id FROM activated_device_seats WHERE subscription_id = ?1 AND device_fingerprint_sha256 = ?2'
        )
        .bind(sub.subscriptionId, input.deviceFingerprintSha256)
        .first<{ seat_id: string }>()
      if (!winningSeat) {
        const message = error instanceof Error ? error.message : ''
        if (message.includes('SEAT_LIMIT_EXCEEDED')) {
          return { ok: false, statusHttp: 409, error: 'SEAT_LIMIT_EXCEEDED' }
        }
        if (message.includes('ACTIVATION_CODE_NOT_AVAILABLE')) {
          return { ok: false, statusHttp: 403, error: 'ACTIVATION_CODE_NOT_AVAILABLE' }
        }
        throw error
      }
    }

    const committed = await this.#db
      .prepare(
        `SELECT s.seat_id, c.redeemed_seats FROM activated_device_seats s
       JOIN seat_activation_codes c ON c.code_hash_sha256 = ?1
       WHERE s.subscription_id = ?2 AND s.device_fingerprint_sha256 = ?3`
      )
      .bind(input.codeHashSha256, sub.subscriptionId, input.deviceFingerprintSha256)
      .first<{ seat_id: string; redeemed_seats: number }>()
    if (!committed) throw new Error('SEAT_ACTIVATION_NOT_PERSISTED')
    return {
      ok: true,
      seatId: committed.seat_id,
      subscriptionId: sub.subscriptionId,
      subscriptionStatus: sub.status,
      currentPeriodEndSec: sub.currentPeriodEndSec,
      seatsUsed: committed.redeemed_seats,
      maxSeats: codeRow.max_seats
    }
  }

  async saveSignedRulePack(
    manifest: SignedRulePackManifest,
    packBytes: Uint8Array,
    audit?: AdminAuditInput
  ): Promise<void> {
    if (!this.#bucket) throw new Error('RULE_PACK_STORAGE_NOT_CONFIGURED')
    const objectKey = rulePackR2ObjectKey(manifest.version, manifest.sha256, crypto.randomUUID())
    await this.#bucket.put(objectKey, packBytes, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: {
        version: manifest.version,
        channel: manifest.channel,
        sha256: manifest.sha256,
        signatureBase64: manifest.signatureBase64
      }
    })
    try {
      const statement = this.#db
        .prepare(
          `INSERT INTO signed_rule_packs
           (version, channel, sha256, signature_base64, signed_at_sec, r2_object_key)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(version) DO NOTHING`
        )
        .bind(
          manifest.version,
          manifest.channel,
          manifest.sha256,
          manifest.signatureBase64,
          manifest.signedAtSec,
          objectKey
        )
      const inserted = await this.#runMutation(statement, audit)
      if ((inserted.meta?.changes ?? 0) !== 1) throw new RulePackVersionExistsError()
    } catch (error) {
      // Each attempt owns a unique key, even for identical bytes. Clean only this attempt's object,
      // and only after proving the committed manifest does not use it.
      // If state cannot be read or cleanup fails, retain the unreferenced object for explicit reconciliation.
      try {
        const winner = await this.#db
          .prepare('SELECT r2_object_key FROM signed_rule_packs WHERE version = ?1')
          .bind(manifest.version)
          .first<{ r2_object_key: string | null }>()
        if (!winner || winner.r2_object_key !== objectKey) await this.#bucket.delete(objectKey)
      } catch {
        /* Preserve publication failure without exposing provider details. */
      }
      throw error
    }
  }

  async getSignedRulePackWithObject(version: string): Promise<{
    readonly manifest: SignedRulePackManifest
    readonly bytes: Uint8Array | null
  } | null> {
    const row = await this.#db
      .prepare(
        'SELECT version, channel, sha256, signature_base64, signed_at_sec, r2_object_key FROM signed_rule_packs WHERE version = ?1'
      )
      .bind(version)
      .first<{
        version: string
        channel: 'stable' | 'canary'
        sha256: string
        signature_base64: string
        signed_at_sec: number
        r2_object_key: string | null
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
    const obj = await this.#bucket.get(row.r2_object_key ?? rulePackR2ObjectKey(version))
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
         WHERE channel = 'stable'
         ORDER BY signed_at_sec DESC, rowid DESC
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

  async upsertLedgerEntry(
    entry: ControlPlaneLedgerEntry,
    nowSec: number,
    audit?: AdminAuditInput
  ): Promise<void> {
    const ledgerStatement = this.#db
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

    const corpusStatement = this.#db
      .prepare(
        `INSERT INTO public_corpus_ledger (source_id, can_train, evidence_note)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(source_id) DO UPDATE SET
           can_train = excluded.can_train,
           evidence_note = excluded.evidence_note`
      )
      .bind(entry.sourceId, entry.canTrain, entry.signingRequirementsAndEvidence)

    await this.#db.batch([
      ledgerStatement,
      corpusStatement,
      ...(audit ? [this.#auditStatement(audit)] : [])
    ])
  }

  async enqueueFinetuneCorpus(
    sourceId: string,
    recordId: string,
    nowSec: number,
    audit?: AdminAuditInput
  ): Promise<{ readonly statusHttp: 200 | 403 | 429 }> {
    const queueKey = `${sourceId}:${recordId}`
    // Recheck training permission and queue capacity in the mutation itself.
    // Audit insertion shares this transaction and occurs only for a newly queued record.
    await this.#runMutation(
      this.#db
        .prepare(
          `INSERT INTO finetune_corpus_queue (queue_key, source_id, record_id, enqueued_at_sec)
           SELECT ?1, ?2, ?3, ?4
           WHERE EXISTS (SELECT 1 FROM public_corpus_ledger WHERE source_id = ?2 AND can_train = 'PERMITTED')
             AND (SELECT COUNT(*) FROM finetune_corpus_queue) < ?5
           ON CONFLICT(queue_key) DO NOTHING`
        )
        .bind(queueKey, sourceId, recordId, nowSec, MAX_FINETUNE_CORPUS_QUEUE_RECORDS),
      audit
    )
    const ledgerRow = await this.#db
      .prepare('SELECT can_train FROM public_corpus_ledger WHERE source_id = ?1')
      .bind(sourceId)
      .first<{ can_train: string }>()
    if (!ledgerRow || ledgerRow.can_train !== 'PERMITTED') return { statusHttp: 403 }
    const queued = await this.#db
      .prepare('SELECT queue_key FROM finetune_corpus_queue WHERE queue_key = ?1')
      .bind(queueKey)
      .first()
    return { statusHttp: queued ? 200 : 429 }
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
        lease = options.issueLeaseForMissing(s.subscription_id, s.status, s.current_period_end_sec)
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

    const seatDeviceRows = await this.#db
      .prepare(
        `SELECT seat_id, subscription_id, device_fingerprint_sha256, app_version, activated_at_sec, last_lease_refresh_sec
         FROM activated_device_seats
         ORDER BY last_lease_refresh_sec DESC`
      )
      .all<{
        seat_id: string
        subscription_id: string
        device_fingerprint_sha256: string
        app_version: string
        activated_at_sec: number
        last_lease_refresh_sec: number
      }>()

    const activatedSeats: ActivatedDeviceSeatRow[] = seatDeviceRows.results.map((s) => ({
      seatId: s.seat_id,
      subscriptionId: s.subscription_id,
      deviceFingerprintPrefix: s.device_fingerprint_sha256.slice(0, 12),
      appVersion: s.app_version,
      activatedAtSec: Number(s.activated_at_sec),
      lastLeaseRefreshSec: Number(s.last_lease_refresh_sec)
    }))

    let adminAuditEvents: AdminAuditEventRow[] = []
    try {
      const auditRows = await this.#db
        .prepare(
          `SELECT audit_id, action_type, target_id, summary, recorded_at_sec
           FROM admin_audit_events
           ORDER BY recorded_at_sec DESC, audit_id DESC
           LIMIT 50`
        )
        .all<{
          audit_id: number
          action_type: string
          target_id: string
          summary: string
          recorded_at_sec: number
        }>()
      adminAuditEvents = auditRows.results.map((ev) => ({
        auditId: Number(ev.audit_id),
        actionType: ev.action_type,
        targetId: ev.target_id,
        summary: ev.summary,
        recordedAtSec: Number(ev.recorded_at_sec)
      }))
    } catch {
      // Backwards-safe if older migration snapshot is queried before 0004 runs
      adminAuditEvents = []
    }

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
      activatedSeats,
      signedRulePacks,
      adminAuditEvents,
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
