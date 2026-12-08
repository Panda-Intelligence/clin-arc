import { createHash, randomBytes, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ClinArcActivateSeatRequest,
  ClinArcLicenseAndRuleStatus,
  ClinArcRulePackSyncOutcome
} from '../../../shared/clinarc/ipc-contract.ts'
import type { VersionedRulePack } from '../../../shared/clinarc/rule-dsl.ts'
import { ClinArcNetworkEgressGuard } from '../network-egress-guard.ts'

// Desktop-side Seat Activation, Persistent 72h Ed25519 Offline Lease Cache & Signed Rule-Pack Hot-Updater (MVP-7).
// Enforces default-offline network egress guard, zero PII/hostname device fingerprinting,
// Ed25519 signature verification on every disk read & network response, and expired-lease read-only degradation.

export interface DesktopSignedLicenseLease {
  readonly subscriptionId: string
  readonly status: 'trialing' | 'active' | 'past_due' | 'canceled'
  readonly validUntilSec: number
  readonly offlineGraceUntilSec: number
  readonly signatureBase64: string
}

interface PersistedDesktopLicenseState {
  readonly schemaVersion: 1
  readonly controlPlaneOrigin: string
  readonly seatId?: string
  readonly subscriptionId?: string
  readonly seatsUsed?: number
  readonly maxSeats?: number
  readonly lease?: DesktopSignedLicenseLease
  readonly publicKeyPem?: string
  readonly hotRulePack?: {
    readonly version: string
    readonly channel: 'stable' | 'canary'
    readonly sha256: string
    readonly signatureBase64: string
    readonly filePath: string
    readonly updatedAtIso: string
  }
  readonly lastCheckedAtIso?: string
}

const ACTIVATION_CODE_RE = /^CLINARC-ACT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
const DEFAULT_LOCAL_CONTROL_PLANE_ORIGIN = ['http', '//127.0.0.1:8788'].join(':')

// A rejected seat binding requires operator action, rather than an offline retry.
class SeatLeaseRenewalError extends Error {}

export function verifyDesktopLeaseEd25519(
  lease: DesktopSignedLicenseLease,
  publicKeyPem: string,
  nowSec: number
): {
  readonly signatureValid: boolean
  readonly entitled: boolean
  readonly mode: 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_READ_ONLY'
} {
  try {
    const canonical = `${lease.subscriptionId}|${lease.status}|${lease.validUntilSec}|${lease.offlineGraceUntilSec}`
    const sigValid = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      publicKeyPem,
      Buffer.from(lease.signatureBase64, 'base64')
    )
    if (!sigValid || lease.status === 'canceled') {
      return { signatureValid: sigValid, entitled: false, mode: 'EXPIRED_READ_ONLY' }
    }
    if (nowSec <= lease.validUntilSec) {
      return { signatureValid: true, entitled: true, mode: 'ACTIVE' }
    }
    if (nowSec <= lease.offlineGraceUntilSec) {
      return { signatureValid: true, entitled: true, mode: 'OFFLINE_GRACE' }
    }
    return { signatureValid: true, entitled: false, mode: 'EXPIRED_READ_ONLY' }
  } catch {
    return { signatureValid: false, entitled: false, mode: 'EXPIRED_READ_ONLY' }
  }
}

export function verifyDesktopRulePackEd25519(
  version: string,
  bytes: Uint8Array,
  expectedSha256: string,
  signatureBase64: string,
  publicKeyPem: string
): boolean {
  try {
    const actualSha256 = createHash('sha256').update(Buffer.from(bytes)).digest('hex')
    if (actualSha256 !== expectedSha256) return false
    return verify(
      null,
      Buffer.from(`${version}|${actualSha256}`, 'utf8'),
      publicKeyPem,
      Buffer.from(signatureBase64, 'base64')
    )
  } catch {
    return false
  }
}

export class DesktopLicenseAndRuleUpdater {
  readonly #storageDir: string
  readonly #bundledRulePackPath: string
  readonly #appVersion: string
  readonly #fetchFn: typeof fetch
  readonly #pinnedPublicKeyPem?: string
  readonly #enforceActivationGate: boolean
  readonly #clockNowSec: () => number
  readonly #defaultControlPlaneOrigin: string
  readonly #lockControlPlaneOrigin: boolean
  readonly #allowTrustOnFirstUse: boolean
  readonly #licensingMode: 'LICENSED' | 'EVALUATION' | undefined

  constructor(options: {
    readonly storageDir: string
    readonly bundledRulePackPath: string
    readonly appVersion?: string
    readonly fetchFn?: typeof fetch
    readonly pinnedPublicKeyPem?: string
    readonly enforceActivationGate?: boolean
    readonly clockNowSec?: () => number
    /** Control plane used when none has been chosen (release builds set this at build time). */
    readonly defaultControlPlaneOrigin?: string
    /** Ignore renderer-supplied origins and always use the default. */
    readonly lockControlPlaneOrigin?: boolean
    /** Shorthand for defaultControlPlaneOrigin + lockControlPlaneOrigin. */
    readonly pinnedControlPlaneOrigin?: string
    /**
     * Accept a signing key supplied by the server when none is pinned. Only for tests and local
     * development; release builds pin the key so a hostile server cannot sign its own packs.
     */
    readonly allowTrustOnFirstUse?: boolean
    /** Reported to the UI. EVALUATION disables activation and signed updates entirely. */
    readonly licensingMode?: 'LICENSED' | 'EVALUATION'
  }) {
    this.#storageDir = options.storageDir
    this.#bundledRulePackPath = options.bundledRulePackPath
    this.#appVersion = options.appVersion ?? '1.0.0'
    this.#fetchFn = options.fetchFn ?? fetch
    this.#pinnedPublicKeyPem = options.pinnedPublicKeyPem
    this.#enforceActivationGate = options.enforceActivationGate ?? false
    this.#clockNowSec = options.clockNowSec ?? (() => Math.floor(Date.now() / 1000))
    this.#defaultControlPlaneOrigin =
      options.pinnedControlPlaneOrigin ??
      options.defaultControlPlaneOrigin ??
      DEFAULT_LOCAL_CONTROL_PLANE_ORIGIN
    this.#lockControlPlaneOrigin =
      Boolean(options.pinnedControlPlaneOrigin) || (options.lockControlPlaneOrigin ?? false)
    this.#allowTrustOnFirstUse = options.allowTrustOnFirstUse ?? true
    this.#licensingMode = options.licensingMode
    mkdirSync(this.#storageDir, { recursive: true })
  }

  get stateFilePath(): string {
    return join(this.#storageDir, 'license-state.json')
  }

  get deviceFingerprintSha256(): string {
    const seedPath = join(this.#storageDir, 'device-seed.bin')
    let seed: Buffer
    if (existsSync(seedPath)) {
      seed = readFileSync(seedPath)
    } else {
      seed = randomBytes(32)
      writeFileSync(seedPath, seed, { mode: 0o600 })
    }
    return createHash('sha256').update(seed).digest('hex')
  }

  #trustedKey(state: PersistedDesktopLicenseState, serverKey?: string): string | undefined {
    if (this.#pinnedPublicKeyPem) return this.#pinnedPublicKeyPem
    if (!this.#allowTrustOnFirstUse) return undefined
    return state.publicKeyPem ?? serverKey
  }

  #resolveOrigin(state: PersistedDesktopLicenseState, requested?: string): string {
    if (this.#lockControlPlaneOrigin) {
      const pinned = this.#normalizeAndValidateOrigin(this.#defaultControlPlaneOrigin)
      // Refuse, rather than silently ignore, a different origin supplied by the renderer.
      if (requested?.trim() && new URL(requested.trim()).origin !== pinned) {
        throw new Error('The licensed build must use its configured control-plane origin.')
      }
      return pinned
    }
    return this.#normalizeAndValidateOrigin(requested?.trim() || state.controlPlaneOrigin)
  }

  #assertLicensingAvailable(): void {
    if (this.#licensingMode === 'EVALUATION') {
      throw new Error(
        'LICENSING_NOT_CONFIGURED: This evaluation build has no licensing server or signing key.'
      )
    }
  }

  resolveActiveRulePackPath(): string {
    const state = this.#readPersistedState()
    const verifyKey = this.#trustedKey(state)
    if (state.hotRulePack && verifyKey && existsSync(state.hotRulePack.filePath)) {
      const rawBytes = readFileSync(state.hotRulePack.filePath)
      const ok = verifyDesktopRulePackEd25519(
        state.hotRulePack.version,
        rawBytes,
        state.hotRulePack.sha256,
        state.hotRulePack.signatureBase64,
        verifyKey
      )
      if (ok) {
        return state.hotRulePack.filePath
      }
    }
    return this.#bundledRulePackPath
  }

  getStatus(nowSec = this.#clockNowSec()): ClinArcLicenseAndRuleStatus {
    const state = this.#readPersistedState()
    const activePackPath = this.resolveActiveRulePackPath()
    const rawPack = readFileSync(activePackPath, 'utf8')
    const packSha256 = createHash('sha256').update(rawPack, 'utf8').digest('hex')
    const parsedPack = JSON.parse(rawPack) as VersionedRulePack
    const rulePackSource =
      activePackPath === this.#bundledRulePackPath ? ('bundled' as const) : ('hot-updated' as const)

    const verifyKey = this.#trustedKey(state)
    if (!state.lease || !verifyKey) {
      return {
        ...(this.#licensingMode ? { licensingMode: this.#licensingMode } : {}),
        entitlementMode: 'UNACTIVATED',
        entitledForPreCheck: !this.#enforceActivationGate,
        readOnlyDegraded: this.#enforceActivationGate,
        controlPlaneOrigin: state.controlPlaneOrigin,
        activeRulePackVersion: parsedPack.rulePackVersion,
        activeRulePackSha256: packSha256,
        rulePackRuleCount: parsedPack.rules.length,
        rulePackSource,
        lastCheckedAtIso: state.lastCheckedAtIso
      }
    }

    const verified = verifyDesktopLeaseEd25519(state.lease, verifyKey, nowSec)
    const graceRemainingHours =
      verified.mode === 'EXPIRED_READ_ONLY'
        ? 0
        : Math.max(0, Math.round(((state.lease.offlineGraceUntilSec - nowSec) / 3600) * 10) / 10)

    return {
      ...(this.#licensingMode ? { licensingMode: this.#licensingMode } : {}),
      entitlementMode: verified.mode,
      entitledForPreCheck: verified.entitled,
      readOnlyDegraded: !verified.entitled,
      controlPlaneOrigin: state.controlPlaneOrigin,
      seatId: state.seatId,
      subscriptionId: state.subscriptionId ?? state.lease.subscriptionId,
      subscriptionStatus: state.lease.status,
      seatsUsed: state.seatsUsed,
      maxSeats: state.maxSeats,
      validUntilIso: new Date(state.lease.validUntilSec * 1000).toISOString(),
      offlineGraceUntilIso: new Date(state.lease.offlineGraceUntilSec * 1000).toISOString(),
      graceRemainingHours,
      activeRulePackVersion: parsedPack.rulePackVersion,
      activeRulePackSha256: packSha256,
      rulePackRuleCount: parsedPack.rules.length,
      rulePackSource,
      lastCheckedAtIso: state.lastCheckedAtIso
    }
  }

  async activateSeat(req: ClinArcActivateSeatRequest): Promise<ClinArcLicenseAndRuleStatus> {
    const cleanCode = req.activationCode.trim().toUpperCase()
    if (!ACTIVATION_CODE_RE.test(cleanCode)) {
      throw new Error('Invalid seat activation code format (expected CLINARC-ACT-XXXX-XXXX-XXXX).')
    }

    this.#assertLicensingAvailable()
    const state = this.#readPersistedState()
    const origin = this.#resolveOrigin(state, req.controlPlaneOrigin)
    const bodyText = JSON.stringify({
      activationCode: cleanCode,
      deviceFingerprintSha256: this.deviceFingerprintSha256,
      appVersion: this.#appVersion
    })
    const targetUrl = `${origin}/v1/licenses/activate`
    this.#assertEgressAllowed(origin, { url: targetUrl, method: 'POST', bodyPreview: bodyText })

    const resp = await this.#fetchFn(targetUrl, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: bodyText
    })
    const payload = (await resp.json().catch(() => ({}))) as {
      error?: string
      seatId?: string
      subscriptionId?: string
      lease?: DesktopSignedLicenseLease
      publicKeyPem?: string
      seatsUsed?: number
      maxSeats?: number
    }
    if (!resp.ok || !payload.lease) {
      throw new Error(`Seat activation failed: ${payload.error ?? `HTTP_${resp.status}`}`)
    }

    const verifyKey = this.#trustedKey(state, payload.publicKeyPem)
    if (!verifyKey) {
      throw new Error('No trusted Ed25519 public key is available to verify the lease.')
    }

    const nowSec = this.#clockNowSec()
    const check = verifyDesktopLeaseEd25519(payload.lease, verifyKey, nowSec)
    if (!check.signatureValid || !check.entitled) {
      throw new Error('Ed25519 lease signature verification failed on activated seat.')
    }

    const nextState: PersistedDesktopLicenseState = {
      ...state,
      schemaVersion: 1,
      controlPlaneOrigin: origin,
      seatId: payload.seatId,
      subscriptionId: payload.subscriptionId ?? payload.lease.subscriptionId,
      seatsUsed: payload.seatsUsed,
      maxSeats: payload.maxSeats,
      lease: payload.lease,
      publicKeyPem: verifyKey,
      lastCheckedAtIso: new Date(nowSec * 1000).toISOString()
    }
    this.#writePersistedState(nextState)
    return this.getStatus(nowSec)
  }

  async refreshLease(options?: { readonly controlPlaneOrigin?: string }): Promise<{
    readonly offlineFallback: boolean
    readonly status: ClinArcLicenseAndRuleStatus
  }> {
    this.#assertLicensingAvailable()
    const state = this.#readPersistedState()
    const subId = state.subscriptionId ?? state.lease?.subscriptionId
    if (!subId) {
      throw new Error('No activated subscription on this workstation to refresh.')
    }
    if (
      typeof state.seatId !== 'string' ||
      state.seatId.length === 0 ||
      !existsSync(join(this.#storageDir, 'device-seed.bin'))
    ) {
      // Legacy caches keep their signed expiry, but cannot mint unbound replacement leases.
      throw new Error('SEAT_BINDING_REQUIRED_REACTIVATE')
    }

    const origin = this.#resolveOrigin(state, options?.controlPlaneOrigin)
    const bodyText = JSON.stringify({
      subscriptionId: subId,
      seatId: state.seatId,
      deviceFingerprintSha256: this.deviceFingerprintSha256
    })
    const targetUrl = `${origin}/v1/licenses/refresh`
    this.#assertEgressAllowed(origin, { url: targetUrl, method: 'POST', bodyPreview: bodyText })

    const nowSec = this.#clockNowSec()
    try {
      const resp = await this.#fetchFn(targetUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: bodyText
      })
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string }
        if (
          (resp.status === 400 && errBody.error === 'SEAT_BINDING_REQUIRED') ||
          (resp.status === 403 && errBody.error === 'SEAT_NOT_ACTIVE')
        ) {
          throw new SeatLeaseRenewalError(`${errBody.error}_REACTIVATE`)
        }
        throw new Error(errBody.error ?? `HTTP_${resp.status}`)
      }
      const data = (await resp.json()) as {
        lease: DesktopSignedLicenseLease
        publicKeyPem?: string
      }
      const verifyKey = this.#trustedKey(state, data.publicKeyPem)
      if (!verifyKey) {
        throw new Error('Missing Ed25519 verification key for refreshed lease.')
      }
      if (data.lease.subscriptionId !== subId) {
        throw new Error('Refreshed lease belongs to a different subscription.')
      }
      const verified = verifyDesktopLeaseEd25519(data.lease, verifyKey, nowSec)
      if (!verified.signatureValid) {
        throw new Error('Refreshed lease failed Ed25519 signature verification.')
      }

      this.#writePersistedState({
        ...state,
        controlPlaneOrigin: origin,
        lease: data.lease,
        publicKeyPem: verifyKey,
        lastCheckedAtIso: new Date(nowSec * 1000).toISOString()
      })
      return { offlineFallback: false, status: this.getStatus(nowSec) }
    } catch (error) {
      if (error instanceof SeatLeaseRenewalError) throw error
      // Never extend the signed deadline when renewal is unavailable or invalid.
      // Offline-first fallback: evaluate local Ed25519 lease within 72h offline grace window
      return { offlineFallback: true, status: this.getStatus(nowSec) }
    }
  }

  /** Public pricing page of the configured control plane (licensed builds only). */
  purchasePageUrl(): string {
    this.#assertLicensingAvailable()
    return `${this.#resolveOrigin(this.#readPersistedState())}/pricing`
  }

  /**
   * Asks the control plane for a Stripe customer-portal URL, proving this computer holds an
   * activated seat (the same proof as lease refresh). Returns only billing.stripe.com URLs.
   */
  async billingPortalUrl(): Promise<string> {
    this.#assertLicensingAvailable()
    const state = this.#readPersistedState()
    const subscriptionId = state.subscriptionId ?? state.lease?.subscriptionId
    if (!subscriptionId || !state.seatId) {
      throw new Error('BILLING_REQUIRES_ACTIVATION: Activate this computer first.')
    }
    const origin = this.#resolveOrigin(state)
    const bodyText = JSON.stringify({
      subscriptionId,
      seatId: state.seatId,
      deviceFingerprintSha256: this.deviceFingerprintSha256
    })
    const targetUrl = `${origin}/v1/billing/portal`
    this.#assertEgressAllowed(origin, { url: targetUrl, method: 'POST', bodyPreview: bodyText })
    const resp = await this.#fetchFn(targetUrl, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: bodyText
    })
    const data = (await resp.json().catch(() => ({}))) as { url?: unknown; error?: unknown }
    if (!resp.ok) {
      const code = typeof data.error === 'string' ? data.error : `HTTP_${resp.status}`
      throw new Error(
        code === 'BILLING_NOT_SELF_SERVE'
          ? 'BILLING_NOT_SELF_SERVE: This license is billed by invoice. Write to support@clinarc.io.'
          : `BILLING_PORTAL_FAILED: ${code}`
      )
    }
    if (typeof data.url !== 'string' || !data.url.startsWith('https://billing.stripe.com/')) {
      throw new Error('BILLING_PORTAL_FAILED: unexpected portal address')
    }
    return data.url
  }

  async syncSignedRulePack(options?: {
    readonly controlPlaneOrigin?: string
    readonly targetVersion?: string
  }): Promise<ClinArcRulePackSyncOutcome> {
    this.#assertLicensingAvailable()
    const state = this.#readPersistedState()
    const origin = this.#resolveOrigin(state, options?.controlPlaneOrigin)

    const manifestUrl = `${origin}/v1/updates/manifest`
    this.#assertEgressAllowed(origin, { url: manifestUrl, method: 'GET' })

    const manifestResp = await this.#fetchFn(manifestUrl, { redirect: 'error' })
    if (!manifestResp.ok) {
      throw new Error(`Rule-pack manifest check failed: HTTP_${manifestResp.status}`)
    }
    const manifestData = (await manifestResp.json()) as {
      rulePack?: {
        version: string
        channel: 'stable' | 'canary'
        sha256: string
        signatureBase64: string
      }
      publicKeyPem?: string
    }

    const desiredVersion = options?.targetVersion?.trim() || manifestData.rulePack?.version
    if (!desiredVersion || !SEMVER_RE.test(desiredVersion)) {
      throw new Error('Invalid or missing semantic version in rule-pack manifest.')
    }

    const verifyKey = this.#trustedKey(state, manifestData.publicKeyPem)
    if (!verifyKey) {
      throw new Error('Missing Ed25519 public key to verify signed rule pack.')
    }

    const currentStatus = this.getStatus()
    if (
      !options?.targetVersion &&
      manifestData.rulePack &&
      currentStatus.activeRulePackVersion === desiredVersion &&
      currentStatus.activeRulePackSha256 === manifestData.rulePack.sha256
    ) {
      return {
        updated: false,
        previousVersion: currentStatus.activeRulePackVersion,
        activeVersion: currentStatus.activeRulePackVersion,
        sha256: currentStatus.activeRulePackSha256,
        ruleCount: currentStatus.rulePackRuleCount,
        status: currentStatus
      }
    }

    const packUrl = `${origin}/v1/updates/rule-pack/${encodeURIComponent(desiredVersion)}`
    this.#assertEgressAllowed(origin, { url: packUrl, method: 'GET' })
    const packResp = await this.#fetchFn(packUrl, { redirect: 'error' })
    if (!packResp.ok) {
      throw new Error(`Signed rule-pack download failed: HTTP_${packResp.status}`)
    }

    const headerSha256 =
      packResp.headers.get('x-clinarc-sha256') ?? manifestData.rulePack?.sha256 ?? ''
    const headerSig =
      packResp.headers.get('x-clinarc-ed25519-signature') ??
      manifestData.rulePack?.signatureBase64 ??
      ''
    const rawBytes = new Uint8Array(await packResp.arrayBuffer())

    if (
      !verifyDesktopRulePackEd25519(desiredVersion, rawBytes, headerSha256, headerSig, verifyKey)
    ) {
      throw new Error('RULE_PACK_ED25519_SIGNATURE_INVALID')
    }

    const decodedJson = Buffer.from(rawBytes).toString('utf8')
    const parsedPack = JSON.parse(decodedJson) as VersionedRulePack
    if (
      !parsedPack.packId ||
      parsedPack.rulePackVersion !== desiredVersion ||
      !Array.isArray(parsedPack.rules) ||
      parsedPack.rules.length === 0
    ) {
      throw new Error('RULE_PACK_SCHEMA_INVALID')
    }

    const packsDir = join(this.#storageDir, 'rule-packs')
    mkdirSync(packsDir, { recursive: true })
    const savedPath = join(packsDir, `core-consistency-${desiredVersion}.json`)
    writeFileSync(savedPath, Buffer.from(rawBytes), { mode: 0o600 })

    const nowIso = new Date(this.#clockNowSec() * 1000).toISOString()
    this.#writePersistedState({
      ...state,
      controlPlaneOrigin: origin,
      publicKeyPem: verifyKey,
      hotRulePack: {
        version: desiredVersion,
        channel: manifestData.rulePack?.channel ?? 'stable',
        sha256: headerSha256,
        signatureBase64: headerSig,
        filePath: savedPath,
        updatedAtIso: nowIso
      },
      lastCheckedAtIso: nowIso
    })

    const nextStatus = this.getStatus()
    return {
      updated: true,
      previousVersion: currentStatus.activeRulePackVersion,
      activeVersion: nextStatus.activeRulePackVersion,
      sha256: headerSha256,
      ruleCount: parsedPack.rules.length,
      status: nextStatus
    }
  }

  #normalizeAndValidateOrigin(rawOrigin: string): string {
    const parsed = new URL(rawOrigin)
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1'
    if (parsed.protocol !== 'https:' && !isLoopback) {
      throw new Error('Control-plane origin must use HTTPS (or local loopback during testing).')
    }
    return parsed.origin
  }

  #assertEgressAllowed(
    allowedOrigin: string,
    req: { url: string; method: string; bodyPreview?: string }
  ): void {
    const guard = new ClinArcNetworkEgressGuard({
      offlinePreReviewOnly: true,
      allowedControlPlaneOrigins: [allowedOrigin],
      allowedModelGatewayOrigins: []
    })
    const decision = guard.evaluate(req)
    if (!decision.allowed) {
      throw new Error(`ClinArc network egress blocked: ${decision.reason}`)
    }
  }

  #readPersistedState(): PersistedDesktopLicenseState {
    if (!existsSync(this.stateFilePath)) {
      return {
        schemaVersion: 1,
        controlPlaneOrigin: this.#defaultControlPlaneOrigin
      }
    }
    try {
      const parsed = JSON.parse(
        readFileSync(this.stateFilePath, 'utf8')
      ) as PersistedDesktopLicenseState
      if (parsed.schemaVersion === 1 && typeof parsed.controlPlaneOrigin === 'string') {
        return this.#lockControlPlaneOrigin
          ? { ...parsed, controlPlaneOrigin: this.#defaultControlPlaneOrigin }
          : parsed
      }
    } catch {
      // Fall through to clean default
    }
    return {
      schemaVersion: 1,
      controlPlaneOrigin: this.#defaultControlPlaneOrigin
    }
  }

  #writePersistedState(state: PersistedDesktopLicenseState): void {
    writeFileSync(this.stateFilePath, JSON.stringify(state, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    })
  }
}
