import { app, ipcMain, shell, systemPreferences } from 'electron'
import { constants as fsConstants } from 'node:fs'
import { access, mkdir, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { CUBISM_CORE_FILE_NAME, getUserRootOverridePath } from './appProtocol'
import { getDatabaseStatus, isBetterSqlite3Available, listReminders } from './db'
import { getLanRemoteState } from './lanRemote'
import { getMaskedSmtpConfig } from './mailer'
import { decodeMediaUrlPath, isMediaAllowed } from './media'
import { getUserModelsRoot, inspectModelPath } from './modelLibrary'
import { getMaskedConfig } from './mqttService'
import { getPluginRuntimeState } from './plugins'
import { getAutoUpdaterTimerState } from './updater'
import {
  inspectVoiceModelForHealth,
  isSherpaPluginRegistered,
  isVoiceRuntimeActive,
} from './voiceRuntime'
import { IPC_CHANNELS } from '../shared/ipc'
import {
  deriveHealthCapabilities,
  isHealthOpenDirTarget,
  normalizeHealthCapabilitiesResult,
  normalizeHealthRendererContext,
  type HealthCapabilitiesResult,
  type HealthOpenDirTarget,
  type HealthPermission,
  type HealthProbeData,
  type HealthRendererContext,
} from '../shared/health'
import { getAiKeyForRedaction } from './aiClient'
import { getRelayHealthProbe } from './relayClient'

/**
 * Batch E：主进程只读 Capability Registry。
 *
 * 这一层只读取现有运行时状态，不启动连接、不迁移数据库、不修复任何能力。
 * 渲染层无法读取当前模型/语音/RAG/Web Speech 状态，所以查询时可以带一个
 * 只读的 HealthRendererContext；主进程会重新校验后完成全部聚合。
 */

function isDevRenderer(): boolean {
  return process.env['VITE_DEV_SERVER_URL'] !== undefined
}

function getCubismCoreDirectory(): string {
  return isDevRenderer()
    ? path.join(app.getAppPath(), 'public')
    : app.getPath('userData')
}

function getCubismCorePreferredPath(): string {
  return path.join(getCubismCoreDirectory(), CUBISM_CORE_FILE_NAME)
}

function getCubismCoreCandidates(): string[] {
  if (isDevRenderer()) {
    return [getCubismCorePreferredPath()]
  }
  const candidates: string[] = []
  const override = getUserRootOverridePath(app.getPath('userData'), CUBISM_CORE_FILE_NAME)
  if (override !== null) {
    candidates.push(override)
  }
  candidates.push(path.join(__dirname, '..', 'dist', CUBISM_CORE_FILE_NAME))
  return candidates
}

function errorCodeOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : ''
}

type ReadableState = 'ready' | 'missing' | 'error'

async function checkReadableFile(filePath: string): Promise<ReadableState> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return 'missing'
    }
    await access(filePath, fsConstants.R_OK)
    return 'ready'
  } catch (error: unknown) {
    const code = errorCodeOf(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'error'
  }
}

async function readCubismCoreProbe(): Promise<HealthProbeData['cubismCore']> {
  const candidates = getCubismCoreCandidates()
  let errorPath = ''
  for (const candidate of candidates) {
    const state = await checkReadableFile(candidate)
    if (state === 'ready') {
      return { state: 'ready', path: candidate }
    }
    if (state === 'error' && errorPath.length === 0) {
      errorPath = candidate
    }
  }
  if (errorPath.length > 0) {
    return { state: 'error', path: errorPath }
  }
  return { state: 'missing', path: getCubismCorePreferredPath() }
}

function resolveInsideRoot(root: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(root)
  const candidate = path.resolve(normalizedRoot, relativePath)
  const relative = path.relative(normalizedRoot, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null
  }
  return candidate
}

function normalize3DRelativePath(raw: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (decoded.length === 0 || decoded.includes('\0')) {
    return null
  }
  return decoded.replace(/\\/g, '/').replace(/^\/+/, '')
}

async function checkReadable3DFile(absolutePath: string): Promise<'ready' | 'missing' | 'error'> {
  return checkReadableFile(absolutePath)
}

async function inspectModel3D(
  rawPath: string,
): Promise<{ state: 'ready' | 'missing' | 'degraded' | 'error'; path: string }> {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return { state: 'missing', path: '' }
  }
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return { state: 'degraded', path: '' }
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return { state: 'error', path: trimmed }
  }

  if (trimmed.startsWith('app://')) {
    try {
      const url = new URL(trimmed)
      if (url.hostname !== 'local' || !url.pathname.startsWith('/media/')) {
        return { state: 'degraded', path: '' }
      }
      const encoded = url.pathname.slice('/media/'.length)
      const absolute = decodeMediaUrlPath(encoded)
      if (absolute === null || !isMediaAllowed(absolute)) {
        return { state: 'degraded', path: '' }
      }
      const state = await checkReadable3DFile(absolute)
      if (state === 'ready') {
        return { state: 'ready', path: absolute }
      }
      if (state === 'missing') {
        return { state: 'missing', path: absolute }
      }
      return { state: 'error', path: absolute }
    } catch {
      return { state: 'error', path: '' }
    }
  }

  const normalized = /^models3d[\\/]/.test(trimmed) ? `/${trimmed}` : trimmed
  if (!normalized.startsWith('/models3d/')) {
    return { state: 'missing', path: normalized }
  }
  const relative = normalize3DRelativePath(normalized.slice('/models3d/'.length))
  if (relative === null || relative.length === 0) {
    return { state: 'error', path: normalized }
  }

  const roots = [
    path.join(app.getAppPath(), 'public', 'models3d'),
    path.join(app.getAppPath(), 'dist', 'models3d'),
    path.join(__dirname, '..', 'dist', 'models3d'),
  ]
  let sawError = false
  for (const root of roots) {
    const candidate = resolveInsideRoot(root, relative)
    if (candidate === null) {
      sawError = true
      continue
    }
    const state = await checkReadable3DFile(candidate)
    if (state === 'ready') {
      return { state: 'ready', path: candidate }
    }
    if (state === 'error') {
      sawError = true
    }
  }
  return { state: sawError ? 'error' : 'missing', path: normalized }
}

function permissionState(value: HealthPermission): HealthPermission {
  switch (value) {
    case 'granted':
    case 'not-determined':
    case 'denied':
    case 'restricted':
      return value
    default:
      return 'unknown'
  }
}

function getMediaPermission(kind: 'microphone' | 'camera'): HealthPermission {
  // systemPreferences.getMediaAccessStatus 只在 Windows / macOS 上有意义。
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return 'unsupported'
  }
  try {
    return permissionState(systemPreferences.getMediaAccessStatus(kind))
  } catch (error: unknown) {
    console.warn(`[health] 读取${kind === 'microphone' ? '麦克风' : '摄像头'}权限失败:`, errorCodeOf(error))
    return 'unknown'
  }
}

async function readOfflineVoiceProbe(
  context: HealthRendererContext | null,
): Promise<HealthProbeData['offlineVoice']> {
  if (context === null) {
    return { state: 'unknown', path: '' }
  }
  try {
    const inspection = inspectVoiceModelForHealth(context.voiceModelId)
    if (inspection.ready) {
      return { state: 'ready', path: inspection.dir }
    }
    if (!inspection.exists) {
      return { state: 'missing', path: inspection.dir }
    }
    return { state: 'degraded', path: inspection.dir }
  } catch (error: unknown) {
    console.error('[health] 检查离线语音模型失败:', errorCodeOf(error))
    return { state: 'error', path: '' }
  }
}

async function readLive2DProbe(
  context: HealthRendererContext | null,
): Promise<HealthProbeData['live2d']> {
  if (context === null) {
    return { model: 'unknown', path: '' }
  }
  try {
    const check = await inspectModelPath(context.modelPath)
    if (check.state === 'ready' || check.state === 'unreadable' || check.state === 'error') {
      return { model: check.state, path: check.path }
    }
    if (check.state === 'remote') {
      return { model: 'remote', path: '' }
    }
    return { model: 'missing', path: check.path }
  } catch (error: unknown) {
    console.error('[health] 检查 Live2D 模型失败:', errorCodeOf(error))
    return { model: 'error', path: context.modelPath }
  }
}

function readReminderProbe(): HealthProbeData['reminders'] {
  try {
    const reminders = listReminders()
    const pending = reminders.filter((reminder) => reminder.notifiedAt === null).length
    let lastNotifiedAt: number | null = null
    for (const reminder of reminders) {
      if (
        reminder.notifiedAt !== null &&
        Number.isFinite(reminder.notifiedAt) &&
        (lastNotifiedAt === null || reminder.notifiedAt > lastNotifiedAt)
      ) {
        lastNotifiedAt = reminder.notifiedAt
      }
    }
    return {
      ok: true,
      total: reminders.length,
      pending,
      lastNotifiedAt,
    }
  } catch {
    return {
      ok: false,
      total: 0,
      pending: 0,
      lastNotifiedAt: null,
    }
  }
}

function readConfigProbes(): Pick<HealthProbeData, 'mqtt' | 'smtp'> {
  let mqttConfigured = false
  let smtpConfigured = false
  try {
    mqttConfigured = getMaskedConfig().brokerUrl.trim().length > 0
  } catch (error: unknown) {
    console.warn('[health] 读取 MQTT 配置状态失败:', errorCodeOf(error))
  }
  try {
    smtpConfigured = getMaskedSmtpConfig().host.trim().length > 0
  } catch (error: unknown) {
    console.warn('[health] 读取 SMTP 配置状态失败:', errorCodeOf(error))
  }
  return {
    mqtt: { configured: mqttConfigured },
    smtp: { configured: smtpConfigured },
  }
}

async function collectHealthProbes(
  context: HealthRendererContext | null,
): Promise<HealthProbeData> {
  const aiKeyConfigured = getAiKeyForRedaction() !== null
  const database = getDatabaseStatus()
  const lan = getLanRemoteState()
  const timers = getAutoUpdaterTimerState()
  const pluginState = getPluginRuntimeState()
  const configProbes = readConfigProbes()
  const relay = getRelayHealthProbe()

  const cubismCore = await readCubismCoreProbe()
  const live2d = await readLive2DProbe(context)
  const live2dModel3d =
    context === null ? { state: 'unknown' as const, path: '' } : await inspectModel3D(context.model3DPath)
  const offlineVoice = await readOfflineVoiceProbe(context)
  const reminders = readReminderProbe()

  return {
    ai: {
      contextAvailable: context !== null,
      apiKeyConfigured: aiKeyConfigured,
      baseUrlConfigured: context?.aiBaseUrlConfigured ?? false,
      modelConfigured: context?.aiModelConfigured ?? false,
    },
    cubismCore,
    live2d,
    live2dModel3d,
    offlineVoice,
    onlineVoice:
      context === null
        ? { supported: null, hasError: false }
        : { supported: context.webSpeechSupported, hasError: context.hasOnlineVoiceError },
    microphone: { permission: getMediaPermission('microphone') },
    camera: { permission: getMediaPermission('camera') },
    database: { ok: database.ok, schemaVersion: database.schemaVersion },
    nativeModules: {
      betterSqlite3: isBetterSqlite3Available(),
      runanywhereHost: isVoiceRuntimeActive(),
      sherpaPlugin: isSherpaPluginRegistered(),
    },
    lan: { running: lan.running, port: lan.port },
    reminders,
    mqtt: configProbes.mqtt,
    smtp: configProbes.smtp,
    relay,
    updater: {
      isPackaged: app.isPackaged,
      firstCheckTimerActive: timers.firstCheckTimerActive,
      autoCheckTimerActive: timers.autoCheckTimerActive,
    },
    rag:
      context === null
        ? { status: 'unknown', count: 0 }
        : { status: context.ragStatus, count: context.ragCount },
    plugins: {
      shuttingDown: pluginState.shuttingDown,
      loaded: pluginState.loadedCount,
      enabled: pluginState.enabledCount,
      timerCount: pluginState.timerCount,
    },
  }
}

/**
 * 只读聚合：不发起任何连接，不修复任何状态。
 * 正常路径由单测覆盖的纯聚合函数生成；这里只负责收集主进程运行时快照。
 */
export async function getHealthCapabilities(
  context: HealthRendererContext | null = null,
): Promise<HealthCapabilitiesResult> {
  const generatedAt = Date.now()
  try {
    const probes = await collectHealthProbes(context)
    return {
      generatedAt,
      capabilities: deriveHealthCapabilities(probes, generatedAt),
    }
  } catch (error: unknown) {
    console.error(
      '[health] 收集能力状态失败:',
      error instanceof Error ? error.message : String(error),
    )
    return {
      generatedAt,
      capabilities: normalizeHealthCapabilitiesResult(null).capabilities,
    }
  }
}

async function openHealthDirectory(target: HealthOpenDirTarget): Promise<boolean> {
  const userDataRoot = app.getPath('userData')
  let dir: string
  switch (target) {
    case 'cubismCore':
      dir = getCubismCoreDirectory()
      break
    case 'live2dModels':
      dir = getUserModelsRoot()
      break
    case 'logs':
      dir = path.join(userDataRoot, 'logs')
      break
    case 'exports':
      dir = path.join(userDataRoot, 'exports')
      break
  }
  try {
    await mkdir(dir, { recursive: true })
    const error = await shell.openPath(dir)
    if (error.length > 0) {
      console.error('[health] 打开目录失败:', target, error)
      return false
    }
    return true
  } catch (error: unknown) {
    console.error(
      '[health] 打开目录失败:',
      target,
      error instanceof Error ? error.message : String(error),
    )
    return false
  }
}

/** 注册健康中心 IPC；由 electron/ipc.ts 的 registerIpcHandlers 统一调用 */
export function registerHealthIpc(): void {
  ipcMain.handle(
    IPC_CHANNELS.healthGetCapabilities,
    async (_event, rawContext: unknown): Promise<HealthCapabilitiesResult> => {
      const context = normalizeHealthRendererContext(rawContext)
      return getHealthCapabilities(context)
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.healthOpenDir,
    async (_event, rawTarget: unknown): Promise<boolean> => {
      if (!isHealthOpenDirTarget(rawTarget)) {
        return false
      }
      return openHealthDirectory(rawTarget)
    },
  )
}
