import test from 'node:test'
import assert from 'node:assert/strict'
import { parseClinicalDocumentToFactIr } from '../document-parser.ts'
import { parseTimepointExpression } from '../timepoint-and-footnotes.ts'

test('Timepoint parser preserves directional anchor + window without collapsing to scalar day', () => {
  const dayWindow = parseTimepointExpression('Cycle 1 Day 14', 'Cycle 1 Day 14 ± 2 days')
  assert.equal(dayWindow.anchorEvent, 'CYCLE_START')
  assert.equal(dayWindow.direction, 'BIDIRECTIONAL')
  assert.equal(dayWindow.nominalOffset, 14)
  assert.equal(dayWindow.windowLower, -2)
  assert.equal(dayWindow.windowUpper, 2)
  assert.equal(dayWindow.unit, 'DAYS')

  const preDose = parseTimepointExpression('PK Pre-dose', 'within 48 hours before dosing')
  assert.equal(preDose.anchorEvent, 'DOSE_ADMINISTRATION')
  assert.equal(preDose.direction, 'BEFORE')
  assert.equal(preDose.windowLower, -48)
  assert.equal(preDose.windowUpper, 0)
  assert.equal(preDose.unit, 'HOURS')
})

test('SoA parser binds conditional footnotes (*, a, ¹) and anchors coordinates', () => {
  const bundle = parseClinicalDocumentToFactIr({
    documentId: 'SOA-ONC-01',
    documentRole: 'SOA',
    versionId: 'v1.0',
    rawContentForHash: 'SoA v1.0 content',
    sections: [],
    tables: [
      {
        tableId: 'SOA-MAIN',
        pageNumber: 12,
        headers: ['Procedure', 'Screening (Days -28 to -1)', 'C1D1 (±1 day)', 'C2D1 (±2 days)'],
        rows: [
          ['12-Lead ECG', 'X', 'X', 'X'],
          ['PK Blood Draw*', '-', 'X(a)', 'X¹'],
          ['Fresh Tumor Biopsy†', 'X', '-', '-']
        ],
        footnoteLines: [
          '* Collect only for PK subset cohorts (first 24 enrolled participants).',
          'a) Within 30 minutes prior to dosing.',
          '1. Repeat if clinically indicated.',
          '† Optional biopsy requiring separate ICF signature.'
        ]
      }
    ]
  })

  assert.equal(bundle.parseStatus, 'PARSED_CLEAN')
  assert.equal(bundle.canEvaluateAsComplete, true)

  const pkC1 = bundle.facts.find(
    (f) => f.procedureKey === 'pk_blood_draw' && f.visitLabel?.startsWith('C1D1')
  )
  assert.ok(pkC1)
  assert.equal(pkC1.requirementLevel, 'CONDITIONAL')
  assert.deepEqual([...pkC1.evidence.footnoteMarkers].sort(), ['*', 'a'])
  assert.equal(pkC1.evidence.cellRef, 'R2C3')

  const biopsy = bundle.facts.find((f) => f.procedureKey === 'fresh_tumor_biopsy')
  assert.ok(biopsy)
  assert.equal(biopsy.requirementLevel, 'CONDITIONAL')
})

test('Cross-page headerless continuation & dangling footnotes surface PARSE_DEGRADED and scanned pages surface PARSE_FAILED', () => {
  const degraded = parseClinicalDocumentToFactIr({
    documentId: 'SOA-DEG-02',
    documentRole: 'SOA',
    versionId: 'v1.0',
    rawContentForHash: 'Degraded SoA',
    sections: [],
    tables: [
      {
        tableId: 'SOA-SPLIT',
        pageNumber: 20,
        headers: ['Procedure', 'Screening', 'C1D1'],
        rows: [['Vital Signs', 'X', 'X']]
      },
      {
        tableId: 'SOA-SPLIT',
        pageNumber: 21,
        rows: [['Echo / MUGA', 'X(z)', '-']]
      }
    ]
  })
  assert.equal(degraded.parseStatus, 'PARSE_DEGRADED')
  assert.equal(degraded.canEvaluateAsComplete, false)
  assert.ok(degraded.diagnostics.some((d) => d.reasonCode === 'CROSS_PAGE_HEADER_MISMATCH'))
  assert.ok(degraded.diagnostics.some((d) => d.reasonCode === 'DANGLING_FOOTNOTE_MARKER'))

  const failed = parseClinicalDocumentToFactIr({
    documentId: 'PROTO-SCAN-03',
    documentRole: 'PROTOCOL',
    versionId: 'v1.0',
    rawContentForHash: 'Scanned PDF placeholder',
    sections: [
      {
        pageNumber: 5,
        heading: '5.1 Inclusion Criteria',
        paragraphs: [],
        isScannedWithoutText: true
      }
    ],
    tables: []
  })
  assert.equal(failed.parseStatus, 'PARSE_FAILED')
  assert.equal(failed.canEvaluateAsComplete, false)
})
