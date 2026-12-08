#!/usr/bin/env node
// Builds a ranked prospect list of small industry sponsors running Phase 1–2 trials in the
// UK / EU / EEA / Switzerland, from the public ClinicalTrials.gov API.
//
//   node scripts/prospecting/ctgov-prospects.mjs --since 2025-12-01 --out prospects.csv
//
// Options:
//   --since YYYY-MM-DD   first-posted cut-off (default: 12 months ago)
//   --out PATH           CSV output (default: clinarc-prospects.csv)
//   --max-pages N        safety cap on API pages of 1000 studies (default: 20)
//   --no-totals          skip the per-sponsor total-trial lookups (faster, coarser ranking)
import { writeFileSync } from 'node:fs'
import { rankSponsors, summarizeStudy, toCsv } from './prospects-core.mjs'

const API = 'https://clinicaltrials.gov/api/v2/studies'
const HEADERS = { 'user-agent': 'clinarc-prospecting/0.1', accept: 'application/json' }
const FIELDS = [
  'NCTId',
  'BriefTitle',
  'LeadSponsorName',
  'Phase',
  'OverallStatus',
  'StudyFirstPostDate',
  'Condition',
  'LocationCountry',
  'LargeDocHasProtocol',
  'LargeDocHasICF'
].join(',')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(params) {
  const url = `${API}?${new URLSearchParams(params)}`
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, { headers: HEADERS })
    if (res.ok) return res.json()
    if (res.status !== 429 && res.status < 500) throw new Error(`CT.gov ${res.status} for ${url}`)
    await sleep(1000 * attempt)
  }
  throw new Error(`CT.gov unavailable for ${url}`)
}

async function main() {
  const defaultSince = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)
  const since = arg('since', defaultSince)
  const out = arg('out', 'clinarc-prospects.csv')
  const maxPages = Number(arg('max-pages', '20'))
  const withTotals = !process.argv.includes('--no-totals')

  const term = `AREA[Phase](PHASE1 OR PHASE2) AND AREA[LeadSponsorClass]INDUSTRY AND AREA[StudyType]INTERVENTIONAL AND AREA[StudyFirstPostDate]RANGE[${since},MAX]`
  const studies = []
  let pageToken
  for (let page = 0; page < maxPages; page++) {
    const data = await getJson({
      'query.term': term,
      fields: FIELDS,
      pageSize: '1000',
      ...(pageToken ? { pageToken } : {})
    })
    studies.push(...(data.studies ?? []).map(summarizeStudy))
    pageToken = data.nextPageToken
    process.stderr.write(`fetched ${studies.length} studies\n`)
    if (!pageToken) break
    await sleep(300)
  }

  // Past and present industry trials that posted both a protocol and an ICF.
  const documentedTrials = new Map()
  let docToken
  for (let page = 0; page < maxPages; page++) {
    const data = await getJson({
      'query.term':
        'AREA[LargeDocHasProtocol]true AND AREA[LargeDocHasICF]true AND AREA[LeadSponsorClass]INDUSTRY',
      fields: FIELDS,
      pageSize: '1000',
      ...(docToken ? { pageToken: docToken } : {})
    })
    for (const s of (data.studies ?? []).map(summarizeStudy)) {
      const list = documentedTrials.get(s.sponsor) ?? []
      list.push(s.nctId)
      documentedTrials.set(s.sponsor, list)
    }
    docToken = data.nextPageToken
    if (!docToken) break
    await sleep(300)
  }
  process.stderr.write(`${documentedTrials.size} sponsors have a public protocol + ICF\n`)

  let rows = rankSponsors(studies, { documentedTrials })
  if (withTotals) {
    const totals = new Map()
    for (const [i, row] of rows.entries()) {
      const data = await getJson({
        'query.lead': row.sponsor,
        countTotal: 'true',
        pageSize: '1',
        fields: 'NCTId'
      })
      totals.set(row.sponsor, data.totalCount ?? 0)
      if (i % 25 === 0) process.stderr.write(`sponsor totals ${i}/${rows.length}\n`)
      await sleep(250)
    }
    rows = rankSponsors(studies, { sponsorTotals: totals, documentedTrials })
  }

  writeFileSync(out, toCsv(rows))
  const ready = rows.filter((r) => r.conciergeReady).length
  console.log(
    `${rows.length} sponsors (${ready} with a public protocol and ICF for a free check) -> ${out}`
  )
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
