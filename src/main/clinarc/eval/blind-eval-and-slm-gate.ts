// Master Plan v004 §4.1②, §9.2, §9.8:
// Blind Evaluation Runner + Error Attribution Gate + Conditional SLM Gateway
// HARD INVARIANT: Cloudflare Workers AI BYO LoRA does NOT support Qwen (only mistral/gemma/llama);
// Qwen3-8B semantic disambiguation is restricted to local llama.cpp or self-hosted vLLM, disabled by default,
// and can NEVER downgrade a deterministic CONFLICT or emit an autonomous PASS.

export type ErrorAttributionClass =
  | 'PARSER_LAYOUT_ERROR'
  | 'RULE_COVERAGE_GAP'
  | 'GENUINE_SEMANTIC_AMBIGUITY'

export interface BlindEvalCase {
  readonly caseId: string
  readonly expectedFindingState: 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'NONE'
  readonly actualFindingState:
    | 'CONFLICT'
    | 'NEEDS_HUMAN_VERIFICATION'
    | 'INSUFFICIENT_EVIDENCE'
    | 'NONE'
  readonly parseStatus: 'PARSED_CLEAN' | 'PARSE_DEGRADED' | 'PARSE_FAILED'
  readonly hasRuleForCategory: boolean
}

export interface BlindEvalSummary {
  readonly totalCases: number
  readonly fatalConflictRecall: number
  readonly precision: number
  readonly parseDegradationCoverage: number
  readonly errorCounts: Readonly<Record<ErrorAttributionClass, number>>
  readonly genuineSemanticAmbiguityRatio: number
}

export function runBlindEvaluation(cases: readonly BlindEvalCase[]): BlindEvalSummary {
  let tp = 0
  let fp = 0
  let fn = 0
  let degradedTotal = 0
  let degradedSurfaced = 0
  const errorCounts: Record<ErrorAttributionClass, number> = {
    PARSER_LAYOUT_ERROR: 0,
    RULE_COVERAGE_GAP: 0,
    GENUINE_SEMANTIC_AMBIGUITY: 0
  }

  for (const c of cases) {
    if (c.parseStatus !== 'PARSED_CLEAN') {
      degradedTotal += 1
      if (c.actualFindingState === 'INSUFFICIENT_EVIDENCE') degradedSurfaced += 1
    }

    const expectedPositive = c.expectedFindingState !== 'NONE'
    const actualPositive =
      c.actualFindingState === 'CONFLICT' || c.actualFindingState === 'NEEDS_HUMAN_VERIFICATION'

    if (expectedPositive && actualPositive) {
      tp += 1
    } else if (!expectedPositive && actualPositive) {
      fp += 1
      errorCounts.GENUINE_SEMANTIC_AMBIGUITY += 1
    } else if (expectedPositive && !actualPositive) {
      fn += 1
      if (c.parseStatus !== 'PARSED_CLEAN') {
        errorCounts.PARSER_LAYOUT_ERROR += 1
      } else if (!c.hasRuleForCategory) {
        errorCounts.RULE_COVERAGE_GAP += 1
      } else {
        errorCounts.GENUINE_SEMANTIC_AMBIGUITY += 1
      }
    }
  }

  const totalErrors =
    errorCounts.PARSER_LAYOUT_ERROR +
    errorCounts.RULE_COVERAGE_GAP +
    errorCounts.GENUINE_SEMANTIC_AMBIGUITY

  return {
    totalCases: cases.length,
    fatalConflictRecall: tp + fn === 0 ? 1 : tp / (tp + fn),
    precision: tp + fp === 0 ? 1 : tp / (tp + fp),
    parseDegradationCoverage: degradedTotal === 0 ? 1 : degradedSurfaced / degradedTotal,
    errorCounts,
    genuineSemanticAmbiguityRatio:
      totalErrors === 0 ? 0 : errorCounts.GENUINE_SEMANTIC_AMBIGUITY / totalErrors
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

  if (input.evalSummary.totalCases < minCases) {
    reasons.push(
      `Insufficient blind-eval sample size (${input.evalSummary.totalCases} < ${minCases}).`
    )
  }
  if (input.evalSummary.genuineSemanticAmbiguityRatio < threshold) {
    reasons.push(
      `Semantic ambiguity (${input.evalSummary.genuineSemanticAmbiguityRatio.toFixed(2)}) is below threshold (${threshold}); prioritize parser/rule fixes first.`
    )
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
