// Foundational shared contracts for ClinArc (Master Plan v004).
// Pure TypeScript + Zod schemas shared across main, preload, renderer, and isolated control-plane workers.
// Keep UI-free and Node-native-free so every process and worktree imports one canonical contract.

import { z } from 'zod'
import { CLINARC_DECISION_OUTCOME_CODES } from './ipc-contract.ts'

export const CLINARC_PRODUCT_NAME = 'ClinArc' as const

// Master Plan v004 §3 & §6: Mandatory product terminology guardrails
export const CLINARC_TERMINOLOGY = {
  preReviewModeZh: '本地方案一致性预审',
  preReviewModeEn: 'Local Protocol Consistency Pre-Review',
  qaReportNameZh: 'QA 审阅报告',
  qaReportNameEn: 'QA Review Report',
  eventLogNameZh: '可验证的审阅事件记录',
  eventLogNameEn: 'Verifiable Review Event Log'
} as const

// Document artifact kinds in the Check-Track MVP (Protocol / SoA / ICF)
export const ClinicalDocumentRoleSchema = z.enum(['PROTOCOL', 'SOA', 'ICF', 'OTHER'])
export type ClinicalDocumentRole = z.infer<typeof ClinicalDocumentRoleSchema>

// Explicit parse outcome (§4.1③, §9.1): parse degradation/failure must NEVER masquerade as clean pass
export const ParseStatusSchema = z.enum(['PARSED_CLEAN', 'PARSE_DEGRADED', 'PARSE_FAILED'])
export type ParseStatus = z.infer<typeof ParseStatusSchema>

// Tri-state finding classification (§4.1③, §9.1)
export const FindingStateSchema = z.enum([
  'CONFLICT',
  'NEEDS_HUMAN_VERIFICATION',
  'INSUFFICIENT_EVIDENCE'
])
export type FindingState = z.infer<typeof FindingStateSchema>

// Verifiable source evidence span bound to immutable document version + page + verbatim quote
export const AnchorQuoteEvidenceSchema = z
  .object({
    documentId: z.string().min(1).max(128),
    documentRole: ClinicalDocumentRoleSchema,
    versionId: z.string().min(1).max(128),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    pageNumber: z.number().int().min(1),
    sectionHeading: z.string().max(512).optional(),
    tableId: z.string().max(128).optional(),
    cellRef: z.string().max(64).optional(),
    verbatimQuote: z.string().min(1).max(4000),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    footnoteMarkers: z.array(z.string().min(1).max(32)).default([])
  })
  .strict()
export type AnchorQuoteEvidence = z.infer<typeof AnchorQuoteEvidenceSchema>

// Structured timepoint expression preserving anchor event + direction + window + conditionality (§4.1③)
// Distinguishes e.g. "Day 1 ± 2 days" from "within 48 hours before dosing"
export const TimepointAnchorEventSchema = z.enum([
  'SCREENING',
  'RANDOMIZATION',
  'ENROLLMENT',
  'FIRST_DOSE',
  'DOSE_ADMINISTRATION',
  'CYCLE_START',
  'END_OF_TREATMENT',
  'FOLLOW_UP',
  'UNSPECIFIED_ANCHOR'
])
export type TimepointAnchorEvent = z.infer<typeof TimepointAnchorEventSchema>

export const TimepointDirectionSchema = z.enum(['BEFORE', 'AT', 'AFTER', 'BIDIRECTIONAL'])
export type TimepointDirection = z.infer<typeof TimepointDirectionSchema>

export const TimepointUnitSchema = z.enum(['MINUTES', 'HOURS', 'DAYS', 'WEEKS', 'MONTHS', 'CYCLES'])
export type TimepointUnit = z.infer<typeof TimepointUnitSchema>

export const TimepointExpressionSchema = z
  .object({
    rawText: z.string().min(1).max(512),
    visitLabel: z.string().min(1).max(256),
    anchorEvent: TimepointAnchorEventSchema,
    direction: TimepointDirectionSchema,
    nominalOffset: z.number(),
    windowLower: z.number().optional(),
    windowUpper: z.number().optional(),
    unit: TimepointUnitSchema,
    isConditional: z.boolean().default(false),
    conditionText: z.string().max(1000).optional(),
    footnoteTexts: z.array(z.string().max(2000)).default([])
  })
  .strict()
export type TimepointExpression = z.infer<typeof TimepointExpressionSchema>

// Versioned deterministic rule DSL descriptor (§4.1, §9.1)
export const RuleCategorySchema = z.enum([
  'VISIT_WINDOW_CONSISTENCY',
  'SOA_BODY_PROCEDURE_CONSISTENCY',
  'SOA_FOOTNOTE_COMPLETENESS',
  'ICF_VISIT_BURDEN_CONSISTENCY',
  'ICF_INVASIVE_PROCEDURE_CONSISTENCY',
  'SAMPLE_SIZE_ARMS_CONSISTENCY',
  'INCLUSION_EXCLUSION_ALIGNMENT',
  'PARSE_INTEGRITY_GATE'
])
export type RuleCategory = z.infer<typeof RuleCategorySchema>

export const RuleDefinitionSchema = z
  .object({
    ruleId: z.string().regex(/^CA-[A-Z0-9_-]{2,48}$/),
    rulePackVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
    category: RuleCategorySchema,
    title: z.string().min(1).max(256),
    description: z.string().min(1).max(2000),
    enabledByDefault: z.boolean().default(true),
    requiresCleanParse: z.boolean().default(true)
  })
  .strict()
export type RuleDefinition = z.infer<typeof RuleDefinitionSchema>

// Human reviewer decision recorded in the local verifiable review event log (§4.3, §9.5)
export const HumanReviewActionSchema = z.enum([
  'PENDING',
  'CONFIRMED_ISSUE',
  'DISMISSED_FALSE_POSITIVE',
  'DEFERRED_TO_AUTHOR',
  'RESOLVED_IN_SOURCE'
])
export type HumanReviewAction = z.infer<typeof HumanReviewActionSchema>

export const ReviewFindingSchema = z
  .object({
    findingId: z.string().min(1).max(128),
    ruleId: z.string().regex(/^CA-[A-Z0-9_-]{2,48}$/),
    rulePackVersion: z.string().min(1).max(64),
    category: RuleCategorySchema,
    state: FindingStateSchema,
    parseStatus: ParseStatusSchema,
    summary: z.string().min(1).max(1000),
    rationale: z.string().min(1).max(4000),
    evidence: z.array(AnchorQuoteEvidenceSchema).min(1),
    humanAction: HumanReviewActionSchema.default('PENDING'),
    reviewerNote: z.string().max(2000).optional(),
    createdAt: z.string().datetime()
  })
  .strict()
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>

// Hash-chained local verifiable review event record (NOT claiming FDA 21 CFR Part 11 certification)
export const VerifiableReviewEventSchema = z
  .object({
    eventId: z.string().min(1).max(128),
    sequence: z.number().int().min(1),
    previousEventHash: z.string().regex(/^[a-f0-9]{64}$/),
    eventHash: z.string().regex(/^[a-f0-9]{64}$/),
    eventType: z.enum([
      'SESSION_STARTED',
      'DOCUMENT_INGESTED_READONLY',
      'PARSE_COMPLETED',
      'RULE_EVALUATION_COMPLETED',
      'HUMAN_DECISION_RECORDED',
      'QA_REPORT_EXPORTED'
    ]),
    findingId: z.string().max(128).optional(),
    ruleId: z
      .string()
      .regex(/^CA-[A-Z0-9_-]{2,48}$/)
      .optional(),
    action: HumanReviewActionSchema.optional(),
    actorLocalAlias: z.string().min(1).max(128),
    recordedAt: z.string().datetime()
  })
  .strict()
export type VerifiableReviewEvent = z.infer<typeof VerifiableReviewEventSchema>

// 9-Field License Ledger Entry (§5.3: evaluation permission != model training permission)
export const LicenseRightStatusSchema = z.enum([
  'PERMITTED',
  'PROHIBITED',
  'REQUIRES_WRITTEN_LICENSE',
  'PENDING_COUNSEL_REVIEW'
])
export type LicenseRightStatus = z.infer<typeof LicenseRightStatusSchema>

export const LicenseLedgerEntrySchema = z
  .object({
    source: z.string().min(1).max(256),
    rightsHolder: z.string().min(1).max(256),
    version: z.string().min(1).max(128),
    canDownload: LicenseRightStatusSchema,
    canProcess: LicenseRightStatusSchema,
    canUploadThirdParty: LicenseRightStatusSchema,
    canTrain: LicenseRightStatusSchema,
    canRedistribute: LicenseRightStatusSchema,
    signingRequirementsAndEvidence: z.string().min(1).max(2000)
  })
  .strict()
export type LicenseLedgerEntry = z.infer<typeof LicenseLedgerEntrySchema>

// Cloud Minimal Control-Plane Event Payload (§9.1 & §9.7):
// Strict whitelist ONLY — zero document body, zero quotes, zero file paths, zero free-text!
const BoundedCodeToken = z.string().regex(/^[A-Z0-9_.-]{1,64}$/)

const RuleResultStatus = z.enum([
  'OK',
  'CONFLICT',
  'NEEDS_HUMAN_VERIFICATION',
  'INSUFFICIENT_EVIDENCE',
  'PARSE_DEGRADED',
  'PARSE_FAILED'
])

export const MinimalCloudEventPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    eventType: z.enum([
      'LICENSE_CHECK',
      'RULE_PACK_SYNC',
      'APP_UPDATE_CHECK',
      'RULE_STATUS_COUNTER',
      'DECISION_COUNTER'
    ]),
    ruleId: BoundedCodeToken.optional(),
    // A rule result, or for DECISION_COUNTER a decision outcome code (`ACTION` or `ACTION.REASON`).
    status: z.string(),
    versionId: BoundedCodeToken
  })
  .strict()
  .superRefine((event, ctx) => {
    const ok =
      event.eventType === 'DECISION_COUNTER'
        ? event.ruleId !== undefined && CLINARC_DECISION_OUTCOME_CODES.includes(event.status)
        : RuleResultStatus.safeParse(event.status).success
    if (!ok) ctx.addIssue({ code: 'custom', path: ['status'], message: 'Invalid status' })
  })
export type MinimalCloudEventPayload = z.infer<typeof MinimalCloudEventPayloadSchema>

// EDC Draft Specification & 3-Tier Plugin Verification (§3, §9.6)
export const EdcVerificationTierSchema = z.enum([
  'UNVERIFIED_DRAFT',
  'TIER_1_STRUCTURAL_SCHEMA',
  'TIER_2_SME_SEMANTIC_REVIEW',
  'TIER_3_AUTHORIZED_SANDBOX_ROUNDTRIP'
])
export type EdcVerificationTier = z.infer<typeof EdcVerificationTierSchema>

export const EdcDraftSpecFormRowSchema = z
  .object({
    studyOid: z.string().min(1).max(128),
    visitOid: z.string().min(1).max(128),
    visitLabel: z.string().min(1).max(256),
    formOid: z.string().min(1).max(128),
    formName: z.string().min(1).max(256),
    isConditional: z.boolean().default(false),
    conditionSummary: z.string().max(1000).optional(),
    sourceEvidenceRef: z.string().min(1).max(256),
    verificationTier: EdcVerificationTierSchema.default('UNVERIFIED_DRAFT')
  })
  .strict()
export type EdcDraftSpecFormRow = z.infer<typeof EdcDraftSpecFormRowSchema>
