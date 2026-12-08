import type { ClinArcWorkbenchFinding } from '../../../shared/clinarc/ipc-contract'
import type { DocRole } from './labels'

export type StateFilter = 'ALL' | ClinArcWorkbenchFinding['state']
export type DecisionFilter = 'ALL' | 'PENDING' | 'DECIDED'

export interface FindingFilters {
  state: StateFilter
  decision: DecisionFilter
  ruleId: string
  role: 'ALL' | DocRole
}

export const DEFAULT_FILTERS: FindingFilters = {
  state: 'ALL',
  decision: 'ALL',
  ruleId: 'ALL',
  role: 'ALL'
}

export function filterFindings(
  findings: readonly ClinArcWorkbenchFinding[],
  filters: FindingFilters
): ClinArcWorkbenchFinding[] {
  return findings.filter(
    (f) =>
      (filters.state === 'ALL' || f.state === filters.state) &&
      (filters.decision === 'ALL' ||
        (filters.decision === 'PENDING' ? !f.disposition : Boolean(f.disposition))) &&
      (filters.ruleId === 'ALL' || f.ruleId === filters.ruleId) &&
      (filters.role === 'ALL' || (f.anchors ?? []).some((a) => a.documentRole === filters.role))
  )
}

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** True when the paragraph contains the quoted text (whitespace- and case-insensitive). */
export const paragraphContainsQuote = (paragraph: string, quote: string): boolean => {
  const q = normalize(quote)
  return q.length > 0 && normalize(paragraph).includes(q)
}
