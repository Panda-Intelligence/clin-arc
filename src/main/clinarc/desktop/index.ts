import { app, BrowserWindow, dialog, ipcMain, safeStorage, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from '../ipc-handlers'
import { compiledClinArcLicensePolicy, resolveClinArcBundledRulePackPath } from '../product-profile'
import { registerSponsorDesign } from '../sponsor/design-ipc'

app.setName('ClinArc')
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
const documentPath = join(__dirname, '../renderer/clinarc.html')
const documentUrl = pathToFileURL(documentPath).href
let window: BrowserWindow | null = null

function openWorkbench(): void {
  if (window && !window.isDestroyed()) {
    window.show()
    window.focus()
    return
  }
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 550,
    title: 'ClinArc',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== documentUrl) event.preventDefault()
  })
  window.on('closed', () => {
    window = null
  })
  void window.loadFile(documentPath).catch(reportStartupFailure)
}

function reportStartupFailure(error: unknown): void {
  dialog.showErrorBox('ClinArc', error instanceof Error ? error.message : String(error))
  app.exit(1)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (app.isReady()) openWorkbench()
  })
  app.on('activate', () => {
    if (app.isReady() && !window) openWorkbench()
  })
  app.on('window-all-closed', () => app.quit())
  void app
    .whenReady()
    .then(() => {
      // Public registry and licensing requests run through their constrained
      // main-process clients. The local review renderer has no network privileges.
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (_details, callback) => callback({ cancel: true })
      )
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false)
      )
      const profilePath = app.getPath('userData')
      const coordinator = new ClinArcMainCoordinator({
        sessionIndexDir: join(profilePath, 'clinarc-sessions'),
        sessionKeyProtector: safeStorage,
        appVersion: app.getVersion(),
        ...compiledClinArcLicensePolicy(),
        rulePackPath: resolveClinArcBundledRulePackPath({
          isPackaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          appPath: app.getAppPath()
        })
      })
      const handle = (
        channel: string,
        listener: (event: unknown, payload: never) => unknown
      ): void => {
        ipcMain.handle(channel, (event, payload) => {
          if (
            !window ||
            event.sender !== window.webContents ||
            event.senderFrame !== window.webContents.mainFrame ||
            event.senderFrame.url !== documentUrl
          )
            throw new Error('The clinical workspace is unavailable to this frame.')
          return listener(event, payload as never)
        })
      }
      registerClinArcIpcHandlers(handle, coordinator, {
        showOpenDialog: (options) =>
          dialog.showOpenDialog({
            title: options.title,
            properties: [...options.properties],
            filters: options.filters?.map((filter) => ({
              name: filter.name,
              extensions: [...filter.extensions]
            }))
          })
      })
      registerSponsorDesign(
        handle,
        profilePath,
        () => coordinator.getLicenseStatus().readOnlyDegraded
      )
      openWorkbench()
    })
    .catch(reportStartupFailure)
}
