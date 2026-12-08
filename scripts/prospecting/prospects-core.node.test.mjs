import test from 'node:test'
import assert from 'node:assert/strict'
import { rankSponsors, summarizeStudy, toCsv } from './prospects-core.mjs'

const study = (nctId, sponsor, country, extra = {}) =>
  summarizeStudy({
    protocolSection: {
      identificationModule: { nctId, briefTitle: `Study ${nctId}` },
      sponsorCollaboratorsModule: { leadSponsor: { name: sponsor } },
      designModule: { phases: ['PHASE2'] },
      statusModule: {
        overallStatus: extra.status ?? 'RECRUITING',
        studyFirstPostDateStruct: { date: '2026-06-01' }
      },
      contactsLocationsModule: { locations: [{ country }] }
    },
    ...(extra.docs
      ? {
          documentSection: {
            largeDocumentModule: { largeDocs: [{ hasProtocol: true, hasIcf: true }] }
          }
        }
      : {})
  })

test('keeps only sponsors with a study in the target region', () => {
  const rows = rankSponsors([
    study('NCT1', 'Acme Bio', 'Germany'),
    study('NCT2', 'Far Co', 'Japan')
  ])
  assert.deepEqual(
    rows.map((r) => r.sponsor),
    ['Acme Bio']
  )
})

test('ranks small sponsors with public protocol and ICF first', () => {
  const studies = [
    study('NCT1', 'Big Pharma', 'United Kingdom'),
    study('NCT2', 'Small Bio', 'Spain', { docs: true })
  ]
  const totals = new Map([
    ['Big Pharma', 400],
    ['Small Bio', 2]
  ])
  const rows = rankSponsors(studies, { sponsorTotals: totals })
  assert.equal(rows[0].sponsor, 'Small Bio')
  assert.equal(rows[0].conciergeReady, 'NCT2')
  assert.ok(rows[0].score > rows[1].score)
})

test('CSV escapes quotes and includes outreach columns', () => {
  const csv = toCsv(rankSponsors([study('NCT1', 'Quote "Bio"', 'France')]))
  assert.match(csv, /"Quote ""Bio"""/)
  assert.match(csv.split('\r\n')[0], /highestCommitmentLevel/)
})
