import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { blankStudy, type CrfField } from '../../../shared/clinarc/sponsor-design.ts'
import {
  decodeFieldDictionary,
  encodeFieldDictionary
} from '../../../shared/clinarc/sponsor-field-csv.ts'
import { compareStudyDesigns } from '../../../shared/clinarc/sponsor-revision-diff.ts'

function field(): CrfField {
  return {
    id: randomUUID(),
    question: '=days, "last month"\nquestion',
    form: 'Outcomes',
    visit: 'Day 7',
    type: 'CODELIST',
    unit: 'days',
    values: '0,1',
    required: true,
    condition: 'When eligible',
    basis: "'=literal",
    endpoint: 'Change',
    validation: '0 to 1',
    repeating: true,
    repeatingForm: true
  }
}
test('CRF dictionary round-trips quotes, newlines, formula prefixes, repeated forms and stored design rules', () => {
  const source = field(),
    csv = encodeFieldDictionary([source])
  assert.match(csv, /"'=days, ""last month""/)
  assert.deepEqual(decodeFieldDictionary(csv), [source])
  const legacy =
    '"Field ID","Form","Visit","Question","Type","Unit","Codes","Required","Condition","Design basis"\r\n"' +
    source.id +
    '","Form","Week 1","Count","INTEGER","","","false","","Source"\r\n'
  // Use a single-line field so the 13-column compatibility fixture can be constructed without a CSV parser.
  const plain = { ...source, question: 'Count' }
  const previousSchema = encodeFieldDictionary([plain])
    .trimEnd()
    .split('\r\n')
    .map((row) => row.slice(0, row.lastIndexOf(',')))
    .join('\r\n')
  const legacy13 = decodeFieldDictionary(previousSchema)
  assert.equal(legacy13[0].repeating, true)
  assert.equal(legacy13[0].repeatingForm, false)
  const [earlier] = decodeFieldDictionary(legacy)
  assert.equal(earlier.repeatingForm, false)
  assert.equal(earlier.endpoint, '')
  assert.equal(earlier.required, false)
  assert.throws(() => decodeFieldDictionary(csv.replace('"true"', '"maybe"')))
  assert.throws(() => decodeFieldDictionary(csv + csv))
})
test('revision comparison finds amended endpoint and visits, modified, added and removed fields', () => {
  const original = blankStudy(randomUUID())
  original.primaryEndpoint = 'Prior'
  original.visits = 'Day 7'
  const removed = field(),
    changed = field(),
    added = field()
  original.fields = [removed, changed]
  const next = {
    ...original,
    primaryEndpoint: 'Updated',
    visits: 'Day 14',
    fields: [{ ...changed, visit: 'Day 14' }, added]
  }
  const diff = compareStudyDesigns(original, next)
  assert.deepEqual(
    diff.changes.map((c) => c.key),
    ['primaryEndpoint', 'visits', 'field', 'field', 'field']
  )
  assert.equal(diff.changes.find((c) => c.id === removed.id)?.after, '')
  assert.equal(diff.changes.find((c) => c.id === added.id)?.before, '')
  assert.equal(diff.fieldsToReview.length, 2)
  assert.throws(() => compareStudyDesigns(original, blankStudy(randomUUID())))
})
