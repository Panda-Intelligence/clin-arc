import { contextBridge, ipcRenderer, webUtils } from 'electron'

import {
  ApplicationCommandError,
  toApplicationCommandErrorEnvelope,
  unwrapApplicationCommandOutcome
} from '../shared/application-command-contract'
import { announceWindowFindReady, subscribeCloseActivePane } from '../shared/window-controls'
import { createElectronRendererApi } from './electron-renderer-api'
import { createElectronRendererContractAdapter } from './electron-renderer-contract-adapter'

const electronRendererContracts = createElectronRendererContractAdapter({
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, listener) => ipcRenderer.on(channel, listener),
  removeListener: (channel, listener) => ipcRenderer.removeListener(channel, listener),
  getPathForFile: (file) => webUtils.getPathForFile(file as File)
})

// Ordinary request, send, and subscription wrappers project directly from the typed renderer
// contract. These overrides are the only Electron behaviors that are not described by those three
// dispatch policies: process values, one transitional outcome envelope, and lifecycle handshakes.
const api = createElectronRendererApi(electronRendererContracts, {
  platform: process.platform,
  getRuntimeVersions: () => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }),
  'sessions.saveSession': async (session, options) => {
    try {
      return unwrapApplicationCommandOutcome(
        await electronRendererContracts.invoke('sessions.saveSession', session, options)
      )
    } catch (error) {
      // This transitional outcome is unwrapped here, outside the contract adapter. Error
      // properties do not cross contextBridge; preserve only the reviewed public envelope.
      if (error instanceof ApplicationCommandError) throw toApplicationCommandErrorEnvelope(error)
      throw error
    }
  },
  'remoteAccess.onChanged': (listener) =>
    electronRendererContracts.subscribe('remoteAccess.onChanged', () => (listener as () => void)()),
  'window.onCloseActivePane': (listener) =>
    subscribeCloseActivePane(
      {
        on: (channel, paneListener) => {
          ipcRenderer.on(channel, paneListener)
          return () => ipcRenderer.removeListener(channel, paneListener)
        },
        send: (channel) => ipcRenderer.send(channel)
      },
      listener
    ),
  'window.announceWindowFindReady': () =>
    announceWindowFindReady({ send: (channel) => ipcRenderer.send(channel) })
})

import { CLINARC_IPC_CHANNELS, type ClinArcBridgeApi } from '../shared/clinarc/ipc-contract'

const clinarcBridge: ClinArcBridgeApi = {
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
  resolveDroppedFilePath: (file) => webUtils.getPathForFile(file)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
    contextBridge.exposeInMainWorld('clinarc', clinarcBridge)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (declared in renderer-api.d.ts)
  window.api = api
  // @ts-ignore (declared in renderer-api.d.ts)
  window.clinarc = clinarcBridge
}
