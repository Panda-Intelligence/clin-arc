// ClinArc desktop main process: one window, the ClinArc coordinator and its IPC surface, and a
// renderer network lockdown. Source documents stay on this machine; the only outbound traffic is
// the license / rule-pack control plane called from the main process.

import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron'
import { readBuildConfig, resolveLicensing } from './build-config.ts'
import { SettingsStore } from './settings-store.ts'
import { UsageCounterSender } from './usage-counters.ts'
import { ClinArcMainCoordinator, registerClinArcIpcHandlers } from './clinarc/ipc-handlers.ts'
import { registerSponsorDesign } from './clinarc/sponsor/design-ipc.ts'
import { TesseractOcrEngine } from './clinarc/ocr/tesseract-engine.ts'
import { builtOcrRuntimePaths } from './clinarc/ocr/runtime-paths.ts'
import {
  CLINARC_PRODUCT_PROFILE,
  resolveClinArcBundledRulePackPath,
  resolveClinArcLocalSlmPaths
} from './clinarc/product-profile.ts'
import { isRendererRequestAllowed } from './renderer-network-policy.ts'
import { activationCodeFromArgv, CLINARC_PROTOCOL, parseActivationLink } from './deep-link.ts'
import {
  CLINARC_ACTIVATION_LINK_EVENT,
  CLINARC_IPC_CHANNELS
} from '../shared/clinarc/ipc-contract.ts'

const DEV_RENDERER_URL = process.env.ELECTRON_RENDERER_URL

app.setName(CLINARC_PRODUCT_PROFILE.productName)
// Chromium's own background services (component updates, safe-browsing lists, ...) are not needed.
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
if (process.platform === 'win32') app.setAppUserModelId(CLINARC_PRODUCT_PROFILE.appId)

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let mainWindow: BrowserWindow | undefined

// Activation codes from clinarc://activate links, delivered once the window has loaded.
let pendingActivationCode: string | undefined = activationCodeFromArgv(process.argv)

function deliverActivationCode(code: string | undefined): void {
  if (!code) return
  pendingActivationCode = code
  const window = mainWindow
  if (!window || window.webContents.isLoading()) return
  // Kept pending until the renderer takes it, in case its listener is not subscribed yet.
  window.webContents.send(CLINARC_ACTIVATION_LINK_EVENT, code)
  if (window.isMinimized()) window.restore()
  window.focus()
}

if (app.isPackaged) app.setAsDefaultProtocolClient(CLINARC_PROTOCOL)
// macOS delivers protocol links through open-url, possibly before the app is ready.
app.on('open-url', (event, url) => {
  event.preventDefault()
  deliverActivationCode(parseActivationLink(url))
})

function lockDownRendererNetwork(): void {
  const devOrigin = DEV_RENDERER_URL ? new URL(DEV_RENDERER_URL).origin : undefined
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isRendererRequestAllowed(details.url, devOrigin) })
  })
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  )
  session.defaultSession.setPermissionCheckHandler(() => false)
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: CLINARC_PRODUCT_PROFILE.productName,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  window.once('ready-to-show', () => window.show())
  window.webContents.on('did-finish-load', () => deliverActivationCode(pendingActivationCode))
  // The renderer never navigates or opens windows. Outbound links go only through the validated
  // study-reference IPC (allow-listed registry and instrument destinations), never window.open.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!DEV_RENDERER_URL || !url.startsWith(DEV_RENDERER_URL)) event.preventDefault()
  })

  if (DEV_RENDERER_URL) {
    void window.loadURL(DEV_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return window
}

const BUILD_CONFIG = readBuildConfig({
  MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN: import.meta.env.MAIN_VITE_CLINARC_CONTROL_PLANE_ORIGIN,
  MAIN_VITE_CLINARC_PUBLIC_KEY_PEM: import.meta.env.MAIN_VITE_CLINARC_PUBLIC_KEY_PEM
})
const LICENSING = resolveLicensing(BUILD_CONFIG)
const LICENSING_MODE = LICENSING.mode
const LICENSE_MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000

function createCoordinator(
  settings: SettingsStore,
  counters: UsageCounterSender | undefined
): ClinArcMainCoordinator {
  const userDataPath = app.getPath('userData')
  const slmPaths = resolveClinArcLocalSlmPaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userDataPath
  })
  const licensed = LICENSING_MODE === 'LICENSED'
  return new ClinArcMainCoordinator({
    appVersion: app.getVersion(),
    // Review rounds are encrypted with a key wrapped by the OS credential store.
    sessionKeyProtector: safeStorage,
    licensingMode: LICENSING_MODE,
    enforceActivationGate: licensed,
    allowTrustOnFirstUse: false,
    ...(licensed
      ? {
          pinnedPublicKeyPem: LICENSING.publicKeyPem,
          pinnedControlPlaneOrigin: LICENSING.controlPlaneOrigin
        }
      : {}),
    eventSink: counters
      ? (event) => {
          if (settings.get().shareUsageCounters) counters.enqueue(event)
        }
      : undefined,
    // Offline OCR for scanned PDF pages, from files shipped with the app (scripts/build-ocr-runtime.mjs).
    ocrEngine: new TesseractOcrEngine(
      builtOcrRuntimePaths(
        app.isPackaged ? join(process.resourcesPath, 'ocr') : join(app.getAppPath(), 'out/ocr')
      )
    ),
    sessionIndexDir: join(userDataPath, 'clinarc-sessions'),
    licenseStorageDir: join(userDataPath, 'clinarc-license'),
    rulePackPath: resolveClinArcBundledRulePackPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath()
    }),
    slmLifecycleOptions: {
      storageDir: join(userDataPath, 'clinarc-slm-runtime'),
      binaryPath: slmPaths.binaryPath,
      ggufPath: slmPaths.defaultGgufPath,
      expectedSha256: process.env.CLINARC_SLM_SHA256
    }
  })
}

/**
 * In licensed builds with an activated seat, renews the lease and checks for a signed rule-pack
 * update shortly after start and then every six hours. Failures fall back to the cached lease.
 */
function scheduleLicenseMaintenance(
  coordinator: ClinArcMainCoordinator
): ReturnType<typeof setInterval> | undefined {
  if (LICENSING_MODE !== 'LICENSED') return undefined
  const run = async (): Promise<void> => {
    const status = coordinator.getLicenseStatus()
    if (status.entitlementMode === 'UNACTIVATED' || !status.subscriptionId) return
    try {
      await coordinator.refreshLicenseLease()
    } catch (error) {
      console.warn('ClinArc lease refresh failed:', error instanceof Error ? error.message : error)
    }
    try {
      await coordinator.syncRulePackUpdate()
    } catch (error) {
      console.warn(
        'ClinArc rule-pack check failed:',
        error instanceof Error ? error.message : error
      )
    }
  }
  setTimeout(() => void run(), 15_000)
  return setInterval(() => void run(), LICENSE_MAINTENANCE_INTERVAL_MS)
}

app.on('second-instance', (_event, argv) => {
  deliverActivationCode(activationCodeFromArgv(argv))
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

void app
  .whenReady()
  .then(() => {
    lockDownRendererNetwork()

    const settings = new SettingsStore(join(app.getPath('userData'), 'clinarc-settings.json'))
    const counters = LICENSING.controlPlaneOrigin
      ? new UsageCounterSender({
          origin: LICENSING.controlPlaneOrigin,
          isEnabled: () => settings.get().shareUsageCounters
        })
      : undefined
    const coordinator = createCoordinator(settings, counters)
    const maintenanceTimer = scheduleLicenseMaintenance(coordinator)
    app.once('will-quit', () => {
      if (maintenanceTimer) clearInterval(maintenanceTimer)
      void counters?.flush()
      void coordinator.dispose()
    })
    // Only the app's own top-level page may call ClinArc IPC.
    const handle = (
      channel: string,
      listener: (event: unknown, payload: never) => unknown
    ): void => {
      ipcMain.handle(channel, (event, payload) => {
        if (
          !mainWindow ||
          event.sender !== mainWindow.webContents ||
          event.senderFrame !== mainWindow.webContents.mainFrame
        ) {
          throw new Error('ClinArc is unavailable to this frame.')
        }
        return listener(event, payload as never)
      })
    }
    registerClinArcIpcHandlers(
      handle,
      coordinator,
      {
        showOpenDialog: (options) =>
          dialog.showOpenDialog({
            title: options.title,
            properties: [...options.properties],
            filters: options.filters?.map((f) => ({ name: f.name, extensions: [...f.extensions] }))
          })
      },
      {
        openPath: (path) => shell.openPath(path),
        openExternal: (url) => shell.openExternal(url),
        settings: { get: () => settings.get(), update: (patch) => settings.update(patch) }
      }
    )
    handle(CLINARC_IPC_CHANNELS.takeActivationCode, () => {
      const code = pendingActivationCode
      pendingActivationCode = undefined
      return code ?? null
    })
    registerSponsorDesign(
      handle,
      app.getPath('userData'),
      () => coordinator.getLicenseStatus().readOnlyDegraded
    )

    mainWindow = createMainWindow()
    mainWindow.on('closed', () => {
      mainWindow = undefined
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow()
    })
  })
  .catch((error: unknown) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    console.error('ClinArc failed to start:', detail)
    dialog.showErrorBox('ClinArc could not start', detail)
    app.exit(1)
  })
