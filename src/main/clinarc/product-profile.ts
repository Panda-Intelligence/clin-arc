// ClinArc desktop surface gating, bundled resources, and OS network posture descriptor.

import { join } from 'node:path'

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
