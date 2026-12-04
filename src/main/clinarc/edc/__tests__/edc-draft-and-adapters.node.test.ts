import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  exportGenericCsvDraftSpec,
  exportVendorPluginDraft,
  MANDATORY_EDC_DRAFT_BANNER,
  type EdcStudyDraftSpec
} from '../edc-draft-and-adapters.ts'

const sampleSpec: EdcStudyDraftSpec = {
  studyOid: 'ONC-2026-001',
  visits: [
    {
      visitOid: 'V_C1D1',
      visitLabel: 'Cycle 1 Day 1',
      nominalDay: 1,
      windowMinusDays: 0,
      windowPlusDays: 1,
      footnoteSummary: '* PK subset only',
      sourceQuoteId: 'QUOTE-SOA-R2C3'
    }
  ],
  forms: [
    {
      formOid: 'FRM_VS',
      formName: 'Vital Signs',
      repeating: false,
      sourceQuoteId: 'QUOTE-SOA-R1C1'
    }
  ],
  fields: [
    {
      formOid: 'FRM_VS',
      fieldOid: 'SYSBP',
      questionText: 'Systolic Blood Pressure (mmHg)',
      dataType: 'INTEGER',
      sourceQuoteId: 'QUOTE-PROTO-P32'
    }
  ],
  matrix: [
    {
      visitOid: 'V_C1D1',
      formOid: 'FRM_VS',
      isConditional: true,
      conditionNote: 'Pre-dose within 30 min',
      sourceQuoteId: 'QUOTE-SOA-R2C3'
    }
  ]
}

test('Generic CSV Draft Spec ships mandatory draft banner, sourceQuoteId anchors, and UTF-8 BOM', () => {
  const pkg = exportGenericCsvDraftSpec(sampleSpec)
  assert.equal(pkg.readiness, 'DRAFT_SPECIFICATION_READY')
  assert.equal(pkg.files.length, 4)
  assert.equal(pkg.productionClaimBlocked, true)
  for (const f of pkg.files) {
    assert.ok(f.content.startsWith('\uFEFF'))
    assert.ok(f.content.includes(MANDATORY_EDC_DRAFT_BANNER))
    assert.ok(f.content.includes('QUOTE-'))
  }
})

test('Vendor plugin slots lock to EXPERIMENTAL_UNVERIFIED_TARGET without sandbox receipt and block legacy Veeva standard ODM', () => {
  const legacyBlocked = exportVendorPluginDraft({
    vendor: 'VEEVA_LEGACY_STANDARD_ODM',
    spec: sampleSpec
  })
  assert.equal(legacyBlocked.readiness, 'STRUCTURAL_INVALID')
  assert.ok(legacyBlocked.issues[0].includes('19R3'))

  const unverifiedRave = exportVendorPluginDraft({
    vendor: 'MEDIDATA_RAVE_ALS',
    spec: sampleSpec,
    smeReviewed: true,
    claimProductionReady: true
  })
  assert.equal(unverifiedRave.highestPassedTier, 'TIER2_SME_SEMANTIC')
  assert.equal(unverifiedRave.readiness, 'EXPERIMENTAL_UNVERIFIED_TARGET')
  assert.equal(unverifiedRave.productionClaimBlocked, true)

  const verifiedVeeva = exportVendorPluginDraft({
    vendor: 'VEEVA_VAULT_EXTENDED_ODM',
    spec: sampleSpec,
    smeReviewed: true,
    sandboxReceipt: {
      targetVendor: 'VEEVA_VAULT_CDMS',
      targetVersion: '25R3',
      partnerGrantId: 'VEEVA-PARTNER-991',
      importJobSha256: 'b'.repeat(64)
    },
    claimProductionReady: true
  })
  assert.equal(verifiedVeeva.highestPassedTier, 'TIER2_SME_SEMANTIC')
  assert.equal(verifiedVeeva.readiness, 'EXPERIMENTAL_UNVERIFIED_TARGET')
  assert.equal(verifiedVeeva.productionClaimBlocked, true)
  assert.ok(verifiedVeeva.issues.some((issue) => issue.includes('unverified')))
})

test('Wrong-vendor and self-attested matching receipts cannot unlock production import claims', () => {
  const draft = exportVendorPluginDraft({ vendor: 'MEDIDATA_RAVE_ALS', spec: sampleSpec })
  const mismatched = exportVendorPluginDraft({
    vendor: 'MEDIDATA_RAVE_ALS',
    spec: sampleSpec,
    smeReviewed: true,
    claimProductionReady: true,
    targetVersion: '2026.1',
    sandboxReceipt: {
      targetVendor: 'VEEVA_VAULT_CDMS',
      targetVersion: 'wrong-product',
      partnerGrantId: 'abcdef',
      importJobSha256: 'a'.repeat(64),
      studyOid: 'other-study',
      exportSha256: 'a'.repeat(64)
    }
  })
  assert.equal(mismatched.productionClaimBlocked, true)
  assert.equal(mismatched.readiness, 'EXPERIMENTAL_UNVERIFIED_TARGET')
  for (const mismatch of ['vendor', 'version', 'study', 'digest']) {
    assert.ok(
      mismatched.issues.some((issue) => issue.includes(mismatch)),
      mismatch
    )
  }
  const selfAttested = exportVendorPluginDraft({
    vendor: 'MEDIDATA_RAVE_ALS',
    spec: sampleSpec,
    smeReviewed: true,
    claimProductionReady: true,
    targetVersion: '2026.1',
    sandboxReceipt: {
      targetVendor: 'MEDIDATA_RAVE',
      targetVersion: '2026.1',
      partnerGrantId: 'abcdef',
      importJobSha256: 'a'.repeat(64),
      studyOid: sampleSpec.studyOid,
      exportSha256: draft.files[0].sha256
    }
  })
  assert.equal(selfAttested.highestPassedTier, 'TIER2_SME_SEMANTIC')
  assert.equal(selfAttested.productionClaimBlocked, true)
  assert.ok(selfAttested.issues.some((issue) => issue.includes('no trusted sandbox')))
})

test('Draft exports preserve unknown dates and windows; invalid numeric values and empty specifications are rejected', () => {
  const unknown = exportGenericCsvDraftSpec({
    ...sampleSpec,
    visits: [
      {
        visitOid: 'V_C1D1',
        visitLabel: 'Screening',
        sourceQuoteId: 'Q1',
        timepointText: 'Screening'
      }
    ]
  })
  assert.equal(unknown.readiness, 'DRAFT_SPECIFICATION_READY')
  assert.match(unknown.files[0].content, /Screening,,,,,Q1,Screening,/)
  const invalid = exportGenericCsvDraftSpec({
    ...sampleSpec,
    visits: [{ ...sampleSpec.visits[0], nominalDay: NaN, windowMinusDays: -1 }]
  })
  assert.equal(invalid.readiness, 'STRUCTURAL_INVALID')
  assert.equal(invalid.files.length, 0)
  assert.equal(
    exportGenericCsvDraftSpec({ studyOid: 'S1', visits: [], forms: [], fields: [], matrix: [] })
      .readiness,
    'STRUCTURAL_INVALID'
  )
})

test('Vendor XML escapes identifiers and hashes the exact exported bytes', () => {
  const pkg = exportVendorPluginDraft({
    vendor: 'VEEVA_VAULT_EXTENDED_ODM',
    spec: { ...sampleSpec, studyOid: 'A"<&B' }
  })
  assert.ok(pkg.files[0].content.includes('A&quot;&lt;&amp;B'))
  assert.equal(pkg.files[0].sha256, createHash('sha256').update(pkg.files[0].content).digest('hex'))
})
