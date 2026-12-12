/**
 * 口型同步算法（Sprint 3.4）。
 *
 * 纯算法模块：不 import React、不碰 PixiJS、不引用任何 Live2D 模型实例。
 * 它只负责一件事——把 `HTMLAudioElement` 正在播放的声音，转成一串 0.0~1.0 的
 * 数字，通过回调吐给调用方。调用方拿这些数字去驱动 `ParamMouthOpenY`，
 * 或者先存起来、等模型就绪后再消费，都跟本模块无关。
 *
 * 这样分层的原因：Sprint 4.4 的流式语音、Sprint 5.1 的动作注入都可能换播放器实现，
 * 算法本身不该跟着重写。
 */

/** 默认参数：fftSize 越大频率分辨率越高，但我们只用时域波形，512 足够且开销极小 */
const DEFAULT_FFT_SIZE = 512

/**
 * 响度增益。正常人声的 RMS 大约落在 0.05~0.2 之间，
 * 直接当 0~1 用的话嘴张开的幅度只有两成，看起来像含着一口水。
 * 乘 3.2 后普通说话能推到 0.16~0.64，喊话时才会顶到 1。
 */
const DEFAULT_GAIN = 3.2

/** 噪声底：低于这个 RMS 直接判为静音，否则底噪会让嘴巴持续微颤 */
const DEFAULT_NOISE_FLOOR = 0.012

/** 张嘴时间常数（ms）：攻击要快，否则口型跟不上爆破音 */
const ATTACK_TAU_MS = 40

/** 闭嘴时间常数（ms）：释放要慢，避免每帧上下跳变成抽搐 */
const RELEASE_TAU_MS = 120

/**
 * 闭嘴死区：目标为静音且当前开合度低于此值时直接归零。
 * 指数衰减永远逼近但不等于 0，不设这个死区的话说完话要拖近 1 秒嘴巴才完全闭合。
 */
const CLOSE_THRESHOLD = 0.02

/**
 * 当前存活的口型同步器（Sprint 7.1）。
 *
 * 系统休眠时没有一个「全局的音频管理器」可以调用，所以这里维护一个注册表，
 * 让 App 在收到 system-sleep 时能一次性停掉所有正在跑的音频分析。
 */
const activeHandles = new Set<LipSyncHandle>()

/**
 * 已绑定过 AudioContext 的 audio 元素。
 *
 * 平台限制：同一个 HTMLMediaElement 只能 createMediaElementSource 一次，
 * 第二次会抛 InvalidStateError —— 而且这个绑定是「终身」的，即使 AudioContext
 * 已经被 close() 也不会解除。所以这里必须记账，把平台的 DOMException
 * 转化成一句人能看懂的报错。
 */
const boundElements = new WeakMap<HTMLAudioElement, AudioContext>()

/** AudioContext 在旧版 Chromium 中是 webkit 前缀版本，只为兼容而声明，现代 Electron 用不到 */
declare global {
  interface Window {
    webkitAudioContext?: typeof AudioContext
  }
}

export interface LipSyncOptions {
  /** 分析窗大小，必须是 2 的幂；默认 512 */
  fftSize?: number
  /** 响度增益，默认 3.2 */
  gain?: number
  /** 噪声底，默认 0.012 */
  noiseFloor?: number
}

export interface LipSyncHandle {
  /** 停止分析并释放全部音频资源；重复调用安全 */
  stop: () => void
  /** 读取当前平滑后的口型开合度（0~1），便于外部调试 */
  getVolume: () => number
  /** 是否仍在运行 */
  isRunning: () => boolean
}

type AudioContextCtor = typeof AudioContext

/** 取可用的 AudioContext 构造器；拿不到就返回 null，由调用方决定如何降级 */
function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window.AudioContext === 'function') {
    return window.AudioContext
  }
  const legacy = window.webkitAudioContext
  return typeof legacy === 'function' ? legacy : null
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 计算时域波形的 RMS（均方根），输出 0.0~1.0。
 *
 * `getByteTimeDomainData` 给的是 0~255 的无符号字节，128 代表静音零点，
 * 所以要先把每个采样拉回 -1.0~1.0 再求均方根，否则静音会被算成 0.5。
 */
export function computeRms(data: Uint8Array): number {
  if (data.length === 0) {
    return 0
  }

  let sumOfSquares = 0
  for (let i = 0; i < data.length; i += 1) {
    const centered = (data[i] - 128) / 128
    sumOfSquares += centered * centered
  }

  return Math.sqrt(sumOfSquares / data.length)
}

/**
 * 把 RMS 映射成口型开合度：先掐掉噪声底，再按增益拉伸，最后夹到 0~1。
 * 之所以不是简单 `rms * gain`，是因为静音时 RMS 并不为 0（麦克风/解码底噪），
 * 不设门限的话模型在没人说话时也会一直微张。
 */
export function rmsToVolume(
  rms: number,
  gain: number = DEFAULT_GAIN,
  noiseFloor: number = DEFAULT_NOISE_FLOOR,
): number {
  if (!Number.isFinite(rms) || rms <= noiseFloor) {
    return 0
  }
  const normalized = (rms - noiseFloor) / (1 - noiseFloor)
  return Math.min(1, Math.max(0, normalized * gain))
}

/**
 * 指数平滑系数。用「时间常数 + 实际帧间隔」而不是写死的每帧系数，
 * 因为显示器可能是 60Hz / 144Hz / 掉帧，写死系数会让口型速度随刷新率变化。
 *
 * @returns 0.0~1.0 的插值权重
 */
export function smoothingAlpha(deltaMs: number, tauMs: number): number {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0 || tauMs <= 0) {
    return 1
  }
  return 1 - Math.exp(-deltaMs / tauMs)
}

/**
 * 创建口型同步器。
 *
 * @param audio 正在播放的 audio 元素（同一元素全生命周期只能绑定一次）
 * @param onVolumeUpdate 每帧回调，参数是 0.0~1.0 的平滑音量
 * @throws 当环境不支持 Web Audio，或该 audio 元素已被绑定过时会抛错
 */
export function createLipSync(
  audio: HTMLAudioElement,
  onVolumeUpdate: (volume: number) => void,
  options: LipSyncOptions = {},
): LipSyncHandle {
  const fftSize = options.fftSize ?? DEFAULT_FFT_SIZE
  const gain = options.gain ?? DEFAULT_GAIN
  const noiseFloor = options.noiseFloor ?? DEFAULT_NOISE_FLOOR

  const AudioCtor = resolveAudioContextCtor()
  if (AudioCtor === null) {
    throw new Error('[voiceService] 当前环境不支持 Web Audio API，无法做口型同步')
  }

  const bound = boundElements.get(audio)
  if (bound !== undefined) {
    throw new Error(
      '[voiceService] 该 audio 元素已绑定过 AudioContext，而浏览器不允许重复创建 MediaElementSource。' +
        '请改用一个新的 <audio> 元素，或让本次会话的 LipSync 实例长期存活、只在退出时 stop()。',
    )
  }

  const context = new AudioCtor()

  let source: MediaElementAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  // 显式写成 Uint8Array<ArrayBuffer>：TS 5.7+ 起 Uint8Array 带泛型参数，
  // 缺省是 ArrayBufferLike，而 getByteTimeDomainData 只接受 ArrayBuffer 版本
  let buffer: Uint8Array<ArrayBuffer> | null = null
  let rafId: number | null = null
  let stopped = false
  let smoothed = 0
  let lastTimestamp = 0

  try {
    source = context.createMediaElementSource(audio)
    analyser = context.createAnalyser()
    analyser.fftSize = fftSize
    // 稍微平滑一下时域数据，避免单帧尖峰直接把嘴顶到最大
    analyser.smoothingTimeConstant = 0.5

    source.connect(analyser)
    // 必须接到 destination，否则音频被 MediaElementSource 截走后就没有输出了
    analyser.connect(context.destination)

    buffer = new Uint8Array(analyser.fftSize)
    boundElements.set(audio, context)
  } catch (setupError: unknown) {
    // 半途失败也要把 context 关掉，否则会留下一个永不释放的 AudioContext
    void context.close().catch((closeError: unknown) => {
      console.error('[voiceService] setup 失败后关闭 AudioContext 也失败了:', toMessage(closeError))
    })
    throw new Error(`[voiceService] 音频节点初始化失败：${toMessage(setupError)}`)
  }

  // 自动播放策略下 AudioContext 初始可能是 suspended，不 resume 的话 analyser 永远是静音
  void context.resume().catch((resumeError: unknown) => {
    console.error('[voiceService] AudioContext.resume 失败:', toMessage(resumeError))
  })

  const tick = (timestamp: number): void => {
    if (stopped || analyser === null || buffer === null) {
      return
    }

    analyser.getByteTimeDomainData(buffer)

    const target = rmsToVolume(computeRms(buffer), gain, noiseFloor)
    // 首帧没有上一帧参照，给一个 16ms 的默认值，避免第一帧直接跳变
    const deltaMs = lastTimestamp === 0 ? 16 : Math.min(64, timestamp - lastTimestamp)
    lastTimestamp = timestamp

    const tauMs = target > smoothed ? ATTACK_TAU_MS : RELEASE_TAU_MS
    smoothed += (target - smoothed) * smoothingAlpha(deltaMs, tauMs)

    // 静音收尾的硬着陆：指数衰减理论上永远到不了 0，若只留 0.001 的死区，
    // 说完话后要拖近 1 秒才归零。0.02 以下的口型开合在画面上完全看不出来，
    // 直接归零既省掉这段无意义的尾巴，也避免 ParamMouthOpenY 长期停在 1~2。
    if (target === 0 && smoothed < CLOSE_THRESHOLD) {
      smoothed = 0
    }

    try {
      onVolumeUpdate(smoothed)
    } catch (callbackError: unknown) {
      // 回调抛错不能打断 rAF 循环，否则口型会永久卡在最后一次的值
      console.error('[voiceService] onVolumeUpdate 回调抛错:', toMessage(callbackError))
    }

    rafId = requestAnimationFrame(tick)
  }

  rafId = requestAnimationFrame(tick)

  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true

    // 从注册表摘掉，避免 stopAllLipSync 反复操作已停的实例
    activeHandles.delete(handle)

    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }

    try {
      source?.disconnect()
    } catch (disconnectError: unknown) {
      console.error('[voiceService] source.disconnect 失败:', toMessage(disconnectError))
    }

    try {
      analyser?.disconnect()
    } catch (disconnectError: unknown) {
      console.error('[voiceService] analyser.disconnect 失败:', toMessage(disconnectError))
    }

    source = null
    analyser = null
    buffer = null

    void context.close().catch((closeError: unknown) => {
      console.error('[voiceService] AudioContext.close 失败:', toMessage(closeError))
    })
  }

  const handle: LipSyncHandle = {
    stop,
    getVolume: () => smoothed,
    isRunning: () => !stopped,
  }

  activeHandles.add(handle)
  return handle
}

/**
 * 停止所有正在运行的口型同步（Sprint 7.1：休眠时调用）。
 *
 * 注意：它会连带关闭各自的 AudioContext，而 AudioContext 一旦 close 就无法复用、
 * 对应的 <audio> 元素也不能再 createMediaElementSource（见 boundElements 的注释）。
 * 所以调用方应在「真正长时间停顿」时用它（休眠），而不是每次暂停播放。
 */
export function stopAllLipSync(): void {
  const handles = [...activeHandles]
  activeHandles.clear()
  for (const handle of handles) {
    try {
      handle.stop()
    } catch (error: unknown) {
      console.error('[voiceService] 停止口型同步失败:', toMessage(error))
    }
  }
}
