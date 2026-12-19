/**
 * Batch E：健康中心的数据契约与纯函数层。
 *
 * 约束：
 * - 本文件不引入 Electron / Node 模块，主进程、preload 与渲染层共用；
 * - 主进程只做只读聚合，不触发连接、修复或迁移；
 * - 渲染层只提交当前模型/语音/Web Speech/RAG/AI 配置状态，主进程仍会重新校验；
 * - 所有状态与 remediation 都是封闭枚举，非法值在 preload 归一化时回落。
 */

import type { RelayErrorKind, RelayState } from './relay'

export type CapabilityStatus =
  | 'disabled'
  | 'missing'
  | 'loading'
  | 'ready'
  | 'degraded'
  | 'error'

export type CapabilityRemediation =
  | 'openDir'
  | 'downloadCore'
  | 'configureAi'
  | 'openSettings:ai'
  | 'openSettings:voice'
  | 'openSettings:services'
  | 'retry'
  | 'restartApp'

export type HealthCapabilityId =
  | 'cubismCore'
  | 'live2d'
  | 'live2dModel3d'
  | 'offlineVoice'
  | 'onlineVoice'
  | 'microphone'
  | 'camera'
  | 'database'
  | 'nativeModules'
  | 'lan'
  | 'reminders'
  | 'mqtt'
  | 'smtp'
  | 'relay'
  | 'updater'
  | 'rag'
  | 'plugins'
  | 'ai'

export const HEALTH_CAPABILITY_ORDER: readonly HealthCapabilityId[] = [
  'cubismCore',
  'live2d',
  'live2dModel3d',
  'offlineVoice',
  'onlineVoice',
  'microphone',
  'camera',
  'database',
  'nativeModules',
  'rag',
  'ai',
  'lan',
  'mqtt',
  'smtp',
  'relay',
  'reminders',
  'updater',
  'plugins',
]

export const HEALTH_CAPABILITY_LABELS: Record<HealthCapabilityId, string> = {
  cubismCore: 'Live2D 运行库',
  live2d: 'Live2D 模型',
  live2dModel3d: '3D 模型',
  offlineVoice: '离线语音模型',
  onlineVoice: '在线语音识别',
  microphone: '麦克风',
  camera: '摄像头',
  database: '本地数据库',
  nativeModules: '原生模块',
  lan: '局域网遥控',
  reminders: '提醒',
  mqtt: 'MQTT',
  smtp: 'SMTP 邮件',
  relay: '服务器中继',
  updater: '自动更新',
  rag: '本地记忆',
  plugins: '本地插件',
  ai: 'AI 引擎',
}

export interface HealthCapabilityItem {
  id: string
  label: string
  status: CapabilityStatus
  /** 可读说明；可含本地路径与服务器地址（诊断包导出时脱敏），但绝不包含 token/凭据/标题/插件文件名 */
  detail?: string
  remediation?: CapabilityRemediation
}

export interface HealthCapabilitiesResult {
  generatedAt: number
  capabilities: HealthCapabilityItem[]
}

/**
 * 主进程只接受一组白名单 target 的目录打开请求，实际路径由主进程计算。
 * `models3d` 目前不提供入口：3D 模型没有对应的用户可写目录约定。
 */
export type HealthOpenDirTarget = 'cubismCore' | 'live2dModels' | 'logs' | 'exports'

export const HEALTH_OPEN_DIR_TARGETS: readonly HealthOpenDirTarget[] = [
  'cubismCore',
  'live2dModels',
  'logs',
  'exports',
]

export function isHealthOpenDirTarget(value: unknown): value is HealthOpenDirTarget {
  return typeof value === 'string' && HEALTH_OPEN_DIR_TARGETS.some((target) => target === value)
}

/** Live2D 官方 SDK 下载页；openExternal 只精确放行 www.live2d.com */
export const LIVE2D_DOWNLOAD_URL = 'https://www.live2d.com/en/sdk/download/web/'

export type HealthRagStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'unknown'

/**
 * 渲染层当前运行态上下文。
 *
 * 主进程无法读取 localStorage / Worker 内的模型与 RAG 状态，所以由渲染层
 * 提交这几个只读字段；主进程仍会重新校验并完成全部聚合。不包含任何密钥。
 */
export interface HealthRendererContext {
  /** 当前 effective Live2D 模型路径（空时渲染层传入默认模型路径） */
  modelPath: string
  model3DPath: string
  voiceEngine: 'offline' | 'online'
  voiceModelId: string
  webSpeechSupported: boolean
  /** 仅当前在线引擎上最近一次识别错误，不包含错误文本 */
  hasOnlineVoiceError: boolean
  ragStatus: HealthRagStatus
  ragCount: number
  aiBaseUrlConfigured: boolean
  aiModelConfigured: boolean
}

export type HealthPermission =
  | 'granted'
  | 'not-determined'
  | 'denied'
  | 'restricted'
  | 'unknown'
  | 'unsupported'

/**
 * 主进程探测结果。
 *
 * 聚合规则放在本文件的 `deriveHealthCapabilities`，便于用纯函数单测覆盖
 * 各能力的状态映射；文件系统/Electron 读取全部留在主进程。
 */
export interface HealthProbeData {
  ai: {
    contextAvailable: boolean
    apiKeyConfigured: boolean
    baseUrlConfigured: boolean
    modelConfigured: boolean
  }
  cubismCore: {
    state: 'ready' | 'missing' | 'error'
    path: string
  }
  live2d: {
    model: 'ready' | 'missing' | 'unreadable' | 'remote' | 'error' | 'unknown'
    path: string
  }
  live2dModel3d: {
    state: 'ready' | 'missing' | 'degraded' | 'error' | 'unknown'
    path: string
  }
  offlineVoice: {
    state: 'ready' | 'missing' | 'degraded' | 'error' | 'unknown'
    path: string
  }
  onlineVoice: {
    supported: boolean | null
    hasError: boolean
  }
  microphone: {
    permission: HealthPermission
  }
  camera: {
    permission: HealthPermission
  }
  database: {
    ok: boolean
    schemaVersion: number
  }
  nativeModules: {
    betterSqlite3: boolean
    runanywhereHost: boolean
    sherpaPlugin: boolean
  }
  lan: {
    running: boolean
    port: number | null
  }
  reminders: {
    ok: boolean
    total: number
    pending: number
    lastNotifiedAt: number | null
  }
  mqtt: {
    configured: boolean
  }
  smtp: {
    configured: boolean
  }
  relay: {
    configured: boolean
    state: RelayState
    errorKind: RelayErrorKind | null
    serverUrl: string | null
    deviceName: string | null
  }
  updater: {
    isPackaged: boolean
    firstCheckTimerActive: boolean
    autoCheckTimerActive: boolean
  }
  rag: {
    status: HealthRagStatus
    count: number
  }
  plugins: {
    shuttingDown: boolean
    loaded: number
    enabled: number
    timerCount: number
  }
}

function withLocation(base: string, location: string): string {
  const trimmed = location.trim()
  return trimmed.length > 0 ? `${base}：${trimmed}。` : `${base}。`
}

function formatTimestamp(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value <= 0) {
    return '无'
  }
  try {
    return new Date(value).toISOString()
  } catch {
    return '无'
  }
}

function safeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function makeItem(
  id: HealthCapabilityId,
  status: CapabilityStatus,
  detail: string,
  remediation?: CapabilityRemediation,
): HealthCapabilityItem {
  const item: HealthCapabilityItem = {
    id,
    label: HEALTH_CAPABILITY_LABELS[id],
    status,
    detail,
  }
  if (remediation !== undefined) {
    item.remediation = remediation
  }
  return item
}

/**
 * 纯状态聚合：输入各能力的只读探测快照，输出固定顺序的 17 项能力结果。
 *
 * 注意：这里的 17 项 = 确认稿中拆分的 16 项（含 mqtt / smtp 两项）+ 新增 ai。
 * 该函数不触发任何 I/O，也不自动修复。
 */
export function deriveHealthCapabilities(
  probes: HealthProbeData,
  generatedAt: number,
): HealthCapabilityItem[] {
  const items: HealthCapabilityItem[] = []
  const core = probes.cubismCore

  // ---- cubismCore ----
  if (core.state === 'ready') {
    items.push(makeItem('cubismCore', 'ready', withLocation('运行库文件可用', core.path)))
  } else if (core.state === 'missing') {
    items.push(
      makeItem(
        'cubismCore',
        'missing',
        withLocation('未找到 Live2D 运行库文件', core.path),
        'downloadCore',
      ),
    )
  } else {
    items.push(
      makeItem(
        'cubismCore',
        'error',
        withLocation('无法读取 Live2D 运行库文件', core.path),
        'openDir',
      ),
    )
  }

  // ---- live2d（Cubism Core 依赖在 live2d 项中再次体现） ----
  const live = probes.live2d
  if (live.model === 'ready') {
    if (core.state === 'ready') {
      items.push(makeItem('live2d', 'ready', withLocation('Live2D 模型可用', live.path)))
    } else {
      const pathDetail =
        core.state === 'missing'
          ? withLocation('Live2D 模型可用，但缺少 Live2D 运行库', core.path)
          : withLocation('Live2D 模型可用，但 Live2D 运行库不可读', core.path)
      items.push(makeItem('live2d', 'degraded', pathDetail, 'downloadCore'))
    }
  } else if (live.model === 'missing') {
    items.push(makeItem('live2d', 'missing', withLocation('未找到当前 Live2D 模型', live.path), 'openDir'))
  } else if (live.model === 'unreadable') {
    items.push(
      makeItem('live2d', 'missing', withLocation('当前 Live2D 模型不可读', live.path), 'openDir'),
    )
  } else if (live.model === 'remote') {
    items.push(makeItem('live2d', 'degraded', '当前 Live2D 模型为外部链接，不进行离线探测。'))
  } else if (live.model === 'error') {
    items.push(
      makeItem('live2d', 'error', withLocation('Live2D 模型路径检查失败', live.path), 'openDir'),
    )
  } else {
    items.push(makeItem('live2d', 'degraded', '未提供当前 Live2D 模型路径。'))
  }

  // ---- live2dModel3d（可选能力） ----
  const model3d = probes.live2dModel3d
  if (model3d.state === 'ready') {
    items.push(makeItem('live2dModel3d', 'ready', withLocation('3D 模型文件可用', model3d.path)))
  } else if (model3d.state === 'missing') {
    items.push(makeItem('live2dModel3d', 'missing', withLocation('未找到当前 3D 模型', model3d.path)))
  } else if (model3d.state === 'degraded') {
    items.push(makeItem('live2dModel3d', 'degraded', '当前 3D 模型为外部链接，或无法离线确认。'))
  } else if (model3d.state === 'error') {
    items.push(
      makeItem('live2dModel3d', 'error', withLocation('3D 模型路径检查失败', model3d.path)),
    )
  } else {
    items.push(makeItem('live2dModel3d', 'degraded', '未提供当前 3D 模型路径。'))
  }

  // ---- offlineVoice ----
  const offline = probes.offlineVoice
  if (offline.state === 'ready') {
    items.push(makeItem('offlineVoice', 'ready', withLocation('离线语音模型已就绪', offline.path)))
  } else if (offline.state === 'missing') {
    items.push(
      makeItem(
        'offlineVoice',
        'missing',
        withLocation('未找到离线语音模型', offline.path),
        'openSettings:voice',
      ),
    )
  } else if (offline.state === 'degraded') {
    items.push(
      makeItem(
        'offlineVoice',
        'degraded',
        withLocation('离线语音模型目录存在，但布局不可用', offline.path),
        'openSettings:voice',
      ),
    )
  } else if (offline.state === 'error') {
    items.push(
      makeItem(
        'offlineVoice',
        'error',
        withLocation('离线语音模型检查失败', offline.path),
        'openSettings:voice',
      ),
    )
  } else {
    items.push(
      makeItem('offlineVoice', 'degraded', '未提供当前离线语音模型配置。', 'openSettings:voice'),
    )
  }

  // ---- onlineVoice（只说明接口可用性与当前会话最近错误，不宣称网络已连接） ----
  const online = probes.onlineVoice
  if (online.supported === null) {
    items.push(
      makeItem('onlineVoice', 'degraded', '未提供当前 Web Speech 状态。', 'openSettings:voice'),
    )
  } else if (!online.supported) {
    items.push(
      makeItem('onlineVoice', 'missing', '当前环境未提供 Web Speech 接口。', 'openSettings:voice'),
    )
  } else if (online.hasError) {
    items.push(
      makeItem(
        'onlineVoice',
        'degraded',
        '当前会话最近一次在线语音识别报错；未主动探测网络连接。',
        'openSettings:voice',
      ),
    )
  } else {
    items.push(makeItem('onlineVoice', 'ready', 'Web Speech 接口可用；未主动探测网络连接。'))
  }

  // ---- microphone / camera ----
  const permission = (kind: 'microphone' | 'camera', value: HealthPermission): HealthCapabilityItem => {
    const label = kind === 'microphone' ? '麦克风' : '摄像头'
    if (value === 'granted') {
      return makeItem(kind, 'ready', `${label}系统权限已授予；设备在运行时打开。`)
    }
    if (value === 'denied' || value === 'restricted') {
      return makeItem(
        kind,
        'error',
        value === 'denied' ? `${label}系统权限被拒绝。` : `${label}系统权限被限制。`,
      )
    }
    if (value === 'not-determined') {
      return makeItem(kind, 'degraded', `${label}尚未授权；首次使用时会申请。`)
    }
    return makeItem(kind, 'degraded', `${label}无法只读确认权限；将在运行时申请或检测。`)
  }
  items.push(permission('microphone', probes.microphone.permission))
  items.push(permission('camera', probes.camera.permission))

  // ---- database ----
  if (probes.database.ok) {
    items.push(
      makeItem(
        'database',
        'ready',
        `数据库正常（schema v${safeCount(probes.database.schemaVersion)}）。`,
      ),
    )
  } else {
    items.push(
      makeItem('database', 'error', '数据库初始化失败；重启应用可重试迁移。', 'restartApp'),
    )
  }

  // ---- nativeModules ----
  const native = probes.nativeModules
  const nativeDetail =
    `better-sqlite3 ${native.betterSqlite3 ? '可用' : '不可用'}；` +
    `RunAnywhere 宿主${native.runanywhereHost ? '运行中' : '未启动'}；` +
    `Sherpa 插件${native.sherpaPlugin ? '已登记' : '未登记'}。`
  if (!native.betterSqlite3) {
    items.push(makeItem('nativeModules', 'error', nativeDetail, 'restartApp'))
  } else if (!native.runanywhereHost) {
    items.push(makeItem('nativeModules', 'degraded', nativeDetail, 'restartApp'))
  } else {
    items.push(makeItem('nativeModules', 'ready', nativeDetail))
  }

  // ---- rag ----
  const rag = probes.rag
  if (rag.status === 'ready') {
    items.push(makeItem('rag', 'ready', `本地记忆已就绪（${safeCount(rag.count)} 条）。`))
  } else if (rag.status === 'loading') {
    items.push(makeItem('rag', 'loading', '本地记忆正在初始化。'))
  } else if (rag.status === 'idle') {
    items.push(makeItem('rag', 'disabled', '本地记忆尚未初始化。'))
  } else if (rag.status === 'unavailable') {
    items.push(makeItem('rag', 'degraded', '本地记忆不可用；其它功能不受影响。', 'retry'))
  } else {
    items.push(makeItem('rag', 'degraded', '未提供当前本地记忆状态。'))
  }

  // ---- ai ----
  const ai = probes.ai
  if (!ai.contextAvailable) {
    items.push(
      makeItem('ai', 'degraded', '未提供当前 AI 接口地址与模型配置。', 'openSettings:ai'),
    )
  } else {
    const missing: string[] = []
    if (!ai.apiKeyConfigured) missing.push('API Key')
    if (!ai.baseUrlConfigured) missing.push('API 地址')
    if (!ai.modelConfigured) missing.push('模型名称')
    if (missing.length === 0) {
      items.push(makeItem('ai', 'ready', 'API Key、API 地址与模型均已配置；未主动探测网络。'))
    } else {
      items.push(
        makeItem(
          'ai',
          'missing',
          `尚未配置：${missing.join('、')}。`,
          !ai.apiKeyConfigured ? 'configureAi' : 'openSettings:ai',
        ),
      )
    }
  }

  // ---- lan ----
  const lan = probes.lan
  if (lan.running) {
    const portText =
      lan.port === null || !Number.isFinite(lan.port) ? '，端口未知。' : `，端口 ${Math.trunc(lan.port)}。`
    items.push(makeItem('lan', 'ready', `局域网遥控运行中${portText}`))
  } else {
    items.push(makeItem('lan', 'disabled', '局域网遥控未启动。'))
  }

  // ---- mqtt / smtp（只登记是否已配置，不建立连接） ----
  items.push(
    makeItem(
      'mqtt',
      probes.mqtt.configured ? 'ready' : 'disabled',
      probes.mqtt.configured ? 'MQTT 已配置；不主动建立或探测连接。' : 'MQTT 未配置。',
      probes.mqtt.configured ? undefined : 'openSettings:services',
    ),
  )
  items.push(
    makeItem(
      'smtp',
      probes.smtp.configured ? 'ready' : 'disabled',
      probes.smtp.configured ? 'SMTP 已配置；不主动建立或探测连接。' : 'SMTP 未配置。',
      probes.smtp.configured ? undefined : 'openSettings:services',
    ),
  )

  // ---- relay（PC 中继客户端） ----
  const relay = probes.relay
  const relayTarget = relay.serverUrl === null ? '' : `：${relay.serverUrl}`
  const relayDevice =
    relay.deviceName === null ? '' : `（设备：${relay.deviceName}）`
  if (!relay.configured) {
    items.push(
      makeItem(
        'relay',
        'disabled',
        '服务器中继未配置。',
        'openSettings:services',
      ),
    )
  } else if (relay.state === 'registered') {
    items.push(
      makeItem(
        'relay',
        'ready',
        `服务器中继已注册${relayTarget}${relayDevice}。`,
      ),
    )
  } else if (
    relay.errorKind === 'unauthorized' ||
    relay.errorKind === 'revoked'
  ) {
    items.push(
      makeItem(
        'relay',
        'missing',
        `服务器中继 Token 无效或已撤销${relayTarget}${relayDevice}。`,
        'openSettings:services',
      ),
    )
  } else if (
    relay.errorKind === 'invalid_config' ||
    relay.errorKind === 'register' ||
    relay.errorKind === 'protocol'
  ) {
    items.push(
      makeItem(
        'relay',
        'error',
        `服务器中继配置或注册错误${relayTarget}${relayDevice}。`,
        'openSettings:services',
      ),
    )
  } else {
    const stateLabel =
      relay.state === 'connecting'
        ? '正在连接或重连'
        : relay.state === 'connected'
          ? '已连接，等待注册'
          : relay.state === 'disconnected'
            ? '已配置但未连接'
            : '连接失败'
    items.push(
      makeItem(
        'relay',
        'degraded',
        `服务器中继${stateLabel}${relayTarget}${relayDevice}。`,
        'retry',
      ),
    )
  }

  // ---- reminders ----
  const reminders = probes.reminders
  if (reminders.ok) {
    items.push(
      makeItem(
        'reminders',
        'ready',
        `未删除提醒 ${safeCount(reminders.total)} 条，其中待提醒 ${safeCount(reminders.pending)} 条；` +
          `最近通知时间：${formatTimestamp(reminders.lastNotifiedAt)}；` +
          `本次检查时间：${formatTimestamp(generatedAt)}。`,
      ),
    )
  } else {
    items.push(
      makeItem('reminders', 'error', '无法读取提醒列表；数据库可能不可用。', 'restartApp'),
    )
  }

  // ---- updater ----
  const updater = probes.updater
  const timerActive = updater.firstCheckTimerActive || updater.autoCheckTimerActive
  if (timerActive) {
    items.push(makeItem('updater', 'ready', '自动更新检查已启用。'))
  } else if (!updater.isPackaged) {
    items.push(makeItem('updater', 'disabled', '开发模式下不执行自动更新检查。'))
  } else {
    items.push(
      makeItem('updater', 'degraded', '打包环境下自动更新定时器未启动。', 'restartApp'),
    )
  }

  // ---- plugins ----
  const plugins = probes.plugins
  if (plugins.shuttingDown) {
    items.push(makeItem('plugins', 'disabled', '应用正在退出，插件运行时已停止。'))
  } else {
    const loaded = safeCount(plugins.loaded)
    const enabled = safeCount(plugins.enabled)
    const disabled = Math.max(0, loaded - enabled)
    items.push(
      makeItem(
        'plugins',
        'ready',
        `插件已加载 ${loaded} 个（启用 ${enabled} 个，禁用 ${disabled} 个），` +
          `活跃定时器 ${safeCount(plugins.timerCount)} 个。`,
      ),
    )
  }

  // 固定顺序输出，防止某个分支漏推时破坏前端分组。
  return HEALTH_CAPABILITY_ORDER.map((id) => items.find((item) => item.id === id)).filter(
    (item): item is HealthCapabilityItem => item !== undefined,
  )
}

const CAPABILITY_STATUSES: readonly CapabilityStatus[] = [
  'disabled',
  'missing',
  'loading',
  'ready',
  'degraded',
  'error',
]

const CAPABILITY_REMEDIATIONS: readonly CapabilityRemediation[] = [
  'openDir',
  'downloadCore',
  'configureAi',
  'openSettings:ai',
  'openSettings:voice',
  'openSettings:services',
  'retry',
  'restartApp',
]

const RAG_STATUSES: readonly HealthRagStatus[] = [
  'idle',
  'loading',
  'ready',
  'unavailable',
  'unknown',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCapabilityStatus(value: unknown): value is CapabilityStatus {
  return typeof value === 'string' && CAPABILITY_STATUSES.some((status) => status === value)
}

function isCapabilityRemediation(value: unknown): value is CapabilityRemediation {
  return typeof value === 'string' && CAPABILITY_REMEDIATIONS.some((action) => action === value)
}

function isRagStatus(value: unknown): value is HealthRagStatus {
  return typeof value === 'string' && RAG_STATUSES.some((status) => status === value)
}

const MAX_CAPABILITY_ITEMS = 64
const MAX_CAPABILITY_ID_LENGTH = 80
const MAX_CAPABILITY_LABEL_LENGTH = 80
const MAX_CAPABILITY_DETAIL_LENGTH = 2000
const MAX_PATH_LENGTH = 2048
const MAX_VOICE_MODEL_ID_LENGTH = 120

function createFallbackItem(detail: string): HealthCapabilityItem {
  return {
    id: 'health',
    label: '健康状态',
    status: 'error',
    detail,
    remediation: 'retry',
  }
}

/**
 * preload 侧的结果归一化：字段非法时不让渲染层崩溃或展示伪造的 ready。
 *
 * - 整体结构非法 → 一条合成 error 项（id=health，remediation=retry）；
 * - 单个 item 的 status 非法 → error；
 * - label 缺失 → 用 id；detail/remediation 非法 → 省略；
 * - id 非法/缺失的 item 丢弃；全部丢弃但原始数组非空 → 合成 error 项；
 * - 合法的未知 id 保留，前端归入“其他”组。
 */
export function normalizeHealthCapabilitiesResult(raw: unknown): HealthCapabilitiesResult {
  const generatedAt =
    isRecord(raw) &&
    typeof raw['generatedAt'] === 'number' &&
    Number.isFinite(raw['generatedAt']) &&
    raw['generatedAt'] > 0
      ? Math.trunc(raw['generatedAt'])
      : Date.now()

  if (!isRecord(raw) || !Array.isArray(raw['capabilities'])) {
    return { generatedAt, capabilities: [createFallbackItem('健康状态读取失败，请重试。')] }
  }

  const rawItems = raw['capabilities']
  if (rawItems.length === 0) {
    return { generatedAt, capabilities: [] }
  }

  const capabilities: HealthCapabilityItem[] = []
  for (const rawItem of rawItems.slice(0, MAX_CAPABILITY_ITEMS)) {
    if (!isRecord(rawItem)) {
      continue
    }
    const rawId = rawItem['id']
    if (typeof rawId !== 'string') {
      continue
    }
    const id = rawId.trim()
    if (id.length === 0 || id.length > MAX_CAPABILITY_ID_LENGTH) {
      continue
    }

    const rawLabel = rawItem['label']
    const rawDetail = rawItem['detail']
    const rawRemediation = rawItem['remediation']
    const label =
      typeof rawLabel === 'string' && rawLabel.trim().length > 0
        ? rawLabel.trim().slice(0, MAX_CAPABILITY_LABEL_LENGTH)
        : id
    const item: HealthCapabilityItem = {
      id,
      label,
      status: isCapabilityStatus(rawItem['status']) ? rawItem['status'] : 'error',
    }
    if (typeof rawDetail === 'string' && rawDetail.trim().length > 0) {
      item.detail = rawDetail.trim().slice(0, MAX_CAPABILITY_DETAIL_LENGTH)
    }
    if (isCapabilityRemediation(rawRemediation)) {
      item.remediation = rawRemediation
    }
    capabilities.push(item)
  }

  if (capabilities.length === 0) {
    return { generatedAt, capabilities: [createFallbackItem('健康状态数据格式异常，请重试。')] }
  }
  return { generatedAt, capabilities }
}

/**
 * 校验并归一化渲染层上下文；不是对象时返回 null，表示调用方没有提供上下文。
 * 字段采用保守默认值，主进程随后仍会做类型/枚举层面的再次校验。
 */
export function normalizeHealthRendererContext(raw: unknown): HealthRendererContext | null {
  if (!isRecord(raw)) {
    return null
  }

  const pickString = (key: string, maxLength: number): string => {
    const value = raw[key]
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
  }
  const rawRagCount = raw['ragCount']
  const ragCount =
    typeof rawRagCount === 'number' && Number.isFinite(rawRagCount) && rawRagCount > 0
      ? Math.min(1_000_000_000, Math.trunc(rawRagCount))
      : 0

  return {
    modelPath: pickString('modelPath', MAX_PATH_LENGTH),
    model3DPath: pickString('model3DPath', MAX_PATH_LENGTH),
    voiceEngine: raw['voiceEngine'] === 'online' ? 'online' : 'offline',
    voiceModelId: pickString('voiceModelId', MAX_VOICE_MODEL_ID_LENGTH),
    webSpeechSupported: raw['webSpeechSupported'] === true,
    hasOnlineVoiceError: raw['hasOnlineVoiceError'] === true,
    ragStatus: isRagStatus(raw['ragStatus']) ? raw['ragStatus'] : 'unknown',
    ragCount,
    aiBaseUrlConfigured: raw['aiBaseUrlConfigured'] === true,
    aiModelConfigured: raw['aiModelConfigured'] === true,
  }
}
