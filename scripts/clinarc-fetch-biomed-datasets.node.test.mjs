import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertTrackClearedForTraining,
  assignBiomedAntiLeakageSplit,
  loadLicenseLedger
} from './clinarc-fetch-biomed-datasets.mjs'
import { compileBiomedicalInvariants, parseOboTermNames } from './build-biomedical-invariants.mjs'

describe('Phase 2: License-gated biomedical dataset fetcher & ontology compiler', () => {
  it('verifies all cleared tracks m1/m2/m3 pass real license-ledger.json and blocks non-PERMITTED entries', () => {
    const ledger = loadLicenseLedger()
    assert.ok(assertTrackClearedForTraining('m1', ledger).length === 2)
    assert.ok(assertTrackClearedForTraining('m2', ledger).length === 1)
    assert.ok(assertTrackClearedForTraining('m3', ledger).length === 1)

    const restrictedLedger = {
      entries: [
        {
          source: 'TrialPanorama Clinical Trial Dataset & Database (Apache-2.0)',
          canTrain: 'PENDING_COUNSEL_REVIEW'
        }
      ]
    }
    assert.throws(
      () => assertTrackClearedForTraining('m2', restrictedLedger),
      /LICENSE_GATE_BLOCKED/
    )
  })

  it('enforces strict official test holdout and deterministic 4D anti-leakage split', () => {
    assert.equal(
      assignBiomedAntiLeakageSplit({ officialSplit: 'test', year: 2021, nctId: 'NCT00000001' }),
      'eval-holdout-test'
    )
    assert.equal(
      assignBiomedAntiLeakageSplit({ officialSplit: 'train', year: 2026, nctId: 'NCT07401381' }),
      'blind-test'
    )
    assert.equal(
      assignBiomedAntiLeakageSplit({ officialSplit: 'train', year: 2025, nctId: 'NCT07271667' }),
      'val'
    )
    const splitA = assignBiomedAntiLeakageSplit({
      sponsorFamily: 'Curis, Inc.',
      diseaseFamily: 'DLBCL'
    })
    const splitB = assignBiomedAntiLeakageSplit({
      sponsorFamily: 'Curis, Inc.',
      diseaseFamily: 'DLBCL'
    })
    assert.equal(splitA, splitB)
  })

  it('compiles biomedical-invariants-v1.json offline including local OBO Foundry extracts', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'clinarc-obo-test-'))
    try {
      const sampleObo = [
        'format-version: 1.2',
        '',
        '[Term]',
        'id: UBERON:0002367',
        'name: prostate gland',
        '',
        '[Term]',
        'id: UBERON:0000995',
        'name: uterus',
        '',
        '[Term]',
        'id: UBERON:0000000',
        'name: obsolete organ',
        'is_obsolete: true'
      ].join('\n')
      writeFileSync(join(tmpDir, 'uberon-basic.obo'), sampleObo, 'utf8')

      const terms = parseOboTermNames(sampleObo)
      assert.equal(terms.length, 2)

      const { payload, sha256 } = compileBiomedicalInvariants({ ontologyDir: tmpDir })
      assert.equal(payload.reproductiveInvariants.biologicalMalesCannotBePregnant, true)
      assert.ok(payload.reproductiveInvariants.maleExclusiveAnatomy.includes('prostate gland'))
      assert.ok(payload.reproductiveInvariants.femaleExclusiveAnatomy.includes('uterus'))
      assert.equal(payload.ctcaeLabGradingThresholds.platelets_per_uL.grade3.lt, 50000)
      assert.equal(sha256.length, 64)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
