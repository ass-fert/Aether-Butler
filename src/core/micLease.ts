import type { SttEngineKind } from './voice.types'

/** 麦克风持有者：语音识别两个引擎 + 音乐律动的环境音分析 */
export type MicOwner = SttEngineKind | 'rhythm'

/**
 * 麦克风所有权仲裁（Sprint 14）。
 *
 * 为什么需要它：线上/线下两个引擎都会 `getUserMedia` 或 `SpeechRecognition`，
 * 而 Windows 上「同一个应用开两路麦克风」不会报错 —— 只会出现两个引擎抢同一段
 * 音频、互相触发、CPU 双份。只靠 React 的 effect 清理顺序（理论上 cleanup 先于
 * 新 effect）太脆：设置面板里连点两下、HMR、休眠唤醒都可能撞车。
 *
 * 所以这里做一把进程内的「麦克风锁」：任何引擎要开麦前先 `acquireMic`，
 * 它会**同步**释放上一个持有者（关 AudioContext、停轨道、abort 识别），
 * 再把自己登记为持有者。这样「麦克风实例被彻底销毁」是一条硬保证，
 * 而不是一句口头承诺。
 *
 * 同一时间只有一个持有者；持有者自己清理时调 `releaseMic(自己)`。
 */

interface MicHolder {
  owner: MicOwner
  /** 由持有者提供：立刻释放麦克风（必须同步、幂等） */
  release: () => void
}

let holder: MicHolder | null = null

function safeRelease(entry: MicHolder, reason: string): void {
  try {
    entry.release()
  } catch (error: unknown) {
    // 释放失败不能阻断新引擎接管：记录后继续，否则麦克风会永久卡在旧引擎
    console.error(
      `[voice:mic] 释放麦克风失败（owner=${entry.owner}, reason=${reason}）:`,
      error instanceof Error ? error.message : String(error),
    )
  }
}

/**
 * 申请麦克风。
 *
 * @param owner 申请方（'offline' | 'online'）
 * @param release 申请方自己的释放函数：关 AudioContext / 停 track / abort 识别
 * @returns 释放函数（幂等）。只有当前持有者调用才会真正释放，
 *          避免「旧引擎的清理回调把新引擎刚拿到的麦克风关掉」。
 */
export function acquireMic(owner: MicOwner, release: () => void): () => void {
  if (holder !== null) {
    const previous = holder
    holder = null
    console.info(`[voice:mic] ${owner} 接管麦克风，强制释放 ${previous.owner}`)
    safeRelease(previous, `handover to ${owner}`)
  } else {
    console.info(`[voice:mic] ${owner} 取得麦克风`)
  }

  const entry: MicHolder = { owner, release }
  holder = entry

  return () => {
    if (holder !== entry) {
      // 已经被别的引擎抢走了：这次释放是历史遗留，直接忽略
      return
    }
    holder = null
    console.info(`[voice:mic] ${owner} 释放麦克风`)
    safeRelease(entry, 'owner cleanup')
  }
}

/**
 * 尝试申请麦克风：已有持有者时返回 null，不抢占。
 * 音乐律动用这个入口 —— 语音识别永远优先，律动不能把正在听写的麦克风抢走。
 */
export function tryAcquireMic(owner: MicOwner, release: () => void): (() => void) | null {
  if (holder !== null) {
    return null
  }
  const entry: MicHolder = { owner, release }
  holder = entry
  console.info(`[voice:mic] ${owner} 取得麦克风（非抢占）`)
  return () => {
    if (holder !== entry) {
      return
    }
    holder = null
    console.info(`[voice:mic] ${owner} 释放麦克风`)
    safeRelease(entry, 'owner cleanup')
  }
}

/** 强制释放指定持有者的麦克风（切引擎时兜底调用） */
export function releaseMic(owner: MicOwner): void {
  if (holder === null || holder.owner !== owner) {
    return
  }
  const entry = holder
  holder = null
  console.info(`[voice:mic] 强制释放 ${owner} 的麦克风`)
  safeRelease(entry, 'force release')
}

/** 当前持有者，便于排查「到底是谁占着麦克风」 */
export function currentMicOwner(): MicOwner | null {
  return holder?.owner ?? null
}
