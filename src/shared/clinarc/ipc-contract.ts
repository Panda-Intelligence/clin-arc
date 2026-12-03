// Shared IPC contract between Electron main process, preload bridge, and ClinArc Review Workbench UI.

export const CLINARC_IPC_CHANNELS = {
  runPreCheck: 'clinarc:run-pre-check',
  recordDisposition: 'clinarc:record-disposition',
  exportQaReport: 'clinarc:export-qa-report',
  exportEdcDraft: 'clinarc:export-edc-draft'
} as const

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

export interface ClinArcWorkbenchFinding {
  readonly findingId: string
  readonly ruleId: string
  readonly state: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly summary: string
  readonly remediationGuidance: string
  readonly verbatimQuotes: readonly string[]
  readonly disposition?:
    | 'ACCEPT_CONFLICT'
    | 'DISMISS_FALSE_POSITIVE'
    | 'DEFER_WITH_NOTE'
    | 'RESOLVE_VERIFICATION'
  readonly reviewerRationale?: string
}

export interface ClinArcPreCheckSnapshot {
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
  readonly latestEventHash: string
}

export interface ClinArcRecordDispositionRequest {
  readonly sessionId: string
  readonly findingId: string
  readonly action:
    | 'ACCEPT_CONFLICT'
    | 'DISMISS_FALSE_POSITIVE'
    | 'DEFER_WITH_NOTE'
    | 'RESOLVE_VERIFICATION'
  readonly rationale?: string
  readonly actorAlias: string
}

export interface ClinArcExportOutcome {
  readonly outputDir: string
  readonly exportedFiles: readonly string[]
}

export interface ClinArcBridgeApi {
  runPreCheck: (req: ClinArcRunPreCheckRequest) => Promise<ClinArcPreCheckSnapshot>
  recordDisposition: (req: ClinArcRecordDispositionRequest) => Promise<ClinArcPreCheckSnapshot>
  exportQaReport: (req: { sessionId: string; actorAlias: string }) => Promise<ClinArcExportOutcome>
  exportEdcDraft: (req: { sessionId: string; studyOid: string }) => Promise<ClinArcExportOutcome>
}
