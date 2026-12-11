import type { AnchorQuoteEvidence } from './fact-ir.ts'

// Shared IPC contract between Electron main process, preload bridge, and ClinArc Review Workbench UI.

export const designChannels = {
  openStudyReference: 'clinarc:design-open-reference',
  list: 'clinarc:design-list',
  read: 'clinarc:design-read',
  save: 'clinarc:design-save',
  export: 'clinarc:design-export',
  suggestSummary: 'clinarc:design-suggest-summary',
  searchRegistry: 'clinarc:design-registry-search'
} as const

export const CLINARC_IPC_CHANNELS = {
  runPreCheck: 'clinarc:run-pre-check',
  recordDisposition: 'clinarc:record-disposition',
  exportQaReport: 'clinarc:export-qa-report',
  exportEdcDraft: 'clinarc:export-edc-draft',
  pickClinicalFile: 'clinarc:pick-clinical-file',
  pickOutputDirectory: 'clinarc:pick-output-directory',
  listSessions: 'clinarc:list-sessions',
  loadSession: 'clinarc:load-session',
  verifyEvidenceBundle: 'clinarc:verify-evidence-bundle',
  getLicenseStatus: 'clinarc:get-license-status',
  activateSeat: 'clinarc:activate-seat',
  refreshLicenseLease: 'clinarc:refresh-license-lease',
  syncRulePackUpdate: 'clinarc:sync-rule-pack-update',
  getSlmStatus: 'clinarc:get-slm-status',
  configureSlm: 'clinarc:configure-slm',
  disambiguateFinding: 'clinarc:disambiguate-finding',
  revealOutputDir: 'clinarc:reveal-output-dir',
  deleteSession: 'clinarc:delete-session',
  pickEvidenceBundle: 'clinarc:pick-evidence-bundle',
  getSettings: 'clinarc:get-settings',
  updateSettings: 'clinarc:update-settings',
  openPurchasePage: 'clinarc:open-purchase-page',
  openBillingPortal: 'clinarc:open-billing-portal',
  takeActivationCode: 'clinarc:take-activation-code'
} as const

/** Main → renderer event reporting how far a running pre-check has got. */
export const CLINARC_RUN_PROGRESS_EVENT = 'clinarc:run-progress'

/**
 * Progress of a running pre-check. Carries the document role and page counts only: never file
 * names, paths or document text.
 */
export type ClinArcRunProgress =
  | {
      readonly stage: 'OCR'
      readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
      readonly page: number
      readonly pages: number
    }
  | { readonly stage: 'CHECK' }

/** Main → renderer event carrying an activation code from a clinarc://activate link. */
export const CLINARC_ACTIVATION_LINK_EVENT = 'clinarc:activation-link'

export interface ClinArcSourceInputItem {
  readonly documentId: string
  readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly filePath: string
}

export interface ClinArcRunPreCheckRequest {
  readonly sessionId: string
  readonly outputDir: string
  readonly actorAlias: string
  readonly sources: readonly ClinArcSourceInputItem[]
}

export interface ClinArcFindingAnchor {
  readonly documentId: string
  readonly documentRole: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly pageNumber: number
  readonly sectionHeading?: string
  readonly tableId?: string
  readonly cellRef?: string
  readonly verbatimQuote: string
  readonly bbox?: readonly [number, number, number, number]
  readonly footnoteMarkers: readonly string[]
}

export interface ClinArcWorkbenchFinding {
  readonly findingId: string
  readonly ruleId: string
  readonly state: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly summary: string
  readonly remediationGuidance: string
  readonly verbatimQuotes: readonly string[]
  readonly sourceEvidence?: readonly AnchorQuoteEvidence[]
  readonly rulePackVersion?: string
  readonly rulePackSha256?: string
  readonly anchors?: readonly ClinArcFindingAnchor[]
  readonly category?: string
  readonly severity?: 'CRITICAL' | 'MAJOR' | 'MINOR'
  readonly disposition?: ClinArcDispositionAction
  readonly reviewerRationale?: string
  readonly reviewReasonCode?: ClinArcReviewReasonCode
  readonly reviewedBy?: string
  readonly reviewedAtIso?: string
  /** Total active review time recorded for this finding across all decisions, in milliseconds. */
  readonly reviewElapsedMs?: number
  /** Number of decisions recorded for this finding (later decisions supersede earlier ones). */
  readonly reviewDecisionCount?: number
}

export type ClinArcDispositionAction =
  'ACCEPT_CONFLICT' | 'DISMISS_FALSE_POSITIVE' | 'DEFER_WITH_NOTE' | 'RESOLVE_VERIFICATION'

/** Structured reasons a reviewer can attach to a decision. */
export const CLINARC_REVIEW_REASON_CODES = {
  ACCEPT_CONFLICT: ['CORRECTION_REQUIRED', 'CLARIFICATION_REQUIRED'],
  RESOLVE_VERIFICATION: ['VERIFIED_CONSISTENT', 'VERIFIED_INCONSISTENT'],
  DISMISS_FALSE_POSITIVE: [
    'EQUIVALENT_WORDING',
    'UNIT_OR_FORMAT_EQUIVALENT',
    'NOT_APPLICABLE_TO_DOCUMENT',
    'EXTRACTION_ERROR',
    'OTHER'
  ],
  DEFER_WITH_NOTE: ['NEEDS_SPONSOR_INPUT', 'NEEDS_MEDICAL_REVIEW', 'PENDING_AMENDMENT', 'OTHER']
} as const satisfies Record<ClinArcDispositionAction, readonly string[]>

export type ClinArcReviewReasonCode =
  (typeof CLINARC_REVIEW_REASON_CODES)[ClinArcDispositionAction][number]

/**
 * Content-free decision outcomes sent as usage counters: the action alone, or `ACTION.REASON`.
 * Bounded codes only, so a counter can never carry a note, quote or document text.
 */
export const CLINARC_DECISION_OUTCOME_CODES: readonly string[] = (
  Object.entries(CLINARC_REVIEW_REASON_CODES) as Array<[string, readonly string[]]>
).flatMap(([action, reasons]) => [action, ...reasons.map((reason) => `${action}.${reason}`)])

export const decisionOutcomeCode = (
  action: ClinArcDispositionAction,
  reasonCode: string | undefined
): string => (isReasonCodeAllowed(action, reasonCode) ? `${action}.${reasonCode}` : action)

export const isReasonCodeAllowed = (
  action: ClinArcDispositionAction,
  code: string | undefined
): code is ClinArcReviewReasonCode =>
  code !== undefined && (CLINARC_REVIEW_REASON_CODES[action] as readonly string[]).includes(code)

/** Whether each rule could run with the documents supplied. */
export interface ClinArcRuleCoverageRecord {
  readonly ruleId: string
  readonly category: string
  /** EVALUATED: all required documents present. PARTIAL: some comparisons impossible. */
  readonly status: 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED'
  readonly requiredRoles: ReadonlyArray<'PROTOCOL' | 'SOA' | 'ICF'>
  readonly missingRoles: ReadonlyArray<'PROTOCOL' | 'SOA' | 'ICF'>
  /** True when a required document parsed with degradation or failure. */
  readonly parseLimited: boolean
  readonly findingCount: number
}

export interface ClinArcParseDiagnostic {
  readonly documentId: string
  readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly status: 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly reasonCode: string
  readonly startPage: number
  readonly endPage: number
  readonly sectionHeading?: string
  readonly tableId?: string
  readonly message: string
}

export interface ClinArcDocumentPreviewSection {
  readonly pageNumber: number
  readonly heading: string
  readonly paragraphs: readonly string[]
}

export interface ClinArcDocumentPreviewTableCell {
  readonly colIndex: number
  readonly cellRef: string
  readonly text: string
  readonly bbox?: readonly [number, number, number, number]
}

export interface ClinArcDocumentPreviewTable {
  readonly tableId: string
  readonly pageNumber: number
  readonly headers: readonly string[]
  readonly rows: ReadonlyArray<{
    readonly rowIndex: number
    readonly cells: readonly ClinArcDocumentPreviewTableCell[]
  }>
  readonly footnotes: readonly string[]
}

export interface ClinArcDocumentPreviewModel {
  readonly documentId: string
  readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly fileName: string
  readonly filePath: string
  readonly sha256: string
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly sections: readonly ClinArcDocumentPreviewSection[]
  readonly tables: readonly ClinArcDocumentPreviewTable[]
}

export interface ClinArcPreCheckSnapshot {
  readonly selectedOutputDir?: string
  readonly sessionId: string
  readonly outputDir: string
  readonly rulePackVersion: string
  readonly rulePackSha256: string
  readonly parseBlindSpots: ReadonlyArray<{
    readonly documentId: string
    readonly role: 'PROTOCOL' | 'SOA' | 'ICF'
    readonly sha256: string
    readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  }>
  readonly findings: readonly ClinArcWorkbenchFinding[]
  readonly documentPreviews?: readonly ClinArcDocumentPreviewModel[]
  readonly sources?: readonly ClinArcSourceInputItem[]
  readonly ruleCoverage?: readonly ClinArcRuleCoverageRecord[]
  readonly parseDiagnostics?: readonly ClinArcParseDiagnostic[]
  readonly latestEventHash: string
  readonly eventCount?: number
}

export interface ClinArcRecordDispositionRequest {
  readonly sessionId: string
  readonly findingId: string
  readonly action: ClinArcDispositionAction
  readonly reasonCode?: ClinArcReviewReasonCode
  readonly rationale?: string
  readonly actorAlias: string
  /** Active review time for this decision, measured in the renderer, in milliseconds. */
  readonly elapsedMs?: number
}

export interface ClinArcExportOutcome {
  readonly outputDir: string
  readonly exportedFiles: readonly string[]
  readonly encryptedBundlePath?: string
  readonly keyDerivation?: 'scrypt-passphrase'
}

/** Reviewer and workspace defaults, stored per device in the app's data folder. */
export interface ClinArcSettings {
  readonly actorAlias: string
  readonly defaultOutputDir: string
  /** Send rule/status counters (no document content) to the licensing control plane. */
  readonly shareUsageCounters: boolean
}

export interface ClinArcSavedSessionSummary {
  readonly sessionId: string
  readonly outputDir: string
  readonly stateFilePath: string
  readonly updatedAtIso: string
  readonly findingCount: number
  readonly pendingCount: number
  readonly latestEventHash: string
  readonly roles: ReadonlyArray<'PROTOCOL' | 'SOA' | 'ICF'>
}

export interface ClinArcEvidenceVerificationOutcome {
  readonly valid: boolean
  readonly bundlePath: string
  readonly eventCount: number
  readonly latestEventHash: string
  readonly findingCount: number
  readonly parseBlindSpotCount: number
  readonly kdf: string
  readonly failureReason?: string
}

export type ClinArcEntitlementMode =
  'UNACTIVATED' | 'ACTIVE' | 'OFFLINE_GRACE' | 'EXPIRED_READ_ONLY'

export interface ClinArcLicenseAndRuleStatus {
  /**
   * LICENSED: this build has a control-plane origin and pinned signing key; seats are enforced.
   * EVALUATION: no licensing configured in this build; pre-checks run without a seat and signed
   * rule-pack updates are unavailable.
   */
  readonly licensingMode?: 'LICENSED' | 'EVALUATION'
  readonly entitlementMode: ClinArcEntitlementMode
  readonly entitledForPreCheck: boolean
  readonly readOnlyDegraded: boolean
  readonly controlPlaneOrigin: string
  readonly seatId?: string
  readonly subscriptionId?: string
  readonly subscriptionStatus?: 'trialing' | 'active' | 'past_due' | 'canceled'
  readonly seatsUsed?: number
  readonly maxSeats?: number
  readonly validUntilIso?: string
  readonly offlineGraceUntilIso?: string
  readonly graceRemainingHours?: number
  readonly activeRulePackVersion: string
  readonly activeRulePackSha256: string
  readonly rulePackRuleCount: number
  readonly rulePackSource: 'bundled' | 'hot-updated'
  readonly lastCheckedAtIso?: string
}

export interface ClinArcActivateSeatRequest {
  readonly activationCode: string
  readonly controlPlaneOrigin?: string
}

export interface ClinArcRulePackSyncOutcome {
  readonly updated: boolean
  readonly previousVersion: string
  readonly activeVersion: string
  readonly sha256: string
  readonly ruleCount: number
  readonly status: ClinArcLicenseAndRuleStatus
}

export interface ClinArcSlmStatus {
  readonly enabled: boolean
  readonly backend: 'local-llama-cpp' | 'self-hosted-vllm' | 'cloudflare-workers-ai-lora'
  readonly modelId: string
  readonly endpointUrl: string
  readonly reachable: boolean
  readonly autoManaged?: boolean
  readonly managedProcessState?: 'STOPPED' | 'STARTING' | 'RUNNING' | 'IDLE_EVICTED' | 'ERROR'
  readonly pid?: number | null
  readonly weightsVerified?: boolean
  readonly verifiedModelSha256?: string | null
  readonly lastError?: string | null
}

export interface ClinArcConfigureSlmRequest {
  readonly enabled: boolean
  readonly endpointUrl?: string
  readonly modelId?: string
  readonly autoManageProcess?: boolean
  readonly binaryPath?: string
  readonly ggufPath?: string
  readonly expectedSha256?: string
  readonly port?: number
  readonly idleTimeoutMs?: number
}

export interface ClinArcSlmDisambiguationOutcome {
  readonly findingId: string
  readonly state: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly note: string
  readonly usedLiveModel: boolean
  readonly slmProposedStatus?:
    'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE' | 'NO_CONFLICT'
  readonly quoteVerified: boolean
  readonly overrideBlocked: boolean
  readonly latencyMs?: number
  readonly fallbackReason?: string
}

export interface ClinArcBridgeApi {
  readonly sponsorDesign?: import('./sponsor-design').SponsorDesignBridge
  runPreCheck: (req: ClinArcRunPreCheckRequest) => Promise<ClinArcPreCheckSnapshot>
  recordDisposition: (req: ClinArcRecordDispositionRequest) => Promise<ClinArcPreCheckSnapshot>
  exportQaReport: (req: {
    sessionId: string
    actorAlias: string
    passphrase?: string
  }) => Promise<ClinArcExportOutcome>
  exportEdcDraft: (req: { sessionId: string; studyOid: string }) => Promise<ClinArcExportOutcome>
  revealOutputDir: (req: { sessionId: string }) => Promise<void>
  deleteSession: (req: { stateFilePath: string }) => Promise<readonly ClinArcSavedSessionSummary[]>
  pickEvidenceBundle: () => Promise<{
    readonly canceled: boolean
    readonly filePath: string | null
  }>
  getSettings: () => Promise<ClinArcSettings>
  updateSettings: (req: Partial<ClinArcSettings>) => Promise<ClinArcSettings>
  /** Opens the control plane's pricing page in the browser (licensed builds). */
  openPurchasePage: () => Promise<void>
  /** Opens the Stripe customer portal for this computer's subscription. */
  openBillingPortal: () => Promise<void>
  /** Subscribes to activation codes from clinarc://activate links; returns an unsubscribe. */
  onActivationLink: (listener: (activationCode: string) => void) => () => void
  /** Subscribes to progress of the running pre-check; returns an unsubscribe. */
  onRunProgress: (listener: (progress: ClinArcRunProgress) => void) => () => void
  pickClinicalFile: (req: {
    role: 'PROTOCOL' | 'SOA' | 'ICF'
  }) => Promise<{ readonly canceled: boolean; readonly filePath: string | null }>
  pickOutputDirectory: () => Promise<{
    readonly canceled: boolean
    readonly directoryPath: string | null
  }>
  listSessions: () => Promise<readonly ClinArcSavedSessionSummary[]>
  loadSession: (req: { stateFilePath: string }) => Promise<ClinArcPreCheckSnapshot>
  verifyEvidenceBundle: (req: {
    bundlePath: string
    passphrase: string
  }) => Promise<ClinArcEvidenceVerificationOutcome>
  getLicenseStatus: () => Promise<ClinArcLicenseAndRuleStatus>
  activateSeat: (req: ClinArcActivateSeatRequest) => Promise<ClinArcLicenseAndRuleStatus>
  refreshLicenseLease: (req?: { controlPlaneOrigin?: string }) => Promise<{
    readonly offlineFallback: boolean
    readonly status: ClinArcLicenseAndRuleStatus
  }>
  syncRulePackUpdate: (req?: {
    controlPlaneOrigin?: string
    targetVersion?: string
  }) => Promise<ClinArcRulePackSyncOutcome>
  getSlmStatus: () => Promise<ClinArcSlmStatus>
  configureSlm: (req: ClinArcConfigureSlmRequest) => Promise<ClinArcSlmStatus>
  disambiguateFinding: (req: {
    sessionId: string
    findingId: string
  }) => Promise<ClinArcSlmDisambiguationOutcome>
  resolveDroppedFilePath: (file: File) => string
}
