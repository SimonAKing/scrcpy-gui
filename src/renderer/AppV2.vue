<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, toRaw, watch } from 'vue'
import type {
  AutomationImportPreview,
  AutomationMacro,
  AutomationStep,
  AppEvent,
  AppEventDomain,
  AppEventLevel,
  ApkInstallResult,
  ArtifactKind,
  ArtifactRecord,
  BatchAction,
  BatchItemResult,
  BatchPreflight,
  BatchProgressEvent,
  BatchRunEvent,
  BatchRunReport,
  CapabilitySnapshot,
  CommandPreview,
  Device,
  DeviceControlAction,
  DeviceGroupView,
  DeviceCapabilitySnapshot,
  DeviceOverview,
  DeviceTrackerEvent,
  EnvironmentStatus,
  RuntimeUpdateInfo,
  DiagnosticPreview,
  FileConflictPolicy,
  FileTransferResult,
  InstalledApp,
  LaunchConfig,
  LaunchProfile,
  PersistedConfig,
  ProfileImportPreview,
  ProfileImportStrategy,
  SceneKind,
  ScrcpySession,
  ScrcpySessionEvent,
  ScrcpyStatusEvent,
  StructuredError,
  WirelessTarget
} from '../shared/types'
import { defaultPersistedConfig, launchForDevice, legacyConfigView, selectLaunchScene } from '../shared/config'
import { operationErrorMessage } from '../shared/errors'
import { translate } from './i18n'

type Tab = 'devices' | 'automations' | 'sessions' | 'artifacts' | 'settings' | 'logs'
type SettingsSection = 'general' | 'video' | 'controls' | 'recording' | 'geometry' | 'advanced'
type WorkspaceSection = 'overview' | 'control' | 'apps' | 'files'
type ToastKind = 'success' | 'error' | 'info'

interface Toast {
  id: number
  kind: ToastKind
  message: string
}

const STORAGE_KEY = 'scrcpy-gui:config:v2'
const MIGRATION_KEY = 'scrcpy-gui:config:v3-migrated'

const controlActions: DeviceControlAction[] = [
  'back',
  'home',
  'app-switch',
  'menu',
  'volume-down',
  'volume-up',
  'power',
  'screen-off',
  'screen-on',
  'rotate',
  'auto-rotate',
  'show-touches-on',
  'show-touches-off'
]

function detectedLocale(): PersistedConfig['locale'] {
  const locale = navigator.language.toLowerCase()
  if (locale.startsWith('ko')) return 'ko-KR'
  if (locale.includes('zh-tw') || locale.includes('zh-hk')) return 'zh-TW'
  if (locale.startsWith('ru')) return 'ru'
  return locale.startsWith('zh') ? 'zh-CN' : 'en'
}

function loadLegacyConfig(): PersistedConfig {
  try {
    return legacyConfigView(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'), detectedLocale())
  } catch {
    return defaultPersistedConfig(detectedLocale())
  }
}

const config = reactive(loadLegacyConfig())
const activeTab = ref<Tab>('devices')
const activeSettingsSection = ref<SettingsSection>('general')
const version = ref('2.0.0')
const environment = ref<EnvironmentStatus | null>(null)
const devices = ref<Device[]>([])
const selectedSerials = ref<string[]>([])
const commandPreviews = ref<CommandPreview[]>([])
const sessions = ref<ScrcpySession[]>([])
const recordingBusy = ref(false)
const recordingClock = ref(Date.now())
let recordingTimer: ReturnType<typeof setInterval> | undefined
const backgroundRecordings = computed(() => sessions.value.filter((session) =>
  session.scene === 'record-only' && sessionIsActive(session)))
const canStartRecording = computed(() => Boolean(environment.value?.scrcpy.ok &&
  selectedSerials.value.length && config.launch.recordDirectory.trim() &&
  (config.launch.recordVideo || config.launch.recordAudio) && !recordingBusy.value &&
  !backgroundRecordings.value.some((session) => selectedSerials.value.includes(session.serialAtLaunch))))
const artifacts = ref<ArtifactRecord[]>([])
const artifactKind = ref<ArtifactKind | 'all'>('all')
const artifactDevice = ref('all')
const loadingArtifacts = ref(false)
const diagnosticPreview = ref<DiagnosticPreview | null>(null)
const preparingDiagnostics = ref(false)
const diagnosticArtifact = ref<ArtifactRecord | null>(null)
const activeSerials = ref(new Set<string>())
const loadingEnvironment = ref(false)
const runtimeUpdateBusy = ref(false)
const runtimeUpdate = ref<RuntimeUpdateInfo | null>(null)
const runtimeUpdateError = ref('')
const runtimeUpdateMessage = ref('')
const loadingDevices = ref(false)
const wirelessTarget = ref(config.wirelessTargets[0]?.address || '')
const pairTarget = ref('')
const pairingCode = ref('')
const profileName = ref('')
const profileImportPreview = ref<ProfileImportPreview | null>(null)
const profileImportStrategy = ref<ProfileImportStrategy>('duplicate')
const keepImportedPaths = ref(false)
const profileTransferBusy = ref(false)
const probeSerial = ref('')
const deviceCapabilities = ref<DeviceCapabilitySnapshot | null>(null)
const probingCapabilities = ref(false)
const otgUsbSerial = ref('')
const controlSerial = ref('')
const workspaceSection = ref<WorkspaceSection>('overview')
const deviceOverview = ref<DeviceOverview | null>(null)
const loadingOverview = ref(false)
const installedApps = ref<InstalledApp[]>([])
const loadingApps = ref(false)
const appSearch = ref('')
const showSystemApps = ref(false)
const fileTarget = ref(config.launch.pushTarget || '/sdcard/Download/')
const fileConflict = ref<FileConflictPolicy>('replace')
const installReplace = ref(true)
const installDowngrade = ref(false)
const workspaceBusy = ref(false)
const workspaceResults = ref<Array<BatchItemResult<FileTransferResult | ApkInstallResult>>>([])
const workspaceProgress = ref<BatchProgressEvent[]>([])
const recordingAutomation = ref(false)
const recordedSteps = ref<AutomationStep[]>([])
const automationName = ref('')
const replayingAutomation = ref('')
const groupName = ref('')
const groupDescription = ref('')
const groupProfileId = ref('')
const groupConcurrency = ref(3)
const editingGroupId = ref('')
const selectedGroupId = ref('')
const batchActionType = ref<BatchAction['type']>('launch')
const batchControlAction = ref<DeviceControlAction>('home')
const batchPackageId = ref('')
const batchAutomationId = ref('')
const batchPreflight = ref<BatchPreflight | null>(null)
const batchPassingOnly = ref(true)
const batchDangerousConfirmed = ref(false)
const batchBusy = ref(false)
const activeBatchRunId = ref('')
const batchRunEvents = ref<BatchRunEvent[]>([])
const batchRunReport = ref<BatchRunReport | null>(null)
const automationImportPreview = ref<AutomationImportPreview | null>(null)
const automationImportConfirmed = ref(false)
const automationTransferBusy = ref(false)
const automationDraft = ref<AutomationMacro>({
  id: '', name: '', description: '', schemaVersion: 2,
  design: { orientation: 'any', aspectRatio: 0 }, steps: []
})
const newStepType = ref<AutomationStep['type']>('control')
const newStepControl = ref<DeviceControlAction>('home')
const newStepNumberA = ref(0.5)
const newStepNumberB = ref(0.5)
const newStepNumberC = ref(0.8)
const newStepNumberD = ref(0.8)
const newStepDuration = ref(300)
const newStepText = ref('')
const logs = ref<AppEvent[]>([])
const logLevel = ref<AppEventLevel | 'all'>('all')
const logDomain = ref<AppEventDomain | 'all'>('all')
const toasts = ref<Toast[]>([])
let toastId = 0
let removeStatusListener: (() => void) | undefined
let removeSessionListener: (() => void) | undefined
let removeDeviceListener: (() => void) | undefined
let removeAppEventListener: (() => void) | undefined
let removeBatchProgressListener: (() => void) | undefined
let removeBatchRunListener: (() => void) | undefined
let removeScreenshotShortcutListener: (() => void) | undefined
let removeControlShortcutListener: (() => void) | undefined
let lastRecordedActionAt = 0
let configRevision = 0
let configReady = false
let configSaveInFlight = false
let configSavePending = false
const autoLaunchAttempted = new Set<string>()
const trackerStatus = ref<DeviceTrackerEvent['status']>('stopped')
const trackerSource = ref<DeviceTrackerEvent['source']>('track')

const themeOptions: Array<{ value: PersistedConfig['theme']; label: string; icon: string }> = [
  { value: 'system', label: 'themeSystem', icon: 'M4 4h16v12H4zM9 20h6M12 16v4' },
  { value: 'light', label: 'themeLight', icon: 'M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' },
  { value: 'dark', label: 'themeDark', icon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z' }
]
const t = (key: string): string => translate(config.locale, key)
const isMac = navigator.platform.toLowerCase().includes('mac')
const runtimeVersion = (binary: 'scrcpy' | 'adb'): string => {
  const value = environment.value?.[binary].version || ''
  const match = binary === 'scrcpy'
    ? value.match(/^scrcpy\s+([^\s]+)/i)
    : value.match(/\bversion\s+([^\s]+)/i)
  return match?.[1] || value || t('notFound')
}
const usableDevices = computed(() => devices.value.filter((device) => device.state === 'device'))
const allSelected = computed(() =>
  usableDevices.value.length > 0 && usableDevices.value.every((device) => selectedSerials.value.includes(device.serial))
)
const controlDevice = computed(() => devices.value.find((device) => device.serial === controlSerial.value))
const workspaceTargets = computed(() => {
  const available = new Set(usableDevices.value.map((device) => device.serial))
  const selected = selectedSerials.value.filter((serial) => available.has(serial))
  return selected.length ? selected : controlSerial.value ? [controlSerial.value] : []
})
const selectedGroup = computed(() => config.groups.find((group) => group.id === selectedGroupId.value))
const batchTargetSerials = computed(() => {
  const group = selectedGroup.value
  return group ? [...group.serials] : [...selectedSerials.value]
})
const batchAutomation = computed(() => config.automations.find((automation) => automation.id === batchAutomationId.value))
const passingBatchTargets = computed(() => batchPreflight.value?.items.filter((item) => item.eligible).length || 0)
const visibleApps = computed(() => {
  const query = appSearch.value.trim().toLocaleLowerCase()
  return installedApps.value.filter((item) => item.launchable && (showSystemApps.value || !item.system) &&
    (!query || item.packageId.toLocaleLowerCase().includes(query) || item.label.toLocaleLowerCase().includes(query)))
})
const settingsSections: SettingsSection[] = ['general', 'video', 'controls', 'recording', 'geometry', 'advanced']
const capabilityFeatureKeys: Array<keyof CapabilitySnapshot['features']> = [
  'screen', 'camera', 'virtualDisplay', 'recordOnly', 'controlOnly', 'otg', 'v4l2', 'appLaunch'
]
const availableCapabilities = computed(() => {
  const features = environment.value?.scrcpy.capabilities?.features
  return features ? capabilityFeatureKeys.filter((feature) => features[feature]) : []
})
const sceneKinds: SceneKind[] = ['screen', 'camera', 'virtual-display', 'record-only', 'control-only', 'otg']
const sceneFeature: Record<SceneKind, keyof CapabilitySnapshot['features']> = {
  screen: 'screen', camera: 'camera', 'virtual-display': 'virtualDisplay', 'record-only': 'recordOnly',
  'control-only': 'controlOnly', otg: 'otg'
}
const selectedCamera = computed(() =>
  deviceCapabilities.value?.cameras.find((camera) => camera.id === config.launch.cameraId)
)
const cameraSizes = computed(() => selectedCamera.value?.sizes.filter((size) =>
  size.highSpeed === config.launch.cameraHighSpeed
) || [])
const cameraFpsOptions = computed(() => {
  const selectedSize = cameraSizes.value.find((size) =>
    size.width === config.launch.cameraSize.width && size.height === config.launch.cameraSize.height
  )
  return selectedSize?.fps.length ? selectedSize.fps : selectedCamera.value?.fps || []
})
const cameraSizeValue = computed({
  get: () => config.launch.cameraSize.width ? `${config.launch.cameraSize.width}x${config.launch.cameraSize.height}` : '',
  set: (value: string) => {
    const match = value.match(/^(\d+)x(\d+)$/)
    config.launch.cameraSize = match
      ? { width: Number(match[1]), height: Number(match[2]) }
      : { width: 0, height: 0 }
  }
})
const visualScene = computed(() => ['screen', 'camera', 'virtual-display', 'record-only'].includes(config.launch.scene))
const visibleLogs = computed(() => logs.value.filter((event) =>
  (logLevel.value === 'all' || event.level === logLevel.value) &&
  (logDomain.value === 'all' || event.domain === logDomain.value)
))
const visibleArtifacts = computed(() => artifacts.value.filter((artifact) =>
  (artifactKind.value === 'all' || artifact.kind === artifactKind.value) &&
  (artifactDevice.value === 'all' || artifact.deviceId === artifactDevice.value)
))
const artifactKinds: ArtifactKind[] = ['screenshot', 'recording', 'transfer-report', 'diagnostic']
const artifactDevices = computed(() => [...new Set(artifacts.value.map((artifact) => artifact.deviceId).filter(Boolean) as string[])])
const eventLevels: AppEventLevel[] = ['debug', 'info', 'warn', 'error']
const eventDomains: AppEventDomain[] = ['runtime', 'device', 'session', 'config', 'automation', 'artifact', 'update']

const runtimeSnapshot = () => ({ scrcpyPath: config.runtime.scrcpyPath })
const launchSnapshot = (serial?: string): LaunchConfig => launchForDevice(toRaw(config), serial)

async function persistConfig(): Promise<void> {
  if (!configReady) return
  if (configSaveInFlight) {
    configSavePending = true
    return
  }
  configSaveInFlight = true
  const snapshot = structuredClone(toRaw(config))
  const result = await window.scrcpy.saveConfig(configRevision, snapshot)
  if (result.ok && result.data) configRevision = result.data.revision
  else toast('error', operationErrorMessage(result, t('configSaveFailed')))
  configSaveInFlight = false
  if (configSavePending) {
    configSavePending = false
    await persistConfig()
  }
}

watch(
  config,
  () => void persistConfig(),
  { deep: true }
)

watch(
  [selectedSerials, () => config.launch, () => config.profiles, () => config.deviceProfiles, () => config.deviceAliases],
  () => { commandPreviews.value = [] },
  { deep: true }
)

watch(
  [selectedGroupId, batchActionType, batchControlAction, batchPackageId, batchAutomationId, () => config.groups, () => config.automations],
  () => {
    batchPreflight.value = null
    batchDangerousConfirmed.value = false
  },
  { deep: true }
)

watch(
  () => config.minimizeToTray,
  (enabled) => { if (configReady) void window.scrcpy.setMinimizeToTray(enabled) }
)

watch(
  [() => config.killAdbOnQuit, () => config.runtime.scrcpyPath],
  () => { if (configReady) void window.scrcpy.setQuitBehavior(runtimeSnapshot(), config.killAdbOnQuit) }
)

watch(
  () => config.bossKeyEnabled,
  () => { if (configReady) void applyBossKey(true) }
)

watch(usableDevices, (nextDevices) => {
  if (!nextDevices.some((device) => device.serial === controlSerial.value)) {
    controlSerial.value = nextDevices[0]?.serial || ''
  }
})

watch([selectedSerials, usableDevices], () => {
  const available = new Set(usableDevices.value.map((device) => device.serial))
  if (!available.has(probeSerial.value)) {
    probeSerial.value = selectedSerials.value.find((serial) => available.has(serial)) || usableDevices.value[0]?.serial || ''
  }
})

watch(probeSerial, () => {
  deviceCapabilities.value = null
})

watch(() => config.launch.cameraHighSpeed, () => {
  config.launch.cameraSize = { width: 0, height: 0 }
  config.launch.cameraFps = 0
})

watch(() => config.launch.recordVideo, (enabled) => {
  if (enabled && !['default', 'mp4', 'mkv'].includes(config.launch.recordFormat)) config.launch.recordFormat = 'default'
})

watch(controlSerial, () => {
  deviceOverview.value = null
  installedApps.value = []
  workspaceResults.value = []
  if (controlSerial.value) void loadDeviceOverview()
})

watch(activeTab, (tab) => {
  if (tab === 'artifacts') void loadArtifacts()
})

function toast(kind: ToastKind, message: string): void {
  if (config.muteNotifications) return
  const id = ++toastId
  toasts.value.push({ id, kind, message })
  window.setTimeout(() => {
    toasts.value = toasts.value.filter((item) => item.id !== id)
  }, kind === 'error' ? 6000 : 2800)
}

async function refreshEnvironment(notify = false): Promise<void> {
  loadingEnvironment.value = true
  environment.value = await window.scrcpy.getEnvironment(runtimeSnapshot())
  loadingEnvironment.value = false
  if (notify && environment.value.scrcpy.ok && environment.value.adb.ok) toast('success', t('environmentReady'))
}

async function chooseScrcpy(): Promise<void> {
  const path = await window.scrcpy.chooseScrcpy()
  if (!path) return
  config.runtime.scrcpyPath = path
  runtimeUpdate.value = null
  await refreshEnvironment(true)
  await refreshDevices()
  await startTrackingDevices()
}

async function checkRuntimeUpdate(): Promise<void> {
  runtimeUpdateBusy.value = true
  runtimeUpdate.value = null
  runtimeUpdateError.value = ''
  runtimeUpdateMessage.value = ''
  try {
    const result = await window.scrcpy.checkRuntimeUpdate()
    if (!result.ok || !result.data) throw new Error(result.error?.detail || operationErrorMessage(result, t('runtimeUpdateFailed')))
    runtimeUpdate.value = result.data
  } catch (error) {
    runtimeUpdateError.value = error instanceof Error ? error.message : String(error)
  } finally {
    runtimeUpdateBusy.value = false
  }
}

async function switchRuntime(restore = false): Promise<void> {
  runtimeUpdateBusy.value = true
  runtimeUpdateError.value = ''
  runtimeUpdateMessage.value = ''
  try {
    const result = restore ? await window.scrcpy.restoreBundledRuntime() : await window.scrcpy.installRuntimeUpdate()
    if (!result.ok) throw new Error(result.error?.detail || operationErrorMessage(result, t('runtimeUpdateFailed')))
    if (restore) config.runtime.scrcpyPath = ''
    runtimeUpdate.value = null
    runtimeUpdateMessage.value = t(restore ? 'runtimeRestored' : 'runtimeUpdated')
    await refreshEnvironment()
    await refreshDevices()
    await startTrackingDevices()
  } catch (error) {
    runtimeUpdateError.value = error instanceof Error ? error.message : String(error)
  } finally {
    runtimeUpdateBusy.value = false
  }
}

async function refreshDevices(notifyError = false): Promise<void> {
  if (loadingDevices.value) return
  loadingDevices.value = true
  const result = await window.scrcpy.listDevices(runtimeSnapshot())
  loadingDevices.value = false
  if (!result.ok) {
    devices.value = []
    if (notifyError) toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  await applyDeviceSnapshot(result.data || [])
}

async function applyDeviceSnapshot(nextDevices: Device[]): Promise<void> {
  devices.value = [...new Map(nextDevices.map((device) => [device.serial, device])).values()]
  const available = new Set(devices.value.map((device) => device.serial))
  selectedSerials.value = selectedSerials.value.filter((serial) => available.has(serial))
  for (const serial of autoLaunchAttempted) {
    if (!available.has(serial)) autoLaunchAttempted.delete(serial)
  }
  if (config.autoSelectFirstDevice && !selectedSerials.value.length) {
    const first = devices.value.find((device) => device.state === 'device')
    if (first) selectedSerials.value = [first.serial]
  }
  if (environment.value?.scrcpy.ok) {
    for (const device of devices.value.filter((item) => item.state === 'device' && config.autoLaunchDevices[item.serial])) {
      if (autoLaunchAttempted.has(device.serial) || activeSerials.value.has(device.serial)) continue
      const launch = launchSnapshot(device.serial)
      if (launch.scene === 'otg') continue
      autoLaunchAttempted.add(device.serial)
      const startResult = await window.scrcpy.start(runtimeSnapshot(), [{ serial: device.serial, launch }])
      if (!startResult.ok) toast('error', operationErrorMessage(startResult, t('operationFailed')))
    }
  }
}

async function handleDeviceEvent(event: DeviceTrackerEvent): Promise<void> {
  trackerStatus.value = event.status
  trackerSource.value = event.source
  if (event.status === 'tracking' && event.revision > 0) await applyDeviceSnapshot(event.devices)
}

async function startTrackingDevices(): Promise<void> {
  const result = await window.scrcpy.trackDevices(runtimeSnapshot())
  if (!result.ok) {
    trackerStatus.value = 'error'
    toast('error', operationErrorMessage(result, t('trackerFailed')))
    return
  }
  await applyDeviceSnapshot(result.data || [])
}

function handleVisibilityChange(): void {
  void window.scrcpy.setDeviceTrackerVisibility(!document.hidden)
}

function toggleSelectAll(): void {
  selectedSerials.value = allSelected.value ? [] : usableDevices.value.map((device) => device.serial)
}

watch(() => backgroundRecordings.value.length, (count) => {
  recordingClock.value = Date.now()
  if (count && !recordingTimer) {
    recordingTimer = setInterval(() => { recordingClock.value = Date.now() }, 1000)
  } else if (!count && recordingTimer) {
    clearInterval(recordingTimer)
    recordingTimer = undefined
  }
})

function recordingDuration(session: ScrcpySession): string {
  const started = Date.parse(session.startedAt || session.createdAt)
  const seconds = Number.isFinite(started) ? Math.max(0, Math.floor((recordingClock.value - started) / 1000)) : 0
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

async function startRecording(): Promise<void> {
  if (!canStartRecording.value) return
  recordingBusy.value = true
  try {
    const launches = selectedSerials.value.map((serial) => ({ serial, launch: launchSnapshot(serial) }))
    const result = await window.scrcpy.start(runtimeSnapshot(), launches)
    if (!result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
  } catch (error) {
    toast('error', String(error))
  } finally {
    recordingBusy.value = false
  }
}

async function stopRecording(): Promise<void> {
  recordingBusy.value = true
  try {
    await Promise.all(backgroundRecordings.value.filter((session) => session.state !== 'stopping')
      .map((session) => stopSession(session.id)))
  } catch (error) {
    toast('error', String(error))
  } finally {
    recordingBusy.value = false
  }
}

async function launchSelected(): Promise<void> {
  if (config.launch.scene === 'record-only') return startRecording()
  if (config.launch.scene === 'otg') {
    const result = await window.scrcpy.startOtg(runtimeSnapshot(), launchSnapshot(), otgUsbSerial.value.trim())
    if (!result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  const launches = selectedSerials.value.map((serial) => ({ serial, launch: launchSnapshot(serial) }))
  if (launches.some((item) => item.launch.scene === 'otg')) {
    toast('error', t('otgProfileLaunchHint'))
    return
  }
  const result = await window.scrcpy.start(runtimeSnapshot(), launches)
  if (!result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
}

async function previewSelected(): Promise<void> {
  if (config.launch.scene === 'otg') {
    const result = await window.scrcpy.previewOtg(launchSnapshot(), otgUsbSerial.value.trim())
    if (!result.ok || !result.data) {
      toast('error', operationErrorMessage(result, t('commandPreviewFailed')))
      return
    }
    commandPreviews.value = [result.data]
    return
  }
  const launches = selectedSerials.value.map((serial) => {
    const profileId = config.deviceProfiles[serial]
    const profile = profileId ? config.profiles.find((item) => item.id === profileId) : undefined
    const baseLaunch = config.launch.scene === 'record-only' ? config.launch : profile?.launch || config.launch
    return {
      serial,
      launch: launchSnapshot(serial),
      source: profile && config.launch.scene !== 'record-only' ? 'profile' as const : 'global' as const,
      profileName: profile?.name,
      deviceWindowTitleOverride: Boolean(config.deviceAliases[serial]?.trim() && !baseLaunch.windowTitle.trim())
    }
  })
  if (launches.some((item) => item.launch.scene === 'otg')) {
    toast('error', t('otgProfileLaunchHint'))
    return
  }
  const result = await window.scrcpy.preview(launches)
  if (!result.ok) {
    toast('error', operationErrorMessage(result, t('commandPreviewFailed')))
    return
  }
  commandPreviews.value = result.data || []
}

function sceneSupported(scene: SceneKind): boolean {
  const features = environment.value?.scrcpy.capabilities?.features
  return features ? features[sceneFeature[scene]] : true
}

function selectScene(scene: SceneKind): void {
  if (!sceneSupported(scene)) return
  selectLaunchScene(config.launch, scene)
  commandPreviews.value = []
}

async function probeCapabilities(refresh = false): Promise<void> {
  if (!probeSerial.value || probingCapabilities.value) return
  probingCapabilities.value = true
  const result = await window.scrcpy.probeDeviceCapabilities(runtimeSnapshot(), probeSerial.value, refresh)
  probingCapabilities.value = false
  if (!result.ok || !result.data) {
    toast('error', operationErrorMessage(result, t('capabilityProbeFailed')))
    return
  }
  deviceCapabilities.value = result.data
}

function selectCamera(event: Event): void {
  config.launch.cameraId = (event.target as HTMLSelectElement).value
  if (config.launch.cameraId) config.launch.cameraFacing = 'default'
  config.launch.cameraSize = { width: 0, height: 0 }
  config.launch.cameraHighSpeed = false
  config.launch.cameraFps = 0
}

function applyVirtualDisplayPreset(preset: 'presentation' | 'desktop' | 'isolated'): void {
  const startApp = config.launch.virtualDisplay.startApp || (preset === 'desktop' ? 'com.android.settings' : '')
  if (preset === 'presentation') {
    Object.assign(config.launch.virtualDisplay, {
      width: 1920, height: 1080, dpi: 240, systemDecorations: true, destroyContent: true,
      flexDisplay: false, keepActive: true, imePolicy: 'default', startApp
    })
  } else if (preset === 'desktop') {
    Object.assign(config.launch.virtualDisplay, {
      width: 1280, height: 960, dpi: 160, systemDecorations: true, destroyContent: false,
      flexDisplay: true, keepActive: true, imePolicy: 'local', startApp
    })
  } else {
    Object.assign(config.launch.virtualDisplay, {
      width: 1280, height: 720, dpi: 240, systemDecorations: false, destroyContent: true,
      flexDisplay: false, keepActive: true, imePolicy: 'local', startApp
    })
  }
}

function previewLabel(serial: string): string {
  return config.deviceAliases[serial]?.trim() || devices.value.find((device) => device.serial === serial)?.model || serial
}

function previewArgv(preview: CommandPreview): string {
  return JSON.stringify(['scrcpy', ...preview.args])
}

function previewSource(detail: CommandPreview['details'][number]): string {
  if (detail.source === 'profile' && detail.sourceLabel) return `${t('sourceProfile')}: ${detail.sourceLabel}`
  return t(`source_${detail.source}`)
}

async function stop(serial: string): Promise<void> {
  const result = await window.scrcpy.stop(serial)
  if (!result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function rememberWirelessTarget(address: string): void {
  const normalized = address.trim()
  if (!normalized || config.wirelessTargets.some((target) => target.address === normalized)) return
  config.wirelessTargets.push({ id: newId(), name: normalized, address: normalized, autoConnect: false })
}

async function connect(address = wirelessTarget.value, notify = true): Promise<boolean> {
  const target = address.trim()
  const result = await window.scrcpy.connect(runtimeSnapshot(), target)
  if (!result.ok) {
    if (notify) toast('error', operationErrorMessage(result, t('operationFailed')))
    return false
  }
  wirelessTarget.value = target
  rememberWirelessTarget(target)
  if (notify) toast('success', t('connected'))
  await refreshDevices()
  return true
}

async function connectSaved(target: WirelessTarget): Promise<void> {
  await connect(target.address)
}

function forgetWirelessTarget(id: string): void {
  const index = config.wirelessTargets.findIndex((target) => target.id === id)
  if (index >= 0) config.wirelessTargets.splice(index, 1)
}

async function pair(): Promise<void> {
  const result = await window.scrcpy.pair(runtimeSnapshot(), pairTarget.value, pairingCode.value)
  if (!result.ok) {
    toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  pairingCode.value = ''
  toast('success', t('paired'))
}

async function disconnect(serial: string): Promise<void> {
  const result = await window.scrcpy.disconnect(runtimeSnapshot(), serial)
  if (!result.ok) {
    toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  toast('success', t('disconnected'))
  await refreshDevices()
}

async function setWorkspaceSection(section: WorkspaceSection): Promise<void> {
  workspaceSection.value = section
  workspaceResults.value = []
  if (section === 'overview' && !deviceOverview.value) await loadDeviceOverview()
  if (section === 'apps' && !installedApps.value.length) await loadInstalledApps()
}

async function loadDeviceOverview(): Promise<void> {
  if (!controlSerial.value || loadingOverview.value) return
  loadingOverview.value = true
  const result = await window.scrcpy.getDeviceOverview(runtimeSnapshot(), controlSerial.value)
  loadingOverview.value = false
  if (result.ok) deviceOverview.value = result.data || null
  else toast('error', operationErrorMessage(result, t('deviceOverviewFailed')))
}

async function loadInstalledApps(refresh = false): Promise<void> {
  if (!controlSerial.value || loadingApps.value) return
  loadingApps.value = true
  const result = await window.scrcpy.listApps(runtimeSnapshot(), controlSerial.value, refresh)
  loadingApps.value = false
  if (result.ok) installedApps.value = result.data || []
  else toast('error', operationErrorMessage(result, t('appListFailed')))
}

async function startInstalledApp(app: InstalledApp): Promise<void> {
  if (!controlSerial.value) return
  const result = await window.scrcpy.startApp(runtimeSnapshot(), controlSerial.value, app.packageId)
  if (result.ok) toast('success', `${t('appStarted')} ${app.packageId}`)
  else toast('error', operationErrorMessage(result, t('appStartFailed')))
}

function summarizeWorkspaceResults(): void {
  const failed = workspaceResults.value.filter((result) => !result.ok).length
  const skipped = workspaceResults.value.filter((result) =>
    result.ok && result.data && 'skipped' in result.data && result.data.skipped
  ).length
  if (failed) toast('error', `${failed} ${t('batchItemsFailed')}`)
  else toast('success', `${workspaceResults.value.length - skipped} ${t('batchItemsCompleted')}${skipped ? ` · ${skipped} ${t('skipped')}` : ''}`)
}

async function pushSelectedFiles(): Promise<void> {
  if (!workspaceTargets.value.length || workspaceBusy.value) return
  workspaceResults.value = []
  workspaceProgress.value = []
  workspaceBusy.value = true
  const result = await window.scrcpy.pushFiles(runtimeSnapshot(), workspaceTargets.value, fileTarget.value, fileConflict.value)
  workspaceBusy.value = false
  if (!result.ok) {
    if (result.error?.code !== 'FILE_SELECTION_CANCELED') toast('error', operationErrorMessage(result, t('filePushFailed')))
    return
  }
  config.launch.pushTarget = fileTarget.value
  workspaceResults.value = result.data?.results || []
  summarizeWorkspaceResults()
}

async function installSelectedApk(): Promise<void> {
  if (!workspaceTargets.value.length || workspaceBusy.value) return
  if (installDowngrade.value && !window.confirm(t('confirmDowngrade'))) return
  workspaceResults.value = []
  workspaceProgress.value = []
  workspaceBusy.value = true
  const result = await window.scrcpy.installApk(
    runtimeSnapshot(), workspaceTargets.value, installReplace.value, installDowngrade.value
  )
  workspaceBusy.value = false
  if (!result.ok) {
    if (result.error?.code !== 'APK_SELECTION_CANCELED') toast('error', operationErrorMessage(result, t('apkInstallFailed')))
    return
  }
  workspaceResults.value = result.data?.results || []
  summarizeWorkspaceResults()
}

function workspaceResultMessage(result: BatchItemResult<FileTransferResult | ApkInstallResult>): string {
  if (!result.ok) return result.error?.message || t('operationFailed')
  if (result.data && 'skipped' in result.data && result.data.skipped) return t('skippedExisting')
  return result.data?.output || t('completed')
}

function handleBatchProgress(event: BatchProgressEvent): void {
  if (workspaceProgress.value.length && workspaceProgress.value[0].batchId !== event.batchId) workspaceProgress.value = []
  const index = workspaceProgress.value.findIndex((item) => item.targetId === event.targetId)
  if (index >= 0) workspaceProgress.value[index] = event
  else workspaceProgress.value.push(event)
}

function formatBytes(size: number): string {
  if (size < 1_024) return `${size} B`
  if (size < 1_024 * 1_024) return `${(size / 1_024).toFixed(1)} KiB`
  return `${(size / (1_024 * 1_024)).toFixed(1)} MiB`
}

async function loadArtifacts(): Promise<void> {
  if (loadingArtifacts.value) return
  loadingArtifacts.value = true
  const result = await window.scrcpy.listArtifacts({ limit: 5_000 })
  loadingArtifacts.value = false
  if (result.ok) artifacts.value = result.data || []
  else toast('error', operationErrorMessage(result, t('artifactListFailed')))
}

function artifactDeviceLabel(artifact: ArtifactRecord): string {
  if (!artifact.deviceId) return t('notApplicable')
  return config.deviceAliases[artifact.deviceId]?.trim() || artifact.deviceId
}

async function openArtifact(artifact: ArtifactRecord): Promise<void> {
  const result = await window.scrcpy.openArtifact(artifact.id)
  if (!result.ok) toast('error', operationErrorMessage(result, t('artifactOpenFailed')))
}

async function revealArtifact(artifact: ArtifactRecord): Promise<void> {
  const result = await window.scrcpy.revealArtifact(artifact.id)
  if (!result.ok) toast('error', operationErrorMessage(result, t('artifactRevealFailed')))
}

async function copyArtifactPath(artifact: ArtifactRecord): Promise<void> {
  const result = await window.scrcpy.copyArtifactPath(artifact.id)
  if (result.ok) toast('success', t('artifactPathCopied'))
  else toast('error', operationErrorMessage(result, t('artifactCopyFailed')))
}

async function deleteArtifact(artifact: ArtifactRecord, deleteFile: boolean): Promise<void> {
  const result = await window.scrcpy.deleteArtifact(artifact.id, deleteFile)
  if (!result.ok) {
    if (result.error?.code === 'ARTIFACT_DELETE_CANCELED') return
    toast('error', operationErrorMessage(result, t('artifactDeleteFailed')))
    return
  }
  artifacts.value = artifacts.value.filter((item) => item.id !== artifact.id)
  toast('success', deleteFile ? t('artifactFileDeleted') : t('artifactIndexDeleted'))
}

async function previewDiagnostics(): Promise<void> {
  if (preparingDiagnostics.value) return
  preparingDiagnostics.value = true
  const result = await window.scrcpy.previewDiagnostics(runtimeSnapshot())
  preparingDiagnostics.value = false
  if (result.ok) diagnosticPreview.value = result.data || null
  else toast('error', operationErrorMessage(result, t('diagnosticPreviewFailed')))
}

async function exportDiagnostics(): Promise<void> {
  if (!diagnosticPreview.value || preparingDiagnostics.value) return
  preparingDiagnostics.value = true
  const result = await window.scrcpy.exportDiagnostics(runtimeSnapshot())
  preparingDiagnostics.value = false
  if (!result.ok) {
    if (result.error?.code !== 'DIAGNOSTIC_EXPORT_CANCELED') toast('error', operationErrorMessage(result, t('diagnosticExportFailed')))
    return
  }
  diagnosticArtifact.value = result.data || null
  if (result.data) artifacts.value = [result.data, ...artifacts.value.filter((item) => item.id !== result.data?.id)]
  toast('success', t('diagnosticExported'))
}

async function openIssueHelper(artifact: ArtifactRecord | null = diagnosticArtifact.value): Promise<void> {
  const result = await window.scrcpy.openIssueHelper(artifact?.id)
  if (!result.ok) toast('error', operationErrorMessage(result, t('issueHelperFailed')))
}

async function chooseRecordPath(): Promise<void> {
  const path = await window.scrcpy.chooseRecordPath()
  if (path) config.launch.recordPath = path
}

async function chooseRecordDirectory(): Promise<void> {
  const path = await window.scrcpy.chooseRecordDirectory()
  if (path) config.launch.recordDirectory = path
}

function saveProfile(): void {
  const name = profileName.value.trim()
  if (!name) {
    toast('error', t('profileNameRequired'))
    return
  }
  if (name.length > 80 || profileNameExists(name)) {
    toast('error', t('profileNameUnique'))
    return
  }
  config.profiles.push({ id: newId(), name, launch: launchSnapshot() })
  profileName.value = ''
  toast('success', t('profileSaved'))
}

function profileNameKey(name: string): string {
  return name.trim().toLocaleLowerCase(config.locale)
}

function profileNameExists(name: string, excludingId = ''): boolean {
  const key = profileNameKey(name)
  return config.profiles.some((profile) => profile.id !== excludingId && profileNameKey(profile.name) === key)
}

function renameProfile(profile: LaunchProfile, event: Event): void {
  const input = event.target as HTMLInputElement
  const name = input.value.trim()
  if (!name || name.length > 80 || profileNameExists(name, profile.id)) {
    input.value = profile.name
    toast('error', t('profileNameUnique'))
    return
  }
  profile.name = name
}

function applyProfile(profile: LaunchProfile): void {
  Object.assign(config.launch, structuredClone(toRaw(profile.launch)))
  toast('success', t('profileApplied'))
}

function updateProfile(profile: LaunchProfile): void {
  profile.launch = launchSnapshot()
  toast('success', t('profileUpdated'))
}

function deleteProfile(id: string): void {
  const references = Object.values(config.deviceProfiles).filter((profileId) => profileId === id).length +
    config.groups.filter((group) => group.defaultProfileId === id).length
  if (references && !window.confirm(`${references} ${t('confirmDeleteReferencedProfile')}`)) return
  const index = config.profiles.findIndex((profile) => profile.id === id)
  if (index >= 0) config.profiles.splice(index, 1)
  for (const [serial, profileId] of Object.entries(config.deviceProfiles)) {
    if (profileId === id) delete config.deviceProfiles[serial]
  }
  for (const group of config.groups) {
    if (group.defaultProfileId === id) group.defaultProfileId = undefined
  }
}

async function exportProfile(profile: LaunchProfile): Promise<void> {
  if (profileTransferBusy.value) return
  profileTransferBusy.value = true
  const result = await window.scrcpy.exportProfile(structuredClone(toRaw(profile)))
  profileTransferBusy.value = false
  if (!result.ok) {
    if (result.error?.code !== 'PROFILE_EXPORT_CANCELED') toast('error', operationErrorMessage(result, t('profileExportFailed')))
    return
  }
  toast('success', t('profileExported'))
}

async function previewProfileImport(): Promise<void> {
  if (profileTransferBusy.value) return
  profileTransferBusy.value = true
  const result = await window.scrcpy.previewProfileImport(runtimeSnapshot())
  profileTransferBusy.value = false
  if (!result.ok) {
    if (result.error?.code !== 'PROFILE_IMPORT_CANCELED') toast('error', operationErrorMessage(result, t('profileImportFailed')))
    return
  }
  profileImportPreview.value = result.data || null
  profileImportStrategy.value = 'duplicate'
  keepImportedPaths.value = false
}

async function commitProfileImport(): Promise<void> {
  if (!profileImportPreview.value || profileTransferBusy.value) return
  profileTransferBusy.value = true
  const result = await window.scrcpy.commitProfileImport(
    profileImportPreview.value.token,
    profileImportStrategy.value,
    keepImportedPaths.value
  )
  profileTransferBusy.value = false
  if (!result.ok || !result.data) {
    toast('error', operationErrorMessage(result, t('profileImportFailed')))
    return
  }
  const commit = result.data
  if (commit.keptExisting) {
    profileImportPreview.value = null
    toast('info', t('profileKeptExisting'))
    return
  }
  const importedProfile = commit.profile
  const index = commit.replacedProfileId
    ? config.profiles.findIndex((profile) => profile.id === commit.replacedProfileId)
    : -1
  if (index >= 0) config.profiles[index] = importedProfile
  else config.profiles.push(importedProfile)
  profileImportPreview.value = null
  toast('success', t('profileImported'))
}

function assignProfile(serial: string, event: Event): void {
  const profileId = (event.target as HTMLSelectElement).value
  if (profileId) config.deviceProfiles[serial] = profileId
  else delete config.deviceProfiles[serial]
}

function actionLabel(action: DeviceControlAction): string {
  const keys: Record<DeviceControlAction, string> = {
    back: 'actionBack', home: 'actionHome', 'app-switch': 'actionAppSwitch', menu: 'actionMenu',
    'volume-up': 'actionVolumeUp', 'volume-down': 'actionVolumeDown', power: 'actionPower',
    'screen-on': 'actionScreenOn', 'screen-off': 'actionScreenOff', rotate: 'actionRotate', 'auto-rotate': 'actionAutoRotate',
    'show-touches-on': 'actionTouchesOn', 'show-touches-off': 'actionTouchesOff'
  }
  return t(keys[action])
}

const shortcutModifierLabel = computed(() => {
  const profileId = config.deviceProfiles[controlSerial.value]
  const profile = config.profiles.find((item) => item.id === profileId)
  const runningSession = [...sessions.value].reverse().find((session) =>
    session.serialAtLaunch === controlSerial.value && sessionIsActive(session))
  const modifier = runningSession?.args.find((arg) => arg.startsWith('--shortcut-mod='))?.split('=')[1] ||
    (profile?.launch || config.launch).shortcutModifier
  if (modifier === 'default') return isMac ? '⌘' : 'MOD'
  if (modifier.endsWith('super')) return isMac ? '⌘' : 'Super'
  if (modifier.endsWith('alt')) return isMac ? '⌥' : 'Alt'
  return 'Ctrl'
})

function actionShortcut(action: DeviceControlAction): string {
  if (isMac) {
    if (action === 'auto-rotate') return '⌘⌥R'
    if (action === 'show-touches-on') return '⌘⌥T'
    if (action === 'show-touches-off') return '⌘⌥⇧T'
  }
  const key: Partial<Record<DeviceControlAction, string>> = {
    back: 'B', home: 'H', 'app-switch': 'S', menu: 'M',
    'volume-down': '↓', 'volume-up': '↑', power: 'P',
    'screen-off': 'O', 'screen-on': '⇧O', rotate: 'R'
  }
  return key[action] ? `${shortcutModifierLabel.value}${key[action]}` : '—'
}

async function sendControlAction(action: DeviceControlAction): Promise<void> {
  if (!controlSerial.value) return
  const actionAt = Date.now()
  const result = await window.scrcpy.control(runtimeSnapshot(), controlSerial.value, action)
  if (!result.ok) {
    toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  if (recordingAutomation.value) {
    const delayMs = lastRecordedActionAt ? Math.min(60_000, actionAt - lastRecordedActionAt) : 0
    if (delayMs) recordedSteps.value.push({ type: 'delay', durationMs: delayMs })
    recordedSteps.value.push({ type: 'control', action })
    lastRecordedActionAt = actionAt
  }
}

async function takeScreenshot(): Promise<void> {
  if (!controlSerial.value) return
  const result = await window.scrcpy.screenshot(runtimeSnapshot(), controlSerial.value)
  if (!result.ok) {
    if (result.error?.code !== 'SCREENSHOT_CANCELED') toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  toast('success', `${t('screenshotSaved')} ${result.data}`)
}

async function copyScreenshot(): Promise<void> {
  if (!controlSerial.value) return
  const result = await window.scrcpy.copyScreenshot(runtimeSnapshot(), controlSerial.value)
  if (!result.ok) {
    toast('error', operationErrorMessage(result, t('operationFailed')))
    return
  }
  toast('success', t('screenshotCopied'))
}

function startAutomationRecording(): void {
  recordedSteps.value = []
  automationName.value = ''
  lastRecordedActionAt = 0
  recordingAutomation.value = true
}

function stopAutomationRecording(): void {
  recordingAutomation.value = false
}

function saveAutomation(): void {
  const name = automationName.value.trim() || `${t('automation')} ${config.automations.length + 1}`
  if (!recordedSteps.value.length) {
    toast('error', t('automationEmpty'))
    return
  }
  const macro: AutomationMacro = {
    id: newId(), name, description: '', schemaVersion: 2,
    design: { orientation: 'any', aspectRatio: 0 },
    steps: structuredClone(toRaw(recordedSteps.value))
  }
  config.automations.push(macro)
  recordedSteps.value = []
  automationName.value = ''
  toast('success', t('automationSaved'))
}

async function replayAutomation(macro: AutomationMacro): Promise<void> {
  if (!controlSerial.value || replayingAutomation.value) return
  selectedSerials.value = [controlSerial.value]
  selectedGroupId.value = ''
  batchActionType.value = 'automation'
  batchAutomationId.value = macro.id
  activeTab.value = 'automations'
  await inspectBatch()
}

function deleteAutomation(id: string): void {
  const index = config.automations.findIndex((macro) => macro.id === id)
  if (index >= 0) config.automations.splice(index, 1)
}

function resetGroupForm(): void {
  editingGroupId.value = ''
  groupName.value = ''
  groupDescription.value = ''
  groupProfileId.value = ''
  groupConcurrency.value = 3
}

function saveGroup(): void {
  const name = groupName.value.trim()
  const existing = config.groups.find((group) => group.id === editingGroupId.value)
  const connected = new Set(devices.value.map((device) => device.serial))
  const unavailableMembers = existing?.serials.filter((serial) => !connected.has(serial)) || []
  const members = [...new Set([...selectedSerials.value, ...unavailableMembers])]
  if (!name || !members.length) {
    toast('error', t('groupNameAndDevicesRequired'))
    return
  }
  const group: DeviceGroupView = {
    id: editingGroupId.value || newId(),
    name,
    description: groupDescription.value.trim(),
    serials: members,
    defaultProfileId: groupProfileId.value || undefined,
    concurrencyLimit: Math.max(1, Math.min(8, Math.trunc(groupConcurrency.value || 3)))
  }
  const index = config.groups.findIndex((item) => item.id === group.id)
  if (index >= 0) config.groups[index] = group
  else config.groups.push(group)
  selectedGroupId.value = group.id
  resetGroupForm()
  toast('success', t('groupSaved'))
}

function editGroup(group: DeviceGroupView): void {
  editingGroupId.value = group.id
  groupName.value = group.name
  groupDescription.value = group.description
  groupProfileId.value = group.defaultProfileId || ''
  groupConcurrency.value = group.concurrencyLimit
  selectedSerials.value = group.serials.filter((serial) => devices.value.some((device) => device.serial === serial))
}

function selectGroup(group: DeviceGroupView): void {
  selectedGroupId.value = group.id
  const online = new Set(devices.value.map((device) => device.serial))
  selectedSerials.value = group.serials.filter((serial) => online.has(serial))
  const first = group.serials.find((serial) => online.has(serial))
  if (first) controlSerial.value = first
}

function deleteGroup(id: string): void {
  const index = config.groups.findIndex((group) => group.id === id)
  if (index >= 0) config.groups.splice(index, 1)
  if (selectedGroupId.value === id) selectedGroupId.value = ''
  if (editingGroupId.value === id) resetGroupForm()
}

function removeGroupMember(group: DeviceGroupView, serial: string): void {
  const index = group.serials.indexOf(serial)
  if (index >= 0) group.serials.splice(index, 1)
  if (selectedGroupId.value === group.id) selectedSerials.value = selectedSerials.value.filter((item) => item !== serial)
}

function createAutomation(): void {
  automationDraft.value = {
    id: '', name: '', description: '', schemaVersion: 2,
    design: { orientation: 'any', aspectRatio: 0 }, steps: []
  }
}

function editAutomation(macro: AutomationMacro): void {
  automationDraft.value = structuredClone(toRaw(macro))
  activeTab.value = 'automations'
}

function automationStepLabel(step: AutomationStep): string {
  if (step.type === 'control') return actionLabel(step.action)
  if (step.type === 'delay') return `${t('delay')} · ${step.durationMs} ms`
  if (step.type === 'tap') return `${t('tap')} · ${step.x.toFixed(2)}, ${step.y.toFixed(2)}`
  if (step.type === 'swipe') return `${t('swipe')} · ${step.from.x.toFixed(2)},${step.from.y.toFixed(2)} → ${step.to.x.toFixed(2)},${step.to.y.toFixed(2)}`
  if (step.type === 'text') return `${t('textInput')} · ${step.value}`
  if (step.type === 'start-app') return `${t('startApp')} · ${step.packageId}`
  if (step.type === 'screenshot') return `${t('screenshot')} · ${step.label || t('automatic')}`
  return `${t('assertDevice')} · ${step.condition.type}`
}

function addAutomationStep(): void {
  let step: AutomationStep
  if (newStepType.value === 'control') step = { type: 'control', action: newStepControl.value }
  else if (newStepType.value === 'delay') step = { type: 'delay', durationMs: Math.max(0, Math.min(60_000, Math.trunc(newStepDuration.value))) }
  else if (newStepType.value === 'tap') step = {
    type: 'tap', x: Math.max(0, Math.min(1, newStepNumberA.value)), y: Math.max(0, Math.min(1, newStepNumberB.value)), coordinateSpace: 'normalized'
  }
  else if (newStepType.value === 'swipe') step = {
    type: 'swipe',
    from: { x: Math.max(0, Math.min(1, newStepNumberA.value)), y: Math.max(0, Math.min(1, newStepNumberB.value)) },
    to: { x: Math.max(0, Math.min(1, newStepNumberC.value)), y: Math.max(0, Math.min(1, newStepNumberD.value)) },
    durationMs: Math.max(1, Math.min(10_000, Math.trunc(newStepDuration.value || 300))), coordinateSpace: 'normalized'
  }
  else if (newStepType.value === 'text') {
    if (!newStepText.value.trim()) return toast('error', t('stepValueRequired'))
    step = { type: 'text', value: newStepText.value, sensitive: false }
  } else if (newStepType.value === 'start-app') {
    if (!newStepText.value.trim()) return toast('error', t('stepValueRequired'))
    step = { type: 'start-app', packageId: newStepText.value.trim() }
  } else if (newStepType.value === 'screenshot') {
    step = { type: 'screenshot', label: newStepText.value.trim() || undefined }
  } else {
    step = {
      type: 'assert-device',
      condition: { type: 'orientation', value: newStepText.value === 'landscape' ? 'landscape' : 'portrait' }
    }
  }
  if (automationDraft.value.steps.length >= 200) return toast('error', t('automationTooLarge'))
  automationDraft.value.steps.push(step)
  newStepText.value = ''
}

function moveAutomationStep(index: number, direction: -1 | 1): void {
  const target = index + direction
  if (target < 0 || target >= automationDraft.value.steps.length) return
  const [step] = automationDraft.value.steps.splice(index, 1)
  automationDraft.value.steps.splice(target, 0, step)
}

function removeAutomationStep(index: number): void {
  automationDraft.value.steps.splice(index, 1)
}

function saveAutomationDraft(): void {
  const draft = structuredClone(toRaw(automationDraft.value))
  draft.name = draft.name.trim()
  draft.description = draft.description.trim()
  if (!draft.name || !draft.steps.length) return toast('error', t('automationNameAndStepsRequired'))
  draft.id ||= newId()
  draft.schemaVersion = 2
  const index = config.automations.findIndex((item) => item.id === draft.id)
  if (index >= 0) config.automations[index] = draft
  else config.automations.push(draft)
  automationDraft.value = structuredClone(draft)
  toast('success', t('automationSaved'))
}

async function previewAutomationImport(): Promise<void> {
  automationTransferBusy.value = true
  const result = await window.scrcpy.previewAutomationImport()
  automationTransferBusy.value = false
  if (!result.ok || !result.data) {
    if (result.error?.code !== 'AUTOMATION_IMPORT_CANCELED') toast('error', operationErrorMessage(result, t('automationImportFailed')))
    return
  }
  automationImportPreview.value = result.data
  automationImportConfirmed.value = false
}

async function commitAutomationImport(): Promise<void> {
  if (!automationImportPreview.value || !automationImportConfirmed.value) return
  automationTransferBusy.value = true
  const result = await window.scrcpy.commitAutomationImport(automationImportPreview.value.token)
  automationTransferBusy.value = false
  if (!result.ok || !result.data) return toast('error', operationErrorMessage(result, t('automationImportFailed')))
  const imported = structuredClone(result.data)
  if (config.automations.some((item) => item.id === imported.id)) {
    imported.id = newId()
    imported.name = `${imported.name} (${t('copy')})`
  }
  config.automations.push(imported)
  automationImportPreview.value = null
  automationImportConfirmed.value = false
  toast('success', t('automationImported'))
}

async function exportAutomation(macro: AutomationMacro): Promise<void> {
  automationTransferBusy.value = true
  const result = await window.scrcpy.exportAutomation(structuredClone(toRaw(macro)))
  automationTransferBusy.value = false
  if (!result.ok && result.error?.code !== 'AUTOMATION_EXPORT_CANCELED') toast('error', operationErrorMessage(result, t('automationExportFailed')))
}

function launchForBatch(serial: string): LaunchConfig {
  const group = selectedGroup.value
  const profile = group?.defaultProfileId ? config.profiles.find((item) => item.id === group.defaultProfileId) : undefined
  if (!profile) return launchSnapshot(serial)
  const launch = structuredClone(toRaw(profile.launch))
  const alias = config.deviceAliases[serial]?.trim()
  if (alias && !launch.windowTitle.trim()) launch.windowTitle = alias
  return launch
}

function buildBatchAction(): BatchAction | undefined {
  if (batchActionType.value === 'launch') {
    const launches = batchTargetSerials.value.map((serial) => ({ serial, launch: launchForBatch(serial) }))
    if (launches.some((item) => item.launch.scene === 'otg')) {
      toast('error', t('batchOtgUnsupported'))
      return
    }
    return { type: 'launch', launches }
  }
  if (batchActionType.value === 'control') return { type: 'control', action: batchControlAction.value }
  if (batchActionType.value === 'screenshot') return { type: 'screenshot' }
  if (batchActionType.value === 'file-push') {
    if (!fileTarget.value.trim()) {
      toast('error', t('targetDirectoryRequired'))
      return
    }
    return { type: 'file-push', target: fileTarget.value.trim(), conflict: fileConflict.value }
  }
  if (batchActionType.value === 'apk-install') {
    return { type: 'apk-install', replace: installReplace.value, downgrade: installDowngrade.value }
  }
  if (batchActionType.value === 'start-app') {
    if (!batchPackageId.value.trim()) {
      toast('error', t('packageIdRequired'))
      return
    }
    return { type: 'start-app', packageId: batchPackageId.value.trim() }
  }
  if (!batchAutomation.value) {
    toast('error', t('chooseAutomation'))
    return
  }
  return { type: 'automation', automation: structuredClone(toRaw(batchAutomation.value)) }
}

async function inspectBatch(): Promise<void> {
  if (!batchTargetSerials.value.length) return toast('error', t('chooseBatchTargets'))
  const action = buildBatchAction()
  if (!action) return
  batchBusy.value = true
  batchRunReport.value = null
  batchRunEvents.value = []
  const result = await window.scrcpy.preflightBatch(runtimeSnapshot(), {
    serials: batchTargetSerials.value,
    action,
    concurrencyLimit: selectedGroup.value?.concurrencyLimit || 3
  })
  batchBusy.value = false
  if (!result.ok || !result.data) return toast('error', operationErrorMessage(result, t('batchPreflightFailed')))
  batchPreflight.value = result.data
  batchDangerousConfirmed.value = false
}

async function runBatch(): Promise<void> {
  if (!batchPreflight.value || activeBatchRunId.value) return
  batchBusy.value = true
  const result = await window.scrcpy.startBatch(
    runtimeSnapshot(), batchPreflight.value.token, batchPassingOnly.value, batchDangerousConfirmed.value
  )
  batchBusy.value = false
  if (!result.ok || !result.data) return toast('error', operationErrorMessage(result, t('batchStartFailed')))
  activeBatchRunId.value = result.data
  batchPreflight.value = null
}

async function cancelBatch(): Promise<void> {
  if (!activeBatchRunId.value) return
  const result = await window.scrcpy.cancelBatch(activeBatchRunId.value)
  if (!result.ok) toast('error', operationErrorMessage(result, t('batchCancelFailed')))
}

function handleBatchRun(event: BatchRunEvent): void {
  batchRunEvents.value.push(event)
  if (batchRunEvents.value.length > 500) batchRunEvents.value.splice(0, batchRunEvents.value.length - 500)
  if (event.report) {
    batchRunReport.value = event.report
    activeBatchRunId.value = ''
    toast(event.report.state === 'completed' ? 'success' : 'info', event.message)
  }
}

async function applyBossKey(notify = false): Promise<void> {
  const result = await window.scrcpy.setBossKey(config.bossKeyEnabled, config.bossKeyAccelerator)
  if (notify && !result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
}

function resetSettings(): void {
  const defaults = defaultPersistedConfig(config.locale)
  Object.assign(config.launch, defaults.launch)
  config.muteNotifications = defaults.muteNotifications
  config.minimizeToTray = defaults.minimizeToTray
  config.killAdbOnQuit = defaults.killAdbOnQuit
  config.bossKeyEnabled = defaults.bossKeyEnabled
  config.bossKeyAccelerator = defaults.bossKeyAccelerator
  config.autoSelectFirstDevice = defaults.autoSelectFirstDevice
}

function openGithub(): void {
  void window.scrcpy.openExternal('https://github.com/SimonAKing/scrcpy-gui')
}

function handleStatus(event: ScrcpyStatusEvent): void {
  if (event.status === 'running') toast('success', `${event.serial}: ${t('launched')}`)
  if (event.status === 'stopped') toast('info', `${event.serial}: ${t('stopped')}`)
  if (event.status === 'error') toast('error', `${event.serial}: ${event.message}`)
}

function handleAppEvent(event: AppEvent): void {
  if (!logs.value.some((item) => item.id === event.id)) logs.value.push(event)
  if (logs.value.length > 1_000) logs.value.splice(0, logs.value.length - 1_000)
}

function eventError(event: AppEvent): StructuredError | undefined {
  const value = event.data?.error
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as Partial<StructuredError>
  return typeof candidate.code === 'string' && typeof candidate.stage === 'string' &&
    typeof candidate.message === 'string' && typeof candidate.retryable === 'boolean' &&
    Array.isArray(candidate.suggestedActions)
    ? candidate as StructuredError
    : undefined
}

async function clearLogs(): Promise<void> {
  await window.scrcpy.clearEvents()
  logs.value = []
}

function sessionIsActive(session: ScrcpySession): boolean {
  return ['queued', 'preflighting', 'launching', 'running', 'stopping'].includes(session.state)
}

function syncActiveSerials(): void {
  activeSerials.value = new Set(sessions.value.filter(sessionIsActive).map((session) => session.serialAtLaunch))
}

function handleSession(event: ScrcpySessionEvent): void {
  const index = sessions.value.findIndex((session) => session.id === event.session.id)
  if (index >= 0) sessions.value[index] = event.session
  else sessions.value.unshift(event.session)
  syncActiveSerials()
}

async function stopSession(id: string): Promise<void> {
  const result = await window.scrcpy.stopSession(id)
  if (!result.ok) toast('error', operationErrorMessage(result, t('operationFailed')))
}

async function stopAllSessions(): Promise<void> {
  const results = await Promise.all(sessions.value.filter(sessionIsActive).map((session) => window.scrcpy.stopSession(session.id)))
  const failed = results.filter((result) => !result.ok)
  if (failed.length) toast('error', `${failed.length} ${t('sessionsStopFailed')}`)
}

function sessionDeviceLabel(session: ScrcpySession): string {
  return config.deviceAliases[session.serialAtLaunch]?.trim() || session.serialAtLaunch
}

function sessionArgv(session: ScrcpySession): string {
  return JSON.stringify(['scrcpy', ...session.args])
}

function deviceSessionState(serial: string): ScrcpySession['state'] | undefined {
  return sessions.value.find((session) => session.serialAtLaunch === serial && sessionIsActive(session))?.state
}

function statusLabel(device: Device): string {
  const sessionState = deviceSessionState(device.serial)
  if (sessionState) return t(`sessionState_${sessionState}`)
  if (device.state === 'device') return device.connection === 'usb' ? t('usb') : t('wireless')
  if (device.state === 'offline') return t('offline')
  return device.state
}

onMounted(async () => {
  try {
    const loaded = await window.scrcpy.loadConfig(localStorage.getItem(STORAGE_KEY) || '', detectedLocale())
    Object.assign(config, loaded.config)
    configRevision = loaded.revision
    localStorage.setItem(MIGRATION_KEY, JSON.stringify({ schemaVersion: 3, ...loaded.migration }))
    await nextTick()
    configReady = true
    if (loaded.migration.source === 'legacy-v2') {
      toast('success', `${t('configMigrated')} ${loaded.migration.imported}/${loaded.migration.skipped}/${loaded.migration.invalid}`)
    }
  } catch (error) {
    toast('error', `${t('configLoadFailed')} ${error instanceof Error ? error.message : String(error)}`)
  }
  version.value = await window.scrcpy.getVersion()
  removeStatusListener = window.scrcpy.onStatus(handleStatus)
  removeSessionListener = window.scrcpy.onSession(handleSession)
  removeDeviceListener = window.scrcpy.onDevices((event) => void handleDeviceEvent(event))
  removeAppEventListener = window.scrcpy.onEvent(handleAppEvent)
  removeBatchProgressListener = window.scrcpy.onBatchProgress(handleBatchProgress)
  removeBatchRunListener = window.scrcpy.onBatchRun(handleBatchRun)
  removeScreenshotShortcutListener = window.scrcpy.onScreenshotShortcut((action) => {
    if (action === 'save') void takeScreenshot()
    else void copyScreenshot()
  })
  removeControlShortcutListener = window.scrcpy.onControlShortcut((action) => void sendControlAction(action))
  const historicalEvents = await window.scrcpy.listEvents({ limit: 1_000 })
  const liveEventIds = new Set(logs.value.map((event) => event.id))
  logs.value.unshift(...historicalEvents.filter((event) => !liveEventIds.has(event.id)))
  logs.value.sort((left, right) => left.timestamp.localeCompare(right.timestamp))
  document.addEventListener('visibilitychange', handleVisibilityChange)
  handleVisibilityChange()
  const listedSessions = await window.scrcpy.listSessions()
  const liveIds = new Set(sessions.value.map((session) => session.id))
  sessions.value.push(...listedSessions.filter((session) => !liveIds.has(session.id)))
  syncActiveSerials()
  await window.scrcpy.setMinimizeToTray(config.minimizeToTray)
  await window.scrcpy.setQuitBehavior(runtimeSnapshot(), config.killAdbOnQuit)
  await applyBossKey()
  await refreshEnvironment()
  if (environment.value?.adb.ok) {
    for (const target of config.wirelessTargets.filter((item) => item.autoConnect)) {
      await connect(target.address, false)
    }
  }
  await refreshDevices()
  await startTrackingDevices()
})

onBeforeUnmount(() => {
  if (recordingTimer) clearInterval(recordingTimer)
  removeStatusListener?.()
  removeSessionListener?.()
  removeDeviceListener?.()
  removeAppEventListener?.()
  removeBatchProgressListener?.()
  removeBatchRunListener?.()
  removeScreenshotShortcutListener?.()
  removeControlShortcutListener?.()
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <button class="brand" type="button" @click="activeTab = 'devices'">
        <span class="brand-mark">S</span>
        <span><strong>Scrcpy GUI</strong><small>v{{ version }}</small></span>
      </button>
      <nav class="tabs" aria-label="Main navigation">
        <button v-for="tab in (['devices', 'automations', 'sessions', 'artifacts', 'settings', 'logs'] as Tab[])" :key="tab" :class="{ active: activeTab === tab }" @click="activeTab = tab">
          {{ t(tab) }}
          <span v-if="tab === 'logs' && logs.length" class="count">{{ logs.length }}</span>
          <span v-else-if="tab === 'sessions' && sessions.filter(sessionIsActive).length" class="count">{{ sessions.filter(sessionIsActive).length }}</span>
        </button>
      </nav>
      <div class="top-actions">
        <div class="theme-toggle" role="radiogroup" :aria-label="t('theme')">
          <label v-for="option in themeOptions" :key="option.value" :title="t(option.label)">
            <input v-model="config.theme" type="radio" name="theme" :value="option.value" :aria-label="t(option.label)" />
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="option.icon" /></svg>
          </label>
        </div>
        <select v-model="config.locale" aria-label="Language">
          <option value="en">English</option><option value="ko-KR">한국어</option><option value="zh-CN">简体中文</option><option value="zh-TW">繁體中文</option><option value="ru">Русский</option>
        </select>
        <button class="secondary compact" @click="openGithub">{{ t('openGithub') }}</button>
      </div>
    </header>

    <main>
      <section v-if="activeTab === 'devices'" class="runtime-card">
        <div class="runtime-copy">
          <p class="eyebrow">{{ t('runtimeSetup') }}</p>
          <p class="muted">{{ t('runtimeHint') }}</p>
        </div>
        <div class="runtime-actions button-row nowrap">
          <button class="secondary compact" :disabled="runtimeUpdateBusy" @click="chooseScrcpy">{{ t('chooseScrcpy') }}</button>
          <button class="ghost compact" :disabled="loadingEnvironment" @click="refreshEnvironment(true)">{{ t('recheck') }}</button>
        </div>
        <div class="runtime-update">
          <div class="button-row">
            <button class="secondary compact" :disabled="runtimeUpdateBusy || !!config.runtime.scrcpyPath" @click="checkRuntimeUpdate">{{ t(runtimeUpdateBusy ? 'runtimeUpdating' : 'checkRuntimeUpdate') }}</button>
            <button v-if="runtimeUpdate?.available" class="primary compact" :disabled="runtimeUpdateBusy || !!config.runtime.scrcpyPath" @click="switchRuntime()">{{ t('installRuntimeUpdate') }} {{ runtimeUpdate.version }}</button>
            <button class="ghost compact" :disabled="runtimeUpdateBusy" @click="switchRuntime(true)">{{ t('restoreBundledRuntime') }}</button>
            <span v-if="runtimeUpdate && !runtimeUpdate.available" class="muted">{{ t('runtimeUpToDate') }} ({{ runtimeUpdate.version }})</span>
          </div>
          <p class="muted">{{ t(config.runtime.scrcpyPath ? 'runtimeCustomUpdateHint' : 'runtimeUpdateHint') }}</p>
          <p v-if="runtimeUpdateError" class="inline-warning" role="alert">{{ runtimeUpdateError }}</p>
          <p v-if="runtimeUpdateMessage" role="status">{{ runtimeUpdateMessage }}</p>
        </div>
        <div class="runtime-statuses">
          <div :class="['runtime-status', environment?.scrcpy.ok ? 'ok' : 'bad']">
            <span class="runtime-status-name"><i />scrcpy</span>
            <code :title="environment?.scrcpy.version">{{ runtimeVersion('scrcpy') }}</code>
          </div>
          <div :class="['runtime-status', environment?.adb.ok ? 'ok' : 'bad']">
            <span class="runtime-status-name"><i />adb</span>
            <code :title="environment?.adb.version">{{ runtimeVersion('adb') }}</code>
          </div>
        </div>
        <div v-if="environment?.scrcpy.ok" class="runtime-capabilities">
          <span class="runtime-capabilities-label">{{ t('runtimeCapabilities') }}</span>
          <span v-for="feature in availableCapabilities" :key="feature" class="capability-pill">{{ t(`capability_${feature}`) }}</span>
          <span v-if="!availableCapabilities.length" class="muted">{{ t('capabilitiesUnavailable') }}</span>
        </div>
        <p v-if="environment?.scrcpy.capabilityError" class="inline-warning runtime-capability-error">{{ t('capabilityProbeFailed') }}</p>
      </section>

      <template v-if="activeTab === 'devices'">
        <section class="section-heading">
          <div><p class="eyebrow">{{ t('connectedDevices') }}</p><h1>{{ devices.length }} {{ t('devices').toLowerCase() }}</h1><p class="tracker-summary">{{ t(`tracker_${trackerStatus}`) }} · {{ trackerSource === 'track' ? t('trackerLive') : t('trackerPolling') }}</p></div>
          <div class="button-row">
            <button class="ghost" :disabled="loadingDevices" @click="refreshDevices(true)">{{ t('refresh') }}</button>
            <button class="ghost" :disabled="!usableDevices.length" @click="toggleSelectAll">{{ t('selectAll') }}</button>
            <button class="ghost" :disabled="config.launch.scene !== 'otg' && !selectedSerials.length" @click="previewSelected">{{ t('previewCommand') }}</button>
            <button class="primary" :disabled="config.launch.scene === 'record-only' ? !canStartRecording : !environment?.scrcpy.ok || config.launch.scene !== 'otg' && !selectedSerials.length" @click="launchSelected">{{ config.launch.scene === 'record-only' ? t('startRecording') : config.launch.scene === 'otg' ? t('launchOtg') : t('launchSelected') }}</button>
          </div>
        </section>

        <section class="panel scene-builder">
          <div class="panel-title scene-builder-title">
            <div><p class="eyebrow">{{ t('sceneBuilder') }}</p><h2>{{ t(`scene_${config.launch.scene}`) }}</h2><p class="muted">{{ t(`sceneHint_${config.launch.scene}`) }}</p></div>
            <span class="scene-step">{{ t('sceneReviewHint') }}</span>
          </div>
          <div class="scene-picker" role="list" :aria-label="t('chooseScene')">
            <button v-for="scene in sceneKinds" :key="scene" :class="['scene-choice', { active: config.launch.scene === scene }]" :disabled="!sceneSupported(scene)" @click="selectScene(scene)">
              <strong>{{ t(`scene_${scene}`) }}</strong><small>{{ sceneSupported(scene) ? t(`sceneShort_${scene}`) : t('unsupportedByRuntime') }}</small>
            </button>
          </div>

          <div v-if="config.launch.scene !== 'otg'" class="scene-probe">
            <div><strong>{{ t('deviceCapabilities') }}</strong><small>{{ t('deviceCapabilitiesHint') }}</small></div>
            <select v-model="probeSerial"><option value="">{{ t('chooseDevice') }}</option><option v-for="device in usableDevices" :key="device.serial" :value="device.serial">{{ config.deviceAliases[device.serial] || device.model }} · {{ device.serial }}</option></select>
            <button class="secondary compact" :disabled="!probeSerial || probingCapabilities" @click="probeCapabilities(Boolean(deviceCapabilities))">{{ probingCapabilities ? t('probing') : deviceCapabilities ? t('refreshCapabilities') : t('inspectDevice') }}</button>
            <span v-if="deviceCapabilities" class="capability-cache">{{ deviceCapabilities.cached ? t('cachedResult') : t('liveResult') }} · {{ new Date(deviceCapabilities.capturedAt).toLocaleTimeString() }}</span>
          </div>
          <div v-if="deviceCapabilities && Object.keys(deviceCapabilities.errors).length" class="probe-errors">
            <span v-for="(error, probe) in deviceCapabilities.errors" :key="probe"><strong>{{ probe }}</strong>{{ error }}</span>
          </div>

          <div class="scene-form">
            <section v-if="config.launch.scene === 'screen'" class="scene-form-card">
              <div><strong>{{ t('screenSource') }}</strong><small>{{ t('screenSourceHint') }}</small></div>
              <label><span>{{ t('displayId') }}</span><select v-if="deviceCapabilities?.displays.length" v-model.number="config.launch.displayId"><option v-for="display in deviceCapabilities.displays" :key="display.id" :value="display.id">#{{ display.id }} · {{ display.width ? `${display.width}×${display.height}` : t('unknownSize') }}</option></select><input v-else v-model.number="config.launch.displayId" type="number" min="0" /></label>
              <div class="field-pair"><label><span>{{ t('maxSize') }}</span><input v-model.number="config.launch.maxSize" type="number" min="0" /></label><label><span>{{ t('maxFps') }}</span><input v-model.number="config.launch.maxFps" type="number" min="0" /></label></div>
            </section>

            <section v-if="config.launch.scene === 'camera'" class="scene-form-card camera-wizard">
              <div><strong>{{ t('cameraSource') }}</strong><small>{{ t('cameraSourceHint') }}</small></div>
              <label v-if="deviceCapabilities?.cameras.length"><span>{{ t('camera') }}</span><select :value="config.launch.cameraId" @change="selectCamera"><option value="">{{ t('automatic') }}</option><option v-for="camera in deviceCapabilities.cameras" :key="camera.id" :value="camera.id">#{{ camera.id }} · {{ t(`cameraFacing_${camera.facing}`) }} · {{ camera.sensorWidth }}×{{ camera.sensorHeight }}</option></select></label>
              <div v-else class="field-pair"><label><span>{{ t('cameraId') }}</span><input v-model.trim="config.launch.cameraId" placeholder="0" /></label><label><span>{{ t('cameraFacing') }}</span><select v-model="config.launch.cameraFacing"><option value="default">{{ t('automatic') }}</option><option value="front">{{ t('cameraFacing_front') }}</option><option value="back">{{ t('cameraFacing_back') }}</option><option value="external">{{ t('cameraFacing_external') }}</option></select></label></div>
              <div class="field-pair"><label><span>{{ t('cameraSize') }}</span><select v-if="cameraSizes.length" v-model="cameraSizeValue"><option value="">{{ t('automatic') }}</option><option v-for="size in cameraSizes" :key="`${size.width}x${size.height}-${size.highSpeed}`" :value="`${size.width}x${size.height}`">{{ size.width }}×{{ size.height }}<template v-if="size.fps.length"> · {{ size.fps.join('/') }} fps</template></option></select><div v-else class="number-row two"><input v-model.number="config.launch.cameraSize.width" type="number" min="0" placeholder="1920" /><input v-model.number="config.launch.cameraSize.height" type="number" min="0" placeholder="1080" /></div></label><label><span>{{ t('cameraFps') }}</span><select v-if="cameraFpsOptions.length" v-model.number="config.launch.cameraFps"><option :value="0">{{ t('automatic') }}</option><option v-for="fps in cameraFpsOptions" :key="fps" :value="fps">{{ fps }} fps</option></select><input v-else v-model.number="config.launch.cameraFps" type="number" min="0" /></label></div>
              <div class="field-pair"><label><span>{{ t('cameraZoom') }}</span><input v-model.number="config.launch.cameraZoom" type="number" min="1" :max="selectedCamera?.zoomRange?.max || 100" step="0.1" /><small v-if="selectedCamera?.zoomRange">{{ selectedCamera.zoomRange.min }}–{{ selectedCamera.zoomRange.max }}×</small></label><label><span>{{ t('audioSource') }}</span><select v-model="config.launch.audioSource"><option value="default">{{ t('cameraMicrophoneDefault') }}</option><option value="mic">{{ t('audioSource_mic') }}</option><option value="mic-camcorder">{{ t('audioSource_camcorder') }}</option><option value="output">{{ t('audioSource_output') }}</option><option value="playback">{{ t('audioSource_playback') }}</option></select></label></div>
              <label v-if="selectedCamera?.sizes.some(size => size.highSpeed)" class="toggle"><input v-model="config.launch.cameraHighSpeed" type="checkbox" /><span>{{ t('cameraHighSpeed') }}</span></label>
              <div v-if="environment?.scrcpy.capabilities?.features.v4l2" class="v4l2-fields"><label><span>{{ t('v4l2Sink') }}</span><input v-model.trim="config.launch.v4l2Sink" placeholder="/dev/video2" /></label><label><span>{{ t('v4l2Buffer') }}</span><input v-model.number="config.launch.v4l2Buffer" type="number" min="0" /></label><label class="toggle"><input v-model="config.launch.v4l2Playback" type="checkbox" /><span>{{ t('v4l2Playback') }}</span></label></div>
            </section>

            <section v-if="config.launch.scene === 'virtual-display'" class="scene-form-card">
              <div><strong>{{ t('virtualDisplay') }}</strong><small>{{ t('virtualDisplayHint') }}</small></div>
              <div class="preset-row"><button class="ghost compact" @click="applyVirtualDisplayPreset('presentation')">{{ t('presetPresentation') }}</button><button class="ghost compact" @click="applyVirtualDisplayPreset('desktop')">{{ t('presetDesktop') }}</button><button class="ghost compact" @click="applyVirtualDisplayPreset('isolated')">{{ t('presetIsolated') }}</button></div>
              <label><span>{{ t('startAppPackage') }}</span><input v-model.trim="config.launch.virtualDisplay.startApp" list="launchable-apps" placeholder="com.android.settings" /><datalist id="launchable-apps"><option v-for="app in visibleApps" :key="app.packageId" :value="app.packageId">{{ app.label }}</option></datalist></label>
              <div class="field-triple"><label><span>{{ t('width') }}</span><input v-model.number="config.launch.virtualDisplay.width" type="number" min="0" /></label><label><span>{{ t('height') }}</span><input v-model.number="config.launch.virtualDisplay.height" type="number" min="0" /></label><label><span>DPI</span><input v-model.number="config.launch.virtualDisplay.dpi" type="number" min="0" /></label></div>
              <div class="toggle-grid compact-grid"><label class="toggle"><input v-model="config.launch.virtualDisplay.systemDecorations" type="checkbox" /><span>{{ t('systemDecorations') }}</span></label><label class="toggle"><input v-model="config.launch.virtualDisplay.destroyContent" type="checkbox" /><span>{{ t('destroyContent') }}</span></label><label class="toggle"><input v-model="config.launch.virtualDisplay.flexDisplay" type="checkbox" /><span>{{ t('flexDisplay') }}</span></label><label class="toggle"><input v-model="config.launch.virtualDisplay.keepActive" type="checkbox" /><span>{{ t('keepActive') }}</span></label></div>
              <label><span>{{ t('displayImePolicy') }}</span><select v-model="config.launch.virtualDisplay.imePolicy"><option value="default">{{ t('defaultDisplay') }}</option><option value="local">{{ t('localDisplay') }}</option></select></label>
            </section>

            <section v-if="config.launch.scene === 'record-only'" class="scene-form-card">
              <div>
                <div class="recording-heading">
                  <strong>{{ t('recordOnlySetup') }}</strong>
                  <div class="button-row nowrap">
                    <button class="primary compact" :disabled="!canStartRecording" @click="startRecording">{{ t('startRecording') }}</button>
                    <button class="danger compact" :disabled="recordingBusy || !backgroundRecordings.some(session => session.state !== 'stopping')" @click="stopRecording">{{ t('stopRecording') }}</button>
                  </div>
                </div>
                <div v-if="backgroundRecordings.length" class="recording-status-list">
                  <div v-for="session in backgroundRecordings" :key="session.id" class="recording-status-bar" :class="{ running: session.state === 'running' }">
                    <span class="recording-status-label" role="status"><i aria-hidden="true" />{{ session.state === 'running' ? t('recordingInProgress') : t(`sessionState_${session.state}`) }}</span>
                    <span v-if="backgroundRecordings.length > 1" class="recording-status-device" :title="sessionDeviceLabel(session)">{{ sessionDeviceLabel(session) }}</span>
                    <time class="recording-duration" :aria-label="t('recordingDuration')">{{ recordingDuration(session) }}</time>
                  </div>
                </div>
                <small>{{ t('recordOnlyHint') }}</small>
              </div>
              <label><span>{{ t('recordDirectory') }}</span><div class="input-action"><input v-model="config.launch.recordDirectory" /><button class="ghost compact" @click="chooseRecordDirectory">{{ t('chooseFolder') }}</button></div></label>
              <div class="field-pair"><label><span>{{ t('recordFormat') }}</span><select v-model="config.launch.recordFormat"><option value="default">{{ t('automatic') }}</option><option value="mp4">MP4</option><option value="mkv">MKV</option><template v-if="!config.launch.recordVideo"><option value="m4a">M4A</option><option value="mka">MKA</option><option value="opus">Opus</option><option value="aac">AAC</option><option value="flac">FLAC</option><option value="wav">WAV</option></template></select></label><label><span>{{ t('timeLimit') }}</span><input v-model.number="config.launch.timeLimit" type="number" min="0" max="86400" /></label></div>
              <div class="toggle-grid compact-grid"><label class="toggle"><input v-model="config.launch.recordVideo" type="checkbox" /><span>{{ t('recordVideo') }}</span></label><label class="toggle"><input v-model="config.launch.recordAudio" type="checkbox" /><span>{{ t('recordAudio') }}</span></label></div>
            </section>

            <section v-if="config.launch.scene === 'control-only' || config.launch.scene === 'otg'" class="scene-form-card">
              <div><strong>{{ config.launch.scene === 'otg' ? t('otgInput') : t('controlOnlyInput') }}</strong><small>{{ t(config.launch.scene === 'otg' ? 'otgInputHint' : 'controlOnlyInputHint') }}</small></div>
              <label v-if="config.launch.scene === 'otg'"><span>{{ t('optionalUsbSerial') }}</span><input v-model.trim="otgUsbSerial" :placeholder="t('singleUsbAutomatic')" /><small>{{ t('otgNoAdbHint') }}</small></label>
              <div class="field-triple"><label><span>{{ t('keyboardMode') }}</span><select v-model="config.launch.keyboardMode"><option value="default">{{ t('automatic') }}</option><option v-if="config.launch.scene !== 'otg'" value="sdk">SDK</option><option v-if="config.launch.scene !== 'otg'" value="uhid">UHID</option><option value="aoa">AOA</option><option value="disabled">{{ t('disabled') }}</option></select></label><label><span>{{ t('mouseMode') }}</span><select v-model="config.launch.mouseMode"><option value="default">{{ t('automatic') }}</option><option v-if="config.launch.scene !== 'otg'" value="sdk">SDK</option><option v-if="config.launch.scene !== 'otg'" value="uhid">UHID</option><option value="aoa">AOA</option><option value="disabled">{{ t('disabled') }}</option></select></label><label><span>{{ t('gamepadMode') }}</span><select v-model="config.launch.gamepadMode"><option value="default">{{ t('disabled') }}</option><option v-if="config.launch.scene !== 'otg'" value="uhid">UHID</option><option value="aoa">AOA</option></select></label></div>
            </section>

            <section v-if="visualScene" class="scene-form-card media-options">
              <div><strong>{{ t('mediaEncoding') }}</strong><small>{{ t('mediaEncodingHint') }}</small></div>
              <div class="field-pair"><label><span>{{ t('codec') }}</span><select v-model="config.launch.videoCodec"><option value="default">{{ t('automatic') }}</option><option value="h264">H.264</option><option value="h265">H.265</option><option value="av1">AV1</option><option value="vp8">VP8</option><option value="vp9">VP9</option></select></label><label><span>{{ t('videoEncoder') }}</span><select v-if="deviceCapabilities?.videoEncoders.length" v-model="config.launch.videoEncoder"><option value="">{{ t('automatic') }}</option><option v-for="encoder in deviceCapabilities.videoEncoders" :key="`${encoder.codec}-${encoder.name}`" :value="encoder.name">{{ encoder.codec }} · {{ encoder.name }} · {{ encoder.implementation }}</option></select><input v-else v-model.trim="config.launch.videoEncoder" :placeholder="t('automatic')" /></label></div>
              <div class="field-pair"><label><span>{{ t('audioCodec') }}</span><select v-model="config.launch.audioCodec"><option value="default">{{ t('automatic') }}</option><option value="opus">Opus</option><option value="aac">AAC</option><option value="flac">FLAC</option><option value="raw">RAW</option></select></label><label><span>{{ t('audioEncoder') }}</span><select v-if="deviceCapabilities?.audioEncoders.length" v-model="config.launch.audioEncoder"><option value="">{{ t('automatic') }}</option><option v-for="encoder in deviceCapabilities.audioEncoders" :key="`${encoder.codec}-${encoder.name}`" :value="encoder.name">{{ encoder.codec }} · {{ encoder.name }} · {{ encoder.implementation }}</option></select><input v-else v-model.trim="config.launch.audioEncoder" :placeholder="t('automatic')" /></label></div>
            </section>
          </div>
          <div class="scene-builder-actions">
            <span>{{ config.launch.scene === 'otg' ? t('automaticUsbTarget') : `${t('selectedTargets')}: ${selectedSerials.length}` }}</span>
            <div class="button-row"><button class="ghost" :disabled="config.launch.scene !== 'otg' && !selectedSerials.length" @click="previewSelected">{{ t('previewCommand') }}</button><button class="primary" :disabled="config.launch.scene === 'record-only' ? !canStartRecording : !environment?.scrcpy.ok || config.launch.scene !== 'otg' && !selectedSerials.length" @click="launchSelected">{{ config.launch.scene === 'record-only' ? t('startRecording') : config.launch.scene === 'otg' ? t('launchOtg') : t('launchSelected') }}</button></div>
          </div>
        </section>

        <section v-if="devices.length" class="device-grid">
          <article v-for="device in devices" :key="device.serial" :class="['device-card', { selected: selectedSerials.includes(device.serial) }]">
            <label class="device-select">
              <input v-model="selectedSerials" type="checkbox" :value="device.serial" :disabled="device.state !== 'device'" />
              <span class="phone-icon">▯</span>
              <span class="device-copy"><strong>{{ config.deviceAliases[device.serial] || device.model }}</strong><code>{{ device.serial }}</code></span>
            </label>
            <div class="device-options">
              <label><span>{{ t('deviceAlias') }}</span><input v-model.trim="config.deviceAliases[device.serial]" :placeholder="device.model" /></label>
              <label><span>{{ t('launchProfile') }}</span><select :value="config.deviceProfiles[device.serial] || ''" @change="assignProfile(device.serial, $event)"><option value="">{{ t('globalSettings') }}</option><option v-for="profile in config.profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option></select></label>
            </div>
            <label class="device-auto"><input v-model="config.autoLaunchDevices[device.serial]" type="checkbox" /><span>{{ t('autoLaunchDevice') }}</span></label>
            <div class="device-footer">
              <span :class="['status-dot', device.state, deviceSessionState(device.serial)]">{{ statusLabel(device) }}</span>
              <div class="button-row nowrap">
                <button v-if="activeSerials.has(device.serial)" class="danger compact" @click="stop(device.serial)">{{ t('stop') }}</button>
                <button v-if="device.connection === 'wireless'" class="ghost compact" @click="disconnect(device.serial)">{{ t('disconnect') }}</button>
              </div>
            </div>
            <p v-if="device.state === 'unauthorized'" class="inline-warning">{{ t('unauthorized') }}</p>
          </article>
        </section>
        <section v-else class="empty-state"><span class="empty-icon">⌁</span><p>{{ t('noDevices') }}</p></section>

        <section v-if="commandPreviews.length" class="panel command-preview">
          <div class="panel-title">
            <div><p class="eyebrow">{{ t('commandPreview') }}</p><p class="muted">{{ t('commandPreviewHint') }}</p></div>
            <button class="ghost compact" @click="commandPreviews = []">{{ t('close') }}</button>
          </div>
          <div class="command-preview-list">
            <article v-for="preview in commandPreviews" :key="preview.serial">
              <strong>{{ previewLabel(preview.serial) }}</strong>
              <code>{{ previewArgv(preview) }}</code>
              <div class="command-detail-list">
                <div v-for="(detail, index) in preview.details" :key="`${detail.arg}-${index}`">
                  <code>{{ detail.arg }}</code><span>{{ previewSource(detail) }}</span><small>{{ t(detail.helpKey) }}</small>
                </div>
              </div>
              <p v-for="warning in preview.warnings" :key="warning" class="inline-warning">{{ warning }}</p>
            </article>
          </div>
        </section>

        <section v-if="usableDevices.length" class="panel control-panel device-workspace">
          <div class="panel-title">
            <div><p class="eyebrow">{{ t('deviceWorkspace') }}</p><p class="muted">{{ t('deviceWorkspaceHint') }}</p></div>
            <select v-model="controlSerial" :disabled="!usableDevices.length">
              <option value="">{{ t('chooseDevice') }}</option>
              <option v-for="device in usableDevices" :key="device.serial" :value="device.serial">{{ config.deviceAliases[device.serial] || device.model }} · {{ device.serial }}</option>
            </select>
          </div>
          <nav class="workspace-tabs" :aria-label="t('deviceWorkspace')">
            <button v-for="section in (['overview', 'control', 'apps', 'files'] as WorkspaceSection[])" :key="section" :class="{ active: workspaceSection === section }" :disabled="!controlDevice" @click="setWorkspaceSection(section)">{{ t(`workspace_${section}`) }}</button>
          </nav>

          <div v-if="workspaceSection === 'overview'" class="workspace-pane overview-pane">
            <p v-if="loadingOverview" class="muted">{{ t('loadingDeviceDetails') }}</p>
            <template v-else-if="deviceOverview">
              <div class="overview-grid">
                <div><span>{{ t('manufacturer') }}</span><strong>{{ deviceOverview.manufacturer || '—' }}</strong></div>
                <div><span>{{ t('model') }}</span><strong>{{ deviceOverview.model || '—' }}</strong></div>
                <div><span>Android</span><strong>{{ deviceOverview.androidVersion || '—' }} <small v-if="deviceOverview.sdk">API {{ deviceOverview.sdk }}</small></strong></div>
                <div><span>{{ t('display') }}</span><strong>{{ deviceOverview.displaySize || '—' }}</strong></div>
                <div><span>ABI</span><strong>{{ deviceOverview.abi || '—' }}</strong></div>
                <div><span>{{ t('battery') }}</span><strong>{{ deviceOverview.batteryLevel === undefined ? '—' : `${deviceOverview.batteryLevel}%` }}</strong></div>
              </div>
              <button class="ghost compact" @click="loadDeviceOverview">{{ t('refreshDetails') }}</button>
            </template>
          </div>

          <div v-if="workspaceSection === 'control'" class="workspace-pane">
            <div class="control-actions">
              <button v-for="action in controlActions" :key="action" class="ghost" :disabled="!controlDevice || recordingAutomation && !!replayingAutomation" @click="sendControlAction(action)"><span>{{ actionLabel(action) }}</span><kbd>{{ actionShortcut(action) }}</kbd></button>
              <button class="secondary" :disabled="!controlDevice" @click="takeScreenshot"><span>{{ t('saveScreenshot') }}</span><kbd v-if="isMac">⌘⇧S</kbd></button>
              <button class="secondary" :disabled="!controlDevice" @click="copyScreenshot"><span>{{ t('copyScreenshot') }}</span><kbd v-if="isMac">⌘⇧C</kbd></button>
            </div>
            <div class="automation-bar">
              <div><strong>{{ t('automation') }}</strong><small>{{ t('automationHint') }}</small></div>
              <div class="button-row nowrap">
                <button v-if="!recordingAutomation" class="secondary compact" :disabled="!controlDevice || !!replayingAutomation" @click="startAutomationRecording">{{ t('startRecordingActions') }}</button>
                <button v-else class="danger compact recording" @click="stopAutomationRecording">{{ t('stopRecordingActions') }} · {{ recordedSteps.length }}</button>
              </div>
            </div>
            <div v-if="recordedSteps.length && !recordingAutomation" class="inline-form automation-save">
              <input v-model.trim="automationName" :placeholder="t('automationName')" />
              <button class="secondary" @click="saveAutomation">{{ t('save') }}</button>
              <button class="ghost" @click="recordedSteps = []">{{ t('discard') }}</button>
            </div>
            <div v-if="config.automations.length" class="saved-list">
              <div v-for="macro in config.automations" :key="macro.id" class="saved-row">
                <span><strong>{{ macro.name }}</strong><small>{{ macro.steps.length }} {{ t('actions') }}</small></span>
                <div class="button-row nowrap"><button class="secondary compact" :disabled="!controlDevice || !!replayingAutomation" @click="replayAutomation(macro)">{{ replayingAutomation === macro.id ? t('replaying') : t('replay') }}</button><button class="ghost compact" :disabled="!!replayingAutomation" @click="deleteAutomation(macro.id)">{{ t('delete') }}</button></div>
              </div>
            </div>
          </div>

          <div v-if="workspaceSection === 'apps'" class="workspace-pane">
            <div class="workspace-toolbar">
              <input v-model.trim="appSearch" type="search" :placeholder="t('searchApps')" />
              <label class="inline-check"><input v-model="showSystemApps" type="checkbox" /><span>{{ t('showSystemApps') }}</span></label>
              <button class="ghost" :disabled="loadingApps" @click="loadInstalledApps(true)">{{ t('refresh') }}</button>
            </div>
            <p v-if="loadingApps" class="muted">{{ t('loadingApps') }}</p>
            <div v-else-if="visibleApps.length" class="app-list">
              <div v-for="app in visibleApps" :key="app.packageId" class="app-row">
                <span><strong>{{ app.label }}</strong><code>{{ app.packageId }}</code></span>
                <span v-if="app.system" class="app-badge">{{ t('systemApp') }}</span>
                <button class="secondary compact" @click="startInstalledApp(app)">{{ t('startApp') }}</button>
              </div>
            </div>
            <p v-else class="muted">{{ t('noApps') }}</p>
          </div>

          <div v-if="workspaceSection === 'files'" class="workspace-pane">
            <p class="workspace-target-summary">{{ t('batchTargets') }}: <strong>{{ workspaceTargets.length }}</strong> · {{ t('selectedDevicesTakePriority') }}</p>
            <div class="file-actions-grid">
              <div class="file-action-card">
                <div><strong>{{ t('pushFiles') }}</strong><small>{{ t('pushFilesHint') }}</small></div>
                <label><span>{{ t('targetDirectory') }}</span><input v-model.trim="fileTarget" placeholder="/sdcard/Download/" /></label>
                <label><span>{{ t('existingFile') }}</span><select v-model="fileConflict"><option value="replace">{{ t('replace') }}</option><option value="skip">{{ t('skip') }}</option></select></label>
                <button class="secondary" :disabled="workspaceBusy || !workspaceTargets.length || !fileTarget" @click="pushSelectedFiles">{{ t('chooseAndPush') }}</button>
              </div>
              <div class="file-action-card">
                <div><strong>{{ t('installApk') }}</strong><small>{{ t('installApkHint') }}</small></div>
                <label class="toggle"><input v-model="installReplace" type="checkbox" /><span>{{ t('replaceExistingApp') }}</span></label>
                <label class="toggle warning-toggle"><input v-model="installDowngrade" type="checkbox" /><span>{{ t('allowDowngrade') }}</span></label>
                <button class="secondary" :disabled="workspaceBusy || !workspaceTargets.length" @click="installSelectedApk">{{ t('chooseAndInstall') }}</button>
              </div>
            </div>
            <div v-if="workspaceResults.length" class="batch-results">
              <div v-for="result in workspaceResults" :key="result.targetId" :class="['batch-result', result.ok ? 'ok' : 'failed']">
                <span><strong>{{ result.targetId }}</strong><small v-if="result.data">{{ formatBytes(result.data.size) }}</small></span>
                <p>{{ workspaceResultMessage(result) }}</p>
                <details v-if="result.error?.detail"><summary>{{ t('errorDetails') }}</summary><code>{{ result.error.detail }}</code></details>
              </div>
            </div>
            <div v-else-if="workspaceProgress.length" class="batch-results" aria-live="polite">
              <div v-for="progress in workspaceProgress" :key="progress.targetId" :class="['batch-result', progress.status === 'failed' ? 'failed' : 'ok']">
                <span><strong>{{ progress.targetId }}</strong><small v-if="progress.size !== undefined">{{ formatBytes(progress.size) }}</small></span>
                <p>{{ progress.status }} · {{ progress.message }}</p>
              </div>
            </div>
          </div>
        </section>

        <section class="panel groups-panel">
          <div class="panel-title">
            <div><p class="eyebrow">M4</p><h2>{{ t('deviceGroups') }}</h2><p class="muted">{{ t('deviceGroupsHint') }}</p></div>
            <span class="group-selection-count">{{ selectedSerials.length }} {{ t('selected') }}</span>
          </div>
          <div class="group-editor">
            <label><span>{{ t('groupName') }}</span><input v-model.trim="groupName" maxlength="128" /></label>
            <label><span>{{ t('description') }}</span><input v-model.trim="groupDescription" maxlength="1024" /></label>
            <label><span>{{ t('defaultProfile') }}</span><select v-model="groupProfileId"><option value="">{{ t('perDeviceOrGlobal') }}</option><option v-for="profile in config.profiles" :key="profile.id" :value="profile.id">{{ profile.name }} · {{ t(`scene_${profile.launch.scene}`) }}</option></select></label>
            <label><span>{{ t('concurrencyLimit') }}</span><input v-model.number="groupConcurrency" type="number" min="1" max="8" /></label>
            <div class="button-row"><button class="secondary" @click="saveGroup">{{ editingGroupId ? t('updateGroup') : t('saveGroup') }}</button><button v-if="editingGroupId" class="ghost" @click="resetGroupForm">{{ t('cancel') }}</button></div>
          </div>
          <div v-if="config.groups.length" class="group-list">
            <article v-for="group in config.groups" :key="group.id" :class="['group-card', { active: selectedGroupId === group.id }]">
              <div><strong>{{ group.name }}</strong><small>{{ group.serials.length }} {{ t('devices').toLowerCase() }} · {{ t('concurrency') }} {{ group.concurrencyLimit }}<template v-if="group.defaultProfileId"> · {{ config.profiles.find(profile => profile.id === group.defaultProfileId)?.name }}</template></small><p v-if="group.description">{{ group.description }}</p></div>
              <div class="group-serials"><span v-for="serial in group.serials" :key="serial"><code>{{ config.deviceAliases[serial] || serial }}</code><button type="button" :aria-label="`${t('delete')} ${serial}`" @click="removeGroupMember(group, serial)">×</button></span></div>
              <div class="button-row"><button class="secondary compact" @click="selectGroup(group)">{{ t('useGroup') }}</button><button class="ghost compact" @click="editGroup(group)">{{ t('edit') }}</button><button class="ghost compact" @click="deleteGroup(group.id)">{{ t('delete') }}</button></div>
            </article>
          </div>
        </section>

        <section class="panel wireless-panel">
          <div class="panel-title"><div><p class="eyebrow">{{ t('wireless') }}</p><p class="muted">{{ t('wirelessHint') }}</p></div></div>
          <div class="wireless-grid">
            <div class="inline-form"><input v-model.trim="wirelessTarget" :placeholder="t('address')" /><button class="secondary" :disabled="!wirelessTarget || !environment?.adb.ok" @click="connect()">{{ t('connect') }}</button></div>
            <div class="inline-form pair-form"><input v-model.trim="pairTarget" :placeholder="t('pairAddress')" /><input v-model.trim="pairingCode" inputmode="numeric" maxlength="6" :placeholder="t('pairingCode')" /><button class="secondary" :disabled="!pairTarget || pairingCode.length !== 6 || !environment?.adb.ok" @click="pair">{{ t('pair') }}</button></div>
          </div>
          <div v-if="config.wirelessTargets.length" class="saved-targets">
            <div v-for="target in config.wirelessTargets" :key="target.id" class="saved-row wireless-target">
              <input v-model.trim="target.name" :aria-label="t('savedAddressName')" />
              <code>{{ target.address }}</code>
              <label class="inline-check"><input v-model="target.autoConnect" type="checkbox" /><span>{{ t('autoConnect') }}</span></label>
              <div class="button-row nowrap"><button class="secondary compact" :disabled="!environment?.adb.ok" @click="connectSaved(target)">{{ t('connect') }}</button><button class="ghost compact" @click="forgetWirelessTarget(target.id)">{{ t('delete') }}</button></div>
            </div>
          </div>
        </section>
      </template>

      <template v-else-if="activeTab === 'automations'">
        <section class="automations-header">
          <div><p class="eyebrow">M4 · {{ t('safeAutomation') }}</p><h1>{{ t('automations') }}</h1><p class="muted">{{ t('automationsHintV2') }}</p></div>
          <div class="button-row"><button class="secondary" :disabled="automationTransferBusy" @click="previewAutomationImport">{{ t('import') }}</button><button class="ghost" @click="createAutomation">{{ t('newAutomation') }}</button></div>
        </section>

        <section v-if="automationImportPreview" class="panel automation-import-preview">
          <div class="panel-title"><div><p class="eyebrow">{{ t('untrustedImport') }}</p><h2>{{ automationImportPreview.automation.name }}</h2><p class="muted">{{ automationImportPreview.automation.steps.length }} {{ t('steps') }} · {{ automationImportPreview.dangerousStepCount }} {{ t('inputSteps') }}</p></div><span class="compatibility-badge warn">{{ t('reviewRequired') }}</span></div>
          <p v-for="warning in automationImportPreview.warnings" :key="warning" class="inline-warning">{{ warning }}</p>
          <ol class="import-step-list"><li v-for="(step, index) in automationImportPreview.automation.steps" :key="index"><code>{{ index + 1 }}</code><span>{{ automationStepLabel(step) }}</span></li></ol>
          <label class="toggle warning-toggle"><input v-model="automationImportConfirmed" type="checkbox" /><span>{{ t('automationImportConfirmation') }}</span></label>
          <div class="button-row"><button class="primary" :disabled="!automationImportConfirmed || automationTransferBusy" @click="commitAutomationImport">{{ t('importReviewedAutomation') }}</button><button class="ghost" @click="automationImportPreview = null">{{ t('cancel') }}</button></div>
        </section>

        <div class="automation-layout">
          <section class="panel automation-editor">
            <div class="panel-title"><div><p class="eyebrow">{{ t('automationEditor') }}</p><h2>{{ automationDraft.id ? t('editAutomation') : t('newAutomation') }}</h2></div><span>{{ automationDraft.steps.length }}/200</span></div>
            <label><span>{{ t('automationName') }}</span><input v-model.trim="automationDraft.name" maxlength="128" /></label>
            <label><span>{{ t('description') }}</span><textarea v-model.trim="automationDraft.description" rows="2" maxlength="1024"></textarea></label>
            <div class="field-pair"><label><span>{{ t('designOrientation') }}</span><select v-model="automationDraft.design.orientation"><option value="any">{{ t('any') }}</option><option value="portrait">{{ t('portrait') }}</option><option value="landscape">{{ t('landscape') }}</option></select></label><label><span>{{ t('designAspectRatio') }}</span><input v-model.number="automationDraft.design.aspectRatio" type="number" min="0" max="10" step="0.001" /><small>{{ t('zeroMeansUnknown') }}</small></label></div>

            <div class="step-builder">
              <select v-model="newStepType"><option value="control">{{ t('control') }}</option><option value="delay">{{ t('delay') }}</option><option value="tap">{{ t('tap') }}</option><option value="swipe">{{ t('swipe') }}</option><option value="text">{{ t('textInput') }}</option><option value="start-app">{{ t('startApp') }}</option><option value="screenshot">{{ t('screenshot') }}</option><option value="assert-device">{{ t('assertDevice') }}</option></select>
              <select v-if="newStepType === 'control'" v-model="newStepControl"><option v-for="action in controlActions" :key="action" :value="action">{{ actionLabel(action) }}</option></select>
              <input v-else-if="newStepType === 'delay'" v-model.number="newStepDuration" type="number" min="0" max="60000" placeholder="ms" />
              <template v-else-if="newStepType === 'tap'"><input v-model.number="newStepNumberA" type="number" min="0" max="1" step="0.01" placeholder="x 0..1" /><input v-model.number="newStepNumberB" type="number" min="0" max="1" step="0.01" placeholder="y 0..1" /></template>
              <template v-else-if="newStepType === 'swipe'"><input v-model.number="newStepNumberA" type="number" min="0" max="1" step="0.01" placeholder="from x" /><input v-model.number="newStepNumberB" type="number" min="0" max="1" step="0.01" placeholder="from y" /><input v-model.number="newStepNumberC" type="number" min="0" max="1" step="0.01" placeholder="to x" /><input v-model.number="newStepNumberD" type="number" min="0" max="1" step="0.01" placeholder="to y" /><input v-model.number="newStepDuration" type="number" min="1" max="10000" placeholder="ms" /></template>
              <select v-else-if="newStepType === 'assert-device'" v-model="newStepText"><option value="portrait">{{ t('portrait') }}</option><option value="landscape">{{ t('landscape') }}</option></select>
              <input v-else v-model="newStepText" :placeholder="newStepType === 'start-app' ? 'com.example.app' : newStepType === 'text' ? t('nonSensitiveText') : t('optionalLabel')" />
              <button class="secondary compact" @click="addAutomationStep">{{ t('addStep') }}</button>
            </div>

            <div v-if="automationDraft.steps.length" class="automation-step-list">
              <div v-for="(step, index) in automationDraft.steps" :key="index" class="automation-step-row">
                <span class="step-index">{{ index + 1 }}</span><div class="step-copy"><strong>{{ step.type }}</strong><small>{{ automationStepLabel(step) }}</small>
                  <div class="step-inline-fields">
                    <select v-if="step.type === 'control'" v-model="step.action"><option v-for="action in controlActions" :key="action" :value="action">{{ actionLabel(action) }}</option></select>
                    <input v-else-if="step.type === 'delay'" v-model.number="step.durationMs" type="number" min="0" max="60000" />
                    <template v-else-if="step.type === 'tap'"><input v-model.number="step.x" type="number" min="0" max="1" step="0.01" /><input v-model.number="step.y" type="number" min="0" max="1" step="0.01" /></template>
                    <template v-else-if="step.type === 'swipe'"><input v-model.number="step.from.x" type="number" min="0" max="1" step="0.01" /><input v-model.number="step.from.y" type="number" min="0" max="1" step="0.01" /><input v-model.number="step.to.x" type="number" min="0" max="1" step="0.01" /><input v-model.number="step.to.y" type="number" min="0" max="1" step="0.01" /><input v-model.number="step.durationMs" type="number" min="1" max="10000" /></template>
                    <input v-else-if="step.type === 'text'" v-model="step.value" :placeholder="t('nonSensitiveText')" />
                    <input v-else-if="step.type === 'start-app'" v-model.trim="step.packageId" placeholder="com.example.app" />
                    <input v-else-if="step.type === 'screenshot'" v-model.trim="step.label" :placeholder="t('optionalLabel')" />
                    <template v-else-if="step.condition.type === 'orientation'"><select v-model="step.condition.value"><option value="portrait">{{ t('portrait') }}</option><option value="landscape">{{ t('landscape') }}</option></select></template>
                    <template v-else><input v-model.number="step.condition.value" type="number" min="0.1" max="10" step="0.001" /><input v-model.number="step.condition.tolerance" type="number" min="0" max="1" step="0.01" /></template>
                  </div>
                </div>
                <div class="button-row nowrap"><button class="ghost compact" :disabled="index === 0" @click="moveAutomationStep(index, -1)">↑</button><button class="ghost compact" :disabled="index === automationDraft.steps.length - 1" @click="moveAutomationStep(index, 1)">↓</button><button class="ghost compact" @click="removeAutomationStep(index)">{{ t('delete') }}</button></div>
              </div>
            </div>
            <p v-else class="muted">{{ t('noAutomationSteps') }}</p>
            <div class="button-row"><button class="primary" @click="saveAutomationDraft">{{ t('saveAutomation') }}</button><button class="ghost" @click="createAutomation">{{ t('clearEditor') }}</button></div>
          </section>

          <section class="panel automation-library">
            <div class="panel-title"><div><p class="eyebrow">{{ t('automationLibrary') }}</p><h2>{{ config.automations.length }}</h2></div></div>
            <div v-if="config.automations.length" class="saved-list">
              <article v-for="macro in config.automations" :key="macro.id" class="saved-row automation-library-row">
                <div><strong>{{ macro.name }}</strong><small>{{ macro.steps.length }} {{ t('steps') }} · {{ macro.design.orientation }}<template v-if="macro.design.aspectRatio"> · {{ macro.design.aspectRatio.toFixed(3) }}</template></small><p v-if="macro.description">{{ macro.description }}</p></div>
                <div class="button-row"><button class="secondary compact" @click="editAutomation(macro)">{{ t('edit') }}</button><button class="ghost compact" :disabled="automationTransferBusy" @click="exportAutomation(macro)">{{ t('export') }}</button><button class="ghost compact" @click="deleteAutomation(macro.id)">{{ t('delete') }}</button></div>
              </article>
            </div>
            <p v-else class="muted">{{ t('noAutomations') }}</p>
          </section>
        </div>

        <section class="panel batch-console">
          <div class="panel-title"><div><p class="eyebrow">{{ t('batchPreflight') }}</p><h2>{{ t('groupBatchRun') }}</h2><p class="muted">{{ t('batchRunHint') }}</p></div><span>{{ batchTargetSerials.length }} {{ t('targets') }}</span></div>
          <div class="batch-plan-controls">
            <label><span>{{ t('targetGroup') }}</span><select v-model="selectedGroupId"><option value="">{{ t('currentlySelectedDevices') }}</option><option v-for="group in config.groups" :key="group.id" :value="group.id">{{ group.name }} · {{ group.serials.length }}</option></select></label>
            <label><span>{{ t('batchAction') }}</span><select v-model="batchActionType"><option value="launch">{{ t('launchSelected') }}</option><option value="screenshot">{{ t('screenshot') }}</option><option value="start-app">{{ t('startApp') }}</option><option value="control">{{ t('control') }}</option><option value="automation">{{ t('automation') }}</option><option value="file-push">{{ t('pushFiles') }}</option><option value="apk-install">{{ t('installApk') }}</option></select></label>
            <label v-if="batchActionType === 'control'"><span>{{ t('controlAction') }}</span><select v-model="batchControlAction"><option v-for="action in controlActions" :key="action" :value="action">{{ actionLabel(action) }}</option></select></label>
            <label v-else-if="batchActionType === 'start-app'"><span>{{ t('packageId') }}</span><input v-model.trim="batchPackageId" placeholder="com.example.app" /></label>
            <label v-else-if="batchActionType === 'automation'"><span>{{ t('automation') }}</span><select v-model="batchAutomationId"><option value="">{{ t('chooseAutomation') }}</option><option v-for="macro in config.automations" :key="macro.id" :value="macro.id">{{ macro.name }} · {{ macro.steps.length }}</option></select></label>
            <template v-else-if="batchActionType === 'file-push'"><label><span>{{ t('targetDirectory') }}</span><input v-model.trim="fileTarget" placeholder="/sdcard/Download/" /></label><label><span>{{ t('existingFile') }}</span><select v-model="fileConflict"><option value="replace">{{ t('replace') }}</option><option value="skip">{{ t('skip') }}</option></select></label></template>
            <template v-else-if="batchActionType === 'apk-install'"><label class="toggle"><input v-model="installReplace" type="checkbox" /><span>{{ t('replaceExistingApp') }}</span></label><label class="toggle warning-toggle"><input v-model="installDowngrade" type="checkbox" /><span>{{ t('allowDowngrade') }}</span></label></template>
            <button class="secondary" :disabled="batchBusy || !!activeBatchRunId" @click="inspectBatch">{{ t('inspectBatch') }}</button>
          </div>

          <div v-if="batchPreflight" class="preflight-table-wrap">
            <table class="preflight-table"><thead><tr><th>{{ t('device') }}</th><th>{{ t('online') }}</th><th>{{ t('authorized') }}</th><th>{{ t('capability') }}</th><th>{{ t('sessionConflict') }}</th><th>{{ t('estimatedAction') }}</th></tr></thead><tbody><tr v-for="item in batchPreflight.items" :key="item.serial" :class="{ failed: !item.eligible }"><td><strong>{{ config.deviceAliases[item.serial] || item.serial }}</strong><small v-for="reason in item.reasons" :key="reason">{{ reason }}</small></td><td>{{ item.online ? t('yes') : t('no') }}</td><td>{{ item.authorized ? t('yes') : t('no') }}</td><td><span :class="['preflight-status', item.capability]">{{ item.capability }}</span></td><td>{{ item.sessionConflict ? t('yes') : t('no') }}</td><td>{{ item.estimatedAction }}</td></tr></tbody></table>
            <div class="batch-confirmation">
              <label class="toggle"><input v-model="batchPassingOnly" type="checkbox" /><span>{{ t('runPassingOnly') }} · {{ passingBatchTargets }}/{{ batchPreflight.items.length }}</span></label>
              <label v-if="batchPreflight.confirmationRequired" class="toggle warning-toggle"><input v-model="batchDangerousConfirmed" type="checkbox" /><span>{{ t(`confirmBatch_${batchPreflight.confirmationKind || 'input'}`) }}</span></label>
              <div class="button-row"><button class="primary" :disabled="batchBusy || !passingBatchTargets || batchPreflight.confirmationRequired && !batchDangerousConfirmed" @click="runBatch">{{ t('runBatch') }}</button><button class="ghost" @click="batchPreflight = null">{{ t('cancel') }}</button></div>
            </div>
          </div>

          <div v-if="activeBatchRunId" class="active-batch"><span class="recording-dot" /><strong>{{ t('batchRunning') }}</strong><code>{{ activeBatchRunId }}</code><button class="danger compact" @click="cancelBatch">{{ t('cancelRun') }}</button></div>
          <div v-if="batchRunReport" class="batch-report">
            <div class="batch-report-summary"><strong>{{ t('runReport') }}</strong><span :class="['preflight-status', batchRunReport.state === 'completed' ? 'pass' : 'warning']">{{ batchRunReport.state }}</span><small>{{ batchRunReport.results.filter(result => result.ok).length }}/{{ batchRunReport.results.length }} {{ t('succeeded') }}</small></div>
            <div class="batch-results"><div v-for="result in batchRunReport.results" :key="result.targetId" :class="['batch-result', result.ok ? 'ok' : 'failed']"><span><strong>{{ config.deviceAliases[result.targetId] || result.targetId }}</strong><small>{{ result.data?.actionType || batchRunReport.actionType }}</small></span><p>{{ result.data?.message || result.error?.message }}</p><details v-if="result.error?.detail"><summary>{{ t('errorDetails') }}</summary><code>{{ result.error.detail }}</code></details></div></div>
          </div>
          <details v-if="batchRunEvents.length" class="batch-event-log"><summary>{{ batchRunEvents.length }} {{ t('runEvents') }}</summary><div v-for="(event, index) in batchRunEvents" :key="`${event.runId}-${index}`"><time>{{ new Date(event.timestamp).toLocaleTimeString() }}</time><code>{{ event.targetId || event.runId }} · {{ event.status }} · {{ event.message }}</code></div></details>
        </section>
      </template>

      <template v-else-if="activeTab === 'sessions'">
        <section class="sessions-header">
          <div><p class="eyebrow">{{ t('sessionCenter') }}</p><h1>{{ t('sessions') }}</h1><p class="muted">{{ t('sessionsHint') }}</p></div>
          <button class="danger" :disabled="!sessions.some(sessionIsActive)" @click="stopAllSessions">{{ t('stopAllSessions') }}</button>
        </section>
        <section v-if="sessions.length" class="session-list">
          <article v-for="session in sessions" :key="session.id" class="panel session-card">
            <div class="session-summary">
              <span :class="['session-state', session.state]">{{ t(`sessionState_${session.state}`) }}</span>
              <div class="session-device"><strong>{{ sessionDeviceLabel(session) }}</strong><code>{{ session.serialAtLaunch }} · {{ session.scene }}</code></div>
              <div class="session-meta"><span>{{ new Date(session.createdAt).toLocaleString() }}</span><code v-if="session.pid">PID {{ session.pid }}</code></div>
              <button v-if="sessionIsActive(session)" class="danger compact" :disabled="session.state === 'stopping'" @click="stopSession(session.id)">{{ t('stop') }}</button>
            </div>
            <code class="session-command">{{ sessionArgv(session) }}</code>
            <p v-if="session.error" class="session-error">{{ session.error }}</p>
          </article>
        </section>
        <section v-else class="empty-state"><span class="empty-icon">◷</span><p>{{ t('noSessions') }}</p></section>
      </template>

      <template v-else-if="activeTab === 'artifacts'">
        <section class="artifacts-header">
          <div><p class="eyebrow">{{ t('artifactLibrary') }}</p><h1>{{ t('artifacts') }}</h1><p class="muted">{{ t('artifactsHint') }}</p></div>
          <div class="artifact-filters">
            <select v-model="artifactKind" :aria-label="t('filterArtifactKind')"><option value="all">{{ t('allArtifactKinds') }}</option><option v-for="kind in artifactKinds" :key="kind" :value="kind">{{ t(`artifactKind_${kind}`) }}</option></select>
            <select v-model="artifactDevice" :aria-label="t('filterArtifactDevice')"><option value="all">{{ t('allDevices') }}</option><option v-for="serial in artifactDevices" :key="serial" :value="serial">{{ config.deviceAliases[serial] || serial }}</option></select>
            <button class="ghost" :disabled="loadingArtifacts" @click="loadArtifacts">{{ t('refresh') }}</button>
          </div>
        </section>
        <section v-if="visibleArtifacts.length" class="artifact-list">
          <article v-for="artifact in visibleArtifacts" :key="artifact.id" class="panel artifact-card">
            <div class="artifact-icon">{{ artifact.kind === 'screenshot' ? '▧' : artifact.kind === 'recording' ? '▶' : artifact.kind === 'diagnostic' ? '⌁' : '⇄' }}</div>
            <div class="artifact-copy">
              <div class="artifact-title"><strong>{{ artifact.name }}</strong><span :class="['artifact-status', artifact.status]">{{ t(`artifactStatus_${artifact.status}`) }}</span></div>
              <code>{{ artifact.path }}</code>
              <small>{{ t(`artifactKind_${artifact.kind}`) }} · {{ artifactDeviceLabel(artifact) }} · {{ new Date(artifact.createdAt).toLocaleString() }} · {{ formatBytes(artifact.size) }}</small>
            </div>
            <div class="artifact-actions">
              <button class="secondary compact" :disabled="artifact.status === 'missing'" @click="openArtifact(artifact)">{{ t('open') }}</button>
              <button class="ghost compact" :disabled="artifact.status === 'missing'" @click="revealArtifact(artifact)">{{ t('reveal') }}</button>
              <button class="ghost compact" :disabled="artifact.status === 'missing'" @click="copyArtifactPath(artifact)">{{ t('copyPath') }}</button>
              <button v-if="artifact.kind === 'diagnostic'" class="secondary compact" :disabled="artifact.status === 'missing'" @click="openIssueHelper(artifact)">{{ t('reportIssue') }}</button>
              <button class="ghost compact" @click="deleteArtifact(artifact, false)">{{ t('removeIndex') }}</button>
              <button class="danger compact" :disabled="artifact.status === 'missing'" @click="deleteArtifact(artifact, true)">{{ t('deleteFile') }}</button>
            </div>
          </article>
        </section>
        <section v-else class="empty-state"><span class="empty-icon">▧</span><p>{{ loadingArtifacts ? t('loadingArtifacts') : t('noArtifacts') }}</p></section>
      </template>

      <template v-else-if="activeTab === 'settings'">
        <section class="settings-header"><div><p class="eyebrow">Scrcpy GUI</p><h1>{{ t('settings') }}</h1><p class="muted">{{ t('savedAutomatically') }}</p></div><button class="ghost" @click="resetSettings">{{ t('resetSettings') }}</button></section>
        <nav class="settings-tabs" :aria-label="t('settings')">
          <button v-for="section in settingsSections" :key="section" :class="{ active: activeSettingsSection === section }" @click="activeSettingsSection = section">{{ t(`settingsSection_${section}`) }}</button>
        </nav>
        <div class="settings-grid">
          <section v-if="activeSettingsSection === 'general'" class="panel settings-section wide profiles-section">
            <div class="profile-section-heading"><h2>{{ t('profiles') }}</h2><button class="ghost compact" :disabled="profileTransferBusy" @click="previewProfileImport">{{ t('importProfile') }}</button></div>
            <p class="muted">{{ t('profilesHint') }}</p>
            <div class="inline-form"><input v-model.trim="profileName" maxlength="80" :placeholder="t('profileName')" /><button class="secondary" @click="saveProfile">{{ t('saveCurrentProfile') }}</button></div>
            <div v-if="profileImportPreview" class="profile-import-preview">
              <div class="profile-import-title">
                <span><strong>{{ profileImportPreview.name }}</strong><small>{{ profileImportPreview.scene }} · scrcpy ≥ {{ profileImportPreview.minScrcpyVersion }} · Scrcpy GUI {{ profileImportPreview.appVersion }}</small></span>
                <span :class="['compatibility-badge', profileImportPreview.compatible ? 'ok' : 'warn']">{{ profileImportPreview.compatible ? t('compatible') : t('newerRuntimeRequired') }}</span>
              </div>
              <p v-for="warning in profileImportPreview.warnings" :key="warning" class="inline-warning">{{ warning }}</p>
              <details v-if="profileImportPreview.unknownFields.length"><summary>{{ profileImportPreview.unknownFields.length }} {{ t('unknownFields') }}</summary><code v-for="field in profileImportPreview.unknownFields" :key="field">{{ field }}</code></details>
              <div v-if="profileImportPreview.machineLocalPaths.length" class="machine-paths">
                <strong>{{ t('machineLocalPaths') }}</strong>
                <code v-for="path in profileImportPreview.machineLocalPaths" :key="path.field">{{ path.field }} = {{ path.value }}</code>
                <label class="toggle warning-toggle"><input v-model="keepImportedPaths" type="checkbox" /><span>{{ t('keepMachineLocalPaths') }}</span></label>
              </div>
              <div v-if="profileImportPreview.conflict" class="import-conflict">
                <strong>{{ t('profileNameConflict') }}: {{ profileImportPreview.conflict.name }}</strong>
                <label><input v-model="profileImportStrategy" type="radio" value="keep" />{{ t('keepExistingProfile') }}</label>
                <label><input v-model="profileImportStrategy" type="radio" value="duplicate" />{{ t('importAsCopy') }}</label>
                <label><input v-model="profileImportStrategy" type="radio" value="replace" />{{ t('replaceExistingProfile') }}</label>
              </div>
              <div class="button-row"><button class="primary" :disabled="profileTransferBusy" @click="commitProfileImport">{{ t('importProfile') }}</button><button class="ghost" @click="profileImportPreview = null">{{ t('cancel') }}</button></div>
            </div>
            <div v-if="config.profiles.length" class="saved-list">
              <div v-for="profile in config.profiles" :key="profile.id" class="saved-row">
                <input :value="profile.name" :aria-label="t('profileName')" maxlength="80" @change="renameProfile(profile, $event)" />
                <div class="profile-summary">{{ t(`scene_${profile.launch.scene}`) }} · {{ profile.launch.maxSize || t('automatic') }} px · {{ profile.launch.videoBitRate }} Mbps<span v-if="profile.launch.crop.width"> · {{ profile.launch.crop.width }}×{{ profile.launch.crop.height }}</span></div>
                <div class="button-row profile-actions"><button class="ghost compact" @click="applyProfile(profile)">{{ t('load') }}</button><button class="secondary compact" @click="updateProfile(profile)">{{ t('update') }}</button><button class="ghost compact" :disabled="profileTransferBusy" @click="exportProfile(profile)">{{ t('export') }}</button><button class="ghost compact" @click="deleteProfile(profile.id)">{{ t('delete') }}</button></div>
              </div>
            </div>
          </section>
          <section v-if="activeSettingsSection === 'general'" class="panel settings-section wide">
            <h2>{{ t('general') }}</h2>
            <label><span>{{ t('windowTitle') }}</span><input v-model="config.launch.windowTitle" placeholder="Android" /></label>
            <label><span>{{ t('shortcutModifier') }}</span><select v-model="config.launch.shortcutModifier"><option value="default">System default</option><option value="lctrl">Left Ctrl</option><option value="rctrl">Right Ctrl</option><option value="lalt">Left Alt</option><option value="ralt">Right Alt</option><option value="lsuper">Left Super</option><option value="rsuper">Right Super</option></select><small>{{ t('shortcutHint') }}</small></label>
            <label><span>{{ t('keyboardMode') }}</span><select v-model="config.launch.keyboardMode"><option value="default">Default</option><option value="sdk">SDK</option><option value="uhid">UHID</option><option value="aoa">AOA</option><option value="disabled">Disabled</option></select></label>
            <div class="field-pair"><label><span>{{ t('mouseMode') }}</span><select v-model="config.launch.mouseMode"><option value="default">Default</option><option value="sdk">SDK</option><option value="uhid">UHID</option><option value="aoa">AOA</option><option value="disabled">Disabled</option></select></label><label><span>{{ t('gamepadMode') }}</span><select v-model="config.launch.gamepadMode"><option value="default">Disabled</option><option value="uhid">UHID</option><option value="aoa">AOA</option></select></label></div>
          </section>

          <section v-if="activeSettingsSection === 'video'" class="panel settings-section wide">
            <h2>{{ t('video') }}</h2>
            <div class="field-pair"><label><span>{{ t('bitRate') }}</span><input v-model.number="config.launch.videoBitRate" type="number" min="1" max="1024" /></label><label><span>{{ t('maxFps') }}</span><input v-model.number="config.launch.maxFps" type="number" min="0" max="1000" /></label></div>
            <div class="field-pair"><label><span>{{ t('videoBuffer') }}</span><input v-model.number="config.launch.videoBuffer" type="number" min="0" /></label><label><span>{{ t('audioBuffer') }}</span><input v-model.number="config.launch.audioBuffer" type="number" min="0" /></label></div>
            <div class="field-pair"><label><span>{{ t('maxSize') }}</span><input v-model.number="config.launch.maxSize" type="number" min="0" /></label><label><span>{{ t('orientation') }}</span><select v-model="config.launch.orientation"><option value="0">0°</option><option value="90">90°</option><option value="180">180°</option><option value="270">270°</option></select></label></div>
            <label><span>{{ t('displayId') }}</span><input v-model.number="config.launch.displayId" type="number" min="0" /><small>{{ t('displayIdHint') }}</small></label>
            <label><span>{{ t('codec') }}</span><select v-model="config.launch.videoCodec"><option value="default">Default</option><option value="h264">H.264</option><option value="h265">H.265</option><option value="av1">AV1</option><option value="vp8">VP8</option><option value="vp9">VP9</option></select></label>
          </section>

          <section v-if="activeSettingsSection === 'controls'" class="panel settings-section wide">
            <h2>{{ t('behavior') }}</h2>
            <div class="toggle-grid">
              <label class="toggle"><input v-model="config.launch.alwaysOnTop" type="checkbox" /><span>{{ t('alwaysOnTop') }}</span></label>
              <label class="toggle"><input v-model="config.launch.control" type="checkbox" /><span>{{ t('control') }}</span></label>
              <label class="toggle"><input v-model="config.launch.audio" type="checkbox" /><span>{{ t('audio') }}</span></label>
              <label class="toggle"><input v-model="config.launch.turnScreenOff" type="checkbox" /><span>{{ t('turnScreenOff') }}</span></label>
              <label class="toggle"><input v-model="config.launch.stayAwake" type="checkbox" /><span>{{ t('stayAwake') }}</span></label>
              <label class="toggle"><input v-model="config.launch.showTouches" type="checkbox" /><span>{{ t('showTouches') }}</span></label>
              <label class="toggle"><input v-model="config.launch.fullscreen" type="checkbox" /><span>{{ t('fullscreen') }}</span></label>
              <label class="toggle"><input v-model="config.launch.borderless" type="checkbox" /><span>{{ t('borderless') }}</span></label>
              <label class="toggle"><input v-model="config.launch.windowAspectRatioLock" type="checkbox" /><span>{{ t('aspectRatioLock') }}</span></label>
              <label class="toggle"><input v-model="config.autoSelectFirstDevice" type="checkbox" /><span>{{ t('autoSelectFirst') }}</span></label>
            </div>
          </section>

          <section v-if="activeSettingsSection === 'recording'" class="panel settings-section wide">
            <h2>{{ t('recording') }}</h2>
            <label class="toggle"><input v-model="config.launch.recordEnabled" type="checkbox" /><span>{{ t('recordEnabled') }}</span></label>
            <label class="toggle"><input v-model="config.launch.autoRecordName" type="checkbox" :disabled="!config.launch.recordEnabled" /><span>{{ t('autoRecordName') }}</span></label>
            <label v-if="config.launch.autoRecordName"><span>{{ t('recordDirectory') }}</span><div class="input-action"><input v-model="config.launch.recordDirectory" :disabled="!config.launch.recordEnabled" /><button class="ghost compact" :disabled="!config.launch.recordEnabled" @click="chooseRecordDirectory">{{ t('chooseFolder') }}</button></div></label>
            <label v-else><span>{{ t('recordPath') }}</span><div class="input-action"><input v-model="config.launch.recordPath" :disabled="!config.launch.recordEnabled" /><button class="ghost compact" :disabled="!config.launch.recordEnabled" @click="chooseRecordPath">{{ t('chooseFile') }}</button></div></label>
            <label class="toggle"><input v-model="config.launch.noPlayback" type="checkbox" :disabled="!config.launch.recordEnabled" /><span>{{ t('noPlayback') }}</span></label>
          </section>

          <section v-if="activeSettingsSection === 'geometry'" class="panel settings-section wide">
            <h2>{{ t('geometry') }}</h2>
            <label><span>{{ t('crop') }}</span><div class="number-row"><input v-model.number="config.launch.crop.x" type="number" /><input v-model.number="config.launch.crop.y" type="number" /><input v-model.number="config.launch.crop.width" type="number" min="0" /><input v-model.number="config.launch.crop.height" type="number" min="0" /></div></label>
            <label><span>{{ t('initialWindow') }}</span><div class="number-row"><input v-model.number="config.launch.window.x" type="number" /><input v-model.number="config.launch.window.y" type="number" /><input v-model.number="config.launch.window.width" type="number" min="0" /><input v-model.number="config.launch.window.height" type="number" min="0" /></div></label>
          </section>

          <section v-if="activeSettingsSection === 'advanced'" class="panel settings-section wide">
            <h2>{{ t('advanced') }}</h2>
            <label><span>{{ t('extraArgs') }}</span><textarea v-model="config.launch.extraArgs" rows="5" placeholder="--power-off-on-close"></textarea><small>{{ t('extraArgsHint') }}</small></label>
            <div class="field-pair"><label><span>{{ t('pushTarget') }}</span><input v-model.trim="config.launch.pushTarget" placeholder="/sdcard/Download/" /><small>{{ t('pushTargetHint') }}</small></label><label><span>{{ t('tunnelPort') }}</span><input v-model.trim="config.launch.tunnelPort" placeholder="27183:27199" /><small>{{ t('tunnelPortHint') }}</small></label></div>
            <label class="toggle"><input v-model="config.muteNotifications" type="checkbox" /><span>{{ t('muteNotifications') }}</span></label>
            <label class="toggle"><input v-model="config.minimizeToTray" type="checkbox" /><span>{{ t('minimizeToTray') }}</span></label>
            <label class="toggle"><input v-model="config.killAdbOnQuit" type="checkbox" /><span>{{ t('killAdbOnQuit') }}</span></label>
            <div class="boss-key-row">
              <label class="toggle"><input v-model="config.bossKeyEnabled" type="checkbox" /><span>{{ t('bossKey') }}</span></label>
              <label><span>{{ t('bossKeyShortcut') }}</span><input v-model.trim="config.bossKeyAccelerator" :disabled="!config.bossKeyEnabled" placeholder="CommandOrControl+Shift+B" @change="applyBossKey(true)" /><small>{{ t('bossKeyHint') }}</small></label>
            </div>
          </section>
        </div>
      </template>

      <template v-else-if="activeTab === 'logs'">
        <section class="logs-header">
          <div><p class="eyebrow">{{ t('logs') }}</p><h1>{{ t('structuredEvents') }}</h1></div>
          <div class="logs-actions">
            <select v-model="logLevel" :aria-label="t('filterByLevel')"><option value="all">{{ t('allLevels') }}</option><option v-for="level in eventLevels" :key="level" :value="level">{{ level }}</option></select>
            <select v-model="logDomain" :aria-label="t('filterByDomain')"><option value="all">{{ t('allDomains') }}</option><option v-for="domain in eventDomains" :key="domain" :value="domain">{{ domain }}</option></select>
            <button class="secondary" :disabled="preparingDiagnostics" @click="previewDiagnostics">{{ t('prepareDiagnostics') }}</button>
            <button class="ghost" @click="clearLogs">{{ t('clearLogs') }}</button>
          </div>
        </section>
        <section v-if="diagnosticPreview" class="panel diagnostic-preview">
          <div class="panel-title">
            <div><p class="eyebrow">{{ t('diagnosticPreview') }}</p><p class="muted">{{ t('diagnosticPrivacyHint') }}</p></div>
            <span class="diagnostic-size">{{ formatBytes(diagnosticPreview.estimatedBytes) }} / {{ formatBytes(diagnosticPreview.maxBytes) }}</span>
          </div>
          <div class="diagnostic-grid">
            <div class="diagnostic-files">
              <strong>{{ t('includedFiles') }}</strong>
              <div v-for="file in diagnosticPreview.files" :key="file.name"><code>{{ file.name }}</code><span>{{ file.description }}</span><small>{{ formatBytes(file.bytes) }}</small></div>
            </div>
            <div class="diagnostic-redactions">
              <strong>{{ t('redactionsApplied') }}</strong>
              <div v-if="diagnosticPreview.redactions.length" class="redaction-pills"><span v-for="item in diagnosticPreview.redactions" :key="item.kind">{{ item.kind }} · {{ item.count }}</span></div>
              <p v-else class="muted">{{ t('noSensitiveValuesFound') }}</p>
              <small>{{ diagnosticPreview.eventCount }} {{ t('recentEventsIncluded') }}</small>
            </div>
          </div>
          <div class="diagnostic-actions">
            <button class="primary" :disabled="preparingDiagnostics" @click="exportDiagnostics">{{ t('exportDiagnosticBundle') }}</button>
            <button v-if="diagnosticArtifact" class="secondary" @click="openIssueHelper()">{{ t('openIssueHelper') }}</button>
            <span v-if="diagnosticArtifact" class="muted">{{ diagnosticArtifact.name }}</span>
          </div>
        </section>
        <section class="terminal">
          <p v-if="!visibleLogs.length" class="muted">{{ t('noLogs') }}</p>
          <div v-for="entry in visibleLogs" :key="entry.id" :class="['log-line', entry.level]">
            <time>{{ new Date(entry.timestamp).toLocaleTimeString() }}</time>
            <div class="log-entry">
              <code>[{{ entry.domain }}/{{ entry.action }}]<template v-if="entry.deviceId"> [{{ entry.deviceId }}]</template> {{ entry.message }}</code>
              <small v-if="entry.stage || entry.requestId" class="log-context"><template v-if="entry.stage">stage={{ entry.stage }}</template><template v-if="entry.requestId"> request={{ entry.requestId }}</template></small>
              <details v-if="eventError(entry)" class="error-details">
                <summary>{{ t('errorDetails') }} · {{ eventError(entry)?.code }}</summary>
                <p v-if="eventError(entry)?.detail">{{ eventError(entry)?.detail }}</p>
                <p>{{ t('retryable') }}: {{ eventError(entry)?.retryable ? t('yes') : t('no') }}</p>
                <ul v-if="eventError(entry)?.suggestedActions.length"><li v-for="action in eventError(entry)?.suggestedActions" :key="action">{{ action }}</li></ul>
              </details>
            </div>
          </div>
        </section>
      </template>
    </main>

    <div class="toast-stack" aria-live="polite"><div v-for="item in toasts" :key="item.id" :class="['toast', item.kind]">{{ item.message }}</div></div>
  </div>
</template>
