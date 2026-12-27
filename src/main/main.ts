import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, session, shell, Tray } from 'electron'
import { basename, dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { arch, homedir, platform, release } from 'node:os'
import type {
  BatchPreflightRequest,
  BatchProgressEvent,
  DeviceControlAction,
  DeviceLaunch,
  FileConflictPolicy,
  LaunchConfig,
  ProfileImportStrategy,
  Locale,
  OperationResult,
  PersistedConfig,
  RuntimeConfig,
  ScrcpySessionEvent,
  ScrcpyStatusEvent
} from '../shared/types'
import {
  adbServerStartedByApp,
  captureDeviceScreenshot,
  captureDeviceScreenshotBuffer,
  connectDevice,
  controlDevice,
  disconnectDevice,
  getEnvironment,
  listDevices,
  listScrcpySessions,
  listTrackedDevices,
  pairDevice,
  startScrcpy,
  startOtg,
  startDeviceTracker,
  stopAdbServer,
  stopAllScrcpy,
  stopScrcpy,
  stopScrcpySession,
  stopDeviceTracker,
  subscribeDeviceTrackerEvents,
  subscribeScrcpySessionEvents,
  setDeviceTrackerVisibility
} from './processes'
import {
  automationMacro,
  batchPreflightRequest,
  boundedString,
  commandPreviewRequests,
  controlAction,
  deviceLaunches,
  deviceSerial,
  deviceSerials,
  launchConfig,
  nonNegativeInteger,
  runtimeConfig,
  strictBoolean
} from './ipcValidation'
import { isTrustedRendererUrl, PRODUCTION_CSP } from './security'
import { buildScrcpyArgDetails, prepareLaunchConfig } from './scrcpy'
import { ConfigRepository, validateLaunchProfile } from './configRepository'
import { EventStore, validateEventQuery } from './eventStore'
import { failureFromUnknown, operationFailure } from '../shared/errors'
import { deviceWorkspaceService, validatePackageId, validateRemoteDirectory, type SelectedLocalFile } from './deviceWorkspaceService'
import { ArtifactService } from './artifactService'
import { diagnosticsService, type DiagnosticContext, type PreparedDiagnostics } from './diagnosticsService'
import { profileTransferService } from './profileTransferService'
import { deviceCapabilityService } from './deviceCapabilityService'
import { AutomationRunner } from './automationRunner'
import { BatchAutomationService, type PreparedBatchResource } from './batchAutomationService'
import { automationTransferService } from './automationTransferService'
import { readBoundedRegularUtf8File } from './safeFile'
import { buildIssueHelperUrl } from './issueHelper'
import { installOpenedApk } from './openApk'
import { deviceShortcut } from './deviceShortcuts'
import { RuntimeUpdater } from './runtimeUpdater'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let minimizeToTray = false
let isQuitting = false
let registeredBossKey = ''
let killAdbOnQuit = false
let quitRuntime: RuntimeConfig = { scrcpyPath: '' }
let shutdownPromise: Promise<void> | null = null
let shutdownFinished = false
let configRepository: ConfigRepository | undefined
let artifactService: ArtifactService | undefined
let runtimeUpdater: RuntimeUpdater | undefined
let diagnosticDraft: { runtimeKey: string; createdAt: number; prepared: PreparedDiagnostics } | undefined
let lastDiagnosticScrcpyVersion = ''
const eventStore = new EventStore()
const rendererEntryUrl = pathToFileURL(join(__dirname, '../renderer/index.html')).toString()
const SHUTDOWN_TIMEOUT_MS = 5_000
const pendingOpenApks: string[] = []
let openingApk = false

// Launch Services may deliver open-file before app.whenReady(), including on a cold start.
app.on('open-file', (event, path) => {
  event.preventDefault()
  if (isQuitting || pendingOpenApks.length >= 50 || pendingOpenApks.includes(path)) return
  pendingOpenApks.push(path)
  if (app.isReady() && configRepository && !mainWindow) createWindow()
  void processQueuedOpenApks()
})

function rendererUrlIsTrusted(url: string): boolean {
  return isTrustedRendererUrl(url, rendererEntryUrl, process.env.ELECTRON_RENDERER_URL)
}

function assertTrustedIpcSender(event: Electron.IpcMainInvokeEvent): void {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame ||
    !rendererUrlIsTrusted(event.senderFrame.url)
  ) {
    throw new Error('Rejected IPC request from an untrusted renderer.')
  }
}

function domainForChannel(channel: string): 'runtime' | 'device' | 'session' | 'config' | 'automation' | 'artifact' {
  if (channel.includes('automation') || channel.startsWith('batch:')) return 'automation'
  if (channel.includes('screenshot') || channel.startsWith('dialog:record') || channel.startsWith('artifact:') || channel.startsWith('diagnostics:')) return 'artifact'
  if (channel.startsWith('device:')) return 'device'
  if (channel.startsWith('session:') || channel.startsWith('scrcpy:')) return 'session'
  if (channel.startsWith('config:') || channel.startsWith('profile:')) return 'config'
  if (channel.startsWith('capability:')) return 'runtime'
  return 'runtime'
}

function isOperationResult(value: unknown): value is OperationResult<unknown> {
  return Boolean(value && typeof value === 'object' && 'ok' in value && typeof value.ok === 'boolean')
}

const handle: typeof ipcMain.handle = (channel, listener) => {
  ipcMain.handle(channel, async (event, ...args) => {
    assertTrustedIpcSender(event)
    const requestId = randomUUID()
    const audit = !channel.startsWith('events:')
    try {
      const result = await listener(event, ...args)
      const operation = isOperationResult(result) ? result : undefined
      const failed = operation?.ok === false
      if (audit) eventStore.publish({
        level: failed ? 'warn' : 'debug', domain: domainForChannel(channel), action: channel,
        requestId,
        stage: operation?.error?.stage || 'ipc',
        message: operation?.error?.message || `${channel} completed.`,
        data: operation?.error ? { error: operation.error } : undefined
      })
      return operation ? { ...operation, requestId } : result
    } catch (error) {
      if (audit) eventStore.publish({
        level: 'error', domain: domainForChannel(channel), action: channel,
        requestId, stage: 'ipc', message: error instanceof Error ? error.message : String(error)
      })
      throw error
    }
  })
}

function configureSessionSecurity(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  if (!app.isPackaged) return
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['file://*/*'] }, (details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [PRODUCTION_CSP]
      }
    })
  })
}

function sendStatus(status: ScrcpyStatusEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('scrcpy:status', status)
}

function sendSessionEvent(event: ScrcpySessionEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('session:event', event)
  const status: ScrcpyStatusEvent['status'] =
    event.type === 'output' ? 'log'
      : event.session.state === 'launching' ? 'starting'
      : event.session.state === 'running' ? 'running'
        : event.session.state === 'stopped' ? 'stopped'
          : event.session.state === 'failed' ? 'error'
            : 'log'
  sendStatus({
    serial: event.session.serialAtLaunch,
    status,
    message: event.message,
    timestamp: event.timestamp
  })
  eventStore.publish({
    level: event.type === 'output' ? 'debug' : event.session.state === 'failed' ? 'error' : 'info',
    domain: 'session', action: event.type === 'output' ? 'output' : event.session.state,
    deviceId: event.session.serialAtLaunch, sessionId: event.session.id, stage: event.session.state,
    message: event.message, data: { scene: event.session.scene, pid: event.session.pid, exitCode: event.session.exitCode }
  })
  if (event.type === 'state' && (event.session.state === 'stopped' || event.session.state === 'failed')) {
    void artifactService?.registerRecording(event.session).then((artifact) => {
      if (artifact) eventStore.publish({
        level: artifact.status === 'incomplete' ? 'warn' : artifact.status === 'missing' ? 'error' : 'info',
        domain: 'artifact', action: 'recording-indexed', deviceId: artifact.deviceId, sessionId: artifact.sessionId,
        stage: artifact.status, message: `Recording artifact indexed as ${artifact.status}.`,
        data: { artifactId: artifact.id, size: artifact.size }
      })
    }).catch((error) => eventStore.publish({
      level: 'error', domain: 'artifact', action: 'recording-index-failed', deviceId: event.session.serialAtLaunch,
      sessionId: event.session.id, stage: 'artifact-index', message: error instanceof Error ? error.message : String(error)
    }))
  }
}

subscribeScrcpySessionEvents(sendSessionEvent)

subscribeDeviceTrackerEvents((event) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('device:event', event)
  eventStore.publish({
    level: event.status === 'error' ? 'error' : event.status === 'restarting' ? 'warn' : event.status === 'tracking' ? 'debug' : 'info',
    domain: 'device', action: `tracker-${event.status}`, stage: event.source, message: event.message,
    data: { revision: event.revision, added: event.added.length, changed: event.changed.length, removed: event.removed.length, retryInMs: event.retryInMs }
  })
})

eventStore.subscribe((event) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:event', event)
})

// Matches --page in styles.css so the window never flashes the other theme while loading.
const windowBackground = (): string => nativeTheme.shouldUseDarkColors ? '#17191d' : '#f5f6f8'

nativeTheme.on('updated', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground())
})

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 880,
    minHeight: 640,
    title: 'Scrcpy GUI',
    show: false,
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.setMenuBarVisibility(false)
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!rendererUrlIsTrusted(url)) event.preventDefault()
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (process.platform !== 'darwin' || !mainWindow?.isFocused() ||
        !rendererUrlIsTrusted(mainWindow.webContents.getURL())) return
    const shortcut = deviceShortcut(input)
    if (!shortcut) return
    event.preventDefault()
    if (shortcut.channel === 'app:screenshot-shortcut') mainWindow.webContents.send('app:screenshot-shortcut', shortcut.action)
    else mainWindow.webContents.send('app:control-shortcut', shortcut.action)
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', (event) => {
    if (minimizeToTray && !isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function updateTrayMenu(locale: Locale = 'en'): void {
  if (!tray) return
  tray.setContextMenu(
    Menu.buildFromTemplate(
      locale === 'ko-KR'
        ? [
            { label: 'Scrcpy GUI 열기', click: () => mainWindow?.show() },
            { label: '종료', click: () => app.quit() }
          ]
        : [
            { label: 'Show Scrcpy GUI', click: () => mainWindow?.show() },
            { label: 'Quit', click: () => app.quit() }
          ]
    )
  )
}

function createTray(): void {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icons/tray.png')
    : join(app.getAppPath(), 'build/icons/16x16.png')
  const icon = nativeImage.createFromPath(iconPath)
  tray = new Tray(process.platform === 'darwin' ? icon.resize({ width: 16, height: 16 }) : icon)
  tray.setToolTip('Scrcpy GUI')
  updateTrayMenu()
  tray.on('click', () => mainWindow?.show())
}

function setBossKey(enabled: boolean, accelerator: string): OperationResult<string> {
  if (registeredBossKey) {
    globalShortcut.unregister(registeredBossKey)
    registeredBossKey = ''
  }
  if (!enabled) return { ok: true, data: 'Boss key disabled.' }

  const shortcut = accelerator.trim()
  if (!shortcut) return operationFailure('BOSS_KEY_REQUIRED', 'validation', 'Enter a boss key shortcut.')
  try {
    const registered = globalShortcut.register(shortcut, () => {
      stopAllScrcpy('boss-key')
      mainWindow?.hide()
    })
    if (!registered) return operationFailure('BOSS_KEY_UNAVAILABLE', 'boss-key', `The shortcut ${shortcut} is already in use.`)
    registeredBossKey = shortcut
    return { ok: true, data: shortcut }
  } catch (error) {
    return failureFromUnknown(error, 'BOSS_KEY_REGISTRATION_FAILED', 'boss-key', 'Unable to register the boss key.')
  }
}

function sendBatchProgress(progress: BatchProgressEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('batch:progress', progress)
  eventStore.publish({
    level: progress.status === 'failed' ? 'error' : progress.status === 'running' ? 'debug' : 'info',
    domain: 'artifact',
    action: progress.kind,
    deviceId: progress.deviceId,
    stage: progress.status,
    message: progress.message,
    data: { batchId: progress.batchId, targetId: progress.targetId, size: progress.size }
  })
}

async function captureIndexedScreenshot(
  runtime: RuntimeConfig,
  serial: string,
  label?: string
): Promise<{ message: string; artifactId?: string }> {
  const safeSerial = serial.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'device'
  const safeLabel = label?.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  const timestamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19)
  const directory = join(app.getPath('pictures'), 'Scrcpy GUI')
  await mkdir(directory, { recursive: true })
  const path = join(directory, `scrcpy-${safeSerial}-${safeLabel ? `${safeLabel}-` : ''}${timestamp}-${randomUUID().slice(0, 8)}.png`)
  const capture = await captureDeviceScreenshot(runtime, serial, path)
  if (!capture.ok) throw new Error(capture.error?.detail || capture.error?.message || 'Screenshot failed.')
  const artifact = artifactService ? await artifactService.register({ kind: 'screenshot', path, deviceId: serial }) : undefined
  if (artifact) eventStore.publish({
    level: 'info', domain: 'artifact', action: 'screenshot-indexed', deviceId: serial,
    stage: artifact.status, message: 'Screenshot added to the artifact library.',
    data: { artifactId: artifact.id, size: artifact.size }
  })
  return { message: `Screenshot saved to ${path}.`, artifactId: artifact?.id }
}

const automationRunner = new AutomationRunner({
  control: controlDevice,
  startApp: (runtime, serial, packageId) => deviceWorkspaceService.startApp(runtime, serial, packageId),
  screenshot: captureIndexedScreenshot
})

const batchAutomationService = new BatchAutomationService({
  devices: listTrackedDevices,
  sessions: listScrcpySessions,
  launch: startScrcpy,
  control: controlDevice,
  screenshot: captureIndexedScreenshot,
  startApp: (runtime, serial, packageId) => deviceWorkspaceService.startApp(runtime, serial, packageId),
  pushFiles: (runtime, serials, files, target, conflict) =>
    deviceWorkspaceService.pushFiles(runtime, serials, files, target, conflict, sendBatchProgress),
  installApk: (runtime, serials, file, replace, downgrade) =>
    deviceWorkspaceService.installApk(runtime, serials, file, replace, downgrade, sendBatchProgress),
  automationRunner
})

batchAutomationService.subscribe((event) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('batch:run-event', event)
  eventStore.publish({
    level: event.status === 'target-failure' || event.status === 'step-failure' ? 'error'
      : event.status === 'canceled' || event.report?.state === 'partial' ? 'warn'
        : event.status === 'step-start' || event.status === 'step-success' ? 'debug' : 'info',
    domain: 'automation', action: `batch-${event.status}`, deviceId: event.targetId,
    stage: event.stepType || event.report?.state || event.status, message: event.message,
    data: {
      runId: event.runId,
      actionType: event.actionType,
      stepIndex: event.stepIndex,
      ...(event.report ? {
        state: event.report.state,
        total: event.report.results.length,
        succeeded: event.report.results.filter((item) => item.ok).length
      } : {})
    }
  })
  if (event.report) {
    void artifactService?.registerBatchRunReport(event.report).then((artifact) => eventStore.publish({
      level: 'info', domain: 'artifact', action: 'batch-report-indexed', stage: artifact.status,
      message: 'Batch run report added to the artifact library.',
      data: { artifactId: artifact.id, runId: event.runId, actionType: event.actionType }
    })).catch((error) => eventStore.publish({
      level: 'error', domain: 'artifact', action: 'batch-report-index-failed', stage: 'artifact-index',
      message: error instanceof Error ? error.message : String(error), data: { runId: event.runId }
    }))
  }
})

async function selectedFiles(paths: string[], extensions?: Set<string>): Promise<SelectedLocalFile[]> {
  if (paths.length < 1 || paths.length > 50) throw new TypeError('Select 1 to 50 files.')
  return Promise.all(paths.map(async (path) => {
    const info = await stat(path)
    const name = basename(path)
    if (!info.isFile()) throw new TypeError(`${name} is not a regular file.`)
    if (extensions && !extensions.has(extname(name).toLowerCase())) throw new TypeError(`${name} is not a supported package file.`)
    return { path, name, size: info.size }
  }))
}

async function processQueuedOpenApks(): Promise<void> {
  if (!app.isReady() || !mainWindow || !configRepository?.snapshot() || openingApk || isQuitting) return
  openingApk = true
  try {
    while (pendingOpenApks.length && mainWindow && !isQuitting) {
      const path = pendingOpenApks.shift()!
      mainWindow.show()
      mainWindow.focus()
      try {
        const [file] = await selectedFiles([path], new Set(['.apk']))
        const runtime = runtimeConfig(configRepository.snapshot()!.runtime)
        const installed = await installOpenedApk(runtime, file, {
          listDevices,
          showMessageBox: (options) => {
            if (!mainWindow || mainWindow.isDestroyed() || isQuitting) throw new Error('APK opening canceled.')
            return dialog.showMessageBox(mainWindow, options)
          },
          installApk: (...args) => {
            if (!mainWindow || mainWindow.isDestroyed() || isQuitting) throw new Error('APK installation canceled.')
            return deviceWorkspaceService.installApk(...args, sendBatchProgress)
          }
        })
        if (!installed) continue
        const { batch, target } = installed
        await artifactService?.registerTransferReport('apk-install', batch).catch((error) => eventStore.publish({
          level: 'error', domain: 'artifact', action: 'transfer-report-index-failed', stage: 'artifact-index',
          message: error instanceof Error ? error.message : String(error), data: { batchId: batch.id, operation: 'apk-install' }
        }))
        const result = batch.results[0]
        if (!mainWindow || mainWindow.isDestroyed() || isQuitting) continue
        await dialog.showMessageBox(mainWindow, {
          type: result?.ok ? 'info' : 'error',
          message: result?.ok ? `${file.name} installed` : `Could not install ${file.name}`,
          detail: result?.ok ? `Device: ${target.model} · ${target.serial}` : result?.error?.detail || result?.error?.message || 'Installation failed.',
          buttons: ['OK']
        })
      } catch (error) {
        if (!mainWindow || mainWindow.isDestroyed() || isQuitting) continue
        await dialog.showMessageBox(mainWindow, {
          type: 'error', message: 'Could not open APK', detail: error instanceof Error ? error.message : String(error), buttons: ['OK']
        })
      }
    }
  } catch (error) {
    eventStore.publish({ level: 'error', domain: 'device', action: 'apk-open-failed', stage: 'apk-open',
      message: error instanceof Error ? error.message : String(error) })
  } finally {
    openingApk = false
  }
}

async function prepareDiagnostics(runtime: RuntimeConfig, allowDraft: boolean): Promise<PreparedDiagnostics> {
  const validatedRuntime = runtimeConfig(runtime)
  const runtimeKey = JSON.stringify(validatedRuntime)
  if (allowDraft && diagnosticDraft?.runtimeKey === runtimeKey && Date.now() - diagnosticDraft.createdAt < 10 * 60_000) {
    return diagnosticDraft.prepared
  }
  const context: DiagnosticContext = {
    generatedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: platform(),
    release: release(),
    arch: arch(),
    homePath: homedir(),
    userDataPath: app.getPath('userData'),
    environment: await getEnvironment(validatedRuntime),
    devices: listTrackedDevices(),
    sessions: listScrcpySessions(),
    events: eventStore.list({ limit: 1_000 }),
    config: configRepository?.snapshot()
  }
  const prepared = diagnosticsService.prepare(context)
  lastDiagnosticScrcpyVersion = context.environment.scrcpy.version || 'Unavailable'
  diagnosticDraft = { runtimeKey, createdAt: Date.now(), prepared }
  return prepared
}

function availableDeviceSerial(value: unknown): string {
  return availableDeviceSerials([value])[0]
}

function optionalUsbSerial(value: unknown): string {
  const serial = boundedString(value, 'OTG USB serial', 512, true).trim()
  if (serial && !/^[A-Za-z0-9._:-]+$/.test(serial)) throw new TypeError('OTG USB serial contains unsupported characters.')
  return serial
}

function availableDeviceSerials(value: unknown): string[] {
  const serials = deviceSerials(value)
  const available = new Set(listTrackedDevices().filter((device) => device.state === 'device').map((device) => device.serial))
  const missing = serials.filter((serial) => !available.has(serial))
  if (missing.length) throw new TypeError(`Device is no longer available: ${missing.join(', ')}.`)
  return serials
}

handle('app:version', () => app.getVersion())
handle('events:list', (_event, query: unknown) => eventStore.list(validateEventQuery(query)))
handle('events:clear', () => eventStore.clear())
handle('diagnostics:preview', async (_event, runtime: RuntimeConfig) => {
  try {
    return { ok: true, data: (await prepareDiagnostics(runtime, false)).preview }
  } catch (error) {
    return failureFromUnknown(error, 'DIAGNOSTIC_PREVIEW_FAILED', 'diagnostic-preview', 'Unable to prepare the diagnostic preview.')
  }
})
handle('diagnostics:export', async (_event, runtime: RuntimeConfig) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'diagnostic-export', 'Artifact service is not ready.')
  try {
    const prepared = await prepareDiagnostics(runtime, true)
    const timestamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19)
    const destination = await dialog.showSaveDialog({
      title: 'Export redacted diagnostic bundle',
      defaultPath: join(app.getPath('downloads'), `scrcpy-gui-diagnostics-${timestamp}.zip`),
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }]
    })
    if (destination.canceled || !destination.filePath) {
      return operationFailure('DIAGNOSTIC_EXPORT_CANCELED', 'diagnostic-export', 'Diagnostic export canceled.')
    }
    await diagnosticsService.write(destination.filePath, prepared)
    const artifact = await artifactService.register({
      kind: 'diagnostic', path: destination.filePath,
      metadata: { appVersion: app.getVersion(), eventCount: prepared.preview.eventCount, redacted: true }
    })
    diagnosticDraft = undefined
    eventStore.publish({
      level: 'info', domain: 'artifact', action: 'diagnostic-exported', stage: 'complete',
      message: 'Redacted diagnostic bundle exported.', data: { artifactId: artifact.id, size: artifact.size }
    })
    return { ok: true, data: artifact }
  } catch (error) {
    return failureFromUnknown(error, 'DIAGNOSTIC_EXPORT_FAILED', 'diagnostic-export', 'Unable to export the diagnostic bundle.', {
      retryable: true,
      suggestedActions: ['Choose another writable destination and try again.']
    })
  }
})
handle('diagnostics:issue-helper', async (_event, artifactId?: string) => {
  try {
    let bundleName: string | undefined
    if (artifactId !== undefined) {
      if (!artifactService) throw new Error('Artifact service is not ready.')
      const artifact = await artifactService.getExisting(boundedString(artifactId, 'diagnostic artifact id', 128))
      if (artifact.kind !== 'diagnostic') throw new TypeError('Selected artifact is not a diagnostic bundle.')
      bundleName = artifact.name
    }
    await shell.openExternal(buildIssueHelperUrl({
      appVersion: app.getVersion(),
      scrcpyVersion: lastDiagnosticScrcpyVersion,
      platform: platform(),
      release: release(),
      arch: arch(),
      bundleName
    }))
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'ISSUE_HELPER_FAILED', 'issue-helper', 'Unable to open the GitHub issue helper.')
  }
})
handle('artifact:list', async (_event, query: unknown) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'artifact-list', 'Artifact service is not ready.')
  try {
    return { ok: true, data: await artifactService.list(query) }
  } catch (error) {
    return failureFromUnknown(error, 'ARTIFACT_LIST_FAILED', 'artifact-list', 'Unable to load the artifact library.', { retryable: true })
  }
})
handle('artifact:open', async (_event, id: string) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'artifact-open', 'Artifact service is not ready.')
  try {
    const artifact = await artifactService.getExisting(boundedString(id, 'artifact id', 128))
    const error = await shell.openPath(artifact.path)
    return error ? operationFailure('ARTIFACT_OPEN_FAILED', 'artifact-open', 'Unable to open the artifact.', { detail: error }) : { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'ARTIFACT_OPEN_FAILED', 'artifact-open', 'Unable to open the artifact.')
  }
})
handle('artifact:reveal', async (_event, id: string) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'artifact-reveal', 'Artifact service is not ready.')
  try {
    const artifact = await artifactService.getExisting(boundedString(id, 'artifact id', 128))
    shell.showItemInFolder(artifact.path)
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'ARTIFACT_REVEAL_FAILED', 'artifact-reveal', 'Unable to reveal the artifact.')
  }
})
handle('artifact:copy-path', async (_event, id: string) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'artifact-copy-path', 'Artifact service is not ready.')
  try {
    const artifact = await artifactService.getExisting(boundedString(id, 'artifact id', 128))
    clipboard.writeText(artifact.path)
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'ARTIFACT_COPY_FAILED', 'artifact-copy-path', 'Unable to copy the artifact path.')
  }
})
handle('artifact:delete', async (_event, id: string, deleteFile: boolean) => {
  if (!artifactService) return operationFailure('ARTIFACT_SERVICE_UNAVAILABLE', 'artifact-delete', 'Artifact service is not ready.')
  try {
    const validatedId = boundedString(id, 'artifact id', 128)
    const shouldDeleteFile = strictBoolean(deleteFile, 'delete artifact file')
    if (shouldDeleteFile) {
      const artifact = await artifactService.getExisting(validatedId)
      const confirmation = await dialog.showMessageBox(mainWindow!, {
        type: 'warning',
        title: 'Delete artifact file permanently?',
        message: `Delete ${artifact.name}?`,
        detail: `${artifact.path}\n\nThis action cannot be undone.`,
        buttons: ['Cancel', 'Delete permanently'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      if (confirmation.response !== 1) {
        return operationFailure('ARTIFACT_DELETE_CANCELED', 'artifact-delete', 'Artifact deletion canceled.')
      }
    }
    await artifactService.delete(
      validatedId,
      shouldDeleteFile
    )
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'ARTIFACT_DELETE_FAILED', 'artifact-delete', 'Unable to delete the artifact.', {
      retryable: true,
      suggestedActions: ['Close applications using the file and retry, or remove only the library entry.']
    })
  }
})
handle('app:minimize-to-tray', (_event, enabled: boolean) => {
  minimizeToTray = strictBoolean(enabled, 'minimizeToTray')
})
handle('app:quit-behavior', (_event, runtime: RuntimeConfig, shouldKillAdb: boolean) => {
  quitRuntime = runtimeConfig(runtime)
  killAdbOnQuit = strictBoolean(shouldKillAdb, 'killAdbOnQuit')
})
handle('app:boss-key', (_event, enabled: boolean, accelerator: string) =>
  setBossKey(strictBoolean(enabled, 'bossKeyEnabled'), boundedString(accelerator, 'bossKeyAccelerator', 128, true))
)
handle('dialog:scrcpy', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Choose the scrcpy executable',
    properties: ['openFile'],
    filters: process.platform === 'win32' ? [{ name: 'scrcpy', extensions: ['exe'] }] : []
  })
  return result.canceled ? '' : result.filePaths[0] || ''
})
handle('dialog:record', async () => {
  const result = await dialog.showSaveDialog({
    title: 'Choose recording destination',
    defaultPath: `scrcpy-${new Date().toISOString().replaceAll(':', '-').slice(0, 19)}.mp4`,
    filters: [
      { name: 'MP4 video', extensions: ['mp4'] },
      { name: 'Matroska video', extensions: ['mkv'] },
      { name: 'Audio recording', extensions: ['m4a', 'mka', 'opus', 'aac', 'flac', 'wav'] }
    ]
  })
  return result.canceled ? '' : result.filePath || ''
})
handle('dialog:record-directory', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Choose recording folder',
    defaultPath: app.getPath('videos'),
    properties: ['openDirectory', 'createDirectory']
  })
  return result.canceled ? '' : result.filePaths[0] || ''
})
handle('config:load', async (_event, legacyJson: string, requestedLocale: Locale) => {
  const legacy = boundedString(legacyJson, 'legacy config', 2 * 1024 * 1024, true)
  if (!['en', 'zh-CN', 'zh-TW', 'ru', 'ko-KR'].includes(requestedLocale)) throw new TypeError('locale is not supported.')
  if (!configRepository) throw new Error('Configuration repository is not ready.')
  const loaded = await configRepository.load(legacy, requestedLocale)
  quitRuntime = runtimeConfig(loaded.config.runtime)
  killAdbOnQuit = loaded.config.killAdbOnQuit
  updateTrayMenu(loaded.config.locale)
  nativeTheme.themeSource = loaded.config.theme
  void processQueuedOpenApks()
  return loaded
})
handle('config:save', async (_event, revision: number, config: PersistedConfig) => {
  if (!configRepository) throw new Error('Configuration repository is not ready.')
  const saved = await configRepository.save(nonNegativeInteger(revision, 'config revision'), config)
  if (saved.ok && saved.data) {
    updateTrayMenu(saved.data.config.locale)
    nativeTheme.themeSource = saved.data.config.theme
  }
  return saved
})
handle('profile:export', async (_event, value: unknown) => {
  try {
    const profile = validateLaunchProfile(value, 'profile export')
    const safeName = profile.name.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'profile'
    const destination = await dialog.showSaveDialog({
      title: 'Export launch profile',
      defaultPath: join(app.getPath('documents'), `${safeName}.scrcpy-profile.json`),
      filters: [{ name: 'Scrcpy GUI profile', extensions: ['json'] }]
    })
    if (destination.canceled || !destination.filePath) {
      return operationFailure('PROFILE_EXPORT_CANCELED', 'profile-export', 'Profile export canceled.')
    }
    await profileTransferService.write(destination.filePath, profileTransferService.serialize(profile, app.getVersion()))
    return { ok: true, data: destination.filePath }
  } catch (error) {
    return failureFromUnknown(error, 'PROFILE_EXPORT_FAILED', 'profile-export', 'Unable to export the profile.')
  }
})
handle('profile:import-preview', async (_event, runtime: RuntimeConfig) => {
  try {
    const selection = await dialog.showOpenDialog({
      title: 'Import launch profile', properties: ['openFile'],
      filters: [{ name: 'Scrcpy GUI profile', extensions: ['json'] }]
    })
    if (selection.canceled || !selection.filePaths[0]) {
      return operationFailure('PROFILE_IMPORT_CANCELED', 'profile-import-preview', 'Profile import canceled.')
    }
    const contents = await readBoundedRegularUtf8File(
      selection.filePaths[0],
      2 * 1024 * 1024,
      'Profile file must be a regular file no larger than 2 MiB.'
    )
    const snapshot = configRepository?.snapshot()
    if (!snapshot) throw new Error('Configuration repository is not ready.')
    const environment = await getEnvironment(runtimeConfig(runtime))
    const selectedVersion = environment.scrcpy.version.match(/\b(\d+\.\d+(?:\.\d+)?)/)?.[1] || '0.0'
    return {
      ok: true,
      data: profileTransferService.preview(
        contents, snapshot.profiles, snapshot.locale, selectedVersion
      )
    }
  } catch (error) {
    return failureFromUnknown(error, 'PROFILE_IMPORT_PREVIEW_FAILED', 'profile-import-preview', 'Unable to preview the profile import.')
  }
})
handle('profile:import-commit', (
  _event,
  token: string,
  strategy: ProfileImportStrategy,
  keepMachinePaths: boolean
) => {
  try {
    const snapshot = configRepository?.snapshot()
    if (!snapshot) throw new Error('Configuration repository is not ready.')
    return {
      ok: true,
      data: profileTransferService.commit(
        boundedString(token, 'profile import token', 128),
        strategy,
        strictBoolean(keepMachinePaths, 'keep machine-local paths'),
        snapshot.profiles
      )
    }
  } catch (error) {
    return failureFromUnknown(error, 'PROFILE_IMPORT_COMMIT_FAILED', 'profile-import-commit', 'Unable to import the profile.')
  }
})
handle('automation:export', async (_event, value: unknown) => {
  try {
    const automation = automationMacro(value, 'automation export')
    const safeName = automation.name.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'automation'
    const destination = await dialog.showSaveDialog({
      title: 'Export automation',
      defaultPath: join(app.getPath('documents'), `${safeName}.scrcpy-automation.json`),
      filters: [{ name: 'Scrcpy GUI automation', extensions: ['json'] }]
    })
    if (destination.canceled || !destination.filePath) {
      return operationFailure('AUTOMATION_EXPORT_CANCELED', 'automation-export', 'Automation export canceled.')
    }
    await writeFile(destination.filePath, automationTransferService.serialize(automation, app.getVersion()), { encoding: 'utf8', mode: 0o600 })
    return { ok: true, data: destination.filePath }
  } catch (error) {
    return failureFromUnknown(error, 'AUTOMATION_EXPORT_FAILED', 'automation-export', 'Unable to export the automation.')
  }
})
handle('automation:import-preview', async () => {
  try {
    const selection = await dialog.showOpenDialog({
      title: 'Import automation', properties: ['openFile'],
      filters: [{ name: 'Scrcpy GUI automation', extensions: ['json'] }]
    })
    if (selection.canceled || !selection.filePaths[0]) {
      return operationFailure('AUTOMATION_IMPORT_CANCELED', 'automation-import-preview', 'Automation import canceled.')
    }
    const contents = await readBoundedRegularUtf8File(
      selection.filePaths[0],
      2 * 1024 * 1024,
      'Automation file must be a regular file no larger than 2 MiB.'
    )
    return { ok: true, data: automationTransferService.preview(contents) }
  } catch (error) {
    return failureFromUnknown(error, 'AUTOMATION_IMPORT_PREVIEW_FAILED', 'automation-import-preview', 'Unable to preview the automation import.')
  }
})
handle('automation:import-commit', (_event, token: string) => {
  try {
    return { ok: true, data: automationTransferService.commit(boundedString(token, 'automation import token', 128)) }
  } catch (error) {
    return failureFromUnknown(error, 'AUTOMATION_IMPORT_COMMIT_FAILED', 'automation-import-commit', 'Unable to import the automation.')
  }
})
handle('batch:preflight', async (_event, runtime: RuntimeConfig, rawRequest: BatchPreflightRequest) => {
  try {
    const validatedRuntime = runtimeConfig(runtime)
    const request = batchPreflightRequest(rawRequest)
    const environment = await getEnvironment(validatedRuntime)
    let resource: PreparedBatchResource | undefined
    if (request.action.type === 'file-push') {
      request.action.target = validateRemoteDirectory(request.action.target)
      const selection = await dialog.showOpenDialog({ title: 'Choose files for batch preflight', properties: ['openFile', 'multiSelections'] })
      if (selection.canceled || !selection.filePaths.length) {
        return operationFailure('FILE_SELECTION_CANCELED', 'batch-preflight', 'Batch file selection canceled.')
      }
      resource = { kind: 'file-push', files: await selectedFiles(selection.filePaths) }
    } else if (request.action.type === 'apk-install') {
      const selection = await dialog.showOpenDialog({
        title: 'Choose an APK for batch preflight', properties: ['openFile'],
        filters: [{ name: 'Android package', extensions: ['apk'] }]
      })
      if (selection.canceled || !selection.filePaths[0]) {
        return operationFailure('APK_SELECTION_CANCELED', 'batch-preflight', 'Batch APK selection canceled.')
      }
      const [file] = await selectedFiles([selection.filePaths[0]], new Set(['.apk']))
      resource = { kind: 'apk-install', file }
    }
    return {
      ok: true,
      data: await batchAutomationService.preflight(validatedRuntime, request, environment.scrcpy.capabilities, resource)
    }
  } catch (error) {
    return failureFromUnknown(error, 'BATCH_PREFLIGHT_FAILED', 'batch-preflight', 'Unable to inspect the batch plan.', {
      retryable: true,
      suggestedActions: ['Refresh device state and inspect the batch again.']
    })
  }
})
handle('batch:start', async (
  _event,
  runtime: RuntimeConfig,
  token: string,
  passingOnly: boolean,
  confirmedDangerous: boolean
) => {
  const validatedRuntime = runtimeConfig(runtime)
  const validatedToken = boundedString(token, 'batch preflight token', 128)
  const onlyPassing = strictBoolean(passingOnly, 'only passing targets')
  const confirmed = strictBoolean(confirmedDangerous, 'dangerous batch confirmation')
  if (confirmed) {
    const choice = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      title: 'Run confirmed batch on multiple devices?',
      message: 'This batch contains an explicitly confirmed input, overwrite, or downgrade action.',
      detail: 'Review every target in the preflight table. The action may change application state or replace data on all passing devices.',
      buttons: ['Cancel', 'Run confirmed batch'], defaultId: 0, cancelId: 0, noLink: true
    })
    if (choice.response !== 1) return operationFailure('BATCH_CONFIRMATION_CANCELED', 'batch-start', 'Batch execution canceled.')
  }
  return batchAutomationService.start(validatedRuntime, validatedToken, onlyPassing, confirmed)
})
handle('batch:cancel', (_event, runId: string) =>
  batchAutomationService.cancel(boundedString(runId, 'batch run id', 128))
)
handle('system:environment', (_event, runtime: RuntimeConfig) => getEnvironment(runtimeConfig(runtime)))
handle('runtime:check-update', async () => {
  try {
    if (!runtimeUpdater) throw new Error('Runtime updater is not ready.')
    return { ok: true, data: await runtimeUpdater.check() }
  } catch (error) {
    return failureFromUnknown(error, 'RUNTIME_UPDATE_CHECK_FAILED', 'runtime-update', 'Unable to check for runtime updates.', { retryable: true })
  }
})
handle('runtime:install-update', async () => {
  try {
    if (!runtimeUpdater) throw new Error('Runtime updater is not ready.')
    if (configRepository?.snapshot()?.runtime.scrcpyPath) throw new Error('Switch to the bundled runtime before updating.')
    await runtimeUpdater.install()
    stopDeviceTracker()
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'RUNTIME_UPDATE_FAILED', 'runtime-update', 'Unable to update the runtime.', { retryable: true })
  }
})
handle('runtime:restore-bundled', async () => {
  try {
    if (!runtimeUpdater) throw new Error('Runtime updater is not ready.')
    await runtimeUpdater.restoreBundled()
    stopDeviceTracker()
    return { ok: true }
  } catch (error) {
    return failureFromUnknown(error, 'RUNTIME_RESTORE_FAILED', 'runtime-update', 'Unable to restore the bundled runtime.', { retryable: true })
  }
})
handle('capability:device-probe', async (_event, runtime: RuntimeConfig, serial: string, refresh = false) => {
  try {
    return {
      ok: true,
      data: await deviceCapabilityService.probe(
        runtimeConfig(runtime), deviceSerial(serial), strictBoolean(refresh, 'refresh capabilities')
      )
    }
  } catch (error) {
    return failureFromUnknown(error, 'CAPABILITY_PROBE_FAILED', 'capability-probe', 'Unable to inspect device capabilities.', {
      retryable: true,
      suggestedActions: ['Confirm that the device is online.', 'Recheck the selected scrcpy runtime.']
    })
  }
})
handle('device:list', (_event, runtime: RuntimeConfig) => listDevices(runtimeConfig(runtime)))
handle('device:track', (_event, runtime: RuntimeConfig) => startDeviceTracker(runtimeConfig(runtime)))
handle('device:visibility', (_event, visible: boolean) => setDeviceTrackerVisibility(strictBoolean(visible, 'window visibility')))
handle('device:connect', (_event, runtime: RuntimeConfig, target: string) =>
  connectDevice(runtimeConfig(runtime), boundedString(target, 'wireless target', 512))
)
handle('device:pair', (_event, runtime: RuntimeConfig, target: string, code: string) =>
  pairDevice(
    runtimeConfig(runtime),
    boundedString(target, 'pairing target', 512),
    boundedString(code, 'pairing code', 6)
  )
)
handle('device:disconnect', (_event, runtime: RuntimeConfig, target: string) =>
  disconnectDevice(runtimeConfig(runtime), boundedString(target, 'wireless target', 512))
)
handle(
  'scrcpy:start',
  (_event, runtime: RuntimeConfig, launches: DeviceLaunch[]) =>
    startScrcpy(runtimeConfig(runtime), deviceLaunches(launches))
)
handle('scrcpy:preview', (_event, launches: unknown) => {
  try {
    return {
      ok: true,
      data: commandPreviewRequests(launches).map((request) => {
        const prepared = prepareLaunchConfig(request.launch, request.serial)
        return {
          serial: request.serial,
          ...buildScrcpyArgDetails(prepared, request.serial, request.source, request.profileName, request.deviceWindowTitleOverride)
        }
      })
    }
  } catch (error) {
    return failureFromUnknown(error, 'COMMAND_PREVIEW_FAILED', 'command-preview', 'Unable to build the command preview.')
  }
})
handle('scrcpy:start-otg', (_event, runtime: RuntimeConfig, launch: unknown, usbSerial: string) =>
  startOtg(
    runtimeConfig(runtime),
    launchConfig(launch),
    optionalUsbSerial(usbSerial)
  )
)
handle('scrcpy:preview-otg', (_event, launch: unknown, usbSerial: string) => {
  try {
    const validated = launchConfig(launch)
    if (validated.scene !== 'otg') throw new TypeError('OTG preview requires the OTG scene.')
    const serial = optionalUsbSerial(usbSerial)
    return {
      ok: true,
      data: {
        serial: serial || 'otg:auto-usb',
        ...buildScrcpyArgDetails(validated, serial)
      }
    }
  } catch (error) {
    return failureFromUnknown(error, 'OTG_PREVIEW_FAILED', 'otg-preview', 'Unable to preview OTG mode.')
  }
})
handle('session:list', () => listScrcpySessions())
handle('session:stop', (_event, id: string) => stopScrcpySession(boundedString(id, 'session id', 128)))
handle('scrcpy:stop', (_event, serial: string) => stopScrcpy(deviceSerial(serial)))
handle(
  'device:control',
  (_event, runtime: RuntimeConfig, serial: string, action: DeviceControlAction) =>
    controlDevice(runtimeConfig(runtime), deviceSerial(serial), controlAction(action))
)
handle('device:screenshot', async (_event, runtime: RuntimeConfig, serial: string) => {
  const validatedRuntime = runtimeConfig(runtime)
  const validatedSerial = deviceSerial(serial)
  const safeSerial = validatedSerial.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'device'
  const timestamp = new Date().toISOString().replaceAll(':', '-').slice(0, 19)
  const fallbackDirectory = join(app.getPath('pictures'), 'Scrcpy GUI')
  let screenshotDirectory = fallbackDirectory
  try {
    const [lastScreenshot] = await artifactService?.list({ limit: 1, kinds: ['screenshot'] }) || []
    if (lastScreenshot) {
      const previousDirectory = dirname(lastScreenshot.path)
      if ((await stat(previousDirectory)).isDirectory()) screenshotDirectory = previousDirectory
    }
  } catch {
    // A missing previous folder or unavailable artifact index should not block saving.
  }
  if (screenshotDirectory === fallbackDirectory) await mkdir(fallbackDirectory, { recursive: true })
  const result = await dialog.showSaveDialog({
    title: 'Save device screenshot',
    defaultPath: join(screenshotDirectory, `scrcpy-${safeSerial}-${timestamp}.png`),
    filters: [{ name: 'PNG image', extensions: ['png'] }]
  })
  if (result.canceled || !result.filePath) {
    return operationFailure('SCREENSHOT_CANCELED', 'screenshot-destination', 'Screenshot canceled.')
  }
  const capture = await captureDeviceScreenshot(validatedRuntime, validatedSerial, result.filePath)
  if (capture.ok && artifactService) {
    try {
      const artifact = await artifactService.register({ kind: 'screenshot', path: result.filePath, deviceId: validatedSerial })
      eventStore.publish({
        level: 'info', domain: 'artifact', action: 'screenshot-indexed', deviceId: validatedSerial,
        stage: artifact.status, message: 'Screenshot added to the artifact library.',
        data: { artifactId: artifact.id, size: artifact.size }
      })
    } catch (error) {
      eventStore.publish({
        level: 'error', domain: 'artifact', action: 'screenshot-index-failed', deviceId: validatedSerial,
        stage: 'artifact-index', message: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return capture
})
handle('device:screenshot-copy', async (_event, runtime: RuntimeConfig, serial: string) => {
  const capture = await captureDeviceScreenshotBuffer(runtimeConfig(runtime), deviceSerial(serial))
  if (!capture.ok) return { ok: false, error: capture.error }
  if (!capture.data) return operationFailure('SCREENSHOT_CLIPBOARD_FAILED', 'screenshot-clipboard', 'Unable to copy the screenshot.')
  try {
    const image = nativeImage.createFromBuffer(capture.data)
    if (image.isEmpty()) throw new Error('Electron could not decode the captured PNG image.')
    clipboard.writeImage(image)
    return { ok: true, data: 'Screenshot copied to the system clipboard.' }
  } catch (error) {
    return failureFromUnknown(error, 'SCREENSHOT_CLIPBOARD_FAILED', 'screenshot-clipboard', 'Unable to copy the screenshot.', {
      retryable: true,
      suggestedActions: ['Try saving the screenshot to a file instead.']
    })
  }
})
handle('device:overview', async (_event, runtime: RuntimeConfig, serial: string) => {
  try {
    return { ok: true, data: await deviceWorkspaceService.overview(runtimeConfig(runtime), availableDeviceSerial(serial)) }
  } catch (error) {
    return failureFromUnknown(error, 'DEVICE_OVERVIEW_FAILED', 'device-overview', 'Unable to read device details.', {
      retryable: true,
      suggestedActions: ['Confirm that the device is connected and authorized.']
    })
  }
})
handle('device:push-files', async (
  _event,
  runtime: RuntimeConfig,
  serials: string[],
  target: string,
  conflict: FileConflictPolicy
) => {
  try {
    const validatedRuntime = runtimeConfig(runtime)
    const validatedSerials = availableDeviceSerials(serials)
    const validatedTarget = validateRemoteDirectory(boundedString(target, 'remote target', 1_024))
    if (conflict !== 'replace' && conflict !== 'skip') throw new TypeError('file conflict policy is not supported.')
    const selection = await dialog.showOpenDialog({ title: 'Choose files to push', properties: ['openFile', 'multiSelections'] })
    if (selection.canceled || selection.filePaths.length === 0) {
      return operationFailure('FILE_SELECTION_CANCELED', 'file-selection', 'File selection canceled.')
    }
    const batch = await deviceWorkspaceService.pushFiles(
      validatedRuntime,
      validatedSerials,
      await selectedFiles(selection.filePaths),
      validatedTarget,
      conflict,
      sendBatchProgress
    )
    await artifactService?.registerTransferReport('file-push', batch).catch((error) => eventStore.publish({
      level: 'error', domain: 'artifact', action: 'transfer-report-index-failed', stage: 'artifact-index',
      message: error instanceof Error ? error.message : String(error), data: { batchId: batch.id, operation: 'file-push' }
    }))
    return { ok: true, data: batch }
  } catch (error) {
    return failureFromUnknown(error, 'FILE_PUSH_PREPARE_FAILED', 'file-push', 'Unable to prepare the file transfer.')
  }
})
handle('device:install-apk', async (
  _event,
  runtime: RuntimeConfig,
  serials: string[],
  replace: boolean,
  downgrade: boolean
) => {
  try {
    const validatedRuntime = runtimeConfig(runtime)
    const validatedSerials = availableDeviceSerials(serials)
    const allowReplace = strictBoolean(replace, 'replace existing app')
    const allowDowngrade = strictBoolean(downgrade, 'allow downgrade')
    const selection = await dialog.showOpenDialog({
      title: 'Choose an APK to install', properties: ['openFile'], filters: [{ name: 'Android package', extensions: ['apk'] }]
    })
    if (selection.canceled || !selection.filePaths[0]) {
      return operationFailure('APK_SELECTION_CANCELED', 'apk-selection', 'APK selection canceled.')
    }
    const [file] = await selectedFiles([selection.filePaths[0]], new Set(['.apk']))
    const batch = await deviceWorkspaceService.installApk(
      validatedRuntime, validatedSerials, file, allowReplace, allowDowngrade, sendBatchProgress
    )
    await artifactService?.registerTransferReport('apk-install', batch).catch((error) => eventStore.publish({
      level: 'error', domain: 'artifact', action: 'transfer-report-index-failed', stage: 'artifact-index',
      message: error instanceof Error ? error.message : String(error), data: { batchId: batch.id, operation: 'apk-install' }
    }))
    return { ok: true, data: batch }
  } catch (error) {
    return failureFromUnknown(error, 'APK_INSTALL_PREPARE_FAILED', 'apk-install', 'Unable to prepare the APK installation.')
  }
})
handle('device:apps', async (_event, runtime: RuntimeConfig, serial: string, refresh: boolean) => {
  try {
    return {
      ok: true,
      data: await deviceWorkspaceService.listApps(
        runtimeConfig(runtime),
        availableDeviceSerial(serial),
        strictBoolean(refresh, 'refresh app list')
      )
    }
  } catch (error) {
    return failureFromUnknown(error, 'APP_LIST_FAILED', 'app-list', 'Unable to list installed applications.', {
      retryable: true,
      suggestedActions: ['Confirm that the device is connected and authorized.']
    })
  }
})
handle('device:start-app', async (_event, runtime: RuntimeConfig, serial: string, packageId: string) => {
  try {
    return {
      ok: true,
      data: await deviceWorkspaceService.startApp(
        runtimeConfig(runtime),
        availableDeviceSerial(serial),
        validatePackageId(boundedString(packageId, 'package id', 255))
      )
    }
  } catch (error) {
    return failureFromUnknown(error, 'APP_START_FAILED', 'app-start', 'Unable to start the application.', {
      retryable: true,
      suggestedActions: ['Confirm that the package has a launcher activity.']
    })
  }
})
handle('shell:open', async (_event, rawUrl: string) => {
  const url = new URL(boundedString(rawUrl, 'external URL', 2048))
  const allowedHosts = new Set(['github.com', 'scrcpyapp.org'])
  if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname)) throw new Error('External URL is not allowed.')
  await shell.openExternal(url.toString())
})

app.whenReady().then(async () => {
  configRepository = new ConfigRepository(app.getPath('userData'))
  artifactService = new ArtifactService(app.getPath('userData'))
  runtimeUpdater = new RuntimeUpdater(app.getPath('userData'), () => {
    if (isQuitting) throw new Error('The application is shutting down.')
    if (listScrcpySessions().some((session) => !['stopped', 'failed'].includes(session.state))) {
      throw new Error('Stop all scrcpy sessions before switching runtimes.')
    }
  })
  await runtimeUpdater.initialize()
  nativeTheme.themeSource = await configRepository.storedTheme()
  configureSessionSecurity()
  createWindow()
  createTray()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else mainWindow?.show()
  })
})

function withShutdownTimeout(task: Promise<void>): Promise<void> {
  return new Promise((settle) => {
    const timer = setTimeout(settle, SHUTDOWN_TIMEOUT_MS)
    void task.finally(() => {
      clearTimeout(timer)
      settle()
    })
  })
}

function beginShutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise
  isQuitting = true
  globalShortcut.unregisterAll()
  batchAutomationService.stopAll()
  stopAllScrcpy()
  stopDeviceTracker()
  // Hide the window the moment quitting starts. Shutdown waits for ADB, and leaving the
  // window on screen made quitting from the tray look like nothing had happened, so people
  // clicked Quit again and the second quit tore the app down mid-cleanup.
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
  // The ADB server is detached and runs our own adb binary, so it survives the app and keeps
  // the install directory locked on Windows. Stop it whenever this app started it, even if the
  // user opted out of stopping a server that was already running when the app launched.
  const shouldStopAdb = killAdbOnQuit || adbServerStartedByApp()
  shutdownPromise = shouldStopAdb ? withShutdownTimeout(stopAdbServer(quitRuntime)) : Promise.resolve()
  return shutdownPromise
}

app.on('before-quit', (event) => {
  // Every quit route lands here: the tray menu, the window close button, Cmd+Q and
  // window-all-closed. Hold the quit until cleanup finishes so no route can skip it.
  if (shutdownFinished) return
  event.preventDefault()
  void beginShutdown().then(() => {
    shutdownFinished = true
    app.quit()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
