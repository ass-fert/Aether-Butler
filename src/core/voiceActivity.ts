/**
 * 本地语音活动检测（VAD，Sprint 13）。
 *
 * 为什么不用 SDK 的 `vad` 命名空间：0.20.31 的 sherpa VAD 在本 SDK 的
 * 「渲染进程 → utility 宿主」RPC 路径上是坏的 —— `vad.detect()` 与
 * `vad.openStream()` 都会立刻回一个 failed 事件
 * （code 804: "Cannot read properties of undefined (reading 'then')"），
 * 而在主进程内直接调用原生后端是正常的。既然每一帧都要走一次 RPC 才能问
 * 「这 30 ms 有没有人说话」，干脆在渲染进程里本地判 —— 延迟更低，
 * 也不用把 16 kHz 音频逐帧搬过 MessagePort。
 *
 * 算法是经典的「自适应噪声底 + 双门限」：
 * 1. 安静时让噪声底缓慢跟随环境（指数滑动平均），空调/风扇的底噪不会一直被当成人声；
 * 2. 语音门限 = max(绝对门限, 噪声底 × 倍数)，安静房间能听到小声说话，
 *    嘈杂环境也不会一直自激；
 * 3. 用「连续 N 个块」而不是单块判定，避免键盘声、关门声这种瞬时尖峰触发断句。
 */

export interface VoiceActivityOptions {
  /** 绝对能量门限（RMS）。默认 0.012 ≈ -38 dBFS，正常人声远高于此 */
  minRms?: number
  /** 门限相对噪声底的倍数。默认 2.6 */
  noiseRatio?: number
  /** 连续多少个「有语音」的块才判定开口。默认 1（块长约 85 ms） */
  onsetChunks?: number
  /** 噪声底自适应速度：越小越稳定，越大越跟手。默认 0.06 */
  adaptRate?: number
}

export interface VoiceActivityVerdict {
  /** 这一块是否有人声 */
  speech: boolean
  /** 这一块的 RMS，便于调试/画音量条 */
  rms: number
  /** 当前使用的门限，便于排查「为什么没反应」 */
  threshold: number
}

const DEFAULT_MIN_RMS = 0.012
const DEFAULT_NOISE_RATIO = 2.6
const DEFAULT_ONSET_CHUNKS = 1
const DEFAULT_ADAPT_RATE = 0.06

/** 噪声底初值：桌面环境的安静底噪大致在这个量级 */
const INITIAL_NOISE_FLOOR = 0.004

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0
  }
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index]
    sum += value * value
  }
  return Math.sqrt(sum / samples.length)
}

export class VoiceActivityDetector {
  private readonly minRms: number
  private readonly noiseRatio: number
  private readonly onsetChunks: number
  private readonly adaptRate: number
  private noiseFloor = INITIAL_NOISE_FLOOR
  private speechRun = 0

  constructor(options: VoiceActivityOptions = {}) {
    this.minRms = options.minRms ?? DEFAULT_MIN_RMS
    this.noiseRatio = options.noiseRatio ?? DEFAULT_NOISE_RATIO
    this.onsetChunks = options.onsetChunks ?? DEFAULT_ONSET_CHUNKS
    this.adaptRate = options.adaptRate ?? DEFAULT_ADAPT_RATE
  }

  /** 当前门限（用于 UI 展示或日志） */
  get threshold(): number {
    return Math.max(this.minRms, this.noiseFloor * this.noiseRatio)
  }

  /**
   * 判一块音频。
   *
   * 块的时长不必固定，但 40~100 ms 之间最稳：太短容易把音节间隙当静音，
   * 太长会让打断变迟钝。麦克风的 ScriptProcessor 块（约 85 ms）正好。
   */
  evaluate(samples: Float32Array): VoiceActivityVerdict {
    const rms = computeRms(samples)
    const threshold = this.threshold

    if (rms > threshold) {
      this.speechRun += 1
      // 说话时不要更新噪声底，否则人声会把自己的门限抬上去
      return { speech: this.speechRun >= this.onsetChunks, rms, threshold }
    }

    this.speechRun = 0
    this.noiseFloor = this.noiseFloor * (1 - this.adaptRate) + rms * this.adaptRate
    // 噪声底永远保持在绝对门限之下，避免长时间吵闹环境把门限推到人声都过不去
    if (this.noiseFloor > this.minRms * 0.9) {
      this.noiseFloor = this.minRms * 0.9
    }
    return { speech: false, rms, threshold }
  }
}
