import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  CLINARC_IPC_CHANNELS,
  type ClinArcActivateSeatRequest,
  type ClinArcDocumentPreviewModel,
  type ClinArcEvidenceVerificationOutcome,
  type ClinArcExportOutcome,
  type ClinArcFindingAnchor,
  type ClinArcLicenseAndRuleStatus,
  type ClinArcPreCheckSnapshot,
  type ClinArcRecordDispositionRequest,
  type ClinArcRulePackSyncOutcome,
  type ClinArcRunPreCheckRequest,
  type ClinArcSavedSessionSummary,
  type ClinArcSourceInputItem,
  type ClinArcWorkbenchFinding
} from '../../shared/clinarc/ipc-contract.ts'
import { ImmutableInputAuthority } from './immutable-input-authority.ts'
import { DesktopLicenseAndRuleUpdater } from './license/desktop-license-and-rule-updater.ts'
import {
  BUILTIN_CLINICAL_CONCEPTS,
  isInvasiveClinicalProcedure
} from './parser/clinical-synonyms.ts'
import { ingestClinicalFileWithPreview } from './parser/file-format-ingest.ts'
import type { OfflineOcrPageProvider } from './parser/pdf-flate-layout-parser.ts'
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
import { exportGenericCsvDraftSpec } from './edc/edc-draft-and-adapters.ts'
import type { DocumentFactIrBundle } from '../../shared/clinarc/fact-ir.ts'

export interface ClinArcNativeDialogPort {
  showOpenDialog: (options: {
    readonly title?: string
    readonly properties: ReadonlyArray<'openFile' | 'openDirectory' | 'createDirectory'>
    readonly filters?: ReadonlyArray<{ readonly name: string; readonly extensions: readonly string[] }>
  }) => Promise<{ readonly canceled: boolean; readonly filePaths: readonly string[] }>
}

interface PersistedCoordinatorSessionFile {
  readonly schemaVersion: 1
  readonly sessionId: string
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
}

export class ClinArcMainCoordinator {
  readonly #sessions = new Map<string, ActiveClinArcSession>()
  readonly #sessionIndexDir: string
  readonly #ocrProvider?: OfflineOcrPageProvider
  readonly #licenseManager: DesktopLicenseAndRuleUpdater

  constructor(
    options?:
      | string
      | {
          rulePackPath?: string
          sessionIndexDir?: string
          licenseStorageDir?: string
          ocrProvider?: OfflineOcrPageProvider
          licenseManager?: DesktopLicenseAndRuleUpdater
          fetchFn?: typeof fetch
          pinnedPublicKeyPem?: string
          enforceActivationGate?: boolean
          clockNowSec?: () => number
        }
  ) {
    if (typeof options === 'string') {
      this.#sessionIndexDir = join(tmpdir(), 'clinarc-session-registry')
      this.#licenseManager = new DesktopLicenseAndRuleUpdater({
        storageDir: join(this.#sessionIndexDir, 'license'),
        bundledRulePackPath: options
      })
    } else {
      const bundledRulePackPath =
        options?.rulePackPath ??
        join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
      this.#sessionIndexDir =
        options?.sessionIndexDir ?? join(tmpdir(), 'clinarc-session-registry')
      this.#ocrProvider = options?.ocrProvider
      this.#licenseManager =
        options?.licenseManager ??
        new DesktopLicenseAndRuleUpdater({
          storageDir: options?.licenseStorageDir ?? join(this.#sessionIndexDir, 'license'),
          bundledRulePackPath,
          fetchFn: options?.fetchFn,
          pinnedPublicKeyPem: options?.pinnedPublicKeyPem,
          enforceActivationGate: options?.enforceActivationGate,
          clockNowSec: options?.clockNowSec
        })
    }
  }

  getLicenseStatus(): ClinArcLicenseAndRuleStatus {
    return this.#licenseManager.getStatus()
  }

  activateSeat(req: ClinArcActivateSeatRequest): Promise<ClinArcLicenseAndRuleStatus> {
    return this.#licenseManager.activateSeat(req)
  }

  refreshLicenseLease(req?: {
    controlPlaneOrigin?: string
  }): Promise<{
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
    const authority = new ImmutableInputAuthority(req.outputDir)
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
      const { ir, preview } = ingestClinicalFileWithPreview({
        documentId: lease.documentId,
        documentRole: src.role,
        versionId: 'v1.0',
        filePath: lease.realPath,
        ocrProvider: this.#ocrProvider,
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
        remediationGuidance: rf.remediationGuidance,
        verbatimQuotes: rf.evidence.map((e) => e.verbatimQuote),
        anchors
      })
    }

    const reviewOwner = new HumanReviewSessionOwner({
      sourceDir,
      outputDir: authority.outputRoot,
      actorAlias: req.actorAlias,
      inputDigests,
      initialFindings: Array.from(findingsMap.values())
    })

    const session: ActiveClinArcSession = {
      sessionId: req.sessionId,
      authority,
      reviewOwner,
      rulePackVersion: packInfo.pack.rulePackVersion,
      rulePackSha256: packInfo.sha256,
      sources: req.sources,
      inputDigests,
      irBundles,
      documentPreviews,
      findingsMap
    }
    this.#sessions.set(req.sessionId, session)
    this.#persistSessionToDisk(session)
    return this.#snapshotOf(session)
  }

  recordDisposition(req: ClinArcRecordDispositionRequest): ClinArcPreCheckSnapshot {
    const session = this.#requireSession(req.sessionId)
    const updated = session.reviewOwner.recordDisposition({
      findingId: req.findingId,
      action: req.action,
      rationale: req.rationale,
      actorAlias: req.actorAlias
    })
    const prev = session.findingsMap.get(req.findingId)
    if (prev) {
      session.findingsMap.set(req.findingId, {
        ...prev,
        disposition: updated.disposition,
        reviewerRationale: updated.reviewerRationale
      })
    }
    this.#persistSessionToDisk(session)
    return this.#snapshotOf(session)
  }

  exportQaReport(req: {
    sessionId: string
    actorAlias: string
    passphrase?: string
  }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    const cleanPassphrase = req.passphrase?.trim()
    const keyInput =
      cleanPassphrase && cleanPassphrase.length > 0
        ? { passphrase: cleanPassphrase }
        : randomBytes(32)

    const textExports = session.reviewOwner.exportQaReviewReport(req.actorAlias, keyInput)
    const ooxmlExports = exportOoxmlQaReviewReports({
      outputDir: session.authority.outputRoot,
      inputDigests: session.inputDigests,
      findings: Array.from(session.findingsMap.values()),
      events: session.reviewOwner.events
    })
    this.#persistSessionToDisk(session)
    return {
      outputDir: session.authority.outputRoot,
      exportedFiles: [
        ooxmlExports.docxPath,
        ooxmlExports.xlsxPath,
        textExports.markdownPath,
        textExports.jsonPath,
        textExports.csvPath,
        ...(textExports.encryptedBundlePath ? [textExports.encryptedBundlePath] : [])
      ],
      encryptedBundlePath: textExports.encryptedBundlePath,
      keyDerivation: textExports.keyDerivation
    }
  }

  verifyEvidenceBundle(req: {
    bundlePath: string
    passphrase: string
  }): ClinArcEvidenceVerificationOutcome {
    return verifyEncryptedEvidenceBundleWithPassphrase(req.bundlePath, req.passphrase)
  }

  listSessions(): readonly ClinArcSavedSessionSummary[] {
    const indexPath = join(this.#sessionIndexDir, 'sessions-index.json')
    if (!existsSync(indexPath)) return []
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as ClinArcSavedSessionSummary[]
      return Array.isArray(parsed)
        ? parsed
            .filter((item) => existsSync(item.stateFilePath))
            .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
        : []
    } catch {
      return []
    }
  }

  loadSession(req: { stateFilePath: string }): ClinArcPreCheckSnapshot {
    const raw = readFileSync(req.stateFilePath, 'utf8')
    const data = JSON.parse(raw) as PersistedCoordinatorSessionFile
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
      authority,
      reviewOwner,
      rulePackVersion: data.rulePackVersion,
      rulePackSha256: data.rulePackSha256,
      sources: data.sources,
      inputDigests: data.inputDigests,
      irBundles: data.irBundles,
      documentPreviews: data.documentPreviews,
      findingsMap
    }
    this.#sessions.set(restored.sessionId, restored)
    return this.#snapshotOf(restored)
  }

  exportEdcDraft(req: { sessionId: string; studyOid: string }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    const soaFacts = session.irBundles
      .filter((b) => b.documentRole === 'SOA')
      .flatMap((b) => b.facts)

    const visitsMap = new Map<
      string,
      {
        visitOid: string
        visitLabel: string
        nominalDay: number
        windowMinusDays: number
        windowPlusDays: number
        sourceQuoteId: string
      }
    >()
    const formsMap = new Map<
      string,
      { formOid: string; formName: string; repeating: boolean; sourceQuoteId: string }
    >()
    const fields: Array<{
      formOid: string
      fieldOid: string
      questionText: string
      dataType: 'TEXT'
      sourceQuoteId: string
    }> = []
    const matrix: Array<{
      visitOid: string
      formOid: string
      isConditional: boolean
      sourceQuoteId: string
    }> = []

    for (const f of soaFacts) {
      const vLabel = f.visitLabel ?? 'V_UNSPEC'
      const vOid = `V_${vLabel.replace(/[^A-Za-z0-9]/g, '_').toUpperCase().slice(0, 24)}`
      const fOid = `FRM_${f.procedureKey.toUpperCase().slice(0, 24)}`
      const quoteId = `${f.evidence.documentId}:${f.evidence.cellRef ?? f.evidence.pageNumber}`
      if (!visitsMap.has(vOid)) {
        visitsMap.set(vOid, {
          visitOid: vOid,
          visitLabel: vLabel,
          nominalDay: f.timepoint?.nominalOffset ?? 1,
          windowMinusDays: Math.abs(f.timepoint?.windowLower ?? 0),
          windowPlusDays: Math.abs(f.timepoint?.windowUpper ?? 0),
          sourceQuoteId: quoteId
        })
      }
      if (!formsMap.has(fOid)) {
        formsMap.set(fOid, {
          formOid: fOid,
          formName: f.procedureLabel,
          repeating: false,
          sourceQuoteId: quoteId
        })
        fields.push({
          formOid: fOid,
          fieldOid: `${fOid}_PERF`,
          questionText: `${f.procedureLabel} Performed`,
          dataType: 'TEXT',
          sourceQuoteId: quoteId
        })
      }
      if (!matrix.some((m) => m.visitOid === vOid && m.formOid === fOid)) {
        matrix.push({
          visitOid: vOid,
          formOid: fOid,
          isConditional: f.requirementLevel === 'CONDITIONAL',
          sourceQuoteId: quoteId
        })
      }
    }

    if (visitsMap.size === 0) {
      visitsMap.set('V_SCREENING', {
        visitOid: 'V_SCREENING',
        visitLabel: 'Screening',
        nominalDay: -14,
        windowMinusDays: 14,
        windowPlusDays: 0,
        sourceQuoteId: `${session.inputDigests[0].documentId}:P1`
      })
      formsMap.set('FRM_ELIG', {
        formOid: 'FRM_ELIG',
        formName: 'Eligibility Review',
        repeating: false,
        sourceQuoteId: `${session.inputDigests[0].documentId}:P1`
      })
      fields.push({
        formOid: 'FRM_ELIG',
        fieldOid: 'ELIG_YN',
        questionText: 'Participant Eligible',
        dataType: 'TEXT',
        sourceQuoteId: `${session.inputDigests[0].documentId}:P1`
      })
      matrix.push({
        visitOid: 'V_SCREENING',
        formOid: 'FRM_ELIG',
        isConditional: false,
        sourceQuoteId: `${session.inputDigests[0].documentId}:P1`
      })
    }

    const pkg = exportGenericCsvDraftSpec({
      studyOid: req.studyOid || 'CLINARC-STUDY-01',
      visits: Array.from(visitsMap.values()),
      forms: Array.from(formsMap.values()),
      fields,
      matrix
    })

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

  #persistSessionToDisk(session: ActiveClinArcSession): string {
    const stateFilePath = session.authority.assertWriteTargetAllowed(
      join(session.authority.outputRoot, 'ClinArc_Session_State.json')
    )
    const updatedAtIso = new Date().toISOString()
    const findingsList = Array.from(session.findingsMap.values())
    const payload: PersistedCoordinatorSessionFile = {
      schemaVersion: 1,
      sessionId: session.sessionId,
      updatedAtIso,
      rulePackVersion: session.rulePackVersion,
      rulePackSha256: session.rulePackSha256,
      sources: session.sources,
      inputDigests: session.inputDigests,
      irBundles: session.irBundles,
      documentPreviews: session.documentPreviews,
      workbenchFindings: findingsList,
      reviewOwner: session.reviewOwner.toPersistedSnapshot()
    }
    writeFileSync(stateFilePath, JSON.stringify(payload, null, 2), 'utf8')

    mkdirSync(this.#sessionIndexDir, { recursive: true })
    const indexPath = join(this.#sessionIndexDir, 'sessions-index.json')
    let existing: ClinArcSavedSessionSummary[] = []
    if (existsSync(indexPath)) {
      try {
        const rawIdx = JSON.parse(readFileSync(indexPath, 'utf8'))
        if (Array.isArray(rawIdx)) existing = rawIdx as ClinArcSavedSessionSummary[]
      } catch {
        existing = []
      }
    }
    const summary: ClinArcSavedSessionSummary = {
      sessionId: session.sessionId,
      outputDir: session.authority.outputRoot,
      stateFilePath,
      updatedAtIso,
      findingCount: findingsList.length,
      pendingCount: findingsList.filter((f) => !f.disposition).length,
      latestEventHash: session.reviewOwner.events.at(-1)?.eventHash ?? '',
      roles: session.inputDigests.map((d) => d.role)
    }
    const merged = [
      summary,
      ...existing.filter((item) => item.stateFilePath !== stateFilePath)
    ].slice(0, 30)
    writeFileSync(indexPath, JSON.stringify(merged, null, 2), 'utf8')
    return stateFilePath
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
      rulePackVersion: session.rulePackVersion,
      rulePackSha256: session.rulePackSha256,
      parseBlindSpots: session.inputDigests.filter((d) => d.parseStatus !== 'PARSED_CLEAN'),
      findings: Array.from(session.findingsMap.values()),
      documentPreviews: session.documentPreviews,
      sources: session.sources,
      latestEventHash: session.reviewOwner.events.at(-1)?.eventHash ?? '',
      eventCount: session.reviewOwner.events.length
    }
  }
}

export function registerClinArcIpcHandlers(
  handle: (channel: string, listener: (_event: unknown, payload: never) => unknown) => void,
  coordinator = new ClinArcMainCoordinator(),
  dialogPort?: ClinArcNativeDialogPort
): void {
  handle(CLINARC_IPC_CHANNELS.runPreCheck, (_ev, req: ClinArcRunPreCheckRequest) =>
    coordinator.runPreCheck(req)
  )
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
  handle(
    CLINARC_IPC_CHANNELS.refreshLicenseLease,
    (_ev, req?: { controlPlaneOrigin?: string }) => coordinator.refreshLicenseLease(req)
  )
  handle(
    CLINARC_IPC_CHANNELS.syncRulePackUpdate,
    (_ev, req?: { controlPlaneOrigin?: string; targetVersion?: string }) =>
      coordinator.syncRulePackUpdate(req)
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
            extensions: ['pdf', 'docx', 'xlsx', 'csv', 'tsv', 'md', 'txt']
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
