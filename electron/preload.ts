import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import {
  IPC_CHANNELS,
  MQTT_STATUS_CHANNEL,
  SYSTEM_CHANNELS,
  WEATHER_CONDITIONS,
  type ButlerApi,
  type CategoryExpenseTotal,
  type DailyExpenseTotal,
  type DbAction,
  type IpcResult,
  type MailResult,
  type MailSendPayload,
  type MediaSelection,
  type ModelDescriptor,
  type ModelEntry,
  type ModelExpressionOption,
  type ModelImportResult,
  type ModelMotionOption,
  type MqttConfig,
  type MqttResult,
  type MqttStatus,
  type SmtpConfig,
  type WeatherCondition,
  type WeatherResult,
  type VoiceModelInspection,
  type VoiceRuntimePaths,
} from '../shared/ipc'

/**
 * Sprint 13：先挂官方离线语音桥。
 *
 * `@runanywhere/electron/preload` 是一个「有副作用」的模块 —— 它监听主进程投递的
 * MessagePort，然后用 contextBridge 把 `window.runanywhere`（llm / stt / vad /
 * models …）挂到页面主世界，并把 RPC 请求转发给 utility 进程里的原生运行时。
 *
 * 它自己会 require SDK 的模块（含 node:fs 的传递依赖），所以窗口必须是
 * sandbox: false —— 见 electron/main.ts 里 webPreferences 的注释。
 *
 * 这一行必须留在文件顶层：页面代码（以及下面我们自己的 exposeInMainWorld）
 * 执行时，window.runanywhere 必须已经存在。
 */
require('@runanywhere/electron/preload')

/**
 * sandbox: true 下 preload 只能 require('electron') 与极少数 polyfill，
 * 因此这里绝对不出现 fs / path / process 等 Node 能力。
 * 所有系统能力一律走 ipcRenderer.invoke，由主进程校验后执行。
 */

type Listener = () => void
type StatusListener = (status: MqttStatus) => void

/** 每个通道只向 ipcRenderer 注册一次，内部用 Set 分发，避免重复挂载累积监听器 */
const sleepListeners = new Set<Listener>()
const wakeListeners = new Set<Listener>()
const mqttStatusListeners = new Set<StatusListener>()

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function notifyAll(listeners: Set<Listener>): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error: unknown) {
      // 单个渲染层回调抛错不能影响其它监听者
      console.error('[preload] 生命周期回调抛错:', toMessage(error))
    }
  }
}

function notifyStatus(status: MqttStatus): void {
  for (const listener of mqttStatusListeners) {
    try {
      listener(status)
    } catch (error: unknown) {
      console.error('[preload] MQTT 状态回调抛错:', toMessage(error))
    }
  }
}

const handleSleep: (event: IpcRendererEvent) => void = () => {
  notifyAll(sleepListeners)
}

const handleWake: (event: IpcRendererEvent) => void = () => {
  notifyAll(wakeListeners)
}

const handleMqttStatus: (event: IpcRendererEvent, status: MqttStatus) => void = (_event, status) => {
  notifyStatus(status)
}

ipcRenderer.on(SYSTEM_CHANNELS.sleep, handleSleep)
ipcRenderer.on(SYSTEM_CHANNELS.wake, handleWake)
ipcRenderer.on(MQTT_STATUS_CHANNEL, handleMqttStatus)

/** 注册监听：拒绝非函数入参，并返回可用于 useEffect 清理的取消函数 */
function subscribe<T>(target: Set<T>, callback: T, channel: string): () => void {
  if (typeof callback !== 'function') {
    throw new TypeError(`[preload] ${channel} 的监听器必须是函数`)
  }
  target.add(callback)
  return () => {
    target.delete(callback)
  }
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`[preload] 参数 ${field} 必须是非空字符串`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMqttResult(value: unknown): value is MqttResult {
  if (!isRecord(value)) {
    return false
  }
  return typeof value['success'] === 'boolean' && typeof value['msg'] === 'string'
}

/** 主进程某条通道还没实现时的兜底，避免渲染层收到 undefined */
function toMqttResult(raw: unknown): MqttResult {
  return isMqttResult(raw) ? raw : { success: false, msg: '主进程返回了非预期的结果' }
}

function isIpcResult(value: unknown): value is IpcResult {
  if (!isRecord(value) || !('ok' in value)) {
    return false
  }
  const { ok } = value
  return typeof ok === 'boolean'
}

function normalizeResult(raw: unknown): IpcResult {
  return isIpcResult(raw) ? raw : { ok: true, data: raw }
}

function toMailResult(raw: unknown): MailResult {
  if (!isRecord(raw)) {
    return { success: false, msg: '主进程返回了非预期的结果' }
  }
  const success = raw['success']
  const msg = raw['msg']
  if (typeof success !== 'boolean' || typeof msg !== 'string') {
    return { success: false, msg: '主进程返回了非预期的结果' }
  }
  return { success, msg }
}

/** 邮件发送负载校验：subject / html 必填，to 可选 */
function validateMailPayload(input: unknown): MailSendPayload {
  if (!isRecord(input)) {
    throw new TypeError('[preload] 邮件负载必须是对象')
  }
  const subject = assertNonEmptyString(input['subject'], 'subject')
  const html = assertNonEmptyString(input['html'], 'html')
  const to = input['to']
  if (typeof to === 'string' && to.trim().length > 0) {
    return { subject, html, to }
  }
  return { subject, html }
}

/** SMTP 配置入参校验（pass 允许为空 / '***'） */
function validateSmtpConfig(input: unknown): SmtpConfig {
  if (!isRecord(input)) {
    throw new TypeError('[preload] SMTP 配置必须是对象')
  }
  const host = input['host']
  const port = input['port']
  const user = input['user']
  const pass = input['pass']
  const to = input['to']
  const secure = input['secure']
  if (
    typeof host !== 'string' ||
    typeof user !== 'string' ||
    typeof pass !== 'string' ||
    typeof to !== 'string' ||
    typeof secure !== 'boolean' ||
    typeof port !== 'number' ||
    !Number.isFinite(port)
  ) {
    throw new TypeError('[preload] SMTP 配置字段类型不正确')
  }
  return { host, port, user, pass, to, secure }
}

/** MQTT 配置入参校验：三个字段都必须是字符串（密码允许为空） */
function validateMqttConfig(input: unknown): MqttConfig {
  if (!isRecord(input)) {
    throw new TypeError('[preload] MQTT 配置必须是对象')
  }
  const brokerUrl = input['brokerUrl']
  const username = input['username']
  const password = input['password']
  if (typeof brokerUrl !== 'string' || typeof username !== 'string' || typeof password !== 'string') {
    throw new TypeError('[preload] MQTT 配置的 brokerUrl / username / password 必须是字符串')
  }
  return { brokerUrl, username, password }
}

const DB_ACTIONS: readonly DbAction[] = [
  'add_expense',
  'get_today_expenses',
  'add_task',
  'get_today_tasks',
]

function isDbAction(value: unknown): value is DbAction {
  if (typeof value !== 'string') {
    return false
  }
  return DB_ACTIONS.some((action) => action === value)
}

function asUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : []
}

function normalizeCategoryTotal(raw: unknown): CategoryExpenseTotal | null {
  if (!isRecord(raw)) {
    return null
  }
  const category = raw['category']
  const total = raw['total']
  if (typeof category !== 'string' || typeof total !== 'number' || !Number.isFinite(total)) {
    return null
  }
  return { category, total }
}

function normalizeDailyTotal(raw: unknown): DailyExpenseTotal | null {
  if (!isRecord(raw)) {
    return null
  }
  const date = raw['date']
  const total = raw['total']
  if (typeof date !== 'string' || typeof total !== 'number' || !Number.isFinite(total)) {
    return null
  }
  return { date, total }
}

function normalizeModelEntry(raw: unknown): ModelEntry | null {
  if (!isRecord(raw)) {
    return null
  }
  const pathValue = raw['path']
  const name = raw['name']
  const source = raw['source']
  if (typeof pathValue !== 'string' || pathValue.length === 0) {
    return null
  }
  if (typeof name !== 'string') {
    return null
  }
  if (source !== 'user' && source !== 'bundled') {
    return null
  }
  return { path: pathValue, name, source }
}

function normalizeMotionOption(raw: unknown): ModelMotionOption | null {
  if (!isRecord(raw)) {
    return null
  }
  const group = raw['group']
  const index = raw['index']
  const file = raw['file']
  if (typeof group !== 'string' || typeof file !== 'string') {
    return null
  }
  if (typeof index !== 'number' || !Number.isFinite(index)) {
    return null
  }
  return { group, index, file }
}

function normalizeExpressionOption(raw: unknown): ModelExpressionOption | null {
  if (!isRecord(raw)) {
    return null
  }
  const name = raw['name']
  const file = raw['file']
  if (typeof name !== 'string' || typeof file !== 'string') {
    return null
  }
  return { name, file }
}

function normalizeDescriptor(raw: unknown): ModelDescriptor | null {
  if (!isRecord(raw)) {
    return null
  }
  const pathValue = raw['path']
  if (typeof pathValue !== 'string' || pathValue.length === 0) {
    return null
  }

  const motions = asUnknownArray(raw['motions'])
    .map(normalizeMotionOption)
    .filter((item): item is ModelMotionOption => item !== null)
  const expressions = asUnknownArray(raw['expressions'])
    .map(normalizeExpressionOption)
    .filter((item): item is ModelExpressionOption => item !== null)
  const hitAreas = asUnknownArray(raw['hitAreas'])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)

  return {
    path: pathValue,
    motions,
    expressions,
    hitAreas: [...new Set(hitAreas)],
    manifestMotions: raw['manifestMotions'] === true,
    manifestExpressions: raw['manifestExpressions'] === true,
  }
}

function normalizeImportResult(raw: unknown): ModelImportResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }
  const ok = raw['ok']
  const message = raw['message']
  if (typeof ok !== 'boolean' || typeof message !== 'string') {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }

  const result: ModelImportResult = { ok, message }
  if (raw['canceled'] === true) {
    result.canceled = true
  }
  const model = normalizeModelEntry(raw['model'])
  if (model !== null) {
    result.model = model
  }
  const warnings = asUnknownArray(raw['warnings']).filter(
    (item): item is string => typeof item === 'string',
  )
  if (warnings.length > 0) {
    result.warnings = warnings
  }
  return result
}

function isWeatherCondition(value: unknown): value is WeatherCondition {
  return typeof value === 'string' && WEATHER_CONDITIONS.some((condition) => condition === value)
}

function fallbackWeather(city: string): WeatherResult {
  return {
    success: false,
    weather: 'Clear',
    temp: 25,
    city: city.trim().length > 0 ? city.trim() : 'Beijing',
    description: '晴',
    fetchedAt: Date.now(),
  }
}

/** 主进程返回值同样不可信：逐字段校验，坏字段回落到安全的默认天气 */
function normalizeWeatherResult(raw: unknown, requestedCity: string): WeatherResult {
  if (!isRecord(raw)) {
    return fallbackWeather(requestedCity)
  }
  const success = raw['success']
  const weather = raw['weather']
  const temp = raw['temp']
  if (
    typeof success !== 'boolean' ||
    !isWeatherCondition(weather) ||
    typeof temp !== 'number' ||
    !Number.isFinite(temp)
  ) {
    return fallbackWeather(requestedCity)
  }

  const rawCity = raw['city']
  const city =
    typeof rawCity === 'string' && rawCity.trim().length > 0 ? rawCity.trim() : requestedCity
  const rawDescription = raw['description']
  const description =
    typeof rawDescription === 'string' && rawDescription.trim().length > 0
      ? rawDescription.trim()
      : '晴'
  const rawFetchedAt = raw['fetchedAt']
  const fetchedAt =
    typeof rawFetchedAt === 'number' && Number.isFinite(rawFetchedAt)
      ? rawFetchedAt
      : Date.now()

  return {
    success,
    weather,
    temp: Math.round(temp),
    city,
    description,
    fetchedAt,
  }
}

/**
 * 白名单 API 实现。
 * 用 `satisfies` 与共享契约对齐：既拿到类型检查，又不会把实现细节写进契约。
 */
const api = {
  onSystemSleep: (callback: () => void): (() => void) =>
    subscribe(sleepListeners, callback, SYSTEM_CHANNELS.sleep),

  onSystemWake: (callback: () => void): (() => void) =>
    subscribe(wakeListeners, callback, SYSTEM_CHANNELS.wake),

  getMqttConfig: async (): Promise<MqttConfig> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttGetConfig)
      if (!isRecord(raw)) {
        throw new TypeError('[preload] 主进程返回的 MQTT 配置不是对象')
      }
      const brokerUrl = raw['brokerUrl']
      const username = raw['username']
      const password = raw['password']
      return {
        brokerUrl: typeof brokerUrl === 'string' ? brokerUrl : '',
        username: typeof username === 'string' ? username : '',
        password: typeof password === 'string' ? password : '',
      }
    } catch (error: unknown) {
      console.error('[preload] 读取 MQTT 配置失败:', toMessage(error))
      return { brokerUrl: '', username: '', password: '' }
    }
  },

  setMqttConfig: async (config: MqttConfig): Promise<MqttResult> => {
    try {
      const safeConfig = validateMqttConfig(config)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttSetConfig, safeConfig)
      return toMqttResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  mqttPublish: async (topic: string, payload: string): Promise<MqttResult> => {
    try {
      const safeTopic = assertNonEmptyString(topic, 'topic')
      if (typeof payload !== 'string') {
        throw new TypeError('[preload] 参数 payload 必须是字符串')
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttPublish, safeTopic, payload)
      return toMqttResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  onMqttStatus: (callback: (status: MqttStatus) => void): (() => void) =>
    subscribe(mqttStatusListeners, callback, MQTT_STATUS_CHANNEL),

  getSmtpConfig: async (): Promise<SmtpConfig> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.smtpGetConfig)
      if (!isRecord(raw)) {
        throw new TypeError('[preload] 主进程返回的 SMTP 配置不是对象')
      }
      const host = raw['host']
      const port = raw['port']
      const user = raw['user']
      const pass = raw['pass']
      const to = raw['to']
      const secure = raw['secure']
      return {
        host: typeof host === 'string' ? host : '',
        port: typeof port === 'number' && Number.isFinite(port) ? port : 465,
        user: typeof user === 'string' ? user : '',
        pass: typeof pass === 'string' ? pass : '',
        to: typeof to === 'string' ? to : '',
        secure: typeof secure === 'boolean' ? secure : true,
      }
    } catch (error: unknown) {
      console.error('[preload] 读取 SMTP 配置失败:', toMessage(error))
      return { host: '', port: 465, user: '', pass: '', to: '', secure: true }
    }
  },

  setSmtpConfig: async (config: SmtpConfig): Promise<MailResult> => {
    try {
      const safeConfig = validateSmtpConfig(config)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.smtpSetConfig, safeConfig)
      return toMailResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  sendMail: async (payload: MailSendPayload): Promise<MailResult> => {
    try {
      const safePayload = validateMailPayload(payload)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mailSend, safePayload)
      return toMailResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  dbOperation: async (action: DbAction, data: unknown): Promise<IpcResult> => {
    try {
      if (!isDbAction(action)) {
        throw new TypeError(`[preload] 未知的数据库动作: ${String(action)}`)
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.dbOperation, action, data)
      return normalizeResult(raw)
    } catch (error: unknown) {
      return { ok: false, error: toMessage(error) }
    }
  },

  getExpensesByCategory: async (month: string): Promise<CategoryExpenseTotal[]> => {
    try {
      if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return []
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.expensesByCategory, month)
      const result = normalizeResult(raw)
      if (!result.ok) {
        console.warn('[preload] 读取分类支出失败:', result.error ?? '未知错误')
        return []
      }
      return asUnknownArray(result.data)
        .map(normalizeCategoryTotal)
        .filter((item): item is CategoryExpenseTotal => item !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取分类支出异常:', toMessage(error))
      return []
    }
  },

  getRecentExpensesTrend: async (days: number): Promise<DailyExpenseTotal[]> => {
    try {
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        return []
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.expensesTrend, days)
      const result = normalizeResult(raw)
      if (!result.ok) {
        console.warn('[preload] 读取支出趋势失败:', result.error ?? '未知错误')
        return []
      }
      return asUnknownArray(result.data)
        .map(normalizeDailyTotal)
        .filter((item): item is DailyExpenseTotal => item !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取支出趋势异常:', toMessage(error))
      return []
    }
  },

  selectMedia: async (): Promise<MediaSelection | null> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.dialogSelectMedia)
      if (!isRecord(raw)) {
        return null
      }
      const url = raw['url']
      const kind = raw['kind']
      const fileName = raw['fileName']
      if (typeof url !== 'string' || url.length === 0) {
        return null
      }
      if (kind !== 'image' && kind !== 'video') {
        return null
      }
      return { url, kind, fileName: typeof fileName === 'string' ? fileName : '' }
    } catch (error: unknown) {
      console.error('[preload] 选择背景媒体失败:', toMessage(error))
      return null
    }
  },

  listModels: async (): Promise<ModelEntry[]> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelList)
      return asUnknownArray(raw)
        .map(normalizeModelEntry)
        .filter((entry): entry is ModelEntry => entry !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取模型列表失败:', toMessage(error))
      return []
    }
  },

  describeModel: async (modelPath: string): Promise<ModelDescriptor | null> => {
    try {
      if (typeof modelPath !== 'string' || modelPath.trim().length === 0) {
        return null
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelDescribe, modelPath)
      return normalizeDescriptor(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取模型描述失败:', toMessage(error))
      return null
    }
  },

  importModel: async (): Promise<ModelImportResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelImport)
      return normalizeImportResult(raw)
    } catch (error: unknown) {
      return { ok: false, message: toMessage(error) }
    }
  },

  fetchWeather: async (city: string): Promise<WeatherResult> => {
    try {
      if (typeof city !== 'string') {
        throw new TypeError('[preload] city 必须是字符串')
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.weatherFetch, city)
      return normalizeWeatherResult(raw, city)
    } catch (error: unknown) {
      console.error('[preload] 获取天气失败:', toMessage(error))
      return fallbackWeather(typeof city === 'string' ? city : '')
    }
  },

  getVoiceRuntimePaths: async (): Promise<VoiceRuntimePaths> => {
    const fallback: VoiceRuntimePaths = {
      voiceModelsDir: '',
      sdkModelsDir: '',
      sdkBaseDir: '',
      sdkSecureDir: '',
      platform: 'unknown',
      arch: 'unknown',
      modelPathIsAsciiSafe: false,
    }
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceRuntimePaths)
      if (!isRecord(raw)) {
        return fallback
      }
      const pick = (key: string): string =>
        typeof raw[key] === 'string' ? (raw[key] as string) : ''
      return {
        voiceModelsDir: pick('voiceModelsDir'),
        sdkModelsDir: pick('sdkModelsDir'),
        sdkBaseDir: pick('sdkBaseDir'),
        sdkSecureDir: pick('sdkSecureDir'),
        platform: pick('platform') || 'unknown',
        arch: pick('arch') || 'unknown',
        modelPathIsAsciiSafe: raw['modelPathIsAsciiSafe'] === true,
      }
    } catch (error: unknown) {
      console.error('[preload] 读取语音运行时目录失败:', toMessage(error))
      return fallback
    }
  },

  inspectVoiceModel: async (modelId: string): Promise<VoiceModelInspection> => {
    const empty: VoiceModelInspection = {
      modelId: typeof modelId === 'string' ? modelId : '',
      dir: '',
      exists: false,
      ready: false,
      layout: 'unknown',
      files: [],
      message: '无法检查语音模型目录，请重启应用后重试。',
    }
    try {
      if (typeof modelId !== 'string' || modelId.trim().length === 0) {
        return empty
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceInspectModel, modelId.trim())
      if (!isRecord(raw)) {
        return empty
      }
      const layout = raw['layout']
      return {
        modelId: typeof raw['modelId'] === 'string' ? raw['modelId'] : modelId,
        dir: typeof raw['dir'] === 'string' ? raw['dir'] : '',
        exists: raw['exists'] === true,
        ready: raw['ready'] === true,
        layout:
          layout === 'whisper' || layout === 'paraformer' || layout === 'streaming-transducer'
            ? layout
            : 'unknown',
        files: asUnknownArray(raw['files']).filter(
          (item): item is string => typeof item === 'string',
        ),
        message: typeof raw['message'] === 'string' ? raw['message'] : null,
      }
    } catch (error: unknown) {
      console.error('[preload] 检查语音模型失败:', toMessage(error))
      return empty
    }
  },

  openVoiceModelDir: async (): Promise<boolean> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceOpenModelDir)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开语音模型目录失败:', toMessage(error))
      return false
    }
  },

  openExternal: async (url: string): Promise<boolean> => {
    try {
      if (typeof url !== 'string' || url.length === 0) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.openExternal, url)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开外链失败:', toMessage(error))
      return false
    }
  },
} satisfies ButlerApi

contextBridge.exposeInMainWorld('electronAPI', api)
