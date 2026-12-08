// Release-time licensing configuration, injected by electron-vite from environment variables at
// build time (see .env.example). A build without both values is an evaluation build: pre-checks run
// without a seat, and seat activation and signed rule-pack updates are disabled.

export interface ClinArcBuildConfig {
  readonly controlPlaneOrigin?: string
  readonly rulePackPublicKeyPem?: string
}

export function readBuildConfig(env: Record<string, string | undefined>): ClinArcBuildConfig {
  const origin = env.MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN?.trim()
  // PEM newlines are commonly escaped in .env files.
  const key = env.MAIN_VITE_CLINARC_PUBLIC_KEY_PEM?.trim().replace(/\\n/g, '\n')
  return {
    ...(origin ? { controlPlaneOrigin: origin } : {}),
    ...(key ? { rulePackPublicKeyPem: key } : {})
  }
}

export function licensingModeOf(config: ClinArcBuildConfig): 'LICENSED' | 'EVALUATION' {
  if (!config.controlPlaneOrigin || !config.rulePackPublicKeyPem) return 'EVALUATION'
  const url = new URL(config.controlPlaneOrigin)
  if (url.protocol !== 'https:') {
    throw new Error('MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN must be an https:// origin.')
  }
  return 'LICENSED'
}
