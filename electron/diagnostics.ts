import { app, ipcMain } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { IPC_CHANNELS, type LogExportResult } from '../shared/ipc'
import {
  DIAGNOSTIC_MAX_LOG_LINES,
  DIAGNOSTIC_MAX_ZIP_BYTES,
  normalizeDiagnosticExportRequest,
  type DiagnosticAppInfo,
  type DiagnosticConfigFlags,
  type DiagnosticPathPlaceholder,
  type DiagnosticRendererConfigFlags,
  type DiagnosticSanitizeOptions,
} from '../shared/diagnostics'
import { getAiKeyForRedaction } from './aiClient'
import { getHealthCapabilities } from './capabilityRegistry'
import { getDatabaseDiagnostics } from './db'
import { buildDiagnosticPackage, type DiagnosticLogStreamInput } from './diagnosticsPackage'
import { getLanRemoteState, getLanTokenForRedaction } from './lanRemote'
import { getLogFilePaths, getAppInfo } from './logger'
import { getMaskedSmtpConfig, getSmtpPasswordForRedaction } from './mailer'
import { getBundledModelRoots, getUserModelsRoot } from './modelLibrary'
import {
  getMaskedConfig,
  getMqttPasswordForRedaction,
  getMqttStatus,
} from './mqttService'
import { getPluginFileNamesForRedaction, getPluginRuntimeState } from './plugins'
import { isVoiceRuntimeActive, getVoiceRuntimePathsSnapshot } from './voiceRuntime'
import {
  getRelayDiagnosticsFlags,
  getRelayRuntimeSnapshot,
  getRelayTokenForRedaction,
} from './relayClient'

/**
 * Batch E：脱敏诊断包主进程编排。
 *
 * 读取源：
 * - Capability Registry（与健康中心同源）；
 * - DB 只读计数 / LAN/MQTT/语音宿主/插件数量；
 * - electron-log 当前与上一份轮转日志 + 渲染层异常缓存；
 * - 当前 secureStore 中的 Key / LAN Token / MQTT/SMTP 密码 / 中继 Token，仅作为 knownSecrets。
 *
 * 永远不导出聊天、记忆、账本/提醒标题、插件代码或文件名列表、HTTP 响应体。
 */

const EXPORTS_DIR_NAME = 'exports'

const NO_RENDERER_CONFIG_FLAGS: DiagnosticRendererConfigFlags = {
  aiBaseUrlConfigured: false,
  aiModelConfigured: false,
  voiceEngineConfigured: false,
  voiceModelIdConfigured: false,
  modelPathConfigured: false,
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function safeGet<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

function addKnownSecret(secrets: Set<string>, value: string | null): void {
  if (value !== null && value.length > 0) {
    secrets.add(value)
  }
}

/** 只用于日志/诊断文本脱敏；值绝不进入诊断包字段。 */
function getKnownSecrets(): string[] {
  const secrets = new Set<string>()
  addKnownSecret(secrets, safeGet(() => getAiKeyForRedaction(), null))
  addKnownSecret(secrets, safeGet(() => getLanTokenForRedaction(), null))
  addKnownSecret(secrets, safeGet(() => getMqttPasswordForRedaction(), null))
  addKnownSecret(secrets, safeGet(() => getSmtpPasswordForRedaction(), null))
  addKnownSecret(secrets, safeGet(() => getRelayTokenForRedaction(), null))
  for (const name of safeGet(() => getPluginFileNamesForRedaction(), [])) {
    addKnownSecret(secrets, name)
  }
  return [...secrets].sort((left, right) => right.length - left.length)
}

function addPlaceholder(
  placeholders: Map<string, string>,
  root: string | null | undefined,
  token: string,
): void {
  if (root === null || root === undefined) {
    return
  }
  const trimmed = root.trim()
  if (trimmed.length > 0) {
    placeholders.set(path.resolve(trimmed), token)
  }
}

function getPathPlaceholders(): DiagnosticPathPlaceholder[] {
  const placeholders = new Map<string, string>()
  const userDataRoot = app.getPath('userData')
  const appRoot = app.getAppPath()
  const programDataRoot = path.join(process.env['ProgramData'] ?? 'C:\\ProgramData', 'ai-butler')

  addPlaceholder(placeholders, userDataRoot, '<userData>')
  addPlaceholder(placeholders, programDataRoot, '<programData>')
  addPlaceholder(placeholders, appRoot, '<app>')
  addPlaceholder(placeholders, os.homedir(), '<userHome>')

  // 模型目录：顺序无关，sanitizer 会按路径长度倒序替换。
  addPlaceholder(placeholders, getUserModelsRoot(), '<models>')
  for (const root of safeGet(() => getBundledModelRoots(), [])) {
    addPlaceholder(placeholders, root, '<models>')
  }
  addPlaceholder(placeholders, path.join(appRoot, 'public', 'models'), '<models>')
  addPlaceholder(placeholders, path.join(appRoot, 'dist', 'models'), '<models>')
  addPlaceholder(placeholders, path.join(appRoot, 'public', 'models3d'), '<models>')
  addPlaceholder(placeholders, path.join(appRoot, 'dist', 'models3d'), '<models>')
  addPlaceholder(placeholders, path.join(__dirname, '..', 'dist', 'models3d'), '<models>')
  addPlaceholder(placeholders, path.join(__dirname, '..', 'dist', 'models'), '<models>')

  const voicePaths = safeGet(() => getVoiceRuntimePathsSnapshot(), null)
  if (voicePaths !== null) {
    addPlaceholder(placeholders, voicePaths.voiceModelsDir, '<models>')
    addPlaceholder(placeholders, voicePaths.sdkModelsDir, '<models>')
  }

  return [...placeholders.entries()].map(([root, token]) => ({ root, token }))
}

function splitLogLines(text: string): string[] {
  if (text.length === 0) {
    return []
  }
  const lines = text.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

async function readOptionalLog(filePath: string): Promise<string[]> {
  if (filePath.length === 0) {
    return []
  }
  try {
    return splitLogLines(await readFile(filePath, 'utf8'))
  } catch {
    return []
  }
}

async function readLogTail(
  oldPath: string,
  currentPath: string,
): Promise<DiagnosticLogStreamInput> {
  const oldLines = await readOptionalLog(oldPath)
  const currentLines = await readOptionalLog(currentPath)
  const combined = [...oldLines, ...currentLines]
  const omittedByLineLimit = Math.max(0, combined.length - DIAGNOSTIC_MAX_LOG_LINES)
  return {
    lines: combined.slice(-DIAGNOSTIC_MAX_LOG_LINES),
    omittedByLineLimit,
  }
}

function getDiagnosticAppInfo(): DiagnosticAppInfo {
  const info = getAppInfo()
  return {
    version: info.version,
    electron: info.electron,
    chrome: info.chrome,
    node: info.node,
    platform: info.platform,
    arch: info.arch,
    locale: app.getLocale() || 'unknown',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown',
  }
}

function getMainConfigFlags(): Pick<
  DiagnosticConfigFlags,
  | 'aiApiKeyConfigured'
  | 'mqttBrokerUrlConfigured'
  | 'mqttUsernameConfigured'
  | 'mqttPasswordConfigured'
  | 'smtpHostConfigured'
  | 'smtpUserConfigured'
  | 'smtpPassConfigured'
  | 'smtpToConfigured'
  | 'relayServerUrlConfigured'
  | 'relayDeviceTokenConfigured'
> {
  const aiApiKeyConfigured = safeGet(() => getAiKeyForRedaction() !== null, false)
  const mqtt = safeGet(() => getMaskedConfig(), {
    brokerUrl: '',
    username: '',
    password: '',
  })
  const smtp = safeGet(() => getMaskedSmtpConfig(), {
    host: '',
    port: 0,
    user: '',
    pass: '',
    to: '',
    secure: true,
  })
  const relay = safeGet(() => getRelayDiagnosticsFlags(), {
    relayServerUrlConfigured: false,
    relayDeviceTokenConfigured: false,
  })
  return {
    aiApiKeyConfigured,
    mqttBrokerUrlConfigured: mqtt.brokerUrl.trim().length > 0,
    mqttUsernameConfigured: mqtt.username.trim().length > 0,
    mqttPasswordConfigured: mqtt.password.length > 0,
    smtpHostConfigured: smtp.host.trim().length > 0,
    smtpUserConfigured: smtp.user.trim().length > 0,
    smtpPassConfigured: smtp.pass.length > 0,
    smtpToConfigured: smtp.to.trim().length > 0,
    relayServerUrlConfigured: relay.relayServerUrlConfigured,
    relayDeviceTokenConfigured: relay.relayDeviceTokenConfigured,
  }
}

function formatLocalTimestamp(date: Date): string {
  const pad = (value: number, width: number): string => String(value).padStart(width, '0')
  return (
    `${String(date.getFullYear())}${pad(date.getMonth() + 1, 2)}${pad(date.getDate(), 2)}-` +
    `${pad(date.getHours(), 2)}${pad(date.getMinutes(), 2)}${pad(date.getSeconds(), 2)}-` +
    pad(date.getMilliseconds(), 3)
  )
}

function getExportsDirectory(): string {
  return path.join(app.getPath('userData'), EXPORTS_DIR_NAME)
}

/**
 * 导出一个完整诊断包。请求里只有渲染层日志缓存/只读上下文/配置布尔；
 * 主进程重新校验并只导出白名单字段。
 */
async function exportDiagnosticPackage(rawRequest: unknown): Promise<LogExportResult> {
  const exportsDir = getExportsDirectory()
  const request = normalizeDiagnosticExportRequest(rawRequest)
  try {
    const generatedAt = Date.now()
    const health = await getHealthCapabilities(request.healthContext ?? null)

    const logPaths = getLogFilePaths()
    const mainLog = await readLogTail(logPaths.mainOld, logPaths.main)
    const rendererLog = await readLogTail(logPaths.rendererOld, logPaths.renderer)
    const rendererCache: DiagnosticLogStreamInput = {
      lines: request.logs,
      omittedByLineLimit: 0,
    }

    const rendererConfigFlags = request.configFlags ?? NO_RENDERER_CONFIG_FLAGS
    const configFlags: DiagnosticConfigFlags = {
      ...rendererConfigFlags,
      ...getMainConfigFlags(),
    }

    const database = safeGet(() => getDatabaseDiagnostics(), {
      open: false,
      userVersion: 0,
      degraded: true,
      counts: null,
    })
    const lan = safeGet(() => getLanRemoteState(), {
      running: false,
      port: null,
      httpServerActive: false,
      webSocketServerActive: false,
      clientCount: 0,
    })
    const pluginState = safeGet(() => getPluginRuntimeState(), {
      shuttingDown: false,
      loadedCount: 0,
      enabledCount: 0,
      timerCount: 0,
    })
    const mqttConnected = safeGet(() => getMqttStatus() === 'connected', false)
    const relay = safeGet(() => getRelayRuntimeSnapshot(), {
      configured: false,
      connected: false,
    })
    const voiceHostRunning = safeGet(() => isVoiceRuntimeActive(), false)

    const sanitize: DiagnosticSanitizeOptions = {
      knownSecrets: getKnownSecrets(),
      pathPlaceholders: getPathPlaceholders(),
    }

    const packageResult = buildDiagnosticPackage({
      generatedAt,
      app: getDiagnosticAppInfo(),
      capabilities: health.capabilities,
      database: {
        userVersion: database.userVersion,
        degraded: database.degraded,
        counts: database.counts,
      },
      runtime: {
        lan: { running: lan.running, port: lan.port },
        mqtt: { connected: mqttConnected },
        relay,
        voiceHostRunning,
      },
      plugins: {
        loaded: pluginState.loadedCount,
        enabled: pluginState.enabledCount,
        disabled: Math.max(0, pluginState.loadedCount - pluginState.enabledCount),
        timerCount: pluginState.timerCount,
      },
      configFlags,
      logs: {
        main: mainLog,
        renderer: rendererLog,
        rendererCache,
      },
      sanitize,
      maxZipBytes: DIAGNOSTIC_MAX_ZIP_BYTES,
    })

    await mkdir(exportsDir, { recursive: true })
    const zipPath = path.join(exportsDir, `diagnostics-${formatLocalTimestamp(new Date())}.zip`)
    await writeFile(zipPath, packageResult.zipBuffer)

    const truncationNote = packageResult.document.truncation.zipSizeTruncated
      ? '（日志已按 ZIP 大小上限截断）'
      : ''
    return {
      ok: true,
      path: zipPath,
      message: `诊断包已导出（已脱敏）${truncationNote}：${zipPath}`,
    }
  } catch (error: unknown) {
    const message = toMessage(error)
    console.error('[diagnostics] 导出诊断包失败:', message)
    return {
      ok: false,
      path: exportsDir,
      message: `导出诊断包失败：${message}（导出目录：${exportsDir}）`,
    }
  }
}

/** 注册诊断包导出 IPC；由 electron/ipc.ts 的 registerIpcHandlers 统一调用 */
export function registerDiagnosticsIpc(): void {
  ipcMain.handle(
    IPC_CHANNELS.exportDiagnostics,
    async (_event, rawRequest: unknown): Promise<LogExportResult> =>
      exportDiagnosticPackage(rawRequest),
  )
}
