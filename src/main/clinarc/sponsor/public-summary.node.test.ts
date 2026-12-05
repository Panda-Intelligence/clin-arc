import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestPublicSummary } from './public-summary.ts'
import type { TrialEvidence } from '../../../shared/clinarc/sponsor-design.ts'

const trial: TrialEvidence = {
  id: 'NCT00000001',
  title: 'Public title',
  sponsor: 'Sponsor',
  phase: 'PHASE2',
  date: '2026-01-01',
  primaryEndpoints: ['Recorded outcome'],
  decision: 'include',
  rationale: 'Private sponsor note'
}

test('controlled model selections resolve to exact recorded facts and source IDs', async () => {
  const result = await suggestPublicSummary(
    [trial, { ...trial, id: 'NCT00000002', title: 'Excluded trial', decision: 'exclude' }],
    {
      model: 'test-model',
      fetchFn: async (url, init) => {
        assert.equal(String(url), 'http://127.0.0.1:11434/api/chat')
        assert.equal(init?.redirect, 'error')
        const sent = JSON.parse(String(init?.body))
        const facts = JSON.parse(sent.messages[1].content) as { index: number }[]
        assert.deepEqual(
          facts.map((fact) => fact.index),
          [0, 1, 2, 3, 4]
        )
        assert.deepEqual(sent.format.properties.selected, {
          type: 'array',
          minItems: 1,
          maxItems: facts.length,
          uniqueItems: true,
          items: { type: 'integer', enum: [0, 1, 2, 3, 4] }
        })
        assert.doesNotMatch(
          sent.messages[1].content,
          /Private sponsor note|Excluded trial|rationale/
        )
        return Response.json({
          done: true,
          model: 'test-model',
          message: { content: '{"selected":[4,0]}' }
        })
      }
    }
  )
  assert.equal(result.mode, 'model')
  assert.equal(
    result.summary,
    'Primary outcome: Recorded outcome [NCT00000001]\nPublic title [NCT00000001]'
  )
  assert.deepEqual(result.citations, [trial.id])
})

test('unconfigured, unavailable or ungrounded model falls back without emitting model prose', async () => {
  assert.equal(
    (
      await suggestPublicSummary([trial], {
        model: '',
        fetchFn: () => {
          throw Error('Unexpected call')
        }
      })
    ).mode,
    'deterministic'
  )
  for (const content of [
    '{"selected":[999]}',
    '{"selected":[]}',
    '{"selected":[0,0]}',
    '{"selected":[0],"text":"invented"}'
  ]) {
    const r = await suggestPublicSummary([trial], {
      model: 'test-model',
      fetchFn: async () => Response.json({ done: true, message: { content } })
    })
    assert.equal(r.mode, 'deterministic')
    assert.doesNotMatch(r.summary, /invented|Private sponsor note/)
  }
  assert.deepEqual((await suggestPublicSummary([], { model: 'test-model' })).citations, [])
  assert.equal(
    (
      await suggestPublicSummary([trial], {
        model: 'test-model',
        fetchFn: async () => {
          throw Error('offline')
        }
      })
    ).mode,
    'deterministic'
  )
})
