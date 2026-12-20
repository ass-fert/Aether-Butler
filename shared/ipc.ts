/**
 * 主进程 / 预加载 / 渲染进程三方共享的 IPC 契约。
 *
 * 硬性约束：本文件只允许出现「类型」与「常量字面量」，
 * 禁止引入任何 Node / Electron 模块 —— 它会被打进 preload 与 renderer 两边的产物。
 */

import type { DiagnosticExportRequest } from './diagnostics'
import type {
  HealthCapabilitiesResult,
  HealthOpenDirTarget,
  HealthRendererContext,
} from './health'
import type {
  ProactiveConfig,
  ProactivityDecision,
  ProactivityKind,
} from './proactivity'
import type {
  RelayConfigSaveResult,
  RelayConfigUpdate,
  RelayConfigView,
  RelayConnectResult,
  RelayInboundEvent,
  RelaySendMessageRequest,
  RelaySendMessageResult,
  RelayStatus,
} from './relay'

/** invoke 型通道名，集中管理避免主进程与 preload 各写一份字符串导致对不上 */
export const IPC_CHANNELS = {
  mqttPublish: 'mqtt:publish',
  mqttGetConfig: 'mqtt:get-config',
  mqttSetConfig: 'mqtt:set-config',
  smtpGetConfig: 'smtp:get-config',
  smtpSetConfig: 'smtp:set-config',
  mailSend: 'mail:send',
  dbOperation: 'db:operation',
  dbStatus: 'db:status',
  dialogSelectMedia: 'dialog:select-media',
  expensesByCategory: 'db:expenses-by-category',
  expensesTrend: 'db:recent-expenses-trend',
  modelList: 'model:list',
  modelDescribe: 'model:describe',
  modelImport: 'model:import',
  weatherFetch: 'weather:fetch',
  /** 离线语音运行时的目录信息（模型放哪、SDK 状态放哪） */
  voiceRuntimePaths: 'voice:runtime-paths',
  /** 检查 userData/models/sherpa/<id>/ 里的模型是否可用 */
  voiceInspectModel: 'voice:inspect-model',
  /** 在资源管理器里打开语音模型目录 */
  voiceOpenModelDir: 'voice:open-model-dir',
  /** 用系统浏览器打开白名单外链（模型下载页） */
  openExternal: 'app:open-external',
  /** 渲染进程异常上报（ErrorBoundary / window.onerror / unhandledrejection） */
  rendererError: 'log:renderer-error',
  /** 导出脱敏诊断包（ZIP）：userData/exports/diagnostics-<timestamp>.zip */
  exportDiagnostics: 'log:export-diagnostics',
  /** 健康中心只读能力聚合（返回 generatedAt + capabilities） */
  healthGetCapabilities: 'health:get-capabilities',
  /** 健康中心白名单目录打开（target 由主进程穷举，不接受任意路径） */
  healthOpenDir: 'health:open-dir',
  /** 应用与运行时版本信息（关于面板） */
  appInfo: 'app:info',
  /** 恢复默认设置后重启应用（app.relaunch） */
  appRelaunch: 'app:relaunch',
  /** 手动检查更新 */
  updateCheck: 'update:check',
  /** 下载已经发现的更新 */
  updateDownload: 'update:download',
  /** 重启并安装已经下载好的更新 */
  updateQuitAndInstall: 'update:quit-and-install',
  /** 读取当前更新快照（面板刚打开时补一次状态） */
  updateSnapshot: 'update:snapshot',
  /** 读取本地 RAG 记忆索引（JSON 字符串，不存在时返回 null） */
  memoryLoad: 'memory:load',
  /** 覆盖写入本地 RAG 记忆索引 */
  memorySave: 'memory:save',
  /** 渲染进程把最新天气报告给主进程（天气突变心跳用） */
  heartbeatReportWeather: 'heartbeat:report-weather',
  /** 渲染进程 → 主进程：同步主动行为配置/信号与用户交互时间 */
  proactivitySync: 'proactivity:sync',
  /** 渲染进程 → 主进程：请求一次主动行为放行（天气建议、超支、插件消息等） */
  proactivityRequest: 'proactivity:request',
  /** 读取主进程当前桌面集成状态（托盘/快捷键/自启） */
  desktopGetState: 'desktop:get-state',
  /** 应用桌面集成设置（关闭到托盘/开机自启/快捷输入快捷键） */
  desktopApply: 'desktop:apply',
  /** 读取当前系统媒体会话快照 */
  mediaGet: 'media:get',
  /** 控制系统媒体：播放 / 暂停 / 上一首 / 下一首 */
  mediaControl: 'media:control',
  /** 把渲染进程事件派发给用户插件 */
  pluginDispatch: 'plugin:dispatch',
  /** 列出已加载插件 */
  pluginList: 'plugin:list',
  /** 重新扫描/加载插件 */
  pluginReload: 'plugin:reload',
  /** 持久化并切换单个插件启用状态 */
  pluginSetEnabled: 'plugin:set-enabled',
  /** 在资源管理器中打开插件目录 */
  pluginOpenDir: 'plugin:open-dir',
  /** 读取局域网遥控服务器状态 */
  lanGetStatus: 'lan:get-status',
  /** 启动局域网遥控服务器 */
  lanStart: 'lan:start',
  /** 关闭局域网遥控服务器 */
  lanStop: 'lan:stop',
  /** 渲染进程向手机端广播消息（AI 回复等） */
  lanBroadcast: 'lan:broadcast',
  /** 读取中继配置（Token 只返回 configured 布尔值） */
  relayGetConfig: 'relay:get-config',
  /** 保存中继配置；Token 仅经本地 IPC 写入主进程安全存储 */
  relaySetConfig: 'relay:set-config',
  /** 读取中继连接状态快照 */
  relayGetStatus: 'relay:get-status',
  /** 手动连接中继 */
  relayConnect: 'relay:connect',
  /** 手动断开中继 */
  relayDisconnect: 'relay:disconnect',
  /** 把聊天回复/回执单播回发起请求的手机 */
  relaySendMessage: 'relay:send-message',
  /** 主进程发起流式 AI 请求（API Key 由主进程安全存储读取） */
  aiChat: 'ai:chat',
  /** 取消指定 requestId 的在途 AI 请求 */
  aiAbort: 'ai:abort',
  /** 查询主进程是否已保存 API Key（只返回布尔值） */
  aiGetKeyStatus: 'ai:get-key-status',
  /** 保存新的 API Key 到主进程安全存储 */
  aiSetKey: 'ai:set-key',
  /** 清除主进程安全存储中的 API Key */
  aiClearKey: 'ai:clear-key',
  /** 一次性导入旧版渲染层 localStorage 中的 API Key（导入后由渲染层清除暂存） */
  aiImportLegacyKey: 'ai:import-legacy-key',
  /** 开始一次专注计时（Batch B 最小实现） */
  focusStart: 'focus:start',
  /** 取消当前专注计时（撤销回执用，幂等） */
  focusCancel: 'focus:cancel',
  /** 渲染层旧提醒迁移完成，调度器可开始首次检查 */
  remindersStartupReady: 'reminders:startup-ready',
} as const

/** 主进程 → 渲染进程的单向事件名 */
export const SYSTEM_CHANNELS = {
  sleep: 'system-sleep',
  wake: 'system-wake',
} as const

/** MQTT 连接状态推送通道 */
export const MQTT_STATUS_CHANNEL = 'mqtt:status'

/** 自动更新状态推送通道（主进程 → 渲染进程） */
export const UPDATE_STATUS_CHANNEL = 'update:status'

/** 主动心跳触发通道（主进程 → 渲染进程） */
export const HEARTBEAT_CHANNEL = 'heartbeat:trigger'

/** 系统媒体变化推送通道（主进程 → 渲染进程） */
export const MEDIA_CHANGED_CHANNEL = 'media:changed'

/** 插件向渲染进程广播自定义事件的通道 */
export const PLUGIN_EVENT_CHANNEL = 'plugin:event'

/** 手机端消息 → 渲染进程 */
export const LAN_MESSAGE_CHANNEL = 'lan:message'

/** 局域网服务器状态变化 → 渲染进程 */
export const LAN_STATUS_CHANNEL = 'lan:status'

/** 中继连接状态变化 → 渲染进程 */
export const RELAY_STATUS_CHANNEL = 'relay:status-changed'

/** 中继入站事件（chat / motion / passthrough）→ 渲染进程 */
export const RELAY_MESSAGE_CHANNEL = 'relay:message'

/** PC 本地系统回执：手机通过中继写库成功后追加一条系统消息。 */
export const SYNC_PC_RECEIPT_CHANNEL = 'sync:pc-receipt'

/** 手机同步写入成功后，PC 聊天流收到的系统回执。 */
export interface SyncPcReceiptNotice {
  summary: string
  at: number
}

/** AI 流式响应片段：主进程 → 发起请求的渲染进程 */
export const AI_STREAM_CHUNK_CHANNEL = 'ai:stream-chunk'

/** 专注结束：主进程 → 所有渲染进程 */
export const FOCUS_ENDED_CHANNEL = 'focus:ended'

/** 全局快捷键请求打开快捷输入条：主进程 → 渲染进程 */
export const QUICK_INPUT_OPEN_CHANNEL = 'quick-input:open'

/** 托盘“静默切换”：主进程 → 渲染进程（由渲染层切换 Batch B 的 silentMode） */
export const SILENT_MODE_TOGGLE_CHANNEL = 'silent-mode:toggle'

/** 提醒到点：主进程 → 渲染进程 */
export const REMINDER_TRIGGERED_CHANNEL = 'reminder:triggered'

/** 上线时补发错过提醒：主进程 → 渲染进程 */
export const REMINDER_MISSED_CHANNEL = 'reminder:missed'

/**
 * MQTT 连接配置。
 *
 * 这份数据只存在于主进程的 `userData/mqtt-config.json`，
 * 以及从渲染进程「临时」经过一次 IPC 内存传递 —— 绝不进 Zustand 持久化。
 */
export interface MqttConfig {
  brokerUrl: string
  username: string
  password: string
}

/** MQTT 连接状态 */
export type MqttStatus =
  | 'disabled'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'
  | 'disconnected'

/** MQTT 类操作统一返回：{ success, msg } */
export interface MqttResult {
  success: boolean
  msg: string
}

/** 所有 IPC 调用的统一返回信封（邮件 / 数据库仍在用） */
export interface IpcResult {
  ok: boolean
  data?: unknown
  error?: string
}

/** 本地数据库运行状态（Batch C：迁移失败时降级为不可用并提示用户） */
export interface DbStatus {
  ok: boolean
  schemaVersion: number
  /** 用户可读说明；不可用时包含“重启应用可重试迁移” */
  message: string
}

/**
 * SMTP 配置。
 *
 * 与 MqttConfig 一样，这份数据只存在于主进程的 userData/smtp-config.json
 * （Sprint 6.2 起用 safeStorage 加密），渲染进程只能看到 pass='***' 的副本。
 */
export interface SmtpConfig {
  host: string
  port: number
  user: string
  /** 明文密码；渲染进程读到的永远是 '***' */
  pass: string
  /** 默认收件人 */
  to: string
  /** true = 直接 SSL（465），false = STARTTLS（587/25） */
  secure: boolean
}

/** 邮件发送负载：凭据由主进程持有，这里只传内容 */
export interface MailSendPayload {
  subject: string
  html: string
  /** 单次覆盖默认收件人；不传则用配置里的 to */
  to?: string
}

/** 邮件类操作统一返回 */
export interface MailResult {
  success: boolean
  msg: string
}

/** 所有 IPC 调用的统一返回信封（数据库仍在用） */
export interface IpcResult {
  ok: boolean
  data?: unknown
  error?: string
}

/** 取消订阅函数：由 preload 返回，供渲染进程在 useEffect 清理时调用 */
export type Unsubscribe = () => void

/**
 * 用户通过系统文件对话框选中的背景媒体（Sprint 8 自定义背景）。
 *
 * 为什么返回 app:// URL 而不是 base64：
 * 1. 视频动辄几十 MB，base64 后更大，塞进 localStorage（约 5MB 配额）必爆；
 * 2. base64 字符串进 Zustand persist 会让每次状态写入都序列化这几 MB 数据；
 * 3. app:// 是应用自己的协议，重启后依然有效，且不需要把二进制放渲染进程。
 */
export interface MediaSelection {
  /** 可直接用于 <img src> / <video src> 的 app:// URL */
  url: string
  kind: 'image' | 'video'
  /** 原始文件名，仅用于 UI 展示 */
  fileName: string
}

/** 模型来源：随安装包内置，或用户导入到 userData/models */
export type ModelSource = 'bundled' | 'user'

/** 模型库里的一个可选项，path 可直接写进 Live2DConfig.path */
export interface ModelEntry {
  /** '/models/<相对路径>/xxx.model3.json' */
  path: string
  /** 展示名：优先读导入时写入的 model.meta.json，其次用文件名 */
  name: string
  source: ModelSource
}

/** 模型清单里真实存在的一个动作文件 */
export interface ModelMotionOption {
  /** 动作组名（Idle / TapBody …）；播放 API 用的就是它 */
  group: string
  /** 组内序号 */
  index: number
  /** 相对 model3.json 的文件路径 */
  file: string
}

export interface ModelExpressionOption {
  name: string
  file: string
}

/**
 * 模型描述：设置面板据此渲染真实动作/表情下拉框，
 * Live2DCanvas 据此决定要不要把散装动作补进清单。
 */
export interface ModelDescriptor {
  path: string
  motions: ModelMotionOption[]
  expressions: ModelExpressionOption[]
  /** model3.json 里声明的 HitAreas 名称（Head / LeftEar / Tail …） */
  hitAreas: string[]
  /** 清单里本来就有 Motions（导入时已净化），渲染层不需要再注入 */
  manifestMotions: boolean
  manifestExpressions: boolean
}

/** 一键导入结果：失败也走正常返回，不抛异常 */
export interface ModelImportResult {
  ok: boolean
  /** 用户在对话框里点了取消 */
  canceled?: boolean
  message: string
  model?: ModelEntry
  warnings?: string[]
}

/**
 * 天气状况的封闭枚举（Sprint 10）。
 * 只保留粒子联动与 Prompt 真正需要的几类，避免把 wttr 的几十个 weatherCode
 * 原样漏到渲染层，导致前端要维护同一张映射表。
 */
export type WeatherCondition = 'Clear' | 'Cloudy' | 'Rain' | 'Snow' | 'Thunderstorm'

export const WEATHER_CONDITIONS: readonly WeatherCondition[] = [
  'Clear',
  'Cloudy',
  'Rain',
  'Snow',
  'Thunderstorm',
]

/**
 * 一次天气结果（Sprint 10）。
 *
 * 失败时 success=false，且固定回落 Clear / 25℃；附加字段供 UI 与 Prompt 使用，
 * 失败时同样存在，避免调用方到处判空。
 */
export interface WeatherResult {
  success: boolean
  weather: WeatherCondition
  /** 摄氏度，已四舍五入为整数 */
  temp: number
  city: string
  /** 中文短描述（晴 / 多云 / 小雨 / 大雪 …） */
  description: string
  /** 抓取完成时间（毫秒时间戳） */
  fetchedAt: number
}

/**
 * 记账 / 日程相关的数据库动作（Sprint 6.3）。
 * 名字必须与主进程 db.ts 的 runDbOperation 分支一一对应。
 */
export type DbAction =
  | 'add_expense'
  | 'get_today_expenses'
  | 'add_task'
  | 'get_today_tasks'
  | 'delete_expense'
  | 'delete_task'
  | 'complete_task'
  | 'reopen_task'
  | 'add_reminder'
  | 'delete_reminder'
  | 'list_reminders'
  | 'mark_reminder_notified'
  | 'snooze_reminder'
  | 'list_recent_expenses'
  | 'list_tasks'
  | 'update_task'

/** 落库来源：B 的输入来源 + AI 动作来源 */
export type RecordSource =
  | 'text'
  | 'voice'
  | 'lan'
  | 'relay'
  | 'clipboard'
  | 'plugin'
  | 'ai'
export type TaskType = 'todo' | 'event'
export type TaskPriority = 'low' | 'normal' | 'high'

export interface TaskRecord {
  id: number
  title: string
  startTime: string
  status: 'pending' | 'completed'
  createdAt: number
  type: TaskType
  dueAt: number | null
  remindAt: number | null
  priority: TaskPriority
  source: RecordSource | null
  updatedAt: number
  deletedAt: number | null
}

export interface ReminderRecord {
  id: string
  title: string
  dueAt: number
  repeatRule: string | null
  notifiedAt: number | null
  snoozedUntil: number | null
  source: RecordSource | null
  createdAt: number
  deletedAt: number | null
  updatedAt: number
}

/** 数据库负载：形状由 action 决定，桥接层只做透传，不做业务解析 */
export type DbPayload = unknown

/** 本月分类支出（财务图表） */
export interface CategoryExpenseTotal {
  category: string
  total: number
}

/** 最近 N 天每日支出（财务图表）；date 格式 MM-DD */
export interface DailyExpenseTotal {
  date: string
  total: number
}

/** 最近记账记录（财务卡片流）；按 date DESC, id DESC 返回 */
export interface RecentExpenseRecord {
  id: number
  amount: number
  category: string
  desc: string
  date: string
  createdAt: number
}

/**
 * 离线语音（RunAnywhere + Sherpa-ONNX）运行时目录。
 *
 * 主进程是唯一知道 userData 位置的一方，渲染进程拿这份信息去：
 * 1. 拼出 <voiceModelsDir>/<modelId> 交给 SDK 注册；
 * 2. 在 UI 上告诉用户「把模型解压到哪」。
 */
export interface VoiceRuntimePaths {
  /** 用户自备模型的存放目录（已确保是原生库能读的纯 ASCII 路径） */
  voiceModelsDir: string
  /** SDK 的模型库根目录（commons 自己的布局，语音用不到，仅供排查） */
  sdkModelsDir: string
  /** SDK 内部状态目录：注册表 / 日志 / 安全存储 */
  sdkBaseDir: string
  /** SDK 安全存储目录（与 sdkBaseDir 分开，便于备份时排除） */
  sdkSecureDir: string
  /** Windows / darwin …，用于给用户展示准确的路径提示 */
  platform: string
  arch: string
  /**
   * 模型目录是否为纯 ASCII 路径。
   *
   * false 意味着 Sherpa-ONNX 的原生库读不到模型（它用窄字符判断路径存在性），
   * UI 必须直接提示用户改路径，而不是让加载在 native 层失败。
   */
  modelPathIsAsciiSafe: boolean
}

/**
 * 模型目录的体检结果。
 *
 * `ready=false` 时 `message` 已经是给用户看的中文提示，UI 直接展示即可，
 * 不需要再去猜「到底缺了哪个文件」。
 */
export interface VoiceModelInspection {
  modelId: string
  /** 绝对路径：<voiceModelsDir>/<modelId> */
  dir: string
  /** 目录是否存在 */
  exists: boolean
  /** 目录里是否有一套能被 Sherpa-ONNX 加载的离线模型 */
  ready: boolean
  /** 识别出的模型布局；'streaming-transducer' 表示这是本 SDK 不支持的流式模型 */
  layout: 'whisper' | 'paraformer' | 'streaming-transducer' | 'unknown'
  /** 目录里的模型文件（最多 40 个，供 UI 展示/排错） */
  files: string[]
  /** ready=false 时给出的中文原因 + 处理建议 */
  message: string | null
}

/** 渲染进程日志的级别：与 electron-log 的 file transport 一一对应 */
export type RendererLogLevel = 'info' | 'warn' | 'error'

/**
 * 渲染进程 → 主进程的异常日志负载。
 *
 * 只允许纯数据：Error / DOM 节点 / Date 不能可靠地跨进程结构化克隆，
 * 所以时间戳传毫秒数、堆栈在发出去之前就拍平成字符串。
 */
export interface RendererLogPayload {
  level: RendererLogLevel
  message: string
  /** 完整堆栈（包含 React 组件栈）；没有堆栈时省略 */
  stack?: string
  /** 来源标记：error-boundary / window.onerror / unhandledrejection … */
  source: string
  /** 毫秒时间戳 */
  at: number
}

/** 诊断包导出结果：成功时 path 是 ZIP 绝对路径；失败时 path 是导出目录 */
export interface LogExportResult {
  ok: boolean
  path: string
  message: string
}

/** 关于面板展示的运行时信息 */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  isPackaged: boolean
  /** 主日志文件绝对路径，展示给用户复制 */
  logPath: string
}

/**
 * 设置面板展示的自动更新状态，与 Zustand 的 updateStatus 一一对应。
 *
 * 'error' / 'not-available' 不在这里：它们是「一次检查」的瞬时结果，
 * 常驻状态保持 idle 即可，具体原因由 UpdateEvent.message 呈现。
 */
export type UpdateStatus = 'idle' | 'checking' | 'available' | 'downloaded'

/** 主进程广播的完整更新阶段：比 UpdateStatus 多两个瞬时结果 */
export type UpdatePhase = UpdateStatus | 'error' | 'not-available'

/** 主进程 → 渲染进程的更新事件 */
export interface UpdateEvent {
  phase: UpdatePhase
  /** 目标版本号；idle / checking 时可能为 null */
  version: string | null
  /** 给用户看的中文说明 */
  message: string
  /** 下载进度 0~100；非下载阶段为 null */
  progress: number | null
}

/** 手动检查更新的返回 */
export interface UpdateCheckResult {
  ok: boolean
  phase: UpdatePhase
  version: string | null
  message: string
}

/** 下载 / 重启安装等更新动作的统一返回 */
export interface UpdateActionResult {
  ok: boolean
  message: string
}

/**
 * 主动心跳触发原因（Sprint 8.3）。
 * 'idle_too_long'：闲置超过 2 小时且窗口失焦；
 * 'scheduled_time'：每天 9:00 / 22:00 的固定问候点；
 * 'weather_changed'：天气从非恶劣突变为雨/雷雨/雪。
 */
export type HeartbeatTriggerType = 'idle_too_long' | 'scheduled_time' | 'weather_changed'

/** 主进程 → 渲染进程的主动问候触发 */
export interface HeartbeatTrigger {
  type: HeartbeatTriggerType
  /** 中文说明，直接拼进 System Prompt 与日志 */
  detail: string
  /** 主进程触发时间（毫秒时间戳） */
  at: number
}

/**
 * 渲染进程 → 主进程：主动行为配置、抑制信号与用户交互时间。
 *
 * 只同步布尔值/配置/时间戳，不包含用户内容、标题或路径。
 */
export interface ProactivitySyncPayload {
  proactive: ProactiveConfig
  silentMode: boolean
  lastActiveInteractionTime: number
  lastProactiveGreetingAt: number
}

export interface ProactivityApi {
  sync: (payload: ProactivitySyncPayload) => Promise<boolean>
  request: (kind: ProactivityKind) => Promise<ProactivityDecision>
}

/** 桌面集成设置（持久化在渲染层 store，主进程负责实际应用） */
export interface DesktopSettings {
  closeToTray: boolean
  launchAtLogin: boolean
  quickInputShortcut: string
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  closeToTray: false,
  launchAtLogin: false,
  quickInputShortcut: 'Alt+Space',
}

export interface DesktopRuntimeState {
  settings: DesktopSettings
  platform: string
  supportsAutostart: boolean
  shortcutRegistered: boolean
  shortcutError: string | null
  trayAvailable: boolean
}

export interface DesktopApplyResult {
  ok: boolean
  settings: DesktopSettings
  shortcutRegistered: boolean
  shortcutError: string | null
  message: string | null
}

export interface DesktopApi {
  getState: () => Promise<DesktopRuntimeState>
  apply: (settings: DesktopSettings) => Promise<DesktopApplyResult>
  /** 全局快捷键打开快捷输入；返回取消订阅函数 */
  onQuickInputOpen: (callback: () => void) => Unsubscribe
  /** 托盘静默切换；返回取消订阅函数 */
  onSilentModeToggle: (callback: () => void) => Unsubscribe
}

/** 系统媒体播放状态（与 Windows SMTC 的 PlaybackStatus 对齐后的封闭枚举） */
export type MediaPlaybackStatus = 'playing' | 'paused' | 'stopped' | 'unknown'

/**
 * 当前系统媒体信息（Sprint 8.4）。
 *
 * supported=false 表示当前平台/系统不支持 SMTC（非 Windows 或系统过旧）；
 * available=false 表示支持但当前没有任何媒体会话。
 * 这两种情况渲染进程都必须安静隐藏媒体条，不能报错。
 */
export interface MediaInfo {
  available: boolean
  supported: boolean
  title: string
  artist: string
  album: string
  isPlaying: boolean
  playbackStatus: MediaPlaybackStatus
  /** 来源应用 AUMID（便于排查是哪款播放器） */
  sourceAppId: string
  /** 快照更新时间（毫秒） */
  updatedAt: number
}

/** 允许的媒体控制指令 */
export type MediaControlAction = 'play' | 'pause' | 'toggle' | 'next' | 'previous'

/** 媒体控制结果：失败也走正常返回，不抛异常 */
export interface MediaControlResult {
  ok: boolean
  message: string
}

/** 插件可监听的固定事件（Sprint 8.5） */
export type PluginEventName = 'onUserInput' | 'onAIResponse' | 'onActionTriggered'

/** 插件返回的受限动作请求；渲染进程会做二次白名单校验 */
export interface PluginActionRequest {
  type: string
  payload?: Record<string, unknown>
}

/** 单个插件对一次事件的处理结果 */
export interface PluginHookResult {
  /** 拦截：onUserInput 阻止发送 */
  block?: boolean
  /** 替换文本（onUserInput 替换用户输入） */
  text?: string
  /** 显示给用户的提示 */
  message?: string
  /** 追加动作，由渲染进程 actionRouter 执行 */
  action?: PluginActionRequest
}

export interface PluginDispatchResult {
  results: PluginHookResult[]
  errors: string[]
}

export interface PluginInfo {
  file: string
  name: string
  hooks: PluginEventName[]
  error: string | null
  /** 持久化启用状态；禁用插件不执行代码。 */
  enabled: boolean
  /** 最近一次加载尝试的毫秒时间戳；未加载过为 null。 */
  lastLoadedAt: number | null
  /** 当前登记的活跃定时器数量。 */
  timerCount: number
}

export interface PluginListResult {
  dir: string
  plugins: PluginInfo[]
}

export interface PluginToggleResult {
  ok: boolean
  error?: string
  list: PluginListResult
}

/** 插件 api.emit() 广播到渲染进程的事件 */
export interface PluginEmitPayload {
  event: string
  data: unknown
}

/** 手机端 WebSocket 发来的消息（严格封闭） */
export type LanClientMessage =
  | { type: 'chat'; text: string }
  | { type: 'media'; action: MediaControlAction }
  | { type: 'motion'; action: string }

/** 主进程 → 手机端的消息 */
export type LanServerMessage =
  | { type: 'ai_reply'; text: string; at: number }
  | { type: 'info'; message: string; at: number }
  | { type: 'error'; message: string }

/** 主进程 → 渲染进程的封装：保留手机消息与接收时间 */
export interface LanMessageEnvelope {
  message: LanClientMessage
  receivedAt: number
}

/** 局域网遥控服务器状态 */
export interface LanRemoteStatus {
  running: boolean
  port: number | null
  token: string | null
  /** 局域网 IPv4；找不到时 null */
  lanIp: string | null
  /** 手机扫码地址；无局域网 IP 时为 null */
  url: string | null
  /** 主进程生成的二维码 data URL */
  qrDataUrl: string | null
  /** 当前 WebSocket 连接数 */
  clients: number
  /** 给用户看的状态说明 */
  message: string
}

/**
 * AI 请求错误码（Batch A）。
 *
 * 'aborted' 是内部码：用户主动停止（打断/切换请求）时使用，
 * 渲染层据此保留半截文本并标记“已停止”，不生成错误卡片。
 */
export type AiErrorCode =
  | 'network'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'timeout'
  | 'parse'
  | 'unknown'
  | 'aborted'

/** 主进程返回给渲染层的分类错误；message 为固定中文文案，不含响应体/堆栈 */
export interface AiError {
  code: AiErrorCode
  message: string
  status?: number
}

/** 对话消息：只含角色与文本，协议常量由渲染层拼装后传给主进程 */
export interface AiChatMessage {
  role: string
  content: string
}

/** 主进程流式对话请求（不含 API Key） */
export interface AiChatPayload {
  requestId: string
  baseUrl: string
  model: string
  temperature: number
  messages: AiChatMessage[]
  /** 可选：无数据空闲超时（毫秒），1000–120000，缺省 30000 */
  timeoutMs?: number
}

export type AiChatResult = { ok: true } | { ok: false; error: AiError }

/** 主进程 → 渲染进程的流式片段：chunk 是模型原始 JSON 文本的 delta */
export interface AiStreamChunkPayload {
  requestId: string
  chunk: string
}

export interface AiKeyStatusResult {
  configured: boolean
}

export type AiKeyOperationResult = { ok: true } | { ok: false; error: AiError }

/**
 * AI 能力命名空间（window.electronAPI.ai）。
 *
 * 所有网络请求、鉴权、超时、SSE 解码都在主进程完成；
 * 渲染层只保留非敏感配置与“已配置/未配置”状态。
 */
export interface AiApi {
  chat: (payload: AiChatPayload) => Promise<AiChatResult>
  abort: (requestId: string) => Promise<boolean>
  /** 订阅流式片段；返回取消订阅函数。渲染层按 requestId 自行过滤 */
  onStreamChunk: (callback: (payload: AiStreamChunkPayload) => void) => Unsubscribe
  getKeyStatus: () => Promise<AiKeyStatusResult>
  setKey: (apiKey: string) => Promise<AiKeyOperationResult>
  clearKey: () => Promise<AiKeyOperationResult>
  /** 一次性导入旧版渲染层保存的 Key；主进程已有 Key 时不覆盖 */
  importLegacyKey: (apiKey: string) => Promise<AiKeyOperationResult>
}

/** 专注开始结果（Batch B） */
export type FocusStartResult =
  | { ok: true; startedAt: number; endsAt: number; minutes: number }
  | { ok: false; message: string }

/** 专注取消结果；cancelled=false 表示当前没有进行中的专注（幂等成功） */
export interface FocusCancelResult {
  ok: boolean
  cancelled: boolean
}

export interface FocusEndedPayload {
  startedAt: number
  endedAt: number
  minutes: number
}

export interface FocusApi {
  start: (minutes: number) => Promise<FocusStartResult>
  cancel: () => Promise<FocusCancelResult>
  onEnded: (callback: (payload: FocusEndedPayload) => void) => Unsubscribe
}

export interface ReminderTriggeredPayload {
  id: string
  title: string
  dueAt: number
}

export interface ReminderMissedItem {
  id: string
  title: string
  dueAt: number
}

export interface ReminderMissedPayload {
  items: ReminderMissedItem[]
}

/** 提醒事件与启动握手（window.electronAPI.reminders） */
export interface RemindersApi {
  onTriggered: (callback: (payload: ReminderTriggeredPayload) => void) => Unsubscribe
  onMissed: (callback: (payload: ReminderMissedPayload) => void) => Unsubscribe
  /** 渲染层在旧 localReminders 迁移结束后调用；10s 超时后主进程也会自动开始 */
  startupReady: () => Promise<boolean>
}

/**
 * 暴露到 window.electronAPI 的全部能力（白名单）。
 * preload 用 satisfies 校验实现、renderer 用它做类型提示，两边共用同一份定义。
 */
export interface ButlerApi {
  onSystemSleep: (callback: () => void) => Unsubscribe
  onSystemWake: (callback: () => void) => Unsubscribe

  /** AI 对话与 API Key 能力；所有请求在网络层由主进程发起 */
  ai: AiApi

  /** 专注计时（主进程一次性定时器 + 到点系统通知） */
  focus: FocusApi

  /** 提醒事件订阅与启动就绪（Batch C） */
  reminders: RemindersApi

  /** 读取 MQTT 配置；密码字段会以 '***' 占位返回 */
  getMqttConfig: () => Promise<MqttConfig>
  /** 写入配置并立即尝试连接；密码传 '***' 或留空表示「沿用已保存的密码」 */
  setMqttConfig: (config: MqttConfig) => Promise<MqttResult>
  /** 发布一条 MQTT 消息 */
  mqttPublish: (topic: string, payload: string) => Promise<MqttResult>
  /** 订阅连接状态变化 */
  onMqttStatus: (callback: (status: MqttStatus) => void) => Unsubscribe

  /** 读取 SMTP 配置；pass 会以 '***' 占位返回 */
  getSmtpConfig: () => Promise<SmtpConfig>
  /** 写入 SMTP 配置；pass 传 '***' 或留空表示沿用已保存的密码 */
  setSmtpConfig: (config: SmtpConfig) => Promise<MailResult>
  /** 用主进程已保存的 SMTP 配置发信（凭据不出主进程） */
  sendMail: (payload: MailSendPayload) => Promise<MailResult>

  dbOperation: (action: DbAction, data: DbPayload) => Promise<IpcResult>

  /** 本地数据库状态；设置页与启动降级提示使用 */
  dbStatus: () => Promise<DbStatus>

  /** 指定月份 YYYY-MM 的分类支出汇总（按金额降序） */
  getExpensesByCategory: (month: string) => Promise<CategoryExpenseTotal[]>

  /** 最近 N 天每日支出；没有支出的日期会补 0，date 为 MM-DD */
  getRecentExpensesTrend: (days: number) => Promise<DailyExpenseTotal[]>

  /**
   * 弹出系统文件对话框选择背景图片/视频。
   * 取消返回 null；选中后返回一个可长期使用的 app:// URL。
   */
  selectMedia: () => Promise<MediaSelection | null>

  /** 扫描「内置 + 用户导入」两个目录下的全部 model3.json */
  listModels: () => Promise<ModelEntry[]>

  /** 读取某个模型的真实动作/表情清单；路径非法或文件缺失返回 null */
  describeModel: (path: string) => Promise<ModelDescriptor | null>

  /**
   * 选择 .zip / .rar 模型包，主进程解压并强制净化后落到 userData/models。
   * 对话框取消返回 { ok: true, canceled: true }。
   */
  importModel: () => Promise<ModelImportResult>

  /**
   * 抓取指定城市当前天气。
   * 主进程使用原生 fetch + AbortController，8 秒超时；失败返回 success=false 的默认晴天。
   */
  fetchWeather: (city: string) => Promise<WeatherResult>

  /** 读取离线语音运行时目录（模型放哪、SDK 状态放哪） */
  getVoiceRuntimePaths: () => Promise<VoiceRuntimePaths>

  /** 体检 <voiceModelsDir>/<modelId>，判断能否被 Sherpa-ONNX 加载 */
  inspectVoiceModel: (modelId: string) => Promise<VoiceModelInspection>

  /** 在系统文件管理器里打开 voiceModelsDir，方便用户把模型拖进去 */
  openVoiceModelDir: () => Promise<boolean>

  /**
   * 只读健康检查：主进程聚合 17 项能力状态（含新增 ai）。
   * 上下文缺失或非法时，仅渲染层相关的 live2d/3d/语音/RAG/AI 能力降级，绝不上报密钥。
   */
  getHealthCapabilities: (
    context?: HealthRendererContext,
  ) => Promise<HealthCapabilitiesResult>

  /** 打开健康中心白名单目录（cubismCore / live2dModels / logs / exports） */
  openHealthDir: (target: HealthOpenDirTarget) => Promise<boolean>

  /**
   * 用系统默认浏览器打开一个 https 链接。
   * 主进程只放行模型托管站（huggingface.co / github.com 等）与 Live2D 官方
   * SDK 下载页（www.live2d.com），其它域名一律拒绝。
   */
  openExternal: (url: string) => Promise<boolean>

  /** 上报渲染进程异常；主进程写入 userData/logs/renderer.log */
  reportRendererError: (payload: RendererLogPayload) => Promise<boolean>

  /** 生成脱敏诊断 ZIP 到 userData/exports，并返回 ZIP 路径 */
  exportDiagnostics: (request: DiagnosticExportRequest) => Promise<LogExportResult>

  /** 读取版本与运行时信息（关于面板） */
  getAppInfo: () => Promise<AppInfo>

  /** 重启应用；用于「恢复默认设置」后让所有主进程配置重新读取 */
  relaunchApp: () => Promise<boolean>

  /** 手动检查更新；开发模式（未打包）返回 ok=false 的说明，不会抛异常 */
  checkForUpdates: () => Promise<UpdateCheckResult>

  /** 下载发现的更新；restartWhenDone=true 时下载完成后立即重启安装 */
  downloadUpdate: (restartWhenDone?: boolean) => Promise<UpdateActionResult>

  /** 重启并安装已经下载好的更新 */
  quitAndInstallUpdate: () => Promise<boolean>

  /** 读取当前更新快照（面板打开时补一次状态） */
  getUpdateSnapshot: () => Promise<UpdateEvent>

  /** 订阅更新状态推送；返回取消函数供 useEffect 清理 */
  onUpdateStatus: (callback: (event: UpdateEvent) => void) => Unsubscribe

  /** 读取本地 RAG 记忆索引 JSON；文件不存在或损坏时返回 null */
  loadMemoryIndex: () => Promise<string | null>

  /** 覆盖写入本地 RAG 记忆索引；超过体积上限会被主进程拒绝 */
  saveMemoryIndex: (json: string) => Promise<boolean>

  /** 把一次成功/失败的天气结果报告给主进程（用于天气突变心跳） */
  reportWeather: (result: WeatherResult) => Promise<boolean>

  /** 主动行为配置/信号同步与放行请求（ProactivityGovernor） */
  proactivity: ProactivityApi

  /** 桌面集成：托盘、关闭到托盘、开机自启、快捷输入快捷键 */
  desktop: DesktopApi

  /** 订阅主进程主动心跳；返回取消函数供 useEffect 清理 */
  onHeartbeat: (callback: (trigger: HeartbeatTrigger) => void) => Unsubscribe

  /** 读取当前系统媒体快照；无媒体/不支持时返回 available=false 的安全结构 */
  getMediaInfo: () => Promise<MediaInfo>

  /** 订阅系统媒体变化（切歌、播放/暂停、会话消失） */
  onMediaChanged: (callback: (media: MediaInfo) => void) => Unsubscribe

  /** 控制系统媒体；非 Windows/无会话时返回 ok=false 的中文说明 */
  controlMedia: (action: MediaControlAction) => Promise<MediaControlResult>

  /** 把用户输入 / AI 回复 / 动作事件派发给本地插件 */
  dispatchPluginEvent: (event: PluginEventName, data: unknown) => Promise<PluginDispatchResult>

  /** 列出 userData/plugins 下已加载的插件 */
  listPlugins: () => Promise<PluginListResult>

  /** 重新扫描插件目录 */
  reloadPlugins: () => Promise<PluginListResult>

  /** 切换单个插件启用状态；参数非法或写入失败时 ok=false。 */
  setPluginEnabled: (file: string, enabled: boolean) => Promise<PluginToggleResult>

  /** 在资源管理器中打开插件目录 */
  openPluginDir: () => Promise<boolean>

  /** 订阅插件 api.emit() 的自定义事件 */
  onPluginEvent: (callback: (payload: PluginEmitPayload) => void) => Unsubscribe

  /** 读取局域网遥控状态 */
  getLanStatus: () => Promise<LanRemoteStatus>

  /** 启动局域网遥控（自动避开端口冲突） */
  startLanRemote: () => Promise<LanRemoteStatus>

  /** 关闭局域网遥控并释放端口 */
  stopLanRemote: () => Promise<LanRemoteStatus>

  /** 向所有手机端广播消息；服务器未运行时返回 false */
  broadcastLan: (message: LanServerMessage) => Promise<boolean>

  /** 订阅手机端发来的聊天/动作消息 */
  onLanMessage: (callback: (envelope: LanMessageEnvelope) => void) => Unsubscribe

  /** 订阅局域网服务器状态变化（客户端数变化等） */
  onLanStatus: (callback: (status: LanRemoteStatus) => void) => Unsubscribe

  /** 读取中继配置视图；Token 永不出现在结果中 */
  getRelayConfig: () => Promise<RelayConfigView>
  /** 保存中继配置；空 Token 表示沿用，clearDeviceToken 表示清除 */
  setRelayConfig: (update: RelayConfigUpdate) => Promise<RelayConfigSaveResult>
  /** 读取中继连接状态快照 */
  getRelayStatus: () => Promise<RelayStatus>
  /** 使用已保存配置连接中继；应用正在退出时 ok=false */
  connectRelay: () => Promise<RelayConnectResult>
  /** 手动断开中继 */
  disconnectRelay: () => Promise<RelayStatus>
  /** 中继来源的聊天回复/本地命令回执，按 routing 单播回手机 */
  sendRelayMessage: (
    request: RelaySendMessageRequest,
  ) => Promise<RelaySendMessageResult>
  /** 订阅中继连接状态变化 */
  onRelayStatus: (callback: (status: RelayStatus) => void) => Unsubscribe
  /** 订阅中继入站事件 */
  onRelayMessage: (
    callback: (event: RelayInboundEvent) => void,
  ) => Unsubscribe
  /** 订阅手机同步写入后追加的 PC 本地系统回执 */
  onSyncPcReceipt: (
    callback: (notice: SyncPcReceiptNotice) => void,
  ) => Unsubscribe
}
