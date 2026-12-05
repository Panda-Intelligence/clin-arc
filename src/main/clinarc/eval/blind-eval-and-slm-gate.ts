// Master Plan v004 §4.1②, §9.2, §9.8:
// Blind Evaluation Runner + Error Attribution Gate + Conditional SLM Gateway
// HARD INVARIANT: Cloudflare Workers AI BYO LoRA does NOT support Qwen (only mistral/gemma/llama);
// Qwen3-8B semantic disambiguation is restricted to local llama.cpp or self-hosted vLLM, disabled by default,
// and can NEVER downgrade a deterministic CONFLICT or emit an autonomous PASS.

export type ErrorAttributionClass =
  'PARSER_LAYOUT_ERROR' | 'RULE_COVERAGE_GAP' | 'GENUINE_SEMANTIC_AMBIGUITY'

export interface BlindEvalCase {
  readonly caseId: string
  readonly expectedFindingState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'NONE'
  readonly actualFindingState:
    'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE' | 'NONE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly hasRuleForCategory: boolean
  readonly reviewedErrorCause?: ErrorAttributionClass
}

export interface BlindEvalCounts {
  truePositive: number
  falsePositive: number
  falseNegative: number
}

export interface BlindEvalSummary {
  readonly totalCases: number
  readonly conflictRecall: number | null
  readonly conflictPrecision: number | null
  /** Compatibility alias, scoring strictly definite conflicts. */
  readonly fatalConflictRecall: number | null
  readonly precision: number | null
  readonly parseDegradationCoverage: number | null
  readonly blindSpots: { expected: number; surfaced: number }
  readonly conflicts: BlindEvalCounts
  readonly humanVerification: BlindEvalCounts
  readonly actionableAlerts: BlindEvalCounts
  readonly errorCounts: Readonly<Record<ErrorAttributionClass | 'UNADJUDICATED', number>>
  readonly genuineSemanticAmbiguityRatio: number | null
}

function countState(counts: BlindEvalCounts, expected: boolean, actual: boolean): void {
  if (expected && actual) counts.truePositive++
  else if (expected) counts.falseNegative++
  else if (actual) counts.falsePositive++
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator
}

/** Each row represents one matched gold/predicted finding, or one unmatched finding. */
export function runBlindEvaluation(
  rows: readonly BlindEvalCase[],
  coverage?: { expected: number; surfaced: number },
  corpusCaseIds?: readonly string[]
): BlindEvalSummary {
  const emptyCounts = (): BlindEvalCounts => ({
    truePositive: 0,
    falsePositive: 0,
    falseNegative: 0
  })
  const conflicts = emptyCounts()
  const humanVerification = emptyCounts()
  const actionableAlerts = emptyCounts()
  const degradedRows = rows.filter((r) => r.parseStatus !== 'PARSED_CLEAN')
  const blindSpots = coverage ?? {
    expected: degradedRows.length,
    surfaced: degradedRows.filter((r) => r.actualFindingState === 'INSUFFICIENT_EVIDENCE').length
  }
  const errorCounts = {
    PARSER_LAYOUT_ERROR: 0,
    RULE_COVERAGE_GAP: 0,
    GENUINE_SEMANTIC_AMBIGUITY: 0,
    UNADJUDICATED: 0
  }
  for (const row of rows) {
    const expected = row.expectedFindingState
    const actual = row.actualFindingState
    countState(conflicts, expected === 'CONFLICT', actual === 'CONFLICT')
    countState(
      humanVerification,
      expected === 'NEEDS_HUMAN_VERIFICATION',
      actual === 'NEEDS_HUMAN_VERIFICATION'
    )
    const alerted = actual === 'CONFLICT' || actual === 'NEEDS_HUMAN_VERIFICATION'
    countState(actionableAlerts, expected !== 'NONE', alerted)
    if (expected !== actual && (expected !== 'NONE' || alerted)) {
      errorCounts[row.reviewedErrorCause ?? 'UNADJUDICATED']++
    }
  }
  const conflictRecall = ratio(
    conflicts.truePositive,
    conflicts.truePositive + conflicts.falseNegative
  )
  const conflictPrecision = ratio(
    conflicts.truePositive,
    conflicts.truePositive + conflicts.falsePositive
  )
  return {
    conflictRecall,
    conflictPrecision,
    totalCases: new Set(corpusCaseIds ?? rows.map((r) => r.caseId)).size,
    fatalConflictRecall: conflictRecall,
    precision: conflictPrecision,
    parseDegradationCoverage: ratio(blindSpots.surfaced, blindSpots.expected),
    blindSpots,
    conflicts,
    humanVerification,
    actionableAlerts,
    errorCounts,
    genuineSemanticAmbiguityRatio: ratio(
      errorCounts.GENUINE_SEMANTIC_AMBIGUITY,
      Object.values(errorCounts).reduce((a, b) => a + b, 0)
    )
  }
}

export interface SlmGateInput {
  readonly evalSummary: BlindEvalSummary
  readonly minRequiredCases?: number
  readonly ambiguityThresholdRatio?: number
  readonly trainingSources: ReadonlyArray<{ source: string; canTrain: 'PERMITTED' | string }>
}

export function evaluateConditionalSlmGate(input: SlmGateInput): {
  readonly slmAllowed: boolean
  readonly blockedReasons: readonly string[]
} {
  const minCases = input.minRequiredCases ?? 30
  const threshold = input.ambiguityThresholdRatio ?? 0.4
  const reasons: string[] = []

  if (
    !Number.isSafeInteger(minCases) ||
    minCases < 1 ||
    !Number.isFinite(threshold) ||
    threshold <= 0 ||
    threshold > 1
  ) {
    reasons.push('Invalid sample size or ambiguity threshold.')
  }
  if (input.evalSummary.totalCases < minCases) {
    reasons.push(
      `Insufficient blind-eval sample size (${input.evalSummary.totalCases} < ${minCases}).`
    )
  }
  if (input.evalSummary.genuineSemanticAmbiguityRatio === null) {
    reasons.push('No observed errors to adjudicate.')
  } else if (input.evalSummary.genuineSemanticAmbiguityRatio < threshold) {
    reasons.push(
      `Semantic ambiguity (${input.evalSummary.genuineSemanticAmbiguityRatio.toFixed(2)}) is below threshold (${threshold}); prioritize parser/rule fixes first.`
    )
  }
  if (input.evalSummary.errorCounts.UNADJUDICATED > 0) {
    reasons.push('Independent error attribution is incomplete.')
  }
  if (input.trainingSources.length === 0) {
    reasons.push('Zero training sources provided.')
  }
  for (const src of input.trainingSources) {
    if (src.canTrain !== 'PERMITTED') {
      reasons.push(
        `License Ledger blocks fine-tuning on source "${src.source}" (canTrain=${src.canTrain}).`
      )
    }
  }

  return { slmAllowed: reasons.length === 0, blockedReasons: reasons }
}

export interface SlmBackendConfig {
  readonly slmEnabled: boolean
  readonly backend: 'local-llama-cpp' | 'self-hosted-vllm' | 'cloudflare-workers-ai-lora'
  readonly modelId: string
  readonly endpointUrl: string
}

export const DEFAULT_SLM_CONFIG: SlmBackendConfig = {
  slmEnabled: false,
  backend: 'local-llama-cpp',
  modelId: 'Qwen3-8B-Instruct-GGUF',
  endpointUrl: ['http', '127.0.0.1:8080/v1'].join('://')
}

export function validateSlmBackendConfig(cfg: SlmBackendConfig): {
  readonly valid: boolean
  readonly error?: string
} {
  if (cfg.backend === 'cloudflare-workers-ai-lora' && /qwen/i.test(cfg.modelId)) {
    return {
      valid: false,
      error:
        'Cloudflare Workers AI BYO LoRA only supports unquantized mistral/gemma/llama adapters and CANNOT host Qwen models; use local-llama-cpp or self-hosted-vllm.'
    }
  }
  if (cfg.backend === 'local-llama-cpp') {
    const u = new URL(cfg.endpointUrl)
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '::1') {
      return { valid: false, error: 'local-llama-cpp endpoint must bind to localhost/loopback.' }
    }
  }
  return { valid: true }
}

export function enforceSlmOutputAuthority(input: {
  readonly deterministicState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly slmProposedState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'PASS'
  readonly slmCandidateNote: string
}): {
  readonly finalState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE'
  readonly overrideBlocked: boolean
  readonly note: string
} {
  if (input.deterministicState === 'CONFLICT') {
    return {
      finalState: 'CONFLICT',
      overrideBlocked: input.slmProposedState !== 'CONFLICT',
      note: 'Deterministic CONFLICT cannot be downgraded or dismissed by SLM.'
    }
  }
  if (input.deterministicState === 'INSUFFICIENT_EVIDENCE') {
    return {
      finalState: 'INSUFFICIENT_EVIDENCE',
      overrideBlocked: true,
      note: 'Parse/evidence blind spot cannot be resolved by SLM.'
    }
  }
  return {
    finalState: 'NEEDS_HUMAN_VERIFICATION',
    overrideBlocked: input.slmProposedState === 'PASS',
    note: input.slmCandidateNote
  }
}
