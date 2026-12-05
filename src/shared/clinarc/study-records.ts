import { z } from 'zod'

export const studyText = z.string().max(2000)
export const studyName = z.string().max(300)
export const projectId = z.string().uuid()
export const nctId = z.string().regex(/^NCT\d{8}$/)
export const trialEvidence = z
  .object({
    id: nctId,
    title: studyName,
    sponsor: studyName,
    phase: studyName,
    date: studyName,
    primaryEndpoints: z.array(studyText).max(40),
    decision: z.enum(['pending', 'include', 'exclude']),
    rationale: studyText,
    importedSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    registryProvenance: z
      .object({
        retrievedAt: z.string().datetime(),
        sourceDataTimestamp: studyName,
        condition: studyName,
        phase: studyName.optional(),
        status: studyName.optional()
      })
      .strict()
      .optional()
  })
  .strict()
export const instrumentCandidate = z
  .object({
    id: projectId,
    name: studyName,
    concept: studyName,
    population: studyName,
    language: studyName,
    recall: studyName,
    burden: studyName,
    source: studyText,
    permission: z.enum(['unverified', 'metadata', 'cleared']),
    decision: z.enum(['candidate', 'selected', 'excluded']),
    rationale: studyText
  })
  .strict()

export type TrialEvidence = z.infer<typeof trialEvidence>
export type InstrumentCandidate = z.infer<typeof instrumentCandidate>
