import { z } from 'zod'
import { ecoaCatalogEntry, ownerReferences } from './ecoa-catalog.ts'

export const studyReference = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('instrument'),
      entry: ecoaCatalogEntry,
      link: z.enum(['source', 'permission'])
    })
    .strict(),
  z
    .object({
      kind: z.literal('trial'),
      nctId: z.string().regex(/^NCT\d{8}$/)
    })
    .strict()
])
export type StudyReference = z.infer<typeof studyReference>

/** Resolve a displayed citation without accepting a separate destination or shell options. */
export function resolveStudyReference(raw: unknown): string {
  const reference = studyReference.parse(raw)
  if (reference.kind === 'trial') return 'https://clinicaltrials.gov/study/' + reference.nctId
  const official = ownerReferences.find(
    (entry) => entry.id === reference.entry.id && entry.version === reference.entry.version
  )
  if (
    official &&
    (official.sourceUrl !== reference.entry.sourceUrl ||
      official.permissionUrl !== reference.entry.permissionUrl)
  )
    throw new Error('STUDY_REFERENCE_MISMATCH')
  const url =
    reference.link === 'source' ? reference.entry.sourceUrl : reference.entry.permissionUrl
  // Retain the exact approved catalog URL, including any required query parameters.
  return url
}
