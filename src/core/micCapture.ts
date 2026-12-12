import { VOICE_SAMPLE_RATE } from './voiceModel'

/**
 * 麦克风采集（Sprint 13）。
 *
 * 输入是系统默认采样率的麦克风，输出固定 16 kHz 单声道 float32 —— 这是
 * Sherpa-ONNX 的 VAD 与 Whisper 模型共同的期望格式。
 *
 * 用 ScriptProcessorNode 而不是 AudioWorklet 的原因：worklet 需要一个单独
 * 加载的模块文件（打包器 + 自定义协议下要多配一份资源），而这里每帧只做一次
 * 线性重采样，开销微不足道。ScriptProcessor 虽然被标记为 deprecated，但在
 * Electron 里行为稳定，Safari 之外也没有移除计划。
 */

/** 每次 ScriptProcessor 回调的块长（采样数）；48 kHz 下约 85 ms */
const PROCESSOR_BUFFER_SIZE = 4096

interface CaptureOptions {
  /** 固定 16 kHz 单声道；每次回调长度约 85 ms（随输入设备采样率略有浮动） */
  onSamples: (samples: Float32Array) => void
  /** 采集中途出错（设备拔出、权限被运行时收回） */
  onError: (message: string) => void
}

export interface MicCapture {
  /** 释放麦克风与音频上下文；重复调用安全 */
  stop: () => void
  /** 实际采集率，仅供日志/排查 */
  inputSampleRate: number
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 把浏览器的 DOMException 翻译成用户能行动的中文提示 */
function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '麦克风权限被拒绝。请在「设置 → 隐私和安全性 → 麦克风」中允许本应用后重试。'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return '没有检测到可用的麦克风设备，请检查设备连接。'
    case 'NotReadableError':
      return '麦克风被其它程序占用（或驱动异常），请关闭占用它的程序后重试。'
    case 'AbortError':
      return '麦克风启动被系统中断，请重试。'
    default:
      return `麦克风打开失败：${toMessage(error)}`
  }
}

/**
 * 带状态的线性重采样器。
 *
 * 为什么不能逐帧独立重采样：每帧单独算会让帧边界处的波形出现台阶，VAD 上表现
 * 为莫名其妙的「咔哒」声被识别成语音起点。这里保留上一帧的最后一个采样点，
 * 并跨帧累计小数相位，输出是连续的。
 */
class StreamingLinearResampler {
  private readonly ratio: number
  private lastInput = 0
  private position = 0

  constructor(inputRate: number, outputRate: number) {
    this.ratio = inputRate / outputRate
  }

  push(input: Float32Array): Float32Array {
    if (input.length === 0) {
      return new Float32Array(0)
    }

    // 前面补一个上一帧的尾采样，后面读到倒数第二个为止，插值才不会越界
    const buffer = new Float32Array(input.length + 1)
    buffer[0] = this.lastInput
    buffer.set(input, 1)

    const maxIndex = buffer.length - 1
    const capacity = Math.ceil(maxIndex / this.ratio) + 2
    const output = new Float32Array(capacity)
    let written = 0
    let position = this.position

    while (position < maxIndex) {
      const index = Math.floor(position)
      const fraction = position - index
      const current = buffer[index]
      const next = buffer[Math.min(index + 1, maxIndex)]
      output[written] = current + (next - current) * fraction
      written += 1
      position += this.ratio
    }

    this.position = position - maxIndex
    this.lastInput = input[input.length - 1]
    return output.subarray(0, written)
  }
}

/**
 * 打开麦克风并持续回调 16 kHz 采样。
 *
 * 失败时抛错（附带中文原因），调用方负责把错误显示给用户；
 * 成功返回的句柄必须调用 stop()，否则麦克风会一直被占用。
 */
export async function startMicCapture(options: CaptureOptions): Promise<MicCapture> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices === undefined) {
    throw new Error('当前环境没有媒体设备接口，无法打开麦克风。')
  }

  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        // 回声消除是 barge-in 能用的前提：否则 AI 自己的播报会被当成用户插嘴
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    })
  } catch (error: unknown) {
    throw new Error(describeMicError(error))
  }

  const AudioCtor = window.AudioContext
  if (typeof AudioCtor !== 'function') {
    for (const track of stream.getTracks()) {
      track.stop()
    }
    throw new Error('当前环境不支持 Web Audio，无法采集麦克风。')
  }

  const context = new AudioCtor()
  let source: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let stopped = false
  let failed = false

  const fail = (message: string): void => {
    if (failed || stopped) {
      return
    }
    failed = true
    options.onError(message)
  }

  try {
    source = context.createMediaStreamSource(stream)
    processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1)
  } catch (error: unknown) {
    void context.close().catch(() => undefined)
    for (const track of stream.getTracks()) {
      track.stop()
    }
    throw new Error(`音频节点初始化失败：${toMessage(error)}`)
  }

  const resampler = new StreamingLinearResampler(context.sampleRate, VOICE_SAMPLE_RATE)

  processor.onaudioprocess = (event: AudioProcessingEvent): void => {
    if (stopped) {
      return
    }
    try {
      // 只取左声道：约束里已经要求 channelCount=1，这里再兜一层
      const chunk = event.inputBuffer.getChannelData(0)
      const resampled = resampler.push(chunk)
      if (resampled.length > 0) {
        options.onSamples(resampled)
      }
    } catch (error: unknown) {
      fail(`音频处理出错：${toMessage(error)}`)
    }
  }

  source.connect(processor)
  // ScriptProcessor 必须接到 destination 才会被驱动；它本身不产生声音，
  // 但音量设为 0 更稳妥，避免某些驱动上出现极小的回声
  processor.connect(context.destination)

  // 自动播放策略下 AudioContext 初始可能是 suspended，不 resume 就永远收不到数据
  if (context.state === 'suspended') {
    void context.resume().catch((error: unknown) => {
      fail(`音频上下文无法启动：${toMessage(error)}`)
    })
  }

  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true

    if (processor !== null) {
      processor.onaudioprocess = null
      try {
        processor.disconnect()
      } catch {
        // 已经断开的节点再 disconnect 会抛，忽略
      }
      processor = null
    }

    if (source !== null) {
      try {
        source.disconnect()
      } catch {
        // 同上
      }
      source = null
    }

    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // 已经结束的轨道 stop 是空操作，个别实现会抛，忽略
      }
    }

    void context.close().catch(() => undefined)
  }

  return { stop, inputSampleRate: context.sampleRate }
}
