import { ClinArcSessionStore } from '../../review/session-store.ts'
import { ClinArcMainCoordinator } from '../../ipc-handlers.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { buildXlsxBuffer, exportOoxmlQaReviewReports } from '../ooxml-qa-report-exporter.ts'
import { readZipArchiveEntries } from '../../parser/ooxml-zip.ts'
import {
  HumanReviewSessionOwner,
  type ReviewableFinding
} from '../../review/review-session-and-export.ts'

type XmlDocument = ReturnType<DOMParser['parseFromString']>

function parseXml(bytes: Buffer | undefined): XmlDocument {
  assert.ok(bytes, 'Expected an XML part in the OOXML package')
  const errors: string[] = []
  const document = new DOMParser({
    errorHandler: {
      warning: (message) => {
        errors.push(message)
      },
      error: (message) => {
        errors.push(message)
      },
      fatalError: (message) => {
        errors.push(message)
      }
    }
  }).parseFromString(bytes.toString('utf8'), 'application/xml')
  assert.deepEqual(errors, [], 'Export must contain well-formed XML')
  return document
}

function wordText(entries: Map<string, Buffer>): string {
  const nodes = parseXml(entries.get('word/document.xml')).getElementsByTagName('w:t')
  return Array.from(
    { length: nodes.length },
    (_, index) => nodes.item(index)?.textContent ?? ''
  ).join('\n')
}

function workbookSheets(entries: Map<string, Buffer>): Map<string, XmlDocument> {
  const relationships = parseXml(entries.get('xl/_rels/workbook.xml.rels')).getElementsByTagName(
    'Relationship'
  )
  const targets = new Map<string, string>()
  for (let index = 0; index < relationships.length; index += 1) {
    const relationship = relationships.item(index)!
    targets.set(relationship.getAttribute('Id')!, relationship.getAttribute('Target')!)
  }
  const sheets = new Map<string, XmlDocument>()
  const nodes = parseXml(entries.get('xl/workbook.xml')).getElementsByTagName('sheet')
  for (let index = 0; index < nodes.length; index += 1) {
    const sheet = nodes.item(index)!
    const target = targets.get(sheet.getAttribute('r:id')!)
    assert.ok(target, 'Every worksheet must have a valid relationship')
    sheets.set(sheet.getAttribute('name')!, parseXml(entries.get(`xl/${target}`)))
  }
  return sheets
}

function sheetRows(sheet: XmlDocument | undefined): string[][] {
  assert.ok(sheet)
  const nodes = sheet.getElementsByTagName('row')
  return Array.from({ length: nodes.length }, (_, index) => {
    const cells = nodes.item(index)!.getElementsByTagName('c')
    return Array.from(
      { length: cells.length },
      (_, column) => cells.item(column)?.textContent ?? ''
    )
  })
}

function outputWorkspace(t: TestContext): {
  root: string
  sourceDir: string
  outputDir: string
} {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-report-evidence-'))
  const sourceDir = join(root, 'inputs')
  const outputDir = join(root, 'reports')
  mkdirSync(sourceDir)
  mkdirSync(outputDir)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, sourceDir, outputDir }
}

test('DOCX and XLSX retain independently reviewable evidence and reviewer provenance after session restore', (t) => {
  const workspace = outputWorkspace(t)
  const inputDigests = [
    {
      documentId: 'PROTO-03',
      role: 'PROTOCOL',
      sha256: '1'.repeat(64),
      parseStatus: 'PARSED_CLEAN'
    },
    { documentId: 'SOA-04', role: 'SOA', sha256: '2'.repeat(64), parseStatus: 'PARSED_CLEAN' },
    { documentId: 'ICF-SCAN', role: 'ICF', sha256: '3'.repeat(64), parseStatus: 'PARSE_FAILED' }
  ]
  const finding: ReviewableFinding = {
    findingId: 'FIND-001',
    ruleId: 'CA-VISIT-WINDOW-002',
    state: 'CONFLICT',
    parseStatus: 'PARSED_CLEAN',
    summary: 'Visit C1D15 has incompatible stated windows.',
    remediationGuidance: 'Confirm the applicable amendment and correct the SoA.',
    rulePackVersion: 'rules-2026.12',
    rulePackSha256: '4'.repeat(64),
    verbatimQuotes: ['C1D15 window: < 2 & >= 1 days', 'C1D15 window: 3 days'],
    sourceEvidence: [
      {
        documentId: 'PROTO-03',
        documentRole: 'PROTOCOL',
        versionId: 'Amendment-3',
        sha256: '1'.repeat(64),
        pageNumber: 7,
        sectionHeading: '6.2 Visit schedule',
        tableId: 'PROTOCOL-T2',
        cellRef: 'C4',
        verbatimQuote: 'C1D15 window: < 2 & >= 1 days',
        footnoteMarkers: ['a'],
        bbox: [12, 18, 90, 40]
      },
      {
        documentId: 'SOA-04',
        documentRole: 'SOA',
        versionId: 'SoA-4',
        sha256: '2'.repeat(64),
        pageNumber: 2,
        tableId: 'SOA-T1',
        cellRef: 'D6',
        verbatimQuote: 'C1D15 window: 3 days',
        footnoteMarkers: []
      }
    ]
  }
  const session = new HumanReviewSessionOwner({
    sourceDir: workspace.sourceDir,
    outputDir: workspace.outputDir,
    actorAlias: 'reviewer.alice',
    inputDigests,
    initialFindings: [finding]
  })
  session.recordDisposition({
    findingId: finding.findingId,
    action: 'DEFER_WITH_NOTE',
    reasonCode: 'NEEDS_MEDICAL_REVIEW',
    rationale: 'Medical reviewer must confirm Amendment 3 applicability.',
    actorAlias: 'reviewer.bob'
  })
  session.exportQaReviewReport('reviewer.bob')
  const restored = HumanReviewSessionOwner.fromPersistedSnapshot(
    JSON.parse(JSON.stringify(session.toPersistedSnapshot()))
  )
  const snapshot = restored.toPersistedSnapshot()
  const output = exportOoxmlQaReviewReports({
    outputDir: workspace.outputDir,
    inputDigests,
    findings: snapshot.findings,
    events: snapshot.events
  })
  const docx = readZipArchiveEntries(readFileSync(output.docxPath))
  const text = wordText(docx)
  for (const expected of [
    'ClinArc QA 审阅报告',
    finding.summary,
    finding.remediationGuidance!,
    'reviewer.bob',
    snapshot.findings[0].reviewedAtIso!,
    'Medical reviewer must confirm Amendment 3 applicability.',
    'Amendment-3',
    'SoA-4',
    'rules-2026.12',
    '1'.repeat(64),
    '2'.repeat(64),
    '4'.repeat(64),
    'Page: 7',
    'Table: SOA-T1',
    'Cell: D6',
    'C1D15 window: < 2 & >= 1 days',
    'C1D15 window: 3 days',
    'ICF-SCAN',
    'PARSE_FAILED',
    'QA_REPORT_EXPORTED'
  ])
    assert.ok(text.includes(expected), `DOCX omitted ${expected}`)

  const sheets = workbookSheets(readZipArchiveEntries(readFileSync(output.xlsxPath)))
  assert.deepEqual(
    [...sheets.keys()],
    [
      'QA_Review_Report',
      'Review_Summary',
      'Evidence',
      'Input_Documents',
      'Review_Events',
      'Rule_Coverage',
      'Parse_Diagnostics'
    ]
  )
  const summaryRows = sheetRows(sheets.get('Review_Summary'))
  assert.ok(summaryRows.some((cells) => cells[0] === 'RuleID'))
  assert.ok(summaryRows.some((cells) => cells[0]?.startsWith('人工裁决：')))
  const findings = sheetRows(sheets.get('QA_Review_Report'))
  const row = findings.find((cells) => cells[0] === 'FIND-001')!
  assert.ok(row.includes(finding.summary))
  assert.ok(row.includes('reviewer.bob'))
  assert.ok(row.includes(snapshot.findings[0].reviewedAtIso!))
  assert.ok(row.includes('rules-2026.12'))
  const evidence = sheetRows(sheets.get('Evidence'))
  assert.equal(evidence.length, 3)
  assert.deepEqual(evidence[1].slice(0, 8), [
    'FIND-001',
    '1',
    'RECORDED',
    'PROTO-03',
    'PROTOCOL',
    'Amendment-3',
    '1'.repeat(64),
    '7'
  ])
  assert.equal(evidence[1][13], 'C1D15 window: < 2 & >= 1 days')
  assert.equal(evidence[2][10], 'D6')
  assert.ok(
    sheetRows(sheets.get('Input_Documents')).some(
      (cells) => cells[0] === 'ICF-SCAN' && cells.includes('INCOMPLETE_REVIEW_REQUIRED')
    )
  )
  assert.ok(
    sheetRows(sheets.get('Review_Events')).some(
      (cells) => cells.includes('HUMAN_DISPOSITION_RECORDED') && cells.includes('reviewer.bob')
    )
  )
})

test('legacy report quotes remain literal and missing locators are explicit instead of invented', (t) => {
  const { outputDir } = outputWorkspace(t)
  const quote = '=SUM(1,2) < 4 & "quoted"'
  const output = exportOoxmlQaReviewReports({
    outputDir,
    inputDigests: [],
    events: [],
    findings: [
      {
        findingId: 'LEGACY-1',
        ruleId: 'legacy',
        state: 'NEEDS_HUMAN_VERIFICATION',
        parseStatus: 'PARSE_DEGRADED',
        summary: 'Historical quote without stored provenance.',
        verbatimQuotes: [quote]
      }
    ]
  })
  const text = wordText(readZipArchiveEntries(readFileSync(output.docxPath)))
  assert.ok(text.includes(quote))
  assert.ok(text.includes('来源定位未记录'))
  assert.ok(text.includes('Rule pack version: NOT_RECORDED'))
  assert.ok(text.includes('Reviewer: NOT_RECORDED'))
  assert.ok(!text.includes('Page: 1'))
  const sheets = workbookSheets(readZipArchiveEntries(readFileSync(output.xlsxPath)))
  const rows = sheetRows(sheets.get('Evidence'))
  assert.equal(rows[1][2], 'NOT_RECORDED')
  assert.equal(rows[1][3], 'NOT_RECORDED')
  assert.equal(rows[1][7], 'NOT_RECORDED')
  assert.equal(rows[1][13], quote)
  assert.equal(
    sheets.get('Evidence')!.getElementsByTagName('f').length,
    0,
    'Quotes must not become Excel formulas'
  )
})

test('partial provenance does not silently discard unmatched original quotes', (t) => {
  const { outputDir } = outputWorkspace(t)
  const output = exportOoxmlQaReviewReports({
    outputDir,
    inputDigests: [],
    events: [],
    findings: [
      {
        findingId: 'PARTIAL-1',
        ruleId: 'partial',
        state: 'INSUFFICIENT_EVIDENCE',
        parseStatus: 'PARSE_DEGRADED',
        summary: 'A historical source was not preserved.',
        verbatimQuotes: ['Located statement', 'Unlocated second statement'],
        sourceEvidence: [
          {
            documentId: 'PROTO',
            documentRole: 'PROTOCOL',
            versionId: 'v2',
            sha256: 'a'.repeat(64),
            pageNumber: 8,
            verbatimQuote: 'Located statement',
            footnoteMarkers: []
          }
        ]
      }
    ]
  })
  const sheets = workbookSheets(readZipArchiveEntries(readFileSync(output.xlsxPath)))
  const rows = sheetRows(sheets.get('Evidence'))
  assert.equal(rows.length, 3)
  assert.equal(rows[1][2], 'RECORDED')
  assert.equal(rows[2][2], 'NOT_RECORDED')
  assert.equal(rows[2][13], 'Unlocated second statement')
  const text = wordText(readZipArchiveEntries(readFileSync(output.docxPath)))
  assert.ok(text.includes('Located statement'))
  assert.ok(text.includes('Unlocated second statement'))
})

test('restored legacy sessions export reviewer metadata from the authoritative review owner', (t) => {
  const { root, sourceDir, outputDir } = outputWorkspace(t)
  const soaPath = join(sourceDir, 'SoA.xlsx')
  const icfPath = join(sourceDir, 'ICF.txt')
  writeFileSync(
    soaPath,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'Day 1'],
        ['Tumor Biopsy', 'X']
      ]
    })
  )
  writeFileSync(icfPath, 'The participant provides a routine blood sample.')
  const options = { sessionIndexDir: join(root, 'index') }
  const coordinator = new ClinArcMainCoordinator(options)
  const snapshot = coordinator.runPreCheck({
    sessionId: 'legacy-report-session',
    outputDir,
    actorAlias: 'importer',
    sources: [
      { documentId: 'SOA', role: 'SOA', filePath: soaPath },
      { documentId: 'ICF', role: 'ICF', filePath: icfPath }
    ]
  })
  const finding = snapshot.findings.find((item) => item.ruleId === 'CA-ICF-INVASIVE-004')
  assert.ok(finding)
  coordinator.recordDisposition({
    sessionId: snapshot.sessionId,
    findingId: finding.findingId,
    action: 'DEFER_WITH_NOTE',
    reasonCode: 'PENDING_AMENDMENT',
    rationale: 'Await the site-specific informed consent amendment.',
    actorAlias: 'legacy.reviewer'
  })
  const saved = coordinator.listSessions()[0]
  const store = new ClinArcSessionStore<{
    workbenchFindings: Array<{ reviewedBy?: string; reviewedAtIso?: string }>
    reviewOwner: { findings: ReviewableFinding[] }
  }>(options.sessionIndexDir)
  const persisted = store.read(saved.stateFilePath).state
  const authoritative = persisted.reviewOwner.findings.find(
    (item) => item.findingId === finding.findingId
  )!
  assert.equal(authoritative.reviewedBy, 'legacy.reviewer')
  assert.ok(authoritative.reviewedAtIso)
  // Older coordinators retained this information in the owner but dropped it in the UI map.
  for (const item of persisted.workbenchFindings) {
    delete item.reviewedBy
    delete item.reviewedAtIso
  }
  const legacyFile = join(snapshot.outputDir, 'ClinArc_Session_State.json')
  rmSync(saved.stateFilePath)
  writeFileSync(legacyFile, JSON.stringify(persisted))
  writeFileSync(
    join(options.sessionIndexDir, 'sessions-index.json'),
    JSON.stringify([{ ...saved, stateFilePath: legacyFile }])
  )
  const restored = new ClinArcMainCoordinator(options)
  restored.loadSession({ stateFilePath: legacyFile })
  const output = restored.exportQaReport({ sessionId: snapshot.sessionId, actorAlias: 'exporter' })
  const docxPath = output.exportedFiles.find((path) => path.endsWith('.docx'))!
  const xlsxPath = output.exportedFiles.find((path) => path.endsWith('.xlsx'))!
  const text = wordText(readZipArchiveEntries(readFileSync(docxPath)))
  assert.ok(text.includes('Reviewer: legacy.reviewer'))
  assert.ok(text.includes(authoritative.reviewedAtIso))
  const sheets = workbookSheets(readZipArchiveEntries(readFileSync(xlsxPath)))
  const row = sheetRows(sheets.get('QA_Review_Report')).find(
    (cells) => cells[0] === finding.findingId
  )!
  assert.ok(row.includes('legacy.reviewer'))
  assert.ok(row.includes(authoritative.reviewedAtIso))
})
