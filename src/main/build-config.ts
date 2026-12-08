// Release-time licensing configuration, injected by electron-vite from environment variables at
// build time (see .env.example). A build without a signing key is an evaluation build: pre-checks
// run without a seat, and seat activation and signed rule-pack updates are disabled.

import { createPublicKey } from 'node:crypto'

/** Control plane used by licensed builds unless a build overrides it. */
export const CLINARC_LICENSED_ORIGIN = 'https://app.clinarc.io'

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

/**
 * LICENSED when a signing key is configured. The key must be an Ed25519 public key and the
 * origin (default {@link CLINARC_LICENSED_ORIGIN}) must be https.
 */
export function resolveLicensing(config: ClinArcBuildConfig): {
  readonly mode: 'LICENSED' | 'EVALUATION'
  readonly controlPlaneOrigin?: string
  readonly publicKeyPem?: string
} {
  if (!config.rulePackPublicKeyPem) return { mode: 'EVALUATION' }
  // Never embed private material in a shipped build, even though Node can derive a public key from it.
  if (!config.rulePackPublicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('MAIN_VITE_CLINARC_PUBLIC_KEY_PEM must be a PEM public key, not a private key.')
  }
  const key = createPublicKey(config.rulePackPublicKeyPem)
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('MAIN_VITE_CLINARC_PUBLIC_KEY_PEM must be an Ed25519 public key.')
  }
  const origin = new URL(config.controlPlaneOrigin ?? CLINARC_LICENSED_ORIGIN)
  if (origin.protocol !== 'https:') {
    throw new Error('MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN must be an https:// origin.')
  }
  return {
    mode: 'LICENSED',
    controlPlaneOrigin: origin.origin,
    publicKeyPem: key.export({ type: 'spki', format: 'pem' }).toString()
  }
}

export function licensingModeOf(config: ClinArcBuildConfig): 'LICENSED' | 'EVALUATION' {
  return resolveLicensing(config).mode
}
