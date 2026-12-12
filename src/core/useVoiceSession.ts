import { useEffect, useRef } from 'react'
import { startMicCapture, type MicCapture } from './micCapture'
import { acquireMic, currentMicOwner } from './micLease'
import { VoiceActivityDetector } from './voiceActivity'
import {
  DEFAULT_VOICE_LANGUAGE,
  describeModelSetup,
  joinModelPath,
  loadVoiceModel,
  VoiceModelUnavailableError,
  VOICE_SAMPLE_RATE,
} from './voiceModel'
import type { ButlerApi } from '../../shared/ipc'
import type { RunAnywhereBridge } from '@/types/runanywhere'

/**
 * 离线语音会话（Sprint 13，替换 Sprint 11 的 Web Speech API）。
 *
 * 链路：麦克风 → 16 kHz 单声道 → 本地 VAD 判句 → 静音断句 →
 *      Sherpa-ONNX（utility 进程）离线识别 → 文本回调 → App 自动发送。
 *
 * 三个和旧实现不同的关键点：
 * 1. 不依赖任何网络/浏览器语音服务，识别在 utility 进程里本地推理；
 * 2. 断句由 VAD 决定，而不是等浏览器给 final —— 延迟可控，也不会出现
 *    「一句话被切成三段」；
 * 3. Barge-in 用 VAD 的「开口」信号触发，不等转写结果 —— 用户说第一个字
 *    就能打断播报，这是离线 VAD 相比 Web Speech 最大的好处。
 */

/** 会话阶段，供 UI 显示（preparing 可能持续几秒：模型要读进内存） */
export type VoiceSessionStatus = 'idle' | 'preparing' | 'listening' | 'transcribing' | 'error'

export interface VoiceSessionOptions {
  /** 连续语音是否开启；false 时释放麦克风 */
  enabled: boolean
  /** 模型目录名（<voiceModelsDir> 下的子目录） */
  modelId: string
  /** BCP-47，例如 zh / en；留空交给模型自己判断 */
  language?: string
  /** 静音多久算一句话结束；默认 700 ms */
  silenceMs?: number
  /** 单句上限，防止用户忘了关麦克风时无限累积；默认 20 s */
  maxUtteranceMs?: number
  /** 一句话识别完成（可能是噪声导致的空串，调用方自己 trim 判断） */
  onFinalTranscript: (text: string) => void
  /** VAD 判定用户开口（用于打断 TTS 播报） */
  onSpeechStart?: () => void
  /** 致命错误：麦克风打不开、运行时未注入、模型缺失等 */
  onError?: (message: string) => void
  /** 阶段变化，方便 UI 显示「正在加载模型…」这类提示 */
  onStatusChange?: (status: VoiceSessionStatus) => void
}

/** 默认静音断句阈值：700 ms 是中文对话里「想一下再说」的下限，再短容易切碎句子 */
const DEFAULT_SILENCE_MS = 700

/** 单句上限 20 s：超过就当用户说完了，先送去识别 */
const DEFAULT_MAX_UTTERANCE_MS = 20_000

/** 语音起点前保留的音频：VAD 有一块延迟，没有它第一个字会被削掉 */
const PREROLL_MS = 320

/**
 * 一「句」至少要有这么多语音才值得送去识别。
 *
 * 实测：Whisper 拿到纯静音/噪声时会开始编（典型输出是「谢谢观看」这类
 * 训练数据里的高频句），所以门要卡在 320 ms 以上，宁可漏掉咳一声，
 * 也不要让模型对着空气说话。
 */
const MIN_SPEECH_MS = 320

/** 连续多少次转写失败后向用户报错（一次失败通常只是音频太短或底噪太大） */
const MAX_CONSECUTIVE_TRANSCRIBE_FAILURES = 3

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 语音模块是否可用。
 *
 * 判据是「预加载脚本有没有挂上 window.runanywhere」，而不是「有没有麦克风」——
 * 后者只有真正申请权限时才知道。同步判断，方便按钮在渲染时决定是否可点。
 */
export function isVoiceSessionSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.runanywhere === 'object'
}

/** 等桥就绪：主进程投递 MessagePort 之后 ready() 才会 resolve */
async function resolveBridge(): Promise<RunAnywhereBridge> {
  const bridge = window.runanywhere
  if (bridge === undefined) {
    throw new Error(
      '离线语音运行时没有加载（window.runanywhere 不存在）。请重启应用；若仍然如此，说明预加载脚本注入失败。',
    )
  }
  await bridge.ready()
  return bridge
}

/** 把一堆 float32 片段拼成一段连续采样 */
function concatSamples(chunks: readonly Float32Array[], total: number): Float32Array {
  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

export function useVoiceSession(options: VoiceSessionOptions): void {
  // 回调每次 render 都是新引用：放进 ref，避免过期闭包把旧状态写回 UI，
  // 也避免因为回调变化而反复开关麦克风。
  const callbacksRef = useRef<VoiceSessionOptions>(options)
  callbacksRef.current = options

  const enabled = options.enabled
  const modelId = options.modelId
  const language = options.language ?? DEFAULT_VOICE_LANGUAGE
  const silenceMs = options.silenceMs ?? DEFAULT_SILENCE_MS

  useEffect(() => {
    if (!enabled) {
      return
    }

    const maxUtteranceMs = callbacksRef.current.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS
    const silenceSamples = Math.round((silenceMs / 1000) * VOICE_SAMPLE_RATE)
    const prerollSamples = Math.round((PREROLL_MS / 1000) * VOICE_SAMPLE_RATE)
    const maxUtteranceSamples = Math.round((maxUtteranceMs / 1000) * VOICE_SAMPLE_RATE)
    const minSpeechSamples = Math.round((MIN_SPEECH_MS / 1000) * VOICE_SAMPLE_RATE)

    let disposed = false
    let mic: MicCapture | null = null
    let bridge: RunAnywhereBridge | null = null
    /** 麦克风租约的释放函数；非 null 表示当前持有麦克风 */
    let releaseMicLease: (() => void) | null = null

    /** 端点判定状态 */
    let speaking = false
    let silenceAccum = 0
    let speechAccum = 0
    let utterance: Float32Array[] = []
    let utteranceSamples = 0
    /** 语音开始前的滚动缓冲，保证第一个字不被 VAD 的延迟吃掉 */
    let preroll: Float32Array[] = []
    let prerollTotal = 0
    /** 正在转写时又来一句：不并发识别，等这一句结束后自然继续 */
    let transcribing = false
    let transcribeFailures = 0

    const detector = new VoiceActivityDetector()

    const status = (next: VoiceSessionStatus): void => {
      if (!disposed) {
        callbacksRef.current.onStatusChange?.(next)
      }
    }

    const resetUtterance = (): void => {
      speaking = false
      silenceAccum = 0
      speechAccum = 0
      utterance = []
      utteranceSamples = 0
    }

    const pushPreroll = (frame: Float32Array): void => {
      preroll.push(frame)
      prerollTotal += frame.length
      while (preroll.length > 1 && prerollTotal - preroll[0].length >= prerollSamples) {
        prerollTotal -= preroll[0].length
        preroll.shift()
      }
    }

    /** 一句话结束：送去离线识别，成功后把文本交给上层 */
    const finalizeUtterance = (): void => {
      if (!speaking || transcribing) {
        return
      }
      const total = utteranceSamples
      const chunks = utterance
      const spoken = speechAccum
      resetUtterance()

      // 语音太少 → 当成噪声丢弃，别让 Whisper 对空气编词
      if (spoken < minSpeechSamples || total < minSpeechSamples) {
        return
      }
      const target = bridge
      if (target === null || disposed) {
        return
      }

      transcribing = true
      const audio = concatSamples(chunks, total)
      status('transcribing')

      void (async () => {
        try {
          const result = await target.stt.transcribe(target.audio.float32(audio, VOICE_SAMPLE_RATE), {
            language: language.length > 0 ? language : undefined,
          })
          if (disposed) {
            return
          }
          transcribeFailures = 0
          const text = (result?.text ?? '').trim()
          if (text.length > 0) {
            callbacksRef.current.onFinalTranscript(text)
          }
        } catch (error: unknown) {
          transcribeFailures += 1
          console.error('[voice] 识别失败:', toMessage(error))
          if (transcribeFailures >= MAX_CONSECUTIVE_TRANSCRIBE_FAILURES) {
            transcribeFailures = 0
            callbacksRef.current.onError?.(`语音识别连续失败：${toMessage(error)}`)
          }
        } finally {
          transcribing = false
          status('listening')
        }
      })()
    }

    /** 每块 16 kHz 音频进来：先判 VAD，再推进端点判定 */
    const handleSamples = (samples: Float32Array): void => {
      if (disposed || samples.length === 0) {
        return
      }
      const verdict = detector.evaluate(samples)

      if (!speaking) {
        pushPreroll(samples)
        if (!verdict.speech) {
          return
        }
        // 开口：滚动缓冲当作这句话的开头，并立刻通知上层打断播报
        speaking = true
        silenceAccum = 0
        speechAccum = 0
        utterance = preroll.length > 0 ? preroll.slice() : []
        utteranceSamples = prerollTotal
        callbacksRef.current.onSpeechStart?.()
      }

      utterance.push(samples)
      utteranceSamples += samples.length
      if (verdict.speech) {
        speechAccum += samples.length
        silenceAccum = 0
      } else {
        silenceAccum += samples.length
      }

      if (silenceAccum >= silenceSamples || utteranceSamples >= maxUtteranceSamples) {
        finalizeUtterance()
      }
    }

    const cleanup = (): void => {
      if (mic !== null) {
        mic.stop()
        mic = null
      }
      if (releaseMicLease !== null) {
        const release = releaseMicLease
        releaseMicLease = null
        release()
      }
      resetUtterance()
    }

    const bootstrap = async (): Promise<void> => {
      status('preparing')

      const resolved = await resolveBridge()
      if (disposed) {
        return
      }
      bridge = resolved

      const api: ButlerApi | undefined = window.electronAPI
      if (api === undefined) {
        throw new Error('无法与主进程通信（window.electronAPI 缺失）。')
      }

      const paths = await api.getVoiceRuntimePaths()
      if (disposed) {
        return
      }
      if (paths.voiceModelsDir.length === 0) {
        throw new Error('读取语音模型目录失败，请重启应用后重试。')
      }

      const modelDir = joinModelPath(paths.voiceModelsDir, modelId)
      const inspection = await api.inspectVoiceModel(modelId)
      if (disposed) {
        return
      }
      if (!inspection.ready) {
        // 模型问题单独成一个错误类型：UI 要提示用户去下载，而不是当成麦克风故障
        throw new VoiceModelUnavailableError(
          inspection.message ?? describeModelSetup(modelId, modelDir),
          modelId,
          inspection.dir.length > 0 ? inspection.dir : modelDir,
          inspection,
        )
      }

      // SDK 初始化：baseDir / secureDir 由主进程选在纯 ASCII 路径下
      await resolved.initialize(paths.sdkSecureDir, paths.sdkBaseDir)
      if (disposed) {
        return
      }

      // 模型载入可能花几秒（几百 MB 的 onnx 要读进内存）
      await loadVoiceModel(resolved, modelId, modelDir)
      if (disposed) {
        return
      }

      // 模型就绪之后才打开麦克风：加载期间不该有录音指示灯亮着。
      // 开麦前先领租约 —— 线上引擎若正占着麦克风，这一步会把它同步关掉。
      releaseMicLease = acquireMic('offline', () => {
        // 被别的引擎抢走麦克风：立刻停采集，并把端点状态复位
        cleanup()
      })

      const capture = await startMicCapture({
        onSamples: handleSamples,
        onError: (message: string) => {
          if (!disposed) {
            callbacksRef.current.onError?.(message)
          }
        },
      })
      if (disposed) {
        capture.stop()
        return
      }
      // 拿麦期间被抢了租约：这次采集不该继续存在
      if (currentMicOwner() !== 'offline') {
        capture.stop()
        return
      }
      mic = capture

      status('listening')
      console.info(
        `[voice] 离线语音已就绪（model=${modelId}, mic=${String(capture.inputSampleRate)}Hz → ${String(VOICE_SAMPLE_RATE)}Hz）`,
      )
    }

    void bootstrap().catch((error: unknown) => {
      if (disposed) {
        return
      }
      cleanup()
      status('error')
      callbacksRef.current.onError?.(toMessage(error))
    })

    return () => {
      // 卸载 / 关闭语音：停麦克风。这一步必须无条件执行，否则后台会一直占着
      // 麦克风（Windows 的麦克风使用指示器会一直亮）。
      disposed = true
      cleanup()
      callbacksRef.current.onStatusChange?.('idle')
    }
    // 只在开关或模型配置变化时重建会话；回调通过 ref 读取最新值
  }, [enabled, modelId, language, silenceMs])
}
