import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import {
  blankStudy,
  importRegistryFile,
  mergeRegistryFile,
  isApprovable
} from '../../../shared/clinarc/sponsor-design.ts'
import { SponsorDesignStore } from './design-store.ts'

function fixture(): unknown {
  return {
    protocolSection: {
      identificationModule: { nctId: 'NCT00000001', briefTitle: 'Comparator' },
      outcomesModule: { primaryOutcomes: [{ measure: 'Outcome A' }] },
      statusModule: { lastUpdatePostDateStruct: { date: '2026-12-01' } }
    }
  }
}

test('ClinicalTrials.gov snapshots deduplicate and changed records require a fresh selection', () => {
  const snapshot = fixture()
  const [a] = importRegistryFile({ studies: [snapshot, snapshot] })
  assert.equal(a.id, 'NCT00000001')
  assert.deepEqual(a.primaryEndpoints, ['Outcome A'])
  const saved = [{ ...a, decision: 'include' as const, rationale: 'Population matches' }]
  assert.deepEqual(mergeRegistryFile(saved, [a]), saved)
  assert.throws(() => mergeRegistryFile(saved, [{ ...a, title: 'Changed' }]))
  assert.equal(
    mergeRegistryFile(saved, [{ ...a, title: 'Updated', date: '2026-12-02' }])[0].decision,
    'pending'
  )
  assert.throws(() => importRegistryFile({ studies: [] }))
})

test('separate encrypted revisions round-trip a reviewed field dictionary, comparisons and eCOA metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'study-design-'))
  const key = randomBytes(32)
  const vault = {
    encrypt(text: string) {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
    },
    decrypt(data: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      decipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString()
    }
  }
  try {
    const store = new SponsorDesignStore(dir, vault)
    const project = blankStudy(randomUUID())
    Object.assign(project, {
      title: 'Study A',
      objective: 'Observe',
      population: 'Adults',
      primaryEndpoint: 'A',
      visits: 'Baseline',
      designBasis: 'Sponsor decision'
    })
    project.trials = importRegistryFile(fixture())
    project.fields = [
      {
        id: randomUUID(),
        form: 'Outcomes',
        endpoint: 'Outcome A',
        visit: 'Baseline',
        question: '=formula, "quoted"',
        type: 'CODELIST',
        unit: '',
        values: '0,1',
        required: true,
        condition: '',
        basis: 'Medical writer decision'
      }
    ]
    project.instruments = [
      {
        id: randomUUID(),
        name: 'Instrument A',
        concept: 'Pain',
        population: 'Adults',
        language: 'EN',
        recall: '1 week',
        burden: '5 min',
        source: 'Sponsor permission log',
        permission: 'unverified',
        decision: 'selected',
        rationale: 'Concept match'
      }
    ]
    const one = store.save({ project, expectedRevision: 0, approvedBy: '' })
    assert.equal(one.revision, 1)
    assert.equal(isApprovable(project), false)
    assert.throws(
      () => store.save({ project, expectedRevision: 1, approvedBy: 'Reviewer' }),
      /INCOMPLETE/
    )
    assert.throws(
      () => store.export({ id: project.id, revision: 1, format: 'markdown' }),
      /APPROVAL/
    )
    project.trials[0].decision = 'include'
    project.trials[0].rationale = 'Matched'
    project.instruments[0].permission = 'metadata'
    const approved = store.save({ project, expectedRevision: 1, approvedBy: 'Reviewer' })
    const reopened = new SponsorDesignStore(dir, vault)
    assert.deepEqual(reopened.read({ id: project.id, revision: 2 }), approved)
    assert.equal(reopened.list().length, 2)
    assert.equal(
      reopened.read({ id: project.id, revision: 1 }).project.trials[0].decision,
      'pending'
    )
    assert.throws(() => reopened.save({ project, expectedRevision: 1, approvedBy: '' }), /STALE/)
    assert.throws(() => reopened.read({ id: '../elsewhere', revision: 1 }))
    assert.equal(readFileSync(join(dir, project.id, '2.sealed')).includes('Study A'), false)
    const report = reopened.export({ id: project.id, revision: 2, format: 'markdown' }).text
    for (const fact of ['NCT00000001', 'Outcome A', 'Instrument A', 'Reviewer', 'Baseline'])
      assert.ok(report.includes(fact), fact)
    const csv = reopened.export({ id: project.id, revision: 2, format: 'csv' }).text
    assert.match(csv, /"'=formula, ""quoted"""/)
    assert.match(csv, /"CODELIST","","0,1","true"/)
    writeFileSync(join(dir, project.id, '2.sealed'), 'damaged')
    const history = reopened.list()
    assert.equal(history.find((item) => item.revision === 2)?.unreadable, true)
    assert.equal(history.find((item) => item.revision === 1)?.title, 'Study A')
    assert.equal(reopened.read({ id: project.id, revision: 1 }).project.title, 'Study A')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
