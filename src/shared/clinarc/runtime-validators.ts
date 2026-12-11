// Zero-dependency runtime contract & compliance validators for ClinArc (Master Plan v004).
// Mirrors src/shared/clinarc/contracts.ts 1-to-1 and executes natively on Node v26 strip-types.

import { CLINARC_DECISION_OUTCOME_CODES } from './ipc-contract.ts'

export const CLINARC_PRODUCT_NAME = 'ClinArc' as const

export const CLINARC_TERMINOLOGY = {
  preReviewModeZh: '本地方案一致性预审',
  preReviewModeEn: 'Local Protocol Consistency Pre-Review',
  qaReportNameZh: 'QA 审阅报告',
  qaReportNameEn: 'QA Review Report',
  eventLogNameZh: '可验证的审阅事件记录',
  eventLogNameEn: 'Verifiable Review Event Log'
} as const

export type ClinicalDocumentRole = 'PROTOCOL' | 'SOA' | 'ICF' | 'OTHER'
export type ParseStatus = 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
export type FindingState = 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
export type LicenseRightStatus =
  'PERMITTED' | 'PROHIBITED' | 'REQUIRES_WRITTEN_LICENSE' | 'PENDING_COUNSEL_REVIEW'

export interface ValidationOutcome<T> {
  readonly ok: boolean
  readonly value?: T
  readonly errors: readonly string[]
}

const FORBIDDEN_PRODUCT_SUFFIX_RE = /\bClinArc\s+(?:AI|Assistant|Copilot|GPT)\b/i
const FORBIDDEN_REGULATORY_CLAIM_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(?<!\bnot\s+)\b21\s*CFR\s*Part\s*11\s*(?:certified|compliant|validated)\b/i,
    reason: 'Forbidden Part 11 certification claim'
  },
  {
    pattern: /(?<!不声明\s*(?:21\s*CFR\s*)?)(?<!非\s*)Part\s*11\s*认证|符合\s*Part\s*11/u,
    reason: 'Forbidden Chinese Part 11 claim'
  },
  {
    pattern: /\bimmutable\s+WORM\b|不可篡改\s*WORM/iu,
    reason: 'Forbidden WORM storage claim without hardware backing'
  },
  {
    pattern:
      /自动生成\s*CSR|\bauto[- ]?generate\s+CSR\b|\bClinical\s+Study\s+Report\s+generator\b/iu,
    reason: 'Forbidden CSR generation claim in Check-Track MVP'
  },
  { pattern: /隐私预审/u, reason: 'Deprecated wording "隐私预审"; must use "本地方案一致性预审"' },
  {
    pattern: /\b(?:diagnose|clinical\s+decision\s+maker|autonomous\s+medical\s+judgment)\b/i,
    reason: 'Forbidden SaMD clinical-decision claim'
  }
]

export function validateClinArcCopyCompliance(copyText: string): ValidationOutcome<string> {
  const errors: string[] = []
  if (FORBIDDEN_PRODUCT_SUFFIX_RE.test(copyText)) {
    errors.push(
      'Product name must be strictly "ClinArc" with zero AI/Assistant/Copilot/GPT suffixes.'
    )
  }
  for (const { pattern, reason } of FORBIDDEN_REGULATORY_CLAIM_PATTERNS) {
    if (pattern.test(copyText)) {
      errors.push(reason)
    }
  }
  return errors.length === 0 ? { ok: true, value: copyText, errors } : { ok: false, errors }
}

export interface ConsistencyFindingCandidate {
  readonly findingId: string
  readonly ruleId: string
  readonly state: FindingState | string
  readonly parseStatus: ParseStatus
  readonly evidenceQuotes: readonly string[]
}

// §4.1③ invariant: PARSE_DEGRADED / PARSE_FAILED can NEVER resolve as a silent clean pass,
// and finding states are strictly tri-state (CONFLICT | NEEDS_HUMAN_VERIFICATION | INSUFFICIENT_EVIDENCE).
export function validateTriStateFinding(
  candidate: ConsistencyFindingCandidate
): ValidationOutcome<ConsistencyFindingCandidate> {
  const errors: string[] = []
  const allowedStates = new Set<string>([
    'CONFLICT',
    'NEEDS_HUMAN_VERIFICATION',
    'INSUFFICIENT_EVIDENCE'
  ])
  if (!allowedStates.has(candidate.state)) {
    errors.push(
      `Invalid finding state "${candidate.state}"; PASS/AUTO_APPROVE states are prohibited.`
    )
  }
  if (!/^CA-[A-Z0-9_-]{2,48}$/.test(candidate.ruleId)) {
    errors.push(`Invalid ruleId "${candidate.ruleId}".`)
  }
  if (
    (candidate.parseStatus === 'PARSE_DEGRADED' || candidate.parseStatus === 'PARSE_FAILED') &&
    candidate.state === 'CONFLICT' &&
    candidate.evidenceQuotes.length === 0
  ) {
    errors.push('Degraded/failed parse without anchor quote must emit INSUFFICIENT_EVIDENCE.')
  }
  if (candidate.parseStatus === 'PARSED_CLEAN' && candidate.evidenceQuotes.length === 0) {
    errors.push('Every finding on a clean parse must carry at least one verbatim anchor quote.')
  }
  return errors.length === 0 ? { ok: true, value: candidate, errors } : { ok: false, errors }
}

export function canEvaluateDocumentAsPass(parseStatus: ParseStatus): boolean {
  return parseStatus === 'PARSED_CLEAN'
}

export interface MinimalCloudEventCandidate {
  readonly schemaVersion: 1
  readonly eventType:
    | 'LICENSE_CHECK'
    | 'RULE_PACK_SYNC'
    | 'APP_UPDATE_CHECK'
    | 'RULE_STATUS_COUNTER'
    | 'DECISION_COUNTER'
  readonly ruleId?: string
  /** A rule result, or for DECISION_COUNTER a decision outcome code (`ACTION` or `ACTION.REASON`). */
  readonly status: string
  readonly versionId: string
}

const ALLOWED_MINIMAL_KEYS = new Set([
  'schemaVersion',
  'eventType',
  'ruleId',
  'status',
  'versionId'
])
const ALLOWED_EVENT_TYPES = new Set([
  'LICENSE_CHECK',
  'RULE_PACK_SYNC',
  'APP_UPDATE_CHECK',
  'RULE_STATUS_COUNTER',
  'DECISION_COUNTER'
])
const ALLOWED_EVENT_STATUSES = new Set([
  'OK',
  'CONFLICT',
  'NEEDS_HUMAN_VERIFICATION',
  'INSUFFICIENT_EVIDENCE',
  'PARSE_DEGRADED',
  'PARSE_FAILED'
])
const BOUNDED_TOKEN_RE = /^[A-Z0-9_.-]{1,64}$/
const PATH_OR_LEAK_RE = /(?:\/|\\|\.\.|file:|Users|workspace|\s)/i

export function validateMinimalCloudEventPayload(
  raw: unknown
): ValidationOutcome<MinimalCloudEventCandidate> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['Payload must be a plain JSON object.'] }
  }
  const obj = raw as Record<string, unknown>
  const errors: string[] = []
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_MINIMAL_KEYS.has(key)) {
      errors.push(`Forbidden non-whitelisted telemetry field: "${key}"`)
    }
  }
  if (obj.schemaVersion !== 1) {
    errors.push('schemaVersion must equal 1.')
  }
  if (typeof obj.eventType !== 'string' || !ALLOWED_EVENT_TYPES.has(obj.eventType)) {
    errors.push(`Invalid eventType: "${String(obj.eventType)}"`)
  }
  const allowedStatuses =
    obj.eventType === 'DECISION_COUNTER'
      ? new Set(CLINARC_DECISION_OUTCOME_CODES)
      : ALLOWED_EVENT_STATUSES
  if (typeof obj.status !== 'string' || !allowedStatuses.has(obj.status)) {
    errors.push(`Invalid status: "${String(obj.status)}"`)
  }
  if (obj.eventType === 'DECISION_COUNTER' && obj.ruleId === undefined) {
    errors.push('DECISION_COUNTER requires a ruleId.')
  }
  if (
    typeof obj.versionId !== 'string' ||
    !BOUNDED_TOKEN_RE.test(obj.versionId) ||
    PATH_OR_LEAK_RE.test(obj.versionId)
  ) {
    errors.push(
      'versionId must be a bounded uppercase/numeric code token without paths or whitespace.'
    )
  }
  if (obj.ruleId !== undefined) {
    if (
      typeof obj.ruleId !== 'string' ||
      !BOUNDED_TOKEN_RE.test(obj.ruleId) ||
      PATH_OR_LEAK_RE.test(obj.ruleId)
    ) {
      errors.push(
        'ruleId must be a bounded uppercase/numeric code token without paths or whitespace.'
      )
    }
  }
  return errors.length === 0
    ? { ok: true, value: obj as unknown as MinimalCloudEventCandidate, errors }
    : { ok: false, errors }
}

export interface LicenseLedgerRecord {
  readonly source: string
  readonly rightsHolder: string
  readonly version: string
  readonly canDownload: LicenseRightStatus
  readonly canProcess: LicenseRightStatus
  readonly canUploadThirdParty: LicenseRightStatus
  readonly canTrain: LicenseRightStatus
  readonly canRedistribute: LicenseRightStatus
  readonly signingRequirementsAndEvidence: string
}

const REQUIRED_LEDGER_FIELDS: ReadonlyArray<keyof LicenseLedgerRecord> = [
  'source',
  'rightsHolder',
  'version',
  'canDownload',
  'canProcess',
  'canUploadThirdParty',
  'canTrain',
  'canRedistribute',
  'signingRequirementsAndEvidence'
]
const ALLOWED_RIGHT_STATUSES = new Set<string>([
  'PERMITTED',
  'PROHIBITED',
  'REQUIRES_WRITTEN_LICENSE',
  'PENDING_COUNSEL_REVIEW'
])

export function validateLicenseLedgerEntry(raw: unknown): ValidationOutcome<LicenseLedgerRecord> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ['Ledger entry must be an object.'] }
  }
  const obj = raw as Record<string, unknown>
  const errors: string[] = []
  for (const key of Object.keys(obj)) {
    if (!REQUIRED_LEDGER_FIELDS.includes(key as keyof LicenseLedgerRecord)) {
      errors.push(`Unexpected field "${key}" in 9-field License Ledger entry.`)
    }
  }
  for (const field of REQUIRED_LEDGER_FIELDS) {
    const val = obj[field]
    if (typeof val !== 'string' || val.trim().length === 0) {
      errors.push(`Missing or empty required field "${field}".`)
      continue
    }
    if (
      (field === 'canDownload' ||
        field === 'canProcess' ||
        field === 'canUploadThirdParty' ||
        field === 'canTrain' ||
        field === 'canRedistribute') &&
      !ALLOWED_RIGHT_STATUSES.has(val)
    ) {
      errors.push(`Field "${field}" has invalid status "${val}".`)
    }
  }
  return errors.length === 0
    ? { ok: true, value: obj as unknown as LicenseLedgerRecord, errors }
    : { ok: false, errors }
}

export function isTrainingClearedByLedger(entry: LicenseLedgerRecord): boolean {
  return (
    entry.canDownload === 'PERMITTED' &&
    entry.canProcess === 'PERMITTED' &&
    entry.canTrain === 'PERMITTED'
  )
}
