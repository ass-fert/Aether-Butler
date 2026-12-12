/**
 * 语音引擎的公共类型（Sprint 14）。
 *
 * 线上（Web Speech）与线下（Sherpa-ONNX）两个引擎行为差别很大，但对 UI 必须
 * 是同一个东西。所有对外暴露的类型集中在这里，App / ChatArea / SettingsPanel
 * 只 import 本文件，不再各自去猜底层引擎的形状。
 */

/** 识别引擎：offline = 本地 Sherpa-ONNX；online = Web Speech（Chrome 云端服务） */
export type SttEngineKind = 'offline' | 'online'

export const STT_ENGINE_KINDS: readonly SttEngineKind[] = ['offline', 'online']

export function isSttEngineKind(value: unknown): value is SttEngineKind {
  return value === 'offline' || value === 'online'
}

/** 引擎对外的状态机（比底层的细节抽象一层，UI 只需认识这五个） */
export type VoiceEngineStatus =
  | 'idle'
  | 'preparing'
  | 'listening'
  | 'transcribing'
  | 'error'

/**
 * 错误的机器可读分类。
 *
 * UI 用它决定提示语气：'network' 要提示「换离线引擎」，'model-missing' 要引导下载，
 * 'unsupported' 要说明这个 Electron 构建没有该能力。
 */
export type VoiceEngineErrorCode =
  | 'model-missing'
  | 'unsupported'
  | 'permission'
  | 'network'
  | 'service'
  | 'unknown'

export interface VoiceEngineError {
  code: VoiceEngineErrorCode
  /** 已经写好的中文提示，直接展示即可 */
  message: string
}

export interface VoiceEngineCallbacks {
  /** 一句话识别完成 */
  onFinalTranscript: (text: string) => void
  /** 识别中的临时文字（线上引擎有，线下引擎没有） */
  onInterimTranscript?: (text: string) => void
  /** 判定用户开口 —— 用于打断 TTS（Barge-in） */
  onSpeechStart?: () => void
  /** 致命错误：App 在这里做 abort / 停 TTS / 系统消息 */
  onError?: (error: VoiceEngineError) => void
  /** 阶段变化，用于「正在加载离线语音模型…」这类提示 */
  onStatusChange?: (status: VoiceEngineStatus) => void
}

export interface VoiceEngineConfig extends VoiceEngineCallbacks {
  /** 是否允许「开口即打断」（由 voiceModel.bargeIn 决定） */
  bargeIn?: boolean
}

export interface VoiceEngineApi {
  /** 当前生效的引擎 */
  engine: SttEngineKind
  /** 语音模式是否开启（麦克风由当前引擎持有） */
  isListening: boolean
  /** 当前引擎的阶段 */
  status: VoiceEngineStatus
  /** 已发生的错误（中文，可直接展示）；`clearError()` 清空 */
  error: string | null
  /** 开启语音：先做前置检查（模型 / 浏览器支持），通过后才真正开麦 */
  startListening: () => Promise<void>
  /** 关闭语音：立即释放麦克风，不等下一帧 */
  stopListening: () => void
  clearError: () => void
  /** 线下引擎的模型体检结果（在线引擎恒为 null） */
  modelStatus: import('../../shared/ipc').VoiceModelInspection | null
  /** 重新体检模型（设置面板的「检查模型文件」按钮） */
  refreshModelStatus: () => Promise<void>
}
