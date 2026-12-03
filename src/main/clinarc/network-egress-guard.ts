export interface NetworkEgressPolicyConfig {
  readonly offlinePreReviewOnly: boolean
  readonly allowedControlPlaneOrigins: readonly string[]
  readonly allowedModelGatewayOrigins: readonly string[]
}

export interface OutboundRequestDescriptor {
  readonly url: string
  readonly method: string
  readonly bodyPreview?: string
}

export interface EgressDecision {
  readonly allowed: boolean
  readonly reason: string
}

const SENSITIVE_CONTENT_LEAK_RE =
  /(?:\/Users\/|[A-Za-z]:\\|verbatimQuote|Informed\s+Consent\s+Form|Schedule\s+of\s+Activities)/i

export class ClinArcNetworkEgressGuard {
  readonly #config: NetworkEgressPolicyConfig

  constructor(
    config: NetworkEgressPolicyConfig = {
      offlinePreReviewOnly: true,
      allowedControlPlaneOrigins: [],
      allowedModelGatewayOrigins: []
    }
  ) {
    this.#config = config
  }

  evaluate(req: OutboundRequestDescriptor): EgressDecision {
    let parsed: URL
    try {
      parsed = new URL(req.url)
    } catch {
      return { allowed: false, reason: 'MALFORMED_URL' }
    }

    if (req.bodyPreview && SENSITIVE_CONTENT_LEAK_RE.test(req.bodyPreview)) {
      return { allowed: false, reason: 'BLOCKED_LOCAL_DOCUMENT_OR_PATH_LEAK' }
    }

    const isLoopback =
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '::1')

    if (isLoopback) {
      return { allowed: true, reason: 'LOCAL_LOOPBACK_ALLOWED' }
    }

    if (this.#config.offlinePreReviewOnly) {
      if (
        parsed.protocol === 'https:' &&
        this.#config.allowedControlPlaneOrigins.includes(parsed.origin)
      ) {
        return { allowed: true, reason: 'CONTROL_PLANE_ALLOWLIST' }
      }
      return { allowed: false, reason: 'OFFLINE_PRE_REVIEW_EGRESS_BLOCKED' }
    }

    if (
      parsed.protocol === 'https:' &&
      (this.#config.allowedControlPlaneOrigins.includes(parsed.origin) ||
        this.#config.allowedModelGatewayOrigins.includes(parsed.origin))
    ) {
      return { allowed: true, reason: 'EXPLICIT_HTTPS_ALLOWLIST' }
    }

    return { allowed: false, reason: 'UNLISTED_EXTERNAL_ORIGIN_BLOCKED' }
  }
}
