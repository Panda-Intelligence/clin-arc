import test from 'node:test'
import assert from 'node:assert/strict'
import {
  catalogCandidate,
  findInstruments,
  importEcoaCatalog,
  ownerReferences,
  type EcoaCatalogEntry
} from '../../../shared/clinarc/ecoa-catalog.ts'

const metadata: EcoaCatalogEntry = {
  id: 'SRI',
  version: '2',
  name: 'Sponsor reference',
  concept: 'Physical function',
  population: 'Adults',
  languages: ['en-US', 'fr'],
  recall: 'Reported as weekly',
  burden: 'Estimated five minutes',
  sourceUrl: 'https://example.org/instrument',
  permissionUrl: 'https://example.org/rights',
  reportedPermission: 'study-use-reported',
  rightsReference: 'Sponsor-supplied record A'
}
function payload(entries: unknown[]): unknown {
  return { schemaVersion: 1, use: 'authorized-instrument-metadata', entries }
}
test('Catalog filters intersect known metadata. Unknown language or rights cannot satisfy a positive filter', () => {
  const imported = importEcoaCatalog([], payload([metadata, metadata]))
  const criteria = {
    term: 'function',
    population: 'adult',
    language: 'en',
    permission: 'study-use-reported'
  } as const
  assert.equal(imported.length, 1)
  assert.deepEqual(findInstruments(imported, criteria), [metadata])
  assert.deepEqual(findInstruments(imported, { ...criteria, language: 'en-GB' }), [])
  assert.ok(
    findInstruments([], { term: '', population: '', language: '', permission: '' }).length >= 2
  )
  assert.deepEqual(
    findInstruments([], {
      term: '',
      population: '',
      language: 'en',
      permission: 'study-use-reported'
    }),
    []
  )
  const item = catalogCandidate(metadata, 'candidate', 'For reviewer confirmation')
  assert.equal(item.permission, 'unverified')
  assert.equal(item.source, metadata.sourceUrl)
  assert.equal(
    catalogCandidate(metadata, 'excluded', 'Population mismatch').rationale,
    'Population mismatch'
  )
  assert.throws(() => catalogCandidate(metadata, 'excluded', ' '), /EXCLUSION_REASON/)
})
test('Imports only declared and provenanced metadata, retains original versions and rejects question/scoring payloads', () => {
  const imported = importEcoaCatalog([], payload([metadata]))
  assert.deepEqual(importEcoaCatalog(imported, payload([metadata])), imported)
  assert.throws(() => importEcoaCatalog(imported, payload([{ ...metadata, language: 'fr' }])))
  assert.throws(
    () => importEcoaCatalog(imported, payload([{ ...metadata, concept: 'Changed' }])),
    /VERSION_CONFLICT/
  )
  assert.equal(
    importEcoaCatalog(imported, payload([{ ...metadata, version: '3', concept: 'Changed' }]))
      .length,
    2
  )
  for (const bad of [
    { ...metadata, items: ['Question text'] },
    { ...metadata, scoring: { algorithm: 'formula' } },
    { ...metadata, sourceUrl: 'file:///home/study/document' },
    { ...metadata, permissionUrl: 'https://user:pass@example.org' },
    { ...metadata, rightsReference: '' },
    { ...metadata, concept: 'Multiple\nparagraphs' }
  ]) {
    assert.throws(() => importEcoaCatalog([], payload([bad])))
  }
  assert.throws(() => importEcoaCatalog([], payload([ownerReferences[0]])), /RESERVED_REFERENCE/)
  assert.throws(() => importEcoaCatalog([], { schemaVersion: 1, entries: [metadata] }))
})
