import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceModelInspection } from '../../shared/ipc'
import { releaseMic } from './micLease'
import { useVoiceSession, type VoiceSessionStatus } from './useVoiceSession'
import { isWebSpeechSupported, useWebSpeech } from './useWebSpeech'
import { describeModelSetup, joinModelPath } from './voiceModel'
import type {
  SttEngineKind,
  VoiceEngineApi,
  VoiceEngineConfig,
  VoiceEngineError,
  VoiceEngineStatus,
} from './voice.types'
import { useAppStore } from '@/store/useAppStore'

/**
 * 语音引擎调度层（Sprint 14）。
 *
 * 对上只暴露一套接口（isListening / startListening / stopListening / error / clearError），
 * 对下按 `voiceModel.sttEngine` 选择：
 * - offline：`useVoiceSession`（Sherpa-ONNX，本地）
 * - online：`useWebSpeech`（Web Speech，云端）
 *
 * 三个必须守住的规则：
 * 1. **同时只有一个引擎在跑。** 两个 Hook 都会挂载，但只有当前引擎拿到
 *    `enabled`；另一个的 effect 立刻走 cleanup（React 保证旧 effect 的清理
 *    先于新 effect 执行）。
 * 2. **切换引擎 = 关语音。** 切完强制停掉旧引擎、让出麦克风，并要求用户重新
 *    点麦克风 —— 比「悄悄换引擎继续录」可预期得多，也让麦克风状态永远确定。
 * 3. **错误先在调度层落库，再抛给 App。** 这样设置面板、输入框下方、聊天区
 *    看到的是同一条文案，不会出现「三处说法不一致」。
 */

/** 语音语言 → Web Speech 的 BCP-47 标签（'zh' 直接给 Chromium 会被判为不支持） */
function toSpeechLang(language: string): string {
  const trimmed = language.trim()
  if (trimmed.length === 0) {
    return 'zh-CN'
  }
  if (trimmed.includes('-')) {
    return trimmed
  }
  switch (trimmed.toLowerCase()) {
    case 'zh':
      return 'zh-CN'
    case 'en':
      return 'en-US'
    case 'ja':
      return 'ja-JP'
    case 'ko':
      return 'ko-KR'
    default:
      return trimmed
  }
}

/** 线下引擎抛上来的中文串 → 分类。文案来自 voiceRuntime / micCapture，按关键词归 */
function classifyOfflineError(message: string): VoiceEngineError {
  if (message.includes('模型') || message.includes('tokens.txt') || message.includes('非 ASCII')) {
    return { code: 'model-missing', message }
  }
  if (message.includes('麦克风') || message.includes('权限')) {
    return { code: 'permission', message }
  }
  return { code: 'unknown', message }
}

/** 线下状态机 → 统一状态机（名字不同，语义一一对应） */
function mapSessionStatus(status: VoiceSessionStatus): VoiceEngineStatus {
  return status
}

export function useVoiceEngine(config: VoiceEngineConfig): VoiceEngineApi {
  const voiceModel = useAppStore((state) => state.voiceModel)
  const engine: SttEngineKind = voiceModel.sttEngine
  const enabled = useAppStore((state) => state.voice.enabled)
  const storedError = useAppStore((state) => state.voice.error)
  const updateVoice = useAppStore((state) => state.updateVoice)

  const [status, setStatus] = useState<VoiceEngineStatus>('idle')
  const [modelStatus, setModelStatus] = useState<VoiceModelInspection | null>(null)

  /** 回调放 ref：配置对象每次 render 都是新的，不能进 effect 依赖 */
  const configRef = useRef<VoiceEngineConfig>(config)
  configRef.current = config

  /** 统一的错误落库：设置面板 / 聊天区 / App 看到的都是这一条 */
  const reportError = useCallback(
    (error: VoiceEngineError): void => {
      updateVoice({ enabled: false, state: 'idle', interim: '', error: error.message })
      setStatus('error')
      configRef.current.onError?.(error)
    },
    [updateVoice],
  )

  // ---------------- 引擎 A：线下（Sherpa-ONNX，声明式 enabled） ----------------
  useVoiceSession({
    enabled: enabled && engine === 'offline',
    modelId: voiceModel.modelId,
    language: voiceModel.language,
    silenceMs: voiceModel.silenceMs,
    onFinalTranscript: (text: string) => {
      configRef.current.onFinalTranscript(text)
    },
    onSpeechStart:
      voiceModel.bargeIn === false
        ? undefined
        : () => {
            configRef.current.onSpeechStart?.()
          },
    onError: (message: string) => {
      reportError(classifyOfflineError(message))
    },
    onStatusChange: (next: VoiceSessionStatus) => {
      const mapped = mapSessionStatus(next)
      setStatus(mapped)
      configRef.current.onStatusChange?.(mapped)
    },
  })

  // ---------------- 引擎 B：线上（Web Speech，命令式 start/stop） ----------------
  const webSpeech = useWebSpeech({
    lang: toSpeechLang(voiceModel.language),
    onFinalTranscript: (text: string) => {
      configRef.current.onFinalTranscript(text)
    },
    onInterimTranscript: (text: string) => {
      configRef.current.onInterimTranscript?.(text)
    },
    onSpeechStart:
      voiceModel.bargeIn === false
        ? undefined
        : () => {
            configRef.current.onSpeechStart?.()
          },
    onError: (error: VoiceEngineError) => {
      reportError(error)
    },
    onListeningChange: (listening: boolean) => {
      if (engine !== 'online') {
        return
      }
      const next: VoiceEngineStatus = listening ? 'listening' : enabled ? 'preparing' : 'idle'
      setStatus(next)
      configRef.current.onStatusChange?.(next)
    },
  })

  // webSpeech 的方法每次 render 都是新引用，放 ref 里给 effect / 事件用
  const webRef = useRef(webSpeech)
  webRef.current = webSpeech

  // 只有「当前引擎 + 语音已开启」时才让线上引擎收音
  useEffect(() => {
    if (engine === 'online' && enabled) {
      setStatus((previous) => (previous === 'listening' ? previous : 'preparing'))
      webRef.current.start()
      return
    }
    webRef.current.stop()
  }, [engine, enabled])

  /**
   * 切引擎：强制停旧引擎 + 让出麦克风 + 关掉语音模式。
   *
   * 这是「麦克风资源防冲突」的最后一环：即便某个 Hook 的清理因故没跑，
   * `releaseMic` 也会同步关掉持有者的音频图。
   */
  const previousEngineRef = useRef<SttEngineKind>(engine)
  useEffect(() => {
    const previous = previousEngineRef.current
    if (previous === engine) {
      return
    }
    previousEngineRef.current = engine
    console.info(`[voice] 引擎切换 ${previous} → ${engine}，强制停止旧引擎`)

    webRef.current.stop()
    releaseMic(previous)
    updateVoice({ enabled: false, state: 'idle', interim: '', error: null })
    setStatus('idle')
    setModelStatus(null)
  }, [engine, updateVoice])

  // 进设置面板 / 换模型后都要能看到模型状态，这里在引擎或模型 id 变化时体检一次
  const refreshModelStatus = useCallback(async (): Promise<void> => {
    const api = window.electronAPI
    if (api === undefined) {
      return
    }
    try {
      const inspection = await api.inspectVoiceModel(voiceModel.modelId)
      setModelStatus(inspection)
    } catch (error: unknown) {
      console.warn(
        '[voice] 模型体检失败:',
        error instanceof Error ? error.message : String(error),
      )
    }
  }, [voiceModel.modelId])

  useEffect(() => {
    if (engine !== 'offline') {
      setModelStatus(null)
      return
    }
    void refreshModelStatus()
  }, [engine, refreshModelStatus])

  /**
   * 开启语音。
   *
   * 前置检查放在这里而不是 UI 里：无论从按钮、快捷键还是设置面板触发，
   * 都走同一条判定（离线先验模型、在线先验构建支持），失败时给可执行的提示。
   */
  const startListening = useCallback(async (): Promise<void> => {
    if (engine === 'online') {
      if (!isWebSpeechSupported()) {
        reportError({
          code: 'unsupported',
          message:
            '当前 Electron 构建没有提供 Web Speech 识别能力（window.SpeechRecognition 不存在）。请到「设置 → 语音识别」改用「离线本地引擎」。',
        })
        return
      }
      updateVoice({ enabled: true, state: 'listening', interim: '', error: null })
      setStatus('preparing')
      return
    }

    const api = window.electronAPI
    if (api === undefined) {
      reportError({ code: 'unknown', message: '无法与主进程通信，请重启应用后重试。' })
      return
    }

    updateVoice({ state: 'idle', interim: '正在检查语音模型…', error: null })
    try {
      const paths = await api.getVoiceRuntimePaths()
      const inspection = await api.inspectVoiceModel(voiceModel.modelId)
      setModelStatus(inspection)
      if (!inspection.ready) {
        const dir =
          inspection.dir.length > 0
            ? inspection.dir
            : joinModelPath(paths.voiceModelsDir, voiceModel.modelId)
        reportError({
          code: 'model-missing',
          message: inspection.message ?? describeModelSetup(voiceModel.modelId, dir),
        })
        return
      }
    } catch (error: unknown) {
      reportError({
        code: 'unknown',
        message: `检查语音模型失败：${error instanceof Error ? error.message : String(error)}`,
      })
      return
    }

    updateVoice({ enabled: true, state: 'listening', interim: '', error: null })
    setStatus('preparing')
  }, [engine, reportError, updateVoice, voiceModel.modelId])

  /** 关闭语音：先停引擎、再让出麦克风，最后改状态（顺序反了会有一帧还在收音） */
  const stopListening = useCallback((): void => {
    if (engine === 'online') {
      webRef.current.stop()
    } else {
      releaseMic('offline')
    }
    updateVoice({ enabled: false, state: 'idle', interim: '', error: null })
    setStatus('idle')
  }, [engine, updateVoice])

  const clearError = useCallback((): void => {
    updateVoice({ error: null })
    if (status === 'error') {
      setStatus('idle')
    }
  }, [status, updateVoice])

  return {
    engine,
    isListening: enabled,
    status,
    error: storedError,
    startListening,
    stopListening,
    clearError,
    modelStatus,
    refreshModelStatus,
  }
}
