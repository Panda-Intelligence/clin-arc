// ClinArc desktop surface gating, bundled resources, and OS network posture descriptor.

import { join } from 'node:path'
import { createPublicKey } from 'node:crypto'

export const CLINARC_PRODUCT_PROFILE = {
  productName: 'ClinArc',
  appId: 'com.clinarc.desktop',
  preReviewModeLabel: '本地方案一致性预审',
  enabledSurfaces: ['home', 'workspace', 'files', 'review-workbench', 'settings'] as const,
  disabledSurfaces: [
    'literature-library',
    'public-marketplace',
    'remote-mobile-pairing',
    'remote-hpc-compute',
    'research-film',
    'lab-panel'
  ] as const,
  otlpContentCaptureDefault: '0' as const
} as const

export interface ClinArcBuildLicensePolicy {
  readonly enforceActivationGate: boolean
  readonly pinnedControlPlaneOrigin?: string
  readonly pinnedPublicKeyPem?: string
}

export const CLINARC_PILOT_ORIGIN = 'https://app.clinarc.io'

// Only public verification material is compiled into a pilot. Runtime environment
// variables and the sign-in UI cannot change the issuer trusted by a shipped build.
export function resolveClinArcBuildLicensePolicy(env: NodeJS.ProcessEnv): ClinArcBuildLicensePolicy {
  const edition = env.CLINARC_EDITION ?? 'demo'
  if (edition === 'demo') return { enforceActivationGate: false }
  if (edition !== 'pilot') throw new Error('CLINARC_EDITION must be demo or pilot.')
  const pem = env.CLINARC_PILOT_PUBLIC_KEY_PEM?.trim()
  if (!pem?.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('A pilot build requires an Ed25519 public key in CLINARC_PILOT_PUBLIC_KEY_PEM.')
  }
  const key = createPublicKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The pilot verification key must be Ed25519.')
  return {
    enforceActivationGate: true,
    pinnedControlPlaneOrigin: CLINARC_PILOT_ORIGIN,
    pinnedPublicKeyPem: key.export({ type: 'spki', format: 'pem' }).toString()
  }
}

declare const __CLINARC_BUILD_LICENSE_POLICY__: ClinArcBuildLicensePolicy

export function compiledClinArcLicensePolicy(): ClinArcBuildLicensePolicy {
  return typeof __CLINARC_BUILD_LICENSE_POLICY__ === 'undefined'
    ? { enforceActivationGate: false }
    : __CLINARC_BUILD_LICENSE_POLICY__
}

export interface HostNetworkProtectionPosture {
  readonly platform: NodeJS.Platform
  readonly mode: 'STANDARD_APP_SANDBOX' | 'WINDOWS_WFP_DRIVER_PROTECTED'
  readonly userNoticeZh: string
}

export function describeHostNetworkPosture(
  platform: NodeJS.Platform,
  wfpDriverActive = false
): HostNetworkProtectionPosture {
  if (platform === 'win32' && wfpDriverActive) {
    return {
      platform,
      mode: 'WINDOWS_WFP_DRIVER_PROTECTED',
      userNoticeZh: 'Windows WFP 系统级网络隔离保护已启用。'
    }
  }
  return {
    platform,
    mode: 'STANDARD_APP_SANDBOX',
    userNoticeZh:
      '当前运行在应用级本地离线拦截模式（Chromium + Node 双层出站守卫）；如需内核级阻断可启用企业防火墙或 WFP 策略。'
  }
}

/** Locate immutable bundled rules independently of the shell's working directory. */
export function resolveClinArcBundledRulePackPath(options: {
  readonly isPackaged: boolean
  readonly resourcesPath: string
  readonly appPath: string
}): string {
  const resourceRoot = options.isPackaged
    ? options.resourcesPath
    : join(options.appPath, 'resources')
  return join(resourceRoot, 'clinarc-rules', 'core-consistency-v1.json')
}

/** Resolve bundled `llama-server` executable and userData GGUF storage directory. */
export function resolveClinArcLocalSlmPaths(options: {
  readonly isPackaged: boolean
  readonly resourcesPath: string
  readonly appPath: string
  readonly userDataPath: string
  readonly platform?: NodeJS.Platform
}): {
  readonly binaryPath: string
  readonly modelsDir: string
  readonly defaultGgufPath: string
} {
  const plat = options.platform ?? process.platform
  const binName = plat === 'win32' ? 'llama-server.exe' : 'llama-server'
  const resourceRoot = options.isPackaged
    ? options.resourcesPath
    : join(options.appPath, 'resources')
  const modelsDir = join(options.userDataPath, 'clinarc-models')
  return {
    binaryPath: join(resourceRoot, 'clinarc-slm', binName),
    modelsDir,
    defaultGgufPath: join(modelsDir, 'clinarc-slm-4b-mvp-rc-q8_0.gguf')
  }
}
