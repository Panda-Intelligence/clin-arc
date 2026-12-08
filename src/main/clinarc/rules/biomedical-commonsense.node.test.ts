import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  classifyBloodDrawPurpose,
  classifyClinicalThresholdContext,
  classifyReproductiveDomain,
  classifySampleSizeContext,
  convertLayVolumeToMl,
  detectBiologicalSexPregnancyViolation,
  detectDirectionalDurationInversion,
  detectSterilizationExemptionAsymmetry,
  normalizeLabThresholdUnit
} from './biomedical-invariants.ts'
import {
  evaluateConsistencyBundle,
  loadVersionedRulePack,
  type RuleEvaluationDocument
} from './tristate-engine.ts'

const PACK_PATH = join(process.cwd(), 'resources/clinarc-rules/core-consistency-v1.json')

describe('ClinArc biomedical commonsense invariants & clinical scope guards', () => {
  it('enforces basic sex/reproductive invariant: biological males cannot become pregnant', () => {
    const violation = detectBiologicalSexPregnancyViolation(
      'Male patients only with metastatic castration-resistant prostate cancer.',
      'A serum or urine pregnancy test will be performed at Screening and Day 1.'
    )
    assert.ok(violation)
    assert.equal(violation.code, 'MALE_PREGNANCY_IMPOSSIBLE')
    assert.equal(violation.severity, 'CRITICAL')

    const maleContraceptionDomain = classifyReproductiveDomain(
      'All male subjects must agree to use an acceptable barrier method of birth control for the duration of the study.'
    )
    assert.equal(maleContraceptionDomain, 'PATERNAL_PARTNER_EXPOSURE')

    const femaleWocbpDomain = classifyReproductiveDomain(
      'Women of childbearing potential must have a negative serum or urine pregnancy test.'
    )
    assert.equal(femaleWocbpDomain, 'MATERNAL_PREGNANCY')
  })

  it('detects surgical-sterilization pregnancy-test exemption asymmetry (Curis NCT02674750 pattern)', () => {
    const issue = detectSterilizationExemptionAsymmetry(
      '10. Women of childbearing potential must have a negative serum or urine pregnancy test (not applicable after bilateral oophorectomy and/or hysterectomy).',
      '10. Women of childbearing potential must have a negative serum or urine pregnancy test (not applicable after bilateral oophorectomy).'
    )
    assert.ok(issue)
    assert.equal(issue.code, 'STERILIZATION_EXEMPTION_ASYMMETRY')
    assert.match(issue.summary, /hysterectomy/i)
  })

  it('normalizes equivalent lab count units and converts ICF lay blood volumes to mL', () => {
    const pltUl = normalizeLabThresholdUnit(75000, '/µL', 'platelets')
    const plt10e9 = normalizeLabThresholdUnit(75, '×10^9/L', 'platelets')
    assert.deepEqual(pltUl, { value: 75000, canonicalUnit: '/uL' })
    assert.deepEqual(plt10e9, { value: 75000, canonicalUnit: '/uL' })

    const hbGdl = normalizeLabThresholdUnit(9.0, 'g/dL', 'hemoglobin')
    const hbGl = normalizeLabThresholdUnit(90, 'g/L', 'hemoglobin')
    assert.deepEqual(hbGdl, { value: 9, canonicalUnit: 'g/dL' })
    assert.deepEqual(hbGl, { value: 9, canonicalUnit: 'g/dL' })

    assert.equal(convertLayVolumeToMl('Approximately 2 tablespoons of blood'), 30)
    assert.equal(convertLayVolumeToMl('about 1 teaspoon'), 5)
    assert.equal(convertLayVolumeToMl('about 1/2 tea spoon'), 2.5)
    assert.equal(convertLayVolumeToMl('Blood samples (20 mL) for plasma biomarker'), 20)
  })

  it('detects directional duration inversion (Rovi NCT03160521 pattern)', () => {
    const issue = detectDirectionalDurationInversion(
      'Patients may remain in the inpatient unit for at least 7 days after the first dose.',
      'It is anticipated that you will remain hospitalized up to 7 days after the injection.'
    )
    assert.ok(issue)
    assert.equal(issue.code, 'DIRECTIONAL_DURATION_INVERSION')
  })

  it('eliminates Curis/Rovi false-positive conflicts in CA-ELIGIBILITY-005 and CA-SAMPLE-SIZE-ARMS-008 while keeping real conflicts', () => {
    assert.equal(
      classifyClinicalThresholdContext(
        'The IPI assigns patients to 1 of 4 risk category groups on the basis of 4 factors (i.e., age > 60).',
        'SCIENTIFIC RATIONALE'
      ),
      'PROGNOSTIC_SCORE'
    )
    assert.equal(
      classifyClinicalThresholdContext(
        'Grade 3 or 4 (platelets < 50,000/uL): Hold treatment until platelets recover then reduce dose to the next lower dose level.'
      ),
      'DOSE_MODIFICATION'
    )
    assert.equal(
      classifySampleSizeContext(
        'A phase II multiple-dose study has also been conducted (ROV-RISP-2011-02 [PRISMA-2]) in this multicenter, open-label, 2-arm study.'
      ),
      'BACKGROUND_PRIOR_STUDY'
    )
    assert.equal(
      classifySampleSizeContext(
        'Interim analyses of efficacy will be performed after ORR has been determined in 25 evaluable subjects for both Groups A and B.'
      ),
      'INTERIM_ANALYSIS'
    )
    assert.equal(
      classifySampleSizeContext(
        'With a sample size of 50 subjects in Groups A and B with an ORR of 30.0%, a two-sided 95% confidence interval...'
      ),
      'PER_ARM_OR_COHORT'
    )

    const packInfo = loadVersionedRulePack(PACK_PATH)
    const docs: RuleEvaluationDocument[] = [
      {
        documentId: 'proto-1',
        role: 'PROTOCOL',
        parseStatus: 'PARSED_CLEAN',
        facts: [
          {
            key: 'age',
            operator: '>=',
            threshold: 18,
            thresholdUnit: 'years',
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'proto-1',
              documentRole: 'PROTOCOL',
              versionId: 'v1',
              sha256: 'a'.repeat(64),
              pageNumber: 7,
              sectionHeading: '9.1. Patient Inclusion Criteria',
              verbatimQuote: 'Age >= 18 years.',
              footnoteMarkers: []
            }
          },
          {
            key: 'age',
            operator: '>',
            threshold: 60,
            thresholdUnit: 'years',
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'proto-1',
              documentRole: 'PROTOCOL',
              versionId: 'v1',
              sha256: 'a'.repeat(64),
              pageNumber: 28,
              sectionHeading: 'SCIENTIFIC RATIONALE',
              verbatimQuote: 'The IPI assigns patients on the basis of 4 factors (i.e., age > 60).',
              footnoteMarkers: []
            }
          },
          {
            key: 'sample_size',
            sampleSizeN: 200,
            armCount: 3,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'proto-1',
              documentRole: 'PROTOCOL',
              versionId: 'v1',
              sha256: 'a'.repeat(64),
              pageNumber: 6,
              sectionHeading: 'Synopsis',
              verbatimQuote: 'Planned Number of Subjects: Approximately 200 subjects will be enrolled in the study across 3 arms.',
              footnoteMarkers: []
            }
          },
          {
            key: 'sample_size_prior',
            armCount: 2,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'proto-1',
              documentRole: 'PROTOCOL',
              versionId: 'v1',
              sha256: 'a'.repeat(64),
              pageNumber: 16,
              sectionHeading: 'Introduction',
              verbatimQuote: 'A phase II multiple-dose study has also been conducted in a 2-arm design.',
              footnoteMarkers: []
            }
          },
          {
            key: 'sample_size_interim',
            sampleSizeN: 25,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'proto-1',
              documentRole: 'PROTOCOL',
              versionId: 'v1',
              sha256: 'a'.repeat(64),
              pageNumber: 69,
              sectionHeading: '14.3 Sample Size',
              verbatimQuote: 'Interim analyses of efficacy will be performed after ORR has been determined in 25 evaluable subjects.',
              footnoteMarkers: []
            }
          }
        ]
      }
    ]

    const findings = evaluateConsistencyBundle(packInfo, docs)
    const conflicts = findings.filter((f) => f.state === 'CONFLICT')
    assert.equal(conflicts.length, 0)
  })

  it('pairs blood draw volumes by clinical purpose (PK vs PK, ignoring routine lab) and supports embedded SoA fallback', () => {
    assert.equal(
      classifyBloodDrawPurpose(
        'A blood sample (approximately 4 mL each) for measurement of concentration in plasma.',
        '6.5 Pharmacokinetic Sample Collection'
      ),
      'PK'
    )
    assert.equal(
      classifyBloodDrawPurpose(
        'Blood samples (about 2 tea spoons, approximately 10 ml) for laboratory testing which will show the function of your blood and vital organs (eg liver, kidney).'
      ),
      'ROUTINE_LAB'
    )

    const packInfo = loadVersionedRulePack(PACK_PATH)
    const docs: RuleEvaluationDocument[] = [
      {
        documentId: 'rovi-proto',
        role: 'PROTOCOL',
        parseStatus: 'PARSED_CLEAN',
        facts: [
          {
            key: 'study_visit_burden',
            bloodVolumeMl: 4,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'rovi-proto',
              documentRole: 'PROTOCOL',
              versionId: 'v7',
              sha256: 'a'.repeat(64),
              pageNumber: 56,
              sectionHeading: '6.5 Pharmacokinetic Sample Collection',
              verbatimQuote: 'A blood sample (approximately 4 mL each) for pharmacokinetic concentration.',
              footnoteMarkers: []
            }
          },
          {
            key: 'tumor_biopsy',
            visitLabel: 'Screening',
            isInvasive: true,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'rovi-proto',
              documentRole: 'PROTOCOL',
              versionId: 'v7',
              sha256: 'a'.repeat(64),
              pageNumber: 25,
              tableId: 'PDF-TBL-SOA',
              cellRef: 'R2C2',
              verbatimQuote: 'Tumor biopsy @ Screening: X',
              footnoteMarkers: []
            }
          }
        ]
      },
      {
        documentId: 'rovi-icf',
        role: 'ICF',
        parseStatus: 'PARSED_CLEAN',
        facts: [
          {
            key: 'study_visit_burden',
            bloodVolumeMl: 10,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'rovi-icf',
              documentRole: 'ICF',
              versionId: 'v4',
              sha256: 'b'.repeat(64),
              pageNumber: 5,
              verbatimQuote: 'Blood samples (approximately 10 ml) for laboratory testing of liver and kidney.',
              footnoteMarkers: []
            }
          },
          {
            key: 'study_visit_burden',
            bloodVolumeMl: 5,
            parseStatus: 'PARSED_CLEAN',
            evidence: {
              documentId: 'rovi-icf',
              documentRole: 'ICF',
              versionId: 'v4',
              sha256: 'b'.repeat(64),
              pageNumber: 6,
              verbatimQuote: 'Blood sample (approximately 5 ml) for pharmacokinetic (PK) testing.',
              footnoteMarkers: []
            }
          }
        ]
      }
    ]

    const findings = evaluateConsistencyBundle(packInfo, docs)
    const pkConflict = findings.find((f) => f.ruleId === 'CA-ICF-BURDEN-007' && f.state === 'CONFLICT')
    assert.ok(pkConflict)
    assert.match(pkConflict.summary, /PK blood sample volume mismatch: Protocol\/SoA specifies 4 mL, whereas ICF states 5 mL/)

    const embeddedInvasiveConflict = findings.find(
      (f) => f.ruleId === 'CA-ICF-INVASIVE-004' && f.state === 'CONFLICT'
    )
    assert.ok(embeddedInvasiveConflict)
  })
})
