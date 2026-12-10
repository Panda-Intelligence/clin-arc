import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  evaluateConsistencyBundle,
  loadVersionedRulePack,
  type RuleFactAnchor
} from '../tristate-engine.ts'
import {
  parseClinicalDocumentToFactIr,
  type RawSectionInput
} from '../../parser/document-parser.ts'

const anchor = (role: 'PROTOCOL' | 'SOA' | 'ICF', quote: string): RuleFactAnchor => ({
  documentId: `DOC-${role}`,
  documentRole: role,
  versionId: '1.0',
  sha256: 'a'.repeat(64),
  pageNumber: 3,
  verbatimQuote: quote,
  footnoteMarkers: []
})

test('Tri-state rule engine emits CONFLICT, NEEDS_HUMAN_VERIFICATION, and INSUFFICIENT_EVIDENCE accurately', () => {
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  assert.equal(packInfo.sha256.length, 64)

  const findings = evaluateConsistencyBundle(packInfo, [
    {
      documentId: 'PROTO-1',
      role: 'PROTOCOL',
      parseStatus: 'PARSED_CLEAN',
      facts: [
        {
          key: 'visit_c1d14',
          visitLabel: 'C1D14',
          anchorEvent: 'CYCLE_START',
          nominalOffset: 14,
          windowLower: -2,
          windowUpper: 2,
          unit: 'DAYS',
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('PROTOCOL', 'Cycle 1 Day 14 ± 2 days')
        },
        {
          key: 'pk_sampling',
          isConditional: false,
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('PROTOCOL', 'PK blood samples collected in all participants at C1D1.')
        },
        {
          key: 'age',
          operator: '>=',
          threshold: 18,
          thresholdUnit: 'years',
          parseStatus: 'PARSED_CLEAN',
          evidence: { ...anchor('PROTOCOL', 'Age >= 18 years'), sectionHeading: 'Synopsis' }
        },
        {
          key: 'age',
          operator: '>',
          threshold: 18,
          thresholdUnit: 'years',
          parseStatus: 'PARSED_CLEAN',
          evidence: { ...anchor('PROTOCOL', 'Age > 18 years'), sectionHeading: '5.1 Eligibility' }
        }
      ]
    },
    {
      documentId: 'SOA-1',
      role: 'SOA',
      parseStatus: 'PARSED_CLEAN',
      facts: [
        {
          key: 'visit_c1d14',
          visitLabel: 'C1D14',
          anchorEvent: 'CYCLE_START',
          nominalOffset: 14,
          windowLower: -3,
          windowUpper: 3,
          unit: 'DAYS',
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('SOA', 'Header: C1D14 (±3 days)')
        },
        {
          key: 'pk_sampling',
          isConditional: true,
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('SOA', 'PK Sampling X* (*PK subset only)')
        },
        {
          key: 'fresh_tumor_biopsy',
          isInvasive: true,
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('SOA', 'Fresh Tumor Biopsy at Screening: X')
        }
      ]
    },
    {
      documentId: 'ICF-1',
      role: 'ICF',
      parseStatus: 'PARSED_CLEAN',
      facts: []
    }
  ])

  const windowConflict = findings.find((f) => f.ruleId === 'CA-VISIT-WINDOW-002')
  assert.equal(windowConflict?.state, 'CONFLICT')

  const fnVerify = findings.find((f) => f.ruleId === 'CA-SOA-FOOTNOTE-003')
  assert.equal(fnVerify?.state, 'NEEDS_HUMAN_VERIFICATION')

  const icfMissing = findings.find((f) => f.ruleId === 'CA-ICF-INVASIVE-004')
  assert.equal(icfMissing?.state, 'CONFLICT')

  const ageConflict = findings.find((f) => f.ruleId === 'CA-ELIGIBILITY-005')
  assert.equal(ageConflict?.state, 'NEEDS_HUMAN_VERIFICATION')
})

function evaluateEligibilitySections(
  sections: readonly RawSectionInput[]
): ReturnType<typeof evaluateConsistencyBundle> {
  const parsed = parseClinicalDocumentToFactIr({
    documentId: 'eligibility-protocol',
    documentRole: 'PROTOCOL',
    versionId: 'v1',
    rawContentForHash: JSON.stringify(sections),
    sections,
    tables: []
  })
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  return evaluateConsistencyBundle(packInfo, [
    {
      documentId: parsed.documentId,
      role: 'PROTOCOL',
      parseStatus: parsed.parseStatus,
      facts: parsed.facts.map((fact) => ({
        key: fact.procedureKey,
        operator: fact.operator,
        threshold: fact.numericThreshold,
        thresholdUnit: fact.thresholdUnit,
        parseStatus: fact.parseStatus,
        evidence: { ...fact.evidence, documentRole: 'PROTOCOL' as const }
      }))
    }
  ]).filter((finding) => finding.ruleId === 'CA-ELIGIBILITY-005')
}

test('Parsed eligibility bounds intersect rather than treating every differing cutoff as a conflict', () => {
  const compare = (...paragraphs: string[]): ReturnType<typeof evaluateConsistencyBundle> =>
    evaluateEligibilitySections([{ pageNumber: 1, heading: 'Inclusion criteria', paragraphs }])
  assert.deepEqual(compare('Age >= 18 years', 'Age <= 65 years'), [])
  assert.deepEqual(compare('Age >= 18 years', 'Age >= 21 years'), [])
  assert.deepEqual(compare('Age >= 18 years', 'Age <= 18 years'), [])
  assert.deepEqual(compare('Age >= 216 months', 'Age <= 65 years'), [])
  assert.equal(compare('Age > 18 years', 'Age <= 18 years')[0]?.state, 'CONFLICT')
  const nonFirstPair = compare('Age >= 18 years', 'Age <= 65 years', 'Age >= 70 years')
  assert.equal(nonFirstPair.length, 1)
  assert.equal(nonFirstPair[0].state, 'CONFLICT')
  assert.ok(nonFirstPair[0].evidence.some((evidence) => evidence.verbatimQuote.includes('70')))
})

test('Eligibility cutoffs with unknown units or different populations require review rather than a definite conflict', () => {
  const pairs: readonly (readonly RawSectionInput[])[] = [
    [{ pageNumber: 1, heading: 'Eligibility', paragraphs: ['Age >= 70', 'Age <= 18'] }],
    [{ pageNumber: 1, heading: 'Eligibility', paragraphs: ['Age >= 70 years', 'Age <= 18 weeks'] }],
    [
      { pageNumber: 1, heading: 'Cohort A inclusion criteria', paragraphs: ['Age >= 70 years'] },
      { pageNumber: 2, heading: 'Cohort B inclusion criteria', paragraphs: ['Age <= 18 years'] }
    ],
    [
      { pageNumber: 1, heading: 'Synopsis', paragraphs: ['Age >= 18 years'] },
      { pageNumber: 2, heading: 'Eligibility', paragraphs: ['Age > 18 years'] }
    ],
    [
      {
        pageNumber: 1,
        heading: 'Exclusion criteria',
        paragraphs: ['Age >= 70 years', 'Age <= 18 years']
      }
    ],
    [
      {
        pageNumber: 1,
        heading: 'Eligibility',
        paragraphs: ['Age >= 70 years if cohort A', 'Age <= 18 years if cohort B']
      }
    ]
  ]
  for (const sections of pairs) {
    const findings = evaluateEligibilitySections(sections)
    assert.ok(findings.length > 0)
    assert.ok(findings.every((finding) => finding.state === 'NEEDS_HUMAN_VERIFICATION'))
  }
})

test('Degraded eligibility parsing cannot emit a definite clinical conflict', () => {
  const findings = evaluateEligibilitySections([
    {
      pageNumber: 1,
      heading: 'Inclusion criteria',
      paragraphs: ['Age >= 70 years', 'Age <= 18 years'],
      ocrConfidence: 0.5
    }
  ])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].state, 'INSUFFICIENT_EVIDENCE')
})

test('Degraded or failed document parse forces INSUFFICIENT_EVIDENCE instead of silent pass', () => {
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  const findings = evaluateConsistencyBundle(packInfo, [
    { documentId: 'PROTO-2', role: 'PROTOCOL', parseStatus: 'PARSED_CLEAN', facts: [] },
    {
      documentId: 'SOA-2',
      role: 'SOA',
      parseStatus: 'PARSED_CLEAN',
      facts: [
        {
          key: 'lumbar_puncture',
          isInvasive: true,
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('SOA', 'Lumbar Puncture: X')
        }
      ]
    },
    { documentId: 'ICF-2', role: 'ICF', parseStatus: 'PARSE_FAILED', facts: [] }
  ])

  const gateFinding = findings.find((f) => f.ruleId === 'CA-PARSE-GATE-001')
  assert.equal(gateFinding?.state, 'INSUFFICIENT_EVIDENCE')
  const icfGate = findings.find((f) => f.ruleId === 'CA-ICF-INVASIVE-004')
  assert.equal(icfGate?.state, 'INSUFFICIENT_EVIDENCE')
})

test('Unstructured population qualifiers cannot prove the same eligibility scope', () => {
  for (const paragraphs of [
    ['Female participants: Age >= 18 years.', 'Male participants: Age <= 17 years.'],
    [
      'Participants with prior treatment: Age >= 70 years.',
      'Treatment-naive participants: Age <= 65 years.'
    ],
    ['Age >= 70 years for cohort A', 'Age <= 65 years for cohort B']
  ]) {
    const findings = evaluateEligibilitySections([
      { pageNumber: 1, heading: 'Inclusion criteria', paragraphs }
    ])
    assert.ok(findings.length > 0)
    assert.ok(findings.every((finding) => finding.state === 'NEEDS_HUMAN_VERIFICATION'))
  }
})

test('Undisclosed blood-based procedures need review when the ICF describes blood draws; invasive ones still conflict', () => {
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  const soa = {
    documentId: 'SOA-1',
    role: 'SOA' as const,
    parseStatus: 'PARSED_CLEAN' as const,
    facts: [
      {
        key: 'pk_blood_sample',
        isInvasive: true,
        visitLabel: 'Day 1',
        parseStatus: 'PARSED_CLEAN' as const,
        evidence: anchor('SOA', 'Serum for PK @ Day 1: X')
      },
      {
        key: 'lumbar_puncture',
        isInvasive: true,
        visitLabel: 'Day 1',
        parseStatus: 'PARSED_CLEAN' as const,
        evidence: anchor('SOA', 'Lumbar puncture @ Day 1: X')
      }
    ]
  }
  const icfSaying = (quote: string): Parameters<typeof evaluateConsistencyBundle>[1][number] => ({
    documentId: 'ICF-1',
    role: 'ICF',
    parseStatus: 'PARSED_CLEAN',
    facts: [
      {
        key: 'study_procedures',
        parseStatus: 'PARSED_CLEAN',
        evidence: anchor('ICF', quote)
      }
    ]
  })
  const disclosureFindings = (quote: string): Map<string, string> =>
    new Map(
      evaluateConsistencyBundle(packInfo, [soa, icfSaying(quote)])
        .filter((f) => f.ruleId === 'CA-ICF-INVASIVE-004')
        .map((f) => [f.summary.includes('pk_blood_sample') ? 'pk' : 'lp', f.state])
    )

  const withBlood = disclosureFindings('Blood samples will be taken for routine safety tests.')
  assert.equal(withBlood.get('pk'), 'NEEDS_HUMAN_VERIFICATION')
  assert.equal(withBlood.get('lp'), 'CONFLICT')

  const layPk = disclosureFindings(
    'Blood samples will be taken to see how much drug is in your blood.'
  )
  assert.equal(layPk.has('pk'), false)
  assert.equal(layPk.get('lp'), 'CONFLICT')

  const noBlood = disclosureFindings('You will complete questionnaires at each visit.')
  assert.equal(noBlood.get('pk'), 'CONFLICT')
  assert.equal(noBlood.get('lp'), 'CONFLICT')
})

test('An unrecognised invasive SoA row whose procedure type the ICF names needs review, not a conflict', () => {
  const packInfo = loadVersionedRulePack(
    join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')
  )
  const soa = {
    documentId: 'SOA-1',
    role: 'SOA' as const,
    parseStatus: 'PARSED_CLEAN' as const,
    facts: [
      {
        key: 'pbmc_skin_biopsy_optional',
        isInvasive: true,
        visitLabel: 'Week 0',
        parseStatus: 'PARSED_CLEAN' as const,
        evidence: anchor('SOA', 'PBMC Skin biopsy (optional) @ Week 0: X')
      }
    ]
  }
  const run = (quote: string): string | undefined =>
    evaluateConsistencyBundle(packInfo, [
      soa,
      {
        documentId: 'ICF-1',
        role: 'ICF',
        parseStatus: 'PARSED_CLEAN',
        facts: [
          { key: 'study_procedures', parseStatus: 'PARSED_CLEAN', evidence: anchor('ICF', quote) }
        ]
      }
    ]).find((f) => f.ruleId === 'CA-ICF-INVASIVE-004')?.state
  assert.equal(
    run('This study includes an optional skin biopsy sub-study.'),
    'NEEDS_HUMAN_VERIFICATION'
  )
  assert.equal(run('You will complete questionnaires at each visit.'), 'CONFLICT')
})
