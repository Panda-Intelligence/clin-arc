// Structured Fact IR & Parse Status Lattice for ClinArc W2/W7 Parser (aligned with contracts.ts)

export type ClinicalDocumentRole = 'PROTOCOL' | 'SOA' | 'ICF' | 'OTHER'
export type ParseStatus = 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'

export type ParseIssueReasonCode =
  | 'SCANNED_PDF_LOW_TEXT_DENSITY'
  | 'LOW_OCR_CONFIDENCE'
  | 'CROSS_PAGE_HEADER_MISMATCH'
  | 'CROSS_PAGE_COLUMN_COUNT_MISMATCH'
  | 'CORRUPTED_TABLE_GRID'
  | 'UNRECOGNIZED_SCHEDULE_CELL'
  | 'DANGLING_FOOTNOTE_MARKER'
  | 'CORRUPTED_PARAGRAPH_STREAM'
  | 'EMPTY_OR_UNREADABLE_DOCUMENT'
  | 'UNREADABLE_TEXT_ENCODING'

export interface PageRange {
  readonly startPage: number
  readonly endPage: number
}

export interface ParseDiagnosticRecord {
  readonly status: 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly reasonCode: ParseIssueReasonCode
  readonly pageRange: PageRange
  readonly sectionHeading?: string
  readonly tableId?: string
  readonly message: string
}

export interface TableCoordinate {
  readonly tableId: string
  readonly rowIndex: number
  readonly colIndex: number
  readonly headerPath: readonly string[]
  readonly cellRef: string
}

export interface AnchorQuoteEvidence {
  readonly documentId: string
  readonly documentRole: ClinicalDocumentRole
  readonly versionId: string
  readonly sha256: string
  readonly pageNumber: number
  readonly sectionHeading?: string
  readonly tableId?: string
  readonly cellRef?: string
  readonly verbatimQuote: string
  readonly bbox?: readonly [number, number, number, number]
  readonly footnoteMarkers: readonly string[]
}

export type TimepointAnchorEvent =
  | 'SCREENING'
  | 'RANDOMIZATION'
  | 'ENROLLMENT'
  | 'FIRST_DOSE'
  | 'DOSE_ADMINISTRATION'
  | 'CYCLE_START'
  | 'END_OF_TREATMENT'
  | 'FOLLOW_UP'
  | 'UNSPECIFIED_ANCHOR'

export type TimepointDirection = 'BEFORE' | 'AT' | 'AFTER' | 'BIDIRECTIONAL'
export type TimepointUnit = 'MINUTES' | 'HOURS' | 'DAYS' | 'WEEKS' | 'MONTHS' | 'CYCLES'

export interface TimepointExpression {
  readonly rawText: string
  readonly visitLabel: string
  readonly anchorEvent: TimepointAnchorEvent
  readonly direction: TimepointDirection
  readonly nominalOffset: number
  readonly windowLower?: number
  readonly windowUpper?: number
  readonly unit: TimepointUnit
  readonly cyclePattern?: string
  readonly isConditional: boolean
  readonly conditionText?: string
  readonly footnoteTexts: readonly string[]
}

export interface BoundFootnote {
  readonly marker: string
  readonly text: string
  readonly isConditional: boolean
}

export interface AnchoredClinicalFact {
  readonly factId: string
  readonly category:
    | 'SOA_CELL_REQUIREMENT'
    | 'VISIT_WINDOW'
    | 'ELIGIBILITY_CRITERION'
    | 'ICF_PROCEDURE_DISCLOSURE'
    | 'PROTOCOL_STATEMENT'
    | 'PARTICIPANT_BURDEN'
    | 'SAMPLE_SIZE_ARMS'
  readonly procedureKey: string
  readonly procedureLabel: string
  readonly visitLabel?: string
  readonly operator?: '>=' | '<=' | '>' | '<' | '='
  readonly numericThreshold?: number
  readonly thresholdUnit?: string
  readonly expectedCount?: number
  readonly totalVisits?: number
  readonly bloodVolumeMl?: number
  readonly sampleSizeN?: number
  readonly armRatio?: string
  readonly armCount?: number
  readonly isInvasive?: boolean
  readonly requirementLevel: 'REQUIRED' | 'CONDITIONAL' | 'OPTIONAL' | 'NOT_SCHEDULED'
  readonly timepoint?: TimepointExpression
  readonly boundFootnotes: readonly BoundFootnote[]
  readonly unresolvedFootnoteMarkers: readonly string[]
  readonly parseStatus: ParseStatus
  readonly evidence: AnchorQuoteEvidence
}

export interface DocumentFactIrBundle {
  readonly documentId: string
  readonly documentRole: ClinicalDocumentRole
  readonly versionId: string
  readonly sha256: string
  readonly parseStatus: ParseStatus
  readonly canEvaluateAsComplete: boolean
  readonly facts: readonly AnchoredClinicalFact[]
  readonly diagnostics: readonly ParseDiagnosticRecord[]
}

const SEVERITY: Record<ParseStatus, number> = {
  PARSED_CLEAN: 0,
  PARSE_DEGRADED: 1,
  PARSE_FAILED: 2
}

export function mergeParseStatuses(statuses: readonly ParseStatus[]): ParseStatus {
  let worst: ParseStatus = 'PARSED_CLEAN'
  for (const st of statuses) {
    if (SEVERITY[st] > SEVERITY[worst]) worst = st
  }
  return worst
}
