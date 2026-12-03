import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { evaluateConsistencyBundle, loadVersionedRulePack } from '../tristate-engine.ts'

const anchor = (role: 'PROTOCOL' | 'SOA' | 'ICF', quote: string) => ({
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
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('PROTOCOL', 'Synopsis: Age >= 18 years')
        },
        {
          key: 'age',
          operator: '>',
          threshold: 18,
          parseStatus: 'PARSED_CLEAN',
          evidence: anchor('PROTOCOL', 'Section 5.1: Age > 18 years')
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
  assert.equal(ageConflict?.state, 'CONFLICT')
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
