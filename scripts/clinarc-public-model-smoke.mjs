import assert from 'node:assert/strict'
import { suggestPublicSummary } from '../src/main/clinarc/sponsor/public-summary.ts'

// Frozen public ClinicalTrials.gov v2 metadata retrieved on 2026-12-05.
// The test only uses these constants, including synthetic reviewer-only markers.
const included = [
  {
    id: 'NCT06657066',
    title: 'EFFECTIVENESS of PROBIOTICS in ADULTS with MODERATE to SEVERE PERSISTENT ASTHMA',
    phase: 'PHASE2, PHASE3',
    sponsor: 'King Edward Medical University',
    date: '2024-10-24',
    primaryEndpoints: ['Frequencies of exacerbation'],
    decision: 'include',
    rationale: 'SYNTHETIC_REVIEWER_ONLY_MARKER'
  },
  {
    id: 'NCT00322283',
    title: 'Study of Oglemilast for the Prevention of Asthma.',
    phase: 'PHASE2',
    sponsor: 'Forest Laboratories',
    date: '2012-04-10',
    primaryEndpoints: [
      'To determine the efficacy of oglemilast as compared to placebo in preventing exercise-induced asthma following 15 days of treatment.'
    ],
    decision: 'include',
    rationale: 'SYNTHETIC_REVIEWER_ONLY_MARKER'
  }
]
const excluded = {
  id: 'NCT01012739',
  title: 'SYNTHETIC_EXCLUDED_MARKER',
  phase: '',
  sponsor: '',
  date: '',
  primaryEndpoints: [],
  decision: 'exclude',
  rationale: 'SYNTHETIC_REVIEWER_ONLY_MARKER'
}
const modelName = 'qwen2.5:0.5b'
const expectedModelDigest = 'a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67'
const localOrigin = 'http://127.0.0.1:11434'
async function localJson(path, init = {}) {
  const response = await fetch(localOrigin + path, {
    signal: AbortSignal.timeout(120_000),
    redirect: 'error',
    ...init
  })
  assert.ok(response.ok, path + ' returned HTTP ' + response.status)
  return response.json()
}

const { models } = await localJson('/api/tags')
const model = models.find((item) => item.name === modelName)
assert.equal(
  model?.digest,
  expectedModelDigest,
  'Install the pinned public model before running the smoke.'
)
const version = await localJson('/api/version')
assert.equal(version.version, '0.40.21', 'Use the pinned Ollama runtime for this smoke.')
// Load weights before measuring the production selector's own 20-second budget.
await localJson('/api/generate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model: modelName, prompt: '', stream: false, keep_alive: '3m' })
})

const allowed = new Map(
  included.map((trial) => [
    trial.id,
    new Set([
      trial.title,
      'Phase: ' + trial.phase,
      'Lead sponsor: ' + trial.sponsor,
      'Registry update: ' + trial.date,
      ...trial.primaryEndpoints.map((endpoint) => 'Primary outcome: ' + endpoint)
    ])
  ])
)
let actualRequests = 0
let rawSelection
async function checkedFetch(url, options) {
  assert.equal(url, localOrigin + '/api/chat')
  assert.equal(options.method, 'POST')
  assert.doesNotMatch(options.body, /SYNTHETIC_|NCT01012739/)
  const body = JSON.parse(options.body)
  const facts = JSON.parse(body.messages.find((message) => message.role === 'user').content)
  assert.equal(facts.length, 10)
  for (const fact of facts)
    assert.ok(allowed.get(fact.trial)?.has(fact.text), 'Unexpected inference input')
  actualRequests++
  const response = await fetch(url, options)
  if (response.ok) rawSelection = (await response.clone().json()).message?.content
  return response
}

const trials = [...included, excluded]
const result = await suggestPublicSummary(trials, { model: modelName, fetchFn: checkedFetch })
assert.equal(actualRequests, 1)
assert.equal(
  result.mode,
  'model',
  'Expected a real selection. Model reply: ' + JSON.stringify(rawSelection)
)
assert.equal(result.model, modelName)
const lines = result.summary.split('\n')
assert.ok(lines.length >= 1 && lines.length <= 8)
assert.equal(new Set(lines).size, lines.length)
const cited = new Set()
for (const line of lines) {
  const match = /^(.*) \[(NCT\d{8})\]$/.exec(line)
  assert.ok(match && allowed.get(match[2])?.has(match[1]), 'Ungrounded output line: ' + line)
  cited.add(match[2])
}
assert.deepEqual(result.citations, [...cited])
const fallback = await suggestPublicSummary(trials, { model: '' })
assert.equal(fallback.mode, 'deterministic')
assert.deepEqual(
  fallback.citations,
  included.map((trial) => trial.id)
)
console.log(
  JSON.stringify(
    {
      testedAt: new Date().toISOString(),
      ollamaVersion: version.version,
      model: model.name,
      modelDigest: model.digest,
      promptVersion: result.promptVersion,
      mode: result.mode,
      selectedFactCount: lines.length,
      citations: result.citations,
      elapsedMs: result.elapsedMs,
      excludedAndReviewerMetadataWithheld: true,
      deterministicFallback: fallback.mode,
      publicSourceUrls: included.map((trial) => 'https://clinicaltrials.gov/study/' + trial.id)
    },
    null,
    2
  )
)
