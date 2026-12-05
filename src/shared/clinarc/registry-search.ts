import { z } from 'zod'
import type { TrialEvidence } from './sponsor-design.ts'

export const registryPhases = [
  'EARLY_PHASE1',
  'PHASE1',
  'PHASE2',
  'PHASE3',
  'PHASE4',
  'NA'
] as const
export const registryStatuses = [
  'NOT_YET_RECRUITING',
  'RECRUITING',
  'ENROLLING_BY_INVITATION',
  'ACTIVE_NOT_RECRUITING',
  'COMPLETED',
  'SUSPENDED',
  'TERMINATED',
  'WITHDRAWN',
  'UNKNOWN',
  'AVAILABLE',
  'NO_LONGER_AVAILABLE',
  'TEMPORARILY_NOT_AVAILABLE',
  'APPROVED_FOR_MARKETING',
  'WITHHELD'
] as const
export const registrySearchRequest = z
  .object({
    condition: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((s) => [...s].every((ch) => ch.charCodeAt(0) >= 32)),
    phase: z.enum(registryPhases).optional(),
    status: z.enum(registryStatuses).optional(),
    pageToken: z
      .string()
      .min(1)
      .max(4000)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional()
  })
  .strict()
export type RegistrySearchRequest = z.infer<typeof registrySearchRequest>
export interface RegistrySearchResult {
  trials: TrialEvidence[]
  nextPageToken: string | null
  totalCount: number | null
  retrievedAt: string
  sourceDataTimestamp: string
}
