import { z } from 'zod'
import { importRegistryFile } from '../../../shared/clinarc/sponsor-design.ts'
import {
  registrySearchRequest,
  type RegistrySearchResult
} from '../../../shared/clinarc/registry-search.ts'

const api = 'https://clinicaltrials.gov/api/v2'
const recordLimit = 10
const sizeLimit = 1024 * 1024
// Limit processing to the structured fields that can enter the comparator worksheet.
const projection = [
  'NCTId',
  'BriefTitle',
  'LeadSponsorName',
  'Phase',
  'LastUpdatePostDate',
  'PrimaryOutcomeMeasure'
].join('|')
const version = z.object({
  dataTimestamp: z
    .string()
    .min(10)
    .max(48)
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/)
})
const page = z.object({
  studies: z.array(z.unknown()).max(recordLimit),
  nextPageToken: z.string().min(1).max(2000).optional(),
  totalCount: z.number().int().nonnegative().optional()
})
const cursorSchema = z
  .object({ filter: z.string(), version: z.string(), token: z.string().min(1).max(2000) })
  .strict()

async function readPublicJson(
  url: URL,
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<unknown> {
  const response = await fetcher(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal
  })
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.toLowerCase().includes('application/json')
  ) {
    await response.body?.cancel()
    throw new Error('REGISTRY_UNAVAILABLE')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > sizeLimit) {
        await reader.cancel()
        throw new Error('REGISTRY_RESPONSE_LIMIT')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
}

/** Called only by the explicit public search action. No project, paths, credentials or source documents are accepted. */
export async function searchRegistry(
  input: unknown,
  fetcher: typeof fetch = fetch,
  now: () => Date = () => new Date()
): Promise<RegistrySearchResult> {
  const { condition, phase, status, pageToken } = registrySearchRequest.parse(input)
  const filter = JSON.stringify([condition, phase ?? null, status ?? null])
  const cursor = pageToken
    ? cursorSchema.parse(JSON.parse(Buffer.from(pageToken, 'base64url').toString('utf8')))
    : null
  if (cursor && cursor.filter !== filter) throw new Error('REGISTRY_SEARCH_CHANGED')
  const signal = AbortSignal.timeout(15000)
  const versionUrl = new URL(api + '/version')
  const stamp = version.parse(await readPublicJson(versionUrl, fetcher, signal)).dataTimestamp
  if (cursor && stamp !== cursor.version) throw new Error('REGISTRY_DATA_CHANGED')
  const url = new URL(api + '/studies')
  url.searchParams.set('query.cond', condition)
  if (phase) url.searchParams.set('filter.advanced', 'AREA[Phase]' + phase)
  if (status) url.searchParams.set('filter.overallStatus', status)
  if (cursor) url.searchParams.set('pageToken', cursor.token)
  url.searchParams.set('fields', projection)
  url.searchParams.set('countTotal', 'true')
  url.searchParams.set('pageSize', String(recordLimit))
  const result = page.parse(await readPublicJson(url, fetcher, signal))
  const after = version.parse(await readPublicJson(versionUrl, fetcher, signal))
  if (after.dataTimestamp !== stamp) throw new Error('REGISTRY_DATA_CHANGED')
  if (cursor && result.nextPageToken === cursor.token) throw new Error('REGISTRY_INVALID_PAGE')
  const retrievedAt = now().toISOString()
  const trials = (result.studies.length ? importRegistryFile({ studies: result.studies }) : []).map(
    (trial) => ({
      ...trial,
      registryProvenance: { retrievedAt, sourceDataTimestamp: stamp, condition, phase, status }
    })
  )
  const nextPageToken = result.nextPageToken
    ? Buffer.from(JSON.stringify({ filter, version: stamp, token: result.nextPageToken })).toString(
        'base64url'
      )
    : null
  return {
    trials,
    nextPageToken,
    totalCount: result.totalCount ?? null,
    retrievedAt,
    sourceDataTimestamp: stamp
  }
}
