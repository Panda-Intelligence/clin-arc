// Versioned Rule DSL AST, Checksum Verifier, Synonym Lexicon Schema, and Day-1 Zero-Training Disambiguator Port

export type RuleCategory =
  | 'VISIT_WINDOW_CONSISTENCY'
  | 'SOA_BODY_PROCEDURE_CONSISTENCY'
  | 'SOA_FOOTNOTE_COMPLETENESS'
  | 'ICF_VISIT_BURDEN_CONSISTENCY'
  | 'ICF_INVASIVE_PROCEDURE_CONSISTENCY'
  | 'SAMPLE_SIZE_ARMS_CONSISTENCY'
  | 'INCLUSION_EXCLUSION_ALIGNMENT'
  | 'PARSE_INTEGRITY_GATE'

export const ALL_RULE_CATEGORIES: readonly RuleCategory[] = [
  'VISIT_WINDOW_CONSISTENCY',
  'SOA_BODY_PROCEDURE_CONSISTENCY',
  'SOA_FOOTNOTE_COMPLETENESS',
  'ICF_VISIT_BURDEN_CONSISTENCY',
  'ICF_INVASIVE_PROCEDURE_CONSISTENCY',
  'SAMPLE_SIZE_ARMS_CONSISTENCY',
  'INCLUSION_EXCLUSION_ALIGNMENT',
  'PARSE_INTEGRITY_GATE'
] as const

/** Category of each rule in the bundled core pack, keyed by rule ID. */
export const CORE_RULE_CATEGORIES: Readonly<Record<string, RuleCategory>> = {
  'CA-PARSE-GATE-001': 'PARSE_INTEGRITY_GATE',
  'CA-VISIT-WINDOW-002': 'VISIT_WINDOW_CONSISTENCY',
  'CA-SOA-FOOTNOTE-003': 'SOA_FOOTNOTE_COMPLETENESS',
  'CA-ICF-INVASIVE-004': 'ICF_INVASIVE_PROCEDURE_CONSISTENCY',
  'CA-ELIGIBILITY-005': 'INCLUSION_EXCLUSION_ALIGNMENT',
  'CA-SOA-BODY-FREQ-006': 'SOA_BODY_PROCEDURE_CONSISTENCY',
  'CA-ICF-BURDEN-007': 'ICF_VISIT_BURDEN_CONSISTENCY',
  'CA-SAMPLE-SIZE-ARMS-008': 'SAMPLE_SIZE_ARMS_CONSISTENCY'
}

export type FindingState = 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
export type ParseStatus = 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'

export type RuleComparator =
  | 'VISIT_WINDOW_MATCH'
  | 'SOA_BODY_FREQUENCY_MATCH'
  | 'PROCEDURE_PRESENCE_AND_FOOTNOTE'
  | 'ICF_VISIT_BURDEN_MATCH'
  | 'ICF_INVASIVE_DISCLOSURE'
  | 'SAMPLE_SIZE_ARMS_MATCH'
  | 'THRESHOLD_OPERATOR_MATCH'
  | 'PARSE_INTEGRITY_CHECK'

export interface RuleAstDefinition {
  readonly ruleId: string
  readonly rulePackVersion: string
  readonly category: RuleCategory
  readonly severity: 'CRITICAL' | 'MAJOR' | 'MINOR'
  readonly title: string
  readonly description: string
  readonly leftRole: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly rightRole: 'PROTOCOL' | 'SOA' | 'ICF'
  readonly comparator: RuleComparator
  readonly remediationGuidance: string
}

export interface VersionedRulePack {
  readonly packId: string
  readonly rulePackVersion: string
  readonly synonyms?: Readonly<Record<string, readonly string[]>>
  readonly rules: readonly RuleAstDefinition[]
}

export interface DisambiguationCandidate {
  readonly leftText: string
  readonly rightText: string
  readonly contextCategory: RuleCategory
}

export interface SemanticDisambiguatorPort {
  readonly isEnabled: boolean
  disambiguate(input: DisambiguationCandidate): {
    readonly state: 'NEEDS_HUMAN_VERIFICATION'
    readonly note: string
  }
}

// Day-1 zero-training default (§4.1②): never invokes any SLM, routes ambiguous phrasing to human review.
export class NoopDisambiguator implements SemanticDisambiguatorPort {
  readonly isEnabled = false
  disambiguate(input: DisambiguationCandidate): {
    readonly state: 'NEEDS_HUMAN_VERIFICATION'
    readonly note: string
  } {
    return {
      state: 'NEEDS_HUMAN_VERIFICATION',
      note: `Day-1 deterministic mode: semantic nuance in ${input.contextCategory} routed to human reviewer.`
    }
  }
}
