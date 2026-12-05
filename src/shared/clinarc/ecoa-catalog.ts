import { z } from 'zod'
import type { InstrumentCandidate } from './sponsor-design.ts'

const short = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((v) => [...v].every((c) => c.charCodeAt(0) >= 32))
const optionalText = z
  .string()
  .trim()
  .max(120)
  .refine((v) => [...v].every((c) => c.charCodeAt(0) >= 32))
const httpsLink = z
  .string()
  .max(700)
  .refine((value) =>
    [...value].every(
      (character) =>
        character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127 && character !== '\\'
    )
  )
  .url()
  .refine((v) => {
    const url = new URL(v)
    return url.protocol === 'https:' && !url.username && !url.password
  })
export const ecoaPermissionLevels = ['unknown', 'metadata', 'study-use-reported'] as const
export const ecoaCatalogEntry = z
  .object({
    id: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    version: short,
    name: short,
    concept: short,
    population: optionalText,
    languages: z
      .array(
        z
          .string()
          .max(35)
          .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i)
      )
      .max(15),
    recall: optionalText,
    burden: optionalText,
    sourceUrl: httpsLink,
    permissionUrl: httpsLink,
    reportedPermission: z.enum(ecoaPermissionLevels),
    rightsReference: optionalText
  })
  .strict()
  .superRefine((entry, ctx) => {
    if (entry.reportedPermission !== 'unknown' && !entry.rightsReference) {
      ctx.addIssue({
        code: 'custom',
        path: ['rightsReference'],
        message: 'Record the source of the reported permission'
      })
    }
  })
export type EcoaCatalogEntry = z.infer<typeof ecoaCatalogEntry>
export const ownerReferences: readonly EcoaCatalogEntry[] = [
  {
    id: 'EORTC-QLQ-C30',
    version: 'Owner reference',
    name: 'EORTC QLQ-C30',
    concept: 'Quality of life',
    population: 'Cancer',
    languages: [],
    recall: '',
    burden: '',
    sourceUrl: 'https://qol.eortc.org/questionnaire/eortc-qlq-c30/',
    permissionUrl: 'https://qol.eortc.org/form/',
    reportedPermission: 'unknown',
    rightsReference: ''
  },
  {
    id: 'EQ-5D-5L',
    version: 'Owner reference',
    name: 'EQ-5D-5L',
    concept: 'Health status',
    population: '',
    languages: [],
    recall: '',
    burden: '',
    sourceUrl: 'https://euroqol.org/information-and-support/euroqol-instruments/eq-5d-5l/',
    permissionUrl: 'https://registration.euroqol.org/',
    reportedPermission: 'unknown',
    rightsReference: ''
  }
]
function identity(entry: EcoaCatalogEntry): string {
  return JSON.stringify([entry.id.toLowerCase(), entry.version.toLowerCase()])
}
const catalogFile = z
  .object({
    schemaVersion: z.literal(1),
    use: z.literal('authorized-instrument-metadata'),
    entries: z.array(ecoaCatalogEntry).min(1).max(150)
  })
  .strict()

/** Retain prior versions; the same instrument version cannot silently change within a study. */
export function importEcoaCatalog(
  current: readonly EcoaCatalogEntry[],
  payload: unknown
): EcoaCatalogEntry[] {
  const incoming = catalogFile.parse(payload).entries
  const merged = new Map(current.map((item) => [identity(item), item]))
  for (const item of incoming) {
    const key = identity(item)
    if (ownerReferences.some((ref) => identity(ref) === key))
      throw new Error('ECOA_RESERVED_REFERENCE')
    const prior = merged.get(key)
    if (prior && JSON.stringify(ecoaCatalogEntry.parse(prior)) !== JSON.stringify(item))
      throw new Error('ECOA_VERSION_CONFLICT')
    merged.set(key, item)
  }
  if (merged.size > 150) throw new Error('ECOA_CATALOG_LIMIT')
  return [...merged.values()]
}
export interface EcoaFilter {
  term: string
  population: string
  language: string
  permission: '' | EcoaCatalogEntry['reportedPermission']
}
export function findInstruments(
  entries: readonly EcoaCatalogEntry[],
  filter: EcoaFilter
): EcoaCatalogEntry[] {
  const term = filter.term.trim().toLowerCase(),
    population = filter.population.trim().toLowerCase(),
    lang = filter.language.trim().toLowerCase()
  return [...ownerReferences, ...entries].filter(
    (e) =>
      (!term || [e.name, e.id, e.concept].some((t) => t.toLowerCase().includes(term))) &&
      (!population || e.population.toLowerCase().includes(population)) &&
      (!lang ||
        e.languages.some(
          (t) => t.toLowerCase() === lang || t.toLowerCase().startsWith(lang + '-')
        )) &&
      (!filter.permission || e.reportedPermission === filter.permission)
  )
}
export function catalogCandidate(
  entry: EcoaCatalogEntry,
  disposition: 'candidate' | 'excluded',
  rationale: string
): Omit<InstrumentCandidate, 'id'> {
  if (disposition === 'excluded' && !rationale.trim())
    throw new Error('ECOA_EXCLUSION_REASON_REQUIRED')
  if (rationale.length > 2000) throw new Error('ECOA_REASON_LIMIT')
  // A directory record never grants study-specific or electronic implementation rights.
  return {
    name: entry.name,
    concept: entry.concept,
    population: entry.population,
    language: entry.languages.join(', '),
    recall: entry.recall,
    burden: entry.burden,
    source: entry.sourceUrl,
    permission: 'unverified',
    decision: disposition,
    rationale: rationale.trim()
  }
}
