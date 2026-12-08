// Translated display labels for protocol codes. Codes stay unchanged in reports and the event log.
import type { TFunction } from 'i18next'
import type {
  ClinArcDispositionAction,
  ClinArcLicenseAndRuleStatus,
  ClinArcReviewReasonCode,
  ClinArcRuleCoverageRecord,
  ClinArcWorkbenchFinding
} from '../../../shared/clinarc/ipc-contract'

export type DocRole = 'PROTOCOL' | 'SOA' | 'ICF'

export const roleLabel = (t: TFunction, role: DocRole): string =>
  ({ PROTOCOL: t('Protocol'), SOA: t('Schedule of activities'), ICF: t('Informed consent form') })[
    role
  ]

export const roleShortLabel = (t: TFunction, role: DocRole): string =>
  ({ PROTOCOL: t('Protocol'), SOA: t('SoA'), ICF: t('ICF') })[role]

export const stateLabel = (t: TFunction, state: ClinArcWorkbenchFinding['state']): string =>
  ({
    CONFLICT: t('Conflict'),
    NEEDS_HUMAN_VERIFICATION: t('Needs verification'),
    INSUFFICIENT_EVIDENCE: t('Insufficient evidence')
  })[state]

export const parseStatusLabel = (
  t: TFunction,
  status: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
): string =>
  ({
    PARSED_CLEAN: t('Parsed'),
    PARSE_DEGRADED: t('Partly parsed'),
    PARSE_FAILED: t('Could not parse')
  })[status]

export const actionLabel = (t: TFunction, action: ClinArcDispositionAction): string =>
  ({
    ACCEPT_CONFLICT: t('Confirm issue'),
    RESOLVE_VERIFICATION: t('Mark verified'),
    DISMISS_FALSE_POSITIVE: t('Dismiss as false positive'),
    DEFER_WITH_NOTE: t('Defer')
  })[action]

export const decisionLabel = (t: TFunction, action: ClinArcDispositionAction): string =>
  ({
    ACCEPT_CONFLICT: t('Issue confirmed'),
    RESOLVE_VERIFICATION: t('Verified'),
    DISMISS_FALSE_POSITIVE: t('Dismissed'),
    DEFER_WITH_NOTE: t('Deferred')
  })[action]

export const reasonLabel = (t: TFunction, code: ClinArcReviewReasonCode): string =>
  ({
    CORRECTION_REQUIRED: t('Document needs correction'),
    CLARIFICATION_REQUIRED: t('Needs clarification from the author'),
    VERIFIED_CONSISTENT: t('Checked: consistent'),
    VERIFIED_INCONSISTENT: t('Checked: inconsistent'),
    EQUIVALENT_WORDING: t('Equivalent wording'),
    UNIT_OR_FORMAT_EQUIVALENT: t('Equivalent unit or format'),
    NOT_APPLICABLE_TO_DOCUMENT: t('Not applicable to this document'),
    EXTRACTION_ERROR: t('Text was extracted incorrectly'),
    OTHER: t('Other (explain in the note)'),
    NEEDS_SPONSOR_INPUT: t('Needs sponsor input'),
    NEEDS_MEDICAL_REVIEW: t('Needs medical review'),
    PENDING_AMENDMENT: t('Waiting for an amendment')
  })[code]

export const coverageLabel = (t: TFunction, status: ClinArcRuleCoverageRecord['status']): string =>
  ({ EVALUATED: t('Checked'), PARTIAL: t('Partly checked'), NOT_EVALUATED: t('Not checked') })[
    status
  ]

export const formatDuration = (t: TFunction, ms: number): string => {
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes >= 60) {
    return t('{{hours}} h {{minutes}} min', {
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60
    })
  }
  return minutes > 0
    ? t('{{minutes}} min {{seconds}} s', { minutes, seconds })
    : t('{{seconds}} s', { seconds })
}

export const entitlementLabel = (t: TFunction, status: ClinArcLicenseAndRuleStatus): string => {
  if (status.licensingMode === 'EVALUATION') return t('Evaluation build')
  return {
    UNACTIVATED: t('Not activated'),
    ACTIVE: t('Licensed'),
    OFFLINE_GRACE: t('Offline grace period'),
    EXPIRED_READ_ONLY: t('License expired')
  }[status.entitlementMode]
}
