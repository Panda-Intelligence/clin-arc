// Records, for each rule in the active pack, whether the supplied documents allowed it to run.
// Without this, a rule whose documents are missing produces no findings and is indistinguishable
// from a rule that ran and found nothing.

import type { ClinArcRuleCoverageRecord } from '../../../shared/clinarc/ipc-contract.ts'
import type { RuleComparator, VersionedRulePack } from '../../../shared/clinarc/rule-dsl.ts'

type Role = 'PROTOCOL' | 'SOA' | 'ICF'

interface RoleRequirement {
  /** Every role listed must be present for a full evaluation. */
  readonly all: readonly Role[]
  /** When set, the rule still runs (PARTIAL) if at least one of these is present. */
  readonly minimumAny?: readonly Role[]
}

const REQUIREMENTS: Record<RuleComparator, RoleRequirement> = {
  PARSE_INTEGRITY_CHECK: { all: [] },
  VISIT_WINDOW_MATCH: { all: ['PROTOCOL', 'SOA'] },
  PROCEDURE_PRESENCE_AND_FOOTNOTE: { all: ['PROTOCOL', 'SOA'] },
  SOA_BODY_FREQUENCY_MATCH: { all: ['PROTOCOL', 'SOA'] },
  ICF_INVASIVE_DISCLOSURE: { all: ['SOA', 'ICF'] },
  THRESHOLD_OPERATOR_MATCH: { all: ['PROTOCOL'] },
  // Compares ICF burden against the SoA, or the Protocol when no SoA is supplied.
  ICF_VISIT_BURDEN_MATCH: { all: ['ICF', 'SOA'] },
  // Compares Protocol and ICF; a single document still allows internal consistency checks.
  SAMPLE_SIZE_ARMS_MATCH: { all: ['PROTOCOL', 'ICF'], minimumAny: ['PROTOCOL', 'ICF'] }
}

export function computeRuleCoverage(
  pack: VersionedRulePack,
  docs: ReadonlyArray<{ readonly role: Role; readonly parseStatus: string }>,
  findings: ReadonlyArray<{ readonly ruleId: string }>
): ClinArcRuleCoverageRecord[] {
  const present = new Set(docs.map((d) => d.role))
  const statusOf = (role: Role): string | undefined =>
    docs.find((d) => d.role === role)?.parseStatus

  return pack.rules.map((rule) => {
    const requirement = REQUIREMENTS[rule.comparator] ?? { all: [] }
    let missingRoles = requirement.all.filter((role) => !present.has(role))
    let status: ClinArcRuleCoverageRecord['status'] =
      missingRoles.length === 0 ? 'EVALUATED' : 'NOT_EVALUATED'

    if (rule.comparator === 'ICF_VISIT_BURDEN_MATCH' && missingRoles.includes('SOA')) {
      // The engine falls back to the Protocol when no SoA is supplied.
      if (present.has('ICF') && present.has('PROTOCOL')) {
        status = 'PARTIAL'
      }
    } else if (
      status === 'NOT_EVALUATED' &&
      requirement.minimumAny?.some((role) => present.has(role))
    ) {
      status = 'PARTIAL'
    }
    if (rule.comparator === 'PARSE_INTEGRITY_CHECK' && docs.length === 0) {
      status = 'NOT_EVALUATED'
    }
    if (status === 'EVALUATED') missingRoles = []

    const consideredRoles = requirement.all.length > 0 ? requirement.all : docs.map((d) => d.role)
    const parseLimited = consideredRoles.some((role) => {
      const parse = statusOf(role)
      return parse !== undefined && parse !== 'PARSED_CLEAN'
    })

    return {
      ruleId: rule.ruleId,
      category: rule.category,
      status,
      requiredRoles: [...requirement.all],
      missingRoles,
      parseLimited,
      findingCount: findings.filter((f) => f.ruleId === rule.ruleId).length
    }
  })
}
