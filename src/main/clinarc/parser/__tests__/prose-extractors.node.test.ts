import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractParticipantBurdenFromProse,
  extractSampleSizeAndArmsFromProse
} from '../clinical-synonyms.ts'

// Sentences below are taken from public CT.gov protocols where they produced false conflicts.

test('Planned enrollment statements still yield N, ratio and arm count', () => {
  assert.equal(
    extractSampleSizeAndArmsFromProse(
      'Planned Number of Subjects:Approximately 200 subjects will be enrolled in the study.'
    ).sampleSizeN,
    200
  )
  const r = extractSampleSizeAndArmsFromProse(
    'A total of 240 participants will be randomized in a 2:1 ratio to active or placebo.'
  )
  assert.deepEqual(r, { sampleSizeN: 240, armRatio: '2:1', armCount: 2 })
})

test('Numbers for per-group, interim, illustrative or other-study populations are ignored', () => {
  const ignored = [
    'With a sample size of 50 subjects in Groups Aand B with an ORR of 30.0%, a two-sided 95% confidence interval will extend from 17.9% to 44.6%.',
    'Below are the 95% confidence intervals for various response rates using a sample size of 50 subjects.',
    'The first analysis of data is planned when the first approximately 12 patients are randomized.',
    'In a single-dose, open-label randomized trial patients with RA were randomized 1:1:1:1 to either dose (Study 1309).',
    'In Phase 3, Cohort2, patients will be randomized in a ratio of 1:1 to receive 800mg IV or placebo.',
    'For the Phase 2 portion of the study, a total of approximately 460 patients were planned to be randomized (2:2:1).'
  ]
  for (const sentence of ignored) {
    assert.deepEqual(
      extractSampleSizeAndArmsFromProse(sentence),
      { sampleSizeN: undefined, armRatio: undefined, armCount: undefined },
      sentence
    )
  }
})

test('A completed study described without a space after the full stop is split off', () => {
  const r = extractSampleSizeAndArmsFromProse(
    'A multiple-dose study has also been conducted(PRISMA-2).Simulations were performed to guide dose selection in this open-label,2-arm, parallel-design study.Participants have one third chance to be in any of these 3 study arms.'
  )
  assert.equal(r.armCount, 3)
})

test('Per-sample blood volumes are not read as the cumulative total', () => {
  assert.equal(
    extractParticipantBurdenFromProse(
      'At each visit approximately 4 mL of blood will be drawn for PK samples.'
    ).totalBloodVolumeMl,
    undefined
  )
  assert.equal(
    extractParticipantBurdenFromProse(
      'The total blood volume collected over the study will be approximately 120 mL of blood.'
    ).totalBloodVolumeMl,
    120
  )
})
