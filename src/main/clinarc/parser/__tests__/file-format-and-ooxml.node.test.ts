import { PDFDocument, StandardFonts } from 'pdf-lib'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ImmutableInputAuthority } from '../../immutable-input-authority.ts'
import { EncryptedFactRepository } from '../../fact-repository.ts'
import { ingestClinicalFileToFactIr, ingestClinicalFileWithPreview } from '../file-format-ingest.ts'
import {
  buildDocxBuffer,
  buildXlsxBuffer,
  exportOoxmlQaReviewReports
} from '../../export/ooxml-qa-report-exporter.ts'
import { readZipArchiveEntries } from '../ooxml-zip.ts'

test('Real .docx, .xlsx, and scanned .pdf ingestion + EncryptedFactRepository + OOXML QA report export', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-ooxml-'))
  const inDir = join(root, 'inputs')
  const outDir = join(root, 'outputs')
  mkdirSync(inDir, { recursive: true })

  // 1. Build a real .docx Protocol + SoA with table & footnotes and parse it back
  const docxPath = join(inDir, 'Protocol_v1.docx')
  writeFileSync(
    docxPath,
    buildDocxBuffer({
      title: 'Clinical Study Protocol ONC-100',
      paragraphs: [
        { heading: true, text: '5.1 Inclusion Criteria' },
        { text: 'Participants must have Age >= 18 years at screening.' }
      ],
      table: {
        headers: ['Procedure', 'C1D1 (±1 day)', 'C1D15 (±2 days)'],
        rows: [['PK Blood Sample*', 'X', 'X']]
      },
      footnotes: [{ id: 1, text: 'Collect only if participant consented to optional PK substudy.' }]
    })
  )

  const docxIr = ingestClinicalFileToFactIr({
    documentId: 'DOCX-PROTO-1',
    documentRole: 'PROTOCOL',
    versionId: 'v1.0',
    filePath: docxPath
  })
  // Note: '*' without footnote '*' in footnotes.xml surfaces PARSE_DEGRADED (dangling '*') — proving zero silent pass!
  assert.equal(docxIr.parseStatus, 'PARSE_DEGRADED')
  assert.ok(
    docxIr.facts.some((f) => f.category === 'ELIGIBILITY_CRITERION' && f.numericThreshold === 18)
  )
  assert.ok(docxIr.facts.some((f) => f.category === 'SOA_CELL_REQUIREMENT'))

  // 2. Build a real .xlsx SoA workbook and parse it back cleanly
  const xlsxPath = join(inDir, 'SoA_v1.xlsx')
  writeFileSync(
    xlsxPath,
    buildXlsxBuffer({
      sheetName: 'SoA',
      rows: [
        ['Procedure', 'Screening (Days -28 to -1)', 'C1D1 (±1 day)'],
        ['12-Lead ECG', 'X', 'X'],
        ['Tumor Biopsy*', 'X', '-'],
        ['* Optional biopsy only if archival tissue unavailable.', '', '']
      ]
    })
  )

  const xlsxIr = ingestClinicalFileToFactIr({
    documentId: 'XLSX-SOA-1',
    documentRole: 'SOA',
    versionId: 'v1.0',
    filePath: xlsxPath
  })
  assert.equal(xlsxIr.parseStatus, 'PARSED_CLEAN')
  const bxFact = xlsxIr.facts.find((f) => f.procedureKey === 'tumor_biopsy')
  assert.equal(bxFact?.requirementLevel, 'CONDITIONAL')

  // 3. Build an image-only scanned PDF without text operators -> must emit PARSE_FAILED
  const scannedPdfPath = join(inDir, 'Scanned_ICF.pdf')
  writeFileSync(
    scannedPdfPath,
    '%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image >> endobj\n%%EOF',
    'latin1'
  )
  const pdfIr = ingestClinicalFileToFactIr({
    documentId: 'PDF-ICF-SCAN',
    documentRole: 'ICF',
    versionId: 'v1.0',
    filePath: scannedPdfPath
  })
  assert.equal(pdfIr.parseStatus, 'PARSE_FAILED')
  assert.equal(pdfIr.canEvaluateAsComplete, false)

  // 4. Persist Fact IR in AES-256-GCM EncryptedFactRepository
  const authority = new ImmutableInputAuthority(outDir)
  const lease = authority.registerReadOnlySource('XLSX-SOA-1', 'SOA', xlsxPath)
  const repo = new EncryptedFactRepository(authority, randomBytes(32))
  repo.saveSnapshot(lease, xlsxIr)
  const loaded = repo.loadSnapshot('XLSX-SOA-1')
  assert.equal(loaded.bundle.facts.length, xlsxIr.facts.length)

  // 5. Export genuine .docx and .xlsx QA Review Reports and verify OOXML structure
  const exported = exportOoxmlQaReviewReports({
    outputDir: outDir,
    inputDigests: [
      {
        documentId: 'PDF-ICF-SCAN',
        role: 'ICF',
        sha256: 'a'.repeat(64),
        parseStatus: 'PARSE_FAILED'
      }
    ],
    findings: [
      {
        findingId: 'F-01',
        ruleId: 'CA-ICF-INVASIVE-004',
        state: 'INSUFFICIENT_EVIDENCE',
        parseStatus: 'PARSE_FAILED',
        summary: 'ICF is scanned without text; invasive disclosure unverified.',
        verbatimQuotes: ['[PARSE_FAILED]']
      }
    ],
    events: []
  })
  assert.ok(statSync(exported.docxPath).size > 200)
  assert.ok(statSync(exported.xlsxPath).size > 200)
  const docxEntries = readZipArchiveEntries(
    // Verify valid OOXML structure inside exported .docx
    writeFileSync(join(outDir, '.noop'), '') === undefined
      ? awaitImportRead(exported.docxPath)
      : Buffer.alloc(0)
  )
  assert.ok(docxEntries.get('word/document.xml')?.toString('utf8').includes('ClinArc QA 审阅报告'))
})

import { readFileSync } from 'node:fs'
function awaitImportRead(p: string): Buffer {
  return readFileSync(p)
}

test('ingested binary and BOM-prefixed files retain the same original-byte digest in leases, IR, evidence and previews', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-source-byte-hash-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sourceDir = join(root, 'inputs')
  mkdirSync(sourceDir)
  const authority = new ImmutableInputAuthority(join(root, 'outputs'))
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  pdf.addPage([612, 792]).drawText('Age >= 18 years', { x: 50, y: 720, size: 12, font })
  const fixtures: Array<{ name: string; role: 'PROTOCOL' | 'SOA'; bytes: Buffer }> = [
    {
      name: 'Protocol.docx',
      role: 'PROTOCOL',
      bytes: buildDocxBuffer({
        title: 'Protocol',
        paragraphs: [{ heading: true, text: 'Inclusion criteria' }, { text: 'Age >= 18 years' }]
      })
    },
    {
      name: 'SoA.xlsx',
      role: 'SOA',
      bytes: buildXlsxBuffer({
        sheetName: 'SoA',
        rows: [
          ['Procedure', 'Day 1'],
          ['Vital Signs', 'X']
        ]
      })
    },
    {
      name: 'Protocol.pdf',
      role: 'PROTOCOL',
      bytes: Buffer.from(await pdf.save({ useObjectStreams: false }))
    },
    {
      name: 'Protocol-BOM.txt',
      role: 'PROTOCOL',
      bytes: Buffer.from('\uFEFFAge >= 18 years', 'utf8')
    },
    {
      name: 'SoA-BOM.csv',
      role: 'SOA',
      bytes: Buffer.from('\uFEFFProcedure,Day 1\r\nVital Signs,X\r\n', 'utf8')
    }
  ]
  for (const [index, fixture] of fixtures.entries()) {
    const filePath = join(sourceDir, fixture.name)
    writeFileSync(filePath, fixture.bytes)
    const lease = authority.registerReadOnlySource(`DOC-${index}`, fixture.role, filePath)
    const expected = createHash('sha256').update(readFileSync(filePath)).digest('hex')
    const { ir, preview } = ingestClinicalFileWithPreview({
      documentId: lease.documentId,
      documentRole: fixture.role,
      versionId: `sha256:${lease.sha256}`,
      filePath
    })
    assert.equal(lease.sha256, expected, fixture.name)
    assert.equal(ir.sha256, expected, `${fixture.name}: IR must identify original file bytes`)
    assert.equal(
      preview.sha256,
      expected,
      `${fixture.name}: preview must identify original file bytes`
    )
    assert.ok(ir.facts.length > 0, `${fixture.name}: fixture must exercise actual fact evidence`)
    for (const fact of ir.facts) {
      assert.equal(
        fact.evidence.sha256,
        expected,
        `${fixture.name}: every evidence anchor must match the manifest`
      )
      assert.equal(fact.evidence.versionId, `sha256:${expected}`)
    }
  }
})
