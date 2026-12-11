import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  CLINARC_IPC_CHANNELS,
  type ClinArcActivateSeatRequest,
  type ClinArcConfigureSlmRequest,
  type ClinArcSlmDisambiguationOutcome,
  type ClinArcSlmStatus,
  type ClinArcDocumentPreviewModel,
  type ClinArcEvidenceVerificationOutcome,
  type ClinArcExportOutcome,
  type ClinArcFindingAnchor,
  type ClinArcLicenseAndRuleStatus,
  type ClinArcPreCheckSnapshot,
  type ClinArcRecordDispositionRequest,
  type ClinArcRulePackSyncOutcome,
  type ClinArcRunPreCheckRequest,
  type ClinArcRunProgress,
  CLINARC_RUN_PROGRESS_EVENT,
  type ClinArcRuleCoverageRecord,
  type ClinArcParseDiagnostic,
  type ClinArcSettings,
  isReasonCodeAllowed,
  decisionOutcomeCode,
  type ClinArcSavedSessionSummary,
  type ClinArcSourceInputItem,
  type ClinArcWorkbenchFinding
} from '../../shared/clinarc/ipc-contract.ts'
import { CORE_RULE_CATEGORIES, type RuleCategory } from '../../shared/clinarc/rule-dsl.ts'
import {
  ClinArcSessionStore,
  replaceLegacyRecoveryFile,
  type SessionKeyProtector
} from './review/session-store.ts'
import { ImmutableInputAuthority } from './immutable-input-authority.ts'
import { DesktopLicenseAndRuleUpdater } from './license/desktop-license-and-rule-updater.ts'
import {
  BUILTIN_CLINICAL_CONCEPTS,
  isInvasiveClinicalProcedure
} from './parser/clinical-synonyms.ts'
import {
  ingestClinicalFileSafely,
  isSupportedClinicalFile,
  SUPPORTED_CLINICAL_EXTENSIONS
} from './parser/file-format-ingest.ts'
import { computeRuleCoverage } from './rules/rule-coverage.ts'
import type { MinimalCloudEventPayload } from '../../shared/clinarc/contracts.ts'
import type { OfflineOcrPageProvider } from './parser/pdf-flate-layout-parser.ts'
import {
  recognizeScannedPdf,
  type OfflineOcrEngine,
  type ScannedPdfOcrResult
} from './ocr/scanned-pdf-ocr.ts'
import {
  evaluateConsistencyBundle,
  loadVersionedRulePack,
  type RuleEvaluationDocument
} from './rules/tristate-engine.ts'
import {
  HumanReviewSessionOwner,
  verifyEncryptedEvidenceBundleWithPassphrase,
  type PersistedReviewOwnerSnapshot
} from './review/review-session-and-export.ts'
import { exportOoxmlQaReviewReports } from './export/ooxml-qa-report-exporter.ts'
import {
  exportGenericCsvDraftSpec,
  type EdcDraftVisit,
  type EdcDraftForm,
  type EdcDraftMatrixCell
} from './edc/edc-draft-and-adapters.ts'
import type { DocumentFactIrBundle } from '../../shared/clinarc/fact-ir.ts'
import { DEFAULT_SLM_CONFIG } from './eval/blind-eval-and-slm-gate.ts'
import { LlamaCppOrVllmDisambiguator } from './slm/disambiguator-adapter.ts'
import {
  LlamaServerLifecycleOwner,
  type LlamaServerLifecycleOptions
} from './slm/llama-server-lifecycle-owner.ts'

export interface ClinArcNativeDialogPort {
  showOpenDialog: (options: {
    readonly title?: string
    readonly properties: ReadonlyArray<'openFile' | 'openDirectory' | 'createDirectory'>
    readonly filters?: ReadonlyArray<{
      readonly name: string
      readonly extensions: readonly string[]
    }>
  }) => Promise<{ readonly canceled: boolean; readonly filePaths: readonly string[] }>
}

interface PersistedCoordinatorSessionFile {
  readonly schemaVersion: 1
  readonly ruleCoverage?: readonly ClinArcRuleCoverageRecord[]
  readonly parseDiagnostics?: readonly ClinArcParseDiagnostic[]
  readonly sessionId: string
  readonly selectedOutputDir?: string
  readonly updatedAtIso: string
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly sources: readonly ClinArcSourceInputItem[]
  readonly inputDigests: ReadonlyArray<{
    readonly documentId: string
    readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
    readonly sha256: string
    readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  }>
  readonly irBundles: readonly DocumentFactIrBundle[]
  readonly documentPreviews: readonly ClinArcDocumentPreviewModel[]
  readonly workbenchFindings: readonly ClinArcWorkbenchFinding[]
  readonly reviewOwner: PersistedReviewOwnerSnapshot
}

interface ActiveClinArcSession {
  readonly stateFilePath: string
  readonly revision: number
  readonly selectedOutputDir: string
  readonly sessionId: string
  readonly authority: ImmutableInputAuthority
  readonly reviewOwner: HumanReviewSessionOwner
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly sources: readonly ClinArcSourceInputItem[]
  readonly inputDigests: ReadonlyArray<{
    documentId: string
    role: 'PROTOCOL' | 'SOA' | 'ICF'
    sha256: string
    parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  }>
  readonly irBundles: readonly DocumentFactIrBundle[]
  readonly documentPreviews: readonly ClinArcDocumentPreviewModel[]
  readonly findingsMap: Map<string, ClinArcWorkbenchFinding>
  readonly ruleCoverage: readonly ClinArcRuleCoverageRecord[]
  readonly parseDiagnostics: readonly ClinArcParseDiagnostic[]
}

export class ClinArcMainCoordinator {
  readonly #sessions = new Map<string, ActiveClinArcSession>()
  readonly #sessionIndexDir: string
  readonly #store: ClinArcSessionStore<PersistedCoordinatorSessionFile>
  readonly #ocrProvider?: OfflineOcrPageProvider
  readonly #ocrEngine?: OfflineOcrEngine
  /** OCR text of scanned PDF pages, by the SHA-256 of the file's bytes. */
  readonly #ocrResults = new Map<string, ScannedPdfOcrResult>()
  readonly #licenseManager: DesktopLicenseAndRuleUpdater
  readonly #slmFetchFn?: typeof fetch
  readonly #slmLifecycle: LlamaServerLifecycleOwner
  #slmAutoManaged = false
  #slmDisambiguator: LlamaCppOrVllmDisambiguator
  #appVersion?: string
  #eventSink?: (event: MinimalCloudEventPayload) => void

  constructor(
    options?:
      | string
      | {
          rulePackPath?: string
          sessionKeyProtector?: SessionKeyProtector
          sessionIndexDir?: string
          licenseStorageDir?: string
          ocrProvider?: OfflineOcrPageProvider
          /** Offline OCR for scanned PDF pages; run by prepareOcr() before runPreCheck(). */
          ocrEngine?: OfflineOcrEngine
          licenseManager?: DesktopLicenseAndRuleUpdater
          fetchFn?: typeof fetch
          slmFetchFn?: typeof fetch
          slmLifecycleOptions?: Partial<LlamaServerLifecycleOptions>
          pinnedPublicKeyPem?: string
          pinnedControlPlaneOrigin?: string
          appVersion?: string
          enforceActivationGate?: boolean
          clockNowSec?: () => number
          defaultControlPlaneOrigin?: string
          lockControlPlaneOrigin?: boolean
          allowTrustOnFirstUse?: boolean
          licensingMode?: 'LICENSED' | 'EVALUATION'
          /** Receives content-free rule/status counters after each pre-check. */
          eventSink?: (event: MinimalCloudEventPayload) => void
        }
  ) {
    if (typeof options === 'string') {
      this.#sessionIndexDir = join(tmpdir(), 'clinarc-session-registry')
      this.#licenseManager = new DesktopLicenseAndRuleUpdater({
        storageDir: join(this.#sessionIndexDir, 'license'),
        bundledRulePackPath: options
      })
    } else {
      this.#slmFetchFn = options?.slmFetchFn
      const bundledRulePackPath =
        options?.rulePackPath ??
        join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
      this.#sessionIndexDir = options?.sessionIndexDir ?? join(tmpdir(), 'clinarc-session-registry')
      this.#ocrProvider = options?.ocrProvider
      this.#ocrEngine = options?.ocrEngine
      this.#licenseManager =
        options?.licenseManager ??
        new DesktopLicenseAndRuleUpdater({
          storageDir: options?.licenseStorageDir ?? join(this.#sessionIndexDir, 'license'),
          bundledRulePackPath,
          fetchFn: options?.fetchFn,
          pinnedPublicKeyPem: options?.pinnedPublicKeyPem,
          pinnedControlPlaneOrigin: options?.pinnedControlPlaneOrigin,
          appVersion: options?.appVersion,
          enforceActivationGate: options?.enforceActivationGate,
          clockNowSec: options?.clockNowSec,
          defaultControlPlaneOrigin: options?.defaultControlPlaneOrigin,
          lockControlPlaneOrigin: options?.lockControlPlaneOrigin,
          allowTrustOnFirstUse: options?.allowTrustOnFirstUse,
          licensingMode: options?.licensingMode
        })
      this.#appVersion = options?.appVersion
      this.#eventSink = options?.eventSink
    }
    this.#store = new ClinArcSessionStore(
      this.#sessionIndexDir,
      typeof options === 'object' ? options.sessionKeyProtector : undefined
    )
    const slmOpts =
      typeof options === 'object' && options !== null ? options.slmLifecycleOptions : undefined
    this.#slmLifecycle = new LlamaServerLifecycleOwner({
      storageDir: slmOpts?.storageDir ?? join(this.#sessionIndexDir, 'slm-runtime'),
      binaryPath: slmOpts?.binaryPath,
      ggufPath: slmOpts?.ggufPath,
      expectedSha256: slmOpts?.expectedSha256,
      port: slmOpts?.port ?? 8080,
      contextSize: slmOpts?.contextSize ?? 4096,
      threads: slmOpts?.threads,
      idleTimeoutMs: slmOpts?.idleTimeoutMs,
      gracefulStopTimeoutMs: slmOpts?.gracefulStopTimeoutMs,
      healthPollIntervalMs: slmOpts?.healthPollIntervalMs,
      fetchFn: slmOpts?.fetchFn ?? this.#slmFetchFn,
      spawnFn: slmOpts?.spawnFn,
      inspectPidCommandFn: slmOpts?.inspectPidCommandFn
    })
    this.#slmAutoManaged = this.#slmLifecycle.isConfiguredForManagedSpawn
    this.#slmDisambiguator = new LlamaCppOrVllmDisambiguator(
      {
        ...DEFAULT_SLM_CONFIG,
        modelId: 'clinarc-slm-4b-mvp-rc',
        endpointUrl: this.#slmLifecycle.endpointUrl
      },
      { fetchFn: this.#slmFetchFn }
    )
  }

  async getSlmStatus(): Promise<ClinArcSlmStatus> {
    const cfg = this.#slmDisambiguator.config
    const snap = this.#slmLifecycle.getSnapshot()
    const reachable = cfg.slmEnabled ? await this.#slmDisambiguator.checkHealth() : false
    return {
      enabled: cfg.slmEnabled,
      backend: cfg.backend,
      modelId: cfg.modelId,
      endpointUrl: cfg.endpointUrl,
      reachable,
      autoManaged: this.#slmAutoManaged,
      managedProcessState: snap.state,
      pid: snap.pid,
      weightsVerified: snap.weightsVerified,
      verifiedModelSha256: snap.verifiedSha256,
      lastError: snap.lastError
    }
  }

  async configureSlm(req: ClinArcConfigureSlmRequest): Promise<ClinArcSlmStatus> {
    const prev = this.#slmDisambiguator.config
    if (
      req.binaryPath !== undefined ||
      req.ggufPath !== undefined ||
      req.expectedSha256 !== undefined ||
      req.port !== undefined ||
      req.idleTimeoutMs !== undefined
    ) {
      this.#slmLifecycle.configure({
        binaryPath: req.binaryPath,
        ggufPath: req.ggufPath,
        expectedSha256: req.expectedSha256,
        port: req.port,
        idleTimeoutMs: req.idleTimeoutMs
      })
    }
    if (req.autoManageProcess !== undefined) {
      this.#slmAutoManaged = req.autoManageProcess
    } else if (this.#slmLifecycle.isConfiguredForManagedSpawn && !req.endpointUrl) {
      this.#slmAutoManaged = true
    }

    if (!req.enabled) {
      await this.#slmLifecycle.stop('STOPPED')
    } else if (this.#slmAutoManaged) {
      await this.#slmLifecycle.ensureRunning()
    }

    const resolvedEndpoint = this.#slmAutoManaged
      ? this.#slmLifecycle.endpointUrl
      : req.endpointUrl?.trim() || prev.endpointUrl

    this.#slmDisambiguator = new LlamaCppOrVllmDisambiguator(
      {
        slmEnabled: req.enabled,
        backend: 'local-llama-cpp',
        modelId: req.modelId?.trim() || prev.modelId,
        endpointUrl: resolvedEndpoint
      },
      { fetchFn: this.#slmFetchFn }
    )
    return this.getSlmStatus()
  }

  async disambiguateFinding(req: {
    sessionId: string
    findingId: string
  }): Promise<ClinArcSlmDisambiguationOutcome> {
    const session = this.#requireSession(req.sessionId)
    const finding = session.findingsMap.get(req.findingId)
    if (!finding) {
      throw new Error(`Unknown ClinArc finding: ${req.findingId}`)
    }
    if (finding.state !== 'NEEDS_HUMAN_VERIFICATION') {
      return {
        findingId: finding.findingId,
        state: finding.state,
        note: `SLM override blocked: deterministic ${finding.state} cannot be altered by SLM.`,
        usedLiveModel: false,
        quoteVerified: false,
        overrideBlocked: true
      }
    }
    if (this.#slmDisambiguator.isEnabled && this.#slmAutoManaged) {
      await this.#slmLifecycle.ensureRunning()
      this.#slmLifecycle.touchActivity()
    }
    const packInfo = loadVersionedRulePack(this.#licenseManager.resolveActiveRulePackPath())
    const contextCategory: RuleCategory | undefined =
      CORE_RULE_CATEGORIES[finding.ruleId] ??
      packInfo.pack.rules.find((r) => r.ruleId === finding.ruleId)?.category
    if (!contextCategory) {
      return {
        findingId: finding.findingId,
        state: finding.state,
        note: `SLM not applicable: rule ${finding.ruleId} has no known category; routed to human reviewer.`,
        usedLiveModel: false,
        quoteVerified: false,
        overrideBlocked: true
      }
    }
    const leftText = finding.verbatimQuotes[0] || finding.summary
    const rightText = finding.verbatimQuotes[1] || finding.remediationGuidance || finding.summary
    const res = await this.#slmDisambiguator.disambiguateAsync({
      leftText,
      rightText,
      contextCategory
    })
    return {
      findingId: finding.findingId,
      ...res
    }
  }

  async dispose(): Promise<void> {
    await this.#ocrEngine?.dispose()
    await this.#slmLifecycle.dispose()
  }

  getLicenseStatus(): ClinArcLicenseAndRuleStatus {
    return this.#licenseManager.getStatus()
  }

  purchasePageUrl(): string {
    return this.#licenseManager.purchasePageUrl()
  }

  billingPortalUrl(): Promise<string> {
    return this.#licenseManager.billingPortalUrl()
  }

  activateSeat(req: ClinArcActivateSeatRequest): Promise<ClinArcLicenseAndRuleStatus> {
    return this.#licenseManager.activateSeat(req)
  }

  refreshLicenseLease(req?: { controlPlaneOrigin?: string }): Promise<{
    readonly offlineFallback: boolean
    readonly status: ClinArcLicenseAndRuleStatus
  }> {
    return this.#licenseManager.refreshLease(req)
  }

  syncRulePackUpdate(req?: {
    controlPlaneOrigin?: string
    targetVersion?: string
  }): Promise<ClinArcRulePackSyncOutcome> {
    return this.#licenseManager.syncSignedRulePack(req)
  }

  /**
   * Reads the scanned pages of the request's PDF sources with offline OCR, so runPreCheck() can
   * use their text. Runs on this computer only; results are kept in memory by file digest.
   * Unreadable or unsupported files are left to runPreCheck(), which reports them.
   */
  async prepareOcr(
    req: Pick<ClinArcRunPreCheckRequest, 'sources'>,
    onProgress?: (progress: ClinArcRunProgress) => void
  ): Promise<void> {
    if (!this.#ocrEngine || this.#licenseManager.getStatus().readOnlyDegraded) return
    for (const src of req.sources) {
      if (extname(src.filePath).toLowerCase() !== '.pdf') continue
      let buf: Buffer
      try {
        buf = readFileSync(src.filePath)
      } catch {
        continue
      }
      const sha256 = createHash('sha256').update(buf).digest('hex')
      if (this.#ocrResults.has(sha256)) continue
      try {
        this.#ocrResults.set(
          sha256,
          await recognizeScannedPdf(buf, this.#ocrEngine, {
            onPage: (page, pages) => onProgress?.({ stage: 'OCR', role: src.role, page, pages })
          })
        )
      } catch {
        // OCR is best effort: without it the scanned pages are reported as unreadable.
        continue
      }
      while (this.#ocrResults.size > 12) {
        this.#ocrResults.delete(this.#ocrResults.keys().next().value!)
      }
    }
  }

  runPreCheck(req: ClinArcRunPreCheckRequest): ClinArcPreCheckSnapshot {
    const licStatus = this.#licenseManager.getStatus()
    if (licStatus.readOnlyDegraded) {
      throw new Error(
        'LICENSE_LEASE_EXPIRED_READ_ONLY: Offline 72-hour grace period has expired or lease is invalid. Existing review sessions remain accessible in read-only mode; refresh or activate your seat to run new pre-checks.'
      )
    }

    if (req.sources.length === 0) {
      throw new Error('At least one clinical source file (Protocol / SoA / ICF) is required.')
    }
    if (!req.outputDir?.trim()) {
      throw new Error('OUTPUT_DIR_REQUIRED: Choose an output folder before running the pre-check.')
    }
    if (!req.actorAlias?.trim()) {
      throw new Error(
        'REVIEWER_REQUIRED: Set a reviewer name in Settings before running the pre-check.'
      )
    }
    for (const src of req.sources) {
      if (!isSupportedClinicalFile(src.filePath)) {
        throw new Error(
          `UNSUPPORTED_FILE_TYPE: ${src.role} file "${src.filePath}" is not a supported type (${SUPPORTED_CLINICAL_EXTENSIONS.join(', ')}).`
        )
      }
    }
    let authority = new ImmutableInputAuthority(req.outputDir)
    const selectedOutputDir = authority.outputRoot
    const sourceDir = dirname(req.sources[0].filePath)
    const activeRulePackPath = this.#licenseManager.resolveActiveRulePackPath()
    const packInfo = loadVersionedRulePack(activeRulePackPath)
    const knownConceptKeys = new Set<string>([
      ...BUILTIN_CLINICAL_CONCEPTS.map((c) => c.canonicalKey),
      ...Object.keys(packInfo.pack.synonyms ?? {})
    ])

    const irBundles: DocumentFactIrBundle[] = []
    const documentPreviews: ClinArcDocumentPreviewModel[] = []
    const inputDigests: Array<{
      documentId: string
      role: 'PROTOCOL' | 'SOA' | 'ICF'
      sha256: string
      parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
    }> = []

    for (const src of req.sources) {
      const lease = authority.registerReadOnlySource(src.documentId, src.role, src.filePath)
      const { ir, preview } = ingestClinicalFileSafely({
        documentId: lease.documentId,
        documentRole: src.role,
        versionId: `sha256:${lease.sha256}`,
        filePath: lease.realPath,
        ocrProvider: this.#ocrProvider,
        ocrPages: this.#ocrResults.get(lease.sha256)?.pages,
        extraSynonyms: packInfo.pack.synonyms
      })
      irBundles.push(ir)
      documentPreviews.push({ ...preview, sha256: lease.sha256 })
      inputDigests.push({
        documentId: lease.documentId,
        role: src.role,
        sha256: lease.sha256,
        parseStatus: ir.parseStatus
      })
    }

    const ruleDocs: RuleEvaluationDocument[] = irBundles.map((ir) => ({
      documentId: ir.documentId,
      role: ir.documentRole as 'PROTOCOL' | 'SOA' | 'ICF',
      parseStatus: ir.parseStatus,
      sha256: ir.sha256,
      versionId: ir.versionId,
      facts: ir.facts.map((f) => ({
        key: f.procedureKey,
        visitLabel: f.visitLabel,
        anchorEvent: f.timepoint?.anchorEvent,
        nominalOffset: f.timepoint?.nominalOffset,
        windowLower: f.timepoint?.windowLower,
        windowUpper: f.timepoint?.windowUpper,
        unit: f.timepoint?.unit,
        operator: f.operator,
        threshold: f.numericThreshold,
        thresholdUnit: f.thresholdUnit,
        expectedCount: f.expectedCount,
        isProcedureMention:
          f.category === 'PROTOCOL_STATEMENT' &&
          f.requirementLevel !== 'OPTIONAL' &&
          knownConceptKeys.has(f.procedureKey),
        totalVisits: f.totalVisits,
        bloodVolumeMl: f.bloodVolumeMl,
        sampleSizeN: f.sampleSizeN,
        armRatio: f.armRatio,
        armCount: f.armCount,
        isConditional: f.requirementLevel === 'CONDITIONAL',
        isInvasive:
          f.isInvasive ?? isInvasiveClinicalProcedure(f.procedureLabel, packInfo.pack.synonyms),
        parseStatus: f.parseStatus,
        evidence: {
          documentId: f.evidence.documentId,
          documentRole: f.evidence.documentRole as 'PROTOCOL' | 'SOA' | 'ICF',
          versionId: f.evidence.versionId,
          sha256: f.evidence.sha256,
          pageNumber: f.evidence.pageNumber,
          sectionHeading: f.evidence.sectionHeading,
          tableId: f.evidence.tableId,
          cellRef: f.evidence.cellRef,
          verbatimQuote: f.evidence.verbatimQuote,
          ...(f.evidence.bbox ? { bbox: f.evidence.bbox } : {}),
          footnoteMarkers: f.evidence.footnoteMarkers
        }
      }))
    }))

    // Most protocols carry the schedule of activities as a table inside the protocol. When no
    // separate SoA file is supplied, the schedule tables recognized in the protocol are evaluated
    // as the SoA (and removed from the protocol view, so a fact is never compared with itself).
    if (!ruleDocs.some((d) => d.role === 'SOA')) {
      const protocolIndex = ruleDocs.findIndex((d) => d.role === 'PROTOCOL')
      const protocol = ruleDocs[protocolIndex]
      const scheduleFacts = protocol?.facts.filter((f) => f.evidence.tableId !== undefined) ?? []
      if (protocol && scheduleFacts.length > 0) {
        ruleDocs[protocolIndex] = {
          ...protocol,
          facts: protocol.facts.filter((f) => f.evidence.tableId === undefined)
        }
        ruleDocs.push({
          ...protocol,
          role: 'SOA',
          facts: scheduleFacts,
          derivedFromProtocol: true
        })
      }
    }

    const rawFindings = evaluateConsistencyBundle(packInfo, ruleDocs)
    const findingsMap = new Map<string, ClinArcWorkbenchFinding>()
    for (const rf of rawFindings) {
      const anchors: ClinArcFindingAnchor[] = rf.evidence.map((e) => ({
        documentId: e.documentId,
        documentRole: e.documentRole,
        pageNumber: e.pageNumber,
        sectionHeading: e.sectionHeading,
        tableId: e.tableId,
        cellRef: e.cellRef,
        verbatimQuote: e.verbatimQuote,
        ...(e.bbox ? { bbox: e.bbox } : {}),
        footnoteMarkers: e.footnoteMarkers
      }))
      findingsMap.set(rf.findingId, {
        findingId: rf.findingId,
        ruleId: rf.ruleId,
        state: rf.state,
        parseStatus: rf.parseStatus,
        summary: rf.summary,
        sourceEvidence: rf.evidence,
        rulePackVersion: rf.rulePackVersion,
        rulePackSha256: rf.rulePackSha256,
        remediationGuidance: rf.remediationGuidance,
        verbatimQuotes: rf.evidence.map((e) => e.verbatimQuote),
        anchors,
        category: rf.category,
        severity: rf.severity
      })
    }

    const ruleCoverage = computeRuleCoverage(packInfo.pack, ruleDocs, rawFindings)
    const parseDiagnostics: ClinArcParseDiagnostic[] = irBundles.flatMap((ir) =>
      ir.diagnostics.map((d) => ({
        documentId: ir.documentId,
        role: ir.documentRole as 'PROTOCOL' | 'SOA' | 'ICF',
        status: d.status,
        reasonCode: d.reasonCode,
        startPage: d.pageRange.startPage,
        endPage: d.pageRange.endPage,
        ...(d.sectionHeading ? { sectionHeading: d.sectionHeading } : {}),
        ...(d.tableId ? { tableId: d.tableId } : {}),
        message: d.message
      }))
    )

    const requestedId = this.#legacySummaries().some((item) => item.sessionId === req.sessionId)
      ? req.sessionId + '-' + randomUUID()
      : req.sessionId
    const { stateFilePath, sessionId } = this.#store.allocate(requestedId)
    authority = authority.createReviewRound()
    const reviewOwner = new HumanReviewSessionOwner({
      sourceDir,
      outputDir: authority.outputRoot,
      actorAlias: req.actorAlias,
      inputDigests,
      initialFindings: Array.from(findingsMap.values())
    })

    const session: ActiveClinArcSession = {
      sessionId,
      stateFilePath,
      revision: 0,
      selectedOutputDir,
      authority,
      reviewOwner,
      rulePackVersion: packInfo.pack.rulePackVersion,
      rulePackSha256: packInfo.sha256,
      sources: req.sources,
      inputDigests,
      irBundles,
      documentPreviews,
      findingsMap,
      ruleCoverage,
      parseDiagnostics
    }
    const snapshot = this.#commitSession(session, (next) => this.#snapshotOf(next))
    this.#emitRuleCounters(packInfo.pack.rulePackVersion, rawFindings, irBundles)
    return snapshot
  }

  #emitRuleCounters(
    rulePackVersion: string,
    findings: ReadonlyArray<{ readonly ruleId: string; readonly state: string }>,
    irBundles: readonly DocumentFactIrBundle[]
  ): void {
    if (!this.#eventSink) return
    const versionId = rulePackVersion.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64)
    try {
      for (const f of findings.slice(0, 200)) {
        this.#eventSink({
          schemaVersion: 1,
          eventType: 'RULE_STATUS_COUNTER',
          ruleId: f.ruleId,
          status: f.state as MinimalCloudEventPayload['status'],
          versionId
        })
      }
      for (const ir of irBundles) {
        if (ir.parseStatus === 'PARSED_CLEAN') continue
        this.#eventSink({
          schemaVersion: 1,
          eventType: 'RULE_STATUS_COUNTER',
          status: ir.parseStatus,
          versionId
        })
      }
    } catch {
      // Counters are best-effort and never block a review.
    }
  }

  recordDisposition(req: ClinArcRecordDispositionRequest): ClinArcPreCheckSnapshot {
    if (this.#licenseManager.getStatus().readOnlyDegraded) {
      throw new Error(
        'LICENSE_READ_ONLY: Activate or refresh your license to record a review decision.'
      )
    }
    if (req.reasonCode !== undefined && !isReasonCodeAllowed(req.action, req.reasonCode)) {
      throw new Error(
        `REASON_CODE_INVALID: ${req.reasonCode} is not a valid reason for ${req.action}.`
      )
    }
    const session = this.#requireSession(req.sessionId)
    const snapshot = this.#commitSession(session, (next) => {
      const updated = next.reviewOwner.recordDisposition({
        findingId: req.findingId,
        action: req.action,
        reasonCode: req.reasonCode,
        rationale: req.rationale,
        actorAlias: req.actorAlias,
        elapsedMs: req.elapsedMs
      })
      const prev = next.findingsMap.get(req.findingId)
      if (prev) {
        next.findingsMap.set(req.findingId, {
          ...prev,
          disposition: updated.disposition,
          reviewerRationale: updated.reviewerRationale,
          reviewReasonCode: updated.reviewReasonCode as ClinArcWorkbenchFinding['reviewReasonCode'],
          reviewedBy: updated.reviewedBy,
          reviewedAtIso: updated.reviewedAtIso,
          reviewElapsedMs: updated.reviewElapsedMs,
          reviewDecisionCount: updated.reviewDecisionCount
        })
      }
      return this.#snapshotOf(next)
    })
    this.#emitDecisionCounter(session.rulePackVersion, req)
    return snapshot
  }

  /** Counts a decision by rule and outcome code only: never the note, quote or document text. */
  #emitDecisionCounter(rulePackVersion: string, req: ClinArcRecordDispositionRequest): void {
    if (!this.#eventSink) return
    const ruleId = this.#sessions.get(req.sessionId)?.findingsMap.get(req.findingId)?.ruleId
    if (!ruleId) return
    try {
      this.#eventSink({
        schemaVersion: 1,
        eventType: 'DECISION_COUNTER',
        ruleId,
        status: decisionOutcomeCode(req.action, req.reasonCode),
        versionId: rulePackVersion.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64)
      })
    } catch {
      // Counters are best-effort and never block a review.
    }
  }

  exportQaReport(req: {
    sessionId: string
    actorAlias: string
    passphrase?: string
  }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    return this.#commitSession(session, (next) => {
      // The evidence bundle is only useful if someone can open it later, so it is written only
      // when the reviewer supplies a passphrase.
      const cleanPassphrase = req.passphrase?.trim()
      const keyInput = cleanPassphrase ? { passphrase: cleanPassphrase } : undefined
      const context = {
        appVersion: this.#appVersion,
        rulePackVersion: next.rulePackVersion,
        rulePackSha256: next.rulePackSha256,
        ruleCoverage: next.ruleCoverage,
        parseDiagnostics: next.parseDiagnostics
      }
      const textExports = next.reviewOwner.exportQaReviewReport(req.actorAlias, keyInput, context)
      const ooxmlExports = exportOoxmlQaReviewReports({
        outputDir: next.authority.outputRoot,
        inputDigests: next.inputDigests,
        findings: next.reviewOwner.toPersistedSnapshot().findings,
        events: next.reviewOwner.events,
        context
      })
      return {
        outputDir: next.authority.outputRoot,
        exportedFiles: [
          ooxmlExports.docxPath,
          ooxmlExports.xlsxPath,
          textExports.markdownPath,
          textExports.jsonPath,
          textExports.csvPath,
          ...(textExports.encryptedBundlePath ? [textExports.encryptedBundlePath] : [])
        ],
        encryptedBundlePath: textExports.encryptedBundlePath,
        ...(textExports.encryptedBundlePath ? { keyDerivation: 'scrypt-passphrase' as const } : {})
      }
    })
  }

  verifyEvidenceBundle(req: {
    bundlePath: string
    passphrase: string
  }): ClinArcEvidenceVerificationOutcome {
    return verifyEncryptedEvidenceBundleWithPassphrase(req.bundlePath, req.passphrase)
  }

  #legacySummaries(): ClinArcSavedSessionSummary[] {
    const path = join(this.#sessionIndexDir, 'sessions-index.json')
    if (!existsSync(path)) return []
    const contents = readFileSync(path, 'utf8')
    let items: unknown
    try {
      items = JSON.parse(contents)
    } catch (error) {
      if (error instanceof SyntaxError) return []
      throw error
    }
    if (!Array.isArray(items)) return []
    // A damaged legacy entry must never prevent opening a verified modern checkpoint.
    return items.filter(
      (item) =>
        typeof item?.sessionId === 'string' &&
        typeof item.outputDir === 'string' &&
        typeof item.stateFilePath === 'string' &&
        typeof item.updatedAtIso === 'string' &&
        typeof item.latestEventHash === 'string' &&
        Number.isInteger(item.findingCount) &&
        Number.isInteger(item.pendingCount) &&
        Array.isArray(item.roles) &&
        item.roles.every(
          (role: unknown) => role === 'PROTOCOL' || role === 'SOA' || role === 'ICF'
        ) &&
        existsSync(item.stateFilePath)
    )
  }

  listSessions(): readonly ClinArcSavedSessionSummary[] {
    const saved = this.#store.summaries()
    const migrated = new Set(saved.map((item) => item.stateFilePath))
    return [
      ...saved,
      ...this.#legacySummaries().filter(
        (item) => !migrated.has(this.#store.legacyPath(item.stateFilePath))
      )
    ].sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
  }

  loadSession(req: { stateFilePath: string }): ClinArcPreCheckSnapshot {
    const path = resolve(req.stateFilePath)
    const isLegacy = !this.#store.isManaged(path)
    if (isLegacy && !this.#legacySummaries().some((item) => resolve(item.stateFilePath) === path)) {
      throw new Error('Unregistered legacy ClinArc session file.')
    }
    const stateFilePath = isLegacy ? this.#store.legacyPath(path) : path
    const migrated =
      isLegacy && this.#store.summaries().some((item) => item.stateFilePath === stateFilePath)
    const checkpoint =
      !isLegacy || migrated
        ? this.#store.read(stateFilePath)
        : {
            state: JSON.parse(readFileSync(path, 'utf8')) as PersistedCoordinatorSessionFile,
            revision: 0
          }
    const { state: data, revision } = checkpoint
    if (data.schemaVersion !== 1 || !data.sessionId) {
      throw new Error('Invalid persisted ClinArc session file.')
    }

    const authority = new ImmutableInputAuthority(data.reviewOwner.outputDirReal)
    for (const src of data.sources) {
      const lease = authority.registerReadOnlySource(src.documentId, src.role, src.filePath)
      const expected = data.inputDigests.find((d) => d.documentId === src.documentId)
      if (expected && lease.sha256 !== expected.sha256) {
        throw new Error(
          `Source file "${src.filePath}" was modified on disk since pre-check (SHA-256 mismatch).`
        )
      }
    }

    // Re-verifies full SHA-256 review event hash chain before restoring
    const reviewOwner = HumanReviewSessionOwner.fromPersistedSnapshot(data.reviewOwner)
    const findingsMap = new Map<string, ClinArcWorkbenchFinding>()
    for (const f of data.workbenchFindings) {
      findingsMap.set(f.findingId, f)
    }

    const restored: ActiveClinArcSession = {
      sessionId: data.sessionId,
      stateFilePath,
      revision,
      selectedOutputDir: data.selectedOutputDir ?? authority.outputRoot,
      authority,
      reviewOwner,
      rulePackVersion: data.rulePackVersion,
      rulePackSha256: data.rulePackSha256,
      sources: data.sources,
      inputDigests: data.inputDigests,
      irBundles: data.irBundles,
      documentPreviews: data.documentPreviews,
      findingsMap,
      ruleCoverage: data.ruleCoverage ?? [],
      parseDiagnostics: data.parseDiagnostics ?? []
    }
    if (isLegacy) {
      if (
        basename(path) !== 'ClinArc_Session_State.json' ||
        dirname(path) !== authority.outputRoot
      ) {
        throw new Error('Legacy session path does not match its recorded output directory.')
      }
      if (!migrated) {
        const snapshot = this.#commitSession(restored, (next) => this.#snapshotOf(next))
        replaceLegacyRecoveryFile(path)
        return snapshot
      }
      const old = JSON.parse(readFileSync(path, 'utf8')) as {
        schemaVersion?: number
        sessionId?: string
      }
      if (old.schemaVersion === 1 && old.sessionId === data.sessionId)
        replaceLegacyRecoveryFile(path)
    }
    this.#sessions.set(restored.sessionId, restored)
    return this.#snapshotOf(restored)
  }

  /** Deletes a saved review round's checkpoint. Exported reports in the output folder are kept. */
  deleteSession(req: { stateFilePath: string }): readonly ClinArcSavedSessionSummary[] {
    const path = resolve(req.stateFilePath)
    if (!this.#store.isManaged(path)) {
      throw new Error(
        'SESSION_NOT_REGISTERED: Open a legacy session once to migrate it before deleting it.'
      )
    }
    for (const [id, session] of this.#sessions) {
      if (resolve(session.stateFilePath) === path) this.#sessions.delete(id)
    }
    this.#store.remove(path)
    return this.listSessions()
  }

  /** Output folder of an open session, for revealing it in the file manager. */
  outputDirOf(sessionId: string): string {
    return this.#requireSession(sessionId).authority.outputRoot
  }

  exportEdcDraft(req: { sessionId: string; studyOid: string }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    if (!req.studyOid.trim())
      throw new Error('EDC_STUDY_OID_REQUIRED: Enter a study identifier before exporting.')
    const soaBundles = session.irBundles.filter((bundle) => bundle.documentRole === 'SOA')
    if (soaBundles.length === 0) {
      throw new Error(
        'EDC_SOA_REQUIRED: Import a Schedule of Activities before exporting an EDC draft.'
      )
    }
    if (soaBundles.some((bundle) => bundle.parseStatus !== 'PARSED_CLEAN')) {
      throw new Error(
        'EDC_SOA_PARSE_INCOMPLETE: Resolve incomplete SoA parsing before exporting an EDC draft.'
      )
    }
    const soaFacts = soaBundles
      .flatMap((bundle) => bundle.facts)
      .filter((fact) => fact.category === 'SOA_CELL_REQUIREMENT')
    if (soaFacts.length === 0) {
      throw new Error(
        'EDC_SOA_FACTS_REQUIRED: No source-backed SoA visit and procedure cells were found.'
      )
    }

    const visitsMap = new Map<string, EdcDraftVisit>()
    const formsMap = new Map<string, EdcDraftForm>()
    const matrix: EdcDraftMatrixCell[] = []
    const oid = (prefix: string, value: string): string =>
      `${prefix}_${value
        .replace(/[^A-Za-z0-9]/g, '_')
        .toUpperCase()
        .slice(0, 20)}_${createHash('sha256').update(value).digest('hex').slice(0, 10)}`

    for (const fact of soaFacts) {
      if (
        fact.parseStatus !== 'PARSED_CLEAN' ||
        !fact.visitLabel?.trim() ||
        !fact.procedureKey.trim()
      ) {
        throw new Error(
          'EDC_SOA_FACT_INCOMPLETE: A SoA cell has incomplete visit or procedure evidence.'
        )
      }
      const visitLabel = fact.visitLabel.trim()
      const visitOid = oid('V', visitLabel)
      const formOid = oid('FRM', fact.procedureKey)
      const quoteId = `${fact.evidence.documentId}:${fact.evidence.versionId}:P${fact.evidence.pageNumber}:${fact.evidence.tableId ?? ''}:${fact.evidence.cellRef ?? ''}:${fact.factId}`
      const timepoint = fact.timepoint
      const timepointText = timepoint?.rawText ?? visitLabel
      // A parser's unspecified nominal zero is not evidence for Day 0. Range endpoints
      // and "within N days" also do not define a nominal appointment day.
      const isRange = /Days?\s*[+-]?\d+\s*(?:to|–|-)\s*[+-]?\d+/i.test(timepointText)
      const explicitDay = timepointText.match(/\b(?:C\d+)?D(?:ay)?\s*([+-]?\d+)\b/i)
      const nominalDay = !isRange && explicitDay ? Number(explicitDay[1]) : undefined
      const daysPerUnit =
        timepoint?.unit === 'DAYS'
          ? 1
          : timepoint?.unit === 'WEEKS'
            ? 7
            : timepoint?.unit === 'HOURS'
              ? 1 / 24
              : timepoint?.unit === 'MINUTES'
                ? 1 / 1440
                : undefined
      const hasWindow =
        timepoint?.direction === 'BIDIRECTIONAL' &&
        daysPerUnit !== undefined &&
        timepoint.windowLower !== undefined &&
        timepoint.windowUpper !== undefined &&
        timepoint.windowLower <= 0 &&
        timepoint.windowUpper >= 0
      const visit: EdcDraftVisit = {
        visitOid,
        visitLabel,
        nominalDay,
        windowMinusDays:
          hasWindow && timepoint?.windowLower !== undefined
            ? Math.abs(timepoint.windowLower * daysPerUnit!)
            : undefined,
        windowPlusDays:
          hasWindow && timepoint?.windowUpper !== undefined
            ? Math.abs(timepoint.windowUpper * daysPerUnit!)
            : undefined,
        timepointText,
        anchorEvent: timepoint?.anchorEvent,
        footnoteSummary:
          fact.boundFootnotes.map((note) => `${note.marker}: ${note.text}`).join(' | ') ||
          undefined,
        sourceQuoteId: quoteId
      }
      const priorVisit = visitsMap.get(visitOid)
      if (
        priorVisit &&
        (priorVisit.nominalDay !== visit.nominalDay ||
          priorVisit.windowMinusDays !== visit.windowMinusDays ||
          priorVisit.windowPlusDays !== visit.windowPlusDays ||
          priorVisit.anchorEvent !== visit.anchorEvent)
      ) {
        throw new Error(
          'EDC_CONFLICTING_VISIT: Conflicting timing evidence exists for the same SoA visit.'
        )
      }
      if (!priorVisit) visitsMap.set(visitOid, visit)
      if (!formsMap.has(formOid)) {
        formsMap.set(formOid, {
          formOid,
          formName: fact.procedureLabel,
          sourceQuoteId: quoteId
        })
      }
      const priorCell = matrix.find(
        (cell) => cell.visitOid === visitOid && cell.formOid === formOid
      )
      const isOptional = fact.requirementLevel === 'OPTIONAL'
      const isConditional = fact.requirementLevel === 'CONDITIONAL' || isOptional
      const conditionNote = isOptional
        ? ['Optional activity per source.', timepoint?.conditionText].filter(Boolean).join(' ')
        : timepoint?.conditionText
      if (
        priorCell &&
        (priorCell.isConditional !== isConditional || priorCell.conditionNote !== conditionNote)
      ) {
        throw new Error(
          'EDC_CONFLICTING_CELL: Conflicting conditionality exists for the same SoA visit and procedure.'
        )
      }
      if (!priorCell) {
        matrix.push({ visitOid, formOid, isConditional, conditionNote, sourceQuoteId: quoteId })
      }
    }

    const pkg = exportGenericCsvDraftSpec({
      studyOid: req.studyOid.trim(),
      visits: Array.from(visitsMap.values()),
      forms: Array.from(formsMap.values()),
      // A SoA does not establish CRF questions, field types or repeating forms.
      // Leave fields empty for deliberate CRF design rather than inventing sourced facts.
      fields: [],
      matrix
    })
    if (pkg.readiness === 'STRUCTURAL_INVALID') {
      throw new Error(`EDC_DRAFT_INVALID: ${pkg.issues.join('; ')}`)
    }
    const writtenPaths: string[] = []
    for (const file of pkg.files) {
      const target = session.authority.assertWriteTargetAllowed(
        join(session.authority.outputRoot, file.filename)
      )
      writeFileSync(target, file.content, 'utf8')
      writtenPaths.push(target)
    }
    return { outputDir: session.authority.outputRoot, exportedFiles: writtenPaths }
  }

  #commitSession<R>(session: ActiveClinArcSession, change: (next: ActiveClinArcSession) => R): R {
    const next: ActiveClinArcSession = {
      ...session,
      revision: session.revision + 1,
      reviewOwner: HumanReviewSessionOwner.fromPersistedSnapshot(
        session.reviewOwner.toPersistedSnapshot()
      ),
      findingsMap: new Map(session.findingsMap)
    }
    const result = this.#store.commit(session.stateFilePath, session.revision, () => {
      const value = change(next)
      const updatedAtIso = new Date().toISOString()
      const findings = Array.from(next.findingsMap.values())
      const state: PersistedCoordinatorSessionFile = {
        schemaVersion: 1,
        sessionId: next.sessionId,
        selectedOutputDir: next.selectedOutputDir,
        updatedAtIso,
        rulePackVersion: next.rulePackVersion,
        rulePackSha256: next.rulePackSha256,
        sources: next.sources,
        inputDigests: next.inputDigests,
        irBundles: next.irBundles,
        documentPreviews: next.documentPreviews,
        ruleCoverage: next.ruleCoverage,
        parseDiagnostics: next.parseDiagnostics,
        workbenchFindings: findings,
        reviewOwner: next.reviewOwner.toPersistedSnapshot()
      }
      const summary: ClinArcSavedSessionSummary = {
        sessionId: next.sessionId,
        outputDir: next.authority.outputRoot,
        stateFilePath: next.stateFilePath,
        updatedAtIso,
        findingCount: findings.length,
        pendingCount: findings.filter((item) => !item.disposition).length,
        latestEventHash: next.reviewOwner.events.at(-1)?.eventHash ?? '',
        roles: next.inputDigests.map((item) => item.role)
      }
      return { state, summary, result: value }
    })
    this.#sessions.set(next.sessionId, next)
    return result
  }

  #requireSession(sessionId: string): ActiveClinArcSession {
    const s = this.#sessions.get(sessionId)
    if (!s) throw new Error(`Unknown ClinArc pre-check session: ${sessionId}`)
    return s
  }

  #snapshotOf(session: ActiveClinArcSession): ClinArcPreCheckSnapshot {
    return {
      sessionId: session.sessionId,
      outputDir: session.authority.outputRoot,
      selectedOutputDir: session.selectedOutputDir,
      rulePackVersion: session.rulePackVersion,
      rulePackSha256: session.rulePackSha256,
      parseBlindSpots: session.inputDigests.filter((d) => d.parseStatus !== 'PARSED_CLEAN'),
      findings: Array.from(session.findingsMap.values()),
      documentPreviews: session.documentPreviews,
      sources: session.sources,
      ruleCoverage: session.ruleCoverage,
      parseDiagnostics: session.parseDiagnostics,
      latestEventHash: session.reviewOwner.events.at(-1)?.eventHash ?? '',
      eventCount: session.reviewOwner.events.length
    }
  }
}

export interface ClinArcHostPorts {
  /** Opens a folder in the system file manager. */
  readonly openPath?: (path: string) => Promise<string>
  /** Opens an https URL in the system browser. */
  readonly openExternal?: (url: string) => Promise<void>
  readonly settings?: {
    get: () => ClinArcSettings
    update: (patch: Partial<ClinArcSettings>) => ClinArcSettings
  }
}

/** The renderer that invoked a handler, if the event carries one (tests pass none). */
const progressSender = (ev: unknown): ((progress: ClinArcRunProgress) => void) | undefined => {
  const sender = (ev as { sender?: { send?: unknown; isDestroyed?: () => boolean } } | null)?.sender
  if (!sender || typeof sender.send !== 'function') return undefined
  return (progress) => {
    if (sender.isDestroyed?.()) return
    ;(sender.send as (channel: string, payload: ClinArcRunProgress) => void)(
      CLINARC_RUN_PROGRESS_EVENT,
      progress
    )
  }
}

export function registerClinArcIpcHandlers(
  handle: (channel: string, listener: (_event: unknown, payload: never) => unknown) => void,
  coordinator = new ClinArcMainCoordinator(),
  dialogPort?: ClinArcNativeDialogPort,
  hostPorts: ClinArcHostPorts = {}
): void {
  handle(CLINARC_IPC_CHANNELS.revealOutputDir, async (_ev, req: { sessionId: string }) => {
    const error = await hostPorts.openPath?.(coordinator.outputDirOf(req.sessionId))
    if (error) throw new Error(error)
  })
  handle(CLINARC_IPC_CHANNELS.deleteSession, (_ev, req: { stateFilePath: string }) =>
    coordinator.deleteSession(req)
  )
  handle(CLINARC_IPC_CHANNELS.openPurchasePage, async () => {
    const target = coordinator.purchasePageUrl()
    if (!target.startsWith('https://')) throw new Error('PURCHASE_UNAVAILABLE')
    await hostPorts.openExternal?.(target)
  })
  handle(CLINARC_IPC_CHANNELS.openBillingPortal, async () => {
    const target = await coordinator.billingPortalUrl()
    if (!target.startsWith('https://billing.stripe.com/')) throw new Error('BILLING_PORTAL_FAILED')
    await hostPorts.openExternal?.(target)
  })
  handle(CLINARC_IPC_CHANNELS.getSettings, () => {
    if (!hostPorts.settings) throw new Error('Settings are unavailable in this environment.')
    return hostPorts.settings.get()
  })
  handle(CLINARC_IPC_CHANNELS.updateSettings, (_ev, req: Partial<ClinArcSettings>) => {
    if (!hostPorts.settings) throw new Error('Settings are unavailable in this environment.')
    return hostPorts.settings.update(req)
  })
  handle(CLINARC_IPC_CHANNELS.pickEvidenceBundle, async () => {
    if (!dialogPort) return { canceled: true, filePath: null }
    const res = await dialogPort.showOpenDialog({
      title: 'Select a ClinArc evidence bundle',
      properties: ['openFile'],
      filters: [{ name: 'ClinArc evidence bundle', extensions: ['json'] }]
    })
    return {
      canceled: res.canceled || res.filePaths.length === 0,
      filePath: res.filePaths[0] ?? null
    }
  })
  handle(CLINARC_IPC_CHANNELS.runPreCheck, async (ev, req: ClinArcRunPreCheckRequest) => {
    const report = (progress: ClinArcRunProgress): void => progressSender(ev)?.(progress)
    await coordinator.prepareOcr(req, report)
    report({ stage: 'CHECK' })
    return coordinator.runPreCheck(req)
  })
  handle(CLINARC_IPC_CHANNELS.recordDisposition, (_ev, req: ClinArcRecordDispositionRequest) =>
    coordinator.recordDisposition(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.exportQaReport,
    (_ev, req: { sessionId: string; actorAlias: string; passphrase?: string }) =>
      coordinator.exportQaReport(req)
  )
  handle(CLINARC_IPC_CHANNELS.exportEdcDraft, (_ev, req: { sessionId: string; studyOid: string }) =>
    coordinator.exportEdcDraft(req)
  )
  handle(CLINARC_IPC_CHANNELS.listSessions, () => coordinator.listSessions())
  handle(CLINARC_IPC_CHANNELS.loadSession, (_ev, req: { stateFilePath: string }) =>
    coordinator.loadSession(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.verifyEvidenceBundle,
    (_ev, req: { bundlePath: string; passphrase: string }) => coordinator.verifyEvidenceBundle(req)
  )
  handle(CLINARC_IPC_CHANNELS.getLicenseStatus, () => coordinator.getLicenseStatus())
  handle(CLINARC_IPC_CHANNELS.activateSeat, (_ev, req: ClinArcActivateSeatRequest) =>
    coordinator.activateSeat(req)
  )
  handle(CLINARC_IPC_CHANNELS.refreshLicenseLease, (_ev, req?: { controlPlaneOrigin?: string }) =>
    coordinator.refreshLicenseLease(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.syncRulePackUpdate,
    (_ev, req?: { controlPlaneOrigin?: string; targetVersion?: string }) =>
      coordinator.syncRulePackUpdate(req)
  )
  handle(CLINARC_IPC_CHANNELS.getSlmStatus, () => coordinator.getSlmStatus())
  handle(CLINARC_IPC_CHANNELS.configureSlm, (_ev, req: ClinArcConfigureSlmRequest) =>
    coordinator.configureSlm(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.disambiguateFinding,
    (_ev, req: { sessionId: string; findingId: string }) => coordinator.disambiguateFinding(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.pickClinicalFile,
    async (_ev, req: { role: 'PROTOCOL' | 'SOA' | 'ICF' }) => {
      if (!dialogPort) {
        return { canceled: true, filePath: null }
      }
      const res = await dialogPort.showOpenDialog({
        title: `Select read-only ${req.role} file`,
        properties: ['openFile'],
        filters: [
          {
            name: 'Clinical Documents',
            extensions: SUPPORTED_CLINICAL_EXTENSIONS.map((ext) => ext.slice(1))
          }
        ]
      })
      return {
        canceled: res.canceled || res.filePaths.length === 0,
        filePath: res.filePaths[0] ?? null
      }
    }
  )
  handle(CLINARC_IPC_CHANNELS.pickOutputDirectory, async () => {
    if (!dialogPort) {
      return { canceled: true, directoryPath: null }
    }
    const res = await dialogPort.showOpenDialog({
      title: 'Select disjoint ClinArc output directory',
      properties: ['openDirectory', 'createDirectory']
    })
    return {
      canceled: res.canceled || res.filePaths.length === 0,
      directoryPath: res.filePaths[0] ?? null
    }
  })
}
