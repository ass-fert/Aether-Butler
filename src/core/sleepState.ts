import { useSyncExternalStore } from 'react'

/**
 * 休眠状态（Sprint 7.1）。
 *
 * 为什么不放进 Zustand：
 * 1. 它是「运行时状态」而不是「用户配置」，进了 store 就会被 persist 的
 *    partialize 之外的逻辑牵连，还要额外防它被写进 localStorage；
 * 2. 消费方（Live2DCanvas）在组件树深处，用 store 订阅也行，但这个状态
 *    只被两三个地方读，写一个小 external store 更轻，也更容易在非 React
 *    代码里直接 `isSleeping()` 判断（例如异步加载完成后的回调）。
 *
 * 语义：sleeping = true 表示「应当暂停一切持续消耗 CPU/GPU 的行为」，
 * 而不是「窗口被隐藏」。由主进程的 powerMonitor 空闲检测驱动。
 */

type SleepListener = () => void

let sleeping = false
const listeners = new Set<SleepListener>()

/** 供非 React 代码直接读取（异步回调里判断当前是否在休眠） */
export function isSleeping(): boolean {
  return sleeping
}

/**
 * 更新休眠状态。
 * 内置去重：相同值不会通知订阅者 —— 这就是「避免重复 stop/start 导致死锁」的那道闸门。
 */
export function setSleeping(next: boolean): void {
  if (sleeping === next) {
    return
  }
  sleeping = next
  for (const listener of listeners) {
    try {
      listener()
    } catch (error: unknown) {
      // 单个订阅者抛错不能影响其它订阅者
      console.error('[sleepState] 订阅者抛错:', error instanceof Error ? error.message : String(error))
    }
  }
}

/**
 * 订阅状态变化。导出它是为了两件事：
 * 1. useSleeping 内部使用；
 * 2. 非 React 代码（或测试）可以精确统计「状态真的变化了几次」，
 *    从而验证去重语义而不是只看最终值。
 */
export function subscribeSleepState(listener: SleepListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** React 侧订阅；返回值变化才会触发重渲染 */
export function useSleeping(): boolean {
  return useSyncExternalStore(subscribeSleepState, isSleeping, isSleeping)
}
