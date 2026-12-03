import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { writeFileSync } from 'node:fs'
import {
  CLINARC_IPC_CHANNELS,
  type ClinArcExportOutcome,
  type ClinArcPreCheckSnapshot,
  type ClinArcRecordDispositionRequest,
  type ClinArcRunPreCheckRequest,
  type ClinArcWorkbenchFinding
} from '../../shared/clinarc/ipc-contract.ts'
import { ImmutableInputAuthority } from './immutable-input-authority.ts'
import { ingestClinicalFileToFactIr } from './parser/file-format-ingest.ts'
import {
  evaluateConsistencyBundle,
  loadVersionedRulePack,
  type RuleEvaluationDocument
} from './rules/tristate-engine.ts'
import { HumanReviewSessionOwner } from './review/review-session-and-export.ts'
import { exportOoxmlQaReviewReports } from './export/ooxml-qa-report-exporter.ts'
import { exportGenericCsvDraftSpec } from './edc/edc-draft-and-adapters.ts'
import type { DocumentFactIrBundle } from '../../shared/clinarc/fact-ir.ts'

interface ActiveClinArcSession {
  readonly sessionId: string
  readonly authority: ImmutableInputAuthority
  readonly reviewOwner: HumanReviewSessionOwner
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly inputDigests: ReadonlyArray<{
    documentId: string
    role: 'PROTOCOL' | 'SOA' | 'ICF'
    sha256: string
    parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  }>
  readonly irBundles: readonly DocumentFactIrBundle[]
  readonly findingsMap: Map<string, ClinArcWorkbenchFinding>
}

export class ClinArcMainCoordinator {
  readonly #sessions = new Map<string, ActiveClinArcSession>()
  readonly #rulePackPath: string

  constructor(
    rulePackPath = join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  ) {
    this.#rulePackPath = rulePackPath
  }

  runPreCheck(req: ClinArcRunPreCheckRequest): ClinArcPreCheckSnapshot {
    if (req.sources.length === 0) {
      throw new Error('At least one clinical source file (Protocol / SoA / ICF) is required.')
    }
    const authority = new ImmutableInputAuthority(req.outputDir)
    const sourceDir = dirname(req.sources[0].filePath)

    const irBundles: DocumentFactIrBundle[] = []
    const inputDigests: Array<{
      documentId: string
      role: 'PROTOCOL' | 'SOA' | 'ICF'
      sha256: string
      parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
    }> = []

    for (const src of req.sources) {
      const lease = authority.registerReadOnlySource(src.documentId, src.role, src.filePath)
      const ir = ingestClinicalFileToFactIr({
        documentId: lease.documentId,
        documentRole: src.role,
        versionId: 'v1.0',
        filePath: lease.realPath
      })
      irBundles.push(ir)
      inputDigests.push({
        documentId: lease.documentId,
        role: src.role,
        sha256: lease.sha256,
        parseStatus: ir.parseStatus
      })
    }

    const packInfo = loadVersionedRulePack(this.#rulePackPath)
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
        isConditional: f.requirementLevel === 'CONDITIONAL',
        isInvasive: /biopsy|puncture|marrow|aspirate/i.test(f.procedureLabel),
        parseStatus: f.parseStatus,
        evidence: {
          documentId: f.evidence.documentId,
          documentRole: f.evidence.documentRole as 'PROTOCOL' | 'SOA' | 'ICF',
          versionId: f.evidence.versionId,
          sha256: f.evidence.sha256,
          pageNumber: f.evidence.pageNumber,
          verbatimQuote: f.evidence.verbatimQuote,
          footnoteMarkers: f.evidence.footnoteMarkers
        }
      }))
    }))

    const rawFindings = evaluateConsistencyBundle(packInfo, ruleDocs)
    const findingsMap = new Map<string, ClinArcWorkbenchFinding>()
    for (const rf of rawFindings) {
      findingsMap.set(rf.findingId, {
        findingId: rf.findingId,
        ruleId: rf.ruleId,
        state: rf.state,
        parseStatus: rf.parseStatus,
        summary: rf.summary,
        remediationGuidance: rf.remediationGuidance,
        verbatimQuotes: rf.evidence.map((e) => e.verbatimQuote)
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
      inputDigests,
      irBundles,
      findingsMap
    }
    this.#sessions.set(req.sessionId, session)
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
    return this.#snapshotOf(session)
  }

  exportQaReport(req: { sessionId: string; actorAlias: string }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    const textExports = session.reviewOwner.exportQaReviewReport(req.actorAlias, randomBytes(32))
    const ooxmlExports = exportOoxmlQaReviewReports({
      outputDir: session.authority.outputRoot,
      inputDigests: session.inputDigests,
      findings: Array.from(session.findingsMap.values()),
      events: session.reviewOwner.events
    })
    return {
      outputDir: session.authority.outputRoot,
      exportedFiles: [
        ooxmlExports.docxPath,
        ooxmlExports.xlsxPath,
        textExports.markdownPath,
        textExports.jsonPath,
        textExports.csvPath,
        ...(textExports.encryptedBundlePath ? [textExports.encryptedBundlePath] : [])
      ]
    }
  }

  exportEdcDraft(req: { sessionId: string; studyOid: string }): ClinArcExportOutcome {
    const session = this.#requireSession(req.sessionId)
    const soaFacts = session.irBundles
      .filter((b) => b.documentRole === 'SOA')
      .flatMap((b) => b.facts)

    const visitsMap = new Map<string, { visitOid: string; visitLabel: string; nominalDay: number; windowMinusDays: number; windowPlusDays: number; sourceQuoteId: string }>()
    const formsMap = new Map<string, { formOid: string; formName: string; repeating: boolean; sourceQuoteId: string }>()
    const fields: Array<{ formOid: string; fieldOid: string; questionText: string; dataType: 'TEXT'; sourceQuoteId: string }> = []
    const matrix: Array<{ visitOid: string; formOid: string; isConditional: boolean; sourceQuoteId: string }> = []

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
      latestEventHash: session.reviewOwner.events.at(-1)?.eventHash ?? ''
    }
  }
}

export function registerClinArcIpcHandlers(
  handle: (channel: string, listener: (_event: unknown, payload: never) => unknown) => void,
  coordinator = new ClinArcMainCoordinator()
): void {
  handle(CLINARC_IPC_CHANNELS.runPreCheck, (_ev, req: ClinArcRunPreCheckRequest) =>
    coordinator.runPreCheck(req)
  )
  handle(CLINARC_IPC_CHANNELS.recordDisposition, (_ev, req: ClinArcRecordDispositionRequest) =>
    coordinator.recordDisposition(req)
  )
  handle(CLINARC_IPC_CHANNELS.exportQaReport, (_ev, req: { sessionId: string; actorAlias: string }) =>
    coordinator.exportQaReport(req)
  )
  handle(CLINARC_IPC_CHANNELS.exportEdcDraft, (_ev, req: { sessionId: string; studyOid: string }) =>
    coordinator.exportEdcDraft(req)
  )
}
