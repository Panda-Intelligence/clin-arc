import test from 'node:test'
import assert from 'node:assert/strict'
import { searchRegistry } from './registry-search.ts'

const stamp = '2026-10-23T10:00:05'
const later = '2026-10-24T10:00:05'
const record = {
  protocolSection: {
    identificationModule: { nctId: 'NCT00000001', briefTitle: 'Trial A' },
    sponsorCollaboratorsModule: { leadSponsor: { name: 'Sponsor A' } },
    designModule: { phases: ['PHASE2'] },
    outcomesModule: { primaryOutcomes: [{ measure: 'Reported measure' }] },
    statusModule: { lastUpdatePostDateStruct: { date: '2026-09-30' } },
    contactsLocationsModule: { centralContacts: [{ email: 'private@example.com' }] }
  }
}
function mock(sequence: unknown[]): { seen: URL[]; fetch: typeof fetch } {
  const seen: URL[] = []
  return {
    seen,
    fetch: async (input, init): Promise<Response> => {
      const url = new URL(String(input))
      seen.push(url)
      assert.equal(url.origin, 'https://clinicaltrials.gov')
      assert.equal(init?.method, 'GET')
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.credentials, 'omit')
      assert.equal(init?.body, undefined)
      assert.ok(sequence.length)
      const next = sequence.shift()
      return next instanceof Response ? next : Response.json(next)
    }
  }
}
const data = { dataTimestamp: stamp }
test('Live comparator search uses public filters, dates, source fields and stable scoped pagination', async () => {
  const query = { condition: 'asthma', phase: 'PHASE2', status: 'RECRUITING' }
  const first = mock([
    data,
    { studies: [record, record], nextPageToken: 'opaque-token', totalCount: 52 },
    data
  ])
  const result = await searchRegistry(query, first.fetch, () => new Date('2026-10-23T21:12:10Z'))
  assert.equal(result.trials.length, 1)
  assert.equal(result.totalCount, 52)
  assert.equal(result.trials[0].registryProvenance?.condition, 'asthma')
  assert.equal(result.trials[0].registryProvenance?.sourceDataTimestamp, stamp)
  assert.equal(result.trials[0].registryProvenance?.retrievedAt, '2026-10-23T21:12:10.000Z')
  assert.equal(result.trials[0].date, '2026-09-30')
  assert.ok(!JSON.stringify(result).includes('private@example.com'))
  assert.deepEqual(
    first.seen.map((u) => u.pathname),
    ['/api/v2/version', '/api/v2/studies', '/api/v2/version']
  )
  const params = first.seen[1].searchParams
  assert.equal(params.get('query.cond'), 'asthma')
  assert.equal(params.get('filter.advanced'), 'AREA[Phase]PHASE2')
  assert.equal(params.get('filter.overallStatus'), 'RECRUITING')
  assert.ok(params.get('fields')?.includes('LastUpdatePostDate'))
  const next = mock([data, { studies: [] }, data])
  const last = await searchRegistry({ ...query, pageToken: result.nextPageToken }, next.fetch)
  assert.equal(next.seen[1].searchParams.get('pageToken'), 'opaque-token')
  assert.deepEqual(last.trials, [])
  assert.equal(last.nextPageToken, null)
  const noNetwork = mock([])
  await assert.rejects(
    searchRegistry(
      { ...query, condition: 'another', pageToken: result.nextPageToken },
      noNetwork.fetch
    ),
    /SEARCH_CHANGED/
  )
  await assert.rejects(
    searchRegistry({ ...query, projectText: 'private content' }, noNetwork.fetch)
  )
  assert.equal(noNetwork.seen.length, 0)
  const changed = mock([{ dataTimestamp: later }])
  await assert.rejects(
    searchRegistry({ ...query, pageToken: result.nextPageToken }, changed.fetch),
    /DATA_CHANGED/
  )
  assert.equal(changed.seen.length, 1)
})
test('Rejects an unverified or inconsistent registry response and never silently reports no results', async () => {
  for (const sequence of [
    [data, { studies: [record] }, { dataTimestamp: later }],
    [
      data,
      {
        studies: [
          record,
          {
            protocolSection: { identificationModule: { nctId: 'not-an-id', briefTitle: 'broken' } }
          }
        ]
      },
      data
    ],
    [
      data,
      {
        studies: [
          record,
          {
            protocolSection: {
              ...record.protocolSection,
              identificationModule: { nctId: 'NCT00000001', briefTitle: 'conflict' }
            }
          }
        ]
      },
      data
    ],
    [{ dataTimestamp: 'not a timestamp' }],
    [new Response('no', { status: 429 })],
    [new Response('<html/>', { headers: { 'Content-Type': 'text/html' } })],
    [new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'Content-Type': 'application/json' } })]
  ]) {
    await assert.rejects(searchRegistry({ condition: 'asthma' }, mock(sequence).fetch))
  }
})
