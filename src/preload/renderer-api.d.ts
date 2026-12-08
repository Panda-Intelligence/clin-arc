import type { ClinArcBridgeApi } from '../shared/clinarc/ipc-contract'

declare global {
  interface Window {
    clinarc: ClinArcBridgeApi
  }
}

export {}
