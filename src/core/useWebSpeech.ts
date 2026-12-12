/**
 * 线上语音识别引擎（Web Speech API，Sprint 14 恢复）。
 *
 * 与 Sprint 11 的旧实现相比，这里刻意做得更小：
 * - 只封装 `SpeechRecognition` 的生命周期与结果聚合，不碰 TTS、不碰 Zustand；
 * - 所有错误都归类成 `VoiceEngineErrorCode`，`network` 单独处理（这是本构建最常见的失败）；
 * - 麦克风通过 `micLease` 申请，切引擎时能被强制释放。
 *
 * 实测（Electron 45.7.0 / Chromium 156）：`SpeechRecognition` 构造器存在，
 * `start()` 会正常触发 start → audiostart，随后立刻 `error: network` ——
 * Electron 构建不携带 Google 的识别服务凭据。所以这条链路的错误处理不是可选项，
 * 而是它在本应用里的常态：必须给用户一条明确的出路（改用离线引擎），
 * 而不是让麦克风指示灯一直亮着。
 */

import { useEffect, useRef, useState } from 'react'
import { acquireMic } from './micLease'
import type { VoiceEngineError } from './voice.types'

/** Web Speech 的错误码（Chromium 实际会抛的那几个） */
export type WebSpeechErrorCode =
  | 'no-speech'
  | 'aborted'
  | 'audio-capture'
  | 'network'
  | 'not-allowed'
  | 'service-not-allowed'
  | 'language-not-supported'
  | 'bad-grammar'
  | 'unknown'

/** lib.dom 里没有 Chromium 实际暴露的这组 API，这里按用到的部分声明 */
interface RecognitionAlternativeLike {
  transcript: string
  confidence: number
}

interface RecognitionResultLike {
  readonly isFinal: boolean
  readonly length: number
  readonly [index: number]: RecognitionAlternativeLike
}

interface RecognitionResultListLike {
  readonly length: number
  readonly [index: number]: RecognitionResultLike
}

interface RecognitionEventLike extends Event {
  readonly resultIndex: number
  readonly results: RecognitionResultListLike
}

interface RecognitionErrorEventLike extends Event {
  readonly error: WebSpeechErrorCode
  readonly message?: string
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onstart: ((this: SpeechRecognitionLike, event: Event) => void) | null
  onresult: ((this: SpeechRecognitionLike, event: RecognitionEventLike) => void) | null
  onerror: ((this: SpeechRecognitionLike, event: RecognitionErrorEventLike) => void) | null
  onend: ((this: SpeechRecognitionLike, event: Event) => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type RecognitionConstructor = new () => SpeechRecognitionLike

/** 取构造器：Chromium 同时挂 `SpeechRecognition` 与 `webkitSpeechRecognition` */
function getRecognitionCtor(): RecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null
  }
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

/** 当前 Electron/Chromium 构建是否提供在线识别（同步判断，用于按钮置灰） */
export function isWebSpeechSupported(): boolean {
  return getRecognitionCtor() !== null
}

export interface WebSpeechOptions {
  /** 识别语言，例如 zh-CN */
  lang?: string
  onFinalTranscript: (text: string) => void
  onInterimTranscript?: (text: string) => void
  /** 任何有效文字出现（用于 Barge-in） */
  onSpeechStart?: () => void
  onError?: (error: VoiceEngineError) => void
  /** 麦克风是否真的在收音（onstart / onend / onerror 驱动） */
  onListeningChange?: (listening: boolean) => void
}

export interface WebSpeechApi {
  /** 麦克风正在收音 */
  isListening: boolean
  /** 构建是否提供该能力（false 时 start() 会直接报错） */
  isSupported: boolean
  /** 开始连续识别；重复调用安全 */
  start: () => void
  /** 停止并释放麦克风；重复调用安全 */
  stop: () => void
}

/** Chrome 静音后自动 onend 的重启退避 */
const RESTART_DELAY_MS = 400

/** 多段 final 的合并窗口：这段时间内没有新文本才真正交给上层 */
const FINAL_MERGE_MS = 400

/** 同一句 final 重复上报的去重窗口 */
const FINAL_DEDUPE_MS = 1200

/** 连续多少次 network 错误后放弃（一次算抖动，两次就是真的不可用） */
const MAX_NETWORK_RETRIES = 1

const DEFAULT_LANG = 'zh-CN'

function appendFragment(base: string, next: string): string {
  if (base.length === 0) {
    return next
  }
  // 中文直接相连，英文/数字之间补空格
  const needsSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(next)
  return `${base}${needsSpace ? ' ' : ''}${next}`
}

/** 错误码 → 中文提示。network 的文案要直接给用户出路，而不是只报「网络异常」。 */
function describeError(code: WebSpeechErrorCode, fallback: string): VoiceEngineError {
  switch (code) {
    case 'network':
      return {
        code: 'network',
        message:
          '在线语音识别服务不可达。Electron 构建通常不携带 Google 语音服务，或当前网络被拦截（国内常需代理）。' +
          '请到「设置 → 语音识别」改用「离线本地引擎」。',
      }
    case 'not-allowed':
      return {
        code: 'permission',
        message: '麦克风权限被拒绝。请在系统设置中允许本应用访问麦克风后重试。',
      }
    case 'service-not-allowed':
      return {
        code: 'service',
        message: '当前环境禁止使用在线识别服务（Electron 构建常见）。请改用「离线本地引擎」。',
      }
    case 'audio-capture':
      return {
        code: 'permission',
        message: '没有检测到可用的麦克风设备，请检查设备连接后重试。',
      }
    case 'language-not-supported':
      return {
        code: 'unsupported',
        message: '在线识别不支持当前语言，请在设置里换成 zh-CN 或改用离线引擎。',
      }
    default:
      return {
        code: 'unknown',
        message: fallback.length > 0 ? `在线识别出错：${fallback}` : '在线识别发生未知错误。',
      }
  }
}

/** 这些错误不该自动重启：重启只会把同一条错误再抛一次 */
function isFatal(code: WebSpeechErrorCode): boolean {
  return (
    code === 'not-allowed' ||
    code === 'service-not-allowed' ||
    code === 'audio-capture' ||
    code === 'language-not-supported'
  )
}

export function useWebSpeech(options: WebSpeechOptions): WebSpeechApi {
  const callbacksRef = useRef<WebSpeechOptions>(options)
  callbacksRef.current = options

  const isSupported = isWebSpeechSupported()
  const lang = options.lang !== undefined && options.lang.length > 0 ? options.lang : DEFAULT_LANG

  /** 用户意图：true = 希望一直听着（onend 后自动重启） */
  const armedRef = useRef(false)
  const [armed, setArmed] = useState(false)
  const [isListening, setIsListening] = useState(false)
  /** 与 isListening 同步的 ref：setState 的更新函数里不能做副作用，靠它去重 */
  const listeningRef = useRef(false)

  useEffect(() => {
    if (!armed) {
      return
    }

    const Ctor = getRecognitionCtor()
    if (Ctor === null) {
      setArmed(false)
      armedRef.current = false
      callbacksRef.current.onError?.({
        code: 'unsupported',
        message: '当前 Electron 构建没有提供 Web Speech 识别能力，请改用「离线本地引擎」。',
      })
      return
    }
    // TS 不会把 const 的空值窄化带进下面的闭包，这里显式取一个非空别名
    const Constructor: RecognitionConstructor = Ctor

    let disposed = false
    let instance: SpeechRecognitionLike | null = null
    let restartTimer: number | null = null
    let mergeTimer: number | null = null
    /**
     * 被外部（麦克风租约）强制释放时置位：onend 不再自动重启，避免把麦克风抢回来。
     * 注意它只该由「别人抢走」触发 —— 自己收尾时释放租约不能置位，否则
     * 一次正常的 onend 会把自己永久锁死（实测踩过：network 重试后再也不重启）。
     */
    let revoked = false
    /** 正在自己调用 releaseMic，用来区分别人抢和自己放手 */
    let releasingSelf = false
    let pendingFinal = ''
    let lastFinalText = ''
    let lastFinalAt = 0
    /** 连续 network 失败次数：不在 onstart 里清零，否则每次重试都重新获得预算 → 死循环 */
    let networkFailures = 0
    let releaseMic: (() => void) | null = null

    const clearMergeTimer = (): void => {
      if (mergeTimer !== null) {
        window.clearTimeout(mergeTimer)
        mergeTimer = null
      }
    }

    const flushPending = (): void => {
      clearMergeTimer()
      const text = pendingFinal.trim()
      pendingFinal = ''
      if (text.length > 0) {
        callbacksRef.current.onFinalTranscript(text)
      }
    }

    const scheduleMerge = (): void => {
      clearMergeTimer()
      mergeTimer = window.setTimeout(() => {
        mergeTimer = null
        flushPending()
      }, FINAL_MERGE_MS)
    }

    const setListening = (next: boolean): void => {
      if (listeningRef.current === next) {
        return
      }
      listeningRef.current = next
      setIsListening(next)
      callbacksRef.current.onListeningChange?.(next)
    }

    const scheduleRestart = (): void => {
      if (disposed || revoked || !armedRef.current || restartTimer !== null) {
        return
      }
      restartTimer = window.setTimeout(() => {
        restartTimer = null
        if (!disposed && !revoked && armedRef.current) {
          startInstance()
        }
      }, RESTART_DELAY_MS)
    }

    const fail = (error: VoiceEngineError, fatal: boolean): void => {
      callbacksRef.current.onError?.(error)
      if (fatal) {
        // 致命错误直接收摊：不能让用户看着亮着的麦克风指示灯等一个永不来的结果
        armedRef.current = false
        setArmed(false)
      } else {
        scheduleRestart()
      }
    }

    function startInstance(): void {
      if (disposed || revoked) {
        return
      }
      if (instance !== null) {
        return
      }

      let recognition: SpeechRecognitionLike
      try {
        recognition = new Constructor()
      } catch (error: unknown) {
        fail(
          {
            code: 'unknown',
            message: `在线识别初始化失败：${error instanceof Error ? error.message : String(error)}`,
          },
          true,
        )
        return
      }

      instance = recognition
      recognition.lang = lang
      recognition.continuous = true
      recognition.interimResults = true
      recognition.maxAlternatives = 1

      // 麦克风租约：拿到即意味着另一个引擎的麦克风被同步释放
      releaseMic = acquireMic('online', () => {
        // 自己收尾时 lease 也会回调这里，那种情况不该 abort / 不该锁死重启
        if (releasingSelf) {
          return
        }
        revoked = true
        try {
          recognition.abort()
        } catch {
          // 已经结束的实例 abort 会抛 InvalidStateError，忽略
        }
      })

      /** 释放租约（幂等）：先标记「是自己放手」，避免被当成外部抢占 */
      const releaseLease = (): void => {
        if (releaseMic === null) {
          return
        }
        const release = releaseMic
        releaseMic = null
        releasingSelf = true
        try {
          release()
        } finally {
          releasingSelf = false
        }
      }

      recognition.onstart = () => {
        console.info('[voice:online] 开始收音')
        setListening(true)
      }

      recognition.onresult = (event: RecognitionEventLike) => {
        // 真的识别出东西了，说明服务端可达：清空 network 预算
        networkFailures = 0

        let interim = ''
        let finalText = ''

        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index]
          const transcript = result[0]?.transcript?.trim() ?? ''
          if (transcript.length === 0) {
            continue
          }
          if (result.isFinal) {
            finalText = appendFragment(finalText, transcript)
          } else {
            interim = appendFragment(interim, transcript)
          }
        }

        if (interim.length > 0) {
          callbacksRef.current.onInterimTranscript?.(interim)
          callbacksRef.current.onSpeechStart?.()
          if (pendingFinal.length > 0) {
            scheduleMerge()
          }
        }

        if (finalText.length > 0) {
          const now = Date.now()
          if (finalText === lastFinalText && now - lastFinalAt < FINAL_DEDUPE_MS) {
            return
          }
          lastFinalText = finalText
          lastFinalAt = now

          callbacksRef.current.onInterimTranscript?.('')
          callbacksRef.current.onSpeechStart?.()
          pendingFinal = appendFragment(pendingFinal, finalText)
          // 不立刻发送：Chrome 常把一句话拆成两段 final，400ms 内没有新文本再合并发出
          scheduleMerge()
        }
      }

      recognition.onerror = (event: RecognitionErrorEventLike) => {
        const code = event.error
        // no-speech / aborted 是连续监听里的常态，交给 onend 重启
        if (code === 'no-speech' || code === 'aborted') {
          return
        }

        if (code === 'network' && networkFailures < MAX_NETWORK_RETRIES) {
          networkFailures += 1
          console.warn(`[voice:online] network 抖动，重试第 ${String(networkFailures)} 次`)
          return
        }

        console.error('[voice:online] 识别错误:', code, event.message ?? '')
        fail(describeError(code, event.message ?? ''), isFatal(code) || code === 'network')
      }

      recognition.onend = () => {
        setListening(false)
        // 自然结束：先把攒着的 final 发出去，再按需重启
        flushPending()
        if (instance === recognition) {
          instance = null
        }
        releaseLease()
        if (!disposed && !revoked && armedRef.current) {
          console.info('[voice:online] 会话结束，准备重连')
          scheduleRestart()
        }
      }

      try {
        recognition.start()
      } catch (error: unknown) {
        // 已在运行（InvalidStateError）等情况：保留实例，等 onend 收尾
        console.warn(
          '[voice:online] start 失败:',
          error instanceof Error ? error.message : String(error),
        )
        if (instance === recognition) {
          instance = null
        }
        releaseLease()
        scheduleRestart()
      }
    }

    startInstance()

    return () => {
      disposed = true
      clearMergeTimer()
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer)
        restartTimer = null
      }
      pendingFinal = ''
      const current = instance
      instance = null
      if (current !== null) {
        current.onstart = null
        current.onresult = null
        current.onerror = null
        current.onend = null
        try {
          current.abort()
        } catch {
          // 同上，忽略
        }
      }
      if (releaseMic !== null) {
        const release = releaseMic
        releaseMic = null
        releasingSelf = true
        try {
          release()
        } finally {
          releasingSelf = false
        }
      }
      setListening(false)
      listeningRef.current = false
    }
  }, [armed, lang])

  return {
    isListening,
    isSupported,
    start: () => {
      if (armedRef.current) {
        return
      }
      armedRef.current = true
      setArmed(true)
    },
    stop: () => {
      // 先把意图置空，再让 effect 的 cleanup 去 abort：顺序反了会触发一次重启
      armedRef.current = false
      setArmed(false)
    },
  }
}
