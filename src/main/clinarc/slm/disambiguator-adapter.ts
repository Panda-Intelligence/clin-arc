import type { DisambiguationCandidate, SemanticDisambiguatorPort } from '../../../shared/clinarc/rule-dsl.ts'
import {
  DEFAULT_SLM_CONFIG,
  enforceSlmOutputAuthority,
  validateSlmBackendConfig,
  type SlmBackendConfig
} from '../eval/blind-eval-and-slm-gate.ts'

// Conditional local llama.cpp / self-hosted vLLM disambiguator adapter (disabled by default)
export class LlamaCppOrVllmDisambiguator implements SemanticDisambiguatorPort {
  readonly #config: SlmBackendConfig

  constructor(config: SlmBackendConfig = DEFAULT_SLM_CONFIG) {
    const check = validateSlmBackendConfig(config)
    if (!check.valid) {
      throw new Error(check.error)
    }
    this.#config = config
  }

  get isEnabled(): boolean {
    return this.#config.slmEnabled
  }

  disambiguate(input: DisambiguationCandidate): {
    readonly state: 'NEEDS_HUMAN_VERIFICATION'
    readonly note: string
  } {
    if (!this.#config.slmEnabled) {
      return {
        state: 'NEEDS_HUMAN_VERIFICATION',
        note: `SLM disabled (fail-closed): ${input.contextCategory} routed to human reviewer.`
      }
    }

    const guarded = enforceSlmOutputAuthority({
      deterministicState: 'NEEDS_HUMAN_VERIFICATION',
      slmProposedState: 'NEEDS_HUMAN_VERIFICATION',
      slmCandidateNote: `[${this.#config.backend}:${this.#config.modelId}] Candidate anchor nuance between "${input.leftText.slice(0, 48)}" and "${input.rightText.slice(0, 48)}" flagged for human confirmation.`
    })

    return {
      state: 'NEEDS_HUMAN_VERIFICATION',
      note: guarded.note
    }
  }
}
