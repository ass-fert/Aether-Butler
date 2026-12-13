import { tryAcquireMic } from './micLease'

/**
 * 麦克风环境音振幅（Sprint 8.4，音乐律动可选支路）。
 *
 * 只做一件事：用 AnalyserNode 每 90ms 算一次时域 RMS，归一化成 0~1。
 * 不录 WAV、不传云端、不保留缓冲区。
 *
 * 麦克风所有权：用 tryAcquireMic 而非 acquireMic —— 语音识别永远优先，
 * 正在听写时律动直接放弃，不会把用户的识别会话抢断。
 */

export interface MicAmplitudeHandle {
  /** 释放麦克风、断开音频节点、停止分析；幂等 */
  stop: () => void
}

const FFT_SIZE = 512
const UPDATE_INTERVAL_MS = 90
/** 底噪门限：空调/风扇级别的声音不应驱动模型 */
const NOISE_FLOOR = 0.015
const GAIN = 4.5

function safeLevel(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

export async function startMicAmplitude(
  onLevel: (level: number) => void,
): Promise<MicAmplitudeHandle> {
  if (
    typeof navigator === 'undefined' ||
    navigator.mediaDevices === undefined ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error('当前环境不支持麦克风采集')
  }

  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let sink: GainNode | null = null
  let timer: number | null = null
  let stopped = false
  let releaseLease: (() => void) | null = null

  const report = (level: number): void => {
    try {
      onLevel(safeLevel(level))
    } catch {
      // UI 回调抛错不能把音频清理流程带崩
    }
  }

  /** 真正的资源释放；由 micLease 的 release 回调调用，不能反过来再调 release */
  const stopCapture = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    report(0)

    if (timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
    if (source !== null) {
      try {
        source.disconnect()
      } catch {
        // 已断开时 ignore
      }
      source = null
    }
    if (analyser !== null) {
      try {
        analyser.disconnect()
      } catch {
        // 同上
      }
      analyser = null
    }
    if (sink !== null) {
      try {
        sink.disconnect()
      } catch {
        // 同上
      }
      sink = null
    }
    if (stream !== null) {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // 已结束的轨道 stop 可能抛错
        }
      }
      stream = null
    }
    if (context !== null) {
      void context.close().catch(() => undefined)
      context = null
    }
  }

  const release = tryAcquireMic('rhythm', stopCapture)
  if (release === null) {
    throw new Error('麦克风正被语音识别占用，音乐律动暂不可用')
  }
  releaseLease = release

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    })

    // 等待权限弹窗期间可能已被语音识别抢占/调用方取消
    if (stopped) {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // ignore
        }
      }
      stream = null
      throw new Error('麦克风律动已取消')
    }

    const AudioCtor = window.AudioContext
    if (typeof AudioCtor !== 'function') {
      throw new Error('当前环境不支持 Web Audio')
    }

    context = new AudioCtor()
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = FFT_SIZE
    analyser.smoothingTimeConstant = 0.72
    // 0 增益只是为了让图被音频线程持续拉动，不会产生任何声音
    sink = context.createGain()
    sink.gain.value = 0
    source.connect(analyser)
    analyser.connect(sink)
    sink.connect(context.destination)

    if (context.state === 'suspended') {
      await context.resume().catch(() => undefined)
    }

    const timeDomain = new Uint8Array(analyser.fftSize)
    timer = window.setInterval(() => {
      const node = analyser
      if (stopped || node === null) {
        return
      }
      node.getByteTimeDomainData(timeDomain)
      let sum = 0
      for (let index = 0; index < timeDomain.length; index += 1) {
        const value = ((timeDomain[index] ?? 128) - 128) / 128
        sum += value * value
      }
      const rms = Math.sqrt(sum / timeDomain.length)
      report((rms - NOISE_FLOOR) * GAIN)
    }, UPDATE_INTERVAL_MS)

    return {
      stop: () => {
        const current = releaseLease
        releaseLease = null
        if (current !== null) {
          current()
        }
      },
    }
  } catch (error: unknown) {
    const current = releaseLease
    releaseLease = null
    if (current !== null) {
      current()
    } else {
      stopCapture()
    }
    throw error
  }
}
