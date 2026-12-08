import type {
  DisambiguationCandidate,
  SemanticDisambiguatorPort
} from '../../../shared/clinarc/rule-dsl.ts'
import {
  DEFAULT_SLM_CONFIG,
  enforceSlmOutputAuthority,
  validateSlmBackendConfig,
  type SlmBackendConfig
} from '../eval/blind-eval-and-slm-gate.ts'
import { verifyVerbatimPdfQuote, type QuoteMatchKind } from './pdf-quote-verifier.ts'

const SLM_SYSTEM_PROMPT =
  'You are ClinArc-SLM, a local-first deterministic clinical document Fact IR extractor and ' +
  'consistency verifier. Output strictly valid JSON with keys: status ' +
  '("CONFLICT" | "NEEDS_HUMAN_VERIFICATION" | "INSUFFICIENT_EVIDENCE" | "NO_CONFLICT"), ' +
  'leftQuote, rightQuote, rationale. Every leftQuote and rightQuote MUST be a verbatim substring ' +
  'of the provided source text.'

export interface SlmDisambiguationResult {
  readonly state: 'NEEDS_HUMAN_VERIFICATION'
  readonly note: string
  readonly usedLiveModel: boolean
  readonly slmProposedStatus?:
    'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE' | 'NO_CONFLICT'
  readonly quoteVerified: boolean
  readonly leftQuoteMatchKind?: QuoteMatchKind
  readonly rightQuoteMatchKind?: QuoteMatchKind
  readonly overrideBlocked: boolean
  readonly latencyMs?: number
  readonly fallbackReason?: string
}

export interface DisambiguatorDeps {
  readonly fetchFn?: typeof fetch
  readonly timeoutMs?: number
}

// Conditional local llama.cpp / self-hosted vLLM disambiguator adapter (disabled by default)
export class LlamaCppOrVllmDisambiguator implements SemanticDisambiguatorPort {
  readonly #config: SlmBackendConfig
  readonly #fetchFn: typeof fetch
  readonly #timeoutMs: number

  constructor(config: SlmBackendConfig = DEFAULT_SLM_CONFIG, deps: DisambiguatorDeps = {}) {
    const check = validateSlmBackendConfig(config)
    if (!check.valid) {
      throw new Error(check.error)
    }
    this.#config = config
    this.#fetchFn = deps.fetchFn ?? globalThis.fetch
    this.#timeoutMs = deps.timeoutMs ?? 15_000
  }

  get isEnabled(): boolean {
    return this.#config.slmEnabled
  }

  get config(): SlmBackendConfig {
    return this.#config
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

  async checkHealth(): Promise<boolean> {
    if (!this.#config.slmEnabled) return false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(this.#timeoutMs, 3_000))
    try {
      const origin = new URL(this.#config.endpointUrl).origin
      const resp = await this.#fetchFn(`${origin}/health`, {
        method: 'GET',
        signal: controller.signal
      })
      return resp.ok
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  async disambiguateAsync(input: DisambiguationCandidate): Promise<SlmDisambiguationResult> {
    if (!this.#config.slmEnabled) {
      return {
        state: 'NEEDS_HUMAN_VERIFICATION',
        note: `SLM disabled (fail-closed): ${input.contextCategory} routed to human reviewer.`,
        usedLiveModel: false,
        quoteVerified: false,
        overrideBlocked: false
      }
    }

    const endpoint = `${this.#config.endpointUrl.replace(/\/+$/, '')}/chat/completions`
    const userPrompt =
      `Compare the two clinical excerpts under category ${input.contextCategory} and return strictly valid JSON.\n\n` +
      `[LEFT_EXCERPT]\n${input.leftText}\n\n` +
      `[RIGHT_EXCERPT]\n${input.rightText}`

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs)
    const startedAt = Date.now()

    try {
      const resp = await this.#fetchFn(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.#config.modelId,
          temperature: 0,
          max_tokens: 384,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SLM_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt }
          ]
        })
      })

      const latencyMs = Date.now() - startedAt
      if (!resp.ok) {
        return {
          state: 'NEEDS_HUMAN_VERIFICATION',
          note: `SLM HTTP ${resp.status} (fail-closed): ${input.contextCategory} routed to human reviewer.`,
          usedLiveModel: false,
          quoteVerified: false,
          overrideBlocked: false,
          latencyMs,
          fallbackReason: `HTTP_${resp.status}`
        }
      }

      const body = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>
      }
      const rawContent = body.choices?.[0]?.message?.content?.trim() ?? ''
      let parsed: Record<string, unknown>
      try {
        const obj = JSON.parse(rawContent)
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          throw new Error('non-object JSON')
        }
        parsed = obj as Record<string, unknown>
      } catch {
        return {
          state: 'NEEDS_HUMAN_VERIFICATION',
          note: `SLM malformed JSON (fail-closed): ${input.contextCategory} routed to human reviewer.`,
          usedLiveModel: true,
          quoteVerified: false,
          overrideBlocked: false,
          latencyMs,
          fallbackReason: 'INVALID_JSON'
        }
      }

      const rawStatus =
        typeof parsed.status === 'string' ? parsed.status : 'NEEDS_HUMAN_VERIFICATION'
      const validStatuses = new Set([
        'CONFLICT',
        'NEEDS_HUMAN_VERIFICATION',
        'INSUFFICIENT_EVIDENCE',
        'NO_CONFLICT'
      ])
      const slmProposedStatus = (
        validStatuses.has(rawStatus) ? rawStatus : 'NEEDS_HUMAN_VERIFICATION'
      ) as 'CONFLICT' | 'NEEDS_HUMAN_VERIFICATION' | 'INSUFFICIENT_EVIDENCE' | 'NO_CONFLICT'

      const leftQuote = typeof parsed.leftQuote === 'string' ? parsed.leftQuote.trim() : ''
      const rightQuote = typeof parsed.rightQuote === 'string' ? parsed.rightQuote.trim() : ''
      const rationale = typeof parsed.rationale === 'string' ? parsed.rationale.trim() : ''

      const leftCheck = verifyVerbatimPdfQuote(leftQuote, input.leftText)
      const rightCheck = verifyVerbatimPdfQuote(rightQuote, input.rightText)
      const quoteVerified = leftCheck.verified && rightCheck.verified

      const mappedAuthorityProposal =
        slmProposedStatus === 'NO_CONFLICT'
          ? 'PASS'
          : slmProposedStatus === 'CONFLICT'
            ? 'CONFLICT'
            : 'NEEDS_HUMAN_VERIFICATION'

      const guarded = enforceSlmOutputAuthority({
        deterministicState: 'NEEDS_HUMAN_VERIFICATION',
        slmProposedState: mappedAuthorityProposal,
        slmCandidateNote: quoteVerified
          ? `[${this.#config.backend}:${this.#config.modelId}] (${slmProposedStatus}) ${rationale || 'Advisory comparison ready for human verification.'}`
          : `[${this.#config.backend}:${this.#config.modelId}] Unverified quote (fail-closed): routed to human reviewer.`
      })

      return {
        state: 'NEEDS_HUMAN_VERIFICATION',
        note: guarded.note,
        usedLiveModel: true,
        slmProposedStatus,
        quoteVerified,
        leftQuoteMatchKind: leftCheck.matchKind,
        rightQuoteMatchKind: rightCheck.matchKind,
        overrideBlocked: guarded.overrideBlocked,
        latencyMs,
        fallbackReason: quoteVerified ? undefined : 'UNVERIFIED_QUOTE'
      }
    } catch (err) {
      const latencyMs = Date.now() - startedAt
      const reason = err instanceof Error ? err.name || err.message : 'FETCH_ERROR'
      return {
        state: 'NEEDS_HUMAN_VERIFICATION',
        note: `SLM unreachable (${reason}, fail-closed): ${input.contextCategory} routed to human reviewer.`,
        usedLiveModel: false,
        quoteVerified: false,
        overrideBlocked: false,
        latencyMs,
        fallbackReason: reason
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
