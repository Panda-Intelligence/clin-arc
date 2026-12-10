import test from 'node:test'
import assert from 'node:assert/strict'
import { pickDocuments } from './sample-report.mjs'

test('The main consent form is chosen over a posted addendum', () => {
  const docs = [
    { label: 'Study Protocol', filename: 'Prot_000.pdf', hasProtocol: true, size: 3_768_433 },
    {
      label: 'Informed Consent Form: INFORMED CONSENT FORM ADDENDUM',
      filename: 'ICF_002.pdf',
      hasIcf: true,
      size: 233_431
    },
    {
      label: 'Informed Consent Form: MASTER INFORMED CONSENT FORM',
      filename: 'ICF_003.pdf',
      hasIcf: true,
      size: 1_793_631
    }
  ]
  const { protocol, icf } = pickDocuments(docs)
  assert.equal(protocol.filename, 'Prot_000.pdf')
  assert.equal(icf.filename, 'ICF_003.pdf')
  assert.equal(pickDocuments([docs[0], docs[1]]).icf.filename, 'ICF_002.pdf')
})
