import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { PersistOptions } from 'zustand/middleware'
import { DEFAULT_VOICE_LANGUAGE, DEFAULT_VOICE_MODEL_ID } from '../core/voiceModel'
import { isSttEngineKind, type SttEngineKind } from '../core/voice.types'
import {
  DEFAULT_DESKTOP_SETTINGS,
  WEATHER_CONDITIONS,
  type DesktopSettings,
  type MediaInfo,
  type UpdateStatus,
  type WeatherCondition,
} from '../../shared/ipc'
import {
  createDefaultProactiveConfig,
  sanitizeProactiveConfig,
  type ProactiveConfig,
} from '../../shared/proactivity'
import { clampMoney, formatMoney, roundMoney } from '../core/money'
import {
  buildDefaultEmptyReplyFallback,
  normalizeEmptyReplyFallback,
} from '../core/characterFallback'
import { stashLegacyAiKey } from '../core/aiKeyMigration'
import {
  isLocalCommandSource,
  type LocalCommandSource,
} from '../core/localCommandRouter'

/**
 * 全局状态中枢（Sprint 2.1）
 *
 * 设计要点：
 * 1. 只有「配置」进持久化，方法不进 —— 靠 partialize 切出来，避免 localStorage 里
 *    留下一堆函数序列化后的 null。
 * 2. 从磁盘读回来的数据一律视为不可信（用户可能手改 localStorage、也可能是旧版本
 *    遗留结构），因此 merge 里逐字段做类型校验，坏字段回落到默认值而不是让界面白屏。
 * 3. 更新方法只做浅合并：调用方传什么改什么，不覆盖整块配置。
 */

/** AI 服务配置：兼容任意 OpenAI 标准接口（DeepSeek / Kimi / 本地 Ollama 等） */
export interface AiConfig {
  baseUrl: string
  model: string
  prompt: string
  temperature: number
}

/** API Key 是否已在主进程安全存储中配置；运行态，不持久化 */
export type AiKeyStatus = 'configured' | 'missing'

/**
 * Live2D 配置。
 * 注意：字段名 `model` 在顶层指的是 Live2D 配置块，而 `ai.model` 指的是模型名，
 * 两者同名但层级不同，这是需求指定的结构，不要擅自改名。
 */
/** 一次互动配置：触发动作 + 随机台词池 */
export interface InteractionConfig {
  motion: string
  dialogues: string[]
}

/** 音乐律动配置（Sprint 8.4）：系统媒体播放时让模型轻微摇摆 */
export interface RhythmConfig {
  enabled: boolean
  /** 节拍速度，默认 100 BPM；UI 夹取 60~180 */
  bpm: number
  /** 用麦克风环境音调制摇摆幅度（额外占用麦克风，可被语音识别抢占） */
  useMicrophone: boolean
}

/** 摄像头手势 → Live2D 动作映射（Sprint 8.4） */
export interface GestureConfig {
  enabled: boolean
  /**
   * 手势键 → 动作组名。
   *
   * 键不再限制为 HandGestureKind：设置面板支持用户自由添加 / 删除映射项
   * （例如 Thumbs_Down → Sad）。运行时仍然只处理摄像头真实识别出的手势，
   * 未知键不会触发，但会被完整持久化，方便后续模型/识别器扩展。
   * 空字符串表示该手势不触发动作。
   */
  motionMap: Record<string, string>
}

/** 渲染引擎：Live2D 或 Three.js（VRM / glTF） */
export type RenderMode = 'live2d' | '3d'

export interface Live2DConfig {
  /** 模型入口清单的相对路径，例如 '/models/Blue cat/Blue cat.model3.json' */
  path: string
  /** AI 输出的动作名 → 模型实际 motion 名 的映射 */
  motionMap: Record<string, string>
  /** AI 输出的表情名 → 模型实际 exp3 表情名 的映射（Sprint 5.1） */
  expressionMap: Record<string, string>
  /** 点触/滑动手势总开关；关闭后 Live2DCanvas 直接忽略指针事件 */
  enableInteraction: boolean
  /** 部位/手势 ID → 动作 + 台词 */
  interactionMap: Record<string, InteractionConfig>
  /** 音乐律动 */
  rhythm: RhythmConfig
  /** 摄像头手势映射 */
  gestures: GestureConfig
  /**
   * 摄像头视线追踪（Sprint 15）。
   * 默认关闭：只有用户显式打开时才申请摄像头权限。
   * 打开后优先级最高，会独占模型视线并强制暂停鼠标跟随。
   */
  cameraTrack: boolean
  /**
   * 鼠标视线跟随。
   * 默认开启；与 cameraTrack 独立控制。cameraTrack=true 时该开关在 UI 上禁用，
   * 实际是否绑定 mousemove 由 Live2DCanvas 按「摄像头 > 鼠标 > 静止」的优先级决定。
   */
  mouseTrack: boolean
  /**
   * 当前渲染引擎。
   * 2D 与 3D 画布互斥：App 只挂载其中一个，避免两套渲染循环同时吃 GPU。
   */
  renderMode: RenderMode
  /**
   * 3D 模型地址。
   * - 内置模型：'/models3d/avatar.vrm'
   * - 用户本地文件：app://local/media/<编码路径>
   * - 也接受 http(s) 直链（需目标服务器允许跨域）
   */
  model3DPath: string
  /**
   * 3D 动作 FBX 地址。
   * Idle 使用程序化呼吸动作；这里的 FBX 用于 Happy / TapHead 等一次性动作。
   */
  model3DAnimPath: string
}

/** 背景媒体的来源类型 */
export type BackgroundType = 'image' | 'video' | 'none'

/** 粒子种类 */
export type ParticleType = 'none' | 'sakura' | 'star' | 'rain' | 'snow'

/** 粒子所在图层：background = Live2D 之后，foreground = Live2D 之前 */
export type ParticleLayer = 'background' | 'foreground'

/** 粒子配置（Sprint 12） */
export interface ParticleConfig {
  type: ParticleType
  /** 粒子上限，默认 40；UI 与渲染层都会夹到 0~200 */
  count: number
  /** 速度倍率，默认 1.0 */
  speed: number
  layer: ParticleLayer
  /**
   * 用户是否手动锁定过粒子类型。
   * true 时天气变化只弹建议，不直接覆盖；用户手动改 type 会置 true。
   */
  isManualOverride: boolean
}

/** 天气变化时暂存的粒子切换建议（不持久化） */
export interface WeatherSuggestion {
  type: ParticleType
  message: string
}

/**
 * 环境感知配置（Sprint 10）。
 * currentWeather / temp / description 是「最近一次抓取结果」，
 * 与 city / autoWeather 一起持久化，重启后先显示上次的天气，再等新一轮刷新。
 */
export interface EnvironmentConfig {
  city: string
  autoWeather: boolean
  currentWeather: WeatherCondition
  /** 摄氏度，整数 */
  temp: number
  /** 中文短描述（晴 / 多云 / 小雨 …） */
  description: string
  /** true = 主进程抓取失败，当前展示的是兜底晴天 */
  isFallback: boolean
  /** 最近一次成功/兜底更新时间；0 表示从未抓取过 */
  updatedAt: number
}

/** 界面布局配置 */
export interface LayoutConfig {
  /** 左侧 Live2D 区域占比，0 < ratio < 1 */
  ratio: number
  /** 主题色，用于高亮、按钮、光晕 */
  themeColor: string
  /**
   * 背景资源地址。
   * - 网络图片/视频：直接是 https://…
   * - 本地文件：是主进程返回的 app://local/media/<编码路径>
   * 两种都是短字符串，不会撑爆 localStorage（base64 才会）。
   */
  backgroundImage: string
  backgroundType: BackgroundType
  particle: ParticleConfig
}

/**
 * 实时语音状态机（Sprint 11）。
 * idle：未开启连续对话；listening：麦克风开启、等待用户；
 * thinking：已结束收音、等待 AI 首字；speaking：TTS 正在播报，可被打断。
 */
export type VoiceState = 'idle' | 'listening' | 'thinking' | 'speaking'

/** 语音会话状态：不持久化，刷新页面后回到 idle */
export interface VoiceConfig {
  enabled: boolean
  state: VoiceState
  /** 识别中的临时文字，仅用于 UI 展示 */
  interim: string
  /** 麦克风权限等致命错误 */
  error: string | null
}

/**
 * 离线语音模型配置（Sprint 13）。
 *
 * 单独一块并且落盘：模型是用户自己下载的，选哪个、说什么语言不该每次重启都重选。
 * 目录本身由主进程决定（<userData>/models/sherpa），这里只存「子目录名」，
 * 这样换机器/换用户目录时不需要改配置。
 */
export interface VoiceModelConfig {
  /** 识别引擎：offline = 本地 Sherpa-ONNX；online = Web Speech（需联网） */
  sttEngine: SttEngineKind
  /** <voiceModelsDir> 下的目录名，同时是 SDK 里的模型 id（仅离线引擎使用） */
  modelId: string
  /** 识别语言（BCP-47）；空串表示让模型自己判断 */
  language: string
  /** 静音多久算一句话结束（ms） */
  silenceMs: number
  /** 用户开口是否立即打断 TTS 播报 */
  bargeIn: boolean
}

/** 预算配置（Sprint 财务中心）：monthlyTotal = 0 表示不限制 */
export interface BudgetConfig {
  monthlyTotal: number
  /** 分类名 → 月预算；0 表示该分类不限制 */
  categoryLimits: Record<string, number>
}

/** 攒钱目标；savedAmount 由 store 保证不超过 targetAmount */
export interface SavingGoal {
  id: string
  title: string
  targetAmount: number
  savedAmount: number
  deadline?: string
}

export interface NewSavingGoal {
  title: string
  targetAmount: number
  savedAmount?: number
  deadline?: string
}

export interface SavingDepositResult {
  ok: boolean
  goal: SavingGoal | null
  /** 实际存入金额（可能小于请求值：已接近目标时自动截断） */
  deposited: number
  completed: boolean
  message: string
}

/**
 * 角色档案（Sprint 8.5）。
 * 切换角色时把这三个字段（模型 / 人设 / 音色）一次性应用到当前运行时。
 */
export interface CharacterProfile {
  name: string
  modelPath: string
  avatar: string
  systemPrompt: string
  voiceId: string
  /** 空回复且无有效动作时的兜底句；留空/缺失时按角色名自动生成 */
  emptyReplyFallback?: string
}

/** 旧版本地提醒（Batch C 起仅供一次性迁移到 DB reminders，legacy） */
export interface LocalReminder {
  id: string
  title: string
  dueAt: number
  createdAt: number
  source?: LocalCommandSource
}

export interface AppState {
  ai: AiConfig
  /** 由主进程 ai:get-key-status 同步的 Key 状态；不持久化 */
  aiKeyStatus: AiKeyStatus
  model: Live2DConfig
  layout: LayoutConfig
  environment: EnvironmentConfig
  voice: VoiceConfig
  voiceModel: VoiceModelConfig
  /** 主动行为配置（Batch F：开关、勿扰、每日上限、忽略降频） */
  proactive: ProactiveConfig
  /** 桌面集成设置（Batch F：托盘/自启/快捷输入快捷键） */
  desktop: DesktopSettings
  /** 总预算 / 分类预算 */
  budgets: BudgetConfig
  /** 攒钱目标列表 */
  savingGoals: SavingGoal[]
  /** @deprecated Batch C：旧提醒迁移队列，不再写入新提醒 */
  localReminders: LocalReminder[]
  /** 静默模式：运行时状态，不持久化 */
  silentMode: boolean
  /** 角色档案表；key 是稳定 id，切换时只改 currentCharacterId */
  characters: Record<string, CharacterProfile>
  currentCharacterId: string
  /** 用户最近一次真实交互的时间（毫秒）；只由用户操作更新。 */
  lastActiveInteractionTime: number
  /**
   * 上次主动问候的时间（毫秒）。
   * 与 lastActiveInteractionTime 分离：主动问候只更新本字段，
   * 避免把“主动问候”误判成“用户刚刚交互”。
   */
  lastProactiveGreetingAt: number
  /**
   * 前端最近错误日志缓存（Sprint 8.1）。
   *
   * 只放内存、不落盘：完整日志已经由主进程写进 userData/logs/renderer.log，
   * 这份缓存的价值是「即使 IPC/主进程日志暂时不可用，设置面板也能看到最近一次崩溃」，
   * 以及「导出诊断包」时把界面侧上下文一并带上。
   */
  logs: string[]
  /** 自动更新状态；由主进程 update:status 推送驱动，不持久化 */
  updateStatus: UpdateStatus
  /** 已发现 / 已下载的新版本号；无更新时为 null */
  updateVersion: string | null
  /** 当前 Windows 系统媒体（Sprint 8.4）；瞬态，不落盘 */
  currentMedia: MediaInfo
  /** 天气建议 Toast；瞬态，不落盘 */
  weatherSuggestion: WeatherSuggestion | null
  /** 财务图表面板开关；瞬态 */
  expensePanelOpen: boolean
  /** 财务图表刷新令牌：AI 触发时自增，面板已打开也会重新拉数 */
  expensePanelRefreshKey: number
  /** 今日面板数据刷新令牌；不持久化 */
  todayRefreshKey: number
  updateAi: (payload: Partial<AppState['ai']>) => void
  setAiKeyStatus: (status: AiKeyStatus) => void
  setSilentMode: (silent: boolean) => void
  /**
   * @deprecated Batch C：localReminders 只作为旧 v4 数据迁移队列；
   * 仅允许迁移完成后按 id 清理，业务代码不再向它写入新提醒。
   */
  removeLocalReminders: (ids: readonly string[]) => void
  updateModel: (payload: Partial<AppState['model']>) => void
  updateLayout: (payload: Partial<AppState['layout']>) => void
  updateEnvironment: (payload: Partial<AppState['environment']>) => void
  updateVoice: (payload: Partial<AppState['voice']>) => void
  updateVoiceModel: (payload: Partial<AppState['voiceModel']>) => void
  /**
   * 恢复默认设置。
   *
   * 只重置状态，不负责清空 localStorage / 重启应用 —— 这两步属于 UI 编排
   * （设置面板的「恢复默认设置」按钮），store 不应该知道 Electron 的存在。
   */
  reset: () => void
  setWeatherSuggestion: (suggestion: WeatherSuggestion | null) => void
  setExpensePanelOpen: (open: boolean) => void
  /** 打开面板并强制刷新（AI show_expenses 用） */
  openExpensePanel: () => void
  /** 追加一条前端日志（自动截断长度与总条数） */
  appendLog: (line: string) => void
  /** 清空前端日志缓存（不影响主进程已落盘的文件） */
  clearLogs: () => void
  /** 更新自动更新状态；version 省略时保留上一次的版本号 */
  setUpdateStatus: (status: UpdateStatus, version?: string | null) => void
  setCurrentMedia: (media: MediaInfo) => void
  updateProactive: (payload: Partial<AppState['proactive']>) => void
  updateDesktop: (payload: Partial<DesktopSettings>) => void
  /** 记录一次用户真实交互；不传时间戳时用当前时间 */
  markActiveInteraction: (at?: number) => void
  /** 记录一次主动问候（仅更新 lastProactiveGreetingAt） */
  markProactiveGreeting: (at?: number) => void
  /** 通知今日面板在数据变化后重新拉取 */
  bumpTodayRefresh: () => void
  /** 更新预算；金额统一取两位小数并禁止负数 */
  updateBudgets: (payload: Partial<BudgetConfig>) => void
  /** 清空全部预算（UI 负责二次确认） */
  clearBudgets: () => void
  /** 新增攒钱目标；非法输入返回 null */
  addSavingGoal: (input: NewSavingGoal) => SavingGoal | null
  /** 存入目标；金额非法返回 ok=false，溢出时自动截断到目标 */
  depositToGoal: (id: string, amount: number) => SavingDepositResult
  /** 删除攒钱目标（UI 负责二次确认） */
  deleteSavingGoal: (id: string) => void
  /** 新增角色（不自动切换；由调用方再 switchCharacter） */
  addCharacter: (id: string, profile: CharacterProfile) => void
  /** 编辑角色；若编辑的是当前角色，同步 ai.prompt / model.path */
  updateCharacter: (id: string, patch: Partial<CharacterProfile>) => void
  /** 删除角色；至少保留一个，删当前角色时自动切到第一个 */
  deleteCharacter: (id: string) => void
  /** 切换角色：应用模型、人设；TTS 音色由 App 监听 currentCharacterId 应用 */
  switchCharacter: (id: string) => void
}

/** 需要落盘的部分：泛型显式声明，避免 persist 的 U 推断跑偏 */
export type PersistedAppState = Pick<
  AppState,
  | 'ai'
  | 'model'
  | 'layout'
  | 'environment'
  | 'voiceModel'
  | 'proactive'
  | 'desktop'
  | 'lastActiveInteractionTime'
  | 'lastProactiveGreetingAt'
  | 'budgets'
  | 'savingGoals'
  | 'localReminders'
  | 'characters'
  | 'currentCharacterId'
>

export const PERSIST_KEY = 'ai-butler-storage'

/**
 * 存储结构版本号：
 * v2 起 layout.particle 取代旧的 layout.particleEffect；
 * v3 起 ai.apiKey 移出 store（旧 Key 暂存后导入主进程 secureStore），角色补兜底句；
 * v4 起新增持久化 localReminders（Batch B 本地提醒）；Batch C 起它只是
 * 一次性迁移到 DB reminders 的 legacy 队列，不再接收新提醒。
 * Batch F 新增 proactive 子字段、desktop 块与 lastProactiveGreetingAt，但不升版本号：
 * 继续用 v4 的 merge 兼容旧存档（按缺失新字段识别升级并迁移交互时间）。
 */
const PERSIST_VERSION = 4

export const MAX_LOCAL_REMINDERS = 200
const MAX_LOCAL_REMINDER_TITLE_LENGTH = 120

/** 前端日志缓存上限：够覆盖一次崩溃前后的关键信息即可 */
const MAX_CACHED_LOGS = 200
/** 单条日志长度上限：一条 React 组件栈可能上千字符，不能让内存被日志吃掉 */
const MAX_CACHED_LOG_LENGTH = 4_000

/**
 * 默认人设。
 * 注意：这里只写「性格与说话方式」，不含 JSON 输出协议 —— 协议由 Sprint 4.1 的
 * aiService 在拼 system message 时追加，这样用户可以在设置面板随意改人设而不破坏协议。
 */
const DEFAULT_PROMPT =
  '你是主人的 AI 管家，说话简洁、温和、可靠，称呼对方为"主人"。回答控制在三句话以内，除非主人要求详细展开。'

const DEFAULT_AI: AiConfig = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  prompt: DEFAULT_PROMPT,
  temperature: 0.7,
}

const DEFAULT_MOTION_MAP: Record<string, string> = {
  Happy: 'happy_01',
  Sad: 'sad_01',
}

/**
 * 表情映射（Sprint 5.1）。
 * 右边这套名字必须与模型目录里的 *.exp3.json 文件名（去掉扩展名）一致，
 * 因为 Sprint 5.1 注入时就是用文件名当表情名注册的。
 */
const DEFAULT_EXPRESSION_MAP: Record<string, string> = {
  smile: '脸红',
  happy: '星星眼',
  sad: '哭哭',
  angry: '生气',
  surprised: '星星眼',
  shy: '脸红',
}

/** 默认互动项：Head/Body + 两个固定滑动手势；动作与台词留空，由用户配置 */
const DEFAULT_INTERACTION_MAP: Record<string, InteractionConfig> = {
  Head: { motion: '', dialogues: [] },
  Body: { motion: '', dialogues: [] },
  SwipeLeft: { motion: '', dialogues: [] },
  SwipeRight: { motion: '', dialogues: [] },
}

const DEFAULT_RHYTHM: RhythmConfig = {
  enabled: true,
  bpm: 100,
  useMicrophone: false,
}

const DEFAULT_GESTURES: GestureConfig = {
  enabled: true,
  motionMap: {
    victory: 'Happy',
    thumbs_up: 'Confident',
    open_palm: 'Surprised',
  },
}

const DEFAULT_MODEL: Live2DConfig = {
  path: '',
  motionMap: { ...DEFAULT_MOTION_MAP },
  expressionMap: { ...DEFAULT_EXPRESSION_MAP },
  enableInteraction: true,
  interactionMap: { ...DEFAULT_INTERACTION_MAP },
  rhythm: { ...DEFAULT_RHYTHM },
  gestures: { ...DEFAULT_GESTURES, motionMap: { ...DEFAULT_GESTURES.motionMap } },
  // 隐私优先：默认不碰摄像头，等用户明确打开开关
  cameraTrack: false,
  mouseTrack: true,
  renderMode: 'live2d',
  // 随安装包内置的测试模型；文件不存在时 ThreeCanvas 会显示红色错误提示而不是白屏
  model3DPath: '/models3d/avatar.vrm',
  model3DAnimPath: '/models3d/anims/left-block.fbx',
}

export const DEFAULT_CHARACTER_ID = 'default'

const DEFAULT_CHARACTER: CharacterProfile = {
  name: 'AI 管家',
  modelPath: DEFAULT_MODEL.path,
  avatar: '',
  systemPrompt: DEFAULT_PROMPT,
  voiceId: '',
  emptyReplyFallback: buildDefaultEmptyReplyFallback('AI 管家'),
}

const DEFAULT_PARTICLE: ParticleConfig = {
  type: 'none',
  count: 40,
  speed: 1,
  layer: 'background',
  isManualOverride: false,
}

const DEFAULT_LAYOUT: LayoutConfig = {
  ratio: 0.5,
  themeColor: '#4f46e5',
  backgroundImage: '',
  backgroundType: 'image',
  particle: { ...DEFAULT_PARTICLE },
}

const DEFAULT_ENVIRONMENT: EnvironmentConfig = {
  city: 'Beijing',
  autoWeather: true,
  currentWeather: 'Clear',
  temp: 25,
  description: '晴',
  isFallback: false,
  updatedAt: 0,
}

/** 语音状态不落盘：它描述的是「此刻的麦克风/TTS」，重启后必须回到 idle */
const DEFAULT_VOICE: VoiceConfig = {
  enabled: false,
  state: 'idle',
  interim: '',
  error: null,
}

/**
 * 默认离线语音模型：Whisper small（多语言）。
 * 值与 src/core/voiceModel.ts 的常量同源 —— 那边是运行时注册模型时用的默认值，
 * 这里只负责 UI 展示与持久化，避免两处各写一个字面量。
 */
const DEFAULT_VOICE_MODEL: VoiceModelConfig = {
  // 默认离线：这套引擎不依赖网络，也是当前唯一能在本机构建里稳定出声的
  sttEngine: 'offline',
  modelId: DEFAULT_VOICE_MODEL_ID,
  language: DEFAULT_VOICE_LANGUAGE,
  silenceMs: 700,
  bargeIn: true,
}

const DEFAULT_BUDGETS: BudgetConfig = {
  monthlyTotal: 0,
  categoryLimits: {},
}

/** 系统媒体的安全默认值：非 Windows / 无会话时 UI 直接隐藏媒体条 */
export const EMPTY_MEDIA_INFO: MediaInfo = {
  available: false,
  supported: false,
  title: '',
  artist: '',
  album: '',
  isPlaying: false,
  playbackStatus: 'unknown',
  sourceAppId: '',
  updatedAt: 0,
}

/**
 * 深拷贝默认模型配置。
 *
 * DEFAULT_MODEL 里有 4 个可变对象（动作 / 表情 / 互动 / 手势映射），
 * 如果直接展开，初始化出来的 store 会和模块级常量共享引用 ——
 * 用户改一次默认映射，下次 reset 就会拿到被污染的值。
 */
function createDefaultModelConfig(): Live2DConfig {
  return {
    ...DEFAULT_MODEL,
    motionMap: { ...DEFAULT_MODEL.motionMap },
    expressionMap: { ...DEFAULT_MODEL.expressionMap },
    interactionMap: cloneDefaultInteractionMap(),
    rhythm: { ...DEFAULT_MODEL.rhythm },
    gestures: {
      ...DEFAULT_MODEL.gestures,
      motionMap: { ...DEFAULT_MODEL.gestures.motionMap },
    },
  }
}

/** 每次调用都返回一份全新的默认配置，供初始化与 reset 共用 */
function createInitialPersistedState(): PersistedAppState {
  return {
    ai: { ...DEFAULT_AI },
    model: createDefaultModelConfig(),
    layout: { ...DEFAULT_LAYOUT, particle: { ...DEFAULT_PARTICLE } },
    environment: { ...DEFAULT_ENVIRONMENT },
    voiceModel: { ...DEFAULT_VOICE_MODEL },
    proactive: createDefaultProactiveConfig(),
    desktop: { ...DEFAULT_DESKTOP_SETTINGS },
    lastActiveInteractionTime: 0,
    lastProactiveGreetingAt: 0,
    budgets: { monthlyTotal: DEFAULT_BUDGETS.monthlyTotal, categoryLimits: {} },
    savingGoals: [],
    localReminders: [],
    characters: { [DEFAULT_CHARACTER_ID]: { ...DEFAULT_CHARACTER } },
    currentCharacterId: DEFAULT_CHARACTER_ID,
  }
}

const INITIAL_STATE: PersistedAppState = createInitialPersistedState()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function pickFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 比例必须落在 (0, 1) 开区间，否则左右分栏会塌成 0 或整屏 */
function pickRatio(value: unknown, fallback: number): number {
  const ratio = pickFiniteNumber(value, fallback)
  return ratio > 0 && ratio < 1 ? ratio : fallback
}

function mergeAi(persisted: unknown): AiConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_AI }
  }
  return {
    baseUrl: pickString(persisted['baseUrl'], DEFAULT_AI.baseUrl),
    model: pickString(persisted['model'], DEFAULT_AI.model),
    prompt: pickString(persisted['prompt'], DEFAULT_AI.prompt),
    temperature: pickFiniteNumber(persisted['temperature'], DEFAULT_AI.temperature),
  }
}

function mergeMotionMap(persisted: unknown): Record<string, string> {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_MOTION_MAP }
  }

  const motionMap: Record<string, string> = {}
  for (const [key, value] of Object.entries(persisted)) {
    if (typeof value === 'string') {
      motionMap[key] = value
    }
  }

  // 空对象说明存储被清空或格式异常，回落到默认映射而不是留一个没有任何动作的表
  return Object.keys(motionMap).length > 0 ? motionMap : { ...DEFAULT_MOTION_MAP }
}

/** 与 mergeMotionMap 同样的策略：逐项校验，空表回落默认 */
function mergeExpressionMap(persisted: unknown): Record<string, string> {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_EXPRESSION_MAP }
  }

  const expressionMap: Record<string, string> = {}
  for (const [key, value] of Object.entries(persisted)) {
    if (typeof value === 'string') {
      expressionMap[key] = value
    }
  }

  return Object.keys(expressionMap).length > 0 ? expressionMap : { ...DEFAULT_EXPRESSION_MAP }
}

function cloneDefaultInteractionMap(): Record<string, InteractionConfig> {
  const result: Record<string, InteractionConfig> = {}
  for (const [key, value] of Object.entries(DEFAULT_INTERACTION_MAP)) {
    result[key] = { motion: value.motion, dialogues: [...value.dialogues] }
  }
  return result
}

/**
 * 互动映射：保留模型真实部位对应的自定义键。
 *
 * 旧版本会「缺失的默认键补空配置」，但设置面板现在允许用户删除映射项，
 * 补回来会让删除操作在重启后无效。因此：
 * - 没有该块（旧存档）→ 落默认 Head / Body / SwipeLeft / SwipeRight；
 * - 有该块（哪怕空对象）→ 完全以用户保存的键为准。
 */
function mergeInteractionMap(persisted: unknown): Record<string, InteractionConfig> {
  if (!isRecord(persisted)) {
    return cloneDefaultInteractionMap()
  }

  const result: Record<string, InteractionConfig> = {}
  for (const [rawKey, value] of Object.entries(persisted)) {
    if (Object.keys(result).length >= 100) {
      break
    }
    const key = rawKey.trim().slice(0, 80)
    if (
      key.length === 0 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      !isRecord(value)
    ) {
      continue
    }
    const motion = pickString(value['motion'], '').trim().slice(0, 80)
    const rawDialogues = Array.isArray(value['dialogues']) ? value['dialogues'] : []
    const dialogues = rawDialogues
      .filter((dialogue): dialogue is string => typeof dialogue === 'string')
      .map((dialogue) => dialogue.trim().slice(0, 120))
      .filter((dialogue) => dialogue.length > 0)
      .slice(0, 20)
    result[key] = { motion, dialogues }
  }
  return result
}

function mergeRhythm(persisted: unknown): RhythmConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_RHYTHM }
  }
  return {
    enabled:
      typeof persisted['enabled'] === 'boolean' ? persisted['enabled'] : DEFAULT_RHYTHM.enabled,
    bpm: Math.round(
      clampNumber(pickFiniteNumber(persisted['bpm'], DEFAULT_RHYTHM.bpm), 60, 180),
    ),
    useMicrophone:
      typeof persisted['useMicrophone'] === 'boolean'
        ? persisted['useMicrophone']
        : DEFAULT_RHYTHM.useMicrophone,
  }
}

/**
 * 手势映射：允许空字符串（用户显式关闭某个手势）。
 *
 * 键是开放集合：用户在设置面板里添加的自定义手势也必须完整保留。
 * 只有「整块不存在」（旧存档）时才回落默认值；空对象代表用户删光了所有
 * 映射，必须尊重用户意图而不是偷偷补回来。
 */
function mergeGestureMotionMap(persisted: unknown): Record<string, string> {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_GESTURES.motionMap }
  }

  const result: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(persisted)) {
    if (Object.keys(result).length >= 100) {
      break
    }
    const key = rawKey.trim().slice(0, 80)
    if (
      key.length === 0 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      typeof rawValue !== 'string'
    ) {
      continue
    }
    result[key] = rawValue.trim().slice(0, 80)
  }
  return result
}

function mergeGestures(persisted: unknown): GestureConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_GESTURES, motionMap: { ...DEFAULT_GESTURES.motionMap } }
  }
  return {
    enabled:
      typeof persisted['enabled'] === 'boolean' ? persisted['enabled'] : DEFAULT_GESTURES.enabled,
    motionMap: mergeGestureMotionMap(persisted['motionMap']),
  }
}

function mergeModel(persisted: unknown): Live2DConfig {
  if (!isRecord(persisted)) {
    return {
      ...DEFAULT_MODEL,
      motionMap: { ...DEFAULT_MOTION_MAP },
      expressionMap: { ...DEFAULT_EXPRESSION_MAP },
      interactionMap: cloneDefaultInteractionMap(),
      rhythm: { ...DEFAULT_RHYTHM },
      gestures: { ...DEFAULT_GESTURES, motionMap: { ...DEFAULT_GESTURES.motionMap } },
    }
  }
  return {
    path: pickString(persisted['path'], DEFAULT_MODEL.path),
    motionMap: mergeMotionMap(persisted['motionMap']),
    // 旧存档没有 expressionMap 字段，这里必须补默认值，否则 5.1 的路由会拿到 undefined
    expressionMap: mergeExpressionMap(persisted['expressionMap']),
    enableInteraction:
      typeof persisted['enableInteraction'] === 'boolean'
        ? persisted['enableInteraction']
        : DEFAULT_MODEL.enableInteraction,
    interactionMap: mergeInteractionMap(persisted['interactionMap']),
    // 旧存档没有这两个块：回落「律动开、手势开、麦克风关、默认动作映射」
    rhythm: mergeRhythm(persisted['rhythm']),
    gestures: mergeGestures(persisted['gestures']),
    // 旧存档没有这两个字段：回落到默认值（摄像头关、鼠标开），不能让 undefined 进 UI
    cameraTrack:
      typeof persisted['cameraTrack'] === 'boolean'
        ? persisted['cameraTrack']
        : DEFAULT_MODEL.cameraTrack,
    mouseTrack:
      typeof persisted['mouseTrack'] === 'boolean'
        ? persisted['mouseTrack']
        : DEFAULT_MODEL.mouseTrack,
    // 旧存档没有这两个字段：renderMode 回落 live2d，3D 路径回落内置模型
    renderMode: persisted['renderMode'] === '3d' ? '3d' : DEFAULT_MODEL.renderMode,
    model3DPath:
      typeof persisted['model3DPath'] === 'string'
        ? persisted['model3DPath'].trim().slice(0, 2048)
        : DEFAULT_MODEL.model3DPath,
    model3DAnimPath:
      typeof persisted['model3DAnimPath'] === 'string'
        ? persisted['model3DAnimPath'].trim().slice(0, 2048)
        : DEFAULT_MODEL.model3DAnimPath,
  }
}

function pickBackgroundType(value: unknown, fallback: BackgroundType): BackgroundType {
  return value === 'image' || value === 'video' || value === 'none' ? value : fallback
}

function pickParticleType(value: unknown, fallback: ParticleType): ParticleType {
  return value === 'none' ||
    value === 'sakura' ||
    value === 'star' ||
    value === 'rain' ||
    value === 'snow'
    ? value
    : fallback
}

function pickParticleLayer(value: unknown, fallback: ParticleLayer): ParticleLayer {
  return value === 'background' || value === 'foreground' ? value : fallback
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 粒子配置合并：
 * - 新存档直接读 layout.particle；
 * - 旧存档（v1）只有 layout.particleEffect，把它迁移成 particle.type，
 *   并视为用户手动选择（非 none 时），避免天气立刻覆盖旧观感；
 * - 字段逐项夹取，坏数据不会把粒子数量撑到几万个。
 */
function mergeParticleConfig(persisted: unknown, legacyEffect: unknown): ParticleConfig {
  if (!isRecord(persisted)) {
    const legacyType = pickParticleType(legacyEffect, DEFAULT_PARTICLE.type)
    return {
      ...DEFAULT_PARTICLE,
      type: legacyType,
      isManualOverride: legacyType !== 'none',
    }
  }

  const type = pickParticleType(persisted['type'], DEFAULT_PARTICLE.type)
  const count = clampNumber(
    Math.round(pickFiniteNumber(persisted['count'], DEFAULT_PARTICLE.count)),
    0,
    200,
  )
  const speed = clampNumber(
    pickFiniteNumber(persisted['speed'], DEFAULT_PARTICLE.speed),
    0.2,
    3,
  )

  return {
    type,
    count,
    speed,
    layer: pickParticleLayer(persisted['layer'], DEFAULT_PARTICLE.layer),
    isManualOverride: persisted['isManualOverride'] === true,
  }
}

function pickWeatherCondition(value: unknown, fallback: WeatherCondition): WeatherCondition {
  return typeof value === 'string' && WEATHER_CONDITIONS.some((condition) => condition === value)
    ? (value as WeatherCondition)
    : fallback
}

function mergeLayout(persisted: unknown): LayoutConfig {
  if (!isRecord(persisted)) {
    return {
      ...DEFAULT_LAYOUT,
      particle: { ...DEFAULT_PARTICLE },
    }
  }
  return {
    ratio: pickRatio(persisted['ratio'], DEFAULT_LAYOUT.ratio),
    themeColor: pickString(persisted['themeColor'], DEFAULT_LAYOUT.themeColor),
    // 旧存档没有这些字段，回落默认值即可（backgroundImage 空 = 用渐变兜底）
    backgroundImage: pickString(persisted['backgroundImage'], DEFAULT_LAYOUT.backgroundImage),
    backgroundType: pickBackgroundType(persisted['backgroundType'], DEFAULT_LAYOUT.backgroundType),
    particle: mergeParticleConfig(persisted['particle'], persisted['particleEffect']),
  }
}

/** 旧存档没有 environment 块：逐字段校验，坏值回落默认，绝不整块丢弃 */
function mergeEnvironment(persisted: unknown): EnvironmentConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_ENVIRONMENT }
  }

  const rawCity = persisted['city']
  const city =
    typeof rawCity === 'string' && rawCity.trim().length > 0
      ? rawCity.trim().slice(0, 80)
      : DEFAULT_ENVIRONMENT.city
  const rawAutoWeather = persisted['autoWeather']
  const rawDescription = persisted['description']
  const rawTemp = pickFiniteNumber(persisted['temp'], DEFAULT_ENVIRONMENT.temp)

  return {
    city,
    autoWeather:
      typeof rawAutoWeather === 'boolean' ? rawAutoWeather : DEFAULT_ENVIRONMENT.autoWeather,
    currentWeather: pickWeatherCondition(
      persisted['currentWeather'],
      DEFAULT_ENVIRONMENT.currentWeather,
    ),
    // 天气温度只在 -60 ~ 60 之间有意义：坏数据不应把范围滑块/文案撑爆
    temp: Math.min(60, Math.max(-60, Math.round(rawTemp))),
    description:
      typeof rawDescription === 'string' && rawDescription.trim().length > 0
        ? rawDescription.trim().slice(0, 40)
        : DEFAULT_ENVIRONMENT.description,
    isFallback: persisted['isFallback'] === true,
    updatedAt: Math.max(0, pickFiniteNumber(persisted['updatedAt'], DEFAULT_ENVIRONMENT.updatedAt)),
  }
}

/**
 * 语音模型配置合并：目录名必须是「安全的单段路径」，否则会把模型指到别处去；
 * 静音阈值夹到 300~3000 ms，超出这个区间的值在真实对话里都不可用。
 */
function mergeVoiceModel(persisted: unknown): VoiceModelConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_VOICE_MODEL }
  }
  const rawId = persisted['modelId']
  const modelId =
    typeof rawId === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(rawId.trim())
      ? rawId.trim()
      : DEFAULT_VOICE_MODEL.modelId
  const rawLanguage = persisted['language']
  const language =
    typeof rawLanguage === 'string' ? rawLanguage.trim().slice(0, 12) : DEFAULT_VOICE_MODEL.language

  return {
    sttEngine: isSttEngineKind(persisted['sttEngine'])
      ? persisted['sttEngine']
      : DEFAULT_VOICE_MODEL.sttEngine,
    modelId,
    language,
    silenceMs: Math.round(
      clampNumber(
        pickFiniteNumber(persisted['silenceMs'], DEFAULT_VOICE_MODEL.silenceMs),
        300,
        3000,
      ),
    ),
    bargeIn:
      typeof persisted['bargeIn'] === 'boolean' ? persisted['bargeIn'] : DEFAULT_VOICE_MODEL.bargeIn,
  }
}

/** 桌面集成设置：逐字段类型校验；快捷键形状由主进程校验并回落。 */
function mergeDesktop(persisted: unknown): DesktopSettings {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_DESKTOP_SETTINGS }
  }
  const shortcut = persisted['quickInputShortcut']
  const normalizedShortcut =
    typeof shortcut === 'string' ? shortcut.trim().slice(0, 80) : ''
  return {
    closeToTray:
      typeof persisted['closeToTray'] === 'boolean'
        ? persisted['closeToTray']
        : DEFAULT_DESKTOP_SETTINGS.closeToTray,
    launchAtLogin:
      typeof persisted['launchAtLogin'] === 'boolean'
        ? persisted['launchAtLogin']
        : DEFAULT_DESKTOP_SETTINGS.launchAtLogin,
    quickInputShortcut:
      normalizedShortcut.length > 0
        ? normalizedShortcut
        : DEFAULT_DESKTOP_SETTINGS.quickInputShortcut,
  }
}

export interface InteractionTimestampState {
  lastActiveInteractionTime: number
  lastProactiveGreetingAt: number
}

/**
 * Batch F 兼容迁移：
 * - 旧存档只有 lastActiveInteractionTime，它实际记录的是“上次主动问候”；
 * - 新字段 lastProactiveGreetingAt 承接旧值；
 * - 旧字段保留并设为迁移时刻 now，避免升级后立刻被主动问候；
 * - 新存档已有 lastProactiveGreetingAt 时按原值读取，不再重复迁移。
 *
 * 不升 PERSIST_VERSION，所以用“新字段是否缺失”识别旧数据。
 */
export function mergeInteractionTimestamps(
  persisted: unknown,
  now: number,
): InteractionTimestampState {
  if (!isRecord(persisted)) {
    return { lastActiveInteractionTime: 0, lastProactiveGreetingAt: 0 }
  }
  const oldActive = Math.max(
    0,
    Math.trunc(pickFiniteNumber(persisted['lastActiveInteractionTime'], 0)),
  )
  const hasProactiveField = 'lastProactiveGreetingAt' in persisted
  if (!hasProactiveField) {
    const hasOldField = 'lastActiveInteractionTime' in persisted
    return {
      lastActiveInteractionTime: hasOldField
        ? Math.max(0, Math.trunc(Number.isFinite(now) ? now : 0))
        : 0,
      lastProactiveGreetingAt: oldActive,
    }
  }
  return {
    lastActiveInteractionTime: oldActive,
    lastProactiveGreetingAt: Math.max(
      0,
      Math.trunc(pickFiniteNumber(persisted['lastProactiveGreetingAt'], 0)),
    ),
  }
}

function sanitizeCategoryLimits(value: unknown): Record<string, number> {
  if (!isRecord(value)) {
    return {}
  }
  const limits: Record<string, number> = {}
  let count = 0
  for (const [rawKey, rawAmount] of Object.entries(value)) {
    if (count >= 40) {
      break
    }
    const key = rawKey.trim().slice(0, 40)
    if (
      key.length === 0 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      continue
    }
    const amount = clampMoney(pickFiniteNumber(rawAmount, 0))
    if (amount > 0) {
      limits[key] = amount
      count += 1
    }
  }
  return limits
}

function mergeBudgets(persisted: unknown): BudgetConfig {
  if (!isRecord(persisted)) {
    return { ...DEFAULT_BUDGETS, categoryLimits: {} }
  }
  return {
    monthlyTotal: clampMoney(pickFiniteNumber(persisted['monthlyTotal'], 0)),
    categoryLimits: sanitizeCategoryLimits(persisted['categoryLimits']),
  }
}

function mergeSavingGoals(persisted: unknown): SavingGoal[] {
  if (!Array.isArray(persisted)) {
    return []
  }
  const goals: SavingGoal[] = []
  const ids = new Set<string>()
  for (const raw of persisted.slice(0, 50)) {
    if (!isRecord(raw)) {
      continue
    }
    const id = typeof raw['id'] === 'string' ? raw['id'].trim().slice(0, 80) : ''
    const title = typeof raw['title'] === 'string' ? raw['title'].trim().slice(0, 40) : ''
    const targetAmount = clampMoney(pickFiniteNumber(raw['targetAmount'], 0))
    if (id.length === 0 || title.length === 0 || targetAmount <= 0 || ids.has(id)) {
      continue
    }
    const savedAmount = Math.min(
      targetAmount,
      clampMoney(pickFiniteNumber(raw['savedAmount'], 0)),
    )
    const deadline =
      typeof raw['deadline'] === 'string' && raw['deadline'].trim().length > 0
        ? raw['deadline'].trim().slice(0, 40)
        : undefined
    const goal: SavingGoal = {
      id,
      title,
      targetAmount: roundMoney(targetAmount),
      savedAmount: roundMoney(savedAmount),
    }
    if (deadline !== undefined) {
      goal.deadline = deadline
    }
    ids.add(id)
    goals.push(goal)
  }
  return goals
}

function createSavingGoalId(existing: readonly SavingGoal[]): string {
  let id = `goal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  while (existing.some((goal) => goal.id === id)) {
    id = `goal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  }
  return id
}

function mergeCharacterProfile(
  persisted: unknown,
  fallback: CharacterProfile,
): CharacterProfile {
  if (!isRecord(persisted)) {
    return { ...fallback }
  }
  const text = (key: string, defaultValue: string, max: number): string => {
    const value = persisted[key]
    return typeof value === 'string' ? value.trim().slice(0, max) : defaultValue
  }
  const name = text('name', fallback.name, 40) || fallback.name
  const rawFallback = persisted['emptyReplyFallback']
  const emptyReplyFallback =
    typeof rawFallback === 'string'
      ? normalizeEmptyReplyFallback(rawFallback) ?? ''
      : buildDefaultEmptyReplyFallback(name)
  return {
    name,
    modelPath: text('modelPath', fallback.modelPath, 2048),
    avatar: text('avatar', fallback.avatar, 2048),
    systemPrompt: text('systemPrompt', fallback.systemPrompt, 8_000),
    voiceId: text('voiceId', fallback.voiceId, 200),
    emptyReplyFallback,
  }
}

/** 角色档案表：旧存档没有该块时，用当前 ai.prompt / model.path 生成默认角色 */
function mergeCharacters(
  persisted: unknown,
  fallbackPrompt: string,
  fallbackModelPath: string,
): Record<string, CharacterProfile> {
  const fallback: CharacterProfile = {
    ...DEFAULT_CHARACTER,
    systemPrompt: fallbackPrompt,
    modelPath: fallbackModelPath,
  }

  if (!isRecord(persisted)) {
    return { [DEFAULT_CHARACTER_ID]: fallback }
  }

  const result: Record<string, CharacterProfile> = {}
  for (const [id, profile] of Object.entries(persisted)) {
    if (
      id.length === 0 ||
      id.length > 80 ||
      id === '__proto__' ||
      id === 'constructor' ||
      id === 'prototype'
    ) {
      continue
    }
    result[id] = mergeCharacterProfile(profile, fallback)
  }

  if (Object.keys(result).length === 0) {
    return { [DEFAULT_CHARACTER_ID]: fallback }
  }
  return result
}

function resolveCharacterId(
  persisted: unknown,
  characters: Record<string, CharacterProfile>,
): string {
  if (typeof persisted === 'string' && characters[persisted] !== undefined) {
    return persisted
  }
  return Object.keys(characters)[0] ?? DEFAULT_CHARACTER_ID
}

function withActiveCharacterPatch(
  state: AppState,
  patch: Partial<CharacterProfile>,
): Record<string, CharacterProfile> {
  const current = state.characters[state.currentCharacterId]
  if (current === undefined) {
    return state.characters
  }
  return {
    ...state.characters,
    [state.currentCharacterId]: { ...current, ...patch },
  }
}

/** 清洗持久化的本地提醒：逐字段校验、按 id 去重、最多 200 条 */
export function mergeLocalReminders(persisted: unknown): LocalReminder[] {
  if (!Array.isArray(persisted)) {
    return []
  }
  const reminders: LocalReminder[] = []
  const ids = new Set<string>()

  for (const raw of persisted) {
    if (reminders.length >= MAX_LOCAL_REMINDERS) {
      break
    }
    if (!isRecord(raw)) {
      continue
    }
    const rawId = raw['id']
    if (typeof rawId !== 'string') {
      continue
    }
    const id = rawId.trim().slice(0, 80)
    if (
      id.length === 0 ||
      id === '__proto__' ||
      id === 'constructor' ||
      id === 'prototype' ||
      ids.has(id)
    ) {
      continue
    }
    const rawTitle = raw['title']
    if (typeof rawTitle !== 'string') {
      continue
    }
    const title = Array.from(rawTitle.trim())
      .slice(0, MAX_LOCAL_REMINDER_TITLE_LENGTH)
      .join('')
    if (title.length === 0) {
      continue
    }
    const rawDueAt = raw['dueAt']
    if (typeof rawDueAt !== 'number' || !Number.isFinite(rawDueAt) || rawDueAt <= 0) {
      continue
    }
    const dueAt = Math.trunc(rawDueAt)
    if (dueAt <= 0) {
      continue
    }
    const rawCreatedAt = raw['createdAt']
    const createdAt =
      typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
        ? Math.trunc(rawCreatedAt)
        : dueAt
    ids.add(id)
    const reminder: LocalReminder = { id, title, dueAt, createdAt }
    const rawSource = raw['source']
    if (isLocalCommandSource(rawSource)) {
      reminder.source = rawSource
    }
    reminders.push(reminder)
  }

  return reminders
}

/**
 * 持久化迁移入口。
 *
 * v1 → v2：把扁平的 layout.particleEffect 迁移进 layout.particle。
 * v2 → v3：旧 Key 移出 store 并暂存；角色补 emptyReplyFallback。
 * v3 → v4：新增 localReminders（本地提醒默认空数组）。
 *
 * mergeLayout 等本身也能兜底处理旧结构，但 migrate 的职责是把「版本差异」
 * 显式收口一次；这样以后继续演进时，merge 只需要关心字段校验。
 */
export function migratePersistedState(
  persistedState: unknown,
  version: number,
): PersistedAppState {
  if (!isRecord(persistedState)) {
    return { ...INITIAL_STATE }
  }
  if (version >= PERSIST_VERSION) {
    return persistedState as unknown as PersistedAppState
  }

  let next: Record<string, unknown> = { ...persistedState }

  // v1 → v2：把扁平的 layout.particleEffect 迁移进 layout.particle。
  if (version < 2) {
    const layout: Record<string, unknown> = isRecord(next['layout']) ? { ...next['layout'] } : {}
    if (!isRecord(layout['particle'])) {
      const legacyType = pickParticleType(layout['particleEffect'], DEFAULT_PARTICLE.type)
      layout['particle'] = {
        type: legacyType,
        count: DEFAULT_PARTICLE.count,
        speed: DEFAULT_PARTICLE.speed,
        layer: DEFAULT_PARTICLE.layer,
        isManualOverride: legacyType !== 'none',
      }
      delete layout['particleEffect']
    }
    next['layout'] = layout
  }

  // v2 → v3：旧 Key 移出 store 并暂存到独立 localStorage 键，角色补兜底句默认值。
  if (version < 3) {
    next = migrateV2StateToV3(next)
  }

  // v3 → v4：新增本地提醒数组（缺省为空，已存在则交给 merge 清洗）。
  if (version < 4) {
    next = migrateV3StateToV4(next)
  }

  return next as unknown as PersistedAppState
}

function migrateV2StateToV3(state: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...state }

  if (isRecord(next['ai'])) {
    const ai: Record<string, unknown> = { ...next['ai'] }
    stashLegacyAiKey(ai['apiKey'])
    delete ai['apiKey']
    next['ai'] = ai
  }

  if (isRecord(next['characters'])) {
    const characters: Record<string, unknown> = {}
    for (const [id, value] of Object.entries(next['characters'])) {
      if (!isRecord(value)) {
        characters[id] = value
        continue
      }
      const profile: Record<string, unknown> = { ...value }
      const rawName = profile['name']
      const name = typeof rawName === 'string' ? rawName.trim().slice(0, 40) : ''
      const rawFallback = profile['emptyReplyFallback']
      profile['emptyReplyFallback'] =
        typeof rawFallback === 'string'
          ? normalizeEmptyReplyFallback(rawFallback) ?? ''
          : buildDefaultEmptyReplyFallback(name)
      characters[id] = profile
    }
    next['characters'] = characters
  }

  return next
}

function migrateV3StateToV4(state: Record<string, unknown>): Record<string, unknown> {
  return {
    ...state,
    localReminders: mergeLocalReminders(state['localReminders']),
  }
}

const persistOptions: PersistOptions<AppState, PersistedAppState> = {
  name: PERSIST_KEY,
  version: PERSIST_VERSION,
  storage: createJSONStorage<PersistedAppState>(() => window.localStorage),
  migrate: migratePersistedState,
  partialize: (state): PersistedAppState => ({
    ai: state.ai,
    model: state.model,
    layout: state.layout,
    environment: state.environment,
    voiceModel: state.voiceModel,
    proactive: state.proactive,
    desktop: state.desktop,
    lastActiveInteractionTime: state.lastActiveInteractionTime,
    lastProactiveGreetingAt: state.lastProactiveGreetingAt,
    budgets: state.budgets,
    savingGoals: state.savingGoals,
    localReminders: state.localReminders,
    characters: state.characters,
    currentCharacterId: state.currentCharacterId,
  }),
  // 默认的 merge 是浅合并：一旦以后给某个分块加字段，旧存档会缺字段。
  // 这里改为逐块深合并 + 逐字段校验，旧存档缺什么就补默认值。
  merge: (persistedState: unknown, currentState: AppState): AppState => {
    const persisted: Record<string, unknown> = isRecord(persistedState) ? persistedState : {}
    const ai = mergeAi(persisted['ai'])
    const model = mergeModel(persisted['model'])
    const characters = mergeCharacters(persisted['characters'], ai.prompt, model.path)
    const currentCharacterId = resolveCharacterId(persisted['currentCharacterId'], characters)
    const activeCharacter = characters[currentCharacterId] ?? DEFAULT_CHARACTER
    const interaction = mergeInteractionTimestamps(persisted, Date.now())
    return {
      ...currentState,
      // 当前角色是模型 / 人设的唯一权威来源，避免两者在旧存档里不一致
      ai: { ...ai, prompt: activeCharacter.systemPrompt },
      model: { ...model, path: activeCharacter.modelPath },
      layout: mergeLayout(persisted['layout']),
      environment: mergeEnvironment(persisted['environment']),
      voiceModel: mergeVoiceModel(persisted['voiceModel']),
      proactive: sanitizeProactiveConfig(persisted['proactive']),
      desktop: mergeDesktop(persisted['desktop']),
      lastActiveInteractionTime: interaction.lastActiveInteractionTime,
      lastProactiveGreetingAt: interaction.lastProactiveGreetingAt,
      budgets: mergeBudgets(persisted['budgets']),
      savingGoals: mergeSavingGoals(persisted['savingGoals']),
      localReminders: mergeLocalReminders(persisted['localReminders']),
      characters,
      currentCharacterId,
    }
  },
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      ...INITIAL_STATE,
      aiKeyStatus: 'missing',
      silentMode: false,
      voice: { ...DEFAULT_VOICE },
      logs: [],
      updateStatus: 'idle',
      updateVersion: null,
      currentMedia: { ...EMPTY_MEDIA_INFO },
      weatherSuggestion: null,
      expensePanelOpen: false,
      expensePanelRefreshKey: 0,
      todayRefreshKey: 0,
      updateAi: (payload) =>
        set((state) => ({
          ai: { ...state.ai, ...payload },
          // 人设是角色档案的一部分：在 AI 设置里改 Prompt 时同步当前角色
          characters:
            typeof payload.prompt === 'string'
              ? withActiveCharacterPatch(state, { systemPrompt: payload.prompt })
              : state.characters,
        })),
      setAiKeyStatus: (status) => set({ aiKeyStatus: status }),
      setSilentMode: (silent) => set({ silentMode: silent }),
      updateModel: (payload) =>
        set((state) => ({
          model: { ...state.model, ...payload },
          // 模型路径也是角色档案的一部分：导入/切换模型时同步当前角色
          characters:
            typeof payload.path === 'string'
              ? withActiveCharacterPatch(state, { modelPath: payload.path })
              : state.characters,
        })),
      updateLayout: (payload) =>
        set((state) => ({
          layout: { ...state.layout, ...payload },
        })),
      updateEnvironment: (payload) =>
        set((state) => ({
          environment: { ...state.environment, ...payload },
        })),
      updateVoice: (payload) =>
        set((state) => ({
          voice: { ...state.voice, ...payload },
        })),
      updateVoiceModel: (payload) =>
        set((state) => ({
          voiceModel: { ...state.voiceModel, ...payload },
        })),
      reset: () =>
        set({
          ...createInitialPersistedState(),
          // 非持久化字段也一并回到干净的初始值：
          // 它们描述的是「此刻的运行时」，恢复默认后不应该残留上一次的语音/更新状态。
          voice: { ...DEFAULT_VOICE },
          aiKeyStatus: 'missing',
          silentMode: false,
          logs: [],
          updateStatus: 'idle',
          updateVersion: null,
          currentMedia: { ...EMPTY_MEDIA_INFO },
          weatherSuggestion: null,
          expensePanelOpen: false,
          expensePanelRefreshKey: 0,
          todayRefreshKey: 0,
        }),
      setWeatherSuggestion: (suggestion) => set({ weatherSuggestion: suggestion }),
      setExpensePanelOpen: (open) => set({ expensePanelOpen: open }),
      openExpensePanel: () =>
        set((state) => ({
          expensePanelOpen: true,
          expensePanelRefreshKey: state.expensePanelRefreshKey + 1,
        })),
      appendLog: (line) =>
        set((state) => {
          const normalized = line.trim().slice(0, MAX_CACHED_LOG_LENGTH)
          if (normalized.length === 0) {
            // 空日志不制造新引用，避免无意义的重渲染
            return state
          }
          // 显式队列语义：超过上限就把最旧的 shift 掉。
          // 只 push 不裁剪会让长期运行的应用积累上万条错误文本（内存泄漏）。
          const nextLogs = [...state.logs, normalized]
          while (nextLogs.length > MAX_CACHED_LOGS) {
            nextLogs.shift()
          }
          return { logs: nextLogs }
        }),
      clearLogs: () => set({ logs: [] }),
      setUpdateStatus: (status, version) =>
        set((state) => ({
          updateStatus: status,
          updateVersion: version === undefined ? state.updateVersion : version,
        })),
      setCurrentMedia: (media) => set({ currentMedia: media }),
      removeLocalReminders: (ids) => {
        if (ids.length === 0) {
          return
        }
        const idSet = new Set(ids)
        set((state) => {
          const next = state.localReminders.filter((reminder) => !idSet.has(reminder.id))
          return next.length === state.localReminders.length
            ? state
            : { localReminders: next }
        })
      },
      updateProactive: (payload) =>
        set((state) => {
          const nextQuietHours =
            payload.quietHours === undefined
              ? state.proactive.quietHours
              : { ...state.proactive.quietHours, ...payload.quietHours }
          const nextDailyLimits =
            payload.dailyLimits === undefined
              ? state.proactive.dailyLimits
              : { ...state.proactive.dailyLimits, ...payload.dailyLimits }
          return {
            proactive: sanitizeProactiveConfig({
              ...state.proactive,
              ...payload,
              quietHours: nextQuietHours,
              dailyLimits: nextDailyLimits,
            }),
          }
        }),
      updateDesktop: (payload) =>
        set((state) => ({
          desktop: mergeDesktop({ ...state.desktop, ...payload }),
        })),
      markActiveInteraction: (at = Date.now()) =>
        set((state) => ({
          lastActiveInteractionTime: Math.max(
            state.lastActiveInteractionTime,
            Math.max(0, Math.trunc(at)),
          ),
        })),
      markProactiveGreeting: (at = Date.now()) =>
        set((state) => ({
          lastProactiveGreetingAt: Math.max(
            state.lastProactiveGreetingAt,
            Math.max(0, Math.trunc(at)),
          ),
        })),
      bumpTodayRefresh: () =>
        set((state) => ({
          todayRefreshKey: state.todayRefreshKey + 1,
        })),
      updateBudgets: (payload) =>
        set((state) => ({
          budgets: {
            monthlyTotal:
              payload.monthlyTotal === undefined
                ? state.budgets.monthlyTotal
                : clampMoney(payload.monthlyTotal),
            categoryLimits:
              payload.categoryLimits === undefined
                ? state.budgets.categoryLimits
                : sanitizeCategoryLimits(payload.categoryLimits),
          },
        })),
      clearBudgets: () =>
        set({
          budgets: { monthlyTotal: 0, categoryLimits: {} },
        }),
      addSavingGoal: (input) => {
        let created: SavingGoal | null = null
        set((state) => {
          if (state.savingGoals.length >= 50) {
            return state
          }
          const title = input.title.trim().slice(0, 40)
          const targetAmount = clampMoney(input.targetAmount)
          if (title.length === 0 || targetAmount <= 0) {
            return state
          }
          const savedAmount = Math.min(
            targetAmount,
            clampMoney(input.savedAmount ?? 0),
          )
          const deadline =
            typeof input.deadline === 'string' && input.deadline.trim().length > 0
              ? input.deadline.trim().slice(0, 40)
              : undefined
          const goal: SavingGoal = {
            id: createSavingGoalId(state.savingGoals),
            title,
            targetAmount: roundMoney(targetAmount),
            savedAmount: roundMoney(savedAmount),
          }
          if (deadline !== undefined) {
            goal.deadline = deadline
          }
          created = goal
          return { savingGoals: [...state.savingGoals, goal] }
        })
        return created
      },
      depositToGoal: (id, amount) => {
        let result: SavingDepositResult = {
          ok: false,
          goal: null,
          deposited: 0,
          completed: false,
          message: '存钱目标不存在',
        }
        set((state) => {
          const goal = state.savingGoals.find((item) => item.id === id)
          if (goal === undefined) {
            return state
          }
          const requested = roundMoney(amount)
          if (!Number.isFinite(requested) || requested <= 0) {
            result = {
              ok: false,
              goal,
              deposited: 0,
              completed: goal.savedAmount >= goal.targetAmount,
              message: '存入金额必须大于 0',
            }
            return state
          }

          const remaining = roundMoney(goal.targetAmount - goal.savedAmount)
          if (remaining <= 0) {
            result = {
              ok: true,
              goal,
              deposited: 0,
              completed: true,
              message: `「${goal.title}」已经达成目标啦`,
            }
            return state
          }

          // 防溢出：存入金额最多补齐剩余额度，savedAmount 永远不超过 targetAmount
          const deposited = roundMoney(Math.min(requested, remaining))
          const savedAmount = roundMoney(Math.min(goal.targetAmount, goal.savedAmount + deposited))
          const completed = savedAmount >= goal.targetAmount
          const updated: SavingGoal = { ...goal, savedAmount }
          result = {
            ok: true,
            goal: updated,
            deposited,
            completed,
            message: completed
              ? `🎉 「${goal.title}」目标达成！已攒 ${formatMoney(savedAmount)}`
              : `已向「${goal.title}」存入 ${formatMoney(deposited)}，当前 ${formatMoney(savedAmount)} / ${formatMoney(goal.targetAmount)}`,
          }
          return {
            savingGoals: state.savingGoals.map((item) => (item.id === id ? updated : item)),
          }
        })
        return result
      },
      deleteSavingGoal: (id) =>
        set((state) => ({
          savingGoals: state.savingGoals.filter((goal) => goal.id !== id),
        })),
      addCharacter: (id, profile) =>
        set((state) => {
          if (id.length === 0 || state.characters[id] !== undefined) {
            return state
          }
          const emptyReplyFallback =
            profile.emptyReplyFallback === undefined
              ? buildDefaultEmptyReplyFallback(profile.name)
              : normalizeEmptyReplyFallback(profile.emptyReplyFallback) ?? ''
          return {
            characters: {
              ...state.characters,
              [id]: { ...profile, emptyReplyFallback },
            },
          }
        }),
      updateCharacter: (id, patch) =>
        set((state) => {
          const current = state.characters[id]
          if (current === undefined) {
            return state
          }
          const nextPatch: Partial<CharacterProfile> = { ...patch }
          if ('emptyReplyFallback' in patch) {
            nextPatch.emptyReplyFallback =
              normalizeEmptyReplyFallback(patch.emptyReplyFallback) ?? ''
          }
          const nextProfile: CharacterProfile = { ...current, ...nextPatch }
          const characters = { ...state.characters, [id]: nextProfile }
          if (id !== state.currentCharacterId) {
            return { characters }
          }
          return {
            characters,
            ai:
              patch.systemPrompt === undefined
                ? state.ai
                : { ...state.ai, prompt: nextProfile.systemPrompt },
            model:
              patch.modelPath === undefined
                ? state.model
                : { ...state.model, path: nextProfile.modelPath },
          }
        }),
      deleteCharacter: (id) =>
        set((state) => {
          const ids = Object.keys(state.characters)
          if (!ids.includes(id) || ids.length <= 1) {
            return state
          }
          const characters = { ...state.characters }
          delete characters[id]
          if (state.currentCharacterId !== id) {
            return { characters }
          }
          const nextId = Object.keys(characters)[0] ?? DEFAULT_CHARACTER_ID
          const nextProfile = characters[nextId] ?? DEFAULT_CHARACTER
          return {
            characters,
            currentCharacterId: nextId,
            ai: { ...state.ai, prompt: nextProfile.systemPrompt },
            model: { ...state.model, path: nextProfile.modelPath },
          }
        }),
      switchCharacter: (id) =>
        set((state) => {
          const profile = state.characters[id]
          if (profile === undefined) {
            return state
          }
          return {
            currentCharacterId: id,
            ai: { ...state.ai, prompt: profile.systemPrompt },
            model: { ...state.model, path: profile.modelPath },
          }
        }),
    }),
    persistOptions,
  ),
)
