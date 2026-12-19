/**
 * TTS 服务（Sprint 11）。
 *
 * 基于浏览器 speechSynthesis，不依赖任何网络 TTS。
 *
 * 设计要点：
 * 1. 长文本按中文句号 / 问号 / 分号切句，再对超长句按逗号硬切，
 *    避免 Chromium 对超长 utterance 出现的「只播前几句就卡住」问题；
 * 2. 队列化：流式回复每凑出一句就 enqueue，句与句之间自然衔接；
 * 3. stop() 会取消浏览器当前发声、清空队列、并使所有在途回调失效（generation 锁），
 *    是 Barge-in 的唯一入口；
 * 4. 中文音色优先挑 Microsoft Xiaoxiao / Yaoyao / Huihui 等，找不到再退回任意 zh-CN。
 */

const DEFAULT_LANG = 'zh-CN'

/** 单句上限：超过就按逗号再切，防止 Chromium 长句卡顿 */
const MAX_CHUNK_LENGTH = 80

/** onboundary 口型脉冲：每个词边界把嘴张到 0.6，再在 110ms 内衰减回 0 */
const MOUTH_PULSE_VALUE = 0.6
const MOUTH_PULSE_DECAY_MS = 110

/** 首个 boundary 迟迟不来时，多久后启用兜底波动 */
const MOUTH_FALLBACK_GRACE_MS = 300
const MOUTH_FALLBACK_INTERVAL_MS = 120

/** 音色偏好：Edge/Windows 上 Xiaoxiao 最自然，其次 Yaoyao/Huihui/Tingting */
const VOICE_PREFERENCES: ReadonlyArray<RegExp> = [
  /xiaoxiao/i,
  /xiaoyi/i,
  /yunxi/i,
  /yaoyao/i,
  /huihui/i,
  /tingting/i,
  /kangkang/i,
  /chinese/i,
  /中文/i,
  /普通话/i,
]

let cachedVoice: SpeechSynthesisVoice | null = null
let voicesListenerBound = false
/** 角色专属音色（SpeechSynthesisVoice.name）；空表示自动挑选 */
let preferredVoiceName: string | null = null

function getSynthesis(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null
  }
  return window.speechSynthesis
}

function ensureVoicesListener(): void {
  const synthesis = getSynthesis()
  if (synthesis === null || voicesListenerBound) {
    return
  }
  voicesListenerBound = true
  // Chromium 的 getVoices() 首次经常是空数组，voiceschanged 后再选
  synthesis.addEventListener('voiceschanged', () => {
    cachedVoice = null
    pickVoice()
  })
}

function pickVoice(): SpeechSynthesisVoice | null {
  const synthesis = getSynthesis()
  if (synthesis === null) {
    return null
  }
  const voices = synthesis.getVoices()
  if (voices.length === 0) {
    return null
  }

  const chineseVoices = voices.filter(
    (voice) => voice.lang.toLowerCase().startsWith('zh') || /chinese|中文|普通话/i.test(voice.name),
  )
  const pool = chineseVoices.length > 0 ? chineseVoices : voices

  // 角色音色优先：先精确匹配，再按名称包含匹配；不存在时回落到自动偏好
  const preferred = preferredVoiceName
  if (preferred !== null) {
    const exact = voices.find((voice) => voice.name === preferred)
    if (exact !== undefined) {
      cachedVoice = exact
      return exact
    }
    const fuzzy = voices.find((voice) =>
      voice.name.toLowerCase().includes(preferred.toLowerCase()),
    )
    if (fuzzy !== undefined) {
      cachedVoice = fuzzy
      return fuzzy
    }
  }

  for (const pattern of VOICE_PREFERENCES) {
    const match = pool.find((voice) => pattern.test(voice.name))
    if (match !== undefined) {
      cachedVoice = match
      return match
    }
  }

  cachedVoice = pool[0] ?? null
  return cachedVoice
}

/** 设置当前角色的音色；传 null/空串恢复自动选择 */
export function setPreferredVoice(name: string | null): void {
  const next = typeof name === 'string' && name.trim().length > 0 ? name.trim() : null
  if (preferredVoiceName === next) {
    return
  }
  preferredVoiceName = next
  cachedVoice = null
  ensureVoicesListener()
  pickVoice()
}

export function getPreferredVoice(): string | null {
  return preferredVoiceName
}

export interface TtsVoiceOption {
  name: string
  lang: string
}

/** 设置面板/角色管理用：列出系统可用音色 */
export function listTtsVoices(): TtsVoiceOption[] {
  const synthesis = getSynthesis()
  if (synthesis === null) {
    return []
  }
  return synthesis.getVoices().map((voice) => ({ name: voice.name, lang: voice.lang }))
}

/** 把长句按逗号/空格拆成不超过 MAX_CHUNK_LENGTH 的段 */
function splitLongSentence(sentence: string): string[] {
  if (sentence.length <= MAX_CHUNK_LENGTH) {
    return [sentence]
  }

  const pieces: string[] = []
  let buffer = ''

  for (const char of sentence) {
    buffer += char
    if (buffer.length < MAX_CHUNK_LENGTH) {
      continue
    }
    const cut = Math.max(
      buffer.lastIndexOf('，'),
      buffer.lastIndexOf(','),
      buffer.lastIndexOf('、'),
      buffer.lastIndexOf(' '),
    )
    if (cut > MAX_CHUNK_LENGTH / 2) {
      pieces.push(buffer.slice(0, cut + 1).trim())
      buffer = buffer.slice(cut + 1)
    } else {
      pieces.push(buffer.trim())
      buffer = ''
    }
  }

  if (buffer.trim().length > 0) {
    pieces.push(buffer.trim())
  }
  return pieces.filter((piece) => piece.length > 0)
}

/**
 * 切句：中文标点为主，英文问号/感叹号也收。
 * 换行视为强断句，避免一次性读一大段。
 */
export function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim()
  if (normalized.length === 0) {
    return []
  }

  const endings = new Set(['。', '！', '？', '!', '?', '；', ';', '\n'])
  const sentences: string[] = []
  let start = 0

  for (let index = 0; index < normalized.length; index += 1) {
    if (!endings.has(normalized[index])) {
      continue
    }
    const sentence = normalized.slice(start, index + 1).trim()
    if (sentence.length > 0) {
      sentences.push(...splitLongSentence(sentence))
    }
    start = index + 1
  }

  const tail = normalized.slice(start).trim()
  if (tail.length > 0) {
    sentences.push(...splitLongSentence(tail))
  }
  return sentences
}

export function isTtsSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance === 'function'
  )
}

/**
 * TTS 口型驱动器。
 *
 * 方案 A：优先用 SpeechSynthesisUtterance.onboundary。每个词边界触发一次短脉冲
 * （0.6 → 0，110ms 内用 rAF 衰减），比随机波动更贴近实际发音节奏。
 *
 * 方案 B：部分浏览器/音色不触发 boundary。utterance 开始后 300ms 仍没收到第一个
 * boundary，就启用 120ms 定时器做正弦波动（0.12~0.62），任何 boundary 到来都会
 * 立即停掉兜底。
 *
 * 生命周期：每个 utterance 开始/结束、stop()、TTS 服务卸载都会清理 rAF 与定时器，
 * 并强制把嘴型归零，绝不留悬空回调。
 */
class TtsMouthDriver {
  private graceTimer: number | null = null
  private fallbackTimer: number | null = null
  private frameId: number | null = null
  private phase = 0
  private active = false

  /** 新的 utterance 开始：重置计时器，等 boundary 或 300ms 后走兜底 */
  beginUtterance(): void {
    this.clearAll()
    this.active = true
    this.phase = 0

    this.graceTimer = window.setTimeout(() => {
      this.graceTimer = null
      if (this.active) {
        this.startFallback()
      }
    }, MOUTH_FALLBACK_GRACE_MS)
  }

  /** 收到词边界：关掉兜底，打一个短脉冲 */
  onBoundary(): void {
    if (!this.active) {
      return
    }
    this.clearFallback()
    this.startPulse()
  }

  /** utterance 正常结束/出错：停掉所有动画并归零 */
  endUtterance(): void {
    this.active = false
    this.clearAll()
    this.setMouth(0)
  }

  /** stop()/Barge-in 用：与 endUtterance 相同，但语义更明确 */
  reset(): void {
    this.endUtterance()
  }

  private startFallback(): void {
    if (!this.active || this.fallbackTimer !== null) {
      return
    }
    this.fallbackTimer = window.setInterval(() => {
      if (!this.active) {
        this.clearFallback()
        return
      }
      this.phase += 0.9
      const wave = 0.5 + 0.5 * Math.sin(this.phase)
      this.setMouth(0.12 + 0.5 * wave)
    }, MOUTH_FALLBACK_INTERVAL_MS)
  }

  private startPulse(): void {
    this.clearPulse()
    const startedAt = performance.now()

    const tick = (now: number): void => {
      if (!this.active) {
        return
      }
      const elapsed = now - startedAt
      if (elapsed >= MOUTH_PULSE_DECAY_MS) {
        this.frameId = null
        this.setMouth(0)
        return
      }
      const progress = elapsed / MOUTH_PULSE_DECAY_MS
      this.setMouth(MOUTH_PULSE_VALUE * (1 - progress))
      this.frameId = this.requestFrame(tick)
    }

    this.frameId = this.requestFrame(tick)
  }

  private requestFrame(callback: FrameRequestCallback): number {
    if (typeof window.requestAnimationFrame === 'function') {
      return window.requestAnimationFrame(callback)
    }
    return window.setTimeout(() => {
      callback(performance.now())
    }, 16)
  }

  private cancelFrame(frameId: number): void {
    if (typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(frameId)
    } else {
      window.clearTimeout(frameId)
    }
  }

  private clearPulse(): void {
    if (this.frameId !== null) {
      this.cancelFrame(this.frameId)
      this.frameId = null
    }
  }

  private clearFallback(): void {
    if (this.graceTimer !== null) {
      window.clearTimeout(this.graceTimer)
      this.graceTimer = null
    }
    if (this.fallbackTimer !== null) {
      window.clearInterval(this.fallbackTimer)
      this.fallbackTimer = null
    }
  }

  private clearAll(): void {
    this.clearFallback()
    this.clearPulse()
  }

  private setMouth(value: number): void {
    if (typeof window === 'undefined') {
      return
    }

    // 2D / 3D 共用同一份 TTS 音量：两个入口互不依赖，谁存在就驱动谁。
    const live2d = window.playLive2D
    if (live2d !== undefined) {
      try {
        live2d.setMouthOpen(value)
      } catch {
        // Live2D 正在销毁等极端情况：口型失败不能影响 TTS 主流程
      }
    }

    const three = window.play3DMouthOpen
    if (three !== undefined) {
      try {
        three(value)
      } catch {
        // 3D 模型未就绪 / expression 缺失：静默降级
      }
    }
  }
}

class TtsService {
  private queue: string[] = []
  private speaking = false
  private generation = 0
  private onDrained: (() => void) | null = null
  private mouth = new TtsMouthDriver()
  /** 静默模式闸门（Batch B）：进入时停止当前播报并拒绝后续 speak，直到解除 */
  private muted = false

  /** 是否有声音正在播 / 队列里还有句子 */
  get isSpeaking(): boolean {
    return this.speaking || this.queue.length > 0
  }

  /** 静默/恢复；进入静默会立即 stop()，后续 speak 直接忽略（onEnd 仍异步回调避免调用方卡住） */
  setMuted(muted: boolean): void {
    if (this.muted === muted) {
      return
    }
    this.muted = muted
    if (muted) {
      this.stop()
    }
  }

  /**
   * 追加一段文本到播报队列。
   *
   * @param text 要播报的文本；空字符串只用于注册 onEnd
   * @param onEnd 整个队列播完后的回调（后一次调用会覆盖前一次）
   */
  speak(text: string, onEnd?: () => void): void {
    if (this.muted) {
      if (onEnd !== undefined) {
        queueMicrotask(onEnd)
      }
      return
    }

    ensureVoicesListener()
    const synthesis = getSynthesis()

    if (synthesis === null) {
      this.mouth.reset()
      if (onEnd !== undefined) {
        queueMicrotask(onEnd)
      }
      return
    }

    if (onEnd !== undefined) {
      this.onDrained = onEnd
    }

    const chunks = splitIntoSentences(text)
    if (chunks.length === 0) {
      if (!this.speaking && this.queue.length === 0) {
        this.drain()
      }
      return
    }

    this.queue.push(...chunks)
    if (!this.speaking) {
      this.pump()
    }
  }

  /** 立刻停止发声并清空队列；所有在途 onend/onerror 都会因 generation 失配被忽略 */
  stop(): void {
    this.generation += 1
    this.queue = []
    this.onDrained = null
    this.speaking = false
    // Barge-in 的第一优先级：先闭嘴，再取消浏览器发音
    this.mouth.reset()

    const synthesis = getSynthesis()
    if (synthesis === null) {
      return
    }
    try {
      synthesis.cancel()
    } catch (error: unknown) {
      console.warn('[tts] cancel 失败:', error instanceof Error ? error.message : String(error))
    }
  }

  private pump(): void {
    const synthesis = getSynthesis()
    if (synthesis === null) {
      this.drain()
      return
    }

    const next = this.queue.shift()
    if (next === undefined) {
      this.drain()
      return
    }

    const generation = this.generation
    const utterance = new SpeechSynthesisUtterance(next)
    utterance.lang = DEFAULT_LANG
    utterance.rate = 1.05
    utterance.pitch = 1
    utterance.volume = 1

    const voice = cachedVoice ?? pickVoice()
    if (voice !== null) {
      utterance.voice = voice
    }

    utterance.onend = () => {
      if (generation !== this.generation) {
        return
      }
      this.mouth.endUtterance()
      this.speaking = false
      this.pump()
    }

    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      if (generation !== this.generation) {
        return
      }
      // interrupted / canceled 通常是我们主动 stop()，generation 已变，走不到这里
      if (event.error !== 'interrupted' && event.error !== 'canceled') {
        console.warn('[tts] 播报失败:', event.error)
      }
      this.mouth.endUtterance()
      this.speaking = false
      this.pump()
    }

    // 词边界：方案 A 的脉冲口型；没有 boundary 时由驱动器 300ms 后切兜底波动
    utterance.onboundary = () => {
      if (generation !== this.generation) {
        return
      }
      this.mouth.onBoundary()
    }

    this.speaking = true
    this.mouth.beginUtterance()

    try {
      synthesis.speak(utterance)
    } catch (error: unknown) {
      console.warn('[tts] speak 调用失败:', error instanceof Error ? error.message : String(error))
      this.mouth.endUtterance()
      this.speaking = false
      this.pump()
    }
  }

  private drain(): void {
    this.mouth.endUtterance()
    this.speaking = false
    const callback = this.onDrained
    this.onDrained = null
    if (callback !== null) {
      // 用微任务避免在 speechSynthesis 回调栈里同步触发 React setState 链
      queueMicrotask(callback)
    }
  }
}

export const ttsService = new TtsService()
