import type { OpenScienceAPI } from '../shared/renderer-contract-catalog'
import type { MacInstallationAssistantResult } from '../shared/mac-installation'
import type { ClinArcBridgeApi } from '../shared/clinarc/ipc-contract'

declare global {
  interface Window {
    api: OpenScienceAPI
    clinarc: ClinArcBridgeApi
    installationAssistant: {
      restart: () => void
      continueUsing: () => void
      install: () => Promise<MacInstallationAssistantResult>
      showInFinder: () => void
    }
  }
}

export {}
