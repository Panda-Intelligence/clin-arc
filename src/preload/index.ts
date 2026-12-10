// Exposes only the typed ClinArc bridge to the sandboxed renderer.
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  CLINARC_ACTIVATION_LINK_EVENT,
  CLINARC_IPC_CHANNELS,
  CLINARC_RUN_PROGRESS_EVENT,
  designChannels,
  type ClinArcBridgeApi,
  type ClinArcRunProgress
} from '../shared/clinarc/ipc-contract'

const clinarcBridge: ClinArcBridgeApi = {
  sponsorDesign: {
    openStudyReference: (reference) =>
      ipcRenderer.invoke(designChannels.openStudyReference, reference),
    list: () => ipcRenderer.invoke(designChannels.list),
    read: (req) => ipcRenderer.invoke(designChannels.read, req),
    save: (req) => ipcRenderer.invoke(designChannels.save, req),
    export: (req) => ipcRenderer.invoke(designChannels.export, req),
    suggestSummary: (req) => ipcRenderer.invoke(designChannels.suggestSummary, req),
    searchRegistry: (req) => ipcRenderer.invoke(designChannels.searchRegistry, req)
  },
  runPreCheck: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.runPreCheck, req),
  recordDisposition: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.recordDisposition, req),
  exportQaReport: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.exportQaReport, req),
  exportEdcDraft: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.exportEdcDraft, req),
  pickClinicalFile: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.pickClinicalFile, req),
  pickOutputDirectory: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.pickOutputDirectory),
  listSessions: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.listSessions),
  loadSession: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.loadSession, req),
  verifyEvidenceBundle: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.verifyEvidenceBundle, req),
  getLicenseStatus: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.getLicenseStatus),
  activateSeat: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.activateSeat, req),
  refreshLicenseLease: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.refreshLicenseLease, req),
  syncRulePackUpdate: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.syncRulePackUpdate, req),
  getSlmStatus: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.getSlmStatus),
  configureSlm: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.configureSlm, req),
  disambiguateFinding: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.disambiguateFinding, req),
  revealOutputDir: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.revealOutputDir, req),
  deleteSession: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.deleteSession, req),
  pickEvidenceBundle: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.pickEvidenceBundle),
  getSettings: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.getSettings),
  updateSettings: (req) => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.updateSettings, req),
  openPurchasePage: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.openPurchasePage),
  openBillingPortal: () => ipcRenderer.invoke(CLINARC_IPC_CHANNELS.openBillingPortal),
  onActivationLink: (listener) => {
    const handler = (_event: unknown, code: unknown): void => {
      if (typeof code === 'string') listener(code)
    }
    ipcRenderer.on(CLINARC_ACTIVATION_LINK_EVENT, handler)
    // A link that launched the app may have arrived before this subscription existed.
    void ipcRenderer
      .invoke(CLINARC_IPC_CHANNELS.takeActivationCode)
      .then((code: unknown) => handler(undefined, code))
    return () => ipcRenderer.removeListener(CLINARC_ACTIVATION_LINK_EVENT, handler)
  },
  onRunProgress: (listener) => {
    const handler = (_event: unknown, progress: ClinArcRunProgress): void => listener(progress)
    ipcRenderer.on(CLINARC_RUN_PROGRESS_EVENT, handler)
    return () => ipcRenderer.removeListener(CLINARC_RUN_PROGRESS_EVENT, handler)
  },
  resolveDroppedFilePath: (file) => webUtils.getPathForFile(file)
}

contextBridge.exposeInMainWorld('clinarc', clinarcBridge)
