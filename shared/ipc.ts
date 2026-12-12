/**
 * 主进程 / 预加载 / 渲染进程三方共享的 IPC 契约。
 *
 * 硬性约束：本文件只允许出现「类型」与「常量字面量」，
 * 禁止引入任何 Node / Electron 模块 —— 它会被打进 preload 与 renderer 两边的产物。
 */

/** invoke 型通道名，集中管理避免主进程与 preload 各写一份字符串导致对不上 */
export const IPC_CHANNELS = {
  mqttPublish: 'mqtt:publish',
  mqttGetConfig: 'mqtt:get-config',
  mqttSetConfig: 'mqtt:set-config',
  smtpGetConfig: 'smtp:get-config',
  smtpSetConfig: 'smtp:set-config',
  mailSend: 'mail:send',
  dbOperation: 'db:operation',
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
} as const

/** 主进程 → 渲染进程的单向事件名 */
export const SYSTEM_CHANNELS = {
  sleep: 'system-sleep',
  wake: 'system-wake',
} as const

/** MQTT 连接状态推送通道 */
export const MQTT_STATUS_CHANNEL = 'mqtt:status'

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
export type DbAction = 'add_expense' | 'get_today_expenses' | 'add_task' | 'get_today_tasks'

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

/**
 * 暴露到 window.electronAPI 的全部能力（白名单）。
 * preload 用 satisfies 校验实现、renderer 用它做类型提示，两边共用同一份定义。
 */
export interface ButlerApi {
  onSystemSleep: (callback: () => void) => Unsubscribe
  onSystemWake: (callback: () => void) => Unsubscribe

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
   * 用系统默认浏览器打开一个 https 链接。
   * 主进程只放行模型托管站（huggingface.co / github.com 等），其它域名一律拒绝。
   */
  openExternal: (url: string) => Promise<boolean>
}
