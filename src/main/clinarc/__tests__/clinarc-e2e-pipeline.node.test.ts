import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { validateClinArcCopyCompliance } from '../../../shared/clinarc/runtime-validators.ts'
import { ImmutableInputAuthority } from '../immutable-input-authority.ts'
import { ClinArcNetworkEgressGuard } from '../network-egress-guard.ts'
import { parseClinicalDocumentToFactIr } from '../parser/document-parser.ts'
import { evaluateConsistencyBundle, loadVersionedRulePack } from '../rules/tristate-engine.ts'
import {
  decryptEvidenceBundle,
  HumanReviewSessionOwner,
  verifyReviewEventChain
} from '../review/review-session-and-export.ts'
import { exportGenericCsvDraftSpec } from '../edc/edc-draft-and-adapters.ts'
import { MinimalControlPlaneService } from '../../../../cloud-control-plane/src/control-plane-core.ts'
import {
  DEFAULT_SLM_CONFIG,
  runBlindEvaluation,
  validateSlmBackendConfig
} from '../eval/blind-eval-and-slm-gate.ts'

test('End-to-end ClinArc Check-Track MVP pipeline: ReadOnly Ingest -> Fact IR -> Tri-State Rules -> Human Review & QA Report -> Generic EDC Draft -> Minimal Cloud Sync', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'clinarc-e2e-'))
  const sourceDir = join(workspace, 'study-sources')
  const outputDir = join(workspace, 'clinarc-outputs')
  mkdirSync(sourceDir, { recursive: true })

  const protoPath = join(sourceDir, 'Protocol_ONC01_v1.txt')
  const soaPath = join(sourceDir, 'SoA_ONC01_v1.txt')
  const icfPath = join(sourceDir, 'ICF_ONC01_v1.txt')
  writeFileSync(protoPath, 'Protocol v1.0: Cycle 1 Day 14 ± 2 days; Age >= 18 years')
  writeFileSync(soaPath, 'SoA v1.0: C1D14 (±3 days); Fresh Tumor Biopsy*')
  writeFileSync(icfPath, 'ICF v1.0: Standard blood draws only')

  // 1. Read-only authority & disjoint output verification
  const authority = new ImmutableInputAuthority(outputDir)
  const protoLease = authority.registerReadOnlySource('PROTO-ONC01', 'PROTOCOL', protoPath)
  const soaLease = authority.registerReadOnlySource('SOA-ONC01', 'SOA', soaPath)
  const icfLease = authority.registerReadOnlySource('ICF-ONC01', 'ICF', icfPath)

  // 2. Parse documents to Fact IR
  const protoIr = parseClinicalDocumentToFactIr({
    documentId: protoLease.documentId,
    documentRole: 'PROTOCOL',
    versionId: 'v1.0',
    rawContentForHash: readFileSync(protoLease.realPath, 'utf8'),
    sections: [
      {
        pageNumber: 8,
        heading: '5.1 Inclusion Criteria',
        paragraphs: ['Participants must have Age >= 18 years at screening.']
      }
    ],
    tables: []
  })

  const soaIr = parseClinicalDocumentToFactIr({
    documentId: soaLease.documentId,
    documentRole: 'SOA',
    versionId: 'v1.0',
    rawContentForHash: readFileSync(soaLease.realPath, 'utf8'),
    sections: [],
    tables: [
      {
        tableId: 'SOA-1',
        pageNumber: 14,
        headers: ['Procedure', 'C1D14 (±3 days)'],
        rows: [['Fresh Tumor Biopsy*', 'X']],
        footnoteLines: ['* Optional tumor biopsy for biomarker substudy only.']
      }
    ]
  })

  const icfIr = parseClinicalDocumentToFactIr({
    documentId: icfLease.documentId,
    documentRole: 'ICF',
    versionId: 'v1.0',
    rawContentForHash: readFileSync(icfLease.realPath, 'utf8'),
    sections: [
      { pageNumber: 3, heading: 'Study Procedures', paragraphs: ['Routine vital signs.'] }
    ],
    tables: []
  })

  // 3. Evaluate deterministic Rule Pack v1.0.0
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  const soaVisitFact = soaIr.facts[0]
  assert.ok(soaVisitFact?.timepoint)
  assert.equal(protoIr.facts[0].evidence.documentRole, 'PROTOCOL')
  assert.equal(soaVisitFact.evidence.documentRole, 'SOA')

  const findings = evaluateConsistencyBundle(packInfo, [
    {
      documentId: protoIr.documentId,
      role: 'PROTOCOL',
      parseStatus: protoIr.parseStatus,
      facts: [
        {
          key: 'fresh_tumor_biopsy',
          visitLabel: soaVisitFact.visitLabel,
          anchorEvent: 'CYCLE_START',
          nominalOffset: 14,
          windowLower: -2,
          windowUpper: 2,
          unit: 'DAYS',
          parseStatus: 'PARSED_CLEAN',
          evidence: { ...protoIr.facts[0].evidence, documentRole: 'PROTOCOL' }
        }
      ]
    },
    {
      documentId: soaIr.documentId,
      role: 'SOA',
      parseStatus: soaIr.parseStatus,
      facts: [
        {
          key: soaVisitFact.procedureKey,
          visitLabel: soaVisitFact.visitLabel,
          anchorEvent: soaVisitFact.timepoint.anchorEvent,
          nominalOffset: soaVisitFact.timepoint.nominalOffset,
          windowLower: soaVisitFact.timepoint.windowLower,
          windowUpper: soaVisitFact.timepoint.windowUpper,
          unit: soaVisitFact.timepoint.unit,
          isInvasive: true,
          isConditional: true,
          parseStatus: soaVisitFact.parseStatus,
          evidence: { ...soaVisitFact.evidence, documentRole: 'SOA' }
        }
      ]
    },
    {
      documentId: icfIr.documentId,
      role: 'ICF',
      parseStatus: icfIr.parseStatus,
      facts: []
    }
  ])
  assert.ok(findings.length >= 2)
  assert.ok(findings.some((f) => f.state === 'CONFLICT'))

  // 4. Human Review Workbench disposition + QA Review Report + AES-256-GCM bundle
  const reviewSession = new HumanReviewSessionOwner({
    sourceDir,
    outputDir: authority.outputRoot,
    actorAlias: 'medical.writer.uk',
    inputDigests: [
      {
        documentId: protoLease.documentId,
        role: 'PROTOCOL',
        sha256: protoLease.sha256,
        parseStatus: protoIr.parseStatus
      },
      {
        documentId: soaLease.documentId,
        role: 'SOA',
        sha256: soaLease.sha256,
        parseStatus: soaIr.parseStatus
      },
      {
        documentId: icfLease.documentId,
        role: 'ICF',
        sha256: icfLease.sha256,
        parseStatus: icfIr.parseStatus
      }
    ],
    initialFindings: findings.map((f) => ({
      findingId: f.findingId,
      ruleId: f.ruleId,
      state: f.state,
      parseStatus: f.parseStatus,
      summary: f.summary,
      verbatimQuotes: f.evidence.map((e) => e.verbatimQuote)
    }))
  })

  reviewSession.recordDisposition({
    findingId: findings[0].findingId,
    action: 'ACCEPT_CONFLICT',
    rationale: 'Confirmed ±2d vs ±3d mismatch; updating SoA header.',
    actorAlias: 'medical.writer.uk'
  })

  const encKey = randomBytes(32)
  const qaExport = reviewSession.exportQaReviewReport('medical.writer.uk', encKey)
  const reportMd = readFileSync(qaExport.markdownPath, 'utf8')
  assert.equal(validateClinArcCopyCompliance(reportMd).ok, true)
  assert.equal(verifyReviewEventChain(reviewSession.events).valid, true)
  assert.ok(qaExport.encryptedBundlePath)
  assert.ok(
    decryptEvidenceBundle(readFileSync(qaExport.encryptedBundlePath, 'utf8'), encKey).includes(
      'CA-VISIT-WINDOW-002'
    )
  )

  // 5. Export default Generic CSV Draft Specification
  const edcDraft = exportGenericCsvDraftSpec({
    studyOid: 'ONC-01',
    visits: [
      {
        visitOid: 'V_C1D14',
        visitLabel: 'C1D14',
        nominalDay: 14,
        windowMinusDays: 2,
        windowPlusDays: 2,
        footnoteSummary: '* Optional biomarker biopsy',
        sourceQuoteId: 'SOA-1:R1C2'
      }
    ],
    forms: [
      { formOid: 'FRM_BX', formName: 'Tumor Biopsy', repeating: false, sourceQuoteId: 'SOA-1:R1C1' }
    ],
    fields: [
      {
        formOid: 'FRM_BX',
        fieldOid: 'BXPERF',
        questionText: 'Was biopsy performed?',
        dataType: 'CODELIST',
        sourceQuoteId: 'SOA-1:R1C2'
      }
    ],
    matrix: [
      {
        visitOid: 'V_C1D14',
        formOid: 'FRM_BX',
        isConditional: true,
        conditionNote: 'Optional substudy consent required',
        sourceQuoteId: 'SOA-1:R1C2'
      }
    ]
  })
  assert.equal(edcDraft.readiness, 'DRAFT_SPECIFICATION_READY')

  // 6. Verify source files remained 100% unmodified & minimal cloud telemetry passes guard
  assert.equal(authority.verifyUnmodified('PROTO-ONC01'), true)
  assert.equal(authority.verifyUnmodified('SOA-ONC01'), true)
  assert.equal(authority.verifyUnmodified('ICF-ONC01'), true)

  const controlOrigin = ['https', 'updates.clinarc.local'].join('://')
  const egress = new ClinArcNetworkEgressGuard({
    offlinePreReviewOnly: true,
    allowedControlPlaneOrigins: [controlOrigin],
    allowedModelGatewayOrigins: []
  })
  const minimalEvent = {
    schemaVersion: 1 as const,
    eventType: 'RULE_STATUS_COUNTER' as const,
    ruleId: findings[0].ruleId,
    status: findings[0].state,
    versionId: packInfo.pack.rulePackVersion
  }
  assert.equal(
    egress.evaluate({
      url: `${controlOrigin}/v1/events/minimal`,
      method: 'POST',
      bodyPreview: JSON.stringify(minimalEvent)
    }).allowed,
    true
  )
  const cloud = new MinimalControlPlaneService()
  assert.equal(cloud.ingestMinimalEvent(minimalEvent).statusHttp, 202)

  // 7. Verify Day-1 SLM disabled & blind evaluation ready
  assert.equal(DEFAULT_SLM_CONFIG.slmEnabled, false)
  assert.equal(validateSlmBackendConfig(DEFAULT_SLM_CONFIG).valid, true)
  const evalSummary = runBlindEvaluation([
    {
      caseId: 'E2E-1',
      expectedFindingState: 'CONFLICT',
      actualFindingState: 'CONFLICT',
      parseStatus: 'PARSED_CLEAN',
      hasRuleForCategory: true
    }
  ])
  assert.equal(evalSummary.fatalConflictRecall, 1)
})
