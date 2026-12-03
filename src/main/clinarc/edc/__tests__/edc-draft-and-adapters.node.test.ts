import test from 'node:test'
import assert from 'node:assert/strict'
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
    { formOid: 'FRM_VS', formName: 'Vital Signs', repeating: false, sourceQuoteId: 'QUOTE-SOA-R1C1' }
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
  assert.equal(verifiedVeeva.highestPassedTier, 'TIER3_AUTHORIZED_SANDBOX_ROUNDTRIP')
  assert.equal(verifiedVeeva.readiness, 'SANDBOX_ROUNDTRIP_VERIFIED')
  assert.equal(verifiedVeeva.productionClaimBlocked, false)
})
