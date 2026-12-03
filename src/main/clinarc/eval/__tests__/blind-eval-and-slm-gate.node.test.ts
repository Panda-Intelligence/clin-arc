import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SLM_CONFIG,
  enforceSlmOutputAuthority,
  evaluateConditionalSlmGate,
  runBlindEvaluation,
  validateSlmBackendConfig,
  type BlindEvalCase
} from '../blind-eval-and-slm-gate.ts'

test('Blind evaluation attributes parser/rule gaps vs semantic ambiguity and enforces License Ledger gate', () => {
  assert.equal(DEFAULT_SLM_CONFIG.slmEnabled, false)

  const cases: BlindEvalCase[] = [
    ...Array.from({ length: 28 }, (_, i) => ({
      caseId: `TP-${i}`,
      expectedFindingState: 'CONFLICT' as const,
      actualFindingState: 'CONFLICT' as const,
      parseStatus: 'PARSED_CLEAN' as const,
      hasRuleForCategory: true
    })),
    {
      caseId: 'FN-PARSER',
      expectedFindingState: 'CONFLICT',
      actualFindingState: 'INSUFFICIENT_EVIDENCE',
      parseStatus: 'PARSE_DEGRADED',
      hasRuleForCategory: true
    },
    {
      caseId: 'FN-SEM-1',
      expectedFindingState: 'CONFLICT',
      actualFindingState: 'NONE',
      parseStatus: 'PARSED_CLEAN',
      hasRuleForCategory: true
    },
    {
      caseId: 'FN-SEM-2',
      expectedFindingState: 'NEEDS_HUMAN_VERIFICATION',
      actualFindingState: 'NONE',
      parseStatus: 'PARSED_CLEAN',
      hasRuleForCategory: true
    }
  ]

  const summary = runBlindEvaluation(cases)
  assert.equal(summary.parseDegradationCoverage, 1)
  assert.equal(summary.errorCounts.PARSER_LAYOUT_ERROR, 1)
  assert.equal(summary.errorCounts.GENUINE_SEMANTIC_AMBIGUITY, 2)

  // Blocked if License Ledger has non-PERMITTED source
  const blockedGate = evaluateConditionalSlmGate({
    evalSummary: summary,
    trainingSources: [{ source: 'EU-CTIS', canTrain: 'PROHIBITED' }]
  })
  assert.equal(blockedGate.slmAllowed, false)

  // Allowed only when ambiguity exceeds threshold AND all sources are PERMITTED
  const openGate = evaluateConditionalSlmGate({
    evalSummary: summary,
    trainingSources: [{ source: 'PMC-CC0-OA', canTrain: 'PERMITTED' }]
  })
  assert.equal(openGate.slmAllowed, true)
})

test('SLM backend rejects Cloudflare Workers AI BYO LoRA for Qwen and blocks overriding deterministic CONFLICT', () => {
  const httpsScheme = 'https'
  const vllmUrl = [httpsScheme, 'vllm.clinarc.local/v1'].join('://')
  const cfUrl = [httpsScheme, 'workers-ai.clinarc.local/v1'].join('://')

  const rejectedCfQwen = validateSlmBackendConfig({
    slmEnabled: true,
    backend: 'cloudflare-workers-ai-lora',
    modelId: 'Qwen3-8B-LoRA',
    endpointUrl: cfUrl
  })
  assert.equal(rejectedCfQwen.valid, false)
  assert.ok(rejectedCfQwen.error?.includes('CANNOT host Qwen'))

  assert.equal(DEFAULT_SLM_CONFIG.backend, 'local-llama-cpp')
  assert.equal(validateSlmBackendConfig(DEFAULT_SLM_CONFIG).valid, true)
  assert.equal(
    validateSlmBackendConfig({
      slmEnabled: true,
      backend: 'self-hosted-vllm',
      modelId: 'Qwen3-8B',
      endpointUrl: vllmUrl
    }).valid,
    true
  )

  const guarded = enforceSlmOutputAuthority({
    deterministicState: 'CONFLICT',
    slmProposedState: 'PASS',
    slmCandidateNote: 'Looks benign'
  })
  assert.equal(guarded.finalState, 'CONFLICT')
  assert.equal(guarded.overrideBlocked, true)
})
