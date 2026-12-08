import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ALL_RULE_CATEGORIES } from '../../../../shared/clinarc/rule-dsl.ts'
import { ClinArcMainCoordinator } from '../../ipc-handlers.ts'
import { loadVersionedRulePack } from '../../rules/tristate-engine.ts'
import { canonicalizeClinicalKey, detectMentionedProceduresInProse } from '../clinical-synonyms.ts'
import { ingestClinicalFileWithPreview } from '../file-format-ingest.ts'
import { parsePdfBufferWithLayout } from '../pdf-flate-layout-parser.ts'

/**
 * Builds a standards-compliant multi-page PDF 1.4 binary with /FlateDecode compressed content streams
 * and optional /Subtype /Image XObjects for scanned-page testing.
 */
function buildRealFlatePdf(
  pages: ReadonlyArray<{
    readonly contentCommands: string
    readonly includeScannedImageXObject?: boolean
  }>
): Buffer {
  const objects = new Map<number, Buffer>()
  let nextObjId = 3 // 1 = Catalog, 2 = Pages

  const pageObjIds: number[] = []
  for (const page of pages) {
    const pageId = nextObjId++
    const contentId = nextObjId++
    const imgId = page.includeScannedImageXObject ? nextObjId++ : null
    pageObjIds.push(pageId)

    const compressed = deflateSync(Buffer.from(page.contentCommands, 'latin1'))
    const contentHeader = Buffer.from(
      `<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
      'latin1'
    )
    const contentFooter = Buffer.from('\nendstream', 'latin1')
    objects.set(contentId, Buffer.concat([contentHeader, compressed, contentFooter]))

    if (imgId !== null) {
      const rawPixels = deflateSync(Buffer.alloc(32, 0xff))
      const imgHeader = Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 8 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${rawPixels.length} >>\nstream\n`,
        'latin1'
      )
      objects.set(
        imgId,
        Buffer.concat([imgHeader, rawPixels, Buffer.from('\nendstream', 'latin1')])
      )
    }

    const resDict =
      imgId !== null
        ? `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im1 ${imgId} 0 R >> >>`
        : `<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>`

    objects.set(
      pageId,
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resDict} /Contents ${contentId} 0 R >>`,
        'latin1'
      )
    )
  }

  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'))
  objects.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Count ${pageObjIds.length} /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
      'latin1'
    )
  )

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets = new Map<number, number>()
  let cursor = chunks[0].length

  const sortedIds = Array.from(objects.keys()).sort((a, b) => a - b)
  for (const id of sortedIds) {
    offsets.set(id, cursor)
    const prefix = Buffer.from(`${id} 0 obj\n`, 'latin1')
    const body = objects.get(id)!
    const suffix = Buffer.from('\nendobj\n', 'latin1')
    chunks.push(prefix, body, suffix)
    cursor += prefix.length + body.length + suffix.length
  }

  const xrefOffset = cursor
  const maxId = sortedIds[sortedIds.length - 1]
  const xrefLines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`]
  for (let id = 1; id <= maxId; id += 1) {
    const off = offsets.get(id) ?? 0
    xrefLines.push(`${String(off).padStart(10, '0')} 00000 n \n`)
  }
  xrefLines.push(`trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'))

  return Buffer.concat(chunks)
}

test('Rule pack core-consistency-v1.json covers all 8 RuleCategory values, clinical synonyms, and enumerated visit counts', () => {
  const { pack, sha256 } = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  assert.equal(sha256.length, 64)
  assert.equal(pack.rules.length, 8)

  const expectedCategories = new Set(ALL_RULE_CATEGORIES)
  const actualCategories = new Set(pack.rules.map((r) => r.category))
  assert.deepEqual(actualCategories, expectedCategories)

  // Verify clinical synonym lexicon normalizes cross-document phrasing
  assert.equal(canonicalizeClinicalKey('12-Lead ECG', pack.synonyms), 'ecg_12_lead')
  assert.equal(canonicalizeClinicalKey('Electrocardiogram', pack.synonyms), 'ecg_12_lead')
  assert.equal(canonicalizeClinicalKey('Core Needle Biopsy*', pack.synonyms), 'tumor_biopsy')
  assert.equal(canonicalizeClinicalKey('Fresh Tumor Biopsy', pack.synonyms), 'tumor_biopsy')
  assert.equal(canonicalizeClinicalKey('Complete Blood Count', pack.synonyms), 'hematology_cbc')
  assert.equal(canonicalizeClinicalKey('CBC', pack.synonyms), 'hematology_cbc')
  assert.equal(canonicalizeClinicalKey('Serum/Urine β-hCG', pack.synonyms), 'pregnancy_test')
  assert.equal(canonicalizeClinicalKey('ECHO / MUGA', pack.synonyms), 'echocardiogram_muga')
  assert.equal(canonicalizeClinicalKey('LVEF Assessment', pack.synonyms), 'echocardiogram_muga')

  // Verify enumerated visit list frequency inference ("Screening, C1D1, C2D1, and End of Treatment" -> 4)
  const detected = detectMentionedProceduresInProse(
    'ECHO / MUGA will be performed at Screening, C1D1, C2D1, and End of Treatment.',
    pack.synonyms
  )
  assert.equal(detected[0]?.canonicalKey, 'echocardiogram_muga')
  assert.equal(detected[0]?.expectedCount, 4)
})

test('Multi-page FlateDecode PDF parser extracts bbox coordinates, cross-page SoA tables, and triggers all new rule categories', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-w7-flate-'))
  try {
    const srcDir = join(root, 'sources')
    const outDir = join(root, 'out')
    const regDir = join(root, 'registry')
    mkdirSync(srcDir, { recursive: true })
    mkdirSync(outDir, { recursive: true })

    // 1. Multi-page FlateDecode Protocol PDF (2 pages)
    const protocolPdf = buildRealFlatePdf([
      {
        contentCommands: [
          'BT /F1 14 Tf 1 0 0 1 72 740 Tm (1. Synopsis) Tj ET',
          'BT /F1 11 Tf 1 0 0 1 72 710 Tm (Total sample size is N = 120 adult participants randomized 2:1 across arms.) Tj ET',
          'BT /F1 14 Tf 1 0 0 1 72 670 Tm (5. Study Procedures) Tj ET',
          'BT /F1 11 Tf 1 0 0 1 72 642 Tm (An electrocardiogram will be performed at 4 study visits.) Tj ET',
          'BT /F1 11 Tf 1 0 0 1 72 618 Tm (Cumulative blood volume is 180 mL over the study.) Tj ET'
        ].join('\n')
      },
      {
        contentCommands: [
          'BT /F1 14 Tf 1 0 0 1 72 740 Tm (9. Statistical Considerations) Tj ET',
          'BT /F1 11 Tf 1 0 0 1 72 710 Tm (Sample size of 150 participants will be allocated in a 1:1 randomization ratio.) Tj ET'
        ].join('\n')
      }
    ])

    // 2. Multi-page FlateDecode SoA PDF (Page 1 + Page 2 repeated-header table + footnote)
    const soaPdf = buildRealFlatePdf([
      {
        contentCommands: [
          'BT /F1 10 Tf 1 0 0 1 50 720 Tm (Procedure) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 210 720 Tm (Screening) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 300 720 Tm (C1D1) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 390 720 Tm (C2D1) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 480 720 Tm (EOT) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 50 696 Tm (12-Lead ECG) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 210 696 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 300 696 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 390 696 Tm (-) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 480 696 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 50 672 Tm (CBC) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 210 672 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 300 672 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 390 672 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 480 672 Tm (X) Tj ET'
        ].join('\n')
      },
      {
        contentCommands: [
          'BT /F1 10 Tf 1 0 0 1 50 720 Tm (Procedure) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 210 720 Tm (Screening) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 300 720 Tm (C1D1) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 390 720 Tm (C2D1) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 480 720 Tm (EOT) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 50 696 Tm (Core Needle Biopsy*) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 210 696 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 300 696 Tm (-) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 390 696 Tm (-) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 480 696 Tm (X) Tj ET',
          'BT /F1 9 Tf 1 0 0 1 50 660 Tm (* Mandatory at Screening and EOT if clinically indicated) Tj ET'
        ].join('\n')
      }
    ])

    // 3. FlateDecode ICF PDF (omits Core Needle Biopsy; states 3 clinic visits & 120 mL blood)
    const icfPdf = buildRealFlatePdf([
      {
        contentCommands: [
          'BT /F1 14 Tf 1 0 0 1 72 740 Tm (Participant Study Schedule) Tj ET',
          'BT /F1 11 Tf 1 0 0 1 72 710 Tm (You will attend 3 clinic visits during the study and provide about 120 mL of blood.) Tj ET'
        ].join('\n')
      }
    ])

    const protoPath = join(srcDir, 'protocol.pdf')
    const soaPath = join(srcDir, 'soa.pdf')
    const icfPath = join(srcDir, 'icf.pdf')
    writeFileSync(protoPath, protocolPdf)
    writeFileSync(soaPath, soaPdf)
    writeFileSync(icfPath, icfPdf)

    const coordinator = new ClinArcMainCoordinator({ sessionIndexDir: regDir })
    const snap = coordinator.runPreCheck({
      sessionId: 'w7-pdf-session',
      outputDir: outDir,
      actorAlias: 'qa.lead',
      sources: [
        { documentId: 'DOC-PROTO', role: 'PROTOCOL', filePath: protoPath },
        { documentId: 'DOC-SOA', role: 'SOA', filePath: soaPath },
        { documentId: 'DOC-ICF', role: 'ICF', filePath: icfPath }
      ]
    })

    assert.equal(snap.parseBlindSpots.length, 0)

    const soaPreview = snap.documentPreviews?.find((d) => d.role === 'SOA')
    assert.ok(soaPreview)
    assert.equal(soaPreview.tables.length, 2)
    assert.equal(soaPreview.tables[0].tableId, 'PDF-TBL-1')
    assert.equal(soaPreview.tables[1].tableId, 'PDF-TBL-1')
    assert.equal(soaPreview.tables[1].pageNumber, 2)
    const p2BiopsyCell = soaPreview.tables[1].rows[0].cells[1]
    assert.equal(p2BiopsyCell.text, 'X')
    assert.ok(p2BiopsyCell.bbox)
    assert.ok(p2BiopsyCell.bbox[0] >= 205 && p2BiopsyCell.bbox[2] > p2BiopsyCell.bbox[0])

    const freqFinding = snap.findings.find((f) => f.ruleId === 'CA-SOA-BODY-FREQ-006')
    assert.ok(freqFinding)
    assert.equal(freqFinding.state, 'CONFLICT')
    assert.ok(freqFinding.anchors?.every((a) => Array.isArray(a.bbox) && a.bbox.length === 4))

    const invFinding = snap.findings.find((f) => f.ruleId === 'CA-ICF-INVASIVE-004')
    assert.ok(invFinding)
    assert.equal(invFinding.state, 'CONFLICT')
    assert.equal(invFinding.anchors?.[0]?.pageNumber, 2)

    const burdenFindings = snap.findings.filter((f) => f.ruleId === 'CA-ICF-BURDEN-007')
    assert.equal(burdenFindings.length, 2)
    assert.ok(burdenFindings.every((f) => f.state === 'CONFLICT'))

    const sampleFindings = snap.findings.filter((f) => f.ruleId === 'CA-SAMPLE-SIZE-ARMS-008')
    assert.equal(sampleFindings.length, 2)
    assert.ok(sampleFindings.every((f) => f.state === 'CONFLICT'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Subsetted CID /ToUnicode CMap, PNG Predictor 12 FlateDecode, and /Subtype /Form XObject streams decode accurately', () => {
  // Build a PDF with:
  // - Font /F2 pointing to a /FlateDecode + /Predictor 12 (PNG Up) compressed /ToUnicode CMap
  //   mapping 2-byte glyph IDs <0001..0009> to "Age ≥ 18"
  // - A /Subtype /Form XObject (/FmHeader) translated by [1 0 0 1 72 700]
  const cmapText = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '1 begincodespacerange <0001> <00FF> endcodespacerange',
    '4 beginbfchar',
    '<0001> <0041>', // A
    '<0002> <0067>', // g
    '<0003> <0065>', // e
    '<0004> <0020>', // space
    'endbfchar',
    '3 beginbfchar',
    '<0005> <2265>', // ≥
    '<0006> <0031>', // 1
    '<0007> <0038>', // 8
    'endbfchar',
    'endcmap'
  ].join('\n')

  // Encode cmapText with PNG Up Predictor (/Predictor 12, /Columns 16)
  const cols = 16
  const rawCmapBytes = Buffer.from(
    cmapText.padEnd(Math.ceil(cmapText.length / cols) * cols, ' '),
    'latin1'
  )
  const rows = rawCmapBytes.length / cols
  const predicted = Buffer.alloc(rows * (cols + 1))
  let prev: Buffer = Buffer.alloc(cols, 0)
  for (let r = 0; r < rows; r += 1) {
    predicted[r * (cols + 1)] = 2 // PNG Up filter
    const slice = rawCmapBytes.subarray(r * cols, (r + 1) * cols)
    for (let c = 0; c < cols; c += 1) {
      predicted[r * (cols + 1) + 1 + c] = (slice[c] - prev[c]) & 0xff
    }
    prev = slice
  }
  const compCmap = deflateSync(predicted)

  const formContent = deflateSync(
    Buffer.from('BT /F2 12 Tf 1 0 0 1 0 0 Tm <00010002000300040005000400060007> Tj ET', 'latin1')
  )
  const pageContent = deflateSync(Buffer.from('q /FmHeader Do Q', 'latin1'))

  const pdfParts: Buffer[] = [
    Buffer.from('%PDF-1.5\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n', 'latin1'),
    Buffer.from(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 4 0 R >> /XObject << /FmHeader 6 0 R >> >> /Contents 7 0 R >>\nendobj\n',
      'latin1'
    ),
    Buffer.from(
      '4 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /SubsetFont /ToUnicode 5 0 R >>\nendobj\n',
      'latin1'
    ),
    Buffer.concat([
      Buffer.from(
        `5 0 obj\n<< /Length ${compCmap.length} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${cols} >> >>\nstream\n`,
        'latin1'
      ),
      compCmap,
      Buffer.from('\nendstream\nendobj\n', 'latin1')
    ]),
    Buffer.concat([
      Buffer.from(
        `6 0 obj\n<< /Type /XObject /Subtype /Form /Matrix [1 0 0 1 72 700] /Length ${formContent.length} /Filter /FlateDecode >>\nstream\n`,
        'latin1'
      ),
      formContent,
      Buffer.from('\nendstream\nendobj\n', 'latin1')
    ]),
    Buffer.concat([
      Buffer.from(
        `7 0 obj\n<< /Length ${pageContent.length} /Filter /FlateDecode >>\nstream\n`,
        'latin1'
      ),
      pageContent,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
    ])
  ]

  const layout = parsePdfBufferWithLayout(Buffer.concat(pdfParts))
  assert.equal(layout.sections.length, 1)
  assert.equal(layout.sections[0].paragraphs[0], 'Age ≥ 18')
  const bbox = layout.sections[0].paragraphBboxes?.[0]
  assert.ok(bbox)
  assert.equal(bbox[0], 72)
  assert.ok(bbox[1] >= 695 && bbox[3] <= 715)
})

test('Scanned image PDF triggers PARSE_FAILED without OCR, PARSE_DEGRADED on low-confidence OCR, and stitches headerless continuation tables', () => {
  const root = mkdtempSync(join(tmpdir(), 'clinarc-w7-ocr-'))
  try {
    const scannedPdf = buildRealFlatePdf([
      {
        contentCommands: 'q 500 0 0 700 50 50 cm /Im1 Do Q',
        includeScannedImageXObject: true
      }
    ])
    const scannedPath = join(root, 'scanned.pdf')
    writeFileSync(scannedPath, scannedPdf)

    const noOcr = ingestClinicalFileWithPreview({
      documentId: 'SCAN-NO-OCR',
      documentRole: 'ICF',
      versionId: '1.0',
      filePath: scannedPath
    })
    assert.equal(noOcr.ir.parseStatus, 'PARSE_FAILED')
    assert.equal(noOcr.ir.diagnostics[0]?.reasonCode, 'SCANNED_PDF_LOW_TEXT_DENSITY')

    const withLowConfOcr = ingestClinicalFileWithPreview({
      documentId: 'SCAN-LOW-OCR',
      documentRole: 'ICF',
      versionId: '1.0',
      filePath: scannedPath,
      ocrProvider: {
        recognizePage: ({ pageNumber }) => ({
          confidence: 0.76,
          lines: [
            {
              text: `Page ${pageNumber} OCR: Lumbar puncture will be performed at Screening.`,
              bbox: [72, 680, 420, 694]
            }
          ]
        })
      }
    })
    assert.equal(withLowConfOcr.ir.parseStatus, 'PARSE_DEGRADED')
    assert.equal(withLowConfOcr.ir.diagnostics[0]?.reasonCode, 'LOW_OCR_CONFIDENCE')
    assert.deepEqual(withLowConfOcr.ir.facts[0]?.evidence.bbox, [72, 680, 420, 694])

    const headerlessContPdf = buildRealFlatePdf([
      {
        contentCommands: [
          'BT /F1 10 Tf 1 0 0 1 50 720 Tm (Procedure) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 240 720 Tm (Screening) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 380 720 Tm (C1D1) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 50 695 Tm (Vital Signs) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 240 695 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 380 695 Tm (X) Tj ET'
        ].join('\n')
      },
      {
        contentCommands: [
          'BT /F1 10 Tf 1 0 0 1 50 720 Tm (Lumbar Puncture) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 240 720 Tm (X) Tj ET',
          'BT /F1 10 Tf 1 0 0 1 380 720 Tm (-) Tj ET'
        ].join('\n')
      }
    ])
    const contLayout = parsePdfBufferWithLayout(headerlessContPdf)
    assert.equal(contLayout.tables.length, 2)
    assert.equal(contLayout.tables[0].tableId, contLayout.tables[1].tableId)
    assert.equal(contLayout.tables[1].headers, undefined)

    const contPath = join(root, 'cont-soa.pdf')
    writeFileSync(contPath, headerlessContPdf)
    const contIngested = ingestClinicalFileWithPreview({
      documentId: 'SOA-CONT',
      documentRole: 'SOA',
      versionId: '1.0',
      filePath: contPath
    })
    assert.equal(contIngested.ir.parseStatus, 'PARSE_DEGRADED')
    assert.ok(
      contIngested.ir.diagnostics.some((d) => d.reasonCode === 'CROSS_PAGE_HEADER_MISMATCH')
    )
    const lpFact = contIngested.ir.facts.find((f) => f.procedureKey === 'lumbar_puncture')
    assert.ok(lpFact)
    assert.equal(lpFact.visitLabel, 'Screening')
    assert.equal(lpFact.evidence.pageNumber, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
