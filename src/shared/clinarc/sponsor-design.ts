import { z } from 'zod'
import type { StudyReference } from './study-reference.ts'
import { ecoaCatalogEntry } from './ecoa-catalog.ts'
import type { RegistrySearchRequest, RegistrySearchResult } from './registry-search.ts'

const text = z.string().max(2000)
const name = z.string().max(300)
export const projectId = z.string().uuid()
export const revision = z.number().int().min(0).max(100000)
const nctId = z.string().regex(/^NCT\d{8}$/)
const trial = z
  .object({
    id: nctId,
    title: name,
    sponsor: name,
    phase: name,
    date: name,
    primaryEndpoints: z.array(text).max(40),
    decision: z.enum(['pending', 'include', 'exclude']),
    rationale: text,
    importedSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    registryProvenance: z
      .object({
        retrievedAt: z.string().datetime(),
        sourceDataTimestamp: name,
        condition: name,
        phase: name.optional(),
        status: name.optional()
      })
      .strict()
      .optional()
  })
  .strict()
export const fieldTypes = ['TEXT', 'INTEGER', 'FLOAT', 'DATE', 'CODELIST'] as const
export const designField = z
  .object({
    id: projectId,
    form: name,
    visit: name,
    question: text,
    type: z.enum(fieldTypes),
    unit: name,
    values: text,
    required: z.boolean(),
    condition: text,
    basis: text,
    endpoint: text.optional(),
    repeating: z.boolean().optional(),
    repeatingForm: z.boolean().optional(),
    validation: text.optional()
  })
  .strict()
const instrument = z
  .object({
    id: projectId,
    name,
    concept: name,
    population: name,
    language: name,
    recall: name,
    burden: name,
    source: text,
    permission: z.enum(['unverified', 'metadata', 'cleared']),
    decision: z.enum(['candidate', 'selected', 'excluded']),
    rationale: text
  })
  .strict()

export const publicSummary = z
  .object({
    mode: z.enum(['model', 'deterministic']),
    summary: z.string().min(1).max(20000),
    citations: z.array(nctId).min(1).max(100),
    model: name,
    promptVersion: name,
    elapsedMs: z.number().nonnegative()
  })
  .strict()
export type PublicSummary = z.infer<typeof publicSummary>
const acceptedSummary = publicSummary.extend({
  acceptedBy: name.trim().min(1),
  basisRevision: revision.positive()
})

export const studyDesign = z
  .object({
    schemaVersion: z.literal(1),
    id: projectId,
    title: name,
    objective: text,
    population: text,
    eligibility: text,
    primaryEndpoint: text,
    secondaryEndpoints: text,
    visits: text,
    designBasis: text,
    acceptedSummary: acceptedSummary.optional(),
    trials: z.array(trial).max(100),
    fields: z.array(designField).max(150),
    ecoaCatalog: z.array(ecoaCatalogEntry).max(150).default([]),
    instruments: z.array(instrument).max(60)
  })
  .strict()
  .superRefine((p, ctx) => {
    for (const key of ['trials', 'fields', 'instruments'] as const) {
      if (new Set(p[key].map((item) => item.id)).size !== p[key].length) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Duplicate record ID' })
      }
    }
  })

export type StudyDesign = z.infer<typeof studyDesign>
export type TrialEvidence = z.infer<typeof trial>
export type CrfField = z.infer<typeof designField>
export type InstrumentCandidate = z.infer<typeof instrument>
export const designSnapshot = z
  .object({
    revision: revision.positive(),
    savedAt: z.string().datetime(),
    approvedBy: name,
    project: studyDesign
  })
  .strict()
export type DesignSnapshot = z.infer<typeof designSnapshot>
export type DesignRevision = Omit<DesignSnapshot, 'project'> & {
  id: string
  title: string
  unreadable?: boolean
}
export const saveDesign = z
  .object({ project: studyDesign, expectedRevision: revision, approvedBy: name })
  .strict()
export const readDesign = z.object({ id: projectId, revision: revision.positive() }).strict()
export const exportDesign = readDesign.extend({ format: z.enum(['markdown', 'csv']) }).strict()
export interface SponsorDesignBridge {
  openStudyReference: (reference: StudyReference) => Promise<void>
  suggestSummary: (req: z.infer<typeof readDesign>) => Promise<PublicSummary>
  searchRegistry: (req: RegistrySearchRequest) => Promise<RegistrySearchResult>
  list: () => Promise<DesignRevision[]>
  read: (req: z.infer<typeof readDesign>) => Promise<DesignSnapshot>
  save: (req: z.infer<typeof saveDesign>) => Promise<DesignSnapshot>
  export: (req: z.infer<typeof exportDesign>) => Promise<boolean>
}

export function blankStudy(id: string): StudyDesign {
  return {
    schemaVersion: 1,
    id,
    title: '',
    objective: '',
    population: '',
    eligibility: '',
    primaryEndpoint: '',
    secondaryEndpoints: '',
    visits: '',
    designBasis: '',
    trials: [],
    fields: [],
    ecoaCatalog: [],
    instruments: []
  }
}

const sourceStudy = z.object({
  protocolSection: z.object({
    identificationModule: z.object({ nctId, briefTitle: name }),
    sponsorCollaboratorsModule: z.object({ leadSponsor: z.object({ name }) }).optional(),
    designModule: z.object({ phases: z.array(name).max(8).optional() }).optional(),
    statusModule: z
      .object({ lastUpdatePostDateStruct: z.object({ date: name }).optional() })
      .optional(),
    outcomesModule: z
      .object({
        primaryOutcomes: z
          .array(z.object({ measure: text }))
          .max(40)
          .optional()
      })
      .optional()
  })
})
const registryFile = z.union([
  z.object({ studies: z.array(sourceStudy).min(1).max(100) }),
  sourceStudy
])

/** Read a ClinicalTrials.gov API v2 single-study or paginated study response. Keep source metadata only. */
export function importRegistryFile(raw: unknown): TrialEvidence[] {
  const parsed = registryFile.parse(raw)
  const studies = 'studies' in parsed ? parsed.studies : [parsed]
  const result = new Map<string, TrialEvidence>()
  for (const { protocolSection: s } of studies) {
    const id = s.identificationModule.nctId
    const candidate: TrialEvidence = {
      id,
      title: s.identificationModule.briefTitle,
      sponsor: s.sponsorCollaboratorsModule?.leadSponsor.name ?? '',
      phase: s.designModule?.phases?.join(', ') ?? '',
      date: s.statusModule?.lastUpdatePostDateStruct?.date ?? '',
      primaryEndpoints: s.outcomesModule?.primaryOutcomes?.map((x) => x.measure) ?? [],
      decision: 'pending',
      rationale: ''
    }
    if (result.has(id) && JSON.stringify(result.get(id)) !== JSON.stringify(candidate))
      throw new Error('Conflicting record in snapshot')
    result.set(id, candidate)
  }
  return Array.from(result.values())
}

export function mergeRegistryFile(
  current: TrialEvidence[],
  incoming: TrialEvidence[]
): TrialEvidence[] {
  const byId = new Map(current.map((item) => [item.id, item]))
  for (const item of incoming) {
    const prior = byId.get(item.id)
    if (prior) {
      const undecided = {
        ...prior,
        decision: 'pending',
        rationale: '',
        registryProvenance: undefined,
        importedSha256: undefined
      }
      if (
        JSON.stringify(trial.parse(undecided)) ===
        JSON.stringify(
          trial.parse({ ...item, registryProvenance: undefined, importedSha256: undefined })
        )
      )
        continue
      // A changed registry record must be reviewed afresh; earlier saved revisions keep their decisions.
      if (!item.date || !prior.date || item.date <= prior.date)
        throw new Error('Conflicting or older registry snapshot')
    }
    byId.set(item.id, item)
  }
  if (byId.size > 100) throw new Error('Trial limit exceeded')
  return Array.from(byId.values())
}

export function isApprovable(p: StudyDesign): boolean {
  if (
    ![p.title, p.objective, p.population, p.primaryEndpoint, p.visits, p.designBasis].every((v) =>
      v.trim()
    )
  )
    return false
  if (
    p.acceptedSummary?.citations.some(
      (id) => !p.trials.some((item) => item.id === id && item.decision === 'include')
    )
  )
    return false
  if (p.trials.some((x) => x.decision === 'pending' || !x.rationale.trim())) return false
  if (
    p.fields.some(
      (x) =>
        ![x.question, x.form, x.visit, x.basis, x.endpoint ?? ''].every((v) => v.trim()) ||
        (x.type === 'CODELIST' && !x.values.trim())
    )
  )
    return false
  const formRepeats = new Map<string, boolean>()
  for (const entry of p.fields) {
    const form = entry.form.trim(),
      repeating = Boolean(entry.repeatingForm)
    if (formRepeats.has(form) && formRepeats.get(form) !== repeating) return false
    formRepeats.set(form, repeating)
  }
  return !p.instruments.some(
    (x) =>
      !x.name.trim() ||
      !x.source.trim() ||
      !x.rationale.trim() ||
      x.decision === 'candidate' ||
      (x.decision === 'selected' && x.permission === 'unverified')
  )
}
