/**
 * Batch E：脱敏诊断包的纯数据/文本层。
 *
 * 本文件不引入 Electron / Node 模块：preload / 主进程 / 渲染层共用类型，
 * 脱敏、路径占位符、白名单文档构造都是纯函数，便于在 node 单测里直接验证。
 */

import { redactSensitiveText } from './redaction'
import {
  normalizeHealthRendererContext,
  type HealthCapabilityItem,
  type HealthRendererContext,
} from './health'

/** 单条日志正文上限（截断后写入诊断包） */
export const DIAGNOSTIC_MAX_LOG_LINE_LENGTH = 4_000
/** 每一路日志最多携带最近多少行 */
export const DIAGNOSTIC_MAX_LOG_LINES = 500
/** ZIP 总大小上限：超出后从最旧日志行开始丢弃，并在 diagnostics.json 记录 */
export const DIAGNOSTIC_MAX_ZIP_BYTES = 10 * 1024 * 1024

/** 进入脱敏流程之前，单条渲染层缓存日志的硬上限 */
const MAX_INPUT_LOG_LINE_LENGTH = 8_000

export interface DiagnosticPathPlaceholder {
  /** 实际路径根，例如 C:\Users\...\AppData\Roaming\AI 管家 */
  root: string
  /** 输出占位符，例如 <userData> */
  token: string
}

export interface DiagnosticSanitizeOptions {
  /** API Key、LAN Token、MQTT/SMTP 密码等明确秘密值 */
  knownSecrets: readonly string[]
  /** 路径根 → 占位符；顺序无关，内部按长度倒序替换 */
  pathPlaceholders: readonly DiagnosticPathPlaceholder[]
}

export type DiagnosticConfigValueType = 'string' | 'number' | 'boolean' | 'secret'

export interface DiagnosticConfigValue {
  type: DiagnosticConfigValueType
  configured: boolean
}

/** 只允许键名、固定类型与是否已配置；绝不出现任何实际值 */
export interface DiagnosticConfigSnapshot {
  ai: {
    apiKey: DiagnosticConfigValue
    baseUrl: DiagnosticConfigValue
    model: DiagnosticConfigValue
  }
  mqtt: {
    brokerUrl: DiagnosticConfigValue
    username: DiagnosticConfigValue
    password: DiagnosticConfigValue
  }
  smtp: {
    host: DiagnosticConfigValue
    user: DiagnosticConfigValue
    pass: DiagnosticConfigValue
    to: DiagnosticConfigValue
  }
  relay: {
    serverUrl: DiagnosticConfigValue
    deviceToken: DiagnosticConfigValue
  }
  voice: {
    engine: DiagnosticConfigValue
    modelId: DiagnosticConfigValue
  }
  model: {
    path: DiagnosticConfigValue
  }
}

/** 仅由渲染层提供的配置是否已设置 */
export interface DiagnosticRendererConfigFlags {
  aiBaseUrlConfigured: boolean
  aiModelConfigured: boolean
  voiceEngineConfigured: boolean
  voiceModelIdConfigured: boolean
  modelPathConfigured: boolean
}

/** 主进程补充 Key / MQTT / SMTP / Relay 后用于构造配置快照 */
export interface DiagnosticConfigFlags extends DiagnosticRendererConfigFlags {
  aiApiKeyConfigured: boolean
  mqttBrokerUrlConfigured: boolean
  mqttUsernameConfigured: boolean
  mqttPasswordConfigured: boolean
  smtpHostConfigured: boolean
  smtpUserConfigured: boolean
  smtpPassConfigured: boolean
  smtpToConfigured: boolean
  relayServerUrlConfigured: boolean
  relayDeviceTokenConfigured: boolean
}

export interface DiagnosticAppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  locale: string
  timezone: string
}

export interface DiagnosticDatabaseInfo {
  userVersion: number
  degraded: boolean
  counts: {
    expenses: number
    tasks: number
    reminders: number
  } | null
}

export interface DiagnosticRuntimeInfo {
  lan: {
    running: boolean
    port: number | null
  }
  mqtt: {
    connected: boolean
  }
  /** 中继为 Batch I-2 新增；旧诊断输入可省略 */
  relay?: {
    configured: boolean
    connected: boolean
  }
  voiceHostRunning: boolean
}

export interface DiagnosticPluginsInfo {
  loaded: number
  enabled: number
  disabled: number
  timerCount: number
}

export interface DiagnosticTruncationInfo {
  logLineLengthLimit: number
  logLinesPerStreamLimit: number
  zipSizeLimitBytes: number
  zipSizeTruncated: boolean
  /** 超过 500 行上限被丢弃的行数 + 因 ZIP 体积上限继续丢弃的行数 */
  omittedLogLines: {
    main: number
    renderer: number
    rendererCache: number
  }
  /** 当前包含的行里，有多少行被 4000 字符上限截断 */
  truncatedLogLines: {
    main: number
    renderer: number
    rendererCache: number
  }
}

/**
 * diagnostics.json 的固定顶层字段。
 * 注意：truncation 是 Batch E 补充约束「记录截断」的唯一落点，不包含用户内容。
 */
export interface DiagnosticDocument {
  formatVersion: 1
  generatedAt: number
  app: DiagnosticAppInfo
  capabilities: HealthCapabilityItem[]
  database: DiagnosticDatabaseInfo
  runtime: DiagnosticRuntimeInfo
  plugins: DiagnosticPluginsInfo
  config: DiagnosticConfigSnapshot
  truncation: DiagnosticTruncationInfo
}

export interface DiagnosticDocumentInput {
  generatedAt: number
  app: DiagnosticAppInfo
  capabilities: readonly HealthCapabilityItem[]
  database: DiagnosticDatabaseInfo
  runtime: DiagnosticRuntimeInfo
  plugins: DiagnosticPluginsInfo
  configFlags: DiagnosticConfigFlags
  truncation: DiagnosticTruncationInfo
}

export interface DiagnosticExportRequest {
  /** 渲染层异常缓存；主进程会重新过滤/限流，不会原样写入 */
  logs?: string[]
  healthContext?: HealthRendererContext
  configFlags?: DiagnosticRendererConfigFlags
}

export interface NormalizedDiagnosticExportRequest {
  logs: string[]
  healthContext?: HealthRendererContext
  configFlags?: DiagnosticRendererConfigFlags
}

interface DiagnosticConfigFieldSpec {
  type: DiagnosticConfigValueType
  configured: boolean
}

function configField(
  type: DiagnosticConfigValueType,
  configured: boolean,
): DiagnosticConfigFieldSpec {
  return { type, configured }
}

/** 固定白名单映射：不读取任何实际配置值 */
export function buildDiagnosticConfig(flags: DiagnosticConfigFlags): DiagnosticConfigSnapshot {
  return {
    ai: {
      apiKey: configField('secret', flags.aiApiKeyConfigured),
      baseUrl: configField('string', flags.aiBaseUrlConfigured),
      model: configField('string', flags.aiModelConfigured),
    },
    mqtt: {
      brokerUrl: configField('string', flags.mqttBrokerUrlConfigured),
      username: configField('string', flags.mqttUsernameConfigured),
      password: configField('secret', flags.mqttPasswordConfigured),
    },
    smtp: {
      host: configField('string', flags.smtpHostConfigured),
      user: configField('string', flags.smtpUserConfigured),
      pass: configField('secret', flags.smtpPassConfigured),
      to: configField('string', flags.smtpToConfigured),
    },
    relay: {
      serverUrl: configField('string', flags.relayServerUrlConfigured),
      deviceToken: configField('secret', flags.relayDeviceTokenConfigured),
    },
    voice: {
      engine: configField('string', flags.voiceEngineConfigured),
      modelId: configField('string', flags.voiceModelIdConfigured),
    },
    model: {
      path: configField('string', flags.modelPathConfigured),
    },
  }
}

/** 构造诊断包 JSON；只复制明确列出的字段，防止调用方多塞字段 */
export function buildDiagnosticDocument(input: DiagnosticDocumentInput): DiagnosticDocument {
  const capabilities = input.capabilities.map((item): HealthCapabilityItem => {
    const safe: HealthCapabilityItem = {
      id: item.id,
      label: item.label,
      status: item.status,
    }
    if (item.detail !== undefined) {
      safe.detail = item.detail
    }
    if (item.remediation !== undefined) {
      safe.remediation = item.remediation
    }
    return safe
  })

  const runtime: DiagnosticRuntimeInfo = {
    lan: {
      running: input.runtime.lan.running,
      port: input.runtime.lan.port,
    },
    mqtt: {
      connected: input.runtime.mqtt.connected,
    },
    voiceHostRunning: input.runtime.voiceHostRunning,
  }
  if (input.runtime.relay !== undefined) {
    runtime.relay = {
      configured: input.runtime.relay.configured,
      connected: input.runtime.relay.connected,
    }
  }

  return {
    formatVersion: 1,
    generatedAt: input.generatedAt,
    app: {
      version: input.app.version,
      electron: input.app.electron,
      chrome: input.app.chrome,
      node: input.app.node,
      platform: input.app.platform,
      arch: input.app.arch,
      locale: input.app.locale,
      timezone: input.app.timezone,
    },
    capabilities,
    database: {
      userVersion: input.database.userVersion,
      degraded: input.database.degraded,
      counts:
        input.database.counts === null
          ? null
          : {
              expenses: input.database.counts.expenses,
              tasks: input.database.counts.tasks,
              reminders: input.database.counts.reminders,
            },
    },
    runtime,
    plugins: {
      loaded: input.plugins.loaded,
      enabled: input.plugins.enabled,
      disabled: input.plugins.disabled,
      timerCount: input.plugins.timerCount,
    },
    config: buildDiagnosticConfig(input.configFlags),
    truncation: {
      logLineLengthLimit: input.truncation.logLineLengthLimit,
      logLinesPerStreamLimit: input.truncation.logLinesPerStreamLimit,
      zipSizeLimitBytes: input.truncation.zipSizeLimitBytes,
      zipSizeTruncated: input.truncation.zipSizeTruncated,
      omittedLogLines: { ...input.truncation.omittedLogLines },
      truncatedLogLines: { ...input.truncation.truncatedLogLines },
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeDiagnosticRendererConfigFlags(
  raw: unknown,
): DiagnosticRendererConfigFlags | undefined {
  if (!isRecord(raw)) {
    return undefined
  }
  return {
    aiBaseUrlConfigured: raw['aiBaseUrlConfigured'] === true,
    aiModelConfigured: raw['aiModelConfigured'] === true,
    voiceEngineConfigured: raw['voiceEngineConfigured'] === true,
    voiceModelIdConfigured: raw['voiceModelIdConfigured'] === true,
    modelPathConfigured: raw['modelPathConfigured'] === true,
  }
}

/**
 * 归一化 IPC 请求。preload 与主进程各跑一次，任何伪造字段都在入口被丢掉。
 * logs 只接受字符串，按每行 8000 字符、最近 500 行收敛（最终行上限由主进程再截到 4000）。
 */
export function normalizeDiagnosticExportRequest(raw: unknown): NormalizedDiagnosticExportRequest {
  if (!isRecord(raw)) {
    return { logs: [] }
  }

  const rawLogs = raw['logs']
  const logs = Array.isArray(rawLogs)
    ? rawLogs
        .filter((line): line is string => typeof line === 'string')
        .map((line) => line.slice(0, MAX_INPUT_LOG_LINE_LENGTH))
        .filter((line) => line.trim().length > 0)
        .slice(-DIAGNOSTIC_MAX_LOG_LINES)
    : []

  const healthContext = normalizeHealthRendererContext(raw['healthContext'])
  const configFlags = normalizeDiagnosticRendererConfigFlags(raw['configFlags'])
  const result: NormalizedDiagnosticExportRequest = { logs }
  if (healthContext !== null) {
    result.healthContext = healthContext
  }
  if (configFlags !== undefined) {
    result.configFlags = configFlags
  }
  return result
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把路径根转成兼容 / 与 \ 的正则片段。
 * C:\Users\x\AppData 与 C:/Users/x/AppData 都能命中；长根先替换由调用方排序保证。
 */
function pathRootPattern(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '')
  if (trimmed.length === 0) {
    return ''
  }
  const isUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//')
  const isPosix = trimmed.startsWith('/') && !isUnc
  const segments = trimmed
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .map(escapeRegExp)
  if (segments.length === 0) {
    return ''
  }
  const body = segments.join('[\\\\/]+')
  if (isUnc) {
    return `[\\\\/]{2}${body}`
  }
  if (isPosix) {
    return `[\\\\/]+${body}`
  }
  return body
}

const PLUGIN_PREFIX_PATTERN = /\[plugin:[^\]]*\]/gi
// 不把中文标点、方括号一并吞掉：日志里 URL 后经常紧跟 `；[plugin:...]` 或路径，
// 若用 [^\s] 会越界消费后面的插件前缀/路径，反而漏掉本应保留的占位符。
const URL_PATTERN = /(?:https?|wss?|mqtts?|app):\/\/[^\s"'<>；，。、（）【】「」『』\[\]]+/gi
const WINDOWS_ABSOLUTE_PATH_PATTERN = /\b[A-Za-z]:[\\/][^\s"'<>|]*/g
const UNC_PATH_PATTERN = /\\\\[^\s"'<>|]+/g
const POSIX_HOME_PATH_PATTERN = /\/(?:Users|home)\/[^\s"'<>|]+/g

/**
 * 对一条诊断文本做脱敏：
 * 1. 已知秘密值 + 通用凭据模式；
 * 2. 插件上下文前缀归一为 [plugin]；
 * 3. URL（含 app://）→ <url>；
 * 4. 路径根 → <userData>/<programData>/<models>/<userHome>/<app>；
 * 5. 残余绝对路径 → <path>。
 */
export function sanitizeDiagnosticText(text: string, options: DiagnosticSanitizeOptions): string {
  let result = redactSensitiveText(text, options.knownSecrets)
  result = result.replace(PLUGIN_PREFIX_PATTERN, '[plugin]')
  result = result.replace(URL_PATTERN, '<url>')

  const placeholders = options.pathPlaceholders
    .filter((placeholder) => placeholder.root.trim().length > 0)
    .slice()
    .sort((left, right) => right.root.length - left.root.length)
  for (const placeholder of placeholders) {
    const pattern = pathRootPattern(placeholder.root)
    if (pattern.length === 0) {
      continue
    }
    result = result.replace(new RegExp(pattern, 'gi'), placeholder.token)
  }

  result = result.replace(WINDOWS_ABSOLUTE_PATH_PATTERN, '<path>')
  result = result.replace(UNC_PATH_PATTERN, '<path>')
  result = result.replace(POSIX_HOME_PATH_PATTERN, '<path>')
  return result
}

export interface SanitizedDiagnosticLogLine {
  text: string
  truncated: boolean
}

/** 对单条日志脱敏并按 4000 字符截断；调用方负责最后的再次 redact 与数量统计 */
export function sanitizeDiagnosticLogLine(
  line: string,
  options: DiagnosticSanitizeOptions,
  maxLength: number = DIAGNOSTIC_MAX_LOG_LINE_LENGTH,
): SanitizedDiagnosticLogLine {
  const sanitized = sanitizeDiagnosticText(line, options)
  if (sanitized.length <= maxLength) {
    return { text: sanitized, truncated: false }
  }
  return { text: sanitized.slice(0, maxLength), truncated: true }
}
